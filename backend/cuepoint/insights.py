"""Versioned analytics for completed meetings. Works inline or in a Celery worker."""
import json
import re
from .database import session
from .rooms import get_room

WORDS=re.compile(r"[^\W_]+(?:['’][^\W_]+)?",re.UNICODE)
POSITIVE=set("ready resolved approved agree good great achieved completed confident cleared".split())
CONCERN=set("risk blocked blocker late concern missing delay delayed failed failure hold issue".split())
ACTION=re.compile(r"^\s*(?:i(?:['’]ll| will)|my action is|action item\b|i can take|i(?:['’]m| am) going to)\s+|\bI['’]ll\s+\w+",re.I)

def analyze(rid):
    with session() as db:
        room=get_room(db,rid)
        at=db.one("SELECT coalesce(max(seq),0) AS revision FROM events WHERE room=? AND kind IN ('caption','task','complete','end')",(rid,))["revision"]
        cached=db.one("SELECT revision,body FROM analysis_cache WHERE room=?",(rid,))
        if room["ended"] and cached and cached["revision"]==at:return json.loads(cached["body"])
        members=db.many("SELECT id,name,joined,seen,departed FROM members WHERE room=? ORDER BY joined,id",(rid,))
        rows=db.many("SELECT seq,who,kind,data,nonce FROM events WHERE room=? AND seq<=? AND kind IN ('caption','task','complete') ORDER BY seq",(rid,at))
    import time
    end=room["ended"] or time.time()
    counts={m["id"]:{**m,"seconds":0,"words":0,"turns":0,"overlaps":0} for m in members}
    turns=[];tasks={};last_end={};timeline=[]
    for ev in rows:
        d=json.loads(ev["data"])
        if ev["kind"]=="task":tasks[ev["nonce"]]=False
        if ev["kind"]=="complete" and d["id"] in tasks:tasks[d["id"]]=d["done"]
        if ev["kind"]=="caption":
            if ACTION.search(d["text"]):tasks["auto-"+ev["nonce"]]=False
            if d.get("method") not in ("note","manual"):turns.append((d["start"],ev["seq"],ev["who"],ev["nonce"],d))
    for start,_,who,nonce,d in sorted(turns):
        p=counts[who];words=WORDS.findall(d["text"].lower())
        p["seconds"]+=max(0,d["end"]-max(start,last_end.get(who,0)))
        p["words"]+=len(words);p["turns"]+=1
        p["overlaps"]+=int(any(other!=who and t>start+.2 for other,t in last_end.items()))
        last_end[who]=max(last_end.get(who,0),d["end"])
        positive=sum(w in POSITIVE for w in words);concern=sum(w in CONCERN for w in words)
        timeline.append({"id":nonce,"start":start,"end":d["end"],"label":"Positive" if positive>concern else "Concern" if concern>positive else "Neutral"})
    people=list(counts.values());total=sum(p["seconds"] for p in people);words=sum(p["words"] for p in people)
    half_up=lambda n:int(n+.5)
    for p in people:
        span=max(0,min(end,p["seen"] if p["departed"] else end)-p["joined"])
        p.update(share=half_up(p["seconds"]*100/total) if total else 0,
                 wpm=half_up(p["words"]*60/p["seconds"]) if p["seconds"] else None,
                 listening=max(0,span-p["seconds"]),ratio=half_up(min(1,p["seconds"]/span)*100) if span else None)
    result={"people":people,"seconds":total,"words":words,"wpm":half_up(words*60/total) if total else None,"overlaps":sum(p["overlaps"] for p in people),"timeline":timeline,"tasks":len(tasks),"complete":sum(tasks.values()),"revision":at}
    if room["ended"]:
        with session(write=True) as db:
            db.execute("""INSERT INTO analysis_cache(room,revision,body) VALUES(?,?,?) ON CONFLICT(room) DO UPDATE SET revision=excluded.revision,body=excluded.body WHERE analysis_cache.revision<=excluded.revision""",(rid,at,json.dumps(result)))
    return result

