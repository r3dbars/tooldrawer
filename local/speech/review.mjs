// Private development fixture. Only the two speech operations are reachable.
// Inline the exact ui:// resource served by stdio. No hosted inference or chat.
import {createServer} from "node:http";
import {createServer as secure} from "node:https";
import {readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {connect,invoke} from "./client.mjs";
import {randomUUID} from "node:crypto";

process.env.TD_SPEECH_DIR??=fileURLToPath(new URL("../../dist/speech-review/",import.meta.url));
const client=await connect();
const resource=await client.readResource({uri:"ui://tooldrawer/speech.html"});
const token=randomUUID();
const html=readFileSync(new URL("review.html",import.meta.url),"utf8").replace("TOKEN",token);
const text="The last train pulled away just as the sun came up. For the first time in years, I had nowhere to be.";
const first=await invoke(client,"text_to_speech",{text,voice:"warm female"});
const second=await invoke(client,"text_to_speech",{takeId:first.structuredContent.takeId,voice:"british female",speed:1.15});
const examples=[first,second].map(x=>x.structuredContent);
console.log(JSON.stringify(examples));
const {TLS_HOST,TLS_CERT,TLS_KEY,PRIVATE_IP,PHONE_IP}=process.env;
let active=0;
function serve(origin,ips){
  return async(req,res)=>{
    res.setHeader("Cache-Control","no-store");
    res.setHeader("Referrer-Policy","no-referrer");
    res.setHeader("X-Frame-Options","SAMEORIGIN");
    const send=(code,body,type="text/plain")=>{res.writeHead(code,{"Content-Type":type+"; charset=utf-8"});res.end(body)};
    if(!ips.includes(req.socket.remoteAddress)||req.headers.host!==new URL(origin).host)return send(403,"Forbidden");
    if(req.method==="GET" && req.url==="/")return send(200,html,"text/html");
    if(req.headers["x-preview"]!==token)return send(403,"Forbidden");
    if(req.method==="GET" && req.url==="/init")return send(200,JSON.stringify({html:resource.contents[0].text,ids:examples.map(t=>t.takeId)}),"application/json");
    if(req.method!=="POST"||req.headers.origin!==origin||req.url!=="/call")return send(403,"Forbidden");
    if(active>=3)return send(429,"Wait for the previous take.");
    active++;
    const controller=new AbortController();
    res.once("close",()=>{if(!res.writableEnded)controller.abort()});
    try{
      let body="";
      req.setEncoding("utf8");
      for await(const part of req){body+=part;if(body.length>12000)return send(413,"Text too long");}
      const {name,arguments:args}=JSON.parse(body);
      if(!["text_to_speech","open_speech"].includes(name))return send(404,"Unknown action");
      const result=await invoke(client,name,args,controller.signal);
      if(name==="text_to_speech"){
        delete result.structuredContent.path;
        result.content=[{type:"text",text:"Audio ready"}];
      }
      send(200,JSON.stringify(result),"application/json");
    }catch{send(400,"Could not make this take. Check the text and try again.")}
    finally{active--}
  };
}
const servers=[createServer(serve("http://127.0.0.1:9361",["127.0.0.1"])).listen(9361,"127.0.0.1")];
if(TLS_HOST&&PRIVATE_IP&&PHONE_IP&&TLS_CERT&&TLS_KEY){
  servers.push(secure({key:readFileSync(TLS_KEY),cert:readFileSync(TLS_CERT)},
    serve("https://"+TLS_HOST+":9362",[PRIVATE_IP,PHONE_IP])).listen(9362,PRIVATE_IP));
}
const ttl=6*3600*1000;
setTimeout(async()=>{for(const server of servers)server.close();await client.close()},ttl);
console.log("Review ready until",new Date(Date.now()+ttl).toString());
