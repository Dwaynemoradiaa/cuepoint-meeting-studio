import React, { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  AudioLines,
  CameraOff,
  Clock3,
  History,
  Link2,
  LockKeyhole,
  MicOff,
  Video,
} from "lucide-react";
import { Mark } from "./ui.jsx";
import { parseInvite } from "./invites.mjs";

function LocalClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const interval = setInterval(() => setNow(new Date()), 15000);
    return () => clearInterval(interval);
  }, []);
  return (
    <time className="local-clock" dateTime={now.toISOString()}>
      <Clock3 size={15} />
      {now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
    </time>
  );
}

export function Brand({ onClick }) {
  return onClick ? (
    <button className="brand" aria-label="Cuepoint home" onClick={onClick}>
      <Mark />
      Cuepoint
    </button>
  ) : (
    <span className="brand">
      <Mark />
      Cuepoint
    </span>
  );
}

export function Lobby({
  page,
  hasMeetings,
  status,
  name,
  setName,
  joinLink,
  session,
  enter,
  go,
  opening,
  failure,
}) {
  const [link, setLink] = useState(""),
    [title, setTitle] = useState(""),
    [code, setCode] = useState("");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const firstField = useRef(null);
  const home = page === "home",
    isJoin = page === "join",
    requestLink = page === "invite";
  useEffect(() => {
    if (!home) firstField.current?.focus({ preventScroll: true });
  }, [page, home]);
  const submit = async (event) => {
    event.preventDefault();
    if (busy) return;
    setError("");
    if (requestLink) {
      try {
        go(parseInvite(link, location.href).route);
      } catch (e) {
        setError(e.message);
      }
      return;
    }
    if (!name.trim()) {
      setError("Enter the name you want others to see.");
      return;
    }
    setBusy(true);
    try {
      await enter({
        name: name.trim(),
        title: title.trim() || name.trim() + "’s meeting",
        code,
        joinLink: isJoin ? joinLink : null,
      });
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="lobby">
      <div className="lobby-art" aria-hidden="true" />
      <header className="site-header">
        <Brand onClick={home ? undefined : () => go("home")} />
        <div className="header-tools">
          <LocalClock />
          {hasMeetings && (
            <button className="history-link" onClick={() => go("meetings")}>
              <History size={17} />
              <span>My meetings</span>
            </button>
          )}
        </div>
      </header>
      <main className={"lobby-main " + (home ? "is-home" : "is-form")}>
        {home ? (
          <div className="landing-content">
            <div className="meeting-emblem" aria-hidden="true">
              <AudioLines size={38} strokeWidth={1.8} />
            </div>
            <h1>
              Ready to meet<span>?</span>
            </h1>
            <p>Start a video meeting or join with an invite link.</p>
            <div className="entry-actions">
              <button className="primary hero-action" onClick={() => go("start")}>
                <Video size={21} />
                Start a meeting
              </button>
              <button className="secondary hero-action" onClick={() => go("invite")}>
                <Link2 size={20} />
                Join with a link
              </button>
            </div>
          </div>
        ) : (
          <section className="setup-card">
            <button className="back-link" onClick={() => go("home")}>
              <ArrowLeft size={16} />
              Back to lobby
            </button>
            <h1>{requestLink ? "Join with a link" : isJoin ? "Join a meeting" : "Start a meeting"}</h1>
            <p className="setup-intro">
              {requestLink
                ? "Paste the invitation your host shared."
                : isJoin && session
                  ? "You’ve already joined this room on this browser."
                  : "Choose the name others will see in the room."}
            </p>
            {isJoin && !joinLink ? (
              <div className="stack">
                <p className="error" role="alert">
                  This invitation is incomplete. Ask your host for a new link.
                </p>
                <button className="secondary" onClick={() => go("invite")}>
                  Enter another link
                </button>
              </div>
            ) : isJoin && session ? (
              <button className="primary stretch" disabled={opening} onClick={() => go("room/" + session.id)}>
                <Video size={18} />
                {opening ? "Checking meeting…" : "Open meeting"}
              </button>
            ) : (
              <form className="form" onSubmit={submit}>
                {requestLink ? (
                  <label>
                    Invitation link
                    <input
                      ref={firstField}
                      autoComplete="off"
                      spellCheck={false}
                      value={link}
                      maxLength={1500}
                      onChange={(e) => setLink(e.target.value)}
                      placeholder="Paste your Cuepoint link"
                      required
                    />
                  </label>
                ) : (
                  <>
                    <label>
                      Your name
                      <input
                        ref={firstField}
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        maxLength={48}
                        autoComplete="given-name"
                        placeholder="Display name"
                        required
                      />
                    </label>
                    {!isJoin && (
                      <label>
                        <span>
                          Meeting title <small>Optional</small>
                        </span>
                        <input
                          value={title}
                          maxLength={100}
                          onChange={(e) => setTitle(e.target.value)}
                          placeholder="Give your meeting a name"
                        />
                      </label>
                    )}
                    {!isJoin && status.hostCode && (
                      <label>
                        Host code
                        <input
                          type="password"
                          value={code}
                          onChange={(e) => setCode(e.target.value)}
                          autoComplete="off"
                          required
                        />
                      </label>
                    )}
                    <p className="device-note">
                      <CameraOff size={16} />
                      <MicOff size={16} />
                      Camera and microphone start off.
                    </p>
                  </>
                )}
                {(error || failure) && (
                  <p className="error" role="alert">
                    {error || failure}
                  </p>
                )}
                <button className="primary stretch" disabled={busy}>
                  {requestLink ? <Link2 size={17} /> : <Video size={18} />}
                  {requestLink
                    ? "Continue"
                    : busy
                      ? "Connecting…"
                      : isJoin
                        ? "Join meeting"
                        : "Enter meeting"}
                </button>
              </form>
            )}
          </section>
        )}
      </main>
      <footer className="lobby-footer">
        <LockKeyhole size={13} />
        Invite-only meetings
      </footer>
    </div>
  );
}
