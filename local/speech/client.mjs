import {Client} from "@modelcontextprotocol/sdk/client/index.js";
import {StdioClientTransport} from "@modelcontextprotocol/sdk/client/stdio.js";
import {fileURLToPath} from "node:url";

export async function connect(){
  const client=new Client({name:"ToolDrawer local review",version:"0.1.0"});
  const transport=new StdioClientTransport({
    command:process.execPath,args:[fileURLToPath(new URL("server.mjs",import.meta.url))],
    env:process.env.TD_SPEECH_DIR?{TD_SPEECH_DIR:process.env.TD_SPEECH_DIR}:{}
  });
  await client.connect(transport);
  return client;
}
export async function invoke(client,name,args,signal){
  const result=await client.callTool({name,arguments:args},undefined,{timeout:240000,signal});
  if(result.isError)throw Error(result.content[0].text);
  return result;
}
