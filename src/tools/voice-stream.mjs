import { reportError } from "../ui/metrics.js";
import { markReported } from "../telemetry/reported.js";

// Best effort. Never throws into the audio path.
function report(error,code,name){
  try{
    if(code&&!(error instanceof Error))error=Object.assign(new Error(error),{code},name?{name}:{});
    reportError("playback",error,{tool:"voice"});
    markReported(error);
  }catch{}
}

// Seconds. At every future boundary the next phrase must already be available.
// The latest of those deadlines determines how much to buffer before starting.
export function leadTime(available,rate,future,elapsed=0){
  let produced=0, wait=0, playable=available/rate;
  for(const {render,seconds} of future){
    produced+=render;
    wait=Math.max(wait,produced-elapsed-playable);
    playable+=seconds/rate;
  }
  return wait;
}

export class Forecast {
  constructor(units){
    this.units=units;
    this.done=0;
    this.measured=0;
    this.fresh=0;
    this.seconds=0;
    this.render=0;
    this.last=0;
  }
  record(seconds,render,cached){
    const units=this.units[this.done++];
    if(cached)return;
    this.fresh++;
    this.measured+=units;
    this.seconds+=seconds;
    this.render+=render;
    this.last=render/units;
  }
  get fraction(){
    const weight=a=>a.reduce((sum,x)=>sum+x,0);
    return weight(this.units.slice(0,this.done))/weight(this.units);
  }
  behind(rate){
    // A cold first render alone should not make the whole article wait.
    // Require both the average and the latest fresh sentence to fall behind.
    return this.fresh>=2 && this.render*rate>this.seconds && this.last*this.measured*rate>this.seconds;
  }
  canResume(available,rate,stalls){
    // Recover quickly from one isolated delay. Repeated drains mean the
    // device may be slower than playback, so budget for the entire tail.
    if(stalls===1 && available>=rate && !this.behind(rate))return true;
    return this.canStart(available,rate,0,stalls>1);
  }
  canStart(available,rate,age,fullTail=false){
    if(this.done===this.units.length)return true;
    if(!this.measured || available/rate<.5)return false;
    // Avoid overconfidence from a very short opener. Shorter speech and
    // slower synthesis are the two directions that risk an underrun.
    const cost=Math.max(this.render/this.measured,this.last*.9);
    const pace=this.seconds/this.measured;
    // Reserve the predicted deficit through the last sentence if synthesis
    // loses ground. Keep jitter margins local so they don't multiply into
    // minutes of unnecessary waiting over a long, steady article.
    const behind=this.behind(rate);
    const horizon=!fullTail && !behind && available/rate>=6 ? this.done+3 : undefined;
    const future=this.units.slice(this.done,horizon).map((n,i)=>({
      render:cost*n*(behind && i>=3 ? 1 : 1.08),seconds:pace*n*(behind && i>=3 ? 1 : .96)
    }));
    if(age>future[0].render)return false;
    return leadTime(Math.max(0,available-.35*rate),rate,future,age)===0;
  }
}

// Pitch-preserving overlap-add for the three non-native speeds. Match a
// waveform near each target before crossfading.
// Phrases under 80 ms use shorter frames so they keep the same tempo.
function stretch(input,rate){
  if(rate===1)return input;
  const hop=Math.min(480,input.length>>2||1);
  const output=new Float32Array(Math.round(input.length/rate));
  output.set(input.subarray(0,Math.min(hop*2,output.length)));
  for(let i=hop;i<output.length;i+=hop){
    // Frames that reach the end aim at the phrase's own ending, so a short
    // phrase drops audio from its middle rather than its last syllable.
    const left=output.length-i,last=input.length-Math.min(2*hop,left);
    const target=left>2*hop?Math.min(last,Math.round(i*rate)):last;
    let best=target,score=-Infinity;
    const size=Math.min(hop,left);
    for(let j=Math.max(0,target-180);j<=Math.min(target+180,last);j+=2){
      let xy=0,xx=.00001;
      for(let k=0;k<size;k+=4){
        xy+=output[i+k]*input[j+k];
        xx+=input[j+k]**2;
      }
      const match=xy/Math.sqrt(xx);
      if(match>score){score=match;best=j}
    }
    for(let k=0;k<size;k++)output[i+k]+=(input[best+k]-output[i+k])*k/hop;
    if(i+hop<output.length)output.set(input.subarray(best+hop,best+hop+Math.min(hop,output.length-i-hop)),i+hop);
  }
  return output;
}

// One phrase of 16-bit speech at the chosen speed, for playing and for the saved file.
export function atSpeed(bytes,rate){
  const samples=new Int16Array(bytes.buffer,bytes.byteOffset,bytes.byteLength/2);
  const pcm=new Float32Array(samples.length);
  for(let i=0;i<pcm.length;i++)pcm[i]=samples[i]/32768;
  return stretch(pcm,rate);
}

// Seconds of speech kept on the clock ahead of the listener. A long script
// renders far faster than it plays, and every waiting source holds a decoded
// copy of its audio and costs the audio thread a little on each block.
const AHEAD=30;

// Queue PCM directly on one clock. No src changes, decoder startup, or
// reliance on a main-thread ended event between neighboring phrases.
export class SpeechQueue {
  constructor(onDrain){
    this.onDrain=onDrain;
    this.sources=new Set();
    this.waiting=[];
    this.offset=0;
    this.playing=false;
    this.resetGaps();
  }
  // Playback continuity for telemetry only: silences between phrases that
  // the listener hears. Counting reads the clock; it never moves a source.
  resetGaps(){
    this.gaps={gaps:0,gap_ms:0,gap_max_ms:0};
  }
  noteGap(ms){
    try{
      if(!(ms>0))return;
      const g=this.gaps;
      g.gaps=Math.min(100000,g.gaps+1);
      g.gap_ms=Math.min(86400000,g.gap_ms+Math.round(ms));
      g.gap_max_ms=Math.min(86400000,Math.max(g.gap_max_ms,Math.round(ms)));
    }catch{}
  }
  unlock(){
    this.unlockReported=false;
    if(this.ctx?.state==="closed")this.ctx=null;
    let creating=!this.ctx;
    try{
      const Ctx=globalThis.AudioContext||globalThis.webkitAudioContext;
      if(!Ctx)throw Object.assign(new Error("AudioContext unavailable"),{name:"NotSupportedError"});
      this.ctx??=new Ctx({sampleRate:24000});
      creating=false;
      if(this.ctx.state!=="running"){
        const ctx=this.ctx;
        let timer;
        const clear=()=>{if(timer!==undefined){clearTimeout(timer);timer=undefined}};
        return Promise.race([
          Promise.resolve(ctx.resume()).then(clear,error=>{
            clear();
            this.unlockReported=true;
            if(error?.name==="NotAllowedError")report(Object.assign(new Error(error.message||"AudioContext resume blocked"),{name:"NotAllowedError",code:"autoplay_blocked"}));
            else report(error);
          }),
          new Promise(resolve=>{
            timer=setTimeout(()=>{
              timer=undefined;
              // Still suspended or interrupted after a second: usually no user gesture reached it.
              if(ctx.state==="suspended"||ctx.state==="interrupted"){
                this.unlockReported=true;
                report("AudioContext resume blocked","autoplay_blocked","NotAllowedError");
              }
              resolve();
            },1000);
          })
        ]);
      }
    }catch(error){
      this.unlockReported=true;
      if(creating)report(Object.assign(new Error("AudioContext could not be created"),{code:"audio_context_failed",name:error?.name}));
      else report(error);
    }
  }
  get time(){
    return this.playing ? Math.min(this.end, this.offset+Math.max(0,this.ctx.currentTime-this.origin)*this.rate) : this.offset;
  }
  pause(){
    this.offset=this.time;
    this.playing=false;
    this.waiting=[];
    for(const node of this.sources){node.onended=null;node.stop();node.disconnect()}
    this.sources.clear();
  }
  start(parts,rate){
    try{
      this.rate=rate;
      this.origin=this.ctx.currentTime+.045;
      this.cursor=this.origin;
      this.playing=true;
      this.joined=0;
      this.waiting=parts.filter(part=>part.end>this.offset);
      this.fill();
      // Nothing left to play from here: drain now, as the last source would,
      // so the caller can stall or finish instead of waiting on silence.
      if(!this.sources.size)this.drainEmpty();
    }catch(error){
      report(error);
      this.halt();
      throw error;
    }
  }
  drainEmpty(){
    this.playing=false;
    queueMicrotask(()=>{if(!this.playing&&!this.sources.size)this.onDrain()});
  }
  halt(){
    this.playing=false;
    this.waiting=[];
    for(const node of this.sources){
      node.onended=null;
      try{node.stop()}catch{}
      try{node.disconnect()}catch{}
    }
    this.sources.clear();
  }
  append(part){
    if(!this.playing)return;
    this.waiting.push(part);
    try{
      this.fill();
    }catch(error){
      report(error);
      throw error;
    }
  }
  // Each phrase that ends makes room for more. Two always follow the one that
  // is playing, however long it is, so a late ended event cannot leave a gap.
  fill(){
    while(this.waiting.length && (this.sources.size<3 || this.cursor-this.ctx.currentTime<AHEAD))this.schedule(this.waiting.shift());
  }
  schedule(part){
    if(!this.playing || part.end<=this.offset)return;
    const ctx=this.ctx;
    const data=atSpeed(part.bytes,this.rate);
    if(!data.length)return; // AudioBuffer cannot be empty.
    const buf=ctx.createBuffer(1,data.length,24000);
    buf.copyToChannel(data,0);
    const node=ctx.createBufferSource();
    node.buffer=buf;
    node.connect(ctx.destination);
    const skip=Math.max(0,this.offset-part.start)/this.rate;
    this.sources.add(node);
    node.onended=()=>{
      node.disconnect();
      if(!this.sources.delete(node))return;
      try{this.fill()}catch(error){this.waiting=[];report(error)}
      if(this.sources.size)return;
      this.offset=this.end;
      this.playing=false;
      this.onDrain();
    };
    // A late chunk can arrive before the previous source's ended callback.
    // Shift the clock by the gap so the next phrase cannot overlap it.
    const late=Math.max(0,ctx.currentTime-this.cursor);
    // After the first phrase of a start, a late phrase is an audible gap.
    if(this.joined++ && late>0)this.noteGap(late*1000);
    this.origin+=late;
    this.cursor+=late;
    node.start(this.cursor,skip);
    this.cursor+=buf.duration-skip;
    this.end=part.end;
  }
}
