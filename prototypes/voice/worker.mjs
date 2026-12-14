import { load } from "./models.mjs";
import { packVoice } from "./voice-pcm.js";
import { encodeWav } from "./encode-wav.js";

// HTTP on a private tailnet lacks Web Crypto. Keep the same integrity checks.
// Install the message handler synchronously, before any asynchronous import.
async function prepare(id) {
  if (!crypto.subtle) {
    const { sha256 } = await import("./sha2.js");
    Object.defineProperty(crypto, "subtle", {value:{async digest(name, bytes) {
      if (name !== "SHA-256") throw Error("Unsupported hash");
      return (await sha256(new Uint8Array(bytes))).buffer;
    }}});
  }
  return load(id);
}

// The download worker owns all network/cache work across voice changes.
let downloads;
const send = self.fetch.bind(self);
self.fetch = async (url,options) => {
  if (typeof url !== "string" || !/^https:\/\/(models\.tooldrawer\.app\/|huggingface\.co\/KittenML\/)/.test(url)) return send(url,options);
  const file=await new Promise(resolve=>{
    const {port1,port2}=new MessageChannel();
    const timer=setTimeout(()=>{port1.close();resolve(null)},115000);
    port1.onmessage=({data})=>{clearTimeout(timer);port1.close();resolve(data)};
    downloads.postMessage(url,[port2]);
  });
  if(!file)return send(url,options);
  return new Response(file,{headers:{"Content-Length":String(file.size)}});
};
let loading;
self.onmessage = async ({data:{id,voice,text,job},ports}) => {
  downloads ??= ports[0];
  try {
    const infer = await (loading ??= prepare(id));
    if (!text) return postMessage({ready:true});
    const chunks=[];
    for (const line of text.replace(/\s+/gu," ").match(/.{1,145}(?:\s+|$)|.{1,145}/gu) || []) {
      if (!line.trim()) continue;
      const samples=await infer(line.trim(),voice);
      chunks.push(packVoice(samples,24000).audio);
    }
    postMessage({job,blob:encodeWav(chunks,24000)});
  } catch(error) {
    console.error(error.message);
    postMessage({error:true,job});
  }
};
