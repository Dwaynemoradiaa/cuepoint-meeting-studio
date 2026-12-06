"""One explicit microphone stream per member. A turn inherits its authenticated speaker."""
import asyncio
import base64
import json
import os
import time
import uuid
from contextlib import suppress
from itertools import groupby
from starlette.concurrency import run_in_threadpool
from websockets.exceptions import WebSocketException
from .rooms import append_event

_model=None
_local_lock=asyncio.Lock()


GEMINI_LIVE_URL = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent"


def speech_provider():
    default = "deepgram" if os.getenv("DEEPGRAM_API_KEY") else "gemini" if os.getenv("GEMINI_API_KEY") else "none"
    return os.getenv("STT_PROVIDER") or default


async def duplex(forward, receive):
    outgoing = asyncio.create_task(forward())
    incoming = asyncio.create_task(receive())
    try:
        done, _ = await asyncio.wait({outgoing, incoming}, return_when=asyncio.FIRST_COMPLETED)
        for task in done:
            task.result()
        if outgoing in done and not incoming.done():
            with suppress(asyncio.TimeoutError):
                await asyncio.wait_for(asyncio.shield(incoming), 2)
    finally:
        outgoing.cancel()
        incoming.cancel()
        await asyncio.gather(outgoing, incoming, return_exceptions=True)


async def gemini_captions(ws, commit):
    from websockets.asyncio.client import connect

    key = os.getenv("GEMINI_API_KEY")
    if not key:
        await ws.send_json({"type":"error","message":"Set GEMINI_API_KEY on the meeting server to use Gemini captions."})
        return
    async with connect(GEMINI_LIVE_URL, additional_headers={"x-goog-api-key": key},
                       open_timeout=10, close_timeout=2, max_size=1000000) as upstream:
        await upstream.send(json.dumps({"setup": {
            "model": "models/gemini-3.5-transcribe-live",
            "generationConfig": {"responseModalities":["TEXT"]},
            "inputAudioTranscription": {"languageCodes":[]}
        }}))
        first = json.loads(await asyncio.wait_for(upstream.recv(), 12))
        if "setupComplete" not in first:
            raise ValueError("Gemini transcription setup was declined")
        await ws.send_json({"type":"ready"})
        audio_end = 0.0

        async def forward():
            nonlocal audio_end
            while True:
                message = await ws.receive()
                if message["type"] == "websocket.disconnect": return
                if message.get("text") == "stop":
                    await upstream.send(json.dumps({"realtimeInput":{"audioStreamEnd":True}}))
                    return
                pcm = message.get("bytes")
                if not pcm: continue
                if len(pcm) > 64000 or len(pcm) % 2:
                    raise ValueError("Invalid PCM frame")
                audio_end += len(pcm) / 32000
                audio = {"mimeType":"audio/pcm;rate=16000","data":base64.b64encode(pcm).decode("ascii")}
                await upstream.send(json.dumps({"realtimeInput":{"audio":audio}}))

        async def receive():
            start, last_end = None, 0.0
            async for raw in upstream:
                part = json.loads(raw)
                if part.get("error"): raise ValueError("Gemini transcription stopped")
                content = part.get("serverContent", {})
                interim = content.get("interimInputTranscription", {}).get("text", "")
                if interim:
                    if start is None: start = max(last_end, audio_end - .5)
                    await ws.send_json({"type":"partial", "text":interim[:4000]})
                final = content.get("inputTranscription", {}).get("text", "").strip()
                if final:
                    begin = start if start is not None else max(last_end, audio_end - len(final.split())/2.5)
                    await commit(final, begin, audio_end, "Gemini Live")
                    start, last_end = None, audio_end
        await duplex(forward, receive)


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
        await ws.send_json({"type":"final","text":text,"nonce":event["nonce"],"waitForBoundary":source=="Deepgram"})

    mode=speech_provider()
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
                        if part.get("speech_final"):await ws.send_json({"type":"boundary"})
                    elif phrase:await ws.send_json({"type":"partial","text":phrase,"waitForBoundary":True})
            await duplex(send, receive)
    elif mode=="gemini":
        try:
            await gemini_captions(ws, commit)
        except (OSError, TimeoutError, ValueError, RuntimeError, WebSocketException):
            await ws.send_json({"type":"error","message":"Gemini captions disconnected. Check the server key and model access, or choose browser captions."})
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
