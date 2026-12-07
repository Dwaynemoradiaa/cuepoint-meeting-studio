import json
import os
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient
from backend.cuepoint import database, kid
from backend.cuepoint.api import app


class KidTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        files = patch.object(database, "DATA", Path(directory.name))
        files.start()
        self.addCleanup(files.stop)
        config = patch.dict(os.environ, {"GEMINI_API_KEY": "test-only", "CUEPOINT_HOST_CODE": "", "KID_MODEL": "", "REDIS_URL": ""})
        config.start()
        self.addCleanup(config.stop)
        self.client = TestClient(app)
        self.client.__enter__()
        self.addCleanup(self.client.__exit__, None, None, None)
        self.host = self.client.post("/api/rooms", json={"name":"Rohit","title":"Kid test"}).json()
        self.root = "/api/rooms/" + self.host["id"] + "/"
        self.a, self.b = [self.client.post(self.root + "join", json={"name":name,"invite":self.host["invite"]}).json() for name in ("Priya","Maya")]
        self.requests = []
        self.metadata = httpx.Response(200, json={"models":[]})
        self.metadata_calls = 0
        initial_check = patch.object(kid, "_key_check", (None, 0.0, ""))
        initial_check.start()
        self.addCleanup(initial_check.stop)
        factory = httpx.AsyncClient

        def upstream(request):
            if request.method == "GET":
                self.metadata_calls += 1
                return self.metadata
            body = json.loads(request.content)
            self.requests.append(body)
            assert str(request.url) == kid.MODEL["geminiBase"] + "/chat/completions"
            assert request.headers["Authorization"] == "Bearer test-only" and body["stream"]
            return httpx.Response(200, headers={"Content-Type":"text/event-stream"},
                                  content='data: {"choices":[{"delta":{"content":"PRIVATE-SUGGESTION"}}]}\n\ndata: [DONE]\n\n')
        model = patch.object(kid.httpx, "AsyncClient", lambda **kw: factory(transport=httpx.MockTransport(upstream), **kw))
        model.start()
        self.addCleanup(model.stop)
        for who in (self.host,self.a,self.b):
            self.add(who,"kid_state",{"enabled":True},"enable")
        self.add(self.host,"caption",{"start":0,"end":0,"text":"How does the release queue work?"},"q")

    def post(self, person, path, data):
        return self.client.post(self.root+path, json=data, headers={"Authorization":"Bearer "+person["token"]})

    def add(self, person, kind, data, nonce, target=""):
        return self.post(person,"events",{"kind":kind,"data":data,"nonce":nonce,"target":target})

    def question(self,target=""):
        res = self.add(self.host,"kid_question",{"refs":["q"],"turn":"turn1"},"ask",target)
        self.assertEqual(res.status_code,200,res.text)
        return res.json()["seq"]

    def events(self, person):
        return self.client.get(self.root+"events",headers={"Authorization":"Bearer "+person["token"]}).json()["events"]

    def test_recipient_only_and_no_answer_in_transcript(self):
        seq = self.question(self.a["pid"])
        self.assertEqual(self.add(self.host,"kid_preview",{"turn":"t","text":"How does"},"preview",self.a["pid"]).status_code,200)
        for person in (self.host,self.b):
            self.assertEqual(self.post(person,"kid",{"seq":seq,"claim":True}).status_code,404)
            self.assertFalse(any(e["kind"] in ("kid_question","kid_preview") for e in self.events(person)))
        result = self.post(self.a,"kid",{"seq":seq})
        self.assertEqual(result.status_code,200,result.text)
        self.assertIn("PRIVATE-SUGGESTION",result.text)
        self.assertIn("no-store",result.headers["Cache-Control"])
        self.assertNotIn("PRIVATE-SUGGESTION",str(self.events(self.a)))
        self.assertFalse(any(e["kind"]=="kid_use" for e in self.events(self.a)))
        self.assertEqual(json.loads(self.requests[0]["messages"][1]["content"])["sources"],[])
        self.assertEqual(self.requests[0]["model"],"gemini-flash-latest")

    def test_claim_is_exclusive_even_when_requests_overlap(self):
        seq = self.question()
        self.assertEqual(self.post(self.a,"kid",{"seq":seq}).status_code,409)
        with ThreadPoolExecutor(max_workers=2) as pool:
            codes = list(pool.map(lambda p: self.post(p,"kid",{"seq":seq,"claim":True}).status_code,(self.a,self.b)))
        self.assertEqual(sorted(codes),[200,404])
        self.assertEqual(len(self.requests),1)

    def test_docs_opt_in_host_answers_and_api_key_failure(self):
        seq = self.question(self.b["pid"])
        self.add(self.host,"doc",{"title":"Release queue","text":"The queue handles 12 requests at once."},"doc")
        self.assertIn("12 requests",self.post(self.b,"kid",{"seq":seq,"docs":True}).text)
        self.assertTrue(json.loads(self.requests[-1]["messages"][1]["content"])["sources"])
        self.add(self.a,"caption",{"start":0,"end":0,"text":"Host, can you explain caching?"},"other")
        other = self.add(self.a,"kid_question",{"refs":["other"],"turn":"t2"},"ask2",self.host["pid"]).json()["seq"]
        self.assertEqual(self.post(self.host,"kid",{"seq":other}).status_code,200)
        self.add(self.host,"kid_state",{"enabled":False},"off")
        self.assertEqual(self.post(self.host,"kid",{"seq":other}).status_code,409)
        with patch.dict(os.environ,{"GEMINI_API_KEY":"","LLM_API_KEY":"","OPENAI_API_KEY":""}):
            self.assertFalse(self.client.get("/api/status").json()["kid"])
            self.assertEqual(self.post(self.b,"kid",{"seq":seq}).status_code,503)

    def test_invalid_key_never_enables_kid_or_exposes_provider_error_body(self):
        self.assertEqual(self.metadata_calls, 1)
        self.add(self.host, "kid_state", {"enabled":False}, "off")
        self.metadata = httpx.Response(400, json={"error":{"message":"API_KEY_INVALID private-value"}})
        with patch.dict(os.environ, {"GEMINI_API_KEY":"replacement"}):
            res = self.add(self.host, "kid_state", {"enabled":True}, "on2")
            self.assertEqual(res.status_code, 503)
            self.assertIn("Google rejected", res.json()["detail"])
            self.assertNotIn("private-value", res.text)
            self.assertFalse(any(row["nonce"]=="on2" for row in self.events(self.host)))

    def test_reject_unowned_captions_and_closed_calls(self):
        self.assertEqual(self.add(self.a,"kid_question",{"refs":["q"],"turn":"other"},"bad",self.b["pid"]).status_code,422)
        self.assertEqual(self.add(self.host,"kid_preview",{"turn":"t","text":"draft"},"bad").status_code,422)
        seq = self.question(self.b["pid"])
        self.add(self.host,"end",{},"done")
        self.assertEqual(self.post(self.b,"kid",{"seq":seq}).status_code,409)
