import { BRAND } from "./catalog.js";

const hosts = [
  ["ChatGPT", "openai", "chatgpt"],
  ["Claude", "claude-color", "claude"],
  ["Codex", "codex-color", "code"],
  ["Grok Bot", "grok", "agents"],
];
const glyph = path => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" aria-hidden="true"><path d="${path}"/></svg>`;
const play = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor"><path d="M6 4.8a1.5 1.5 0 0 1 2.3-1.3l12 7.2a1.5 1.5 0 0 1 0 2.6l-12 7.2A1.5 1.5 0 0 1 6 19.2Z"/></svg>';
const add = `<a class="btn btn-signal install" tabindex="0" data-open-add aria-haspopup="dialog" href="/docs">Add ToolDrawer ${glyph("M12 5v14M5 12h14")}</a>`;
export const navigation = `
<header class="mast">
 <nav class="nav" aria-label="Primary">
  <a class="home-mark" href="/" aria-label="ToolDrawer home">${BRAND.iconSvg}<span class="catalog-only">ToolDrawer</span></a>
  <a class="catalog-only tour" href="#story" aria-label="Take a tour">Tour</a>
  <a aria-label="View tools" href="#drawer" class="tools-nav">Tools</a>
  <button id="sound" type="button" aria-label="Sound effects" title="Turn on sound effects" aria-pressed="false">
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 9h4l5-4v14l-5-4H2z"/><path class="muted" d="m16 10 5 5m0-5-5 5"/><path class="audible" d="M15 9q3 3 0 6m3-9q6 6 0 12"/></svg>
  </button>
  <a class="btn" href="/docs" data-open-add aria-label="Add ToolDrawer" aria-haspopup="dialog">Add<span> ToolDrawer</span>${glyph("M12 5v14M5 12h14")}</a>
 </nav>
</header>`;
const bars = [4,4,4,4,59,67,55,99,100,47,13,24,51,76,60,23,15,25,43,63,66,54,49,56,30,43,46,22,38,70,64,49,39,30,22,15,12,4,4,4,4,4,4,4,4,4,4,4];

export const hero = `
<section class="hero" aria-label="ToolDrawer">
 <div class="showroom">
  <h1 class="word" aria-label="ToolDrawer">
   <img class="initial" src="/art/minimal/t.webp" alt="" width="432" height="432">
   <canvas data-frames="/art/minimal/drawer.webp" aria-hidden="true" width="432" height="432"></canvas>
   <span class="spelling" aria-hidden="true">${[..."oolDrawer"].map(c=>`<span>${c}</span>`).join("")}</span>
  </h1>
  <div class="tagline">Make voiceovers, cut out photos and turn receipts into spreadsheets. Right in chat.</div>
  <div class="hosts" aria-label="Setup shortcuts" role="group">
    ${hosts.map(([name, icon, host]) => `<a tabindex="0" data-open-add data-setup="${host}" data-app="${name}" aria-haspopup="dialog" aria-label="Add to ${name}${host==="agents"?" (experimental)":""}" href="/docs"><img src="/art/apps/${icon}.svg" alt="" width="20" height="20">${name}</a>`).join("")}
    <a tabindex="0" class="more-agents" data-open-add data-setup="agents" aria-haspopup="dialog" aria-label="More agents" href="/docs">•••</a>
  </div>
  <div class="bench">
   <div class="instrument" role="group" aria-label="ToolDrawer Voice sample">
     <div class="deck-label">${glyph("M8.7 5.5a3.3 3.3 0 0 1 6.6 0v5a3.3 3.3 0 0 1-6.6 0zM5 10a7 7 0 0 0 14 0M12 17v4M9 21h6")} Voice</div>
     <div class="readout">
      <div class="script-line">The red kite sailed over the dunes.</div>
      <div class="soundline">
       <div class="peaks">${bars.map(b=>`<i style="height:${b}%"></i>`).join("")}<input aria-label="Seek sample" type="range" value="0" max="1000"></div>
       <time>0:03</time>
      </div>
     </div>
     <button id="listen" aria-label="Play sample">${play}${glyph("M8 5v14M16 5v14")}</button>
     <div class="voice-keys" role="group" aria-label="Sample voice">
       <button data-take="nova" aria-pressed="true">Nova</button><button data-take="heart" aria-pressed="false">Heart</button>
     </div>
     <div class="rate"><select id="sample-speed" aria-label="Sample speed"><option value=".75">0.75×</option><option value="1" selected>1×</option><option value="1.25">1.25×</option><option value="1.5">1.5×</option></select></div>
     <a class="get-track" download="nova.mp3" aria-label="Save sample MP3" href="/art/minimal/nova.mp3">${glyph("M12 3v11m-4.5-4 4.5 4.5 4.5-4.5M4 15v3q0 2 2 2h12q2 0 2-2v-3")}</a>
     <audio preload="none" src="/art/minimal/nova.mp3"></audio><audio preload="none" src="/art/minimal/heart.mp3"></audio>
   </div>
   <div class="sample-error" role="status"></div>
  </div>
  <div class="actions">${add}<a href="#story" class="see">See how it works ${glyph("M12 4v16m-7-7 7 7 7-7")}</a></div>
 </div>
</section>`;
// Relative levels sampled from the three recordings in /examples.
const levels = {
  spot: [4,4,6,96,52,69,79,39,67,67,62,67,65,26,44,22,74,64,66,69,47,39,52,14,7,6,75,100,84,34,67,42,61,20,6,69,57,91,58,51,73,57,68,50,49,48,25,18,4,4,4,4],
  original: [32,34,32,86,72,100,69,41,74,63,33,39,94,69,64,65,54,60,55,68,46,39,33,34,36,33,31,34,32,33,33,30,64,87,41,79,43,89,79,65,79,64,52,44,41,31,35,36,36,32,32,31],
  clean: [6,5,4,82,75,100,75,31,71,67,15,22,94,75,59,68,51,57,49,70,45,30,21,5,4,4,4,4,4,4,4,4,38,93,29,80,23,89,77,69,79,65,48,41,28,15,5,4,4,4,4,4],
};

function player(id, label) {
  const bars = levels[id].map((v, i) => `M${i * 5 + 2} ${52 - v / 2}v${v}`).join("");
  return `<div class="sample">
    <button type="button" data-sample aria-label="Play ${label}">
      <span class="transport">${play}</span>
      <span class="track"><span>${label}</span>
        <svg aria-hidden="true" viewBox="0 0 260 104" preserveAspectRatio="none">
          <use href="#wave-${id}" stroke="currentColor"/>
          <use href="#wave-${id}" stroke="#ff6332"/>
          <defs><path id="wave-${id}" d="${bars}"/></defs>
        </svg>
      </span>
      <span class="duration" aria-hidden="true">${id === "spot" ? "0:06" : "0:05"}</span>
    </button>
    <audio preload="none" src="/examples/${id}.mp3"></audio>
  </div>`;
}

export const invite = `
  <div class="invite">
    <p><button class="watch" type="button" id="watch">${play} Watch trailer <small>0:24</small></button></p>
    ${add}
  </div>`;

export const samples = `
<section class="examples" aria-label="Try the tools" aria-roledescription="carousel">
  <button class="demo-timer" type="button" aria-label="Pause automatic rotation" hidden>
    ${glyph("M8 5v14M16 5v14")}${play}
  </button>
  <div class="demo-nav" role="tablist" aria-label="Examples">
    <button type="button" role="tab" id="tab-voice" aria-controls="demo-voice" aria-selected="true" aria-label="Voice"></button>
    <button type="button" role="tab" id="tab-photo" aria-controls="demo-photo" aria-selected="false" aria-label="Cutout" tabindex="-1"></button>
    <button type="button" role="tab" id="tab-noise" aria-controls="demo-noise" aria-selected="false" aria-label="Clean Audio" tabindex="-1"></button>
  </div>
  <div class="demos">
    <article class="voice-demo" id="demo-voice" role="tabpanel" aria-labelledby="tab-voice">
      <h2><a href="/voice">Turn a script into a voiceover<span class="sr"> with Voice</span></a></h2>
      <div class="result">
        <p>“Meet the headphones made for quiet mornings, long flights, and everything in between.”</p>
        ${player("spot", "Voiceover")}
      </div>
      <img class="demo-art" src="/examples/headphones-cutout.webp" loading="lazy" alt="" width="824" height="824">
    </article>
    <article class="photo-demo" id="demo-photo" role="tabpanel" aria-labelledby="tab-photo" hidden>
      <h2><a href="/cutout">Remove a photo background<span class="sr"> with Cutout</span></a></h2>
      <div class="wipe">
        <img src="/examples/headphones-cutout.webp" loading="lazy" alt="Orange headphones on a transparent background" width="824" height="824">
        <img src="/examples/headphones.webp" loading="lazy" alt="The same headphones by a pool" width="824" height="824">
        <span aria-hidden="true"></span>
        <input type="range" min="0" max="100" value="50" aria-label="Show original photo" aria-valuetext="50% original">
      </div>
    </article>
    <article class="noise-demo" id="demo-noise" role="tabpanel" aria-labelledby="tab-noise" hidden>
      <h2><a href="/clean-audio">Cut street noise from a recording<span class="sr"> with Clean Audio</span></a></h2>
      <div class="result">
        ${player("original", "Original")}
        ${player("clean", "Cleaned")}
      </div>
      <img class="demo-art" src="/art/clean-audio.webp" loading="lazy" alt="" width="640" height="427">
    </article>
  </div>
</section>
<p class="sr" id="playbackError" role="status"></p>`;

export function film(closeIcon) {
  return `<dialog id="film" aria-label="The Answer, a ToolDrawer trailer">
    <video controls playsinline preload="none" width="1600" height="680" src="/examples/tooldrawer.mp4">
      <track label="English" kind="captions" srclang="en" default src="/examples/tooldrawer.vtt">
    </video>
    <div>${add}<form method="dialog"><button class="x" aria-label="Close">${closeIcon}</button></form></div>
  </dialog>`;
}
export const showcaseCSS = `
.invite{display:flex;align-items:center;justify-content:center;gap:22px;margin:36px 0}
.invite p{font-size:clamp(20px,2.2vw,28px);font-weight:670;letter-spacing:-.045em;line-height:1.2;margin:0}
.browse h2{margin:0;font-size:clamp(32px,3.6vw,46px);line-height:1.08;font-weight:740;letter-spacing:-.057em}
.examples{position:relative;margin:4px 0 14px;touch-action:pan-y pinch-zoom}
.demos article{
  display:grid;grid-template-columns:34% minmax(0,1fr) 20%;
  column-gap:2%;align-items:center;min-height:196px;padding:16px 3% 36px;
  color:var(--ink);background:linear-gradient(110deg,#eee9ff,#dfd3ff);border-radius:22px;
}
.demos .photo-demo{background:linear-gradient(110deg,#dff5f0,#bce9e4)}
.demos .noise-demo{background:linear-gradient(110deg,#fff0dc,#ffddbe)}
.demos h2{font-size:clamp(28px,3vw,40px);font-weight:760;line-height:1.04;letter-spacing:-.055em;margin:0;text-wrap:balance}
.demos a{color:inherit;text-decoration:none}
.demos a:hover{color:var(--signal-ink)}
.demo-nav{position:absolute;bottom:0;left:50%;transform:translateX(-50%);display:flex}
.demo-nav button,.demo-timer{display:grid;place-items:center;border:none;background:none;width:32px;height:36px;padding:0;cursor:pointer;border-radius:8px}
.demo-timer{position:absolute;bottom:0;right:8px;width:40px;color:#554e69}
.demo-timer svg{width:15px;stroke-width:3}
.demo-timer:hover{color:var(--signal-ink)}
.examples[data-auto] .demo-timer svg:last-child,.examples:not([data-auto]) .demo-timer svg:first-child{display:none}
.demo-nav button:before{content:"";width:7px;height:7px;border-radius:9px;background:#766d87}
.demo-nav button:hover:before{background:var(--signal-ink)}
.demo-nav button[aria-selected=true]:before{width:26px;background:#4622ae55;grid-area:1/1}
.demo-nav button[aria-selected=true]:after{
  content:"";grid-area:1/1;width:26px;height:7px;border-radius:9px;background:#4622ae;
  animation:demoTimer 8s linear both paused;
}
@keyframes demoTimer{from{clip-path:inset(0 80% 0 0 round 9px)}to{clip-path:inset(0 round 9px)}}
.examples[data-auto][data-visible] .demo-nav button[aria-selected=true]:after{animation-play-state:running}
html.modal-open .examples .demo-nav button:after,
body:has(dialog[open]) .examples .demo-nav button:after,
.examples:is(:active,:has(.playing,.demos :focus-visible,.demo-nav :focus-visible)) .demo-nav button:after{animation-play-state:paused!important}
@media(hover:hover){
 .examples:has(.demos:hover,.demo-nav:hover) .demo-nav button:after{animation-play-state:paused!important}
}
.result,.wipe{grid-column:2;border-radius:16px;position:relative;min-width:0}
.result{padding:14px 18px;background:#ffffffd9;display:grid;gap:8px}
.result p{font:500 clamp(15px,1.5vw,17px)/1.35 var(--sans);letter-spacing:-.025em;margin:0}
.demo-art{grid-column:3;width:100%;height:144px;object-fit:contain;transform:rotate(10deg) scale(1.24);filter:drop-shadow(0 8px 6px #4f1c341c);pointer-events:none}
.noise-demo .demo-art{transform:rotate(6deg) scale(1.1)}
.sample+.sample{border-top:1px solid var(--line);padding-top:12px}
.sample button{display:flex;align-items:center;gap:12px;width:100%;min-height:44px;padding:0;background:none;border:0;color:inherit;cursor:pointer}
.sample .transport{display:grid;place-items:center;flex:none;width:26px;height:44px;color:var(--signal-ink)}
.sample .transport svg{width:23px}
.sample button:hover .transport{color:var(--ink)}
.voice-demo .track span{display:none}
.voice-demo .track svg{margin:0}
.sample .playing .transport svg{display:none}
.sample .playing .transport:after{content:"";width:13px;height:16px;border-inline:4px solid}
.track{flex:1;min-width:0;font:620 14px/1 var(--sans);text-align:left}
.track svg{display:block;margin-top:3px;width:100%;height:30px;stroke-width:3;stroke-linecap:round;color:#714ad8}
.track use+use{clip-path:inset(0 calc(100% - var(--progress,0%)) 0 0)}
.duration{font:550 14px var(--sans);font-variant-numeric:tabular-nums}
.demos .wipe{grid-column:2/4;overflow:hidden;height:144px;width:min(100%,280px);justify-self:center}
.wipe{--split:50%;background:repeating-conic-gradient(#ebeae7 0% 25%,#faf9f6 0% 50%) 0/24px 24px}
.wipe img,.wipe input{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.wipe img+img{clip-path:inset(0 calc(100% - var(--split)) 0 0)}
.wipe span{position:absolute;left:var(--split);height:100%;width:2px;background:white;transform:translateX(-50%)}
.wipe span:after{content:"↔";position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);background:white;border-radius:50%;width:28px;height:28px;display:grid;place-items:center;font:600 16px/1 var(--sans);box-shadow:0 1px 5px #0002}
.wipe input{margin:0;opacity:0;cursor:ew-resize;touch-action:pan-y}
.wipe:focus-within{outline:3px solid var(--signal);outline-offset:2px}
.browse{justify-content:space-between;gap:22px;padding:8px 0 12px}
.browse .search{width:min(47%,465px)}
.search{scroll-margin-top:92px}
@media(max-width:1000px){
 .demos article{grid-template-columns:minmax(312px,44%) minmax(0,1fr)}
 .demo-art{display:none}
 .demos .wipe{grid-column:2}
 .result{padding:14px}
}
@media(max-width:760px),(max-width:1000px) and (max-height:440px){
 .demos article{grid-template-columns:minmax(0,1fr) 24%;grid-template-rows:1fr auto;padding:12px 16px 44px;row-gap:8px;min-height:196px;border-radius:18px}
 .demo-nav button,.demo-timer{width:44px;height:44px;-webkit-tap-highlight-color:#5421e20d}
 .demos h2{font-size:clamp(23px,6vw,28px)}
 .demos .result{grid-row:2;grid-column:1/-1;width:100%}
 .demos .photo-demo{grid-template-columns:minmax(0,1fr) min(46%,140px)}
 .demos .wipe{grid-row:1/3;grid-column:2;width:100%;height:auto;aspect-ratio:1}
 .demos .photo-demo h2{grid-row:1/3;font-size:clamp(20px,6vw,28px)}
 .result{padding:6px 12px;gap:4px;border-radius:12px}
 .result p{display:none}
 .demo-art{display:block;grid-column:2;grid-row:1;height:66px}
 .noise-demo .result{grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
 .sample+.sample{padding:0;border:none}
 .sample button{gap:10px}
 .track svg{height:26px}
 .noise-demo .duration{display:none}
 .examples{margin-bottom:10px}
}
@media(max-width:380px){
 .demos article{padding-inline:12px;row-gap:6px;min-height:188px}
 .demos .photo-demo{grid-template-columns:minmax(0,1fr) min(46%,132px)}
 .result{padding:6px 10px}
 .duration{font-size:12px}
}
@media(min-width:560px) and (max-width:1000px) and (max-height:440px){
 html[data-catalog] .mast .nav{padding-block:6px}
 .examples{margin-bottom:6px}
 .demos article,.demos .photo-demo{grid-template-columns:42% minmax(0,1fr);grid-template-rows:auto;min-height:158px;padding:10px 3% 44px}
 .demos h2,.demos .photo-demo h2{grid-row:1;font-size:24px}
 .demos .result,.demos .wipe{grid-row:1;grid-column:2}
 .demos .wipe{height:104px;width:180px}
 .demo-art{display:none}
}
#film{padding:0;width:min(96vw,1220px);max-width:96vw;background:#0a0b0e}
#film::backdrop{background:#04060ae0}
#film video{display:block;width:100%;height:auto;max-height:calc(92dvh - 74px);object-fit:contain;background:#000}
@media(max-width:1000px) and (min-height:480px){
  #film video:not(:fullscreen){height:calc(40.8vw + 68px);object-position:top}
}
#film>div{justify-content:space-between;padding:14px 18px}
#film .btn{margin:0;height:46px;font-size:16px}
`;
