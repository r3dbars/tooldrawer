import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { splitSentences } from "../../src/tools/voice.js";

export function inlineCard(article,endpoint){
  const js=execFileSync("bun",["build",fileURLToPath(new URL("inline.js",import.meta.url)),"--target=browser","--minify","--format=iife"],{encoding:"utf8"});
  const data=JSON.stringify({sentences:splitSentences(article),endpoint}).replaceAll("<","\\u003c");
  return `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1">
  <style>
  :root{color-scheme:light dark;font:16px system-ui}body{margin:0;padding:20px}
  small,output{display:block;opacity:.75;font-size:14px}h2{letter-spacing:-.04em;margin:8px 0}
  button{width:100%;font:600 17px system-ui;border:none;border-radius:16px;padding:16px;background:#ffda63;color:#17160f;margin:8px 0 12px}
  p{line-height:1.45;font-size:19px;min-height:3em} </style></head>
  <body><small>ToolDrawer · Live voice test</small><h2>The river is open again</h2>
  <small>Michael · 1,253 words · Runs in this card</small><p>${splitSentences(article)[0]}</p>
  <audio></audio><button>Read here</button><output role="status">First play downloads the voice · 93 MB</output>
  <script id="story" type="application/json">${data}</script><script>${js.replace(/<\/script/gi,"<\\/script")}</script></body></html>`;
}
