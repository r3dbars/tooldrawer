import { encodeWav } from "./encode-wav.js";
const silence=URL.createObjectURL(encodeWav([new Int16Array(1200)],24000));
const voices = [
  ["Heart","Warm","af_heart"],["Bella","Soft","af_bella"],
  ["Michael","Deep","am_michael"],["George","Classic · UK","bm_george"],
  ["Nova","Bright","af_nova"],["Emma","Clear · UK","bf_emma"],
  ["Sky","Airy","af_sky"],["Adam","Crisp","am_adam"],
  ["Luna","Bright","3-f","kitten08"],["Jasper","Relaxed","2-m","kitten08"],
  ["Rosie","Warm","4-f","kitten"],["Bruno","Direct","3-m","kitten"]
].map(([name,tone,voice,id="kokoro"])=>({name,tone,voice,id,clip:name.toLowerCase()+".mp3"}));
const $ = s=>document.querySelector(s);
const box=$("textarea"),example=box.value, audio=$("audio"), modal=$("dialog"), play=$("#play"), save=$("#save");
const canvas=$("canvas"),ctx=canvas.getContext("2d"), status=$("#status"), choose=$("#choose");
let selected=voices[0], worker, engine, ready=false, job=0, pending=false, loadingTimer, preview, active, frame, bars=[];
let resultUrl;
// Offer an explicit, local-only way to listen while the chosen WAV renders.
const listen=$("#listen");
let speaking, speechTimer, waitTimer;
function localVoice(){
  const voices=window.speechSynthesis?.getVoices().filter(v=>v.localService && /^en(-|_|$)/i.test(v.lang));
  return voices?.find(v=>v.default) || voices?.[0];
}
function stopLocal(){
  clearTimeout(speechTimer);
  if(speaking){speaking=null;speechSynthesis.cancel()}
  listen.hidden=true;
}
function offerLocal(){
  const voice=localVoice();
  if(!voice || speaking || resultUrl || !box.value.trim() || box.value.trim()===example)return;
  listen.hidden=false;
  listen.textContent="Listen now with "+voice.name;
}
listen.onclick=()=>{
  if(speaking){stopLocal();offerLocal();return}
  const voice=localVoice();
  if(!voice)return;
  const say=speaking=new SpeechSynthesisUtterance(box.value.trim());
  say.voice=voice;say.lang=voice.lang;say.rate=+$("select").value;
  listen.textContent="Stop preview";
  const finish=()=>{
    if(speaking!==say)return;
    clearTimeout(speechTimer);speaking=null;listen.hidden=true;
    if(!resultUrl)offerLocal();
  };
  say.onend=finish;
  say.onerror=()=>{finish();listen.hidden=true};
  say.onstart=()=>clearTimeout(speechTimer);
  speechTimer=setTimeout(()=>{if(speaking===say)stopLocal()},5000);
  speechSynthesis.speak(say);
};
window.speechSynthesis?.addEventListener("voiceschanged",()=>{offerLocal()});
// Transfers belong to the page, never to the disposable synthesis worker.
const downloads = new Worker("/downloads.mjs", {type:"module"});
const progress=new Map();
function updateProgress(){
  if(ready || resultUrl || !selected || !worker)return;
  const percent=progress.get(selected.id);
  const message=percent==null || percent===100 ? "Preparing "+selected.name+"…" : "Loading "+selected.name+" · "+percent+"%";
  if(pending)status.textContent=message;
  else if(percent!=null)$("#note").textContent=message;
}
downloads.onmessage=({data:{id,percent}})=>{
  progress.set(id,percent);
  if(selected.id===id)updateProgress();
};
downloads.onerror=()=>{if(pending)fail()};
if (!navigator.connection?.saveData) downloads.postMessage({preload:true});
const fmt=t=>Math.floor(t/60)+":"+String(Math.floor(t%60)).padStart(2,"0");
function draw(){
  const fraction=!pending && audio.duration ? audio.currentTime/audio.duration : 0;
  const width=Math.round(canvas.clientWidth*2);
  if(canvas.width!==width){canvas.width=width;canvas.height=120}
  ctx.clearRect(0,0,width,120);
  const n=Math.floor(width/10);
  for(let i=0;i<n;i++){
    const h=bars.length?Math.max(6,100*bars[Math.floor(i/n*bars.length)]):8+32*Math.abs(Math.sin(i*2.1)*Math.cos(i*.24));
    ctx.fillStyle=i/n<fraction?"#ff9e6e":bars.length?"#fffaf2":"#ffffff70";
    ctx.beginPath();ctx.roundRect(i*10,60-h/2,6,h,3);ctx.fill();
  }
  $("#now").textContent=fmt(audio.currentTime||0);
  $("#total").textContent=fmt(audio.duration||0);
  canvas.setAttribute("aria-valuenow",Math.round(fraction*100));
}
function tick(){cancelAnimationFrame(frame);draw();if(!audio.paused)frame=requestAnimationFrame(tick)}
audio.onplaying=()=>{if(pending)return;play.textContent="Pause";status.textContent="";tick()};
audio.onpause=()=>{if(!pending)play.textContent="▶ Play";tick()};
audio.ondurationchange=audio.onseeked=draw;
audio.onended=()=>{if(pending)return;play.textContent="↻ Replay";draw()};
window.onresize=draw;
canvas.onclick=e=>{if(audio.duration)audio.currentTime=audio.duration*e.offsetX/canvas.clientWidth};
canvas.onkeydown=e=>{
  if(audio.duration&&["ArrowLeft","ArrowRight"].includes(e.key)){
    e.preventDefault();audio.currentTime=Math.max(0,Math.min(audio.duration,audio.currentTime+(e.key==="ArrowLeft"?-5:5)));
  }
};
$("select").onchange=e=>audio.playbackRate=+e.target.value;
function stopSample(){
  preview?.pause();preview=null;
  if(active){active.setAttribute("aria-label","Hear "+active.dataset.name);active.textContent="▶";active.classList.remove("on");active=null}
}
function cancelWorker(){
  clearTimeout(loadingTimer);worker?.terminate();worker=engine=null;ready=false;
}
function reset(){
  clearTimeout(waitTimer);stopLocal();$("#note").textContent="Your text stays on this device.";
  ++job;
  if(pending&&ready)cancelWorker();
  pending=false;audio.pause();audio.removeAttribute("src");audio.load();
  if(resultUrl)URL.revokeObjectURL(resultUrl);
  resultUrl=null;save.removeAttribute("href");save.setAttribute("aria-disabled","true");
  play.textContent="▶ Play";play.disabled=!box.value.trim();
  const count=box.value.trim().split(/\s+/).filter(Boolean).length;
  $("#count").textContent=count+" word"+(count===1?"":"s");
  $("#example").hidden=!!box.value;
  status.textContent="";bars=[];draw();
}
function fail(){
  clearTimeout(waitTimer);offerLocal();
  cancelWorker();pending=false;play.textContent="↻ Retry";status.textContent="Couldn’t read this text";
  $("#note").textContent="Check your connection or try a shorter line.";
}
function arm(){
  clearTimeout(loadingTimer);loadingTimer=setTimeout(()=>pending?fail():cancelWorker(),120000);
}
function start(){
  if(worker && engine===selected.id)return;
  cancelWorker();engine=selected.id;
  const w=worker=new Worker("/worker.mjs",{type:"module"});
  w.onerror=()=>{if(worker===w){if(pending)fail();else cancelWorker()}};
  w.onmessage=({data})=>{
    if(worker!==w)return;
    if(data.error){if(pending)fail();else cancelWorker();return}
    if(data.ready){
      ready=true;$("#note").textContent="Your text stays on this device.";clearTimeout(loadingTimer);
      if(pending)generate();
      return;
    }
    if(data.job!==job||!pending)return;
    clearTimeout(loadingTimer);clearTimeout(waitTimer);pending=false;
    show(URL.createObjectURL(data.blob),data.blob);
  };
  const channel=new MessageChannel();
  downloads.postMessage({connect:true}, [channel.port1]);
  w.postMessage({id:engine}, [channel.port2]);arm();
}
function warm(){
  if(worker && selected.id!==engine)cancelWorker();
  if(!navigator.connection?.saveData&&!document.hidden)start();
}
function generate(){
  status.textContent="Making audio with "+selected.name+"…";
  arm();worker.postMessage({id:engine,text:box.value.trim(),voice:selected.voice,job});
}
function resume(){
  const current=job;
  audio.playbackRate=+$("select").value;
  audio.play().catch(()=>{if(job===current&&audio.hasAttribute("src")){play.textContent="▶ Play";status.textContent="Tap Play to listen"}});
}
async function show(url,blob){
  const current=job;
  resultUrl=url;audio.src=url;
  play.textContent="▶ Play";status.textContent="";
  save.href=url;save.download="ToolDrawer-"+selected.name+(blob?".wav":".mp3");
  save.removeAttribute("aria-disabled");
  $("#note").textContent="Your text stays on this device.";
  if(speaking)status.textContent=selected.name+" is ready";
  else {listen.hidden=true;resume()}
  try{
    const bytes=await (blob||await fetch(url)).arrayBuffer();
    const decoded=await new OfflineAudioContext(1,1,24000).decodeAudioData(bytes);
    if(job!==current)return;
    const pcm=decoded.getChannelData(0),step=Math.ceil(pcm.length/144);
    for(let i=0;i<pcm.length;i+=step){
      let peak=0;for(const x of pcm.subarray(i,i+step))peak=Math.max(peak,Math.abs(x));
      bars.push(Math.sqrt(peak));
    }
    draw();
  }catch{} // Some hosts can play MP3 without exposing decoded PCM.
}
play.onclick=()=>{
  stopSample();stopLocal();$("#note").textContent="Your text stays on this device.";
  if(pending){cancelWorker();reset();return}
  if(!audio.paused){audio.pause();return}
  if(resultUrl){resume();return}
  if(box.value.trim()===example){show(selected.clip);return}
  // Unlock the same audio element during the tap. Mobile Safari may otherwise
  // reject the first play after the worker finishes.
  pending=true;offerLocal();
  waitTimer=setTimeout(()=>{
    if(!pending)return;
    $("#note").textContent=selected.name+" may take a minute. Preview your text while you wait.";
    offerLocal();
    if(listen.hidden)$("#note").textContent="This voice is taking longer than usual. Try a shorter sentence.";
  },4000);
  audio.src=silence;
  audio.play().catch(()=>{});
  play.textContent="Cancel";status.textContent="Preparing "+selected.name+"…";
  start();if(ready)generate();else updateProgress();
};
box.oninput=()=>{reset();updateProgress();offerLocal()};
$("#done").onclick=()=>box.blur();
$("#example").onclick=()=>{box.value=example;reset();box.focus()};
// Select the example for immediate replacement. A later tap places the caret.
// Keep native word selection and editing gestures for a person's own draft.
function selectExample(){
  if(box.value!==example)return;
  requestAnimationFrame(()=>{
    if(document.activeElement===box && box.value===example)box.setSelectionRange(0,box.value.length);
  });
}
box.addEventListener("focus",selectExample);
box.addEventListener("dblclick",selectExample);
let lastTap=-Infinity;
box.addEventListener("pointerup",event=>{
  if(event.pointerType!=="touch")return;
  if(event.timeStamp-lastTap<420)selectExample();
  lastTap=event.timeStamp;
});
function select(v){
  if(selected!==v){reset();selected=v;$("#note").textContent="Your text stays on this device.";warm();updateProgress();offerLocal()}
  choose.innerHTML='<span class="avatar" style="--tone:#5424df">'+[9,19,27,16,9].map(h=>'<i style="height:'+h+'px"></i>').join("")+'</span><span><strong>'+v.name+'</strong><small>'+v.tone+'</small></span><b>Change voice ⌄</b>';
  document.querySelectorAll(".pick").forEach((b,i)=>b.setAttribute("aria-pressed",voices[i]===v));
  if(modal.open)modal.close();
}
for(const [title,hint,items] of [["Studio","Natural narration",voices.slice(0,8)],["Quick","Smaller download",voices.slice(8)]]){
  const group=document.createElement("div");group.className="grid";
  $("#voices").insertAdjacentHTML("beforeend","<h3>"+title+"<span>"+hint+"</span></h3>");
  $("#voices").append(group);
  for(const v of items){
    const row=document.createElement("div");row.className="item";
    row.innerHTML='<button class="pick"><strong>'+v.name+'</strong><small>'+v.tone+'</small></button><button class="hear" aria-label="Hear '+v.name+'">▶</button>';
    group.append(row);row.firstChild.onclick=()=>select(v);
    const btn=row.lastChild;
    btn.dataset.name=v.name;
    btn.onclick=()=>{
      const same=active===btn;stopSample();$("#notice").textContent="";
      if(same)return;
      const clip=preview=new Audio(v.clip);active=btn;btn.setAttribute("aria-label","Stop "+v.name);btn.textContent="Ⅱ";btn.classList.add("on");
      clip.onended=()=>{if(preview===clip)stopSample()};
      clip.play().catch(()=>{if(preview===clip){stopSample();$("#notice").textContent="Tap to retry the sample."}});
    };
  }
}
choose.onclick=()=>{
  if(pending)reset();
  stopLocal();audio.pause();modal.showModal();modal.scrollTop=0;
};
$("#close").onclick=()=>modal.close();
modal.onclose=stopSample;
window.onpagehide=()=>{stopLocal();stopSample();audio.pause();cancelWorker();if(pending)reset()};
document.addEventListener("visibilitychange",()=>{if(!document.hidden&&!worker)warm()});
select(selected);reset();warm();
