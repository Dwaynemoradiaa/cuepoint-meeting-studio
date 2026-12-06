import { useEffect, useRef, useState } from "react";
import { send } from "./client.js";
import { SpokenQuestions } from "./kid-routing.mjs";
import { readAnswer } from "./kid-stream.mjs";

export function useKid(session, reveal) {
  const [opened, setOpen] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [items, setItems] = useState([]);
  const [selected, select] = useState(0);
  const [offer, setOffer] = useState(null);
  const [preview, setPreview] = useState(null);
  const [docs, setDocs] = useState(false);
  const [notice, setNotice] = useState("");
  const state = useRef({
    since:Infinity, roster:{people:[],enabled:{}}, queue:[], active:new Map(), revisions:new Map(), expired:null, settledTurns:new Set(),
    seen:new Set(), alive:true, offer:null
  }).current;
  state.reveal = reveal;
  const [listener] = useState(() => new SpokenQuestions(session.pid, () => state.roster,
    (kind,data,target) => send(session,kind,data,target),
    () => { if (state.alive) setNotice("A question update could not be delivered. Check your connection."); }
  ));

  function open() { state.reveal(); setOpen(true); }
  function patch(seq, delta) {
    if (state.alive) setItems(previous => previous.map(item => item.seq === seq ? {...item, ...delta} : item));
  }
  function clearPreview() {
    clearTimeout(state.expired);
    setPreview(null);
  }
  function cancelAll() {
    state.queue.length = 0;
    for (const abort of state.active.values()) abort.abort();
    state.active.clear();
    state.settledTurns.clear();
    clearTimeout(state.expired);
    clearTimeout(state.offerTimer);
    state.offer = null;
    state.seen.clear();
  }
  useEffect(() => {
    state.alive = true;
    return () => {
      state.alive = false;
      state.since = Infinity;
      cancelAll();
      listener.reset();
    };
  }, [listener, state]);

  async function toggle(on) {
    if (state.switching) return;
    state.switching = true;
    setSwitching(true);
    setNotice("");
    try {
      const ack = await send(session, "kid_state", {enabled:on});
      if (!state.alive) return;
      state.since = on ? ack.seq : Infinity;
      setEnabled(on);
      if (!on) {
        cancelAll(); setItems([]); select(0); setOffer(null); clearPreview();
      }
    } catch (e) {
      if (state.alive) setNotice(e.message);
    } finally {
      state.switching = false;
      if (state.alive) setSwitching(false);
    }
  }

  async function drain() {
    if (state.active.size >= 2 || !state.queue.length || state.since === Infinity) return;
    const entry = state.queue.shift();
    const abort = new AbortController();
    state.active.set(entry.seq, abort);
    patch(entry.seq, {phase:"connecting", text:"", error:"", sources:[]});
    try {
      const res = await fetch("/api/rooms/" + session.id + "/kid", {
        method:"POST", headers:{Authorization:"Bearer " + session.token, "Content-Type":"application/json"},
        body:JSON.stringify({seq:entry.seq, claim:entry.claim, docs:entry.docs}), signal:abort.signal, cache:"no-store"
      });
      let text = "";
      await readAnswer(res, meta => {
        if (abort.signal.aborted) return;
        if (entry.claim) listener.heardFrom(entry.who, meta.question);
        patch(entry.seq, {question:meta.question, speaker:meta.speaker, sources:meta.sources, phase:"writing"});
      }, chunk => {
        if (!abort.signal.aborted) patch(entry.seq, {text:text += chunk});
      });
      if (!abort.signal.aborted) patch(entry.seq, {phase:"ready"});
    } catch (e) {
      if (!abort.signal.aborted) patch(entry.seq, {phase:"error", error:e.message || "The answer was interrupted."});
    } finally {
      if (state.active.get(entry.seq) === abort) {
        state.active.delete(entry.seq);
        drain();
      }
    }
  }
  function ask(entry, retry = false) {
    if (state.since === Infinity || (!retry && state.seen.has(entry.seq))) return;
    if (state.active.has(entry.seq) || state.queue.some(e => e.seq === entry.seq)) return;
    if (state.queue.length >= 8) { setNotice("Kid is still answering the last few questions."); return; }
    state.seen.add(entry.seq);
    const item = {...entry, docs:state.docs === true, phase:"queued", text:"", sources:[], error:""};
    setItems(prev => [item, ...prev.filter(i => i.seq !== item.seq)].slice(0,12));
    select(item.seq);
    state.queue.push(item);
    open();
    drain();
  }
  function takeOffer() {
    if (!state.offer) return;
    const entry = state.offer;
    clearTimeout(state.offerTimer);
    state.offer = null; setOffer(null);
    ask({...entry, claim:true});
  }
  function stop() {
    if (state.active.has(selected)) {
      state.active.get(selected).abort();
    } else { state.queue = state.queue.filter(e => e.seq !== selected); }
    patch(selected, {phase:"stopped"});
  }

  function frame(f, model) {
    const now = f.serverNow ?? Date.now()/1000;
    state.roster = {people:model.speakers.filter(p => !p.departed && p.seen > now-60), enabled:model.kid};
    for (const e of f.events) {
      if (e.kind === "caption") {
        state.revisions.set(e.who + "/" + e.nonce, e.data.text);
        if (state.revisions.size > 160) state.revisions.delete(state.revisions.keys().next().value);
        if (now-e.at < 5) listener.observeCaption(e.who, e.data.text);
      }
      if (e.seq <= state.since || e.who === session.pid || model.ended) continue;
      if (e.kind === "kid_taken" && state.offer?.seq === e.data.seq) {
        clearTimeout(state.offerTimer);
        state.offer = null;
        setOffer(null);
      }
      if (e.kind !== "kid_preview" && e.kind !== "kid_question") continue;
      const speaker = model.speakers.find(p => p.id === e.who)?.name || "Participant";
      const turnKey = e.who + "/" + e.data.turn;
      if (e.kind === "kid_preview" && e.target === session.pid && now-e.at < 8 && !state.settledTurns.has(turnKey)) {
        if (e.data.text) {
          if (state.previewTurn !== e.data.turn) { state.previewTurn = e.data.turn; open(); }
          clearTimeout(state.expired);
          setPreview({turn:e.data.turn,text:e.data.text,speaker});
          state.expired = setTimeout(() => setPreview(null), 8000);
        } else setPreview(p => p?.turn === e.data.turn ? null : p);
      }
      if (e.kind === "kid_question" && now-e.at < 60) {
        state.settledTurns.add(turnKey);
        if (state.settledTurns.size > 120) state.settledTurns.delete(state.settledTurns.values().next().value);
        setPreview(p => p?.turn === e.data.turn ? null : p);
        const entry = {seq:e.seq, turn:e.data.turn, who:e.who, speaker, question:"", claim:false};
        if (e.target === session.pid) {
          entry.question = e.data.refs.map(ref => state.revisions.get(e.who + "/" + ref)).filter(Boolean).join(" ");
          listener.heardFrom(entry.who, entry.question);
          ask(entry);
        } else if (!e.target) {
          state.offer = entry;
          setOffer(entry);
          clearTimeout(state.offerTimer);
          state.offerTimer = setTimeout(() => { state.offer = null; setOffer(null); }, 60000);
        }
      }
    }
  }

  return {opened, open, minimize:() => setOpen(false), enabled, switching, toggle, items, selected, select,
    offer, takeOffer, preview, notice, docs, setDocs:value => {state.docs=value; setDocs(value);},
    stop, retry:entry => ask(entry,true), frame, words:msg => listener.words(msg),
    finishVoice:() => listener.flush(), dispose:() => {state.since=Infinity; cancelAll(); listener.reset();}};
}
