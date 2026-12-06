"""Exercise the real CPU model over Cuepoint's audio WebSocket with replay audio."""
import os
import subprocess
import tempfile
import time
from pathlib import Path
from unittest.mock import patch
from fastapi.testclient import TestClient
from backend.cuepoint.api import app
from backend.cuepoint import database
ROOT=Path(__file__).resolve().parents[1]

def run():
    audio=subprocess.check_output(["ffmpeg","-loglevel","error","-ss","23.16","-i",str(ROOT/"tests/fixtures/speech.mp3"),"-t","11.4","-ar","16000","-ac","1","-f","s16le","-"])
    with tempfile.TemporaryDirectory() as tmp,patch.object(database,"DATA",Path(tmp)),patch.dict(os.environ,{"STT_PROVIDER":"whisper","WHISPER_MODEL":os.getenv("WHISPER_MODEL","tiny.en"),"CUEPOINT_HOST_CODE":""}),TestClient(app) as c:
        s=c.post("/api/rooms",json={"name":"Test speaker","title":"Speech test"}).json()
        url="/api/rooms/"+s["id"]+"/"
        with c.websocket_connect(url+"ws") as ws:
            ws.send_json({"token":s["token"],"purpose":"audio"})
            m=ws.receive_json();assert m["type"]=="ready",m
            for offset in range(0,len(audio),3200):
                ws.send_bytes(audio[offset:offset+3200]);time.sleep(.1)
            ws.send_text("stop")
            from starlette.websockets import WebSocketDisconnect
            try:
                while ws.receive_json():pass
            except WebSocketDisconnect:pass
        events=c.get(url+"events",headers={"Authorization":"Bearer "+s["token"]}).json()["events"]
        captions=[e for e in events if e["kind"]=="caption"]
        assert captions and all(e["who"]==s["pid"] and e["data"]["method"]=="Faster-Whisper" for e in captions),events
        result=" ".join(e["data"]["text"] for e in captions)
        assert any(x in result.lower() for x in ("sales","million","growth","quarter","percent")),result
        print("Authenticated live captions:",result)
if __name__=="__main__":run()

