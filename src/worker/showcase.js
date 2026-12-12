// Icons from @lobehub/icons. See /licenses/lobe-icons.txt.
// Face centers in the final frame of the 6:5 intro, as percentages.
// The shortcut row uses the same names, destinations and reading order.
const crew = [
  ["ChatGPT", "openai", "chatgpt", 33.5, 28.5],
  ["Claude", "claude-color", "claude", 70, 29],
  ["Codex", "codex-color", "code", 18, 64],
  ["Grok Bot", "grok", "agents", 82, 65],
];

const play = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor"><path d="M6 4.8a1.5 1.5 0 0 1 2.3-1.3l12 7.2a1.5 1.5 0 0 1 0 2.6l-12 7.2A1.5 1.5 0 0 1 6 19.2Z"/></svg>';
const add = '<a class="btn btn-signal install" tabindex="0" data-open-add aria-haspopup="dialog" href="/docs">Add ToolDrawer <svg aria-hidden="true" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.4" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12h16m-7-7 7 7-7 7"/></svg></a>';

// Explicit tab stops keep the setup controls reachable with WebKit keyboard navigation.
function robot([app, , host, x, y]) {
  const label = host === "agents" ? app + " (experimental)" : app;
  return `<button type="button" class="robot" tabindex="0" data-open-add data-setup="${host}" data-app="${app}"
    aria-label="Set up ${label}" aria-haspopup="dialog" style="left:${x}%;top:${y}%">
    <span>${app}</span>
  </button>`;
}

function scene(id) {
  return `<div class="scene" aria-hidden="true">
    <img width="2688" height="1024" loading="lazy" decoding="async" src="/art/story-${id}.webp" alt="">
  </div>`;
}

export const hero = `
<section class="hero" aria-labelledby="heroTitle">
  <div class="pitch">
    <h1 id="heroTitle">Give your AI <em>a tool drawer.</em></h1>
    <p class="lead">Make voiceovers, remove backgrounds and clean up recordings right in chat.</p>
    <div class="actions">
      ${add}
      <button class="watch" tabindex="0" type="button" aria-haspopup="dialog" id="watch"><span>${play}</span>Watch trailer <small>0:24</small></button>
    </div>
    <p class="cost">Runs on your device. No extra subscription.</p>
    <div class="hosts" aria-label="Setup shortcuts" role="group">
      ${crew.map(([name, icon, host]) => `<a tabindex="0" data-open-add data-setup="${host}" data-app="${name}" aria-haspopup="dialog" aria-label="Add to ${name}${host === "agents" ? " (experimental)" : ""}" href="/docs"><img src="/art/apps/${icon}.svg" alt="" width="22" height="22">${name}</a>`).join("")}
      <a class="more-agents" tabindex="0" data-open-add data-setup="agents" aria-haspopup="dialog" aria-label="More agents" href="/docs"><span aria-hidden="true">•••</span></a>
    </div>
  </div>
  <div class="crew" role="group" aria-label="Choose your app">
    <div class="photo">
      <img width="1440" height="1200" fetchpriority="high" alt="ChatGPT and Claude bump fists as Codex catches a pencil and Grok Bot snaps a photo." src="/art/crew.webp">
      <video muted playsinline preload="none" aria-hidden="true" tabindex="-1" width="960" height="800" data-src="/art/crew.mp4" data-poster="/art/drawer-shut.webp"></video>
      <div class="faces">${crew.map(robot).join("")}</div>
    </div>
    <div class="cue">
      <span>Pick a robot for setup</span>
      <button id="names" tabindex="0" type="button" aria-pressed="false">
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M3 3h9l9 9-9 9-9-9z"/><circle cx="8" cy="8" r="1"/></svg>
        <span>Show names</span>
      </button>
      <button type="button" id="intro" tabindex="0">
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M4 10a8 8 0 1 1 2 7M4 4v6h6"/></svg>
        <span>Replay</span>
      </button>
    </div>
  </div>
  <a class="browse-mobile" href="#drawer">Browse tools <span aria-hidden="true">↓</span></a>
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
  <h2 id="tryTitle">What can you ask for?</h2>
  <div class="demos">
    <article>
      <h3>“Read this ad aloud.”</h3>
      ${scene(0)}
      <div class="result">
        <p>Meet the headphones made for quiet mornings, long flights, and everything in between.</p>
        ${player("spot", "Voiceover")}
      </div>
      <a href="/voice">Try your own script <span aria-hidden="true">↗</span></a>
    </article>
    <article>
      <h3>“Remove the background.”</h3>
      ${scene(1)}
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
      ${scene(2)}
      <div class="result">
        ${player("original", "Original")}
        ${player("clean", "Cleaned")}
      </div>
      <a href="/clean-audio">Try your own recording <span aria-hidden="true">↗</span></a>
    </article>
  </div>
  <div class="invite">
    <p>Want to try these in chat?</p>
    ${add}
  </div>
  <p class="sr" id="playbackError" role="status"></p>
</section>`;

export function film(closeIcon) {
  return `<dialog id="film" aria-label="The Answer, a ToolDrawer trailer">
    <video controls playsinline preload="none" width="1600" height="680" src="/examples/tooldrawer.mp4">
      <track label="English" kind="captions" srclang="en" src="/examples/tooldrawer.vtt">
    </video>
    <div>${add}<form method="dialog"><button class="x" aria-label="Close">${closeIcon}</button></form></div>
  </dialog>`;
}

export const showcaseCSS = `
.hero{display:grid;grid-template-columns:49% 51%;align-items:center;padding:clamp(14px,2vw,32px) 0 32px}
.browse-mobile{display:none}
.pitch{position:relative;z-index:1}
h1{margin:0 0 22px -.043em;font-size:clamp(50px,7.48vw,95px);letter-spacing:-.066em;font-weight:790;line-height:.98}
h1 em{display:block;font:italic 700 1.02em/.99 "Times New Roman",Times,serif;letter-spacing:-.052em;color:#e74910}
.lead{font-size:clamp(17px,1.78vw,23px);line-height:1.38;color:#43423f;letter-spacing:-.026em;max-width:21em;margin:0 0 27px;text-wrap:balance}
.actions,.watch,.hosts,.hosts a,#film>div,.browse{display:flex;align-items:center}
.actions{gap:clamp(14px,2.1vw,28px)}
.install{height:56px;border-radius:15px;gap:16px;font-size:18px;font-weight:700;letter-spacing:-.03em;padding:0 23px;background:linear-gradient(#ff6937,#ff5420);box-shadow:inset 0 1px 0 #ffffff50,inset 0 -2px 0 #8e210336,0 3px 6px #9e401020}
.install svg{width:21px;height:21px}
.watch,.hosts a{color:var(--ink);gap:8px;text-decoration:none;font:620 16px/1 var(--sans);letter-spacing:-.03em;background:none;border:0;padding:0;min-height:44px;cursor:pointer}
.watch span{display:grid;place-items:center;width:31px;height:31px;border:1px solid #c6c3bc;border-radius:50%;background:white}
.watch svg{width:15px}
.watch small{font-size:14px;font-weight:480;color:#68645f}
.cost{font-size:15px;font-weight:460;letter-spacing:-.018em;color:#5f5c55;margin:14px 0 17px}
.hosts{gap:clamp(16px,2vw,26px)}
.hosts a{white-space:nowrap;font-size:16px;font-weight:630;gap:6px}
.hosts .more-agents{justify-content:center;min-width:44px;margin-inline:-8px}
.more-agents span{display:grid;place-items:center;background:#ebe9e4;width:29px;height:29px;border-radius:50%;font-size:12px;letter-spacing:.03em}
.hosts img{width:23px;height:23px}
.hosts a:hover,.watch:hover,.demos a:hover{color:var(--signal-ink)}
.crew{width:108%;margin-left:-4%;min-width:0}
.photo{position:relative;aspect-ratio:6/5}
.photo>img,.photo>video,.faces{position:absolute;inset:0;width:100%;height:100%}
.photo>img,.photo>video{mix-blend-mode:multiply;mask-image:linear-gradient(black 98%,transparent);pointer-events:none}
.running .photo>img,.running .faces{visibility:hidden}
.photo>video{opacity:0}
.running .photo>video{opacity:1}
.robot{position:absolute;transform:translate(-50%,-50%);background:transparent;cursor:pointer;min-width:48px;min-height:48px;width:25%;height:28%;border:0;border-radius:32%;padding:0}
.robot span{display:none;position:absolute;left:50%;bottom:100%;transform:translateX(-50%);padding:7px 12px;color:#fff;background:var(--ink);border-radius:11px;box-shadow:0 3px 14px #19140828;font:600 14px/1.25 var(--sans);white-space:nowrap}
.crew:not(.named) .robot[data-setup=agents] span:after{content:" (experimental)"}
.crew:not(.named) .robot[data-setup=agents] span{left:auto;right:0;transform:none}
.robot:focus-visible{outline:3px solid white;box-shadow:0 0 0 7px var(--signal-ink)}
.robot:focus-visible span{display:block}
@media(hover:hover){
  .robot:hover span{display:block}
  .robot:hover,.robot:focus-visible{z-index:2}
  .robot:hover{box-shadow:0 0 0 3px #ffffffd9,0 2px 12px #24100020}
}
.cue,.cue button{display:flex;justify-content:center;align-items:center;gap:7px}
.cue{min-height:44px;font-size:14px;font-weight:480;letter-spacing:-.025em;color:#625f58}
.cue button{border:0;background:transparent;min-height:44px;font:620 14px/1 var(--sans);letter-spacing:-.02em;color:var(--ink);cursor:pointer;padding:0 9px}
.cue svg{width:17px}
.crew.named .robot span{display:block;bottom:auto;top:88%;left:50%;right:auto;transform:translateX(-50%);padding:4px 9px;font-size:14px;box-shadow:0 2px 6px #0002;color:var(--ink);background:white;border:1px solid #14141321}
.running #names,.running #intro svg,.running .cue>span{display:none}
.cue button:hover{color:var(--signal-ink)}
.scene{position:relative;isolation:isolate;aspect-ratio:7/4;overflow:hidden;clip-path:inset(2px);margin:-18px 0 -19px}
.scene img{position:absolute;inset:0;width:600%;max-width:none;height:400%;transform:translate(-83.333333%,-75%)}
.invite{display:flex;align-items:center;justify-content:center;gap:22px;margin-top:36px}
.invite p{font-size:clamp(20px,2.2vw,28px);font-weight:670;letter-spacing:-.045em;line-height:1.2;margin:0}
.examples{border-block:1px solid var(--line-2);padding:42px 0 50px}
.examples h2,.browse h2{margin:0;font-size:clamp(32px,3.6vw,46px);line-height:1.08;font-weight:740;letter-spacing:-.057em}
.demos{margin-top:26px;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}
.demos article{display:grid;grid-template-rows:auto auto 1fr auto;gap:16px;min-width:0;background:#fff;padding:22px 20px 6px;border:1px solid #dedbd5;border-radius:22px;box-shadow:0 3px 6px #391e0805}
.demos h3{font-size:clamp(17px,1.72vw,22px);font-weight:660;line-height:1.22;letter-spacing:-.044em;margin:0}
.demos a{font-size:15px;font-weight:590;letter-spacing:-.02em;display:flex;align-items:center;justify-content:space-between;min-height:44px;text-decoration:none}
.demos a span{color:var(--signal-ink);font-size:21px}
.result,.wipe{min-height:208px;border-radius:13px;position:relative;overflow:hidden}
.result{padding:18px;background:#21211f;color:white;display:flex;flex-direction:column;justify-content:space-evenly;gap:15px}
.result p{font:italic 500 clamp(18px,1.7vw,22px)/1.24 var(--serif);letter-spacing:-.018em;margin:0}
.sample+.sample{border-top:1px solid #ffffff38;padding-top:16px}
.sample button{display:flex;align-items:center;gap:14px;width:100%;padding:0;background:none;border:0;color:#fff;cursor:pointer}
.transport{display:grid;place-items:center;flex:none;width:46px;height:46px;border-radius:50%;background:#ff6530;color:var(--ink)}
.transport svg{width:21px}
.playing .transport svg{display:none}
.playing .transport:after{content:"";width:13px;height:16px;border-inline:4px solid}
.track{flex:1;min-width:0;font:580 14px/1 var(--sans);text-align:left}
.track svg{display:block;margin-top:6px;width:100%;height:39px;stroke-width:3;stroke-linecap:round;color:#c7c6bf}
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
@media(max-width:1000px){
  .install{padding:0 15px;font-size:16px;height:50px;gap:9px}
  .hosts{gap:15px}
  .hosts a,.watch,.cost{font-size:14px}
  .hosts img{width:19px;height:19px}
  .demos{gap:10px}
  .demos article{padding:17px 12px 5px;gap:10px}
  .scene{margin:-10px 0 -13px}
  .result{padding:13px}
  .watch small{display:none}
}
@media(max-width:860px){
  .hosts{gap:10px}
  .hosts a{font-size:13px;gap:4px}
  .hosts .more-agents{margin-inline:-6px}
  .more-agents span{width:24px;height:24px;font-size:10px}
  .actions{gap:13px}
  .demos{grid-template-columns:1fr;gap:18px}
  .demos article{grid-template-columns:1fr 55%;grid-template-rows:auto 1fr auto;align-items:center;padding:16px;gap:12px 22px}
  .demos h3{font-size:21px}
  .scene{margin:0;border-radius:12px;background:var(--paper)}
  .scene img{mix-blend-mode:multiply}
  .result,.wipe{grid-row:1/4;grid-column:2;width:100%;height:100%}
}
@media(max-width:760px){
  .nav .lnk[href="/docs"]:not([data-how]){display:none}
  .hero{display:flex;flex-direction:column;text-align:center;padding:36px 0 22px}
  h1{font-size:clamp(46px,13.7vw,76px);margin:0}
  .lead{max-width:22em;margin:18px auto 21px;font-size:clamp(16px,4.4vw,19px)}
  .actions,.hosts{justify-content:center;gap:clamp(11px,4vw,20px)}
  .cost{margin:12px 0 8px}
  .crew{width:min(104%,445px);margin:-4px -2% 0;align-self:center;flex-shrink:0}
  .hosts{gap:clamp(6px,2.05vw,16px)}
  .hosts a{font-size:clamp(12px,3.36vw,15px);gap:3px}
  .hosts img{width:clamp(16px,4.52vw,19px);height:clamp(16px,4.52vw,19px)}
  .browse{align-items:stretch;flex-direction:column;gap:18px;padding:34px 0 4px}
  .browse .search{width:100%;max-width:none}
  .examples{padding:32px 0}
}
@media(max-width:620px){
  .demos{margin-top:20px}
  .demos article{grid-template-columns:1fr;grid-template-rows:auto auto 1fr auto;padding:18px 16px 6px}
  .demos h3{font-size:21px}
  .scene{margin:-10px 0 -13px;background:white;border-radius:0}
  .invite{gap:16px;flex-direction:column;margin-top:26px}
  .result,.wipe{grid-area:auto;height:auto}
  .result{padding:19px}
  .result p{font-size:22px}
  .wipe{aspect-ratio:1.45}
  .nav .btn svg{display:none}
  .browse-mobile{display:flex;align-items:center;justify-content:center;gap:4px;min-height:44px;font-weight:550;letter-spacing:-.02em;font-size:14px;text-underline-offset:3px}
  .examples h2{text-wrap:balance}
  .hero{padding-top:23px}
  .watch{gap:6px;white-space:nowrap}
  #film{border-radius:14px}
}
@media(max-width:760px) and (max-height:700px){
  .hero{padding-top:14px}
  .crew{width:min(94%,355px)}
  .lead{margin:9px auto 13px}
  .cost{margin:7px 0 0}
}
@media(max-width:900px){
  .cue,.cue button{font-size:13px;gap:5px}
  .cue button{padding:0 3px}
}
@media(max-width:375px){
  .cue{flex-wrap:wrap;row-gap:0;min-height:65px}
  .cue>span{width:100%}
  .actions{gap:10px}
  .hosts{gap:5px}
  .hosts a{gap:2px}
  .hosts img{width:16px;height:16px}
  .install{padding:0 12px;gap:7px;font-size:15px}
  .watch,.cost{font-size:13px}
  .watch span{width:26px;height:26px}
  .nav .btn{font-size:13px}
}
`;
