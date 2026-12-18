// Keep downloads alive across narrator changes without loading three ONNX
// sessions into phone memory. Only immutable public files reach storage.
import { kittenAssets } from "./models.mjs";
import files from "./model-files.json" with {type:"json"};
import { sha256 } from "./sha2.js";

const manifest=files["Kokoro-82M-v1.0-ONNX"].files;
const mirror=file=>"https://models.tooldrawer.app/v1/"+file.sha256+".bin";
const kokoro = Object.entries(manifest)
  .filter(([name]) => name !== "onnx/model.onnx")
  .map(([,file]) => [mirror(file),file.sha256]);
const assets = new Map([...kittenAssets(true), ...kittenAssets(false), ...kokoro]);
const transfers = new Map();
const models = new Map([
  [mirror(manifest["onnx/model_quantized.onnx"]), "kokoro"],
  [kittenAssets(true)[0][0], "kitten08"],
  [kittenAssets(false)[0][0], "kitten"]
]);
async function readWeights(response,id) {
  const size = Number(response.headers.get("content-length"));
  if (!id || !response.body || !size || size > 100_000_000 || response.headers.has("content-encoding")) return response.arrayBuffer();
  const bytes = new Uint8Array(size);
  const reader = response.body.getReader();
  let offset = 0, last = -1;
  while(true){
    const {value,done} = await reader.read();
    if(done) break;
    bytes.set(value,offset);
    offset += value.length;
    const percent = Math.min(99,Math.floor(offset*100/size));
    if(percent!==last) postMessage({id,percent:last=percent});
  }
  if(offset!==size) throw Error("Incomplete voice file");
  return bytes.buffer;
}
const db = new Promise((resolve,reject)=>{
  const open=indexedDB.open("voice-preview-weights",1);
  open.onupgradeneeded=()=>open.result.createObjectStore("files");
  open.onsuccess=()=>resolve(open.result);
  open.onerror=open.onblocked=()=>reject();
}).catch(()=>null);

async function getFile(url){
  const storage=await db;
  const cached=storage && await new Promise((resolve,reject)=>{
    const req=storage.transaction("files").objectStore("files").get(url);
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
  }).catch(()=>null);
  // The inference loaders recheck every asset, including prior cache entries.
  if(cached instanceof Blob) return cached;
  let bytes=cached;
  const valid=async data=>Array.from(await sha256(new Uint8Array(data)),b=>b.toString(16).padStart(2,"0")).join("")===assets.get(url);
  if(!bytes || !await valid(bytes)){
    if(models.has(url))postMessage({id:models.get(url),percent:0});
    const response=await fetch(url,{credentials:"omit",signal:AbortSignal.timeout(110000)});
    if(response.status!==200)throw Error("Voice file unavailable");
    bytes=await readWeights(response,models.get(url));
    if(!await valid(bytes))throw Error("Incomplete voice file");
  }
  const blob=new Blob([bytes]);
  try { storage?.transaction("files","readwrite").objectStore("files").put(blob,url); }
  catch {} // Private browsing may only allow in-memory playback.
  return blob;
}

function download(url){
  if(!transfers.has(url)) transfers.set(url,getFile(url).then(file=>{
    if(models.has(url)) postMessage({id:models.get(url),percent:100});
    return file;
  }).catch(error=>{
    if(models.has(url))postMessage({id:models.get(url),percent:-1});
    transfers.delete(url);
    throw error;
  }));
  return transfers.get(url);
}
self.onmessage=({data,ports})=>{
  if(data.preload){
    // Start the three largest files before supporting metadata and styles.
    const weights=[...assets.keys()].filter(url=>url.endsWith(".onnx"));
    weights.unshift(mirror(manifest["onnx/model_quantized.onnx"]));
    for(const url of new Set([...weights,...assets.keys()]))download(url).catch(()=>{});
  }
  if(data.connect)ports[0].onmessage=async ({data:url,ports:[reply]})=>{
    if(!assets.has(url))return reply.postMessage(null);
    try {reply.postMessage(await download(url))} catch {reply.postMessage(null)}
  };
};
