import {id,roomApi,send} from "./client.js";
export class MeetingMedia {
  constructor(session,change,error){
    this.s=session;this.change=change;this.error=error;this.epoch=id();this.peers=new Map();this.remote=new Map();this.remoteEpoch=new Map();this.audio=null;this.video=null;this.screen=null;this.closed=false;this.chain=Promise.resolve();
  }
  async init(){
    this.config=await roomApi(this.s,"connection");if(this.closed)return;
    if(this.config.mode==="livekit"){
      const {Room,RoomEvent}=await import("livekit-client");if(this.closed)return;
      this.lk=new Room({adaptiveStream:true,dynacast:true});
      const refresh=p=>{
        const tracks=Array.from(p.trackPublications.values()).map(v=>v.track?.mediaStreamTrack).filter(Boolean);
        this.remote.set(p.identity,new MediaStream(tracks));this.notify();
      };
      this.lk.on(RoomEvent.TrackSubscribed,(_t,_pub,p)=>refresh(p));
      this.lk.on(RoomEvent.TrackUnsubscribed,(_t,_pub,p)=>refresh(p));
      this.lk.on(RoomEvent.ParticipantDisconnected,p=>{this.remote.delete(p.identity);this.notify();});
      await this.lk.connect(this.config.url,this.config.token);if(this.closed){await this.lk.disconnect();return;}
    }
    const ready=await send(this.s,"ready",{epoch:this.epoch});
    this.notify();
    return ready.seq;
  }
  notify(){
    if(this.closed)return;
    const tracks=[this.audio,this.screen||this.video].filter(Boolean);
    const before=this.local?.getTracks()||[];
    if(!this.local||before.length!==tracks.length||tracks.some(t=>!before.includes(t)))this.local=new MediaStream(tracks);
    this.change({local:this.local,remote:new Map(this.remote),mic:!!this.audio,camera:!!this.video,screen:!!this.screen});
  }
  async receive(ev){
    if(this.closed||!this.config||this.config.mode==="livekit"||ev.who===this.s.pid)return;
    if(ev.kind==="leave"){this.drop(ev.who);return;}
    if(ev.kind==="ready"){
      const epoch=ev.data.epoch;if(this.remoteEpoch.get(ev.who)===epoch)return;
      this.drop(ev.who);this.remoteEpoch.set(ev.who,epoch);
      // Send our current epoch to a newcomer without replaying historical SDP.
      const p=this.peer(ev.who);
      if(this.s.pid<ev.who){await this.offer(p,ev.who);}
      else await send(this.s,"signal",{epoch:this.epoch,description:{type:"hello"}},ev.who);
    }else if(ev.kind==="signal"&&ev.target===this.s.pid){
      const {description,candidate,epoch}=ev.data;
      if(!epoch)return;
      if(this.remoteEpoch.get(ev.who)!==epoch){this.drop(ev.who);this.remoteEpoch.set(ev.who,epoch);}
      const p=this.peer(ev.who);
      if(description?.type==="hello"){if(this.s.pid<ev.who&&p.pc.signalingState==="stable"&&!p.pc.currentRemoteDescription)await this.offer(p,ev.who);return;}
      if(description){
        if(!["answer","offer"].includes(description.type))return;
        if(description.type==="answer"&&p.pc.signalingState!=="have-local-offer")return;
        await p.pc.setRemoteDescription(description);
        for(const ice of p.ice.splice(0))await p.pc.addIceCandidate(ice);
        if(description.type==="offer"){
          // Bind our outgoing tracks to the media sections in the remote offer.
          for(const transceiver of p.pc.getTransceivers()){
            const audio=transceiver.receiver.track.kind==="audio";
            p[audio?"a":"v"]=transceiver;
            transceiver.direction="sendrecv";
            await transceiver.sender.replaceTrack(audio?this.audio:this.screen||this.video);
          }
          await p.pc.setLocalDescription(await p.pc.createAnswer());
          await this.signal(ev.who,{description:p.pc.localDescription.toJSON()});
        }
      }else if(candidate){if(p.pc.remoteDescription)await p.pc.addIceCandidate(candidate);else p.ice.push(candidate);}
    }
  }
  enqueue(ev){this.chain=this.chain.then(()=>this.receive(ev)).catch(e=>{if(!this.closed)this.error("Media connection: "+e.message);});}
  signal(pid,data){return send(this.s,"signal",{...data,epoch:this.epoch},pid);}
  peer(pid){
    if(this.peers.has(pid))return this.peers.get(pid);
    const pc=new RTCPeerConnection({iceServers:this.config.iceServers});const stream=new MediaStream();
    const p={pc,ice:[],a:null,v:null};
    pc.ontrack=e=>{if(!stream.getTrackById(e.track.id))stream.addTrack(e.track);this.remote.set(pid,stream);this.notify();};
    pc.onicecandidate=e=>{if(e.candidate&&!this.closed)this.signal(pid,{candidate:e.candidate.toJSON()}).catch(this.error);};
    pc.onconnectionstatechange=()=>{if(pc.connectionState==="failed"&&!this.closed)this.error("Media could not connect. Retry the room or configure TURN on this server.");};
    this.peers.set(pid,p);return p;
  }
  async offer(p,pid){
    if(p.pc.signalingState!=="stable")return;
    p.a??=p.pc.addTransceiver(this.audio||"audio",{direction:"sendrecv"});
    p.v??=p.pc.addTransceiver(this.screen||this.video||"video",{direction:"sendrecv"});
    await p.pc.setLocalDescription(await p.pc.createOffer());
    await this.signal(pid,{description:p.pc.localDescription.toJSON()});
  }
  drop(pid){const p=this.peers.get(pid);if(p)p.pc.close();this.peers.delete(pid);this.remote.delete(pid);this.notify();}
  async publish(kind){
    const track=kind==="audio"?this.audio:this.screen||this.video;
    if(this.lk){
      const prev=this["pub"+kind];if(prev){await this.lk.localParticipant.unpublishTrack(prev,false);this["pub"+kind]=null;}
      if(track){const publication=await this.lk.localParticipant.publishTrack(track);this["pub"+kind]=publication.track;}
    }else await Promise.all([...this.peers.values()].map(p=>(kind==="audio"?p.a:p.v)?.sender.replaceTrack(track)));
    this.notify();
  }
  async toggle(key){
    const kind=key==="audio"?"audio":"video";
    if(this[key]){const prev=this[key];this[key]=null;prev.onended=null;prev.stop();await this.publish(kind);return;}
    if(!navigator.mediaDevices)throw Error("Open the room over HTTPS or localhost to use your devices.");
    const stream=key==="screen"?await navigator.mediaDevices.getDisplayMedia({video:true,audio:false}):await navigator.mediaDevices.getUserMedia(key==="audio"?{audio:{echoCancellation:true,noiseSuppression:true}}:{video:{width:{ideal:960},height:{ideal:540}}});
    const track=stream.getTracks()[0];if(this.closed){track.stop();return;}
    this[key]=track;track.onended=()=>{if(this[key]===track){this[key]=null;this.publish(kind).catch(this.error);}};
    try{await this.publish(kind);}catch(e){this[key]=null;track.stop();this.notify();throw e;}
  }
  close(){this.closed=true;for(const p of this.peers.values())p.pc.close();this.peers.clear();this.lk?.disconnect();for(const t of [this.audio,this.video,this.screen])if(t){t.onended=null;t.stop();}}
}

