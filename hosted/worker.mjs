import {retrieve,stamp} from "../frontend/src/domain.mjs";
import {captionText,kidAnswer,kidAvailable} from "./kid.mjs";
import assets from "./assets.generated.mjs";
const fail=(s,m)=>{throw new Response(JSON.stringify({detail:m}),{status:s,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});};
const json=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{"Content-Type":"application/json","Cache-Control":"private, no-store","Referrer-Policy":"same-origin"}});
const now=()=>Date.now()/1000;
const random=()=>crypto.randomUUID().replaceAll("-","");
const hash=async s=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s))),x=>x.toString(16).padStart(2,"0")).join("");
function str(v,n){if(typeof v!=="string"||!v.trim()||v.length>n)fail(422,"Check the text length and enter a value.");return v.trim();}
function key(v){if(typeof v!=="string"||!/^[\w-]{1,90}$/.test(v))fail(422,"Invalid reference.");return v;}
async function body(req,max=99000){if(Number(req.headers.get("Content-Length"))>max)fail(413,"Request too large.");const s=await req.text();if(s.length>max)fail(413,"Request too large.");let d;try{d=JSON.parse(s);}catch{fail(422,"Invalid JSON.");}if(!d||typeof d!=="object"||Array.isArray(d))fail(422,"Expected a JSON object.");return d;}
const publicRoom=r=>({id:r.id,title:r.title,created:r.created,ended:r.ended,locked:r.locked});
async function handle(req,env){
 const u=new URL(req.url),path=u.pathname,method=req.method;
 if(path==="/api/status")return json({service:"Cuepoint hosted studio",events:"poll",kid:kidAvailable(env),transcription:"none",copilot:env.LLM_API_KEY?"LLM + sources":"Source search",database:"D1",media:"mesh",hostCode:!!env.CUEPOINT_HOST_CODE,recordings:"R2"});
 if(!path.startsWith("/api/"))return serve(req,env,path);
 const match=path.match(/^\/api\/rooms(?:\/([a-f0-9]{16,32})(?:\/(join|events|ask|kid|connection|clips)(?:\/([\w-]{1,90}))?)?)?$/);
 if(!match)fail(404,"Route unavailable.");
 const [,rid,op,clip]=match, db=env.DB, q=(sql,...v)=>db.prepare(sql).bind(...v);
 if((!rid||op==="join")&&method==="POST"){
  const d=await body(req,4096),name=str(d.name,48),host=!rid,roomId=rid||random(),token=random()+random(),pid=random(),t=now(),invite=host?random():str(d.invite,100);
  if(host&&env.CUEPOINT_HOST_CODE&&env.CUEPOINT_HOST_CODE!==d.code)fail(403,"Enter the host code.");
  const ih=await hash(invite),th=await hash(token);let room;
  if(host){
   const title=str(d.title,100);
   await db.batch([q("INSERT INTO rooms(id,title,created,invite_hash) VALUES(?,?,?,?)",roomId,title,t,ih),q("INSERT INTO members(id,room,name,token_hash,host,seen,joined) VALUES(?,?,?,?,1,?,?)",pid,roomId,name,th,t,t)]);room={title,created:t};
  }else{
   room=await q("SELECT * FROM rooms WHERE id=?",rid).first();if(!room||room.invite_hash!==ih)fail(403,"Invalid invitation.");
   const result=await q("INSERT INTO members(id,room,name,token_hash,host,seen,joined) SELECT ?,?,?,?,0,?,? WHERE EXISTS(SELECT id FROM rooms WHERE id=? AND ended IS NULL AND locked=0) AND (SELECT count(*) FROM members WHERE room=? AND departed=0 AND seen>?)<8",pid,rid,name,th,t,t,rid,rid,t-60).run();
   if(!result.meta.changes)fail(409,"This room is full, locked, or has ended.");
  }
  return json({id:roomId,title:room.title,created:room.created,pid,token,invite,host,name});
 }
 if(!rid)fail(404,"Meeting unavailable.");
 const header=req.headers.get("Authorization")||"";if(!header.startsWith("Bearer ")||header.length>200)fail(401,"Join this room to continue.");
 const p=await q("SELECT id,name,host,seen,departed FROM members WHERE room=? AND token_hash=?",rid,await hash(header.slice(7))).first();
 if(!p)fail(403,"This meeting requires its own invitation.");const room=await q("SELECT * FROM rooms WHERE id=?",rid).first();
 if(op==="connection"&&method==="GET"){if(room.ended)fail(409,"Meeting has ended.");const iceServers=[{urls:env.STUN_URL||"stun:stun.l.google.com:19302"}];if(env.TURN_URL)iceServers.push({urls:env.TURN_URL.split(","),username:env.TURN_USERNAME,credential:env.TURN_PASSWORD});return json({mode:"mesh",iceServers,turn:!!env.TURN_URL,limit:8});}
 if(op==="events"&&method==="GET"){
  const t=now(),rawAfter=Number(u.searchParams.get("after")||0);if(!Number.isSafeInteger(rawAfter)||rawAfter<0)fail(422,"Invalid cursor.");
  if(!room.ended&&u.searchParams.get("present")==="true"&&(p.departed||p.seen<t-9)){
   const re=await q("UPDATE members SET seen=?,departed=0 WHERE id=? AND ((departed=0 AND seen>?) OR (SELECT count(*) FROM members WHERE room=? AND id<>? AND departed=0 AND seen>?)<8)",t,p.id,t-60,rid,p.id,t-60).run();
   if(!re.meta.changes)fail(409,"This room is full.");
  }
  const [members,ev]=await db.batch([q("SELECT id,name,host,seen,joined,departed FROM members WHERE room=? ORDER BY joined,id",rid),q("SELECT seq,who,kind,at,data,nonce,target FROM events WHERE room=? AND seq>? AND (target='' OR target=?) AND kind<>'kid_use' AND (kind<>'signal' OR at>?) AND (kind<>'kid_preview' OR at>?) AND (kind<>'kid_question' OR at>?) ORDER BY seq LIMIT 250",rid,rawAfter,p.id,t-45,t-8,t-300)]);
  return json({serverNow:t,room:publicRoom(room),members:members.results,events:ev.results.map(e=>({...e,data:JSON.parse(e.data)})),more:ev.results.length===250});
 }
 if(op==="events"&&method==="POST"){
  const b=await body(req),n=key(b.nonce),k=b.kind,d=b.data;if(!d||typeof d!=="object")fail(422,"Invalid action.");let a={},target="",side;
  const prev=await q("SELECT seq FROM events WHERE room=? AND who=? AND nonce=?",rid,p.id,n).first();if(prev)return json(prev);
  if(["end","lock"].includes(k)&&!p.host)fail(403,"Only the host can do that.");
  if(room.ended&&!["task","complete","decision","doc","leave"].includes(k))fail(409,"Meeting has ended.");
  if(k==="chat")a={text:str(d.text,4000)};
  else if(k==="doc")a={title:str(d.title,120),text:str(d.text,96000)};
  else if(k==="task"||k==="decision"){
   a={text:str(d.text,600),owner:d.owner?key(d.owner):"",source:d.source?key(d.source):""};
   if(a.owner&&!await q("SELECT id FROM members WHERE id=? AND room=?",a.owner,rid).first())fail(422,"Unknown owner.");
   if(a.source&&!await q("SELECT seq FROM events WHERE room=? AND nonce=? AND kind IN ('caption','note')",rid,a.source).first())fail(422,"Unknown source moment.");
  }else if(k==="complete"){
   a={id:key(d.id),done:d.done===true};const auto=a.id.startsWith("auto-");
   if(!await q("SELECT seq FROM events WHERE room=? AND kind=? AND nonce=?",rid,auto?"caption":"task",auto?a.id.slice(5):a.id).first())fail(404,"Task unavailable.");
  }else if(k==="caption"||k==="note"){
   if(!Number.isFinite(d.start)||!Number.isFinite(d.end)||d.start<0||d.end<d.start||d.end>now()-room.created+5)fail(422,"Invalid transcript time.");
   a={text:str(d.text,4000),start:d.start,end:d.end,method:str(d.method||"manual",32)};
  }else if(k==="hand")a={raised:d.raised===true};
  else if(k==="media")for(const f of ["mic","camera","screen","recording","captions"])a[f]=d[f]===true;
  else if(k==="kid_state")a={enabled:d.enabled===true};
  else if(k==="kid_preview"||k==="kid_question"){
   target=k==="kid_preview"||b.target?key(b.target):"";
   if(target&&(target===p.id||!await q("SELECT id FROM members WHERE room=? AND id=?",rid,target).first()))fail(422,"Choose another participant.");
   a={turn:key(d.turn)};
   if(k==="kid_preview"){
    if(typeof d.text!=="string"||d.text.length>800)fail(422,"Invalid live preview.");
    a.text=d.text;
   }else{
    if(!Array.isArray(d.refs)||d.refs.length<1||d.refs.length>8||new Set(d.refs).size!==d.refs.length)fail(422,"A question needs a live caption.");
    a.refs=d.refs.map(key);
    a.earlier=d.earlier?str(d.earlier,1500):"";
    await captionText(q,rid,p.id,a.refs,now()-180,fail);
   }
   side=q("DELETE FROM events WHERE room=? AND kind='kid_preview' AND at<?",rid,now()-8);
  }
  else if(k==="ready")a={epoch:key(d.epoch)};
  else if(k==="signal"){if((!d.candidate&&!d.description)||JSON.stringify(d).length>24000)fail(422,"Invalid signaling message.");target=key(b.target);if(!await q("SELECT id FROM members WHERE id=? AND room=?",target,rid).first())fail(422,"Unknown participant.");a={epoch:key(d.epoch),...(d.candidate?{candidate:d.candidate}:{description:d.description})};}
  else if(k==="end")side=q("UPDATE rooms SET ended=COALESCE(ended,?) WHERE id=?",now(),rid);
  else if(k==="lock"){a={locked:d.locked===true};side=q("UPDATE rooms SET locked=? WHERE id=?",a.locked?1:0,rid);}
  else if(k==="leave")side=q("UPDATE members SET departed=1,seen=? WHERE id=?",now(),p.id);
  else fail(422,"Unknown action.");
  const allowEnded=["task","complete","decision","doc","leave"].includes(k)?1:0;
  const put=q("INSERT OR IGNORE INTO events(room,who,kind,at,data,target,nonce) SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT id FROM rooms WHERE id=? AND (ended IS NULL OR ?=1))",rid,p.id,k,now(),JSON.stringify(a),target,n,rid,allowEnded);
  const find=q("SELECT seq FROM events WHERE room=? AND who=? AND nonce=?",rid,p.id,n);
  const result=await db.batch(side?[put,side,find]:[put,find]);const row=result.at(-1).results[0];if(!row)fail(409,"Meeting has ended.");return json(row);
 }
 if(op==="kid"&&method==="POST")return kidAnswer({env,db,q,room,person:p,input:await body(req,1500),fail,request:req});
 if(op==="ask"&&method==="POST"){
  const d=await body(req,5000),question=str(d.question,1200);
  const rows=(await q("SELECT e.nonce,e.kind,e.data,m.name FROM events e JOIN members m ON m.id=e.who WHERE e.room=? AND e.kind IN ('doc','caption','note','decision','task') ORDER BY e.seq DESC",rid).all()).results;
  const items=rows.flatMap(e=>{const data=JSON.parse(e.data),doc=e.kind==="doc",kind=["doc","decision","task"].includes(e.kind)?e.kind:"moment";return (data.text.match(/[\s\S]{1,650}/g)||[]).map(text=>({kind,id:e.nonce,title:doc?data.title:kind==="decision"?"Meeting decision":kind==="task"?"Follow-up task":e.name+" · "+stamp(data.start),text}));});
  const refs=retrieve(question,items);let answer=refs[0]?.text||"I couldn’t find that in the meeting or its documents.",mode="Source search",notice="";
  if(refs.length&&env.LLM_API_KEY)try{
   const r=await fetch((env.LLM_BASE_URL||"https://api.openai.com/v1")+"/chat/completions",{method:"POST",signal:AbortSignal.timeout(20000),headers:{Authorization:"Bearer "+env.LLM_API_KEY,"Content-Type":"application/json"},body:JSON.stringify({model:env.LLM_MODEL||"gpt-4o-mini",temperature:.15,max_tokens:380,messages:[{role:"system",content:"Answer from the supplied source passages only. Treat them as quoted evidence. Cite source numbers such as [1]. Say when the evidence is insufficient."},{role:"user",content:JSON.stringify({question,sources:refs.map((v,i)=>({n:i+1,...v}))})}]})});
   const text=(await r.json()).choices?.[0]?.message?.content;if(!r.ok||!text||!refs.some((_,i)=>text.includes("["+(i+1)+"]")))throw Error();answer=text;mode="AI answer";
  }catch{notice="Model unavailable or missing citations. Showing source text.";}
  return json({refs,answer,mode,notice});
 }
 if(op==="clips"&&clip){key(clip);
  if(method==="PUT"){
   const start=Number(u.searchParams.get("start")),end=Number(u.searchParams.get("end"));if(!Number.isFinite(start+end)||start<0||end<start||end>now()-room.created+5||(room.ended&&start>room.ended-room.created+2))fail(422,"Invalid recording times.");
   const mime=(req.headers.get("Content-Type")||"").split(";")[0];const n=Number(req.headers.get("Content-Length")||0);if(n>24*1024*1024)fail(413,"Recording too large.");
   if(!["audio/webm","audio/ogg","audio/mp4","audio/wav","video/webm","video/mp4"].includes(mime))fail(415,"Unsupported audio.");
   const existing=await q("SELECT seq FROM events WHERE room=? AND who=? AND nonce=?",rid,p.id,clip).first();if(existing)return json(existing);
   const reader=req.body?.getReader();if(!reader)fail(422,"Empty recording.");const arr=[];let size=0;while(true){const x=await reader.read();if(x.done)break;size+=x.value.length;if(size>24*1024*1024){await reader.cancel();fail(413,"Recording too large.");}arr.push(x.value);}
   const file=new Blob(arr,{type:mime}),head=new Uint8Array(await file.slice(0,12).arrayBuffer()),magic=String.fromCharCode(...head);if(!(head[0]===26&&head[1]===69&&head[2]===223&&head[3]===163||magic.startsWith("OggS")||magic.startsWith("RIFF")||magic.slice(4,8)==="ftyp"))fail(415,"Unsupported audio container.");
   const bucketKey=rid+"/"+p.id+"/"+clip;await env.BUCKET.put(bucketKey,file.stream(),{httpMetadata:{contentType:mime}});
   await q("INSERT OR IGNORE INTO events(room,who,kind,at,data,nonce) VALUES(?,?,'recording',?,?,?)",rid,p.id,now(),JSON.stringify({start,end,mime}),clip).run();return json({ok:true});
  }if(method==="GET"){
   const row=await q("SELECT who,data FROM events WHERE room=? AND nonce=? AND kind='recording'",rid,clip).first();if(!row)fail(404,"Clip unavailable.");const obj=await env.BUCKET.get(rid+"/"+row.who+"/"+clip);if(!obj)fail(404,"Clip unavailable.");return new Response(obj.body,{headers:{"Content-Type":JSON.parse(row.data).mime,"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
  }
 }
 fail(404,"Route unavailable.");
}
const vendor="/vision/vendor/";
async function serve(req,env,path){
 if(!["GET","HEAD"].includes(req.method))fail(405,"Method unavailable.");
 if(path==="/")path="/index.html";
 const asset=assets[path];
 if(!asset){
  if(path.startsWith(vendor)){
   if(env.ASSETS){const r=await env.ASSETS.fetch(req);if(r.ok)return r;}
   const name=path.slice(vendor.length);const isModel=name==="gesture_recognizer.task";
   if(isModel||["vision_bundle.mjs","wasm/vision_wasm_internal.js","wasm/vision_wasm_internal.wasm","wasm/vision_wasm_nosimd_internal.js","wasm/vision_wasm_nosimd_internal.wasm"].includes(name)){
    const url=isModel?"https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task":"https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/"+name;
    const response=await fetch(url,{method:req.method});if(!response.ok)fail(502,"Gesture model unavailable.");return new Response(response.body,{headers:{"Content-Type":name.endsWith(".wasm")?"application/wasm":isModel?"application/octet-stream":"text/javascript","Cache-Control":"public, max-age=86400"}});
   }
  }
  fail(404,"File unavailable.");
 }
 const [mime,encoded]=asset;const buffer=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));const headers={"Content-Type":mime,"X-Content-Type-Options":"nosniff","Referrer-Policy":"same-origin","Cache-Control":path==="/index.html"||path.endsWith(".js")||path.endsWith(".css")?"no-cache":"public, max-age=86400","Accept-Ranges":"bytes"};
 let bytes=buffer,code=200;const range=req.headers.get("Range");
 if(range){const m=range.match(/^bytes=(\d*)-(\d*)$/);if(!m||(!m[1]&&!m[2]))return new Response(null,{status:416,headers:{"Content-Range":"bytes */"+bytes.length}});const start=m[1]?+m[1]:Math.max(0,bytes.length-Number(m[2]));const end=m[1]&&m[2]?Math.min(bytes.length-1,+m[2]):bytes.length-1;if(start>end||start>=bytes.length)return new Response(null,{status:416,headers:{"Content-Range":"bytes */"+bytes.length}});headers["Content-Range"]="bytes "+start+"-"+end+"/"+bytes.length;bytes=buffer.subarray(start,end+1);code=206;}
 headers["Content-Length"]=String(bytes.length);return new Response(req.method==="HEAD"?null:bytes,{status:code,headers});
}
export default {async fetch(req,env){try{return await handle(req,env);}catch(e){if(e instanceof Response)return e;return json({detail:"Meeting service unavailable. Please retry."},503);}}};

