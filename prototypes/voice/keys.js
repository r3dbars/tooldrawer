import { cue, buttonVolume } from "./feedback.js";
import { setupSound } from "./sfx.js";
import { setupTapeKeys } from "./tape-keys.js";

document.body.dataset.panel="voice";
document.querySelector("textarea").value="ToolDrawer gives your AI tools to read text aloud, clean up audio, and edit photos. Use them in your chat or right here in your browser.";
const header=document.querySelector("header");
header.insertAdjacentHTML("beforeend",`<button id="sound" aria-label="Button sounds">
<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9h4l5-4v14l-5-4H3z" fill="currentColor"/>
<path class="waves" d="M15 9q3 3 0 6m3-9q6 6 0 12"/><path class="mute" d="m16 10 5 5m0-5-5 5"/></svg>
</button>`);
setupSound({volume:buttonVolume,defaultOn:true,storageKey:"td-read-aloud-sound"});
setupTapeKeys({useThock:key=>key.matches(".transport button")});
const actions={choose:"open",close:"close",done:"done",edit:"edit",example:"example",listen:"listen"};
document.addEventListener("click",event=>{
  const key=event.target.closest("button");
  if(!key || key.disabled || !event.isTrusted)return;
  if(key.matches(".hear"))return cue(key.classList.contains("on")?"stop":"hear");
  if(key.matches(".pick"))return cue("pick");
  if(actions[key.id])cue(actions[key.id]);
},true);
const track=document.querySelector("#track");
track.classList.add("deck");
const keys=document.querySelector(".actions");
keys.classList.add("transport");
const play=document.querySelector("#play");
play.classList.add("play");
play.innerHTML='<span class="cap">▶ Play</span>';
const speed=document.createElement("button");
speed.className="speed";
speed.innerHTML='<span class="cap"></span>';
const rates=[1,1.25,1.5,0.8];
let rateIndex=0;
function setRate(){
  speed.value=rates[rateIndex];
  speed.firstChild.textContent=speed.value+"×";
  speed.setAttribute("aria-label","Playback speed: "+speed.value+"×");
}
setRate();
keys.querySelector("select").replaceWith(speed);
speed.onclick=()=>{
  rateIndex=(rateIndex+1)%rates.length;
  setRate();
  speed.dispatchEvent(new Event("change"));
};
const save=document.querySelector("#save");
save.hidden=true;
const download=document.createElement("button");
download.className="wav";
download.setAttribute("aria-label","Save audio");
download.innerHTML=`<span class="cap"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 15v3q0 2 2 2h12q2 0 2-2v-3"/></svg><span>Save</span></span>`;
download.onclick=()=>save.click();
keys.append(download);
function sync(){ download.disabled=!save.hasAttribute("href") }
new MutationObserver(sync).observe(save,{attributes:true,attributeFilter:["href"]});
sync();
