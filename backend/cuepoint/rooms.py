import hashlib
import hmac
import json
import math
import os
import secrets
import time
import uuid

from fastapi import HTTPException
from .database import POSTGRES, session


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def fail(status, detail):
    raise HTTPException(status, detail)


def text(value, limit, required=True):
    if not isinstance(value, str) or len(value) > limit or (required and not value.strip()):
        fail(422, "Check the text length and enter a value.")
    return value.strip()


def identifier(value):
    import re
    if not isinstance(value, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,90}", value):
        fail(422, "Invalid reference.")
    return value


def public(room):
    return {key:room[key] for key in ("id","title","created","ended","locked")}


def token_from(header):
    if not header or not header.startswith("Bearer ") or len(header)>200:
        fail(401,"Join this room to continue.")
    return header[7:]


def member(db, rid, token):
    row=db.one("SELECT id,room,name,host,joined,seen,departed FROM members WHERE room=? AND token_hash=?",(rid,digest(token)))
    if not row:
        fail(403,"This room requires its own invitation or saved session.")
    return row


def get_room(db, rid, lock=False):
    row=db.one("SELECT * FROM rooms WHERE id=?"+(" FOR UPDATE" if lock and POSTGRES else ""),(rid,))
    if not row: fail(404,"Meeting not found.")
    return row


def enter(rid, data):
    name=text(data.get("name"),48)
    now=time.time()
    invite=secrets.token_urlsafe(24) if rid is None else text(data.get("invite",""),100)
    host=rid is None
    room_id=rid or secrets.token_hex(8)
    token=secrets.token_urlsafe(32)
    pid=secrets.token_hex(8)
    capacity=64 if all(os.getenv(k) for k in ("LIVEKIT_URL","LIVEKIT_API_KEY","LIVEKIT_API_SECRET")) else 8
    with session(write=True) as db:
        if host:
            code=os.getenv("CUEPOINT_HOST_CODE","")
            if code and not hmac.compare_digest(code,str(data.get("code",""))):fail(403,"Enter the host code for this workspace.")
            db.execute("INSERT INTO rooms (id,title,created,invite_hash) VALUES (?,?,?,?)",
                       (room_id,text(data.get("title"),100),now,digest(invite)))
        room=get_room(db,room_id,lock=True)
        if not hmac.compare_digest(room["invite_hash"],digest(invite)): fail(403,"Invalid invitation.")
        if room["ended"] or room["locked"]:fail(409,"This room has ended or is locked.")
        active=db.one("SELECT count(*) AS n FROM members WHERE room=? AND departed=0 AND seen>?",(room_id,now-60))
        if active["n"]>=capacity:fail(409,"This room is full.")
        db.execute("INSERT INTO members(id,room,name,token_hash,host,seen,joined) VALUES(?,?,?,?,?,?,?)",(pid,room_id,name,digest(token),int(host),now,now))
    return {"id":room_id,"title":room["title"],"pid":pid,"name":name,"token":token,"invite":invite,"host":host,"created":now}


def read_events(rid,token,after,present=False):
    with session(write=present) as db:
        me=member(db,rid,token)
        room=get_room(db,rid,lock=present)
        if present and not room["ended"]:
            now=time.time()
            if me["departed"] or me["seen"] < now-60:
                capacity=64 if all(os.getenv(k) for k in ("LIVEKIT_URL","LIVEKIT_API_KEY","LIVEKIT_API_SECRET")) else 8
                n=db.one("SELECT count(*) AS n FROM members WHERE room=? AND id<>? AND departed=0 AND seen>?",(rid,me["id"],now-60))["n"]
                if n>=capacity:fail(409,"This room is full. Try again when a seat opens.")
            if me["departed"] or me["seen"]<now-9:db.execute("UPDATE members SET seen=?,departed=0 WHERE id=?",(now,me["id"]))
        people=db.many("SELECT id,name,host,seen,joined,departed FROM members WHERE room=? ORDER BY joined,id",(rid,))
        rows=db.many("""SELECT seq,who,kind,at,data,nonce,target FROM events
          WHERE room=? AND seq>? AND (target='' OR target=?) AND kind<>'kid_use' AND (kind<>'signal' OR at>?)
          AND (kind<>'kid_preview' OR at>?) AND (kind<>'kid_question' OR at>?)
          ORDER BY seq LIMIT 250""",(rid,max(0,after),me["id"],time.time()-45,time.time()-8,time.time()-300))
        for row in rows:row["data"]=json.loads(row["data"])
        return {"serverNow":time.time(),"room":public(room),"members":people,"events":rows,"more":len(rows)==250}


def clean_event(kind,d):
    if not isinstance(d,dict):fail(422,"Invalid event details.")
    if kind in ("caption","note"):
        start,end=d.get("start"),d.get("end")
        if not all(type(v) in (float,int) and math.isfinite(v) and 0<=v<=2592000 for v in [start,end]) or end<start:fail(422,"Invalid timing.")
        result={"text":text(d.get("text"),4000),"start":start,"end":end,"method":text(d.get("method","manual"),32)}
        if type(d.get("voice")) is int and 0<=d["voice"]<100:result["voice"]=d["voice"]
        return result
    if kind=="chat":return {"text":text(d.get("text"),4000)}
    if kind=="doc":return {"title":text(d.get("title"),120),"text":text(d.get("text"),96000)}
    if kind in ("decision","task"):
        return {"text":text(d.get("text"),600),"source":identifier(d["source"]) if d.get("source") else "",
                "owner":identifier(d["owner"]) if d.get("owner") else ""}
    if kind=="complete":return {"id":identifier(d.get("id")),"done":d.get("done") is True}
    if kind in ("hand","lock"):return {k:d.get(k) is True for k in (["raised"] if kind=="hand" else ["locked"])}
    if kind=="media":return {k:d.get(k) is True for k in ("mic","camera","screen","recording","captions")}
    if kind=="kid_state":return {"enabled":d.get("enabled") is True}
    if kind=="kid_preview":return {"turn":identifier(d.get("turn")), "text":text(d.get("text"),800,False)}
    if kind=="kid_question":
        refs=d.get("refs")
        if not isinstance(refs,list) or not 1<=len(refs)<=8:fail(422,"A question needs a live caption.")
        refs=[identifier(ref) for ref in refs]
        if len(set(refs))!=len(refs):fail(422,"Duplicate caption.")
        return {"turn":identifier(d.get("turn")), "refs":refs, "earlier":text(d.get("earlier",""),1500,False)}
    if kind=="ready":return {"epoch":identifier(d.get("epoch"))}
    if kind in ("end","leave"):return {}
    if kind=="signal":
        if len(json.dumps(d))>24000:fail(413,"Signaling message too large.")
        if "description" not in d and "candidate" not in d:fail(422,"Invalid signaling message.")
        return {key:d[key] for key in ["description","candidate","epoch"] if key in d}
    fail(422,"Unknown meeting action.")


def caption_text(db, rid, speaker, refs, since):
    placeholders = ",".join("?" for _ in refs)
    rows = db.many(f"""SELECT data FROM events WHERE room=? AND who=? AND kind='caption' AND at>=?
                       AND nonce IN ({placeholders}) ORDER BY seq""", (rid, speaker, since, *refs))
    if len(rows) != len(refs):
        fail(422, "The live caption for this question is unavailable.")
    return " ".join(json.loads(row["data"])["text"] for row in rows)[:6000]


def append_event(rid,token,body,record=False):
    kind=body.get("kind");nonce=identifier(body.get("nonce"));now=time.time()
    data=body["data"] if record and kind=="recording" else clean_event(kind,body.get("data",{}))
    target=identifier(body.get("target")) if kind in ("signal","kid_preview") or (kind=="kid_question" and body.get("target")) else ""
    with session(write=True) as db:
        me=member(db,rid,token);room=get_room(db,rid,lock=True)
        previous=db.one("SELECT seq FROM events WHERE room=? AND who=? AND nonce=?",(rid,me["id"],nonce))
        if previous:return previous
        if kind in ("end","lock") and not me["host"]:fail(403,"Only the host can do that.")
        if room["ended"] and kind not in ("task","complete","decision","doc","recording","leave"):fail(409,"The meeting has ended.")
        if target and not db.one("SELECT id FROM members WHERE room=? AND id=?",(rid,target)):fail(422,"Unknown participant.")
        if kind in ("kid_question","kid_preview") and target==me["id"]:fail(422,"Choose another participant.")
        if kind=="kid_question":caption_text(db,rid,me["id"],data["refs"],now-180)
        if kind in ("kid_preview","kid_question","end"):
            db.execute("DELETE FROM events WHERE room=? AND kind='kid_preview' AND (at<? OR ?='end')",(rid,now-8,kind))
        if data.get("owner") and not db.one("SELECT id FROM members WHERE room=? AND id=?",(rid,data["owner"])):fail(422,"Unknown task owner.")
        if kind in ("task","decision") and data.get("source") and not db.one("SELECT seq FROM events WHERE room=? AND nonce=? AND kind IN ('caption','note')",(rid,data["source"])):fail(422,"Unknown transcript moment.")
        if kind=="complete":
            src=data["id"];k="caption" if src.startswith("auto-") else "task";key=src[5:] if k=="caption" else src
            if not db.one("SELECT seq FROM events WHERE room=? AND nonce=? AND kind=?",(rid,key,k)):fail(404,"Task not found.")
        if kind in ("caption","note") and data["end"]>now-room["created"]+5:fail(422,"Timestamp exceeds meeting duration.")
        if kind=="end":db.execute("UPDATE rooms SET ended=? WHERE id=?",(now,rid))
        if kind=="lock":db.execute("UPDATE rooms SET locked=? WHERE id=?",(int(data["locked"]),rid))
        if kind=="leave":db.execute("UPDATE members SET departed=1,seen=? WHERE id=?",(now,me["id"]))
        db.execute("INSERT INTO events(room,who,kind,at,data,target,nonce) VALUES(?,?,?,?,?,?,?)",(rid,me["id"],kind,now,json.dumps(data,ensure_ascii=False),target,nonce))
        return db.one("SELECT seq FROM events WHERE room=? AND who=? AND nonce=?",(rid,me["id"],nonce))


def evidence(rid,token):
    with session() as db:
        member(db,rid,token)
        rows=db.many("""SELECT e.nonce as id,e.kind,e.data,m.name FROM events e JOIN members m ON m.id=e.who
        WHERE e.room=? AND e.kind IN ('doc','caption','note','decision','task') ORDER BY e.seq DESC""",(rid,))
    items=[]
    for row in rows:
        d=json.loads(row["data"]);is_doc=row["kind"]=="doc"
        kind={"doc":"doc","decision":"decision","task":"task"}.get(row["kind"],"moment")
        title=d["title"] if is_doc else "Meeting decision" if kind=="decision" else "Follow-up task" if kind=="task" else row["name"]+" · %d:%02d"%(int(d["start"])//60,int(d["start"])%60)
        value=d["text"]
        for idx,start in enumerate(range(0,len(value),640)):
            items.append({"id":row["id"],"chunk":idx,"kind":kind,"title":title,"text":value[start:start+700]})
    return items
