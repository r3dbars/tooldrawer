import {McpServer,ResourceTemplate} from "@modelcontextprotocol/sdk/server/mcp.js";
import {StdioServerTransport} from "@modelcontextprotocol/sdk/server/stdio.js";
import {z} from "zod";
import {mkdir,writeFile,readFile} from "node:fs/promises";
import {homedir} from "node:os";
import {basename,join,resolve} from "node:path";
import {createHash,randomUUID} from "node:crypto";
import {resolveVoice} from "./voices.mjs";
import {speak} from "./engine.mjs";

const server=new McpServer({name:"tooldrawer-speech",version:"0.1.0"});
const folder=resolve(process.env.TD_SPEECH_DIR || join(homedir(),"Downloads","ToolDrawer"));
const uri="ui://tooldrawer/speech.html";
const mimeType="text/html;profile=mcp-app";
const takes=new Map();
const id=z.string().uuid();
function lookup(key){
  const take=takes.get(key);
  if(!take)throw Error("Take unavailable in this session. Provide the script again.");
  return take;
}
async function verified(take){
  const bytes=await readFile(take.path);
  if(createHash("sha256").update(bytes).digest("hex")!==take.sha256)throw Error("The saved WAV changed.");
  return bytes;
}
async function audio(take){return (await verified(take)).toString("base64")}
server.registerResource("player",uri,{mimeType},async()=>{
  const {player}=await import("./player.mjs");
  return {contents:[{uri,mimeType,text:await player()}]};
});
server.registerResource("recording",new ResourceTemplate("speech://takes/{id}",{list:undefined}),
  {mimeType:"audio/wav"},async(url,{id})=>({contents:[{
    uri:url.href,mimeType:"audio/wav",blob:await audio(lookup(id))
  }]}));

const annotations={destructiveHint:false,openWorldHint:false};
const inputSchema=z.strictObject({
  text:z.string().trim().min(1).max(1800).optional().describe("English script. Omit when revising a take."),
  takeId:id.optional().describe("Earlier take in this session. Only specify what should change."),
  voice:z.string().trim().min(1).max(100).optional().describe("Heart (warm female), Bella (soft), Nova, Sky, Michael, Adam, Emma (British female), George (British male)."),
  speed:z.number().min(.75).max(1.5).optional().describe("Rate baked into the file. Default 1, slightly faster 1.12.")
});
let queue=Promise.resolve();
server.registerTool("text_to_speech",{
  title:"Text to Speech",inputSchema,annotations,
  description:"Generate an English WAV on this computer without opening a player. Choose Heart for a warm female voice. Return the finished file to the user. Reuse takeId for revisions. Only call open_speech if the user asks for a player."
},async(args,{signal})=>{
  const prev=args.takeId?lookup(args.takeId):null;
  const text=args.text??prev?.text;
  if(!text || !/[a-z0-9]/i.test(text))throw Error("Supply English text or a previous take ID.");
  if(/[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(text))throw Error("This version only supports English scripts.");
  const voice=resolveVoice(args.voice??prev?.voice);
  const speed=args.speed??prev?.speed??1;
  const request={text,voice,speed};
  // One inference at a time. A failed or cancelled job cannot poison the queue.
  const task=queue.then(async()=>{
    signal.throwIfAborted();
    // Only reuse a session take if its exported bytes are still intact.
    for(const take of takes.values()){
      if(take.text!==text || take.voice!==voice || take.speed!==speed)continue;
      let bytes;
      try{bytes=await verified(take)}catch{continue}
      signal.throwIfAborted();
      const {text:script,...result}=take;
      return reply(result,bytes.length);
    }
    const {wav,sha256,durationSec}=await speak(request,signal);
    signal.throwIfAborted();
    const takeId=randomUUID();
    const filename=voice.slice(3)+"-"+takeId+".wav";
    const path=join(folder,filename);
    await mkdir(folder,{recursive:true,mode:0o700});
    await writeFile(path,wav,{flag:"wx",mode:0o600});
    const resource="speech://takes/"+takeId;
    const result={takeId,voice,speed,durationSec,sha256,path,resource};
    takes.set(takeId,{...result,text});
    if(takes.size>32)takes.delete(takes.keys().next().value);
    return reply(result,wav.length);
  });
  queue=task.then(()=>{},()=>{});
  return task;
});
function reply(result,size){
  const {resource:uri,path}=result;
  return {structuredContent:result,content:[
    {type:"text",text:JSON.stringify(result)},
    {type:"resource_link",uri,name:basename(path),mimeType:"audio/wav",size}
  ]};
}
server.registerTool("open_speech",{
  title:"Review voiceover",inputSchema:{takeId:id},annotations:{...annotations,readOnlyHint:true},
  description:"Open an existing take in the interactive Text to Speech player. No new audio is generated.",
  _meta:{ui:{resourceUri:uri},"ui/resourceUri":uri}
},async({takeId})=>{
  const take=lookup(takeId);
  const {text,voice,speed}=take;
  return {structuredContent:{takeId,text,voice,speed},content:[{type:"text",text:"Ready to review."}],_meta:{audio:await audio(take)}};
});
await server.connect(new StdioServerTransport());
