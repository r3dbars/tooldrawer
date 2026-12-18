import {build} from "esbuild";
import {readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {toolWordmark} from "../../src/brand.js";
import {voiceIds} from "./voices.mjs";

const file=path=>fileURLToPath(new URL(path,import.meta.url));
const read=path=>readFileSync(file(path),"utf8");
const data=(path,mime)=>"data:"+mime+";base64,"+readFileSync(file(path)).toString("base64");
const proto="../../prototypes/voice/";
let cached;
export async function player(){
  if(cached)return cached;
  const samples=Object.fromEntries(voiceIds.map(id=>[id,data(proto+"clips/"+id.slice(3)+"-name.mp3","audio/mpeg")]));
  const bundle=await build({
    absWorkingDir:file("."),bundle:true,write:false,format:"iife",minify:true,
    stdin:{resolveDir:file("."),contents:`import "./bridge.js";import "${proto}keys.js";import "${proto}picker.js";`},
    define:{SPEECH_SAMPLES:JSON.stringify(samples)},
    plugins:[{name:"shared-player",setup(b){
      b.onResolve({filter:/^\.\/(sfx|tape-keys)\.js$/},({path})=>({path:file("../../src/ui/"+path)}));
      b.onResolve({filter:/^\.\/encode-wav\.js$/},()=>({path:file("../../src/tools/encode-wav.js")}));
    }}]
  });
  const css=read("../../src/ui/tape-keys.css")+read(proto+"keys.css");
  cached=read(proto+"index.html")
    .replaceAll("/app.webp",data("../../public/art/voice.webp","image/webp"))
    .replace("/inter.woff2",data("../../public/fonts/inter.woff2","font/woff2"))
    .replace("<!--wordmark-->",()=>toolWordmark)
    .replace(/<!--keys-->.*?<\/script>/,()=>`<style>${css}</style><script>${bundle.outputFiles[0].text}</script>`);
  return cached;
}
