import config from "../backend/cuepoint/kid-model.json";
import { retrieve } from "../frontend/src/domain.mjs";

export const kidAvailable = env => Boolean(env.GEMINI_API_KEY || env.LLM_API_KEY || env.OPENAI_API_KEY);

export async function captionText(q, room, who, refs, since, fail) {
  const marks = refs.map(() => "?").join(",");
  const rows = (await q(`SELECT data FROM events WHERE room=? AND who=? AND kind='caption' AND at>=?
    AND nonce IN (${marks}) ORDER BY seq`, room, who, since, ...refs).all()).results;
  if (rows.length !== refs.length) fail(422, "The live caption for this question is unavailable.");
  return rows.map(r => JSON.parse(r.data).text).join(" ").slice(0, 6000);
}

export async function kidAnswer({env, db, q, room, person, input, fail, request}) {
  const {seq} = input;
  const now = Date.now() / 1000;
  if (!Number.isSafeInteger(seq) || seq < 1) fail(422, "Choose a question from this call.");
  if (room.ended || person.departed || person.seen < now - 60) fail(409, "Join the live meeting to use Kid.");
  const rid = room.id, pid = person.id;
  const state = await q(`SELECT kind,data FROM events WHERE room=? AND who=? AND kind IN ('kid_state','ready','leave')
    ORDER BY seq DESC LIMIT 1`, rid, pid).first();
  if (state?.kind !== "kid_state" || !JSON.parse(state.data).enabled) fail(409, "Turn on Kid to receive an answer.");
  const ev = await q(`SELECT e.who,e.target,e.data,e.at,m.name FROM events e JOIN members m ON m.id=e.who
    WHERE e.seq=? AND e.room=? AND e.kind='kid_question'`, seq, rid).first();
  if (!ev || ev.who === pid || (ev.target && ev.target !== pid)) fail(404, "This question is unavailable to you.");
  if (ev.at < now - 300) fail(410, "This live question has expired.");
  if (!ev.target && input.claim !== true) fail(409, "Choose Answer this to take the open question.");
  if (!kidAvailable(env)) fail(503, "Kid needs a model connection. Set GEMINI_API_KEY on the meeting server.");
  const details = JSON.parse(ev.data);
  const question = await captionText(q, rid, ev.who, details.refs, ev.at - 180, fail);
  // The claim and its usage record see one consistent owner under competing requests.
  const attempt = crypto.randomUUID();
  const results = await db.batch([
    q(`INSERT INTO events(room,who,kind,at,data,target,nonce) SELECT ?,?,'kid_use',?,'{}',?,?
       WHERE EXISTS(SELECT 1 FROM events WHERE seq=? AND room=? AND (target=? OR (target='' AND ?=1)))
       AND EXISTS(SELECT 1 FROM rooms WHERE id=? AND ended IS NULL)
       AND (SELECT count(*) FROM events WHERE room=? AND who=? AND kind='kid_use' AND at>?)<8`,
       rid, pid, now, pid, attempt, seq, rid, pid, input.claim === true ? 1 : 0, rid, rid, pid, now-60),
    q(`INSERT INTO events(room,who,kind,at,data,nonce) SELECT ?,?,'kid_taken',?,?,?
       WHERE EXISTS(SELECT 1 FROM events WHERE seq=? AND room=? AND target='')
       AND EXISTS(SELECT 1 FROM events WHERE room=? AND who=? AND nonce=?)`,
       rid, ev.who, now, JSON.stringify({seq}), crypto.randomUUID(), seq, rid, rid, pid, attempt),
    q(`UPDATE events SET target=? WHERE seq=? AND room=? AND target=''
       AND EXISTS(SELECT 1 FROM events WHERE room=? AND who=? AND nonce=?)`, pid, seq, rid, rid, pid, attempt),
    q("SELECT target FROM events WHERE seq=? AND room=?", seq, rid)
  ]);
  if (results[3].results[0]?.target && results[3].results[0].target !== pid) fail(409, "Another participant took this question.");
  if (!results[0].meta.changes) fail(429, "Kid is handling several questions. Try again in a minute.");
  let sources = [];
  if (input.docs === true) {
    const rows = (await q("SELECT nonce,data FROM events WHERE room=? AND kind='doc' ORDER BY seq DESC LIMIT 32", rid).all()).results;
    const passages = rows.flatMap(r => {
      const doc = JSON.parse(r.data);
      return (doc.text.match(/[\s\S]{1,700}/g) || []).map(text => ({id:r.nonce, kind:"doc", title:doc.title, text}));
    });
    sources = retrieve(question, passages);
  }
  const gemini = env.GEMINI_API_KEY;
  const base = gemini ? config.geminiBase : (env.LLM_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
  const model = env.KID_MODEL || (gemini ? config.geminiModel : env.LLM_MODEL || "gpt-4o-mini");
  const messages = [{role:"system", content:config.system}, {role:"user", content:JSON.stringify({
    question, earlier_exchange:details.earlier, sources:sources.map(({title,text}, i) => ({number:i+1,title,text}))
  })}];
  let upstream;
  try {
    upstream = await fetch(base + "/chat/completions", {method:"POST",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(90000)]),
      headers:{Authorization:"Bearer " + (gemini || env.LLM_API_KEY || env.OPENAI_API_KEY), "Content-Type":"application/json"},
      body:JSON.stringify({model, messages, stream:true, max_tokens:4096})});
  } catch { fail(502, "The model could not respond. Try again."); }
  if (!upstream.ok || !upstream.headers.get("Content-Type")?.includes("text/event-stream")) {
    await upstream.body?.cancel();
    if (upstream.status === 429) fail(429, "The model reached its quota. Check the provider quota or try again shortly.");
    fail(502, "Check the model connection, API key and model name on the meeting server.");
  }
  const reader = upstream.body.getReader();
  const meta = {question, speaker:ev.name, sources};
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("event: question\ndata: " + JSON.stringify(meta) + "\n\n"));
    },
    async pull(controller) {
      const {done, value} = await reader.read();
      if (done) controller.close(); else controller.enqueue(value);
    },
    cancel(reason) { return reader.cancel(reason); }
  });
  return new Response(stream, {headers:{"Content-Type":"text/event-stream","Cache-Control":"private, no-store, no-transform"}});
}
