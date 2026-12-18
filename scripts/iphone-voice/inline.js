// Fixed test story only. The model and all generated samples stay in this card.
import { createVoiceRuntime } from "../../src/tools/kokoro-js/runtime.js";
import { synthesizeInPage } from "../../src/tools/kokoro-js/graph.js";
import { encodeWav } from "../../src/tools/encode-wav.js";
import { dataAudio } from "../../src/ui/grok-voice.js";

const { sentences, endpoint } = JSON.parse(document.querySelector("#story").textContent);
const player = document.querySelector("audio");
const button = document.querySelector("button");
const status = document.querySelector("output");
const line = document.querySelector("p");
const send = (step, n=0) => endpoint && fetch(endpoint,{method:"POST",credentials:"omit",referrerPolicy:"no-referrer",
  body:JSON.stringify([step,n,0]),keepalive:true}).catch(()=>{});
const post = data => parent.postMessage({jsonrpc:"2.0",...data},"*");
let ready=false;
addEventListener("message",e=>{
  if(e.source!==parent || e.data?.jsonrpc!=="2.0")return;
  if(e.data.id===1 && e.data.result && !ready){
    ready=true;
    post({method:"ui/notifications/initialized"});
    new ResizeObserver(()=>post({method:"ui/notifications/size-changed",params:{height:document.body.scrollHeight}})).observe(document.body);
  }
});
post({id:1,method:"ui/initialize",params:{protocolVersion:"2026-01-26",appInfo:{name:"River inline",version:"1.0.0"},appCapabilities:{}}});
send("inline-open");
addEventListener("securitypolicyviolation",e=>send("policy",["worker-src","script-src","connect-src","media-src","frame-src"].indexOf(e.effectiveDirective)+1));

const queue=[];
let run, index=0, produced=0, working=false, active=false, playing=false, failed=false;
function update(){
  if(failed)return;
  button.textContent=playing?"Pause":active?"Pause generation":index?"Resume":"Read here";
  status.textContent=playing?"Reading "+(index+1)+" of "+sentences.length:
    !active?"Paused":!run?"Loading Michael…":produced===0?"Loading voice · 93 MB":"Preparing sentence "+(produced+1)+"…";
}
async function pump(){
  if(working || !active)return;
  working=true;
  try {
    run ??= createVoiceRuntime(synthesizeInPage,event=>{
      if(event.phase==="ready")send("inline-ready");
      if(event.phase==="synthesis" && !playing && active)
        status.textContent="Making sentence "+(produced+1)+" · "+Math.floor(event.fraction*100)+"%";
    });
    while(active && queue.length<3 && produced<sentences.length){
      const part=await run({voice:"am_michael",text:sentences[produced]});
      const wav=encodeWav([part.audio],part.sampling_rate);
      queue.push(await dataAudio(wav));
      send("inline-made",++produced);
      if(active && !playing)startPart();
    }
  } catch {
    failed=true;
    active=false;
    player.pause();
    send("inline-failed",produced);
    status.textContent="Couldn’t "+(produced?"finish the next sentence.":"load or run Michael in this card.");
    button.textContent="Retry";
  } finally {working=false}
}
function startPart(){
  if(!active || playing || !queue.length)return;
  line.textContent=sentences[index];
  if(player.getAttribute("src")!==queue[0])player.src=queue[0];
  playing=true;
  update();
  player.play().catch(error=>{
    if(!active || error.name==="AbortError")return;
    active=playing=false;
    send("inline-denied",index);
    status.textContent="Speech is ready. Tap Play to hear it.";
    button.textContent="Play";
  });
}
player.onplaying=()=>{if(playing)send("inline-playing",index+1)};
player.onended=()=>{
  if(!playing)return;
  playing=false;
  queue.shift();
  send("inline-ended",++index);
  if(index===sentences.length){
    active=false;
    index=produced=0;
    button.textContent="Read again";
    status.textContent="Finished";
    run=null;
    return;
  }
  update();
  startPart();
  pump();
};
player.onpause=()=>{
  if(!player.ended && playing && player.paused){
    playing=active=false;
    update();
  }
};
button.onclick=()=>{
  if(active){
    active=playing=false;
    player.pause();
    update();
    return;
  }
  failed=false;
  active=true;
  if(!queue.length && !player.hasAttribute("src")){
    // Unlock this media element on the tap, before the asynchronous download.
    player.src="data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";
    player.play().catch(()=>{});
  }
  send("inline-start",index);
  update();
  startPart();
  pump();
};
addEventListener("pagehide",()=>{active=playing=false;player.pause();update()});
