import asyncio
import base64
import hashlib
import hmac
import json
import math
import os
import secrets
import time
import uuid
from contextlib import asynccontextmanager, suppress
from pathlib import Path
from dotenv import load_dotenv
load_dotenv()
from fastapi import FastAPI, BackgroundTasks, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool
from . import database, kid, local_captions, rooms
from .copilot import answer
from .speech import speech_provider, transcribe
from .insights import analyze

ROOT=Path(__file__).resolve().parents[2]
LIMIT=24*1024*1024

@asynccontextmanager
async def lifespan(app):
    await run_in_threadpool(database.initialize)
    yield
    database.close()

app=FastAPI(title="Cuepoint",version="1.0",lifespan=lifespan,docs_url="/api/docs",openapi_url="/api/openapi.json",redoc_url=None)

def credentials(request):
    return rooms.token_from(request.headers.get("Authorization",""))

def auth(rid,token):
    with database.session() as db:return rooms.member(db,rid,token),rooms.get_room(db,rid)

async def body(request,limit=120000):
    chunks=bytearray()
    async for chunk in request.stream():
        if len(chunks)+len(chunk)>limit:rooms.fail(413,"Request too large.")
        chunks.extend(chunk)
    try:data=json.loads(chunks)
    except (ValueError,UnicodeDecodeError):rooms.fail(422,"Invalid JSON.")
    if not isinstance(data,dict):rooms.fail(422,"Expected a JSON object.")
    return data

@app.get("/api/status")
def status():
    return {"service":"FastAPI","kid":bool(kid.provider()[0]),"events":"websocket","transcription":speech_provider(),"localCaptions":local_captions.available(),"copilot":"LLM + sources" if os.getenv("LLM_API_KEY") or os.getenv("OPENAI_API_KEY") else "Source search",
            "database":"PostgreSQL" if database.POSTGRES else "SQLite","media":"livekit" if all(os.getenv(k) for k in ("LIVEKIT_URL","LIVEKIT_API_KEY","LIVEKIT_API_SECRET")) else "mesh",
            "hostCode":bool(os.getenv("CUEPOINT_HOST_CODE")),"recordings":"S3" if os.getenv("S3_BUCKET") else "Local disk"}

@app.post("/api/rooms")
async def create(request:Request):return await run_in_threadpool(rooms.enter,None,await body(request,4096))

@app.post("/api/rooms/{rid}/join")
async def join(rid:str,request:Request):return await run_in_threadpool(rooms.enter,rid,await body(request,4096))

@app.get("/api/rooms/{rid}/events")
def events(rid:str,request:Request,after:int=0,present:bool=False):return rooms.read_events(rid,credentials(request),after,present)

@app.post("/api/rooms/{rid}/events")
async def action(rid:str,request:Request,background:BackgroundTasks):
    b=await body(request,99000)
    token=credentials(request)
    if b.get("kind") == "kid_state" and isinstance(b.get("data"), dict) and b["data"].get("enabled") is True:
        await run_in_threadpool(auth,rid,token)
        await kid.check_gemini_key()
    result=await run_in_threadpool(rooms.append_event,rid,token,b)
    if os.getenv("REDIS_URL") and b.get("kind") in ("end","task","complete"):
        background.add_task(enqueue_after_call,rid)
    return result

def enqueue_after_call(rid):
    import logging
    with database.session() as db:
        if not rooms.get_room(db,rid)["ended"]:return
    try:
        from .jobs import refresh_insights
        refresh_insights.apply_async(args=[rid],retry=False)
    except Exception:
        logging.getLogger(__name__).warning("Analytics queue unavailable. The next review will compute this meeting inline.")

@app.get("/api/rooms/{rid}/analytics")
def review_analytics(rid:str,request:Request):
    auth(rid,credentials(request))
    return analyze(rid)


@app.post("/api/rooms/{rid}/ask")
async def ask(rid:str,request:Request):
    q=rooms.text((await body(request,5000)).get("question"),1200)
    return await answer(rid,credentials(request),q)

@app.post("/api/rooms/{rid}/kid")
async def live_answer(rid:str,request:Request):
    return await kid.stream_answer(rid, credentials(request), await body(request, 1500))

@app.get("/api/rooms/{rid}/connection")
def connection(rid:str,request:Request):
    me,room=auth(rid,credentials(request))
    if room["ended"]:rooms.fail(409,"Meeting has ended.")
    ice=[{"urls":os.getenv("STUN_URL","stun:stun.l.google.com:19302")}]
    turn=os.getenv("TURN_URL","")
    if turn:ice.append({"urls":[s.strip() for s in turn.split(",") if s.strip()],"username":os.getenv("TURN_USERNAME",""),"credential":os.getenv("TURN_PASSWORD","")})
    if status()["media"]=="livekit":
        import jwt
        now=int(time.time())
        grant={"iss":os.environ["LIVEKIT_API_KEY"],"sub":me["id"],"name":me["name"],"nbf":now-5,"exp":now+900,"video":{"roomJoin":True,"room":"cq-"+rid,"canPublish":True,"canSubscribe":True,"canPublishData":False}}
        return {"mode":"livekit","url":os.environ["LIVEKIT_URL"],"token":jwt.encode(grant,os.environ["LIVEKIT_API_SECRET"],algorithm="HS256")}
    return {"mode":"mesh","iceServers":ice,"turn":bool(turn),"limit":8}

@app.websocket("/api/rooms/{rid}/ws")
async def socket(ws:WebSocket,rid:str):
    await ws.accept()
    try:
        initial=await asyncio.wait_for(ws.receive_json(),8)
        token=initial.get("token","");me,room=await run_in_threadpool(auth,rid,token)
        if initial.get("purpose")=="audio":
            if room["ended"]:rooms.fail(409,"Meeting has ended.")
            await transcribe(ws,rid,token,room,initial.get("provider"));return
        cursor=max(0,int(initial.get("after",0)));ping=0.0
        while True:
            now=time.time();heartbeat=now-ping>9
            frame=await run_in_threadpool(rooms.read_events,rid,token,cursor,heartbeat)
            if frame["events"] or heartbeat:
                await ws.send_json(frame)
                if frame["events"]:cursor=frame["events"][-1]["seq"]
                if heartbeat:ping=now
            if frame["more"]:continue
            try:
                m=await asyncio.wait_for(ws.receive(),.65)
                if m["type"]=="websocket.disconnect":break
            except asyncio.TimeoutError:pass
    except (WebSocketDisconnect,RuntimeError):pass
    except Exception as error:
        message=error.detail if isinstance(error,HTTPException) else "The live connection was interrupted. Check provider configuration or reconnect."
        with suppress(Exception):await ws.send_json({"type":"error","message":message})
    finally:
        with suppress(Exception):await ws.close()

def s3():
    import boto3
    return boto3.client("s3",endpoint_url=os.getenv("S3_ENDPOINT_URL") or None,region_name=os.getenv("AWS_REGION","auto"))

def clip_key(rid,pid,key):return "recordings/"+rid+"/"+pid+"/"+key

def put_clip(k,blob,mime):
    if os.getenv("S3_BUCKET"):
        s3().put_object(Bucket=os.environ["S3_BUCKET"],Key=k,Body=blob,ContentType=mime);return
    target=database.DATA/k;target.parent.mkdir(exist_ok=True,parents=True);tmp=target.with_name("tmp-"+uuid.uuid4().hex)
    try:tmp.write_bytes(blob);os.replace(tmp,target)
    finally:tmp.unlink(missing_ok=True)

@app.put("/api/rooms/{rid}/clips/{key}")
async def save_clip(rid:str,key:str,request:Request,start:float,end:float):
    rooms.identifier(key);token=credentials(request);me,room=await run_in_threadpool(auth,rid,token)
    if not math.isfinite(start+end) or not 0<=start<=end<=time.time()-room["created"]+5:rooms.fail(422,"Invalid recording times.")
    if room["ended"] and start>room["ended"]-room["created"]+2:rooms.fail(409,"Recording started after the meeting.")
    buf=bytearray()
    async for chunk in request.stream():
        if len(buf)+len(chunk)>LIMIT:rooms.fail(413,"A clip can contain up to 24 MiB.")
        buf.extend(chunk)
    mime=request.headers.get("Content-Type","").split(";")[0]
    if not (mime in ("audio/webm","video/webm","audio/mp4","video/mp4","audio/ogg","audio/wav") and
      (buf[:4] in (b"OggS",b"RIFF",bytes.fromhex("1a45dfa3")) or buf[4:8]==b"ftyp")):rooms.fail(415,"Unsupported audio container.")
    with database.session() as db:
        old=db.one("SELECT seq FROM events WHERE room=? AND who=? AND nonce=?",(rid,me["id"],key))
    if old:return old
    await run_in_threadpool(put_clip,clip_key(rid,me["id"],key),bytes(buf),mime)
    return await run_in_threadpool(rooms.append_event,rid,token,{"kind":"recording","data":{"start":start,"end":end,"mime":mime},"nonce":key},True)

@app.get("/api/rooms/{rid}/clips/{key}")
def clip(rid:str,key:str,request:Request):
    rooms.identifier(key)
    with database.session() as db:
        rooms.member(db,rid,credentials(request))
        row=db.one("SELECT who,data FROM events WHERE room=? AND nonce=? AND kind='recording'",(rid,key))
    if not row:rooms.fail(404,"Clip not found.")
    k=clip_key(rid,row["who"],key);mime=json.loads(row["data"])["mime"]
    if os.getenv("S3_BUCKET"):
        obj=s3().get_object(Bucket=os.environ["S3_BUCKET"],Key=k)["Body"]
        def stream():
            try:yield from obj.iter_chunks(chunk_size=65536)
            finally:obj.close()
        return StreamingResponse(stream(),media_type=mime,headers={"Cache-Control":"private, no-store"})
    if not (database.DATA/k).is_file():rooms.fail(404,"Recording is unavailable.")
    return FileResponse(database.DATA/k,media_type=mime,headers={"Cache-Control":"private, no-store"})

@app.middleware("http")
async def headers(request:Request,call_next):
    response=await call_next(request)
    if request.url.path.startswith("/api/"):response.headers["Cache-Control"]="private, no-store"
    response.headers["Referrer-Policy"]="same-origin";response.headers["X-Content-Type-Options"]="nosniff"
    return response

app.mount("/",StaticFiles(directory=str(ROOT/"web-dist"),html=True,check_dir=False),name="studio")
