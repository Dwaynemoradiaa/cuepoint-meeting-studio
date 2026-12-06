import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ArrowLeft, Check, History, Video } from "lucide-react";
import { api, save, saved, send, snapshot } from "./client.js";
import { assemble } from "./domain.mjs";
import { parseInvite } from "./invites.mjs";
import { Brand, Lobby } from "./lobby.jsx";
import { HistoryPage, Trends, TaskBoard } from "./ui.jsx";
import { MeetingDetails } from "./review.jsx";
import { LiveRoom } from "./live.jsx";
import "./style.css";

const routeNow = () => location.hash.slice(1) || "home";
const readSessions = () => saved("sessions", {});
function MessageScreen({ title, description, children }) {
  return (
    <section className="message-screen">
      <div className="small-emblem">
        <Video size={25} />
      </div>
      <h1>{title}</h1>
      {description && <p>{description}</p>}
      <div className="inline">{children}</div>
    </section>
  );
}
function App() {
  const [route, setRoute] = useState(routeNow),
    [status, setStatus] = useState({ events: "poll", transcription: "none" }),
    [sessions, setSessions] = useState(readSessions),
    [models, setModels] = useState({}),
    [errors, setErrors] = useState({}),
    [name, setName] = useState(() => saved("display-name", "")),
    [notice, setNotice] = useState(""),
    [initialTab, setInitialTab] = useState("Overview");
  const revisions = useRef({}),
    timer = useRef(null);
  const [page, roomId] = route.split("/"),
    member = sessions[roomId],
    model = models[roomId];
  const rooms = Object.values(models).sort((a, b) => b.created - a.created);
  const completed = rooms.filter((r) => r.ended),
    hasMeetings = Object.keys(sessions).length > 0;
  const history = ["meetings", "tasks", "trends"].includes(page);
  const checking = Object.keys(sessions).some((key) => !models[key] && !errors[key]);
  const isLobby = ["home", "start", "invite", "join"].includes(page);
  let invitation = null;
  if (page === "join") {
    try {
      invitation = parseInvite("#" + route, location.href);
    } catch {}
  }
  function go(next) {
    if (routeNow() !== next) location.hash = next;
    else setRoute(next);
  }
  function toast(value) {
    setNotice(value?.message || String(value));
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setNotice(""), 3800);
  }
  function remember(model) {
    revisions.current[model.id] = (revisions.current[model.id] || 0) + 1;
    setModels((current) => ({ ...current, [model.id]: model }));
  }
  async function load(s) {
    const revision = revisions.current[s.id] || 0;
    try {
      const frame = await snapshot(s),
        record = assemble(frame.room, frame.members, frame.events);
      if (record.ended && status.service === "FastAPI") {
        try {
          record.insights = await api("rooms/" + s.id + "/analytics", s);
        } catch {}
      }
      if ((revisions.current[s.id] || 0) === revision) remember(record);
      setErrors((current) => ({ ...current, [s.id]: "" }));
    } catch (e) {
      setErrors((current) => ({ ...current, [s.id]: e.message }));
    }
  }
  useEffect(() => {
    const sync = () => {
      setRoute(routeNow());
      window.scrollTo(0, 0);
    };
    const storage = (e) => {
      if (e.key === "cuepoint.sessions") setSessions(readSessions());
    };
    window.addEventListener("hashchange", sync);
    window.addEventListener("storage", storage);
    api("status")
      .then(setStatus)
      .catch(() => setStatus({ service: "offline", events: "poll", transcription: "none" }));
    return () => {
      window.removeEventListener("hashchange", sync);
      window.removeEventListener("storage", storage);
      clearTimeout(timer.current);
    };
  }, []);
  useEffect(() => {
    let canceled = false;
    if (history) {
      const queue = Object.values(sessions);
      const next = async () => {
        while (queue.length && !canceled) await load(queue.shift());
      };
      Promise.all(Array.from({ length: Math.min(3, queue.length) }, next));
    } else if (member && ["room", "review", "left"].includes(page)) load(member);
    return () => {
      canceled = true;
    };
  }, [page, roomId, sessions, status.service]);
  async function enter({ name, title, code, joinLink }) {
    const s = joinLink
      ? await api("rooms/" + joinLink.id + "/join", null, "POST", { name, invite: joinLink.invite })
      : await api("rooms", null, "POST", { name, title, code });
    const all = { ...readSessions(), [s.id]: s };
    save("sessions", all);
    save("display-name", name);
    setSessions(all);
    setName(name);
    go("room/" + s.id);
  }
  async function update(room, kind, data) {
    const s = sessions[room.id];
    if (!s) throw Error("Open this meeting in the browser you used to join.");
    await send(s, kind, data);
    if (page !== "room" || room.ended) await load(s);
  }
  function openRoom(id, unused = false, tab = "Overview") {
    setInitialTab(tab);
    go((models[id]?.ended ? "review/" : "room/") + id);
  }
  const back = (
    <button className="secondary" onClick={() => go("home")}>
      Back to lobby
    </button>
  );
  let content;
  if (isLobby)
    content = (
      <Lobby
        key={route}
        page={page}
        hasMeetings={hasMeetings}
        status={status}
        name={name}
        setName={setName}
        joinLink={invitation}
        session={member}
        enter={enter}
        go={go}
      />
    );
  else if (page === "room" && member && model && !model.ended)
    content = (
      <LiveRoom
        key={roomId}
        session={member}
        status={status}
        onArchive={async (id) => {
          await load(member);
          setInitialTab("Overview");
          go("review/" + id);
        }}
        onLeave={(id) => go("left/" + id)}
        onHome={() => go("home")}
        onModel={remember}
        update={update}
        toast={toast}
      />
    );
  else {
    let body;
    if (page === "meetings")
      body = <HistoryPage rooms={rooms} loading={checking} errors={errors} go={go} open={openRoom} />;
    else if (["tasks", "trends"].includes(page))
      body = completed.length ? (
        page === "tasks" ? (
          <TaskBoard rooms={completed} update={(...v) => update(...v).catch(toast)} open={openRoom} />
        ) : (
          <Trends rooms={completed} open={openRoom} />
        )
      ) : (
        <MessageScreen
          title={checking ? "Loading meetings…" : "No completed meetings yet"}
          description={checking ? "" : "Your team trends and follow-ups appear after a meeting ends."}
        >
          {back}
        </MessageScreen>
      );
    else if (!member)
      body = (
        <MessageScreen
          title="Open your invitation"
          description="Use the full link from your host to enter this meeting."
        >
          <button className="primary" onClick={() => go("invite")}>
            Join with a link
          </button>
          {back}
        </MessageScreen>
      );
    else if (errors[roomId] && !model)
      body = (
        <MessageScreen title="Couldn’t open this meeting" description={errors[roomId]}>
          <button className="primary" onClick={() => load(member)}>
            Try again
          </button>
          {back}
        </MessageScreen>
      );
    else if (!model) body = <MessageScreen title="Opening your meeting…">{back}</MessageScreen>;
    else if (model.ended && ["review", "left", "room"].includes(page))
      body = (
        <MeetingDetails
          key={roomId}
          room={model}
          session={member}
          update={update}
          toast={toast}
          initialTab={initialTab}
        />
      );
    else if (["left", "review"].includes(page))
      body = (
        <MessageScreen
          title={page === "left" ? "You left the meeting" : "This meeting is still open"}
          description="You can rejoin while the room is open. The recap will be ready when the host ends the meeting."
        >
          <button className="primary" onClick={() => go("room/" + roomId)}>
            <Video size={16} />
            Rejoin meeting
          </button>
          {back}
        </MessageScreen>
      );
    else body = <MessageScreen title="Meeting page unavailable">{back}</MessageScreen>;
    content = (
      <div className="workspace">
        <header className="site-header">
          <Brand onClick={() => go("home")} />
          <div className="header-tools">
            {page !== "meetings" && hasMeetings && (
              <button className="history-link" onClick={() => go("meetings")}>
                <History size={16} />
                My meetings
              </button>
            )}
            <button className="history-link" onClick={() => go("home")}>
              <ArrowLeft size={15} />
              Lobby
            </button>
          </div>
        </header>
        <main className="workspace-main">{body}</main>
      </div>
    );
  }
  return (
    <>
      {content}
      {notice && (
        <div className="toast" role="status">
          <Check size={16} />
          {notice}
        </div>
      )}
    </>
  );
}
createRoot(document.getElementById("root")).render(<App />);
