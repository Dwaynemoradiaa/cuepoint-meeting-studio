// The microphone owner resolves an audience once, using everyone present in the room.
const interrogative = /^(?:and\s+|so\s+|then\s+|but\s+|please\s+)*(?:what|why|how|when|where|who|whose|which|is|are|do|does|did|can|could|would|will|should|has|have|was|were|tell me|walk (?:me|us) through|explain|describe|compare|define|give (?:me|us)|show (?:me|us)|implement|write|design|summari[sz]e|elaborate|talk (?:me|us) through|help (?:me|us) understand|kya|kaise|kyun|kyon|kab|kahan)(?:\s|[,?!:.]|$)/iu;
const indicativeStart = /^(?:(?:and|so|but)\s+)?(?:how (?:we|i) (?:did|do|built)|what (?:we|i) (?:did|do|need)|who (?:we|i) (?:are|am)|when (?:i|we|the)\b)/iu;
const questionMarks = /[?？؟]/u;
const localQuestion = /(?:क्या|कैसे|क्यों|कौन|कब|कहाँ|શું|કેવી રીતે|શા માટે|ક્યારે|કોણ)/u;
const followUp = /^(?:and\s+(?:how|why|what|when|where|can|could|would|should|does|is)\b|then\s+(?:how|why|what|when)\b|what about\b|how about\b|why (?:is that|though|so)\b|why[?.!]*$|can you (?:elaborate|expand|give (?:me |us )?an example)|could you (?:elaborate|expand)|tell me more|give (?:me |us )?an example|how (?:does|would) (?:it|that|this)\b)/iu;
const openAudience = /\b(?:anyone|anybody|everyone|everybody|either of you|both of you|who can|who wants to|someone here)\b/iu;
const greeting = /^(?:(?:hey|okay|ok|so|hi|well|alright|thanks|thank you)[\s,.:!-]+)+/iu;
const clean = value => value.normalize("NFKC").trim().toLocaleLowerCase().replace(/\s+/gu, " ");
const escapeRE = value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function routeSpeech(text, speaker, members, prior, now = Date.now(), address = null) {
  const line = clean(text).replace(greeting, "");
  if (/^(?:cuepoint|assistant)[, :]/u.test(line)) return {question:false};
  const namedOnly = new Set();
  const plain = line.replace(/[,.!?:;—-]+$/u, "").trimEnd();
  const hits = new Set();
  let rest = line;
  for (const person of members) {
    const full = clean(person.name);
    const aliases = new Set([full, full.split(" ")[0]]);
    if (person.host) aliases.add("host");
    for (const alias of aliases) {
      if (!alias) continue;
      if (plain === alias) namedOnly.add(person.id);
      const escaped = escapeRE(alias);
      const start = line.match(new RegExp("^" + escaped + "(?=$|[\\s,:?!;.—-])", "u"));
      const tail = start ? line.slice(start[0].length).trimStart() : "";
      const addressed = start && (!tail || /^[,:;.?!—-]/u.test(tail) || interrogative.test(tail) || localQuestion.test(tail) || /^(?:and|&)\s/u.test(tail));
      const suffix = new RegExp("[,;—]\\s*" + escaped + "[.?! ]*$", "u").test(line);
      const additional = new RegExp("(?:^|\\s)(?:and|&)\\s+" + escaped + "(?=[,?:.!]|$)", "u").test(line);
      const inserted = new RegExp("[,—]\\s*" + escaped + "\\s*[,—]", "u").test(line);
      if (addressed || suffix || additional || inserted) {
        hits.add(person.id);
        if (addressed) rest = tail.replace(/^[,;:.!?—-]+\s*/u, "");
      }
    }
  }
  if (namedOnly.size) {
    const [person] = namedOnly;
    return {question:false, addressed:namedOnly.size === 1 && person !== speaker ? person : undefined};
  }
  const isQuestion = questionMarks.test(line) || localQuestion.test(rest) ||
    rest.split(/[.!。]\s*/u).some(part => (interrogative.test(part) && !indicativeStart.test(part)) || followUp.test(part));
  if (!isQuestion) return {question:false};
  if (hits.size) {
    const [person] = hits;
    return {question:true, target: hits.size === 1 && person !== speaker ? person : undefined};
  }
  if (openAudience.test(line)) return {question:true};
  const peers = members.filter(p => p.id !== speaker);
  if (address && now - address.at < 15000 && peers.some(p => p.id === address.peer)) return {question:true,target:address.peer};
  if (peers.length === 1) return {question:true, target:peers[0].id};
  if (prior && now - prior.at < 45000 && followUp.test(rest) && peers.some(p => p.id === prior.peer)) {
    return {question:true, target:prior.peer};
  }
  return {question:true};
}

export class SpokenQuestions {
  constructor(self, roster, post, error) {
    this.self = self;
    this.roster = roster;
    this.post = post;
    this.error = error;
  }
  observeCaption(person, text) {
    if (this.address && person !== this.self && person !== this.address.peer) this.address = null;
    if (this.prior && person !== this.self) {
      if (person === this.prior.peer) this.prior.reply = text.slice(0, 650);
      else this.prior = null;
    }
  }
  heardFrom(peer, question) {
    this.prior = {peer, question, at:Date.now()};
  }
  words(message) {
    if (message.type === "boundary") { this.flush(); return; }
    const {people, enabled} = this.roster();
    if (!people.some(p => p.id !== this.self && enabled[p.id])) { this.reset(); return; }
    const turn = this.turn ||= {id:crypto.randomUUID(), segments:[], preview:"", sent:0};
    clearTimeout(this.timer);
    if (message.type === "final" && !turn.segments.some(s => s.nonce === message.nonce)) {
      turn.segments.push({text:message.text, nonce:message.nonce});
    }
    const finalText = turn.segments.map(s => s.text).join(" ");
    const text = (finalText + (message.type === "partial" ? " " + message.text : "")).trim();
    const {target} = routeSpeech(text, this.self, people, this.prior, Date.now(), this.address);
    if (turn.preview && target !== turn.preview) {
      this.post("kid_preview", {turn:turn.id,text:""}, turn.preview).catch(this.error);
      turn.preview = "";
    }
    if (target && enabled[target] && Date.now() - turn.sent > 850) {
      turn.sent = Date.now();
      turn.preview = target;
      this.post("kid_preview", {turn:turn.id,text:text.slice(0,800)}, target).catch(this.error);
    }
    if (turn.segments.length >= 8) { this.flush(); return; }
    // Interim revisions keep a multipart question together until a pause.
    const pause = message.waitForBoundary ? 4800 : (message.type === "final" ? 950 : 2600);
    this.timer = setTimeout(() => this.flush(), pause);
  }
  flush() {
    const turn = this.turn;
    this.turn = null;
    clearTimeout(this.timer);
    if (!turn?.segments.length) return;
    const text = turn.segments.map(s => s.text).join(" ");
    const {people, enabled} = this.roster();
    const {question, target, addressed} = routeSpeech(text, this.self, people, this.prior, Date.now(), this.address);
    if (addressed) { this.address = {peer:addressed, at:Date.now()}; return; }
    if (question) this.address = null;
    if (!question || !people.some(p => p.id !== this.self && enabled[p.id]) || (target && !enabled[target])) return;
    const previous = this.prior;
    const related = previous && target === previous.peer && Date.now() - previous.at < 45000;
    const earlier = related ? [previous.question, previous.reply].filter(Boolean).join("\n").slice(-1500) : "";
    this.prior = target ? {peer:target, question:text.slice(0,800), at:Date.now()} : null;
    this.post("kid_question", {turn:turn.id,refs:turn.segments.map(s => s.nonce),earlier}, target || "").catch(this.error);
  }
  reset() {
    clearTimeout(this.timer);
    this.turn = null;
    this.prior = null;
    this.address = null;
  }
}
