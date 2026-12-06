export const id=()=>crypto.randomUUID().replaceAll("-","");
export function saved(key,fallback){try{return JSON.parse(localStorage.getItem("cuepoint."+key))??fallback;}catch{return fallback;}}
export function save(key,value){try{localStorage.setItem("cuepoint."+key,JSON.stringify(value));}catch{}}
export async function api(path,session,method="GET",body){
  const headers=session?{Authorization:"Bearer "+session.token}:{};
  if(body!==undefined)headers["Content-Type"]="application/json";
  const res=await fetch("/api/"+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body),cache:"no-store"});
  let data;try{data=await res.json();}catch{throw Error("The meeting server could not be reached.");}
  if(!res.ok)throw Error(data.detail||"The request could not be completed.");
  return data;
}
export const roomApi=(s,path,method,body)=>api("rooms/"+s.id+"/"+path,s,method,body);
export const send=(s,kind,data={},target="",nonce=id())=>roomApi(s,"events","POST",{kind,data,target,nonce});
export const socketURL=s=>(location.protocol==="https:"?"wss:":"ws:")+"//"+location.host+"/api/rooms/"+s.id+"/ws";
export async function snapshot(s){
  let after=0, all=[], frame;
  do{frame=await roomApi(s,"events?after="+after);all.push(...frame.events);if(frame.events.length)after=frame.events.at(-1).seq;}while(frame.more);
  return {...frame,events:all};
}
export function subscribe(s,mode,onFrame,onError){
  let closed=false,ws,timer,cursor=0,failures=0;
  function accept(frame){
    if(closed)return;
    if(frame.type==="error"){onError(frame.message);return;}
    if(!frame.room)return;
    frame.events=frame.events.filter(e=>e.seq>cursor);
    if(frame.events.length)cursor=frame.events.at(-1).seq;
    onFrame(frame);
  }
  async function poll(){
    if(closed)return;
    let delay=1050;
    try{const f=await roomApi(s,"events?present=true&after="+cursor);accept(f);failures=0;if(f.more)delay=0;}
    catch(e){if(++failures===2)onError(e.message);delay=2400;}
    if(!closed)timer=setTimeout(poll,delay);
  }
  if(mode==="websocket"){
    ws=new WebSocket(socketURL(s));ws.onopen=()=>ws.send(JSON.stringify({token:s.token,purpose:"events",after:cursor}));
    ws.onmessage=e=>{try{accept(JSON.parse(e.data));}catch{onError("Could not read a meeting update.");}};
    ws.onclose=()=>{if(!closed)poll();};
  }else poll();
  return ()=>{closed=true;clearTimeout(timer);if(ws)ws.close();};
}
export async function copyText(value){try{await navigator.clipboard.writeText(value);return true;}catch{return false;}}
export function download(filename,content,type){const u=URL.createObjectURL(new Blob([content],{type}));const a=document.createElement("a");a.href=u;a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(u),6000);}

