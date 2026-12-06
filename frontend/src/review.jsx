import React, { useEffect, useRef, useState } from "react";
import {
  AudioLines,
  BookOpen,
  Captions,
  Check,
  ChevronRight,
  Clock3,
  Download,
  FileText,
  Flag,
  ListChecks,
  Mic,
  Play,
  Plus,
  Search,
  Send,
  Users,
} from "lucide-react";
import { analytics, meetingChecks, stamp } from "./domain.mjs";
import { download, roomApi } from "./client.js";
import { Avatar, Badge, Empty, Modal, PageHead, shortDate } from "./ui.jsx";

const participant = (room, id) => room.speakers.find((s) => s.id === id)?.name || "Unassigned";
const tabs = ["Overview", "Transcript", "Decisions", "Follow-ups", "Sources", "Insights", "Copilot"];
const refKinds = { doc: "Sources", moment: "Transcript", task: "Follow-ups", decision: "Decisions" };
export function useCopilot(session) {
  const [question, setQuestion] = useState(""),
    [answer, setAnswer] = useState(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const seq = useRef(0);
  useEffect(
    () => () => {
      seq.current++;
    },
    [session.id],
  );
  async function ask(text) {
    const q = text.trim();
    if (!q) return;
    const request = ++seq.current;
    setQuestion(q);
    setBusy(true);
    setError("");
    setAnswer(null);
    try {
      const data = await roomApi(session, "ask", "POST", { question: q });
      if (seq.current === request) setAnswer(data);
    } catch (e) {
      if (seq.current === request) setError(e.message);
    } finally {
      if (seq.current === request) setBusy(false);
    }
  }
  return { question, setQuestion, answer, busy, error, ask };
}

function Copilot({ state, onOpen }) {
  const { question, setQuestion, answer, busy, error, ask } = state;
  return (
    <div className="study-tool">
      <p className="tool-intro">Ask a question about this conversation or its documents.</p>
      <form
        className="ask-form"
        onSubmit={(e) => {
          e.preventDefault();
          ask(question);
        }}
      >
        <input
          aria-label="Ask the meeting copilot"
          placeholder="Ask this meeting…"
          value={question}
          maxLength={1200}
          onChange={(e) => setQuestion(e.target.value)}
        />
        <button className="sendbtn" aria-label="Ask copilot" disabled={busy || !question.trim()}>
          <Send size={16} />
        </button>
      </form>
      <div className="prompts">
        {["Which decisions were made?", "What blockers did we discuss?"].map((q) => (
          <button key={q} disabled={busy} onClick={() => ask(q)}>
            {q}
          </button>
        ))}
      </div>
      {busy && (
        <p className="desc" role="status">
          Checking meeting sources…
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {answer && (
        <article className="answer" aria-live="polite">
          <Badge>{answer.mode}</Badge>
          <p>{answer.answer}</p>
          {(answer.refs || []).map((r, i) => (
            <button
              key={r.id + i}
              className="ref"
              onClick={() => onOpen(refKinds[r.kind] || "Transcript", r.id)}
            >
              <FileText size={14} />
              {r.title}
              <ChevronRight size={14} />
            </button>
          ))}
          {answer.notice && <small>{answer.notice}</small>}
        </article>
      )}
      <button className="textbtn" onClick={() => onOpen("Sources")}>
        <BookOpen size={15} />
        Meeting sources
      </button>
    </div>
  );
}
function CaptureForm({ kind, room, update, close }) {
  const [title, setTitle] = useState(""),
    [body, setBody] = useState(""),
    [owner, setOwner] = useState(""),
    [source, setSource] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const doc = kind === "doc";
  async function submit(e) {
    e.preventDefault();
    if (!body.trim() || (doc && !title.trim())) {
      setError("Enter text before saving.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await update(
        room,
        kind,
        doc ? { title: title.trim(), text: body.trim() } : { text: body.trim(), owner, source },
      );
      close();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={doc ? "Add a source" : kind === "decision" ? "Add a decision" : "Add a follow-up"}
      onClose={close}
    >
      <form className="form" onSubmit={submit}>
        {doc && (
          <>
            <label>
              Document title
              <input
                autoFocus
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                required
                maxLength={120}
              />
            </label>
            <label>
              Import a text file <small>Optional · TXT, MD or CSV</small>
              <input
                type="file"
                accept=".txt,.md,.csv,text/plain,text/markdown,text/csv"
                onChange={async (e) => {
                  const f = e.target.files[0];
                  if (!f) return;
                  if (f.size > 96000) {
                    setError("Choose a file under 96 KB.");
                    return;
                  }
                  try {
                    setBody(await f.text());
                    if (!title) setTitle(f.name.slice(0, 120));
                    setError("");
                  } catch {
                    setError("This file could not be read.");
                  }
                }}
              />
            </label>
          </>
        )}
        <label>
          {doc ? "Document text" : "Description"}
          <textarea
            autoFocus={!doc}
            required
            rows={4}
            value={body}
            maxLength={doc ? 96000 : 600}
            onChange={(e) => setBody(e.target.value)}
          />
        </label>
        {!doc && (
          <>
            <label>
              Owner
              <select value={owner} onChange={(e) => setOwner(e.target.value)}>
                <option value="">Unassigned</option>
                {room.speakers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            {room.transcript.length > 0 && (
              <label>
                Source moment
                <select value={source} onChange={(e) => setSource(e.target.value)}>
                  <option value="">Choose a moment (optional)</option>
                  {room.transcript.map((t) => (
                    <option key={t.id} value={t.id}>
                      {stamp(t.start)} · {participant(room, t.speaker)} · {t.text.slice(0, 45)}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <button className="primary" disabled={busy}>
          {busy ? "Saving…" : "Save"}
        </button>
      </form>
    </Modal>
  );
}
function Insights({ room, onOpen }) {
  const data = analytics(room);
  if (!data.timeline.length)
    return (
      <Empty>
        Speaking pace, participation, and transcript tone appear when a meeting has spoken captions.
      </Empty>
    );
  return (
    <>
      <div className="metrics compact">
        {[
          [Mic, "Words / min", data.wpm ?? "—"],
          [Users, "Overlapping starts", data.overlaps],
          [AudioLines, "Spoken words", data.words],
        ].map(([I, k, v]) => (
          <div className="metric" key={k}>
            <I size={17} />
            <span>{k}</span>
            <b>{v}</b>
          </div>
        ))}
      </div>
      <h3>Speaking participation</h3>
      {data.people.map((p) => (
        <div className="barrow" key={p.id}>
          <div>
            <b>{p.name}</b>
            <span>{p.share}% of speech</span>
          </div>
          <div className="bar">
            <i style={{ width: p.share + "%", background: p.color }} />
          </div>
          <small>
            {p.wpm ?? "—"} words/min · {stamp(p.seconds)} speaking · {stamp(p.listening)} estimated listening
          </small>
        </div>
      ))}
      <h3>Transcript tone</h3>
      <div className="tones">
        {data.timeline.map((t) => (
          <button
            key={t.id}
            className={t.label.toLowerCase()}
            title={t.label + " · " + stamp(t.start)}
            aria-label={t.label + " at " + stamp(t.start)}
            onClick={() => onOpen("Transcript", t.id)}
            style={{ flex: Math.max(0.5, t.end - t.start) }}
          />
        ))}
      </div>
      <p className="desc">
        Blue marks neutral wording, green positive wording, and amber concern words. Select a segment to read
        the original words. Listening time is estimated from attendance.
      </p>
    </>
  );
}
export function RoomTool({ section, room, session, update, toast, copilot, onOpen, moment }) {
  const [query, setQuery] = useState(""),
    [form, setForm] = useState(""),
    [doc, setDocument] = useState(null);
  useEffect(() => {
    if (!moment?.id) return;
    if (section === "Sources") setDocument(room.docs.find((d) => d.id === moment.id) || null);
    else {
      setQuery("");
      const timer = setTimeout(
        () => document.getElementById("entry-" + moment.id)?.scrollIntoView({ block: "nearest" }),
        40,
      );
      return () => clearTimeout(timer);
    }
  }, [moment?.key, section]);
  function link(id) {
    const turn = room.transcript.find((t) => t.id === id);
    return (
      turn && (
        <button className="timelink" onClick={() => onOpen("Transcript", id)}>
          <AudioLines size={13} />
          {stamp(turn.start)}
        </button>
      )
    );
  }
  const rowClass = (id) => (moment?.id === id ? " highlight" : "");
  const add = (kind, label) => (
    <button className="secondary small" onClick={() => setForm(kind)}>
      <Plus size={15} />
      {label}
    </button>
  );
  let body;
  if (section === "Copilot") body = <Copilot state={copilot} onOpen={onOpen} />;
  else if (section === "Transcript") {
    const turns = room.transcript.filter((t) =>
      (participant(room, t.speaker) + " " + t.text).toLowerCase().includes(query.toLowerCase()),
    );
    body = (
      <>
        {room.transcript.length > 0 && (
          <label className="search">
            <Search size={16} />
            <input
              aria-label="Find a word or speaker"
              value={query}
              placeholder="Find a word or speaker"
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
        )}
        <div className="transcript">
          {turns.map((t) => (
            <article className={"turn" + rowClass(t.id)} id={"entry-" + t.id} key={t.id}>
              <Avatar person={room.speakers.find((p) => p.id === t.speaker)} />
              <div>
                <div className="turn-head">
                  <b>
                    {participant(room, t.speaker)}
                    {Number.isInteger(t.voice) ? " · Voice " + (t.voice + 1) : ""}
                  </b>
                  <time>{stamp(t.start)}</time>
                  {t.method === "manual" && <small>Note</small>}
                </div>
                <p>{t.text}</p>
              </div>
            </article>
          ))}
        </div>
        {!turns.length && (
          <Empty>
            {query
              ? "No matching moments."
              : room.ended
                ? "No captions or notes were saved in this meeting."
                : "Spoken captions and timestamped notes appear here."}
          </Empty>
        )}
      </>
    );
  } else if (section === "Decisions") {
    const checks = meetingChecks(room);
    body = (
      <>
        {add("decision", "Add decision")}
        {room.decisions.length === 0 && <Empty>No decisions recorded.</Empty>}
        {room.decisions.map((d) => (
          <article key={d.id} id={"entry-" + d.id} className={"decision" + rowClass(d.id)}>
            <Flag size={18} />
            <div>
              <p>{d.text}</p>
              {d.owner && <small>{participant(room, d.owner)}</small>} {link(d.source)}
            </div>
          </article>
        ))}
        {checks.length > 0 && <h3>Source checks</h3>}
        {checks.map((c) => (
          <article className="fact" key={c.id}>
            <Badge>{c.verdict}</Badge>
            <p>
              <b>{c.claim}</b>
            </p>
            <p className="desc">{c.detail}</p>
            <div className="inline">
              {link(c.source)}
              <button className="textbtn" onClick={() => onOpen("Sources", c.doc)}>
                <FileText size={14} />
                Read source
              </button>
            </div>
          </article>
        ))}
      </>
    );
  } else if (section === "Follow-ups") {
    body = (
      <>
        {add("task", "Add follow-up")}
        {!room.tasks.length && <Empty>No follow-ups recorded.</Empty>}
        {room.tasks.map((t) => (
          <div key={t.id} id={"entry-" + t.id} className={"taskrow" + rowClass(t.id)}>
            <button
              className={"check " + (t.done ? "checked" : "")}
              aria-label={(t.done ? "Reopen " : "Complete ") + t.text}
              onClick={() => update(room, "complete", { id: t.id, done: !t.done }).catch(toast)}
            >
              {t.done && <Check size={15} />}
            </button>
            <div>
              <strong>{t.text}</strong>
              <small>
                {participant(room, t.owner)}
                {t.suggested ? " · Suggested from speech" : ""}
              </small>
            </div>
            {link(t.source)}
          </div>
        ))}
      </>
    );
  } else if (section === "Sources") {
    body = (
      <>
        <p className="tool-intro">Shared documents give the copilot material to cite.</p>
        {add("doc", "Add document")}
        {room.docs.map((d) => (
          <button className="docrow" key={d.id} onClick={() => setDocument(d)}>
            <FileText size={19} />
            <span>
              <b>{d.title}</b>
              <small>{d.text.length.toLocaleString()} characters</small>
            </span>
            <ChevronRight size={16} />
          </button>
        ))}
        {room.docs.length === 0 && <Empty>No documents have been shared.</Empty>}
      </>
    );
  } else if (section === "Insights") body = <Insights room={room} onOpen={onOpen} />;
  return (
    <div className="room-tool">
      {body}
      {form && <CaptureForm kind={form} room={room} update={update} close={() => setForm("")} />}
      {doc && (
        <Modal title={doc.title} onClose={() => setDocument(null)}>
          <div className="source-text">{doc.text}</div>
        </Modal>
      )}
    </div>
  );
}

function Clip({ session, clip, name, toast }) {
  const [url, setUrl] = useState(""),
    [loading, setBusy] = useState(false);
  const ref = useRef(""),
    alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (ref.current) URL.revokeObjectURL(ref.current);
    };
  }, []);
  async function load() {
    setBusy(true);
    try {
      const response = await fetch("/api/rooms/" + session.id + "/clips/" + clip.id, {
        headers: { Authorization: "Bearer " + session.token },
      });
      if (!response.ok) throw Error("This audio clip could not be loaded.");
      const file = await response.blob();
      if (alive.current) {
        ref.current = URL.createObjectURL(file);
        setUrl(ref.current);
      }
    } catch (e) {
      if (alive.current) toast(e);
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  return (
    <div className="clip">
      <span>
        {name} · {stamp(clip.start)}–{stamp(clip.end)}
      </span>
      {url ? (
        <audio aria-label={name + " microphone clip"} controls src={url} />
      ) : (
        <button className="textbtn" disabled={loading} onClick={load}>
          <Play size={15} />
          {loading ? "Loading…" : "Play clip"}
        </button>
      )}
    </div>
  );
}
function Overview({ room, session, onOpen, toast }) {
  const openTasks = room.tasks.filter((t) => !t.done);
  const cited = new Set([...room.decisions, ...room.tasks].map((item) => item.source).filter(Boolean));
  const moments = [...room.transcript.filter((t) => cited.has(t.id)), ...room.transcript.slice(-3).reverse()]
    .filter((turn, index, all) => all.findIndex((other) => other.id === turn.id) === index)
    .slice(0, 3)
    .sort((a, b) => a.start - b.start);
  const groups = [
    ["Decisions", Flag, room.decisions, "No decisions were recorded."],
    ["Follow-ups", ListChecks, openTasks, "There are no open follow-ups."],
  ];
  return (
    <>
      <div className="recap-metadata">
        {[
          [Clock3, "Duration", stamp(room.duration)],
          [Users, "Participants", room.speakers.length],
          [Captions, "Transcript moments", room.transcript.length],
        ].map(([I, label, value]) => (
          <div key={label}>
            <I size={18} />
            <div>
              <small>{label}</small>
              <b>{value}</b>
            </div>
          </div>
        ))}
      </div>
      <div className="recap-grid">
        {groups.map(([section, Icon, items, empty]) => (
          <section className="recap-card" key={section}>
            <div className="section-head">
              <h3>
                <Icon size={17} />
                {section}
              </h3>
              <button className="textbtn" onClick={() => onOpen(section)}>
                View all
              </button>
            </div>
            {items.length ? (
              items.slice(-3).map((item) => (
                <button className="recap-item" key={item.id} onClick={() => onOpen(section, item.id)}>
                  {item.text}
                  <ChevronRight size={15} />
                </button>
              ))
            ) : (
              <Empty>{empty}</Empty>
            )}
          </section>
        ))}
      </div>
      {moments.length > 0 && (
        <section className="section-block">
          <h3>From the conversation</h3>
          {moments.map((t) => (
            <button className="recap-moment" key={t.id} onClick={() => onOpen("Transcript", t.id)}>
              <time>{stamp(t.start)}</time>
              <span>
                <b>{participant(room, t.speaker)}</b>
                {t.text}
              </span>
              <ChevronRight size={15} />
            </button>
          ))}
        </section>
      )}
      {room.recordings.length > 0 && (
        <section className="section-block">
          <h3>Shared audio clips</h3>
          {room.recordings.map((c) => (
            <Clip key={c.id} clip={c} session={session} name={participant(room, c.speaker)} toast={toast} />
          ))}
        </section>
      )}
      <section className="section-block">
        <h3>Who attended</h3>
        <div className="attendees">
          {room.speakers.map((p) => (
            <div className="person" key={p.id}>
              <Avatar person={p} />
              <div>
                <b>{p.name}</b>
                <small>{p.role}</small>
              </div>
            </div>
          ))}
        </div>
      </section>
    </>
  );
}
export function MeetingDetails({ room, session, update, initialTab = "Overview", toast }) {
  const [section, setSection] = useState(tabs.includes(initialTab) ? initialTab : "Overview"),
    [moment, setMoment] = useState(null),
    [exporting, setExporting] = useState(false);
  const copilot = useCopilot(session);
  const open = (next, id) => {
    setSection(next);
    setMoment(id ? { id, key: crypto.randomUUID() } : null);
  };
  function exportRecord(kind) {
    const notes = [
      "# " + room.title,
      "",
      shortDate(room.date) + " · " + stamp(room.duration),
      "",
      "## Decisions",
      ...room.decisions.map((d) => "- " + d.text),
      "",
      "## Follow-ups",
      ...room.tasks.map(
        (t) => "- [" + (t.done ? "x" : " ") + "] " + t.text + " (" + participant(room, t.owner) + ")",
      ),
      "",
      "## Transcript",
      ...room.transcript.map((t) => stamp(t.start) + " " + participant(room, t.speaker) + " — " + t.text),
      "",
      "## Sources",
      ...room.docs.map((d) => "### " + d.title + "\n" + d.text),
    ].join("\n");
    download(
      (room.title.replace(/[^\p{L}\p{N}-]+/gu, "-").slice(0, 90) || "Meeting") + "." + kind,
      kind === "json" ? JSON.stringify(room, null, 2) : notes,
      kind === "json" ? "application/json" : "text/markdown",
    );
    setExporting(false);
  }
  return (
    <>
      <PageHead
        kicker="Meeting recap"
        title={room.title}
        action={
          <button className="secondary" onClick={() => setExporting(true)}>
            <Download size={16} />
            Export
          </button>
        }
      >
        {shortDate(room.date)} · Meeting ended
      </PageHead>
      <nav className="tabstrip" aria-label="Meeting recap sections">
        {tabs.map((t) => (
          <button key={t} aria-current={section === t ? "page" : undefined} onClick={() => open(t)}>
            {t}
          </button>
        ))}
      </nav>
      <section className="panel review-panel">
        <h2>{section === "Overview" ? "At a glance" : section}</h2>
        {section === "Overview" ? (
          <Overview room={room} session={session} onOpen={open} toast={toast} />
        ) : (
          <RoomTool
            key={section}
            section={section}
            room={room}
            session={session}
            update={update}
            toast={toast}
            copilot={copilot}
            onOpen={open}
            moment={moment}
          />
        )}
      </section>
      {exporting && (
        <Modal title="Export meeting" onClose={() => setExporting(false)}>
          <div className="stack">
            <button className="secondary" onClick={() => exportRecord("md")}>
              <FileText size={17} />
              Meeting notes (.md)
            </button>
            <button className="secondary" onClick={() => exportRecord("json")}>
              <Download size={17} />
              Structured data (.json)
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
