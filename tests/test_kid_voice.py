"""Exercise real local WebSockets with a stand-in for the upstream speech provider."""
import asyncio
import base64
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch
from urllib.parse import parse_qs, urlsplit

from fastapi.testclient import TestClient
from websockets.asyncio.server import serve
from backend.cuepoint import database, speech
from backend.cuepoint.api import app


class KidVoiceTests(unittest.IsolatedAsyncioTestCase):
    async def test_audio_frames_produce_interim_and_authenticated_final_caption(self):
        pcm = b"\x00\x00" * 1600
        sent = []
        async def model(socket):
            self.assertEqual(parse_qs(urlsplit(socket.request.path).query), {"key": ["fixture+with/symbols="]})
            setup = json.loads(await socket.recv())["setup"]
            self.assertEqual(setup["model"], "models/gemini-3.5-transcribe-live")
            self.assertEqual(setup["generationConfig"]["responseModalities"], ["TEXT"])
            await socket.send(json.dumps({"setupComplete":{}}))
            frame = json.loads(await socket.recv())["realtimeInput"]["audio"]
            sent.append(base64.b64decode(frame["data"]))
            self.assertEqual(frame["mimeType"], "audio/pcm;rate=16000")
            await socket.send(json.dumps({"serverContent":{"interimInputTranscription":{"text":"Host, what"}}}))
            await socket.send(json.dumps({"serverContent":{"inputTranscription":{"text":"Host, what is a queue?"}}}))
            self.assertTrue(json.loads(await socket.recv())["realtimeInput"]["audioStreamEnd"])

        def participant():
            with TestClient(app) as client:
                status = client.get("/api/status").json()
                self.assertEqual(status["transcription"], "gemini")
                self.assertTrue(status["kid"])
                member = client.post("/api/rooms",json={"name":"Priya","title":"Voice"}).json()
                root = "/api/rooms/" + member["id"]
                with client.websocket_connect(root + "/ws") as ws:
                    ws.send_json({"token":member["token"],"purpose":"audio"})
                    self.assertEqual(ws.receive_json()["type"],"ready")
                    ws.send_bytes(pcm)
                    self.assertEqual(ws.receive_json(), {"type":"partial","text":"Host, what"})
                    final = ws.receive_json()
                    self.assertEqual(final["type"], "final")
                    ws.send_text("stop")
                    rows = client.get(root+"/events",headers={"Authorization":"Bearer "+member["token"]}).json()["events"]
                    self.assertEqual(len(rows),1)
                    event = rows[0]
                    self.assertEqual((event["who"],event["kind"],event["nonce"]),(member["pid"],"caption",final["nonce"]))
                    self.assertEqual(event["data"]["text"],"Host, what is a queue?")

        async with serve(model,"127.0.0.1",0) as server:
            port = server.sockets[0].getsockname()[1]
            with (tempfile.TemporaryDirectory() as tmp, patch.object(database,"DATA",Path(tmp)),
                  patch.object(speech,"GEMINI_LIVE_URL",f"ws://127.0.0.1:{port}"),
                  patch.dict(os.environ,{"STT_PROVIDER":"","GEMINI_API_KEY":"fixture+with/symbols=","DEEPGRAM_API_KEY":"","CUEPOINT_HOST_CODE":"",
                                         "NO_PROXY":"127.0.0.1,localhost","no_proxy":"127.0.0.1,localhost"})):
                await asyncio.wait_for(asyncio.to_thread(participant),15)
            self.assertEqual(sent,[pcm])

    async def test_rejected_credentials_report_cause_and_fallback_requires_opt_in(self):
        async def reject(socket):
            await socket.recv()
            await socket.close(1008, "API key not valid: confidential-fixture")

        async def local(ws, ready, commit, notice):
            await ready("local", notice)

        async with serve(reject, "127.0.0.1", 0) as server:
            url = f"ws://127.0.0.1:{server.sockets[0].getsockname()[1]}"
            with (patch.object(speech, "GEMINI_LIVE_URL", url),
                  patch.dict(os.environ, {"STT_PROVIDER":"gemini", "GEMINI_API_KEY":"not-a-real-key",
                                          "NO_PROXY":"127.0.0.1", "no_proxy":"127.0.0.1"}),
                  patch.object(speech.local_captions, "available", return_value=True),
                  patch.object(speech.local_captions, "stream", side_effect=local) as stream):
                ws = AsyncMock()
                await speech.transcribe(ws, "room", "member", {"created":0})
                error = ws.send_json.await_args.args[0]
                self.assertEqual(error["type"], "error")
                self.assertIn("rejected", error["message"])
                self.assertNotIn("confidential", str(error))
                stream.assert_not_awaited()
                await speech.transcribe(ws, "room", "member", {"created":0}, "gemini-local")
                ready = ws.send_json.await_args.args[0]
                self.assertEqual(ready["provider"], "local")
                self.assertIn("English captions", ready["notice"])
