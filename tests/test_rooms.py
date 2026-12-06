import io
import os
import tempfile
import unittest
import wave
from pathlib import Path
from unittest.mock import patch
from fastapi.testclient import TestClient
from backend.cuepoint import database
from backend.cuepoint.api import app
from backend.cuepoint import insights

class MeetingTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.files=patch.object(database,"DATA",Path(self.tmp.name));self.files.start()
        self.env=patch.dict(os.environ,{"STT_PROVIDER":"none","CUEPOINT_HOST_CODE":"","REDIS_URL":"","LLM_API_KEY":"","OPENAI_API_KEY":"","S3_BUCKET":"","LIVEKIT_URL":""});self.env.start()
        self.client=TestClient(app);self.client.__enter__()
        self.host=self.create("Planning")
        self.guest=self.client.post(self.url("join"),json={"name":"Taylor","invite":self.host["invite"]}).json()
    def tearDown(self):
        self.client.__exit__(None,None,None);self.env.stop();self.files.stop();self.tmp.cleanup()
    def create(self,title):
        r=self.client.post("/api/rooms",json={"name":"Alex","title":title});self.assertEqual(r.status_code,200,r.text);return r.json()
    def url(self,p):return "/api/rooms/"+self.host["id"]+"/"+p
    def hdr(self,s):return {"Authorization":"Bearer "+s["token"]}
    def add(self,kind,data,nonce,who=None,**rest):
        return self.client.post(self.url("events"),headers=self.hdr(who or self.host),json={"kind":kind,"data":data,"nonce":nonce,**rest})
    def test_invites_and_room_boundaries(self):
        outsider=self.create("Different room")
        self.assertEqual(self.client.post(self.url("join"),json={"name":"Other","invite":"wrong"}).status_code,403)
        self.assertEqual(self.client.get(self.url("events"),headers=self.hdr(outsider)).status_code,403)
        self.assertEqual(self.client.post(self.url("ask"),headers=self.hdr(outsider),json={"question":"ledger"}).status_code,403)
        self.assertEqual(self.add("lock",{"locked":True},"lock",self.guest).status_code,403)
        self.assertEqual(self.add("lock",{"locked":True},"lock-h").status_code,200)
        self.assertEqual(self.client.post(self.url("join"),json={"name":"Other","invite":self.host["invite"]}).status_code,409)
    def test_targeted_signals_and_cursor(self):
        observer=self.client.post(self.url("join"),json={"name":"Observer","invite":self.host["invite"]}).json()
        sig=self.add("signal",{"description":{"type":"hello"},"epoch":"1"},"sig",target=self.guest["pid"]);self.assertEqual(sig.status_code,200)
        self.assertEqual(self.client.get(self.url("events"),headers=self.hdr(observer)).json()["events"],[])
        self.assertEqual(self.client.get(self.url("events"),headers=self.hdr(self.guest)).json()["events"][0]["nonce"],"sig")
        self.assertEqual(self.add("signal",{"description":{}},"err").status_code,422)
        self.assertEqual(self.client.get(self.url("events?after="+str(sig.json()["seq"])),headers=self.hdr(self.guest)).json()["events"],[])
    def test_docs_tasks_cache_and_retries(self):
        d={"title":"Quarter-end ledger","text":"Booked revenue grew 18%."}
        a=self.add("doc",d,"ledger");b=self.add("doc",d,"ledger");self.assertEqual(a.json(),b.json())
        self.add("caption",{"text":"I'll update the deck","start":0,"end":.3,"method":"Deepgram"},"c1")
        self.assertEqual(self.add("decision",{"text":"Ship the pilot on Tuesday","source":"c1"},"d1").status_code,200)
        q=self.client.post(self.url("ask"),headers=self.hdr(self.guest),json={"question":"How much did booked revenue grow?"}).json();self.assertIn("18%",q["answer"]);self.assertEqual(q["refs"][0]["id"],"ledger")
        q=self.client.post(self.url("ask"),headers=self.hdr(self.guest),json={"question":"Which decisions were made?"}).json();self.assertEqual(q["refs"][0]["kind"],"decision")
        self.assertEqual(self.add("end",{},"end",self.guest).status_code,403);self.add("end",{},"stop")
        self.assertEqual(self.add("chat",{"text":"hello"},"new").status_code,409)
        self.assertEqual(self.client.get(self.url("analytics"),headers=self.hdr(self.host)).json()["tasks"],1)
        self.add("complete",{"id":"auto-c1","done":True},"check")
        self.assertEqual(self.client.get(self.url("analytics"),headers=self.hdr(self.guest)).json()["complete"],1)
    def test_recording_and_range(self):
        mem=io.BytesIO()
        with wave.open(mem,"wb") as w:w.setnchannels(1);w.setsampwidth(2);w.setframerate(16000);w.writeframes(bytes(800))
        url=self.url("clips/clip1")
        r=self.client.put(url+"?start=0&end=0.02",headers={**self.hdr(self.host),"Content-Type":"audio/wav"},content=mem.getvalue());self.assertEqual(r.status_code,200,r.text)
        self.assertEqual(self.client.get(url,headers=self.hdr(self.guest)).content,mem.getvalue())
        self.assertEqual(self.client.get(url,headers=self.hdr(self.create("Other"))).status_code,403)
        self.assertEqual(self.client.get("/media/midnight-wave.webp",headers={"Range":"bytes=10-49"}).status_code,206)
    def test_websocket_updates_and_stt_configuration(self):
        with self.client.websocket_connect(self.url("ws")) as ws:
            ws.send_json({"token":self.guest["token"],"purpose":"events","after":0})
            self.assertEqual(ws.receive_json()["room"]["title"],"Planning")
            self.add("chat",{"text":"Ready for the pilot"},"chat")
            self.assertEqual(ws.receive_json()["events"][0]["data"]["text"],"Ready for the pilot")
        with self.client.websocket_connect(self.url("ws")) as ws:
            ws.send_json({"token":self.host["token"],"purpose":"audio"});self.assertEqual(ws.receive_json()["type"],"error")
    def test_livekit_join_grant(self):
        import jwt
        with patch.dict(os.environ,{"LIVEKIT_URL":"wss://media.example","LIVEKIT_API_KEY":"fixture","LIVEKIT_API_SECRET":"local-test-secret-at-least-32-bytes"}):
            r=self.client.get(self.url("connection"),headers=self.hdr(self.guest)).json()
            claims=jwt.decode(r["token"],os.environ["LIVEKIT_API_SECRET"],algorithms=["HS256"])
            self.assertEqual(claims["video"]["room"],"cq-"+self.host["id"]);self.assertEqual(claims["sub"],self.guest["pid"])
    def test_room_capacity(self):
        for n in range(6):self.assertEqual(self.client.post(self.url("join"),json={"name":str(n),"invite":self.host["invite"]}).status_code,200)
        self.assertEqual(self.client.post(self.url("join"),json={"name":"extra","invite":self.host["invite"]}).status_code,409)
        self.add("leave",{},"bye",self.guest)
        self.assertEqual(self.client.post(self.url("join"),json={"name":"next","invite":self.host["invite"]}).status_code,200)
        self.assertEqual(self.client.get(self.url("events?present=true"),headers=self.hdr(self.guest)).status_code,409)


class SpeechTests(unittest.TestCase):
    def test_distinct_voices_on_shared_microphone(self):
        from backend.cuepoint.speech import speaker_turns
        words=[{"start":0,"end":.4,"word":"send","speaker":0},{"start":.4,"end":.7,"word":"it","speaker":0},{"start":1,"end":1.5,"word":"okay","punctuated_word":"Okay.","speaker":1}]
        part={"channel":{"alternatives":[{"transcript":"Send it. Okay.","words":words}]},"start":0,"duration":1.5}
        self.assertEqual(list(speaker_turns(part)),[("send it",0,.7,0),("Okay.",1,1.5,1)])
