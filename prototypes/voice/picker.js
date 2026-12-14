import { Scrubber, cue } from "./feedback.js";
import { Forecast, SpeechQueue } from "./stream.mjs";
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
function clipUrl(v,kind){
  return document.body.dataset.panel==="voice" ? "clips/"+v.name.toLowerCase()+"-"+kind+".mp3" : v.clip;
}
const box=$("textarea"),example=box.value, audio=$("audio"), modal=$("dialog"), play=$("#play"), save=$("#save");
const speed=$(".speed,select");
const playLabel=$("#play .cap") || play;
const canvas=$("canvas"),ctx=canvas.getContext("2d"), status=$("#status"), choose=$("#choose");
let selected=voices[0], worker, engine, ready=false, job=0, pending=false, loadingTimer, preview, active, frame, bars=[];
let resultUrl;
// Offer an explicit, local-only way to listen while the chosen WAV renders.
const listen=$("#listen");
let speaking, speechTimer;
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
  if(!voice || speaking || parts.length || resultUrl || !box.value.trim() || box.value.trim()===example)return;
  listen.hidden=false;
  listen.textContent="Listen now with "+voice.name;
}
listen.onclick=()=>{
  if(speaking){stopLocal();offerLocal();return}
  const voice=localVoice();
  if(!voice)return;
  const say=speaking=new SpeechSynthesisUtterance(box.value.trim());
  say.voice=voice;say.lang=voice.lang;say.rate=+speed.value;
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
const preparing=$("#preparing"),downloadBar=$("#preparing progress");
let startedAt=0;
function updateProgress(){
  const percent=progress.get(selected.id);
  const other=[...progress].some(([id,value])=>id!==selected.id && value>=0 && value<100);
  const downloading=percent>=0 && percent<100;
  const label=!ready && worker ? (downloading?"Downloading ":"Preparing ")+selected.name :
    other && !pending && !resultUrl ? "Downloading other voices" : "";
  preparing.hidden=!label;
  if(label!==$("#preparing span").textContent)$("#preparing span").textContent=label;
  if(downloading && !ready)downloadBar.value=percent;
  else downloadBar.removeAttribute("value");
  if(pending && !ready)status.textContent="Waiting for "+selected.name;
}
function generationStatus(){
  if(!pending || !startedAt)return;
  const elapsed=fmt((performance.now()-startedAt)/1000);
  const label=queue.playing?"Finishing audio":holdUntilComplete?"Buffering":"Making audio";
  // Announce only stage changes to screen readers.
  if(!status.lastElementChild || status.firstChild.textContent!==label){
    const clock=document.createElement("span");
    clock.setAttribute("aria-hidden","true");
    status.replaceChildren(label,clock);
  }
  const message="· "+elapsed;
  if(status.lastElementChild.textContent!==message)status.lastElementChild.textContent=message;
}
downloads.onmessage=({data:{id,percent}})=>{
  progress.set(id,percent);
  updateProgress();
};
downloads.onerror=()=>{if(pending)fail()};
if (!navigator.connection?.saveData) downloads.postMessage({preload:true});
const fmt=t=>Math.floor(t/60)+":"+String(Math.floor(t%60)).padStart(2,"0");
const track=$("#track"),reader=$("#reader");
const scrubber=new Scrubber();
let demoSamples=null;
function readSample(index){
  if(demoSamples)return demoSamples[index]||0;
  const part=parts.findLast(p=>p.start*24000<=index+.5);
  return part ? (part.pcm[index-Math.round(part.start*24000)]||0)/32768 : 0;
}
const parts=[];
let progressClock, redraw, duration=0, waiting=false, drag=null, currentWord, words=[], timings=[], manualUntil=0;
const clamp=(x,min,max)=>Math.max(min,Math.min(x,max));
function reading(on){
  if(on && !box.hidden){
    reader.style.setProperty("--box-height",box.offsetHeight+"px");
    reader.replaceChildren();
    words=[];
    for(const token of box.value.match(/\s+|\S+/gu)||[]){
      if(!token.trim()){reader.append(token);continue}
      const span=document.createElement("span");
      span.textContent=token;words.push(span);reader.append(span);
    }
    manualUntil=0;reader.scrollTop=0;currentWord=null;
  }
  box.hidden=on;reader.hidden=!on;$("#edit").hidden=!on;
}
for(const event of ["pointerdown","wheel","keydown"])reader.addEventListener(event,()=>manualUntil=performance.now()+2800,{passive:true});
reader.tabIndex=0;
reader.onclick=()=>$("#edit").click();
$("#edit").onclick=()=>{
  pause();reading(false);box.focus();
};

// No word timestamps from these models. Estimate within each measured phrase,
// nudging the boundaries toward quiet gaps in the actual audio.
function align(line,start,length,peaks){
  const weights=line.split(/\s+/u).map(w=>1.8+w.replace(/[^\p{L}\p{N}]/gu,"").length+(/[.,!?;:]$/.test(w)?2:0));
  const sum=weights.reduce((a,b)=>a+b,0);
  let offset=0;
  for(const weight of weights){
    const expected=offset/sum;
    let t=expected;
    if(offset && peaks.length){
      const center=Math.round(expected*peaks.length);
      const radius=Math.floor(Math.min(.09/length,weight/sum*.32)*peaks.length);
      let score=Infinity;
      for(let i=Math.max(0,center-radius);i<=Math.min(peaks.length-1,center+radius);i++){
        const cost=peaks[i]+.025*Math.abs(i-center)/(radius||1);
        if(cost<score){score=cost;t=i/peaks.length}
      }
    }
    timings.push(Math.max(timings.at(-1)||0,start+t*length));
    offset+=weight;
  }
}
function highlight(time){
  if(reader.hidden)return;
  const idx=timings.findLastIndex(t=>t<=time);
  const next=words[idx];
  if(next===currentWord)return;
  currentWord?.classList.remove("current");
  currentWord=next;
  if(!next)return;
  if(performance.now()>manualUntil){
    const y=next.offsetTop;
    if(y<reader.scrollTop || y+next.offsetHeight>reader.scrollTop+reader.clientHeight)
      reader.scrollTop=Math.max(0,y-reader.clientHeight*.36);
  }
  next.classList.add("current");
}
function timeNow(){return drag?.time??(streaming()?queue.time:(audio.currentTime||0))}
function draw(){
  const time=duration?clamp(timeNow(),0,duration):0;
  const filled=drag?.ready??forecast?.fraction??(pending?0:1);
  const fraction=duration?time/(drag?.duration||duration)*filled:0;
  track.style.setProperty("--filled",filled*100+"%");
  generationStatus();
  const width=Math.round(canvas.clientWidth*2);
  if(canvas.width!==width){canvas.width=width;canvas.height=120}
  ctx.clearRect(0,0,width,120);
  const n=Math.floor(width/10);
  for(let i=0;i<n;i++){
    const h=bars.length&&i/n<filled?Math.max(6,100*bars[Math.floor(i/n/filled*bars.length)]):8+32*Math.abs(Math.sin(i*2.1)*Math.cos(i*.24));
    ctx.fillStyle=i/n<fraction?"#ff9e6e":bars.length&&i/n<filled?"#fffaf2":"#ffffff70";
    ctx.beginPath();ctx.roundRect(i*10,60-h/2,6,h,3);ctx.fill();
  }
  track.style.setProperty("--head",16+fraction*width/2+"px");
  const now=fmt(time),total=pending?"":fmt(duration);
  if($("#now").textContent!==now)$("#now").textContent=now;
  if($("#total").textContent!==total)$("#total").textContent=total;
  canvas.setAttribute("aria-valuenow",Math.round(fraction*100));
  canvas.setAttribute("aria-valuetext",pending?now+" played, "+status.textContent:now+" of "+total);
  highlight(time);
}
function tick(){cancelAnimationFrame(frame);draw();if(running() && !document.hidden)frame=requestAnimationFrame(tick)}
audio.onplaying=()=>{
  if(!resultUrl || streaming())return;
  reading(true);playLabel.textContent="Pause";status.textContent="";tick();
};
audio.onpause=()=>{if(!streaming() && audio.paused && !pending)playLabel.textContent="▶ Play";tick()};
audio.onloadedmetadata=()=>{
  if(!parts.length && resultUrl && Number.isFinite(audio.duration)){
    duration=audio.duration;
    if(!timings.length)align(example,0,duration,[]);
  }
  draw();
};
audio.onseeked=draw;
audio.onended=()=>{if(!streaming() && !pending && !drag && resultUrl)finishPlayback()};
window.onresize=draw;
const queue=new SpeechQueue(()=>{
  if(pending){
    // A slowdown exhausted the original reserve. Finish buffering instead
    // of repeatedly playing a single phrase and stopping.
    holdUntilComplete=true;
    waiting=true;
    status.textContent="Buffering…";
    playLabel.textContent="Cancel";
  }else finishPlayback();
  draw();
});
let forecast=null,arrived=0,holdUntilComplete=false;
const streaming=()=>forecast?.units.length>1;
const running=()=>streaming()?queue.playing:!audio.paused;
function pause(){
  waiting=false;
  queue.pause();
  audio.pause();
  playLabel.textContent="▶ Play";
  draw();
}
function finishPlayback(){
  playLabel.textContent="↻ Replay";draw();reading(false);
}
function tryStart(){
  if(!waiting || !streaming() || !parts.length || drag || speaking)return;
  const rate=+speed.value;
  if(pending && (holdUntilComplete || !forecast.canStart(duration-queue.offset,rate,(performance.now()-arrived)/1000)))return;
  if(queue.ctx?.state!=="running"){
    if(pending)return;
    // A restricted Web Audio environment can still play the completed file.
    forecast=null;waiting=false;
    audio.src=resultUrl;audio.currentTime=queue.offset;resume();return;
  }
  waiting=false;listen.hidden=true;$("#note").textContent="";
  if(queue.offset>=duration)queue.offset=0;
  queue.start(parts,rate);
  status.textContent="";playLabel.textContent="Pause";
  reading(true);tick();
}
function goTo(time,playAfter){
  waiting=false;status.textContent="";
  if(streaming()){
    queue.pause();
    queue.offset=time;
    if(playAfter){waiting=true;playLabel.textContent="Cancel";tryStart()}
    else playLabel.textContent="▶ Play";
    draw();return;
  }
  audio.currentTime=time;
  if(playAfter){draw();resume()}
  else pause();
}
function scrub(e){
  const rect=drag.bounds;
  drag.time=clamp((e.clientX-rect.left)/rect.width,0,drag.ready)*drag.duration/drag.ready;
  scrubber.move(drag.time,e.timeStamp,readSample);
  if(!redraw)redraw=requestAnimationFrame(()=>{redraw=0;draw()});
}
track.onpointerdown=e=>{
  if(!duration||drag||e.button!==0)return;
  stopLocal();
  track.setPointerCapture(e.pointerId);
  drag={id:e.pointerId,time:timeNow(),duration,ready:forecast?.fraction||1,bounds:canvas.getBoundingClientRect(),playing:running()||waiting};
  pause();reading(true);track.classList.add("dragging");scrub(e);
  scrubber.begin(drag.time,e.timeStamp,drag.playing);
};
track.onpointermove=e=>{if(drag?.id===e.pointerId)scrub(e)};
track.onlostpointercapture=track.onpointercancel=track.onpointerup=e=>{
  if(drag?.id!==e.pointerId)return;
  if(e.type==="pointerup")scrub(e);
  scrubber.end(e.type==="pointerup");
  const {time,playing}=drag;drag=null;track.classList.remove("dragging");
  goTo(time,playing);
};
canvas.onkeydown=e=>{
  if(!duration)return;
  const target={Home:0,End:duration,ArrowLeft:timeNow()-5,ArrowRight:timeNow()+5}[e.key];
  if(target===undefined)return;
  e.preventDefault();cue(target>timeNow()?"release":"grab");reading(true);goTo(clamp(target,0,duration),running()||waiting);
};
speed.onchange=e=>{
  audio.playbackRate=+e.target.value;
  if(queue.playing)goTo(queue.time,true);
  else tryStart();
};
function appendPart({part,line,total,index,units,render,cached}){
  arm();
  if(!part){
    forecast=new Forecast(units);
    generationStatus();
    progressClock=setInterval(()=>{tryStart();generationStatus()},200);
    return;
  }
  const length=part.audio.byteLength/48000;
  forecast.record(length,render,cached);
  arrived=performance.now();
  parts.push({start:duration,end:duration+length,bytes:part.audio,pcm:new Int16Array(part.audio.buffer,part.audio.byteOffset,part.audio.byteLength/2)});
  align(line,duration,length,part.peaks);
  duration+=length;
  for(let i=0;i<part.peaks.length;i+=15){
    const peak=Math.max(...part.peaks.subarray(i,i+15));
    bars.push(Math.min(1,Math.sqrt(peak*2)));
  }
  if(index+1===total){
    clearInterval(progressClock);clearTimeout(loadingTimer);pending=false;
    resultUrl=URL.createObjectURL(encodeWav(parts.map(p=>p.bytes),24000));
    save.href=resultUrl;save.download="ToolDrawer-"+selected.name+".wav";save.removeAttribute("aria-disabled");
    track.classList.remove("loading");status.textContent="";$("#note").textContent="";
    if(!speaking)listen.hidden=true;
    updateProgress();
  }
  if(!streaming()){
    waiting=false;
    audio.src=resultUrl;
    if(speaking){status.textContent=selected.name+" is ready";playLabel.textContent="▶ Play"}
    else resume();
  }else if(queue.playing)queue.append(parts[index]);
  else if(speaking){waiting=false;playLabel.textContent="▶ Play"}
  else tryStart();
  draw();
}
function stopSample(){
  preview?.pause();preview=null;
  if(active){active.parentElement.classList.remove("previewing");active.setAttribute("aria-label","Hear "+active.dataset.name);active.textContent="▶";active.classList.remove("on");active=null}
}
function cancelWorker(){
  clearTimeout(loadingTimer);worker?.terminate();worker=engine=null;ready=false;updateProgress();
}
function reset(){
  stopLocal();$("#note").textContent="";
  ++job;
  scrubber.end(false);demoSamples=null;startedAt=0;
  reading(false);drag=null;waiting=false;track.classList.remove("dragging");
  clearInterval(progressClock);track.classList.remove("loading");timings=[];currentWord=null;duration=0;
  queue.pause();queue.offset=0;forecast=null;holdUntilComplete=false;
  parts.length=0;
  if(pending&&ready)cancelWorker();
  pending=false;audio.pause();audio.removeAttribute("src");audio.load();
  if(resultUrl)URL.revokeObjectURL(resultUrl);
  resultUrl=null;save.removeAttribute("href");save.setAttribute("aria-disabled","true");
  playLabel.textContent="▶ Play";play.disabled=!box.value.trim();
  const count=box.value.trim().split(/\s+/).filter(Boolean).length;
  $("#count").textContent=count+" word"+(count===1?"":"s");
  $("#example").hidden=!!box.value;
  status.textContent="";bars=[];updateProgress();draw();
}
function fail(){
  reset();offerLocal();
  cancelWorker();pending=false;playLabel.textContent="↻ Retry";status.textContent="Couldn’t read this text";
  $("#note").textContent="Check your connection or try a shorter line.";
}
function arm(){
  clearTimeout(loadingTimer);loadingTimer=setTimeout(()=>pending?fail():cancelWorker(),120000);
}
function start(){
  if(worker && engine===selected.id){updateProgress();return}
  cancelWorker();engine=selected.id;
  const w=worker=new Worker("/worker.mjs",{type:"module"});
  updateProgress();
  w.onerror=()=>{if(worker===w){if(pending)fail();else cancelWorker()}};
  w.onmessage=({data})=>{
    if(worker!==w)return;
    if(data.error){if(pending)fail();else cancelWorker();return}
    if(data.ready){
      ready=true;updateProgress();$("#note").textContent="";clearTimeout(loadingTimer);
      if(pending)generate();
      return;
    }
    if(data.job!==job||!pending)return;
    appendPart(data);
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
  startedAt=performance.now();updateProgress();generationStatus();
  arm();worker.postMessage({id:engine,text:box.value.trim(),voice:selected.voice,job});
}
function resume(){
  const current=job;
  audio.playbackRate=+speed.value;
  audio.play().catch(()=>{if(job===current&&audio.hasAttribute("src")){playLabel.textContent="▶ Play";status.textContent="Tap Play to listen"}});
}
async function show(url){
  const current=job;
  resultUrl=url;updateProgress();audio.src=url;
  playLabel.textContent="▶ Play";status.textContent="";
  save.href=url;save.download="ToolDrawer-"+selected.name+".mp3";
  save.removeAttribute("aria-disabled");
  $("#note").textContent="";
  if(speaking)status.textContent=selected.name+" is ready";
  else {listen.hidden=true;resume()}
  try{
    const bytes=await (await fetch(url)).arrayBuffer();
    const decoded=await new OfflineAudioContext(1,1,24000).decodeAudioData(bytes);
    if(job!==current)return;
    const pcm=decoded.getChannelData(0),step=Math.ceil(pcm.length/144);
    demoSamples=pcm;
    const envelope=new Float32Array(Math.ceil(pcm.length/96));
    for(let i=0;i<pcm.length;i++)envelope[Math.floor(i/96)]+=pcm[i]*pcm[i]/96;
    timings=[];
    align(example,0,decoded.duration,envelope.map(Math.sqrt));
    for(let i=0;i<pcm.length;i+=step){
      let peak=0;for(const x of pcm.subarray(i,i+step))peak=Math.max(peak,Math.abs(x));
      bars.push(Math.sqrt(peak));
    }
    draw();
  }catch{} // Some hosts can play MP3 without exposing decoded PCM.
}
play.onclick=()=>{
  stopSample();stopLocal();$("#note").textContent="";
  if(waiting){cancelWorker();reset();return}
  if(running()){pause();return}
  if(streaming()){
    queue.unlock();waiting=true;playLabel.textContent="Cancel";tryStart();return;
  }
  if(resultUrl){if(audio.ended)audio.currentTime=0;resume();return}
  if(box.value.length>6000){$("#note").textContent="Use up to 6,000 characters at a time. Your full text is still here.";return}
  if(box.value.trim()===example){show(clipUrl(selected,"intro"));return}
  // Unlock the same audio element during the tap. Mobile Safari may otherwise
  // reject the first play after the worker finishes.
  queue.unlock();
  box.scrollTop=0;
  pending=waiting=true;offerLocal();track.classList.add("loading");draw();
  audio.src=silence;
  audio.play().catch(()=>{});
  playLabel.textContent="Cancel";status.textContent="Preparing "+selected.name+"…";
  start();if(ready)generate();else updateProgress();
};
box.oninput=()=>{reset();updateProgress();offerLocal()};
$("#done").onmousedown=e=>e.preventDefault();
$("#done").onclick=()=>{box.blur();$("#done").blur()};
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
  if(selected!==v){reset();selected=v;$("#note").textContent="";warm();updateProgress();offerLocal()}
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
    const wave=document.createElement("span");
    wave.className="sample-wave";
    wave.setAttribute("aria-hidden","true");
    for(let i=0;i<9;i++)wave.appendChild(document.createElement("i")).style.setProperty("--n",i);
    row.firstChild.append(wave);
    group.append(row);row.firstChild.onclick=()=>select(v);
    const btn=row.lastChild;
    btn.dataset.name=v.name;
    btn.onclick=()=>{
      const same=active===btn;stopSample();$("#notice").textContent="";
      if(same)return;
      const clip=preview=new Audio(clipUrl(v,"name"));active=btn;btn.setAttribute("aria-label","Stop "+v.name);btn.textContent="Ⅱ";btn.classList.add("on");
      clip.onplaying=()=>{if(preview===clip)row.classList.add("previewing")};
      clip.onwaiting=clip.onpause=()=>{if(preview===clip)row.classList.remove("previewing")};
      clip.onerror=()=>{if(preview===clip){stopSample();$("#notice").textContent="Tap to retry the sample."}};
      clip.onended=()=>{if(preview===clip)stopSample()};
      clip.play().catch(clip.onerror);
    };
  }
}
choose.onclick=()=>{
  if(pending&&!parts.length)reset();
  pause();
  stopLocal();modal.showModal();modal.scrollTop=0;
};
$("#close").onclick=()=>modal.close();
modal.onclose=stopSample;
window.onpagehide=()=>{stopLocal();stopSample();pause();cancelWorker();if(pending)reset()};
document.addEventListener("visibilitychange",()=>{if(!document.hidden){if(!worker)warm();tick()}});
select(selected);reset();warm();
