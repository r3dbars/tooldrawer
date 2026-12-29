import { getAudioContext } from "./sfx.js";
import { reportError } from "./metrics.js";

export const buttonVolume=.85;
const tones={
  open:[365,615,.095,.054], close:[575,355,.078,.047],
  done:[645,865,.108,.048], edit:[750,520,.05,.035],
  pick:[475,895,.135,.052], hear:[710,840,.035,.032], stop:[450,290,.045,.035],
  example:[370,560,.085,.045],
  grab:[720,430,.029,.038], release:[435,595,.027,.025]
};
export function cue(name){
  const ctx=getAudioContext();
  if(!ctx)return;
  const [from,to,duration,volume]=tones[name];
  const buffer=ctx.createBuffer(1,Math.ceil(ctx.sampleRate*duration),ctx.sampleRate);
  const out=buffer.getChannelData(0);
  let phase=0;
  for(let i=0;i<out.length;i++){
    const x=i/out.length;
    phase+=2*Math.PI*(from+(to-from)*x)/ctx.sampleRate;
    const envelope=Math.min(1,i/(ctx.sampleRate*.003))*(1-x)**2;
    out[i]=buttonVolume*volume*envelope*(Math.sin(phase)+.16*Math.sin(phase*2.01));
  }
  const source=ctx.createBufferSource();
  source.buffer=buffer;source.connect(ctx.destination);source.start();
}

// Small overlapping windows of the recording follow the pointer. Read PCM
// in either direction, keeping only a few milliseconds of sound in flight.
export class Scrubber {
  begin(time,stamp,playing=true){
    this.level=playing ? .63 : .50;
    this.end(false);
    this.ctx=getAudioContext();
    if(!this.ctx)return;
    this.time=time;this.stamp=stamp;this.velocity=0;
    cue("grab");
  }
  move(time,stamp,read){
    const ctx=this.ctx;
    if(!ctx || document.documentElement.dataset.sound!=="on")return;
    const elapsed=stamp-this.stamp;
    if(elapsed<22)return;
    const delta=time-this.time;
    this.time=time;this.stamp=stamp;
    if(Math.abs(delta)<.001)return;
    const raw=delta*1000/Math.min(elapsed,60);
    this.velocity=raw*this.velocity>0 ? this.velocity*.28+raw*.72 : raw;
    const direction=Math.sign(this.velocity);
    const rate=Math.max(.12,Math.min(12,Math.abs(this.velocity)));
    const length=Math.ceil(.054*rate*24000);
    const buffer=ctx.createBuffer(1,length,24000);
    const data=buffer.getChannelData(0);
    const center=Math.round(time*24000);
    for(let i=0;i<length;i++){
      const index=center+direction*(i-Math.floor(length/2));
      const envelope=Math.sin(Math.PI*i/length)**2;
      data[i]=read(index)*envelope*this.level;
    }
    const source=ctx.createBufferSource();
    source.buffer=buffer;source.playbackRate.value=rate;
    source.connect(ctx.destination);source.start();
  }
  end(release=true){
    if(release && this.ctx)cue("release");
    this.ctx=null;
  }
}

export function createAuditions(assetBase, pause, showError) {
  let sampleAudio, listening;
  function stopAudition() {
    const clip = sampleAudio;
    sampleAudio = null;
    clip?.pause();
    if (listening) {
      if (!listening.querySelector("svg")) listening.textContent = "▶";
      listening.setAttribute("aria-pressed", "false");
      listening = null;
    }
  }
  async function hear(v, button) {
    const stopping = listening === button;
    stopAudition();
    cue(stopping ? "stop" : "hear");
    if (stopping) return;
    pause();
    const slug = v.sample || v.name.toLowerCase();
    const clip = new Audio(assetBase + "/examples/voices/names/" + slug + "-name.mp3");
    sampleAudio = clip;
    listening = button;
    clip.onplaying = () => {
      if (sampleAudio !== clip) return;
      showError("");
      button.setAttribute("aria-pressed", "true");
      if (!button.querySelector("svg")) button.innerHTML = '<i></i><i></i><i></i><i></i><i></i>';
    };
    clip.onended = clip.onpause = () => { if (sampleAudio === clip) stopAudition(); };
    try { await clip.play(); }
    catch (err) {
      // A newer sample or Stop interrupted this one. That is not a failure.
      if (sampleAudio !== clip) return;
      reportError("playback", err);
      stopAudition();
      showError("Couldn’t play this sample. Check your connection, then press it again.");
    }
  }
  return {stop: stopAudition, hear, isCurrent: button => listening === button};
}
