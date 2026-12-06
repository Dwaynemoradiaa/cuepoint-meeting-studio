import React, {useEffect, useRef, useState} from "react";
import {AudioLines, ChevronDown, ChevronLeft, ChevronRight, CircleHelp, Copy, FileText,
  LockKeyhole, Maximize2, Mic, Minimize2, Minus, Radio, RotateCcw, Settings2, Square, Waves} from "lucide-react";
import {copyText} from "./client.js";
import "./kid.css";

function inline(text) {
  return text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g).map((part,i) => {
    if (part.startsWith("**") && part.endsWith("**")) return <strong key={i}>{part.slice(2,-2)}</strong>;
    if (part.length > 2 && part.startsWith("`") && part.endsWith("`")) return <code key={i}>{part.slice(1,-1)}</code>;
    return part;
  });
}

function AnswerText({text}) {
  const blocks = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length;) {
    const value = lines[i++].trimEnd();
    if (value.startsWith("```")) {
      const code = [];
      while (i < lines.length && !lines[i].startsWith("```")) code.push(lines[i++]);
      i++;
      blocks.push(<pre key={i}><code>{code.join("\n")}</code></pre>);
    } else if (/^\s*([-*]|\d+[.)])\s+/.test(value)) {
      const ordered = /^\s*\d/.test(value);
      const prefix = ordered ? /^\s*\d+[.)]\s+/ : /^\s*[-*]\s+/;
      const list = [value.replace(prefix,"")];
      while (i < lines.length && prefix.test(lines[i])) list.push(lines[i++].replace(prefix,""));
      const List = ordered ? "ol" : "ul";
      blocks.push(<List key={i}>{list.map((v,j) => <li key={j}>{inline(v)}</li>)}</List>);
    } else if (/^#{1,6}\s/.test(value)) {
      blocks.push(<h4 key={i}>{inline(value.replace(/^#+\s+/,""))}</h4>);
    } else if (value.trim()) blocks.push(<p key={i}>{inline(value)}</p>);
  }
  return blocks;
}

export function KidPanel({kid, provider, host, captions, captioners, voice, voiceBusy, voicePending, toast, focusDock}) {
  const [expanded, expand] = useState(false);
  const [settings, configure] = useState(false);
  const scroll = useRef(null);
  const item = kid.items.find(i => i.seq === kid.selected);
  const index = kid.items.indexOf(item);
  function hide() { kid.minimize(); focusDock(); }
  useEffect(() => {
    if (!kid.opened) return;
    function key(e) {
      if (e.key === "Escape" && !document.querySelector("dialog[open]")) {
        kid.minimize(); focusDock();
      }
    }
    window.addEventListener("keydown",key);
    return () => window.removeEventListener("keydown",key);
  }, [kid.opened]);
  useEffect(() => { if (scroll.current) scroll.current.scrollTop = 0; }, [kid.selected, kid.opened, settings]);
  useEffect(() => { if (kid.selected) configure(false); }, [kid.selected]);
  if (!kid.opened) return null;
  const working = item && ["connecting","writing","queued"].includes(item.phase);
  const activeCaptions = captioners.length ? captioners.join(", ") : "";
  const intro = !kid.enabled || !provider;
  return (
    <aside className={"kid-panel" + (expanded ? " kid-expanded" : "")} aria-label="Kid private assistant">
      <div className="kid-head">
        <span className="kid-glyph"><AudioLines size={23}/></span>
        <div className="kid-title"><h2>Kid</h2><span><LockKeyhole size={11}/> Only you</span></div>
        <div className="kid-actions">
          {kid.enabled && <button aria-label="Kid settings" aria-pressed={settings} title="Settings"
            onClick={() => configure(!settings)}><Settings2 size={16}/></button>}
          <button aria-label={expanded?"Compact Kid":"Expand Kid"} title={expanded?"Compact":"Expand"}
            onClick={() => expand(!expanded)}>{expanded ? <Minimize2 size={15}/> : <Maximize2 size={15}/>}</button>
          <button aria-label="Minimize Kid" title="Minimize" onClick={hide}><Minus size={19}/></button>
        </div>
      </div>
      <div className="kid-scroll" ref={scroll} tabIndex={0} aria-label="Kid panel content">
        {intro ? (
          <div className="kid-welcome">
            <span className="kid-orbit"><Waves size={30}/></span>
            <h3>{provider ? "Questions for you" : "Connect Kid"}</h3>
            <p>{provider ? "When someone asks you a question, Kid uses their shared captions to write an answer here."
              : host ? "Set GEMINI_API_KEY in your meeting server’s environment to enable live answers." : "The meeting owner needs to connect an AI model before Kid can answer."}</p>
            {provider && <button className="kid-primary" onClick={() => kid.toggle(true)} disabled={kid.switching}>
              <AudioLines size={16}/>{kid.switching ? "Turning on…" : "Turn on Kid"}</button>}
            {provider && <small>The room can see when Kid is on.</small>}
          </div>
        ) : settings ? (
          <div className="kid-settings">
            <h3>Assistant settings</h3>
            <label className="kid-setting"><FileText size={17}/><span>Use shared documents<small>Include relevant passages with your question.</small></span>
              <input type="checkbox" checked={kid.docs} onChange={e=>kid.setDocs(e.target.checked)}/></label>
            <button className="kid-quiet" disabled={kid.switching} onClick={async()=>{await kid.toggle(false);configure(false);}}>Turn off Kid</button>
          </div>
        ) : (
          <>
            {kid.preview && <div className="kid-hearing"><span><Radio size={13}/>{kid.preview.speaker} is asking</span><p>{kid.preview.text}</p></div>}
            {!item && !kid.preview && (
              <div className="kid-wait">
                <span className="kid-listen-mark"><i/><i/><i/><i/><i/></span>
                <h3>{activeCaptions ? "Listening for your question" : "Waiting for shared captions"}</h3>
                <p>{activeCaptions ? "Kid will open here when someone asks you a question." : "The person asking can turn on their captions from Kid or the meeting controls."}</p>
              </div>
            )}
            {item && <article className="kid-result">
              <div className="kid-question"><span><CircleHelp size={13}/>{item.speaker} asked</span><h3>{item.question || "Opening the question…"}</h3></div>
              <div className="kid-answer-head"><AudioLines size={15}/><strong>Kid’s answer</strong>
                <small role="status">{({queued:"Queued",connecting:"Connecting…",writing:"Writing…",ready:"Ready",stopped:"Stopped",error:"Interrupted"})[item.phase]}</small></div>
              {item.text && <div className="kid-answer"><AnswerText text={item.text}/></div>}
              {working && !item.text && <div className="kid-loading" aria-hidden="true"><i/><i/><i/></div>}
              {item.error && <p className="kid-error" role="alert">{item.error}</p>}
              {!!item.sources.length && <details className="kid-sources"><summary><FileText size={14}/>Meeting sources ({item.sources.length})<ChevronDown size={13}/></summary>
                {item.sources.map((s,i)=><div key={i}><b>[{i+1}] {s.title}</b><p>{s.text}</p></div>)}</details>}
              <div className="kid-result-actions">
                {working && <button onClick={kid.stop}><Square size={12}/>Stop</button>}
                {["stopped","error"].includes(item.phase) && <button onClick={() => kid.retry(item)}><RotateCcw size={13}/>Retry</button>}
                {item.text && <button onClick={async()=>toast(await copyText(item.text)?"Answer copied":"Select the answer to copy it.")}><Copy size={13}/>Copy</button>}
                {kid.items.length>1 && <div className="kid-pager"><button disabled={index===kid.items.length-1} aria-label="Older answer" onClick={()=>kid.select(kid.items[index+1].seq)}><ChevronLeft size={14}/></button>
                  <span>{kid.items.length-index} / {kid.items.length}</span><button disabled={index===0} aria-label="Newer answer" onClick={()=>kid.select(kid.items[index-1].seq)}><ChevronRight size={14}/></button></div>}
              </div>
            </article>}
            {kid.offer && <div className="kid-offer"><span>Open question from {kid.offer.speaker}</span><button onClick={kid.takeOffer}>Answer this</button></div>}
          </>
        )}
        {kid.notice && <p role="alert" className="kid-error">{kid.notice}</p>}
      </div>
      {provider && <div className="kid-foot">
        <span className={activeCaptions?"kid-status lit":"kid-status"} title={activeCaptions || "Captions are off"}>{activeCaptions ? "Captions live" : "Captions off"}</span>
        <button onClick={voice} disabled={voiceBusy} title={captions ? "Stop sharing your captions" : "Share your speech as room captions"}><Mic size={13}/>{voicePending ? "Cancel connection" : captions ? "Stop my captions" : "Start my captions"}</button>
      </div>}
    </aside>
  );
}
