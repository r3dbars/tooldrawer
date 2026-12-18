import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
const browser=await chromium.launch({channel:"chrome",args:["--mute-audio"]});
try{
  const p=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const errors=[];
  const starts=[];
  const start=Date.now();
  const weights=["model_quantized.onnx","kitten_tts_nano_v0_8.onnx","kitten_tts_nano_v0_2.onnx"];
  const lock=JSON.parse(await fs.readFile("src/tools/model-files.json","utf8"));
  const hash=lock["Kokoro-82M-v1.0-ONNX"].files["onnx/"+weights[0]].sha256;
  p.on("request",r=>{
    const id=r.url().endsWith(hash+".bin") ? weights[0] : weights.slice(1).find(name=>r.url().endsWith(name));
    if(id)starts.push({id,ms:Date.now()-start});
  });
  p.on("pageerror",e=>errors.push(e.message));
  await p.addInitScript(()=>{
    const Native=Audio;
    window.Audio=class extends Native {constructor(...args){super(...args);window.sample=this}};
  });
  await p.goto(process.argv[2]||"http://127.0.0.1:9289/");
  const tap=s=>p.locator(s).tap({timeout:5000});
  for(let i=0;i<60 && starts.length<3;i++)await p.waitForTimeout(50);
  console.log("Before first tap",starts);
  assert.deepEqual(starts.map(x=>x.id).sort(),[...weights].sort());
  assert.equal(await p.locator("header svg.td-wordmark").count(),1);
  await tap("#play");
  await p.waitForFunction(()=>document.querySelector("audio").currentTime>.05);
  await p.screenshot({path:"dist/voice-home.png"});
  await tap("#choose");
  await p.waitForTimeout(260);
  await p.screenshot({path:"dist/voice-choices.png"});
  for(const b of await p.locator(".hear").all()){
    await b.tap();await p.waitForFunction(()=>sample.currentTime>.05,null,{timeout:4000});
    assert.equal(await p.evaluate(()=>sample.paused),false);
  }
  assert.equal(await p.locator(".hear").count(),12);
  await p.setViewportSize({width:320,height:640});
  assert(await p.evaluate(()=>document.querySelector("dialog").scrollWidth<=320));
  await p.setViewportSize({width:390,height:844});
  console.log("12 previews passed");
  await p.getByText("Luna",{exact:true}).tap();
  const draft=p.locator("textarea");
  await draft.tap();await draft.tap();
  await p.waitForFunction(()=>{const el=document.querySelector("textarea");return el.selectionStart===0 && el.selectionEnd===el.value.length},null,{timeout:2500});
  await p.keyboard.insertText("The train stopped by the lake.");
  assert.equal(await draft.inputValue(),"The train stopped by the lake.");
  await tap("#play");await tap("#choose");
  for(const name of ["Rosie","Jasper","Heart"]){
    await p.locator(".pick").filter({hasText:name}).tap();
    await tap("#play");
    await p.waitForFunction(()=>document.querySelector("audio").currentTime>0.05 || document.querySelector("#play").textContent.includes("Retry"),null,{timeout:130000});
    assert((await p.locator("#save").getAttribute("download"))?.endsWith(name+".wav"),await p.locator("#status").innerText());
    const [d]=await Promise.all([p.waitForEvent("download"),tap("#save")]);
    const data=await fs.readFile(await d.path());
    assert.equal(data.toString("ascii",0,4),"RIFF");
    assert(data.length>35000 && data.subarray(44).some(b=>b>32));
    console.log(name,data.length);
    await tap("#choose");
  }
  assert.equal(starts.length,3,"Voice switches should reuse in-flight requests");
  await p.reload();
  await p.locator("textarea").dblclick();
  await p.waitForTimeout(100);
  await p.keyboard.press("Backspace");
  assert.equal(await p.locator("textarea").inputValue(),"");
  // A second real take proves that a quiet network means a cache hit.
  await draft.fill("A second recording after opening the app again.");
  await tap("#play");
  await p.waitForFunction(()=>document.querySelector("#save").download==="ToolDrawer-Heart.wav" &&
    document.querySelector("audio").currentTime>.05,null,{timeout:60000});
  console.log("After reload",starts);
  assert.equal(starts.length,3,"Cached weights should survive a reload");
  assert.deepEqual(errors,[]);
} finally {await browser.close()}
