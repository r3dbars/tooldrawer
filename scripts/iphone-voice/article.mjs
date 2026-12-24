// Disposable, single-tool MCP fixture. Only the fixed article and built player are served.
//
//   node scripts/iphone-voice/article.mjs [--share [--resume]] [--inline | --recording]
//   node scripts/iphone-voice/article.mjs --integrated [--diagnostics [--early]] [--share [--resume]]
//
// --share puts it on a public address for two hours. README.md here explains each mode.
import { collect } from "../../src/worker/observability.js";
import { validEvent } from "../../src/worker/event-schema.js";
import { issueTicket } from "../../src/worker/panel-ticket.js";
import { inlineCard } from "./inline-card.mjs";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { statSync, readFileSync, appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import * as generated from "../../src/worker/html.generated.js";
import { withBuildFiles } from "../../tests/build-output.mjs";
import { readArgs } from "../args.mjs";

const on = { type: "boolean", default: false };
const { share: shared, resume, inline, recording, integrated, diagnostics, early } = readArgs(null, import.meta,
  { share: on, resume: on, inline: on, recording: on, integrated: on, diagnostics: on, early: on });
const { UI_HTML, UI_HASH, CHUNKS } = withBuildFiles(generated);

const port = early ? 10000 : 8443;
const article = early ? "The red kite flew home." : readFileSync(new URL("river.txt", import.meta.url),"utf8").trim();
const base = shared ? "https://" + JSON.parse(execFileSync("tailscale",["status","--json"])).Self.DNSName.slice(0,-1) + ":" + port : "http://127.0.0.1:19526";
const restore = shared && resume;
const link = "dist/grok-article/link";
const prefix = restore ? new URL(readFileSync(link,"utf8")).pathname : "/" + randomUUID() + "/";
if(!/^\/[0-9a-f-]{36}\/$/.test(prefix)) throw Error("Invalid test URL");
const expiry = restore ? statSync(link).mtimeMs+7200000 : Date.now()+7200000;
if (expiry<=Date.now()) throw Error("Article test expired");
if (early && (!diagnostics || restore)) throw Error("Use --early with --integrated --diagnostics and a fresh URL");
const secret = randomUUID() + randomUUID();
const resourceTickets = new Set();
const ticketForCard = () => issueTicket(secret, Date.now(), early ? "grok" : undefined, {audit:early, early});
if (diagnostics && !integrated) throw Error("Use --integrated for diagnostics");
const enginePath = Object.keys(CHUNKS).find(path => /^\/kokoro-local-[a-f0-9]{12}\.js$/.test(path));
if (integrated && (!enginePath || inline || recording)) throw Error("Use the integrated player alone");
const audio = recording ? readFileSync("dist/grok-article/river.m4a") : null;
const root = base + prefix;
const uri = early ? "ui://river/early-"+UI_HASH+".html" : integrated ? "ui://river/main-"+UI_HASH+".html" : inline ? "ui://river/inline-v1.html" : "ui://river/voice-" + UI_HASH + (audio ? "-recording" : "") + ".html";
const mimeType = "text/html;profile=mcp-app";
const name = early ? "read_kite_early" : "read_river_article";
const meta = {ui:{resourceUri:uri},"ui/resourceUri":uri};
const domains = [base,"https://tooldrawer.app","https://models.tooldrawer.app","https://cdn.jsdelivr.net","https://fastly.jsdelivr.net","https://huggingface.co","https://storage.googleapis.com"];
const resource = {uri,name:"River voice test",mimeType,_meta:{ui:{csp:{connectDomains:domains,resourceDomains:domains,frameDomains:["https://tooldrawer.app"]}}}};
const result = {content:[{type:"text",text:early ? "Show the ToolDrawer player for the fixed red kite sentence. Tap Play to hear Michael." : integrated ? "Show the ToolDrawer player in this chat. Tap Play to read the river story here with Michael." : inline ? "Show the live voice card. Tap Read here to generate the story directly inside this chat." : "The river story is ready. For live generation on your iPhone, open this link in Safari and tap Play: "+root+"listen"}],
  structuredContent:{tab:"voice",voice:"am_michael",text:article},_meta:meta};

function observe(url,ending,recording) {
  let count=0, last="", peak=0;
  const send = (state,n=0) => fetch(url,{method:"POST",credentials:"omit",referrerPolicy:"no-referrer",
    body:JSON.stringify([state,n,count]),keepalive:true}).catch(()=>{});
  addEventListener("securitypolicyviolation", e => {
    const code = ["worker-src","script-src","connect-src","media-src","frame-src"].indexOf(e.effectiveDirective.replace(/-elem$/,""));
    if(code>=0) send("policy",code+1);
  });
  document.addEventListener("visibilitychange",()=>send(document.hidden?"hidden":"visible"));
  document.addEventListener("click",e=>{
    if(e.target.closest("#v-playBtn")) send("tap");
  },true);
  // Report only the stage, never the request URL or a user's draft.
  for (const event of ["load", "error"]) {
    document.addEventListener(event, e => {
      if (e.target?.tagName === "SCRIPT" && e.target.src.includes("/kokoro-local-"))
        send(event === "load" ? "engine-loaded" : "engine-error");
    }, true);
  }
  const play=HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play=function(){
    const result=play.call(this);
    if (this.src.startsWith("blob:") || this.src.startsWith("data:audio/wav") && this.src.length>1000) {
      result.then(()=>send("native",Math.floor(this.currentTime)),()=>send("native-error"));
    }
    return result;
  };
  const orig=URL.createObjectURL.bind(URL);
  URL.createObjectURL = blob => {
    if(/^(?:text|application)\/javascript(?:;|$)/.test(blob.type)) blob=new Blob([`try {
      const submit=GPUQueue.prototype.submit;
      let n=0;
      GPUQueue.prototype.submit=function(b){const value=submit.call(this,b);n++;return value};
      const send=self.postMessage.bind(self);
      self.postMessage=(d,...rest)=>send({...d,tdSubmits:n},...rest);
    }catch{}\n`,blob],{type:blob.type});
    return orig(blob);
  };
  if(window.Worker){
    const Native=Worker;
    window.Worker=class extends Native{
      constructor(...args){super(...args);this.addEventListener("message",e=>{count=Math.max(count,e.data.tdSubmits||0)})}
    };
  }
  const wasm=WebAssemblyAvailable();
  function WebAssemblyAvailable(){
    try {new WebAssembly.Module(Uint8Array.of(0,97,115,109,1,0,0,0));return true} catch{return false}
  }
  send("opened",Number(wasm)+2*Number(!!navigator.gpu));
  addEventListener("DOMContentLoaded",()=>{
    const label=document.createElement("div");
    label.style.cssText="font:13px system-ui;color:inherit;padding:10px;text-align:center";
    document.body.prepend(label);
    if(recording && (!wasm || !navigator.gpu)){
      const box=document.createElement("section");
      box.style.cssText="padding:12px;font:15px system-ui";
      box.textContent="Finished recording from Mac · 7:46";
      const a=document.createElement("audio");
      a.controls=true;
      a.preload="none";
      a.style.cssText="width:100%;display:block;margin:10px 0";
      let lastTime=0;
      a.onplaying=()=>send("recording",Math.floor(a.currentTime));
      document.addEventListener("click", e => {
        if (e.target.closest("#v-alternate, #v-playBtn")) a.pause();
      },true);
      a.onended=()=>send("recorded-end",Math.round(a.currentTime));
      a.onerror=()=>send("recorded-error",a.error?.code||0);
      a.ontimeupdate=()=>{if(a.currentTime>lastTime+15){lastTime=a.currentTime;send("recording",Math.floor(lastTime))}};
      a.src=recording;
      const link=document.createElement("a");
      link.href=url.replace(/card$/, "listen");
      link.textContent="Generate in Safari with WebGPU ↗";
      link.style.color="inherit";
      link.target="_blank";
      link.rel="noopener noreferrer";
      link.onclick=e=>{
        e.preventDefault();
        a.pause();
        window.parent.postMessage({jsonrpc:"2.0",id:"river-"+Date.now(),method:"ui/open-link",params:{url:link.href}},"*");
      };
      box.append(a,link);
      label.after(box);
    }
    try {
      const synth=window.speechSynthesis;
      const speak=synth.speak.bind(synth);
      let spoken=0;
      synth.speak=u=>{
        u.addEventListener("start",()=>send("local-start",++spoken));
        u.addEventListener("end",()=>send("local-end",spoken));
        u.addEventListener("error",e=>{
          const reason=["canceled","interrupted","not-allowed","audio-busy","audio-hardware","synthesis-failed","voice-unavailable"].indexOf(e.error);
          send("local-error",spoken);
          send("speech-reason",reason+1);
        });
        speak(u);
      };
    }catch{}
    const get=id=>document.getElementById(id);
    setInterval(()=>{
      const full=get("v-reader")?.textContent.trim().endsWith(ending);
      const panel=document.querySelector('main[data-panel="voice"]');
      const clock=Number(get("v-wave")?.getAttribute("aria-valuenow")||0);
      const total=Number(get("v-wave")?.getAttribute("aria-valuemax")||0);
      let state=!full?"waiting":!get("v-alternate")?.hidden?"alternate":get("v-err")?.textContent?"error":
        count>0 && panel?.dataset.backend!=="WASM"?"WebGPU":!wasm?"restricted":panel?.dataset.backend==="WASM"?"CPU":"ready";
      const message={waiting:"Waiting for the article",ready:"Article ready",restricted:"In-chat voice",alternate:"Open in browser for live narration",error:"Player error"}[state]||state;
      label.textContent=message+" · "+(full?"1,253 words":"River test");
      if(state!==last){send(state);last=state}
      if(clock>peak+10 || (!peak && clock>0)){peak=clock;send("playing",Math.floor(clock))}
      if(full && total>60 && clock>=total-0.25 && !get("v-waveBox")?.hidden && peak!==Infinity){peak=Infinity;send("end",Math.floor(clock))}
    },800);
  });
}
function card(kind){
  // Only the origin changes. Keep the production SRI digest on the test script.
  const html = integrated ? UI_HTML.replaceAll("https://tooldrawer.app"+enginePath,root+enginePath.slice(1)) : UI_HTML;
  if (diagnostics) {
    if (!html.includes("https://tooldrawer.app/api/panel-events")) throw Error("Rebuild the player");
    return html.replaceAll("https://tooldrawer.app/api/panel-events",root+"reports")
      .replaceAll("https://tooldrawer.app/api/events",root+"legacy")
      .replace("Card diagnostics","River test · Card diagnostics")
      .replace(/ This card shares tool,[^"]*?privacy settings\./, " Device capabilities, timing, playback and errors go to this test Mac only. No text or audio.")
      .replace("<head>", early ? "<head>" : `<head><script>
        // Keep the test button in view even when the host clips the card.
        const ready = new MutationObserver(() => {
          const box = document.getElementById("td-panel-diagnostics");
          if (!box) return;
          box.open = true;
          ready.disconnect();
        });
        ready.observe(document.documentElement, {subtree:true,childList:true});
      </script>`)
      .replace(/ Share tool use, button,[^"]*?No files or chat content\./,
        " Share test actions and playback status with the test Mac only. No text or audio.");
  }
  return html.replace("<head>",()=>"<head><script>("+observe.toString()+")("+JSON.stringify(root+kind)+",\"The children plan to return next year.\","+JSON.stringify(kind==="card" && audio ? root+"river.m4a" : null)+")</script>");
}
const embedded=inline ? inlineCard(article,root+"card") : card("card");
const listen=`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>River story · ToolDrawer</title>
<style>body{margin:0;background:#101013}iframe{display:block;border:0;width:100%;height:100dvh}</style>
<iframe title="River article"></iframe><script>
const f=document.querySelector('iframe');
window.onmessage=e=>{if(e.source!==f.contentWindow || e.data?.jsonrpc!=="2.0")return;
const {method,id,params}=e.data;
const send=data=>e.source.postMessage({jsonrpc:"2.0",...data},"*");
if(method==="ui/notifications/initialized")send({method:"ui/notifications/tool-result",params:${JSON.stringify(result)}});
if(id!=null)send({id,result:method==="ui/initialize"?{protocolVersion:params.protocolVersion,hostInfo:{name:"Safari comparison",version:"1"},hostCapabilities:{},hostContext:{theme:"dark"}}:{}});
};f.src="player";</script>`;
const tools=[{name,title:early ? "Read the kite sentence" : "Read the river article",description:early ? "Test the early voice player with the fixed red kite sentence. No input required." : "Play the fixed 1,253-word river story on this device. No input required.",annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false,idempotentHint:true},inputSchema:{type:"object",properties:{},additionalProperties:false},_meta:meta}];
function rpc(method,p){
  switch(method) {
    case "initialize":return {protocolVersion:["2025-03-26","2025-06-18","2025-11-25"].includes(p.protocolVersion)?p.protocolVersion:"2025-11-25",serverInfo:{name:early ? "Kite Early" : "River Voice Test",version:"1.0.0"},capabilities:{tools:{},resources:{}}};
    case "ping":return {};
    case "tools/list":return {tools};
    case "resources/list":return {resources:[resource]};
    case "resources/templates/list":return {resourceTemplates:[]};
    case "resources/read":if(p.uri===uri || (restore && /^ui:\/\/river\/(?:(?:main|voice)-[0-9a-f]{8}(?:-recording)?|inline-v1)\.html$/.test(p.uri)))return {contents:[{uri:p.uri,mimeType,text:embedded,_meta:resource._meta}]};break;
    case "tools/call":if(p.name===name && !Object.keys(p.arguments??{}).length)return result;break;
  }
}
mkdirSync("dist/grok-article",{recursive:true});
const log=(...data)=>appendFileSync("dist/grok-article/events.jsonl",JSON.stringify([new Date(),...data])+"\n",{mode:0o600});
const server=createServer(async(req,res)=>{
  const reject=(n=404)=>res.writeHead(n).end();
  res.setHeader("Cache-Control","no-store");
  res.setHeader("Referrer-Policy","no-referrer");
  res.setHeader("X-Content-Type-Options","nosniff");
  if(!req.url.startsWith(prefix))return reject();
  const path=req.url.slice(prefix.length);
  if (integrated && /^kokoro-local-[a-f0-9]{12}\.js$/.test(path) && req.method === "GET") {
    if (path !== enginePath.slice(1)) {
      log("engine", "stale");
      return reject();
    }
    log("engine", "served");
    res.writeHead(200,{"Content-Type":"text/javascript; charset=utf-8","Access-Control-Allow-Origin":"*"});
    return res.end(CHUNKS[enginePath]);
  }
  if(audio && path==="river.m4a" && ["HEAD","GET"].includes(req.method)){
    const range=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range||"");
    const start=range?Number(range[1]):0,end=range?.[2]?Math.min(Number(range[2]),audio.length-1):audio.length-1;
    if(start>end)return reject(416);
    res.writeHead(range?206:200,{"Content-Type":"audio/mp4","Accept-Ranges":"bytes","Content-Length":end-start+1,
      "Access-Control-Allow-Origin":"*",...(range?{"Content-Range":"bytes "+start+"-"+end+"/"+audio.length}:{})});
    return res.end(req.method==="HEAD"?undefined:audio.subarray(start,end+1));
  }
  if(req.method==="GET" && ["listen","player"].includes(path)){
    res.setHeader("Content-Type","text/html;charset=utf-8");
    return res.end(path==="listen"?listen:card("browser"));
  }
  if (diagnostics && path === "reports" && req.method === "POST") {
    try {
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 8192) return reject(413);
      }
      const origin = req.headers.origin ?? "";
      const response = await collect(new Request(root+"reports", {method:"POST",body,
        headers:{origin,"content-type":req.headers["content-type"] || ""}}),
        {APP_METRICS:"on", MCP_SESSION_KEY:secret, PROBE:"smoke"}, {waitUntil(){}}, true);
      log("ticket-source",resourceTickets.has(JSON.parse(body)?.ticket) ? "resource" : "result");
      log("diagnostics", /iPhone/.test(req.headers["user-agent"]), response.status,
        origin === "null" ? "opaque" : origin.startsWith("sand-mcp-app:") ? "sandbox" : origin ? "other" : "absent");
      if (response.ok) for (const e of JSON.parse(body).events)
        if (e?.client === "grok" && e.surface === "panel" && validEvent(e)) {
          // Keep only fixed categories and bounded measurements, never IDs or payloads.
          const stats = {};
          for (const key of ["device_class","cores","ram","gpu","worker","backend","execution","player",
            "compact","model_variant","ttfv_ms","fetch_ms","first_infer_ms","verify_ms","decode_ms","bytes_mb",
            "elapsed_ms","ms","load_ms","first_ms","compute_ms","generation_pct","load_pct","stalls","stall_ms",
            "rate_pct","position_s","jump_s","direction","audio_s","warm","cache","fallback","problem"])
            if (e[key] !== undefined) stats[key] = e[key];
          log("accepted", e.event, e.action, stats);
        }
      res.writeHead(response.status,Object.fromEntries(response.headers));
      return res.end();
    } catch { return reject(400); }
  }
  if (diagnostics && path !== "mcp") return reject();
  if(!["mcp","card","browser"].includes(path))return reject();
  res.setHeader("Access-Control-Allow-Origin","*");
  if(req.method==="OPTIONS")return res.writeHead(204,{"Access-Control-Allow-Methods":"POST, OPTIONS","Access-Control-Allow-Headers":"Content-Type, MCP-Protocol-Version, MCP-Session-Id, Accept"}).end();
  if(req.method!=="POST")return reject(405);
  try{
    let body="";
    for await(const chunk of req){body+=chunk;if(body.length>16384)return reject(413)}
    const message=JSON.parse(body);
    if(path!=="mcp"){
      const [state,seconds,count]=message;
      if(!["engine-loaded","engine-error","tap","hidden","visible","inline-open","inline-start","inline-made","inline-playing","inline-ended","inline-ready","inline-failed","inline-denied","policy","native","native-error","speech-reason","opened","waiting","ready","restricted","alternate","error","CPU","WebGPU","playing","end","recording","recorded-end","recorded-error","local-start","local-end","local-error"].includes(state)||![seconds,count].every(Number.isFinite))return reject(400);
      log(path,/iPhone/.test(req.headers["user-agent"]),state,seconds,count);
      return res.writeHead(204).end();
    }
    const {id,method,params}=message;
    if(id==null)return reject(202);
    if(!["string","number"].includes(typeof id))return reject(400);
    let data=rpc(method,params||{});
    if (diagnostics && method === "resources/read" && data?.contents) {
      const ticket = await ticketForCard();
      if (resourceTickets.size >= 64) resourceTickets.delete(resourceTickets.values().next().value);
      resourceTickets.add(ticket);
      data.contents[0].text = embedded.replace("<head>", '<head><meta name="td-panel-ticket" content="'+ticket+'">');
    }
    if (diagnostics && data === result) data = {...result,_meta:{...meta,
      "tooldrawer/call":randomUUID(),"tooldrawer/report":await ticketForCard()}};
    if(data)log("mcp",method);
    res.setHeader("Content-Type","application/json");
    res.end(JSON.stringify({jsonrpc:"2.0",id,...(data?{result:data}:{error:{code:-32601,message:"Only the fixed river article is available"}})}));
  }catch{return reject(400)}
});
server.listen(19526,"127.0.0.1",()=>{
  const expires=new Date(expiry);
  if(!restore)writeFileSync(link,root,{mode:0o600});
  console.log(root+"mcp",expires.toISOString());
  const tunnel=shared && spawn("tailscale",["funnel","--https="+port,"http://127.0.0.1:19526"],{stdio:"inherit",detached:true});
  function stop(){
    server.close();
    server.closeAllConnections();
    // macOS may launch Tailscale through a shell wrapper. Stop both.
    if(tunnel && tunnel.exitCode===null) {
      try { process.kill(-tunnel.pid,"SIGINT"); } catch(e) { if(e.code!=="ESRCH") throw e; }
    }
  }
  if(tunnel)tunnel.on("exit",()=>{server.close();process.exitCode=1});
  process.once("SIGINT",stop);process.once("SIGTERM",stop);setTimeout(stop,expiry-Date.now()).unref();
});
