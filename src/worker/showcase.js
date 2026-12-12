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
  <a class="home-mark" href="/" aria-label="ToolDrawer home">${BRAND.iconSvg}</a>
  <a aria-label="View tools" href="#drawer" class="tools-nav">Tools</a>
  <a class="git-link" aria-label="GitHub (private repository)" title="GitHub (private repository)" href="https://github.com/r3dbars/tooldrawer" target="_blank" rel="noopener noreferrer"><svg aria-hidden="true" viewBox="0 0 24 24"><use href="#github"/></svg></a>
  <button id="sound" type="button" aria-label="Sound effects" title="Turn on sound effects" aria-pressed="false">
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 9h4l5-4v14l-5-4H2z"/><path class="muted" d="m16 10 5 5m0-5-5 5"/><path class="audible" d="M15 9q3 3 0 6m3-9q6 6 0 12"/></svg><span>Sound</span>
  </button>
  <a class="btn" href="/docs" data-open-add aria-label="Add ToolDrawer" aria-haspopup="dialog">Add<span> ToolDrawer</span>${glyph("M12 5v14M5 12h14")}</a>
 </nav>
</header>`;
const bars = [4,4,4,4,59,67,55,99,100,47,13,24,51,76,60,23,15,25,43,63,66,54,49,56,30,43,46,22,38,70,64,49,39,30,22,15,12,4,4,4,4,4,4,4,4,4,4,4];

export const hero = `
<section class="hero" aria-label="ToolDrawer">
 <div class="showroom">
  <h1 class="word" aria-label="ToolDrawer">
   <img class="initial" src="/art/minimal/t.webp" alt="T" width="432" height="432">
   <canvas data-frames="/art/minimal/drawer.webp" aria-hidden="true" width="432" height="432"></canvas>
   <span class="spelling">${[..."oolDrawer"].map(c=>`<span>${c}</span>`).join("")}</span>
  </h1>
  <div class="tagline">Make voiceovers, cut out photos and turn receipts into spreadsheets. Right in chat.</div>
  <div class="hosts" aria-label="Setup shortcuts" role="group">
    ${hosts.map(([name, icon, host]) => `<a tabindex="0" data-open-add data-setup="${host}" data-app="${name}" aria-haspopup="dialog" aria-label="Add to ${name}${host==="agents"?" (experimental)":""}" href="/docs"><img src="/art/apps/${icon}.svg" alt="" width="20" height="20">${name}</a>`).join("")}
    <a class="more-agents" data-open-add data-setup="agents" aria-haspopup="dialog" aria-label="More agents" href="/docs">•••</a>
  </div>
  <div class="bench">
   <div class="preview-tools">
     <div class="feel" role="group" aria-label="Control style">
       <button data-mode="minimal" aria-pressed="true">Minimal</button>
       <button data-mode="tactile" aria-pressed="false">Tactile</button>
     </div>
     <button id="intro" aria-label="Replay intro">${glyph("M3 4v6h6M3.5 9.5a8.5 8.5 0 1 1 .5 6")}Replay</button>
   </div>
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
      <span class="track">${label}
        <svg aria-hidden="true" viewBox="0 0 260 104" preserveAspectRatio="none">
          <use href="#wave-${id}" stroke="currentColor"/>
          <use href="#wave-${id}" stroke="#ff6332"/>
          <defs><path id="wave-${id}" d="${bars}"/></defs>
        </svg>
      </span>
    </button>
    <audio preload="none" src="/examples/${id}.mp3"></audio>
  </div>`;
}

export const samples = `
<section class="examples" aria-labelledby="tryTitle">
  <h2 id="tryTitle">Try it in your browser</h2>
  <div class="demos">
    <article>
      <h3>“Read this ad aloud.”</h3>
      <div class="result">
        <p>Meet the headphones made for quiet mornings, long flights, and everything in between.</p>
        ${player("spot", "Voiceover")}
      </div>
      <a href="/voice">Try your own script <span aria-hidden="true">↗</span></a>
    </article>
    <article>
      <h3>“Remove the background.”</h3>
      <div class="wipe">
        <img src="/examples/headphones-cutout.webp" loading="lazy" alt="Orange headphones on a transparent background" width="824" height="824">
        <img src="/examples/headphones.webp" loading="lazy" alt="The same headphones by a pool" width="824" height="824">
        <span aria-hidden="true"></span>
        <input type="range" min="0" max="100" value="50" aria-label="Show original photo" aria-valuetext="50% original">
      </div>
      <a href="/cutout">Try your own photo <span aria-hidden="true">↗</span></a>
    </article>
    <article>
      <h3>“Cut the street noise.”</h3>
      <div class="result">
        ${player("original", "Original")}
        ${player("clean", "Cleaned")}
      </div>
      <a href="/clean-audio">Try your own recording <span aria-hidden="true">↗</span></a>
    </article>
  </div>
  <div class="invite">
    <p><button class="watch" type="button" id="watch">${play} Watch trailer <small>0:24</small></button></p>
    ${add}
  </div>
  <p class="sr" id="playbackError" role="status"></p>
</section>`;

export function film(closeIcon) {
  return `<dialog id="film" aria-label="The Answer, a ToolDrawer trailer">
    <video controls playsinline preload="none" width="1600" height="680" src="/examples/tooldrawer.mp4">
      <track label="English" kind="captions" srclang="en" default src="/examples/tooldrawer.vtt">
    </video>
    <div>${add}<form method="dialog"><button class="x" aria-label="Close">${closeIcon}</button></form></div>
  </dialog>`;
}
export const showcaseCSS = `
.invite{display:flex;align-items:center;justify-content:center;gap:22px;margin-top:36px}
.invite p{font-size:clamp(20px,2.2vw,28px);font-weight:670;letter-spacing:-.045em;line-height:1.2;margin:0}
.examples{border-block:1px solid var(--line-2);padding:42px 0 50px}
.examples h2,.browse h2{margin:0;font-size:clamp(32px,3.6vw,46px);line-height:1.08;font-weight:740;letter-spacing:-.057em}
.demos{margin-top:26px;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}
.demos article{display:grid;grid-template-rows:auto 1fr auto;gap:16px;min-width:0;background:#fff;padding:22px 20px 6px;border:1px solid #dfd8f1;border-radius:22px;box-shadow:0 3px 6px #391e0805}
.demos h3{font-size:clamp(17px,1.72vw,22px);font-weight:660;line-height:1.22;letter-spacing:-.044em;margin:0}
.demos a{font-size:15px;font-weight:590;letter-spacing:-.02em;display:flex;align-items:center;justify-content:space-between;min-height:44px;text-decoration:none}
.demos a span{color:var(--signal-ink);font-size:21px}
.result,.wipe{min-height:208px;border-radius:13px;position:relative;overflow:hidden}
.result{padding:18px;background:#241946;color:white;display:flex;flex-direction:column;justify-content:space-evenly;gap:15px}
.result p{font:italic 500 clamp(18px,1.7vw,22px)/1.24 var(--serif);letter-spacing:-.018em;margin:0}
.sample+.sample{border-top:1px solid #ffffff38;padding-top:16px}
.sample button{display:flex;align-items:center;gap:14px;width:100%;padding:0;background:none;border:0;color:#fff;cursor:pointer}
.sample .transport{display:grid;place-items:center;flex:none;width:46px;height:46px;border-radius:50%;background:#ff6530;color:var(--ink)}
.sample .transport svg{width:21px}
.playing .sample .transport svg{display:none}
.playing .sample .transport:after{content:"";width:13px;height:16px;border-inline:4px solid}
.track{flex:1;min-width:0;font:580 14px/1 var(--sans);text-align:left}
.track svg{display:block;margin-top:6px;width:100%;height:39px;stroke-width:3;stroke-linecap:round;color:#d8ccff}
.track use+use{clip-path:inset(0 calc(100% - var(--progress,0%)) 0 0)}
.wipe{--split:50%;background:repeating-conic-gradient(#ebeae7 0% 25%,#faf9f6 0% 50%) 0/24px 24px}
.wipe img,.wipe input{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.wipe img+img{clip-path:inset(0 calc(100% - var(--split)) 0 0)}
.wipe span{position:absolute;left:var(--split);height:100%;width:2px;background:white;transform:translateX(-50%)}
.wipe span:after{content:"↔";position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);background:white;border-radius:50%;width:40px;height:40px;display:grid;place-items:center;font:600 22px/1 var(--sans);box-shadow:0 1px 7px #0003}
.wipe input{margin:0;opacity:0;cursor:ew-resize;touch-action:pan-y}
.wipe:focus-within{outline:3px solid var(--signal);outline-offset:2px}
.browse{justify-content:space-between;gap:22px;padding:46px 0 12px}
.browse .search{width:min(47%,465px)}
#film{padding:0;width:min(96vw,1220px);max-width:96vw;background:#0a0b0e}
#film::backdrop{background:#04060ae0}
#film video{display:block;width:100%;height:auto;max-height:calc(92dvh - 74px);object-fit:contain;background:#000}
@media(max-width:1000px) and (min-height:480px){
  #film video:not(:fullscreen){height:calc(40.8vw + 68px);object-position:top}
}
#film>div{justify-content:space-between;padding:14px 18px}
#film .btn{margin:0;height:46px;font-size:16px}
`;
