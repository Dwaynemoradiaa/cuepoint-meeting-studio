"""English transcription on the meeting server, using one shared acoustic model."""
import asyncio
import json
import os
from functools import lru_cache
from importlib.util import find_spec
from pathlib import Path

from starlette.concurrency import run_in_threadpool


_model_lock = asyncio.Lock()
# Leave room for the meeting server on the 512 MiB Render instance.
try:
    _slots = asyncio.Semaphore(int(os.getenv("CUEPOINT_CAPTION_STREAMS", "3")))
except ValueError:
    _slots = asyncio.Semaphore(3)


def available():
    path = os.getenv("CUEPOINT_CAPTION_MODEL")
    return bool(path and (Path(path) / "am/final.mdl").is_file() and find_spec("vosk"))


@lru_cache(maxsize=1)
def load_model(path):
    from vosk import Model, SetLogLevel
    SetLogLevel(-1)
    return Model(path)


async def stream(ws, ready, commit, notice=""):
    if not available():
        await ws.send_json({"type": "error", "message": "English captions are unavailable on this server."})
        return
    if _slots.locked():
        await ws.send_json({"type": "error", "message": "All English caption streams are busy. Try again when another speaker stops captions."})
        return

    from vosk import KaldiRecognizer
    async with _slots:
        async with _model_lock:
            model = await run_in_threadpool(load_model, os.environ["CUEPOINT_CAPTION_MODEL"])
        recognizer = await run_in_threadpool(KaldiRecognizer, model, 16000)
        recognizer.SetWords(True)
        await ready("local", notice)
        partial = ""

        async def final(result):
            phrase = json.loads(result)
            words = phrase.get("result")
            if words:
                await commit(phrase["text"], words[0]["start"], words[-1]["end"], "Cuepoint English")

        while True:
            message = await ws.receive()
            if message["type"] == "websocket.disconnect":
                return
            if message.get("text") == "stop":
                await final(await run_in_threadpool(recognizer.FinalResult))
                return
            pcm = message.get("bytes")
            if not pcm:
                continue
            if len(pcm) > 64000 or len(pcm) % 2:
                await ws.send_json({"type": "error", "message": "Invalid microphone audio frame."})
                return
            if await run_in_threadpool(recognizer.AcceptWaveform, pcm):
                await final(recognizer.Result())
                partial = ""
            else:
                text = json.loads(recognizer.PartialResult()).get("partial", "")
                if text and text != partial:
                    await ws.send_json({"type": "partial", "text": text[:4000]})
                partial = text
