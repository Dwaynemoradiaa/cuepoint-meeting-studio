import React, { useEffect, useRef, useState } from "react";
import {
  AudioLines,
  Camera,
  CameraOff,
  Captions,
  Ellipsis,
  FileText,
  Flag,
  Hand,
  Link2,
  ListChecks,
  Lock,
  LockOpen,
  MessageSquare,
  Mic,
  MicOff,
  MonitorUp,
  PanelRightClose,
  PhoneOff,
  Radio,
  Send,
  Sparkles,
  Users,
  Video,
  X,
} from "lucide-react";
import { assemble, meetingChecks, stamp } from "./domain.mjs";
import { copyText, id, send, subscribe } from "./client.js";
import { MeetingMedia } from "./transport.js";
import { speech, recordClip, browserSpeech } from "./capture.js";
import { Avatar, Empty, Mark, Modal } from "./ui.jsx";
import { RoomTool, useCopilot } from "./review.jsx";

import { useKid } from "./use-kid.js";
import { KidPanel } from "./kid-panel.jsx";

const OFF = { mic: false, camera: false, screen: false, recording: false, captions: false };
const visionURL = "/vision/vision.js";
const displayName = { Transcript: "Captions", People: "People", Chat: "Room chat", Controls: "Room tools" };
const voiceSupported = () => Boolean(globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition);
function Tile({ person, stream, self, flags = {}, hand, own }) {
  const ref = useRef(null),
    [blocked, setBlocked] = useState(false);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    video.srcObject = stream || null;
    if (stream)
      video
        .play()
        .then(() => setBlocked(false))
        .catch(() => setBlocked(true));
    return () => {
      video.srcObject = null;
    };
  }, [stream]);
  return (
    <article
      className={"tile" + (flags.screen ? " sharing" : "")}
      aria-label={person.name + (self ? " (you)" : "")}
    >
      <div className="tile-art" aria-hidden="true" />
      <div className="tile-avatar">
        <Avatar person={person} />
      </div>
      <video
        ref={(el) => {
          ref.current = el;
          if (own) own.current = el;
        }}
        className={
          (flags.camera || flags.screen ? " visible" : "") + (self && !flags.screen ? " mirror" : "")
        }
        autoPlay
        muted={self}
        playsInline
      />
      <div className="tile-top">
        {hand && (
          <span className="hand-badge">
            <Hand size={14} />
            Hand raised
          </span>
        )}
        {flags.recording && (
          <span className="record-badge">
            <Radio size={14} />
            Recording
          </span>
        )}
        {flags.captions && (
          <span className="tile-chip">
            <Captions size={15} />
            Captions
          </span>
        )}
      </div>
      <div className="tile-bottom">
        <span className="tile-name">
          {person.name}
          {self && <small>You</small>}
          {flags.screen && <MonitorUp size={15} aria-label="Sharing screen" />}
        </span>
        <span className="tile-mic" title={flags.mic ? "Microphone on" : "Microphone off"}>
          {flags.mic ? <Mic size={15} /> : <MicOff size={15} />}
        </span>
      </div>
      {blocked && !self && (
        <button
          className="secondary playback"
          onClick={() =>
            ref.current
              ?.play()
              .then(() => setBlocked(false))
              .catch(() => {})
          }
        >
          Enable playback
        </button>
      )}
    </article>
  );
}
function DockButton({
  icon: Icon,
  label,
  active = false,
  action,
  extra = "",
  disabled = false,
  pressed,
  description,
}) {
  return (
    <button
      className={"dock-button " + (active ? "enabled " : "") + extra}
      aria-label={description || label}
      title={description || label}
      aria-pressed={pressed === false ? undefined : active}
      onClick={action}
      disabled={disabled}
    >
      <span>
        <Icon size={21} strokeWidth={1.8} />
      </span>
      <small>{label}</small>
    </button>
  );
}
function DrawerAction({ icon: Icon, label, onClick, active = false, detail, disabled = false }) {
  return (
    <button className={"drawer-action" + (active ? " active" : "")} onClick={onClick} disabled={disabled}>
      <Icon size={17} />
      <span>
        {label}
        {detail && <small>{detail}</small>}
      </span>
    </button>
  );
}
export function LiveRoom({ session: s, status, onArchive, onLeave, onHome, onModel, update, toast }) {
  const [room, setRoom] = useState(null),
    [streams, setStreams] = useState({ local: null, remote: new Map() }),
    [flags, setLocalFlags] = useState(OFF),
    [busy, setBusy] = useState(""),
    [, tick] = useState(0),
    [error, setError] = useState(""),
    [partial, setPartial] = useState(""),
    [captionPending, setCaptionPending] = useState(false),
    [drawer, setDrawer] = useState(""),
    [dialog, setDialog] = useState(""),
    [gesture, setGesture] = useState(""),
    [finish, setFinishing] = useState(false),
    [chat, setChat] = useState(""),
    [note, setNote] = useState(""),
    [moment, setMoment] = useState(null),
    [lastChat, readChat] = useState(0);
  const media = useRef(null),
    clock = useRef(null),
    own = useRef(null),
    flagsRef = useRef(OFF),
    speechStop = useRef(null),
    rec = useRef(null),
    handCtl = useRef(null),
    events = useRef([]),
    dead = useRef(false),
    closing = useRef(false),
    gestureStop = useRef(null),
    lastTrigger = useRef(null);
  const drawerClose = useRef(null),
    chatEnd = useRef(null),
    copilot = useCopilot(s);
  const kid = useKid(s, () => setDrawer(""));
  function openTool(section, source) {
    kid.minimize();
    setDrawer(section);
    setMoment(source ? { id: source, key: id() } : null);
    if (section === "Chat") readChat(room?.chats.length || 0);
  }
  function toggleTool(section, e) {
    lastTrigger.current = e?.currentTarget || document.activeElement;
    if (drawer === section) closeDrawer();
    else openTool(section);
  }
  function closeDrawer() {
    setDrawer("");
    lastTrigger.current?.focus?.({ preventScroll: true });
  }
  useEffect(() => {
    if (!drawer) return;
    drawerClose.current?.focus({ preventScroll: true });
    function esc(e) {
      if (e.key === "Escape" && !document.querySelector("dialog[open]")) closeDrawer();
    }
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [drawer]);
  useEffect(() => {
    if (drawer === "Chat") {
      readChat(room?.chats.length || 0);
      chatEnd.current?.scrollIntoView({ block: "nearest" });
    }
  }, [drawer, room?.chats.length]);
  function setFlags(delta) {
    const next = { ...flagsRef.current, ...delta };
    flagsRef.current = next;
    if (!dead.current) {
      setLocalFlags(next);
      if (!closing.current)
        send(s, "media", next).catch((e) => {
          if (!closing.current) setError(e.message);
        });
    }
  }
  function stopGest() {
    handCtl.current?.abort();
    handCtl.current = null;
    gestureStop.current?.();
    gestureStop.current = null;
    setGesture("");
  }
  async function stopRecording() {
    const recorder = rec.current;
    if (recorder) {
      rec.current = null;
      await recorder();
    }
  }
  async function dispose() {
    kid.dispose();
    const stop = speechStop.current;
    speechStop.current = null;
    stopGest();
    const done = Promise.all([stop?.(), stopRecording()]);
    media.current?.close();
    await done;
  }
  useEffect(() => {
    dead.current = false;
    let alive = true,
      off = () => {};
    let readySeq = Infinity;
    const manager = new MeetingMedia(
      s,
      (view) => {
        if (!alive) return;
        setStreams(view);
        if (!view.camera || view.screen) {
          if (handCtl.current) stopGest();
        }
        if (!view.mic) {
          if (speechStop.current) {
            speechStop.current();
            speechStop.current = null;
          }
          if (rec.current) stopRecording();
        }
        if (
          view.mic !== flagsRef.current.mic ||
          view.camera !== flagsRef.current.camera ||
          view.screen !== flagsRef.current.screen
        )
          setFlags({ mic: view.mic, camera: view.camera, screen: view.screen });
      },
      (m) => {
        if (alive) setError(m?.message || String(m));
      },
    );
    media.current = manager;
    async function connect() {
      try {
        readySeq = await manager.init();
        if (alive) await send(s, "media", OFF);
      } catch (e) {
        if (alive) setError(e.message);
      }
      if (!alive) return;
      off = subscribe(
        s,
        status.events,
        (f) => {
          if (!alive) return;
          for (const e of f.events) {
            if (["kid_preview", "kid_question", "kid_taken"].includes(e.kind)) continue;
            if (["signal", "ready", "leave"].includes(e.kind)) {
              if (e.seq > readySeq && f.members.some((p) => p.id === e.who)) manager.enqueue(e);
              if (e.kind !== "signal") events.current.push(e);
            } else events.current.push(e);
          }
          clock.current = { server: f.serverNow, local: performance.now() };
          const model = assemble(f.room, f.members, events.current);
          kid.frame(f, model);
          setRoom(model);
          if (model.ended) {
            if (!closing.current) {
              closing.current = true;
              dispose().finally(() => {
                if (alive) {
                  onModel(model);
                  onArchive(s.id);
                }
              });
            }
          } else onModel(model);
        },
        (m) => {
          if (alive) setError(m);
        },
      );
    }
    connect();
    const interval = setInterval(() => tick((n) => n + 1), 1000);
    const leaveOnHide = () => {
      if (!closing.current)
        fetch("/api/rooms/" + s.id + "/events", {
          method: "POST",
          keepalive: true,
          headers: { Authorization: "Bearer " + s.token, "Content-Type": "application/json" },
          body: JSON.stringify({ kind: "leave", nonce: id(), data: {} }),
        }).catch(() => {});
    };
    window.addEventListener("pagehide", leaveOnHide);
    return () => {
      alive = false;
      dead.current = true;
      off();
      clearInterval(interval);
      window.removeEventListener("pagehide", leaveOnHide);
      if (!closing.current) leaveOnHide();
      dispose();
    };
  }, [s.id]);
  async function act(label, fn) {
    if (busy || finish) return;
    setBusy(label);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e.message || "This action could not be completed.");
    } finally {
      setBusy("");
    }
  }
  function onWords(data) {
    if (dead.current) return;
    if (data.type === "ready") {
      setCaptionPending(false);
      if (!flagsRef.current.captions) setFlags({ captions:true });
      if (data.notice) toast(data.notice);
      return;
    }
    kid.words(data);
    setPartial(data.type === "partial" ? data.text : "");
    const match =
      data.type === "final" && data.text.match(/^\s*(?:hey[, ]+)?(?:cue\s?point|assistant)[, :]+(.+)/i);
    if (match) {
      setDrawer("Copilot");
      copilot.ask(match[1]);
    }
  }
  async function captions(choice = "") {
    if (speechStop.current) {
      const finishSpeech = speechStop.current;
      speechStop.current = null;
      await finishSpeech();
      setFlags({ captions: false });
      setPartial("");
      return;
    }
    if (!choice && ["none","gemini"].includes(status.transcription)) {
      setDialog("captionConsent");
      return;
    }
    if (!media.current.audio) await media.current.toggle("audio");
    const done = (err, reason) => {
      speechStop.current = null;
      if (!dead.current) { kid.finishVoice(); setCaptionPending(false); }
      if (!dead.current) {
        setFlags({ captions: false });
        setPartial("");
        if (reason === "network" && !closing.current && (status.localCaptions || status.transcription === "gemini")) {
          setDialog("captionRecovery");
        } else if (err) setError(err);
      }
    };
    setDialog("");
    setCaptionPending(true);
    try {
      if (choice === "browser") {
        speechStop.current = browserSpeech(s, room.created, onWords, done, meetingNow);
      } else {
        const provider = choice === "local" ? "local" : status.transcription === "gemini" && status.localCaptions ? "gemini-local" : undefined;
        speechStop.current = await speech(s, media.current.audio, onWords, done, provider);
      }
    } catch (err) {
      setCaptionPending(false);
      throw err;
    }
  }
  async function toggleRecording() {
    if (rec.current) {
      await stopRecording();
      return;
    }
    if (!media.current.audio) await media.current.toggle("audio");
    rec.current = recordClip(
      s,
      media.current.audio,
      room.created,
      (e) => {
        rec.current = null;
        if (!dead.current) {
          setError(e);
          setFlags({ recording: false });
        }
      },
      () => {
        rec.current = null;
        if (!dead.current) {
          setFlags({ recording: false });
          toast("Your microphone clip was saved");
        }
      },
    );
    setFlags({ recording: true });
    setDialog("");
  }
  async function toggleGesture() {
    if (handCtl.current) {
      stopGest();
      return;
    }
    if (!media.current.video || flags.screen)
      throw Error("Turn on your camera and stop screen sharing to use hand detection.");
    const ctl = new AbortController();
    handCtl.current = ctl;
    try {
      const mod = await import(visionURL);
      gestureStop.current = await mod.startHandSignals(
        own.current,
        () => send(s, "hand", { raised: true }).catch((e) => setError(e.message)),
        (state, detail) => {
          if (dead.current) return;
          setGesture(state === "ready" ? "On" : state === "loading" ? "Loading…" : "");
          if (state === "error") setError(detail);
        },
        { signal: ctl.signal },
      );
    } catch (e) {
      if (handCtl.current === ctl) handCtl.current = null;
      if (!ctl.signal.aborted) throw e;
    }
  }
  async function leave(end) {
    if (closing.current) return;
    closing.current = true;
    setFinishing(true);
    try {
      await dispose();
      await send(s, end ? "end" : "leave");
      if (end) await onArchive(s.id);
      else onLeave(s.id);
    } catch (e) {
      setError(e.message);
      closing.current = false;
      setFinishing(false);
      setDialog("");
    }
  }
  async function submitText(e, isNote) {
    e.preventDefault();
    const text = (isNote ? note : chat).trim();
    if (!text) return;
    await act("send", async () => {
      const at = Math.max(0, meetingNow() - room.created);
      await send(
        s,
        isNote ? "note" : "chat",
        isNote ? { text, start: at, end: at, method: "manual" } : { text },
      );
      if (isNote) setNote("");
      else setChat("");
    });
  }
  const invite = location.origin + location.pathname + "#join/" + s.id + "/" + s.invite;
  async function share() {
    if (await copyText(invite)) toast("Invite link copied");
    else setDialog("invite");
  }
  if (!room)
    return (
      <main className="message-screen">
        <div className="small-emblem">
          <Video size={26} />
        </div>
        <h1>{s.title}</h1>
        <p role="status">Connecting to the meeting…</p>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="secondary" onClick={onHome}>
          Return to lobby
        </button>
      </main>
    );
  function meetingNow() {
    const sync = clock.current;
    return sync?.server == null ? Date.now() / 1000 : sync.server + (performance.now() - sync.local) / 1000;
  }
  const active = room.speakers.filter(
    (p) => p.id === s.pid || (!p.departed && p.seen > meetingNow() - 60),
  );
  const anyKid = active.some(p => room.kid[p.id]);
  const captioners = active.filter(p => (p.id === s.pid ? flags : room.media[p.id])?.captions).map(p => p.name);
  const elapsed = Math.max(0, meetingNow() - room.created),
    suggested = room.tasks.filter((t) => t.suggested && !t.done).length;
  const name = (who) => room.speakers.find((p) => p.id === who)?.name || "Participant";
  const unavailable = !!busy || finish;
  const tools = ["Controls", "People", "Transcript", "Chat", "Sources", "Decisions", "Follow-ups", "Copilot"];
  function composer(isNote) {
    const value = isNote ? note : chat,
      label = isNote ? "Timestamped note" : "Message";
    return (
      <form className="composer" onSubmit={(e) => submitText(e, isNote)}>
        <label>
          {isNote ? "Add a timestamped note" : "Message the room"}
          <span className="ask-form">
            <input
              aria-label={label}
              maxLength={4000}
              placeholder={isNote ? "Write a note…" : "Write a message…"}
              value={value}
              onChange={(e) => (isNote ? setNote : setChat)(e.target.value)}
            />
            <button
              className="sendbtn"
              disabled={!value.trim() || unavailable}
              aria-label={isNote ? "Save note" : "Send message"}
            >
              <Send size={16} />
            </button>
          </span>
        </label>
      </form>
    );
  }
  return (
    <div className="call-shell">
      <header className="call-header">
        <div className="call-heading">
          <span className="call-brand">
            <Mark />
          </span>
          <div>
            <h1>{room.title}</h1>
            <div className="call-meta">
              <span className="live-status">Live</span>
              <time>{stamp(elapsed)}</time>
              {anyKid && <button className="kid-indicator" title="Kid is on in this meeting" onClick={kid.open}>Kid on</button>}
            </div>
          </div>
        </div>
        <div className="header-tools">
          {suggested > 0 && (
            <button
              className="suggestion-trigger"
              onClick={(e) => toggleTool("Follow-ups", e)}
              aria-label={suggested + " suggested follow-ups"}
            >
              <ListChecks size={16} />
              <span>
                {suggested} follow-up{suggested === 1 ? "" : "s"}
              </span>
            </button>
          )}
          <button
            className={"people-trigger " + (drawer === "People" ? "selected" : "")}
            aria-label={"People, " + active.length + " in meeting"}
            onClick={(e) => toggleTool("People", e)}
          >
            <Users size={17} />
            {active.length}
          </button>
          <button className="secondary invite-btn" onClick={share}>
            <Link2 size={17} />
            Copy invite
          </button>
        </div>
      </header>
      {error && (
        <div className="alert" role="alert">
          {error}
          <button aria-label="Dismiss message" className="iconbtn" onClick={() => setError("")}>
            <X size={16} />
          </button>
        </div>
      )}
      <main className={"call-body" + (drawer ? " drawer-open" : "")}>
        <section className={"stage stage-count-" + Math.min(active.length, 5)} aria-label="Meeting stage">
          <div className={"tiles " + (active.length === 1 ? "solo" : active.length > 4 ? "many" : "")}>
            {active.map((p) => (
              <Tile
                key={p.id}
                person={p}
                self={p.id === s.pid}
                stream={p.id === s.pid ? streams.local : streams.remote.get(p.id)}
                flags={p.id === s.pid ? flags : room.media[p.id]}
                hand={room.raised[p.id]}
                own={p.id === s.pid ? own : null}
              />
            ))}
          </div>
          {partial && (
            <div className="interim">
              {s.name} · {partial}
            </div>
          )}
          <KidPanel kid={kid} provider={status.kid} host={s.host} captions={flags.captions} captioners={captioners}
            voice={() => act("captions", () => captions())} voiceBusy={unavailable} voicePending={captionPending} toast={toast}
            focusDock={() => document.querySelector(".dock-kid")?.focus({preventScroll:true})}/>
        </section>
        {tools.includes(drawer) && (
          <aside className="call-drawer" aria-label={displayName[drawer] || drawer}>
            <div className="drawer-head">
              <h2>{displayName[drawer] || drawer}</h2>
              <button ref={drawerClose} aria-label="Close panel" className="iconbtn" onClick={closeDrawer}>
                <PanelRightClose size={18} />
              </button>
            </div>
            <div className="drawer-scroll" key={drawer}>
              {drawer === "Chat" && (
                <div className="chatlog" role="log" aria-live="polite">
                  {room.chats.length ? (
                    room.chats.map((c) => (
                      <article className={"chatmsg" + (c.speaker === s.pid ? " mine" : "")} key={c.id}>
                        <div>
                          <b>{name(c.speaker)}</b>
                          <time>
                            {new Date(c.at * 1000).toLocaleTimeString([], {
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                          </time>
                        </div>
                        <p>{c.text}</p>
                      </article>
                    ))
                  ) : (
                    <Empty>Send the first message to this room.</Empty>
                  )}
                  <div ref={chatEnd} />
                </div>
              )}
              {drawer === "People" && (
                <>
                  <p className="tool-intro">
                    {active.length} {active.length === 1 ? "person" : "people"} here
                  </p>
                  {active.map((p) => (
                    <div className="person" key={p.id}>
                      <Avatar person={p} />
                      <div>
                        <b>
                          {p.name}
                          {p.id === s.pid ? " (you)" : ""}
                        </b>
                        <small>{p.role}</small>
                      </div>
                      {room.raised[p.id] && <Hand size={16} />}
                    </div>
                  ))}
                  <button className="secondary small" onClick={share}>
                    <Link2 size={15} />
                    Copy invite
                  </button>
                </>
              )}
              {drawer === "Transcript" && (
                <>
                  <button
                    className={flags.captions ? "secondary small" : "primary small"}
                    disabled={unavailable}
                    onClick={() => act("captions", () => captions())}
                  >
                    <Captions size={16} />
                    {flags.captions ? "Stop my captions" : "Start my captions"}
                  </button>
                  {partial && <p className="desc">{partial}</p>}
                </>
              )}
              {["Transcript", "Copilot", "Sources", "Decisions", "Follow-ups"].includes(drawer) && (
                <RoomTool
                  section={drawer}
                  room={room}
                  session={s}
                  update={update}
                  toast={toast}
                  copilot={copilot}
                  onOpen={openTool}
                  moment={moment}
                />
              )}
              {drawer === "Controls" && (
                <div className="tool-list">
                  <DrawerAction
                    icon={Hand}
                    label={room.raised[s.pid] ? "Lower my hand" : "Raise my hand"}
                    active={room.raised[s.pid]}
                    onClick={() => act("hand", () => send(s, "hand", { raised: !room.raised[s.pid] }))}
                  />
                  <DrawerAction
                    icon={MonitorUp}
                    label={flags.screen ? "Stop sharing" : "Share screen"}
                    onClick={() => act("share", () => media.current.toggle("screen"))}
                  />
                  <DrawerAction
                    icon={Captions}
                    label="Captions and notes"
                    onClick={() => openTool("Transcript")}
                  />
                  <DrawerAction icon={MessageSquare} label="Room chat" onClick={() => openTool("Chat")} />
                  <DrawerAction icon={Sparkles} label="Ask copilot" onClick={() => openTool("Copilot")} />
                  <DrawerAction
                    icon={FileText}
                    label="Shared documents"
                    onClick={() => openTool("Sources")}
                  />
                  <DrawerAction
                    icon={Flag}
                    label="Decisions and source checks"
                    detail={meetingChecks(room).length ? meetingChecks(room).length + " source checks" : null}
                    onClick={() => openTool("Decisions")}
                  />
                  <DrawerAction
                    icon={ListChecks}
                    label="Follow-ups"
                    detail={suggested ? suggested + " suggested" : null}
                    onClick={() => openTool("Follow-ups")}
                  />
                  <hr />
                  <DrawerAction
                    icon={Radio}
                    label={flags.recording ? "Save my microphone clip" : "Record my microphone"}
                    active={flags.recording}
                    onClick={() => (rec.current ? act("record", toggleRecording) : setDialog("record"))}
                  />
                  <DrawerAction
                    icon={Hand}
                    label={gesture ? "Turn off hand detection" : "Detect raised hand locally"}
                    detail={gesture || "Uses your camera on this device"}
                    onClick={() => act("gesture", toggleGesture)}
                  />
                  {s.host && (
                    <DrawerAction
                      icon={room.locked ? LockOpen : Lock}
                      label={room.locked ? "Unlock invitations" : "Lock invitations"}
                      onClick={() => act("lock", () => send(s, "lock", { locked: !room.locked }))}
                    />
                  )}
                </div>
              )}
            </div>
            {drawer === "Chat" && composer(false)}
            {drawer === "Transcript" && composer(true)}
          </aside>
        )}
      </main>
      <footer className="call-footer">
        <div className="dock" aria-label="Meeting controls" role="group">
          <DockButton
            icon={flags.mic ? Mic : MicOff}
            label="Mic"
            description={flags.mic ? "Mute microphone" : "Turn on microphone"}
            active={flags.mic}
            disabled={unavailable}
            action={() => act("mic", () => media.current.toggle("audio"))}
          />
          <DockButton
            icon={flags.camera ? Camera : CameraOff}
            label="Camera"
            description={flags.camera ? "Turn off camera" : "Turn on camera"}
            active={flags.camera}
            disabled={unavailable}
            action={() => act("camera", () => media.current.toggle("video"))}
          />
          <DockButton
            icon={MonitorUp}
            label="Share"
            active={flags.screen}
            extra="dock-share"
            disabled={unavailable}
            action={() => act("share", () => media.current.toggle("screen"))}
          />
          <span className="dock-sep" />
          <DockButton
            icon={MessageSquare}
            label="Chat"
            active={drawer === "Chat"}
            extra={room.chats.length > lastChat ? "unread" : ""}
            action={(e) => toggleTool("Chat", e)}
          />
          <DockButton
            icon={Captions}
            label="Captions"
            active={drawer === "Transcript" || flags.captions}
            extra="dock-captions"
            action={(e) => toggleTool("Transcript", e)}
          />
          <DockButton
            icon={AudioLines}
            label="Kid"
            description={kid.opened ? "Minimize Kid assistant" : "Open Kid"}
            active={kid.opened}
            extra={"dock-kid" + (kid.offer && !kid.opened ? " unread" : "")}
            action={() => kid.opened ? kid.minimize() : kid.open()}
          />
          <DockButton
            icon={Ellipsis}
            label="More"
            active={drawer === "Controls"}
            action={(e) => toggleTool("Controls", e)}
          />
          <span className="dock-sep" />
          <DockButton
            icon={PhoneOff}
            label="Leave"
            pressed={false}
            extra="end-call"
            disabled={finish}
            action={() => setDialog("leave")}
          />
        </div>
      </footer>
      {dialog === "invite" && (
        <Modal title="Invite someone" onClose={() => setDialog("")}>
          <label>
            Room invitation
            <input readOnly value={invite} onFocus={(e) => e.target.select()} />
          </label>
        </Modal>
      )}
      {(dialog === "captionConsent" || dialog === "captionRecovery") && (
        <Modal title="Start live captions" onClose={() => setDialog("")}>
          {dialog === "captionRecovery" && <p role="alert">Your browser could not reach its speech service. Choose a caption option below to continue.</p>}
          <p>
            {status.localCaptions
              ? "Cuepoint transcribes English on this server. Captions are shared in the meeting. When Kid is on, it sends the question to the answer model."
              : status.transcription === "gemini"
              ? "Gemini Live can transcribe your microphone. Captions are shared in this room, and Kid sends a question to the model for the person answering."
              : voiceSupported()
              ? "Your browser’s speech service may receive microphone audio. Your captions are shared with this meeting. When Kid is on, a question can be sent to the AI model for the person answering."
              : "This browser has no speech recognition available. You can write timestamped notes here. For live speech, use a supported browser or a server with Deepgram or Faster-Whisper configured."}
          </p>
          {status.localCaptions && status.transcription === "gemini" && <p>Gemini captions send your microphone audio to Google. If the connection fails, Cuepoint switches to English captions on this server.</p>}
          {status.localCaptions && voiceSupported() && <p>Browser captions use your browser’s speech service.</p>}
          <div className="inline">
            {status.localCaptions && (
              <button className="primary" disabled={unavailable} onClick={() => act("caption", () => captions("local"))}>
                Use Cuepoint captions
              </button>
            )}
            {status.transcription === "gemini" && (
              <button className={status.localCaptions ? "secondary" : "primary"} disabled={unavailable} onClick={() => act("caption", () => captions("server"))}>
                Use Gemini captions
              </button>
            )}
            {voiceSupported() && (
              <button
                className={status.localCaptions || status.transcription === "gemini" ? "secondary" : "primary"}
                disabled={unavailable}
                onClick={() => act("caption", () => captions("browser"))}
              >
                Use browser captions
              </button>
            )}
            <button
              className="secondary"
              onClick={() => {
                setDialog("");
                openTool("Transcript");
                setTimeout(() => document.querySelector('input[aria-label="Timestamped note"]')?.focus(), 0);
              }}
            >
              Write a note
            </button>
          </div>
        </Modal>
      )}
      {dialog === "record" && (
        <Modal title="Record your microphone?" onClose={() => setDialog("")}>
          <p>
            People in this meeting can play your saved clip. Recording stops when you stop it, leave, or reach
            the clip limit.
          </p>
          <button className="primary" disabled={unavailable} onClick={() => act("record", toggleRecording)}>
            Start my recording
          </button>
        </Modal>
      )}
      {dialog === "leave" && (
        <Modal
          title={s.host ? "Leave or end the meeting?" : "Leave this meeting?"}
          onClose={() => {
            if (!finish) setDialog("");
          }}
        >
          <p>
            {s.host
              ? "Ending the meeting closes the room for everyone and opens its recap. You can also leave it open and rejoin later."
              : "The room stays open for everyone else. You can rejoin until the host ends it."}
          </p>
          <div className="inline">
            <button className="secondary" disabled={finish} onClick={() => leave(false)}>
              Leave meeting
            </button>
            {s.host && (
              <button className="danger" disabled={finish} onClick={() => leave(true)}>
                End for everyone
              </button>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}
