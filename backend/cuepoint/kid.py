"""A Kid answer is streamed on the recipient's request and never enters the room log."""
import asyncio
import json
import logging
import os
import time
import uuid
from pathlib import Path

import httpx
from fastapi.responses import StreamingResponse
from starlette.concurrency import run_in_threadpool

from . import database, gemini_errors, rooms
from .copilot import rank

MODEL = json.loads(Path(__file__).with_name("kid-model.json").read_text())
_key_lock = asyncio.Lock()
_key_check = (None, 0.0, "")


def provider():
    gemini = os.getenv("GEMINI_API_KEY", "").strip()
    if gemini:
        return gemini, MODEL["geminiBase"], os.getenv("KID_MODEL") or MODEL["geminiModel"]
    return (
        os.getenv("LLM_API_KEY") or os.getenv("OPENAI_API_KEY"),
        os.getenv("LLM_BASE_URL", "https://api.openai.com/v1").rstrip("/"),
        os.getenv("KID_MODEL") or os.getenv("LLM_MODEL") or "gpt-4o-mini",
    )


async def check_gemini_key():
    """Catch explicit credential rejections before enabling Kid. Listing models generates no answer."""
    global _key_check
    key = os.getenv("GEMINI_API_KEY", "").strip()
    if not key:
        return
    async with _key_lock:
        fingerprint, expires, problem = _key_check
        if fingerprint != hash(key) or expires < time.monotonic():
            problem, ttl = "", 30
            try:
                async with httpx.AsyncClient(timeout=4) as client:
                    result = await client.get("https://generativelanguage.googleapis.com/v1beta/models",
                                              params={"pageSize": 1}, headers={"x-goog-api-key": key})
                if result.is_success:
                    ttl = 300
                elif gemini_errors.rejected_key(result.status_code, result.text):
                    problem = gemini_errors.describe(result.status_code, result.text)
                    logging.getLogger(__name__).warning("Kid connection: %s", problem)
            except httpx.HTTPError:
                # A temporary outage or restricted metadata endpoint can still permit generation.
                pass
            _key_check = (hash(key), time.monotonic() + ttl, problem)
    if problem:
        rooms.fail(503, problem)


def source_passages(db, rid, question):
    rows = db.many("SELECT nonce,data FROM events WHERE room=? AND kind='doc' ORDER BY seq DESC LIMIT 32", (rid,))
    passages = []
    for row in rows:
        doc = json.loads(row["data"])
        for start in range(0, len(doc["text"]), 640):
            passages.append({"id": row["nonce"], "kind": "doc", "title": doc["title"], "text": doc["text"][start:start + 700]})
    return rank(question, passages)


def prepare(rid, token, request):
    seq = request.get("seq")
    if type(seq) is not int or not 0 < seq < 2**53:
        rooms.fail(422, "Choose a question from this call.")
    now = time.time()
    with database.session(write=True) as db:
        person = rooms.member(db, rid, token)
        room = rooms.get_room(db, rid, lock=True)
        pid = person["id"]
        if room["ended"] or person["departed"] or person["seen"] < now - 60:
            rooms.fail(409, "Join the live meeting to use Kid.")
        state = db.one("""SELECT kind,data FROM events WHERE room=? AND who=? AND kind IN ('kid_state','ready','leave')
                          ORDER BY seq DESC LIMIT 1""", (rid, pid))
        if not state or state["kind"] != "kid_state" or not json.loads(state["data"]).get("enabled"):
            rooms.fail(409, "Turn on Kid to receive an answer.")
        event = db.one("""SELECT e.who,e.target,e.data,e.at,m.name FROM events e JOIN members m ON m.id=e.who
                          WHERE e.seq=? AND e.room=? AND e.kind='kid_question'""", (seq, rid))
        if not event or event["who"] == pid or event["target"] not in ("", pid):
            rooms.fail(404, "This question is unavailable to you.")
        if event["at"] < now - 300:
            rooms.fail(410, "This live question has expired.")
        if not event["target"] and request.get("claim") is not True:
            rooms.fail(409, "Choose Answer this to take the open question.")
        if not provider()[0]:
            rooms.fail(503, "Kid needs a model connection. Set GEMINI_API_KEY on the meeting server.")
        attempts = db.one("SELECT COUNT(*) AS n FROM events WHERE room=? AND who=? AND kind='kid_use' AND at>?",
                          (rid, pid, now - 60))
        if attempts["n"] >= 8:
            rooms.fail(429, "Kid is handling several questions. Try again in a minute.")
        details = json.loads(event["data"])
        question = rooms.caption_text(db, rid, event["who"], details["refs"], event["at"] - 180)
        if not event["target"]:
            db.execute("UPDATE events SET target=? WHERE room=? AND seq=? AND target=''", (pid, rid, seq))
            # Withdraw the open prompt without publishing the recipient's identity.
            db.execute("INSERT INTO events(room,who,kind,at,data,nonce) VALUES(?,?,'kid_taken',?,?,?)",
                       (rid, event["who"], now, json.dumps({"seq": seq}), uuid.uuid4().hex))
        db.execute("INSERT INTO events(room,who,kind,at,data,target,nonce) VALUES(?,?,'kid_use',?,'{}',?,?)",
                   (rid, pid, now, pid, uuid.uuid4().hex))
        docs = source_passages(db, rid, question) if request.get("docs") is True else []
        return {"question": question, "speaker": event["name"], "earlier": details.get("earlier", ""), "sources": docs}


def stream_error(status):
    if status == 429:
        return "The model reached its quota. Try again shortly or check the provider quota."
    if status in (400, 401, 403, 404):
        return "Check the model name and API key on the meeting server."
    return "The model could not respond. Try again."


async def stream_answer(rid, token, request):
    info = await run_in_threadpool(prepare, rid, token, request)
    key, base, model = provider()
    messages = [
        {"role": "system", "content": MODEL["system"]},
        {"role": "user", "content": json.dumps({"question": info["question"], "earlier_exchange": info["earlier"],
          "sources": [dict(number=i, title=s["title"], text=s["text"]) for i, s in enumerate(info["sources"], 1)]},
          ensure_ascii=False)},
    ]
    client = httpx.AsyncClient(timeout=httpx.Timeout(50, connect=8))
    try:
        req = client.build_request("POST", base + "/chat/completions", headers={"Authorization": "Bearer " + key},
                                   json={"model": model, "stream": True, "messages": messages, "max_tokens": 4096})
        upstream = await client.send(req, stream=True)
    except httpx.HTTPError:
        await client.aclose()
        rooms.fail(502, stream_error(502))
    if upstream.is_error or "text/event-stream" not in upstream.headers.get("content-type", ""):
        message = stream_error(upstream.status_code)
        try:
            if base == MODEL["geminiBase"]:
                detail = (await upstream.aread())[:8192].decode("utf-8", errors="replace")
                message = gemini_errors.describe(upstream.status_code, detail)
                logging.getLogger(__name__).warning("Gemini answers (HTTP %d): %s", upstream.status_code, message)
        except httpx.HTTPError:
            pass
        finally:
            await upstream.aclose()
            await client.aclose()
        rooms.fail(429 if upstream.status_code == 429 else 502, message)

    async def chunks():
        try:
            meta = {k: info[k] for k in ("question", "speaker", "sources")}
            yield "event: question\ndata: " + json.dumps(meta, ensure_ascii=False) + "\n\n"
            async for chunk in upstream.aiter_bytes():
                yield chunk
        except httpx.HTTPError:
            yield '\n\nevent: interrupted\ndata: {"error":"Interrupted stream"}\n\n'
        finally:
            await upstream.aclose()
            await client.aclose()

    return StreamingResponse(chunks(), media_type="text/event-stream",
                             headers={"Cache-Control": "private, no-store, no-transform", "X-Accel-Buffering": "no"})
