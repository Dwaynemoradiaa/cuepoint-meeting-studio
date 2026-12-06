class CuepointAudio extends AudioWorkletProcessor {
  constructor() { super(); this.buffer=new Int16Array(1600);this.at=0;this.phase=0;this.sum=0;this.samples=0; }
  process(inputs) {
    const input=inputs[0]?.[0];
    if(!input)return true;
    for(const sample of input){
      this.sum+=sample;this.samples++;this.phase+=16000;
      if(this.phase>=sampleRate){
        this.phase-=sampleRate;
        const x=Math.max(-1,Math.min(1,this.sum/this.samples));
        this.sum=0;this.samples=0;this.buffer[this.at++]=Math.round(x*(x<0?32768:32767));
        if(this.at===this.buffer.length){this.port.postMessage(this.buffer.buffer,[this.buffer.buffer]);this.buffer=new Int16Array(1600);this.at=0;}
      }
    }
    return true;
  }
}
registerProcessor("cuepoint-pcm",CuepointAudio);
