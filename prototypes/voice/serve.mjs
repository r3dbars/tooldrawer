// Run with bun prototypes/voice/serve.mjs. No uploads or inference on the server.
import { createServer } from "node:http";
import { createServer as createSecureServer } from "node:https";
import { readFileSync } from "node:fs";
import { toolWordmark } from "../../src/brand.js";
const port = 9289;
const hosts = ["127.0.0.1"];
if (process.env.PRIVATE_IP && process.env.PHONE_IP) hosts.push(process.env.PRIVATE_IP);
const paths = new Map([
  ["downloads.mjs", "prototypes/voice/downloads.mjs"],
  ["", "prototypes/voice/index.html"], ["picker.js", "prototypes/voice/picker.js"],
  ["worker.mjs", "prototypes/voice/worker.mjs"], ["models.mjs", "scripts/bench/models.mjs"],
  ["inter.woff2", "public/fonts/inter.woff2"], ["app.webp", "public/art/voice.webp"],
]);
for (const name of ["delivery.js", "kitten.js", "encode-wav.js", "voice-pcm.js", "model-files.json"])
  paths.set(name, "src/tools/" + name);
for (const name of ["heart","bella","nova","sky","michael","adam","emma","george","luna","jasper","rosie","bruno"]){
  paths.set(name+".mp3", (["luna","jasper","rosie","bruno"].includes(name) ? "prototypes/voice/" : "public/examples/voices/")+name+".mp3");
  for (const kind of ["name","intro"]){
    const path="clips/"+name+"-"+kind+".mp3";
    paths.set(path,"prototypes/voice/"+path);
  }
}
for (const name of ["tape-keys.js","tape-keys.css","sfx.js"]) paths.set(name, "src/ui/"+name);
paths.set("keys","prototypes/voice/index.html");
paths.set("keys.js","prototypes/voice/keys.js");
paths.set("stream.mjs","prototypes/voice/stream.mjs");
paths.set("feedback.js","prototypes/voice/feedback.js");
paths.set("keys.css","prototypes/voice/keys.css");
const sha = await Bun.build({ entrypoints: ["prototypes/voice/sha2.js"], minify:true, target:"browser" });
const hashModule = Buffer.from(await sha.outputs[0].arrayBuffer());
const mime = {css:"text/css",html:"text/html; charset=utf-8",js:"text/javascript",mjs:"text/javascript",json:"application/json",mp3:"audio/mpeg",woff2:"font/woff2",webp:"image/webp"};
function handler(host,authority){
  return (req,res)=>{
  if (![host, process.env.PHONE_IP].includes(req.socket.remoteAddress) ||
      !authority.includes(req.headers.host) ||
      !["GET","HEAD"].includes(req.method)) return res.writeHead(403).end();
  const key = req.url.slice(1).split("?")[0];
  const file = paths.get(key);
  if (!file && key !== "sha2.js") return res.writeHead(404).end();
  try {
    const bytes = file?.endsWith("index.html") ? Buffer.from(readFileSync(file,"utf8")
      .replace("<!--wordmark-->", () => toolWordmark)
      .replace("<!--keys-->", key==="keys" ? '<link rel="stylesheet" href="/tape-keys.css"><link rel="stylesheet" href="/keys.css"><script type="module" src="/keys.js"></script>' : ""))
      : file ? readFileSync(file) : hashModule;
    const range = req.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
    const start = range ? +range[1] : 0, end = range?.[2] ? Math.min(+range[2],bytes.length-1) : bytes.length-1;
    if (start>end) return res.writeHead(416).end();
    res.writeHead(range ? 206 : 200, {"content-type":mime[(file||key).split(".").pop()],
      "cache-control":"no-cache","referrer-policy":"no-referrer","accept-ranges":"bytes","content-length":end-start+1,
      ...(range?{"content-range":"bytes "+start+"-"+end+"/"+bytes.length}:{})});
    res.end(bytes.subarray(start,end+1));
  } catch { res.writeHead(404).end(); }
  };
}
const servers=hosts.map(host=>createServer(handler(host,host==="127.0.0.1" ?
  [host+":"+port,"localhost:"+port] : [host+":"+port])).listen(port,host));
const {TLS_HOST,TLS_CERT,TLS_KEY,PRIVATE_IP,PHONE_IP}=process.env;
if(TLS_HOST && TLS_CERT && TLS_KEY && PRIVATE_IP && PHONE_IP){
  servers.push(createSecureServer({cert:readFileSync(TLS_CERT),key:readFileSync(TLS_KEY)},
    handler(PRIVATE_IP,[TLS_HOST+":9290"])).listen(9290,PRIVATE_IP));
}
const duration=6*3600000;
setTimeout(()=>servers.forEach(server=>server.close()),duration);
console.log("Private preview expires",new Date(Date.now()+duration).toString());
