// Development overlay only. The deployed asset directory stays untouched.
// `npm run components` builds the gallery of every control into dist/component-preview and serves it.
// --qa builds only the gallery's own files, into dist/component-qa, for its browser tests.
import { cp, mkdir, writeFile } from "node:fs/promises";
import { wordmarkSvg } from "../src/brand.js";
import { toolSwitch, soundSwitch } from "../src/ui/components/header.js";
import { inputKeys, playbackKeys, progressPanel, recovery, textExports } from "../src/ui/components/controls.js";
import { reviewPlayer } from "../src/ui/components/review.js";
import { readArgs } from "./args.mjs";

const { qa } = readArgs(null, import.meta, { qa: { type: "boolean" } });
const out = qa ? "dist/component-qa" : "dist/component-preview";
await mkdir(out, { recursive: true });
if (!qa) await cp("public", out, { recursive: true });
const build = await Bun.build({
  entrypoints: ["./prototypes/components/gallery.js"],
  outdir: out, target: "browser", define: { __SITE_BUILD__: "true" }
});
if (!build.success) throw new AggregateError(build.logs, "Gallery build failed");
await cp("prototypes/components/gallery.css", out + "/gallery.css");
await writeFile(out + "/components.html", `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Components · ToolDrawer</title>
  <link rel="icon" href="/favicon.png">
  <link rel="stylesheet" href="/tools.css">
  <link rel="stylesheet" href="/gallery.css">
  <script type="module" src="/gallery.js"></script>
</head>
<body class="standalone gallery">
  <header class="mast">
    <a href="/" aria-label="ToolDrawer home">${wordmarkSvg}</a>
    <span class="crumb">Components</span>
    <button id="theme" aria-label="Dark theme" aria-pressed="false"></button>
  </header>
  <div class="layout">
    <nav aria-label="Components">
      <a href="#playback">Playback</a>
      <a href="#input">Audio input</a>
      <a href="#progress">Progress</a>
      <a href="#export">Text export</a>
      <a href="#keys">Action keys</a>
    </nav>
    <main>
      <div class="intro-row">
        <h1>Components</h1>
        <div class="modes" role="group" aria-label="Preview width">
          <button aria-pressed="true" id="wide">Full width</button>
          <button aria-pressed="false" id="compact">Compact</button>
        </div>
      </div>
      <section id="playback">
        <h2>Playback</h2>
        <p>Scrub the waveform, change speed or save the original WAV.</p>
        <div class="sample app">
          <div class="hd">${toolSwitch}${soundSwitch}</div>
          <dialog id="toolDrawer" aria-label="Open a tool">
            <form method="dialog"><button aria-label="Close">×</button></form>
            <strong>Open a tool</strong>
            <a href="/voice">Text to Speech ↗</a>
            <a href="/transcribe">Speech to Text ↗</a>
            <a href="/clean-audio">Clean Up Audio ↗</a>
          </dialog>
          <div class="quote">And so, my fellow Americans, ask not what your country can do for you. Ask what you can do for your country.</div>
          ${reviewPlayer("sample")}
          ${playbackKeys("demo")}
          <div class="notice" role="status" id="playerStatus"></div>
        </div>
      </section>
      <section id="input">
        <h2>Audio input</h2>
        <p>Choose a file or record a take. Listen back here without uploading it.</p>
        <div class="sample app" id="capture">
          <input id="file" type="file" accept="audio/*,video/*" hidden>
          <div class="slot" id="take-formats" role="status">Audio or video</div>
          ${inputKeys("take","Choose file")}
          ${reviewPlayer("take")}
          <button class="quiet" id="remove" hidden>Discard</button>
        </div>
      </section>
      <section id="progress">
        <h2>Progress and recovery</h2>
        <p>Simulate a short job, an interrupted download or a silent recording.</p>
        <div class="sample app">
          <div id="cases" class="modes" role="group" aria-label="Simulate a state">
            <button id="run">Run</button><button id="interrupt">Error</button><button id="empty">Empty</button>
          </div>
          <div class="slot" id="job" role="status">Ready to transcribe</div>
          ${progressPanel("job")}
          ${recovery("job","Recording kept in this tab","Transcribe again")}
        </div>
      </section>
      <section id="export">
        <h2>Text export</h2>
        <p>Change a word, then check the copied text or downloaded file.</p>
        <div class="sample app">
          <textarea rows="3" id="text" aria-label="Text to export">The red kite flew across the sky. From the beach, we could hear the ocean.</textarea>
          ${textExports("demo")}
          <div class="notice" role="status" id="exportStatus"></div>
        </div>
      </section>
      <section id="keys">
        <h2>Action keys</h2>
        <p>Hold a key, then release. Try the same thing with Space.</p>
        <div class="sample app">
          <div class="transport td-keys" id="custom"></div>
          <div class="slot" id="keyState" role="status">Ready</div>
        </div>
      </section>
    </main>
  </div>
</body></html>`);
console.log("Component gallery at /components.html");
