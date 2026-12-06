"""One explicit microphone stream per member. A turn inherits its authenticated speaker."""
import asyncio
import json
import os
import time
import uuid
from contextlib import suppress
from itertools import groupby
from starlette.concurrency import run_in_threadpool
from .rooms import append_event

_model=None
_local_lock=asyncio.Lock()


def speaker_turns(result):
    """Use provider word boundaries to keep shared-microphone speakers separate."""
    alt=result["channel"]["alternatives"][0]
    words=alt.get("words") or []
    if words and all(type(w.get("speaker")) is int and "start" in w and "end" in w for w in words):
        for speaker,group in groupby(words,key=lambda word:word["speaker"]):
            turn=list(group)
            phrase=" ".join(w.get("punctuated_word") or w.get("word","") for w in turn)
            yield phrase,turn[0]["start"],turn[-1]["end"],speaker
    else:
        yield alt["transcript"],result["start"],result["start"]+result["duration"],None


async def transcribe(ws,rid,token,room):
    anchor=max(0,time.time()-room["created"])
    async def commit(text,start,end,source,voice=None):
        if not text.strip():return
        event={"nonce":uuid.uuid4().hex,"kind":"caption","data":{"text":text[:4000],"start":anchor+start,"end":min(time.time()-room["created"],anchor+end),"method":source}}
        if voice is not None:event["data"]["voice"]=voice
        if event["data"]["end"]<event["data"]["start"]:return
        await run_in_threadpool(append_event,rid,token,event)
        await ws.send_json({"type":"final","text":text,"nonce":event["nonce"]})

    mode=os.getenv("STT_PROVIDER","deepgram" if os.getenv("DEEPGRAM_API_KEY") else "none")
    if mode=="deepgram" and os.getenv("DEEPGRAM_API_KEY"):
        from websockets.asyncio.client import connect
        url="wss://api.deepgram.com/v1/listen?model=nova-3&encoding=linear16&sample_rate=16000&channels=1&interim_results=true&endpointing=300&smart_format=true&diarize_model=latest"
        async with connect(url,additional_headers={"Authorization":"Token "+os.environ["DEEPGRAM_API_KEY"]},open_timeout=12,max_size=2000000) as dg:
            anchor=max(0,time.time()-room["created"])
            await ws.send_json({"type":"ready"})
            async def send():
                while True:
                    try:message=await asyncio.wait_for(ws.receive(),4)
                    except asyncio.TimeoutError:
                        await dg.send(json.dumps({"type":"KeepAlive"}));continue
                    if message["type"]=="websocket.disconnect":return
                    chunk=message.get("bytes")
                    if chunk:
                        if len(chunk)>64000:raise ValueError("Audio frame too large")
                        await dg.send(chunk)
                    elif message.get("text")=="stop":
                        await dg.send(json.dumps({"type":"CloseStream"}));return
            async def receive():
                async for raw in dg:
                    part=json.loads(raw)
                    if part.get("type")!="Results":continue
                    phrase=part["channel"]["alternatives"][0]["transcript"]
                    if part.get("is_final"):
                        for text,start,end,voice in speaker_turns(part):await commit(text,start,end,"Deepgram",voice)
                    elif phrase:await ws.send_json({"type":"partial","text":phrase})
            out=asyncio.create_task(send());inc=asyncio.create_task(receive())
            try:
                done,_=await asyncio.wait({out,inc},return_when=asyncio.FIRST_COMPLETED)
                if out in done and not inc.done():
                    with suppress(asyncio.TimeoutError):await asyncio.wait_for(asyncio.shield(inc),2)
                for task in done: task.result()
            finally:
                out.cancel();inc.cancel();await asyncio.gather(out,inc,return_exceptions=True)
    elif mode=="whisper":
        from faster_whisper import WhisperModel
        import numpy as np
        global _model
        async with _local_lock:
            if _model is None:_model=await run_in_threadpool(lambda:WhisperModel(os.getenv("WHISPER_MODEL","base.en"),device="cpu",compute_type="int8"))
        anchor=max(0,time.time()-room["created"])
        await ws.send_json({"type":"ready"})
        buffer=bytearray();offset=0.0
        async def flush():
            nonlocal offset
            if not buffer:return
            raw=bytes(buffer);buffer.clear()
            samples=np.frombuffer(raw,dtype="<i2").astype(np.float32)/32768.0
            def decode():return list(_model.transcribe(samples,vad_filter=True,beam_size=1)[0])
            async with _local_lock:segments=await run_in_threadpool(decode)
            for seg in segments:await commit(seg.text.strip(),offset+seg.start,offset+seg.end,"Faster-Whisper")
            offset+=len(raw)/32000
        while True:
            m=await ws.receive()
            if m["type"]=="websocket.disconnect" or m.get("text")=="stop":await flush();return
            if m.get("bytes"):
                if len(m["bytes"])>64000:raise ValueError("Audio frame too large")
                buffer.extend(m["bytes"])
                if len(buffer)>=128000:await flush()
    else:
        await ws.send_json({"type":"error","message":"Transcription is unconfigured. Choose Faster-Whisper or connect Deepgram on the server."})
