import * as ort from "onnxruntime-node";
import {dictionary} from "cmu-pronouncing-dictionary";
import {createHash,randomUUID} from "node:crypto";
import {mkdir,readFile,writeFile,rename,rm} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {join} from "node:path";
import {phonemes,groups} from "../../src/tools/kokoro-js/english.js";
import {encodeWav} from "../../src/tools/encode-wav.js";
import {packVoice} from "../../src/tools/voice-pcm.js";
import manifest from "../../src/tools/model-files.json" with {type:"json"};

const files=manifest["Kokoro-82M-v1.0-ONNX"].files;
const cache=fileURLToPath(new URL("../../dist/qa-models/",import.meta.url));
const digest=data=>createHash("sha256").update(data).digest("hex");
async function asset(name) {
  const file=files[name];
  if(!file) throw Error("Unknown speech asset");
  const path=join(cache,file.sha256+".bin");
  const valid=data=>data?.length===file.bytes && digest(data)===file.sha256;
  let data=await readFile(path).catch(e=>{if(e.code!=="ENOENT") throw e});
  if(valid(data))return data;
  // Request only pinned model asset IDs. No script or recording leaves this process.
  const url="https://models.tooldrawer.app/v1/"+file.sha256+".bin";
  const signal=AbortSignal.timeout(90000);
  for(const target of file.gzip ? [url+".gz",url] : [url]){
    try {
      const response=await fetch(target,{signal});
      if(!response.ok) throw Error("Voice download failed. Check your connection and retry.");
      data=Buffer.from(await response.arrayBuffer());
      if(!valid(data))throw Error("Voice download incomplete. Try again.");
      break;
    } catch(error) {
      if(signal.aborted || target===url) throw error;
    }
  }
  await mkdir(cache,{recursive:true});
  const tmp=path+"."+randomUUID();
  try {
    await writeFile(tmp,data,{flag:"wx"});
    await rename(tmp,path);
  }finally{await rm(tmp,{force:true})}
  return data;
}
let model;
async function load(){
  const [bytes,tokens]=await Promise.all([asset("onnx/model_quantized.onnx"),asset("tokenizer.json")]);
  const session=await ort.InferenceSession.create(bytes,{intraOpNumThreads:4,logSeverityLevel:3});
  return {session,vocab:JSON.parse(tokens).model.vocab};
}
export async function speak({text,voice,speed},signal){
  signal?.throwIfAborted();
  model??=load().catch(e=>{model=null;throw e});
  const [{session,vocab},raw]=await Promise.all([model,asset("voices/"+voice+".bin")]);
  const style=new Float32Array(Uint8Array.from(raw).buffer);
  const lines=groups(phonemes(text,dictionary,voice.startsWith("b")),vocab);
  const chunks=[];
  for(const ids of lines){
    signal?.throwIfAborted();
    const offset=(ids.length-2)*256;
    const {waveform}=await session.run({
      input_ids:new ort.Tensor("int64",BigInt64Array.from(ids,BigInt),[1,ids.length]),
      style:new ort.Tensor("float32",style.subarray(offset,offset+256),[1,256]),
      speed:new ort.Tensor("float32",Float32Array.of(speed),[1])
    });
    // Keep occasional peaks above full scale from clipping during PCM conversion.
    const pcm=waveform.data;
    let peak=0;
    for(const sample of pcm)peak=Math.max(peak,Math.abs(sample));
    if(peak>.98)for(let i=0;i<pcm.length;i++)pcm[i]*=.98/peak;
    chunks.push(packVoice(pcm,24000).audio);
  }
  const wav=Buffer.from(await encodeWav(chunks,24000).arrayBuffer());
  return {wav,durationSec:(wav.length-44)/48000,sha256:digest(wav)};
}
