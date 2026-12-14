import { load } from "./models.mjs";
import { packVoice } from "./voice-pcm.js";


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
// Start with a short phrase, then favor sentence boundaries for prosody.
function phrases(text){
  const lines=[];
  let line="";
  for(const word of text.split(/\s+/u)){
    const max=lines.length?145:58;
    if(line && line.length+1+word.length>max){lines.push(line);line=""}
    // Split unusually long tokens without dropping Unicode characters.
    const chars=Array.from(word);
    for(let i=0;i<chars.length;i+=145){
      if(i){lines.push(line);line=""}
      line+=(line?" ":"")+chars.slice(i,i+145).join("");
    }
    if(/[.!?][”"’)]?$/.test(word) || (!lines.length && line.length>22 && /[,;:]$/.test(word))){
      lines.push(line);line="";
    }
  }
  if(line)lines.push(line);
  return lines;
}
const recent=new Map();
let loading;
self.onmessage = async ({data:{id,voice,text,job},ports}) => {
  downloads ??= ports[0];
  try {
    const infer = await (loading ??= prepare(id));
    if (!text) return postMessage({ready:true});
    const lines=phrases(text);
    postMessage({job,total:lines.length,units:lines.map(line=>line.length+8)});
    for(const [index,line] of lines.entries()){
      const key=voice+" "+line;
      const start=performance.now();
      let part=recent.get(key);
      const cached=!!part;
      if(!part){
        part=packVoice(await infer(line,voice),24000);
        if(recent.size>=16)recent.delete(recent.keys().next().value);
        recent.set(key,part);
      }
      postMessage({job,index,total:lines.length,line,part,cached,render:(performance.now()-start)/1000});
    }
  } catch(error) {
    console.error(error.message);
    postMessage({error:true,job});
  }
};
