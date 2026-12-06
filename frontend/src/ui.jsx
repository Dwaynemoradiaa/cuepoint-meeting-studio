import React, { useEffect, useId, useRef, useState } from "react";
import {
  Activity,
  ArrowUpRight,
  Check,
  ChevronRight,
  Clock3,
  FileText,
  ListVideo,
  Search,
  SquareCheck,
  Video,
  X,
} from "lucide-react";
import { analytics, blockers, initials, stamp } from "./domain.mjs";

export function Mark() {
  return (
    <span className="brandmark" aria-hidden="true">
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}
export function Badge({ children, style = "" }) {
  return <span className={"badge " + style}>{children}</span>;
}
export const shortDate = (iso) =>
  new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
export function Avatar({ person }) {
  return (
    <span className="avatar" style={{ "--avatar": person?.color || "#4873bb" }} aria-hidden="true">
      {initials(person?.name)}
    </span>
  );
}
export function Empty({ children }) {
  return <p className="empty">{children}</p>;
}
export function Modal({ title, onClose, children }) {
  const box = useRef(null),
    titleId = useId();
  useEffect(() => {
    const prior = document.activeElement,
      el = box.current;
    el?.showModal();
    return () => {
      el?.close();
      prior?.focus?.();
    };
  }, []);
  return (
    <dialog
      ref={box}
      className="modal"
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === box.current) onClose();
      }}
    >
      <div className="modalin">
        <div className="section-head">
          <h2 id={titleId}>{title}</h2>
          <button className="iconbtn" aria-label="Close dialog" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
export function PageHead({ kicker, title, children, action }) {
  return (
    <div className="pagehead">
      <div>
        {kicker && <span className="eyebrow">{kicker}</span>}
        <h1>{title}</h1>
        {children && <p>{children}</p>}
      </div>
      {action}
    </div>
  );
}
function Metrics({ rooms }) {
  const tasks = rooms.flatMap((r) => r.tasks);
  const rows = [
    [ListVideo, "Meetings", rooms.length],
    [Clock3, "Meeting time", Math.round(rooms.reduce((s, r) => s + r.duration, 0) / 60) + " min"],
    [SquareCheck, "Open follow-ups", tasks.filter((t) => !t.done).length],
  ];
  return (
    <div className="metrics">
      {rows.map(([Icon, label, value]) => (
        <div className="metric" key={label}>
          <Icon size={19} />
          <span>{label}</span>
          <b>{value}</b>
        </div>
      ))}
    </div>
  );
}
export function HistoryPage({ rooms, loading, errors, go, open }) {
  const [q, Q] = useState(""),
    filtered = rooms.filter((r) => r.title.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <>
      <PageHead
        title="My meetings"
        action={
          <button className="primary" onClick={() => go("start")}>
            <Video size={18} />
            Start a meeting
          </button>
        }
      >
        Rejoin an open room or read a completed meeting’s recap.
      </PageHead>
      <section className="panel history-panel">
        <label className="search">
          <Search size={18} />
          <input
            aria-label="Search meetings"
            placeholder="Search your meetings"
            value={q}
            onChange={(e) => Q(e.target.value)}
          />
        </label>
        {filtered.map((r) => (
          <button className="meet-row" key={r.id} onClick={() => open(r.id)}>
            <span className="row-icon">{r.ended ? <FileText size={20} /> : <Video size={20} />}</span>
            <span className="meet-title">
              <b>{r.title}</b>
              <small>
                {shortDate(r.date)} · {r.speakers.length} {r.speakers.length === 1 ? "person" : "people"}
                {r.ended ? " · " + stamp(r.duration) : ""}
              </small>
            </span>
            <span className="meet-state">{r.ended ? "View recap" : "Rejoin"}</span>
            <ChevronRight size={16} />
          </button>
        ))}
        {loading && (
          <p className="desc" role="status">
            Checking saved meetings…
          </p>
        )}
        {!loading && !filtered.length && (
          <Empty>
            {q ? "No meetings match that search." : "Meetings you join on this browser appear here."}
          </Empty>
        )}
        {Object.values(errors).some(Boolean) && (
          <p className="desc" role="status">
            Some saved meetings could not be loaded.
          </p>
        )}
      </section>
      {rooms.some((r) => r.ended) && (
        <div className="history-actions">
          <button className="secondary" onClick={() => go("tasks")}>
            <SquareCheck size={17} />
            All follow-ups
          </button>
          <button className="secondary" onClick={() => go("trends")}>
            <Activity size={17} />
            Team trends
          </button>
        </div>
      )}
    </>
  );
}

export function TaskBoard({ rooms, update, open }) {
  const [filter, set] = useState("Open");
  const tasks = rooms
    .flatMap((r) => r.tasks.map((t) => ({ r, t })))
    .filter(({ t }) => filter === "All" || (filter === "Done") === !!t.done);
  return (
    <>
      <PageHead kicker="Workspace" title="Follow-ups">
        Track commitments across your meetings.
      </PageHead>
      <div className="tabstrip">
        {["Open", "Done", "All"].map((f) => (
          <button key={f} className={filter === f ? "active" : ""} onClick={() => set(f)}>
            {f}
          </button>
        ))}
      </div>
      <section className="panel">
        {tasks.length ? (
          tasks.map(({ r, t }) => (
            <div className="taskrow" key={r.id + t.id}>
              <button
                className={"check " + (t.done ? "checked" : "")}
                aria-label={(t.done ? "Reopen " : "Complete ") + t.text}
                onClick={() => update(r, "complete", { id: t.id, done: !t.done })}
              >
                {t.done && <Check size={14} />}
              </button>
              <div>
                <strong>{t.text}</strong>
                <small>
                  {r.speakers.find((p) => p.id === t.owner)?.name || "Unassigned"} · {r.title}
                </small>
              </div>
              <button
                className="iconbtn"
                aria-label={"Open " + r.title}
                onClick={() => open(r.id, false, "Follow-ups")}
              >
                <ArrowUpRight size={16} />
              </button>
            </div>
          ))
        ) : (
          <Empty>
            {filter === "All" ? "No follow-ups yet." : "No " + filter.toLowerCase() + " follow-ups."}
          </Empty>
        )}
      </section>
    </>
  );
}
export function Trends({ rooms, open }) {
  const stat = rooms.map(analytics);
  const total = rooms.reduce((n, r) => n + r.tasks.length, 0),
    done = stat.reduce((n, s) => n + s.complete, 0);
  const topics = blockers(rooms);
  const colors = ["#719fff", "#63c3c0", "#d69c60", "#95ace0"];
  const people = {};
  for (const s of stat)
    for (const p of s.people) {
      const key = p.name.toLowerCase();
      people[key] ??= { name: p.name, seconds: 0, meetings: 0 };
      people[key].seconds += p.seconds;
      people[key].meetings++;
    }
  const summed = Object.values(people).sort((a, b) => b.seconds - a.seconds);
  const seconds = summed.reduce((n, p) => n + p.seconds, 0);
  return (
    <>
      <PageHead kicker="Workspace insights" title="Team trends">
        Participation, recurring blockers, and follow-through across completed meetings.
      </PageHead>
      <Metrics rooms={rooms} />
      <div className="two">
        <section className="panel">
          <h2>Speaking participation</h2>
          <p className="desc">Share of transcribed speaking time, grouped by display name.</p>
          {seconds > 0 &&
            summed.map((p, i) => (
              <div className="barrow" key={p.name}>
                <div>
                  <strong>{p.name}</strong>
                  <span>{seconds ? Math.round((p.seconds / seconds) * 100) : 0}%</span>
                </div>
                <div className="bar">
                  <i
                    style={{
                      width: (seconds ? (100 * p.seconds) / seconds : 0) + "%",
                      background: colors[i % 4],
                    }}
                  />
                </div>
                <small>
                  {p.meetings} meeting{p.meetings === 1 ? "" : "s"} · {stamp(p.seconds)} speaking
                </small>
              </div>
            ))}
          {seconds === 0 && <Empty>No captioned speech in these meetings.</Empty>}
        </section>
        <div className="stack">
          <section className="panel">
            <h2>Follow-up completion</h2>
            {total > 0 ? (
              <>
                <div className="big-number">
                  {Math.round((done / total) * 100)}
                  <small>%</small>
                </div>
                <div className="bar">
                  <i style={{ width: (done / total) * 100 + "%" }} />
                </div>
                <p className="desc">
                  {done} of {total} follow-ups completed
                </p>
              </>
            ) : (
              <Empty>No follow-ups have been recorded.</Empty>
            )}
          </section>
          <section className="panel">
            <h2>Recurring blockers</h2>
            <p className="desc">Topics mentioned alongside concern words, counted once per meeting.</p>
            {topics.length ? (
              topics.map(([topic, n]) => (
                <div className="pair" key={topic}>
                  <b>{topic}</b>
                  <span>
                    {n} {n === 1 ? "meeting" : "meetings"}
                  </span>
                </div>
              ))
            ) : (
              <Empty>No matching blocker language yet.</Empty>
            )}
          </section>
        </div>
      </div>
      <section className="panel">
        <h2>Meeting comparison</h2>
        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th>Meeting</th>
                <th>Participants</th>
                <th>Words/min</th>
                <th>Overlaps</th>
                <th>Tasks done</th>
              </tr>
            </thead>
            <tbody>
              {rooms.map((r, i) => (
                <tr key={r.id}>
                  <td>
                    <button className="textbtn" onClick={() => open(r.id)}>
                      {r.title}
                    </button>
                  </td>
                  <td>{r.speakers.length}</td>
                  <td>{stat[i].wpm ?? "—"}</td>
                  <td>{stat[i].overlaps}</td>
                  <td>
                    {stat[i].complete}/{stat[i].tasks}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
