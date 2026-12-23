import { iconLinks, shareImage, shareImageAlt, wordmarkSvg } from "../brand.js";
import { projectLinks } from "../ui/project-links.js";
import { siteTools, toolIllustration } from "./site-tools.js";
import { toolPrefetch } from "./landing.js";

const escape = value => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const cards = siteTools.map(t => {
  return `<a class="tool" href="${escape(t.path)}" data-tool="${escape(t.id)}" data-category="${escape(t.category)}">${toolIllustration(t.id)}<div><h2>${escape(t.name)}</h2><p>${escape(t.tagline)}</p></div><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg></a>`;
}).join("");

export function renderToolsPage(origin) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="preload" as="font" href="/fonts/inter.woff2" type="font/woff2" crossorigin fetchpriority="high">
<title>All tools | ToolDrawer</title>
<meta name="description" content="Browse free tools for audio, images and video. Pick a tool and open it in your browser.">
<link rel="canonical" href="${escape(origin)}/tools">
<meta property="og:image" content="${escape(origin)}${shareImage}">
<meta property="og:image:alt" content="${escape(shareImageAlt)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="${escape(origin)}${shareImage}">
${iconLinks}
${toolPrefetch()}<style>@font-face{font-family:Inter;src:url(/fonts/inter.woff2) format("woff2");font-weight:100 900;font-display:swap}*{box-sizing:border-box}[hidden]{display:none!important}body{margin:0;color:#432f62;background:#faf9ff;font:500 16px/1.42 Inter,system-ui,sans-serif;letter-spacing:-.025em}a{color:#501bd4;text-decoration:none}nav,main,footer{width:min(92%,1140px);margin:auto}header{background:#5421e2}nav,footer,.title,.filters{display:flex;align-items:center;justify-content:space-between;gap:16px}nav{min-height:76px}nav a{color:#fffaf0;display:flex;align-items:center;min-height:44px;font-weight:670}nav a:last-child{background:#ff632b;padding:12px 24px;border-radius:28px;box-shadow:0 3px #ab3509}.td-wordmark{width:184px;height:auto}h1,h2,p{margin:0}h1{font-size:clamp(46px,6vw,72px);line-height:1.1;color:#501bd4;font-weight:850;letter-spacing:-.048em}.title{margin:clamp(32px,5vw,72px) 0 30px}label{display:flex;align-items:center;width:min(390px,46%);padding:0 16px;gap:12px;background:#fff;border:1px solid #d3c8ec;border-radius:18px;color:#6133bb}input,button{font:inherit;letter-spacing:inherit;color:inherit}input{width:100%;min-width:0;height:54px;border:0;outline:none;background:transparent}input::placeholder{color:#736588}button{border:0;background:#eee9ff;color:#5421ce;min-height:44px;border-radius:24px;padding:8px 20px;font-weight:665;cursor:pointer}button[aria-pressed=true]{background:#5421e2;color:#fff}:where(a,button):focus-visible,label:focus-within{outline:3px solid #5421e2;outline-offset:4px}nav a:focus-visible{outline-color:#fff}.filters{justify-content:flex-start;flex-wrap:wrap;gap:8px;margin:0 0 26px}output{margin-left:auto;color:#736588;font-size:15px}.grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}.tool{position:relative;display:flex;align-items:center;gap:18px;border:1px solid #e6def3;box-shadow:0 3px #ede7f8;border-radius:24px;background:#fff;padding:25px 24px;min-height:154px}.tool img{width:clamp(46px,4.8vw,62px);height:auto;flex:none}.tool svg{position:absolute;top:14px;right:14px;color:#8160d8}h2{font-size:21px;line-height:1.13;letter-spacing:-.045em;font-weight:790;padding-right:9px;text-wrap:balance}.tool p{margin-top:7px;font-size:15px;color:#5b4978;line-height:1.36;text-wrap:pretty}#empty{padding:50px 0;text-align:center}.tasks{margin-top:clamp(36px,5vw,56px)}.tasks h2{color:#501bd4;margin-bottom:14px}.tasks ul{display:flex;flex-wrap:wrap;gap:8px;margin:0;padding:0;list-style:none}.tasks a{display:inline-flex;align-items:center;min-height:44px;padding:0 18px;border:1px solid #e6def3;border-radius:22px;background:#fff;font-weight:600}#empty button{margin-top:14px}footer{padding:36px 0 48px;font-weight:660}@media(hover:hover){.tool:hover{border-color:#ab8dff;box-shadow:0 5px #ded1ff;transform:translateY(-2px)}button[aria-pressed=false]:hover{background:#e2d9ff}}@media(prefers-reduced-motion:no-preference){.tool{transition:transform .2s,border-color .2s,box-shadow .2s}}@media(max-width:1000px){.grid{grid-template-columns:repeat(2,minmax(0,1fr))}}@media(max-width:690px){nav{min-height:64px}.td-wordmark{width:clamp(132px,37vw,165px)}nav a:last-child{font-size:14px;padding:9px 16px}.title{display:grid;grid-template-columns:1fr;gap:20px;margin:30px 0 14px}label{width:100%}input{height:48px}.filters{gap:5px;margin-bottom:18px;justify-content:space-between}button{font-size:14px;padding:6px clamp(8px,2.7vw,16px)}output{position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden}.grid{grid-template-columns:1fr;gap:12px}.tool{padding:19px 22px 19px 16px;min-height:114px;gap:16px;border-radius:20px}.tool img{width:clamp(45px,14vw,62px)}.tool svg{top:12px;right:10px;width:17px}h2{font-size:20px}}@media(max-width:370px){button{font-size:13px;padding:5px 7px}}</style>
</head>
<body id="top">
<header><nav aria-label="Primary"><a href="/" aria-label="ToolDrawer home">${wordmarkSvg}</a>${projectLinks}<a class="add-ai" href="/install">Add to AI</a></nav></header>
<main>
<div class="title"><h1>All tools</h1></div>
<div id="tools" class="grid">${cards}</div>
</main>
<footer><a href="/">← Home</a><a href="/support">Help</a><a href="#top">Back to top ↑</a></footer>
</body></html>`;
}
