export const COLORS=["#4166c5","#a7687a","#408d81","#9474b0","#ae773d","#647f9d"];
export function stamp(seconds) {
  const duration = Number.isFinite(Number(seconds)) ? Math.floor(Math.max(0, Number(seconds))) : 0;
  const hours = Math.floor(duration / 3600);
  const minutes = Math.floor(duration / 60) % 60;
  const end = String(duration % 60).padStart(2, "0");
  return hours ? hours + ":" + String(minutes).padStart(2, "0") + ":" + end : minutes + ":" + end;
}
export const initials=name=>(name||"Guest").trim().split(/\s+/).slice(0,2).map(w=>Array.from(w)[0]).join("").toUpperCase();
export const list=x=>Array.isArray(x)?x:[];
const words=t=>(t||"").toLowerCase().match(/[\p{L}\p{N}]+(?:['’][\p{L}]+)?/gu)||[];
const exclude=new Set("the this that for from how are our did can you what was have with will does pull were about show please hey assistant cuepoint they would why which were made of is and it in to a my on do as at me tell much i has".split(" "));
export function tone(text) {
  const tokens=words(text);
  const plus=tokens.filter(w=>["ready","resolved","approved","agree","good","great","achieved","completed","confident","cleared"].includes(w)).length;
  const minus=tokens.filter(w=>["risk","blocked","blocker","late","concern","missing","delay","delayed","failed","failure","hold","issue"].includes(w)).length;
  return plus>minus?"Positive":minus>plus?"Concern":"Neutral";
}
export function actionCandidate(text) {
  if (/^\s*(?:i(?:['’]ll| will)|my action is|action item\b|i can take|i(?:['’]m| am) going to)\s+/i.test(text) || /\bI['’]ll\s+\w+/i.test(text))
    return text.replace(/^(?:action item|my action is)[:\s]+/i,"").slice(0,360);
  return "";
}
export function assemble(room,members,events) {
  const model={id:room.id,title:room.title,date:new Date(room.created*1000).toISOString(),created:room.created,ended:room.ended,
    locked:Boolean(room.locked),duration:Math.max(0,(room.ended??Date.now()/1000)-room.created),speakers:members.map((m,i)=>({...m,color:COLORS[i%COLORS.length],role:m.host?"Host":"Participant"})),
    transcript:[],tasks:[],decisions:[],docs:[],checks:[],chats:[],recordings:[],raised:{},media:{},kid:{},summary:"",live:!room.ended};
  const tasks=new Map(), docs=new Map();
  for (const ev of events) {
    const d=typeof ev.data==="string"?JSON.parse(ev.data):ev.data;
    if(ev.kind==="caption" || ev.kind==="note"){
      const seg={id:ev.nonce,speaker:ev.who,start:d.start,end:d.end,text:d.text,method:d.method??ev.kind,...(Number.isInteger(d.voice)?{voice:d.voice}:{})};
      model.transcript.push(seg);
      const candidate=actionCandidate(d.text);
      if(candidate && ev.kind==="caption") tasks.set("auto-"+ev.nonce,{id:"auto-"+ev.nonce,text:candidate,source:ev.nonce,owner:ev.who,done:false,suggested:true});
    }
    if(ev.kind==="task")tasks.set(ev.nonce,{id:ev.nonce,...d,done:false});
    if(ev.kind==="complete" && tasks.has(d.id))Object.assign(tasks.get(d.id),{done:d.done,suggested:false});
    if(ev.kind==="decision")model.decisions.push({...d,id:ev.nonce});
    if(ev.kind==="doc")docs.set(ev.nonce,{id:ev.nonce,...d});
    if(ev.kind==="chat")model.chats.push({id:ev.nonce,speaker:ev.who,at:ev.at,text:d.text});
    if(ev.kind==="hand")model.raised[ev.who]=d.raised;
    if(ev.kind==="kid_state")model.kid[ev.who]=d.enabled;
    if(ev.kind==="ready" || ev.kind==="leave")delete model.kid[ev.who];
    if(ev.kind==="media")model.media[ev.who]=d;
    if(ev.kind==="recording")model.recordings.push({...d,id:ev.nonce,speaker:ev.who});
  }
  model.tasks=[...tasks.values()];model.docs=[...docs.values()];
  model.transcript.sort((a,b)=>a.start-b.start || a.id.localeCompare(b.id));
  return model;
}
export function analytics(room) {
  if(room.insights){const colors=Object.fromEntries(room.speakers.map(p=>[p.id,p.color]));return {...room.insights,people:room.insights.people.map(p=>({...p,color:colors[p.id]}))};}
  const turns=room.transcript.filter(s=>s.method!=="note" && s.method!=="manual").slice().sort((a,b)=>a.start-b.start);
  const stats=Object.fromEntries(room.speakers.map(p=>[p.id,{...p,seconds:0,words:0,turns:0,overlaps:0}]));
  const lastEnd={}, timeline=[];
  for (const seg of turns){
    const person=stats[seg.speaker];if(!person)continue;
    const seconds=Math.max(0, seg.end-Math.max(seg.start,lastEnd[seg.speaker]||0));
    person.seconds+=seconds;person.words+=words(seg.text).length;person.turns++;
    if(Object.entries(lastEnd).some(([id,end])=>id!==seg.speaker && end>seg.start+.2)) person.overlaps++;
    lastEnd[seg.speaker]=Math.max(lastEnd[seg.speaker]||0,seg.end);
    timeline.push({start:seg.start,end:seg.end,label:tone(seg.text),id:seg.id,color:person.color});
  }
  const people=Object.values(stats),seconds=people.reduce((n,p)=>n+p.seconds,0),count=people.reduce((n,p)=>n+p.words,0);
  const duration=room.duration||0;
  for(const p of people){
    p.share=seconds?Math.round(p.seconds/seconds*100):0;p.wpm=p.seconds?Math.round(p.words*60/p.seconds):null;
    const span=p.joined && room.created ? Math.max(0,Math.min(room.ended??Date.now()/1000,p.departed?p.seen:(room.ended??Date.now()/1000))-p.joined) : duration;
    p.listening=Math.max(0,span-p.seconds);
    p.ratio=span?Math.round(Math.min(1,p.seconds/span)*100):null;
  }
  return {people,seconds,words:count,wpm:seconds?Math.round(count*60/seconds):null,
    overlaps:people.reduce((n,p)=>n+p.overlaps,0),timeline,complete:room.tasks.filter(t=>t.done).length,tasks:room.tasks.length};
}
const topics={Support:/\bsupport\b/i,Rollout:/\b(rollout|launch|pilot)\b/i,Data:/\b(data|ledger|forecast|sales)\b/i,Access:/\b(access|permission|auth)\b/i,Delivery:/\b(deploy|release|schedule|deadline)\b/i};
export function blockers(rooms) {
 const counts={};for(const r of rooms){const seen=new Set();for(const s of r.transcript)if(tone(s.text)==="Concern") for(const [k,re] of Object.entries(topics))if(re.test(s.text))seen.add(k);
 for(const k of seen)counts[k]=(counts[k]||0)+1;}return Object.entries(counts).sort((a,b)=>b[1]-a[1]);
}
export function sources(room) {
 const docs=room.docs.flatMap(d=>{const parts=d.text.split(/\n\s*\n/).filter(Boolean);
 return parts.flatMap(p=>p.match(/[\s\S]{1,550}/g)||[]).map(text=>({id:d.id,kind:"doc",title:d.title,text}));});
 const speech=room.transcript.map(s=>({id:s.id,kind:"moment",title:(room.speakers.find(p=>p.id===s.speaker)?.name||"Participant")+" · "+stamp(s.start),text:s.text}));
 const decisions=room.decisions.map((d,i)=>({id:d.id||d.source||"decision-"+i,kind:"decision",title:"Meeting decision",text:d.text}));
 const tasks=room.tasks.map(t=>({id:t.id,kind:"task",title:"Follow-up task",text:t.text}));
 return [...docs,...speech,...decisions,...tasks];
}
export function retrieve(question,evidence) {
 const normalize=w=>w.length>4 && w.endsWith("s")?w.slice(0,-1):w;
 const query=[...new Set(words(question).filter(w=>!exclude.has(w)).map(normalize))];
 const ranked=evidence.map(item=>{const title=words(item.title).map(normalize),content=words(item.text).map(normalize);
 const intent=(item.kind==="decision"&&query.includes("decision"))||(item.kind==="task"&&query.some(w=>["task","action","follow"].includes(w)));
 const score=query.reduce((v,w)=>v+(content.includes(w)?2:0)+(title.includes(w)?1:0),intent?5:0);
 return {...item,score:score+(score&&item.kind==="doc"?.25:0)};}).filter(i=>i.score>0).sort((a,b)=>b.score-a.score);
 const seen=new Set();return ranked.filter(i=>{const k=i.kind+"-"+i.id;if(seen.has(k))return false;seen.add(k);return true;}).slice(0,4);
}
export function excerptAnswer(question,room) {
 const hits=retrieve(question,sources(room));return {mode:"Source search",answer:hits.length?hits[0].text:"I couldn’t find that in the meeting or its documents.",refs:hits};
}
export function meetingChecks(room) {
 if(room.checks?.length)return room.checks;
 return room.transcript.flatMap(s=>{
   const numbers=s.text.match(/\b\d+(?:\.\d+)?\s*%/g);if(!numbers)return [];
   const hits=retrieve(s.text,sources({...room,transcript:[],tasks:[],decisions:[]}));if(!hits.length||hits[0].score<4)return [];
   const comparison=hits.find(h=>/\d+(?:\.\d+)?\s*%/.test(h.text));if(!comparison)return [];
   const documented=(comparison.text.match(/\b\d+(?:\.\d+)?\s*%/g)||[]).map(n=>Number.parseFloat(n));
   const agrees=numbers.every(n=>documented.includes(Number.parseFloat(n)));
   return [{id:"check-"+s.id,claim:s.text,source:s.id,doc:comparison.id,quote:comparison.text,verdict:agrees?"figure found":"review",detail:agrees?"The same figure appears in this passage. Check its context.":"The retrieved passage contains a different figure. Compare the measures before drawing a conclusion."}];
 });
}
