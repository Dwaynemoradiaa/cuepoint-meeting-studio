import {id,roomApi,socketURL} from "./client.js";
export async function speech(s,track,onText,onDone,provider){
  const ac=new AudioContext();let ws,source,node,connected=false,stopping=false,finished=false;
  let resolveClosed;const closed=new Promise(resolve=>{resolveClosed=resolve;});
  function close(message){if(finished)return;finished=true;node?.disconnect();source?.disconnect();ac.close().catch(()=>{});if(ws&&ws.readyState<2)ws.close();resolveClosed();onDone(message);}
  try{
    await ac.resume();await ac.audioWorklet.addModule("/pcm.js");source=ac.createMediaStreamSource(new MediaStream([track]));
    node=new AudioWorkletNode(ac,"cuepoint-pcm",{numberOfOutputs:0});ws=new WebSocket(socketURL(s));
    const timeout=setTimeout(()=>{if(!connected)close("Captions could not connect to the speech provider.");},30000);
    ws.onopen=()=>ws.send(JSON.stringify({token:s.token,purpose:"audio",provider}));
    ws.onmessage=({data})=>{const msg=JSON.parse(data);if(msg.type==="ready"&&!stopping){
      if(!connected){connected=true;clearTimeout(timeout);source.connect(node);}
      onText(msg);}
      if(["final","partial","boundary"].includes(msg.type))onText(msg);
      if(msg.type==="error"){clearTimeout(timeout);close(msg.message);}};
    ws.onclose=()=>{clearTimeout(timeout);close(stopping?"":"The caption stream disconnected.");};
    node.port.onmessage=e=>{if(ws.readyState===1&&!stopping&&ws.bufferedAmount<256000)ws.send(e.data);};
    return ()=>{stopping=true;source?.disconnect();if(ws.readyState===1){ws.send("stop");setTimeout(()=>close(""),3500);}else close("");return closed;};
  }catch(e){close("");throw e;}
}
export function recordClip(s,track,created,onError,onSaved){
  if(!globalThis.MediaRecorder)throw Error("This browser does not support microphone recording.");
  let recorder=new MediaRecorder(new MediaStream([track])),parts=[],length=0,start=Math.max(0,Date.now()/1000-created);
  const nonce=id();let resolve;const done=new Promise(r=>{resolve=r;});
  recorder.ondataavailable=e=>{if(e.data.size){parts.push(e.data);length+=e.data.size;if(length>21*1024*1024&&recorder.state==="recording")recorder.stop();}};
  recorder.onstop=async()=>{
    try{const end=Math.max(start,Date.now()/1000-created);const body=new Blob(parts,{type:recorder.mimeType});
      const res=await fetch("/api/rooms/"+s.id+"/clips/"+nonce+"?start="+start+"&end="+end,{method:"PUT",body,headers:{Authorization:"Bearer "+s.token,"Content-Type":body.type}});
      if(!res.ok){let msg=await res.json();throw Error(msg.detail||"Clip upload failed.");}onSaved();
    }catch(e){onError(e.message);}finally{parts=[];resolve();}
  };
  recorder.start(1000);return async()=>{if(recorder.state==="recording")recorder.stop();await done;};
}


export function browserSpeech(s,created,onText,onDone,now=()=>Date.now()/1000){
  const Recognition=globalThis.SpeechRecognition||globalThis.webkitSpeechRecognition;
  if(!Recognition)throw Error("Browser speech recognition is unavailable here.");
  const recognition=new Recognition();
  recognition.lang=navigator.language||"en-US";recognition.continuous=true;recognition.interimResults=true;
  const elapsed=()=>Math.max(0,now()-created);
  let stopped=false,ended=false,ready=false,timer,last=elapsed(),start=last,chain=Promise.resolve();
  let resolveClosed;const closed=new Promise(resolve=>{resolveClosed=resolve;});
  const finish=(message,reason)=>{if(ended)return;ended=true;stopped=true;clearTimeout(timer);resolveClosed();onDone(message,reason);};
  recognition.onstart=()=>{
    if(!stopped&&!ready){ready=true;onText({type:"ready",provider:"browser"});}
  };
  recognition.onspeechstart=()=>{start=elapsed();};
  recognition.onresult=e=>{
    for(let i=e.resultIndex;i<e.results.length;i++){
      const r=e.results[i],text=r[0].transcript.trim();if(!text)continue;
      if(!r.isFinal){onText({type:"partial",text});continue;}
      const end=elapsed(),begin=Math.min(end,Math.max(last,start)),nonce=id();last=end;start=end;
      chain=chain.then(async()=>{await roomApi(s,"events","POST",{kind:"caption",nonce,data:{text:text.slice(0,4000),start:begin,end,method:"Browser speech"}});onText({type:"final",text,nonce});}).catch(e=>{recognition.abort();finish(e.message);});
    }
  };
  recognition.onerror=e=>{
    if(stopped||e.error==="no-speech")return;
    const message=e.error==="network" ? "The browser could not reach its speech recognition service." : "Browser captions stopped ("+e.error+").";
    finish(message,e.error);
  };
  recognition.onend=()=>{if(stopped){chain.finally(()=>finish(""));}else{timer=setTimeout(()=>{try{recognition.start();}catch(e){finish(e.message);}},450);}};
  recognition.start();
  return ()=>{stopped=true;clearTimeout(timer);try{recognition.stop();}catch{}timer=setTimeout(()=>chain.finally(()=>finish("")),2000);return closed;};
}
