import {App} from "@modelcontextprotocol/ext-apps";

const app=new App({name:"ToolDrawer Text to Speech",version:"0.1.0"},{});
let current,controller;
app.onhostcontextchanged=context=>{
  if(context.theme){globalThis.toolDrawerSpeech.theme=context.theme;document.documentElement.dataset.theme=context.theme}
};
function unpack(result){
  if(result.isError)throw Error(result.content[0]?.text || "Couldn't open the recording.");
  const take={...result.structuredContent,audio:result._meta?.audio};
  if(!take.audio)throw Error("This host didn't return the audio. Open the saved WAV on your computer.");
  return take;
}
globalThis.toolDrawerSpeech={
  samples:SPEECH_SAMPLES,
  connect(load){
    app.ontoolresult=result=>{
      try{
        const take=unpack(result);
        if(current?.takeId===take.takeId)return;
        load(take);
        current=take;
      }catch(error){document.querySelector("#note").textContent=error.message}
    };
    app.onteardown=async()=>{controller?.abort();return {}};
    return app.connect().then(()=>app.onhostcontextchanged(app.getHostContext() || {}));
  },
  async render({text,voice}){
    if(text.length>1800)throw Error("Use up to 1,800 characters for a local take.");
    if(current?.text===text && current.voice===voice)return current;
    const request=controller=new AbortController();
    const options={signal:request.signal,timeout:240000};
    const result=await app.callServerTool({name:"text_to_speech",arguments:{text,voice,speed:current?.speed??1}},options);
    if(result.isError)throw Error(result.content[0]?.text || "Try another voice.");
    const {takeId}=result.structuredContent;
    const take=unpack(await app.callServerTool({name:"open_speech",arguments:{takeId}},options));
    request.signal.throwIfAborted();
    controller=null;
    return current=take;
  },
  cancel(){controller?.abort()},
  canSave(){return !!app.getHostCapabilities()?.downloadFile},
  async save(filename){
    const resource={uri:"file:///"+filename,mimeType:"audio/wav",blob:current.audio};
    const result=await app.downloadFile({contents:[{type:"resource",resource}]});
    if(result.isError)throw Error("Save failed");
  }
};
