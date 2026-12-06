"""Optional real WebRTC media test. Install aiortc to enable it."""
import asyncio
import importlib.util
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from fastapi.testclient import TestClient
from backend.cuepoint import database
from backend.cuepoint.api import app

@unittest.skipUnless(importlib.util.find_spec("aiortc"),"optional aiortc test dependency")
class MediaTest(unittest.IsolatedAsyncioTestCase):
    async def test_two_peer_audio_and_video_through_meeting_signaling(self):
        from aiortc import AudioStreamTrack,VideoStreamTrack,RTCPeerConnection,RTCConfiguration,RTCSessionDescription
        
        with tempfile.TemporaryDirectory() as tmp,patch.object(database,"DATA",Path(tmp)),patch.dict(os.environ,{"CUEPOINT_HOST_CODE":""}),TestClient(app) as c:
            a=c.post("/api/rooms",json={"name":"Host","title":"Media validation"}).json()
            root="/api/rooms/"+a["id"]+"/"
            b=c.post(root+"join",json={"name":"Guest","invite":a["invite"]}).json()
            # This is a two-peer loopback test and must not enumerate external interfaces.
            local=patch("aioice.ice.get_host_addresses",return_value=["127.0.0.1"]);local.start();self.addCleanup(local.stop)
            pa,pb=(RTCPeerConnection(RTCConfiguration(iceServers=[])) for _ in range(2));streams={}
            @pb.on("track")
            def track(t):streams[t.kind]=t
            def signal(sender,to,desc):
                post=c.post(root+"events",headers={"Authorization":"Bearer "+sender["token"]},json={"nonce":"signal-"+sender["pid"],"kind":"signal","target":to["pid"],"data":{"epoch":"unit","description":{"type":desc.type,"sdp":desc.sdp}}})
                self.assertEqual(post.status_code,200,post.text)
                events=c.get(root+"events",headers={"Authorization":"Bearer "+to["token"]}).json()["events"]
                return RTCSessionDescription(**events[-1]["data"]["description"])
            try:
                pa.addTrack(AudioStreamTrack());pa.addTrack(VideoStreamTrack())
                await pa.setLocalDescription(await pa.createOffer());await pb.setRemoteDescription(signal(a,b,pa.localDescription))
                await pb.setLocalDescription(await pb.createAnswer());await pa.setRemoteDescription(signal(b,a,pb.localDescription))
                audio,video=await asyncio.wait_for(asyncio.gather(streams["audio"].recv(),streams["video"].recv()),10)
                self.assertGreater(audio.samples,0);self.assertGreater(video.width,0);self.assertEqual(pa.connectionState,"connected")
            finally:await asyncio.gather(pa.close(),pb.close())

