// Run after starting review.mjs. Exercise a sandboxed app, including native rendering.
import {chromium,webkit} from "playwright";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createHash} from "node:crypto";

for(const engine of [chromium,webkit]){
  const browser=await engine.launch(engine===chromium?{channel:"chrome",args:["--mute-audio"]}:{});
  try{
    const p=await browser.newPage({viewport:{width:390,height:844},colorScheme:engine===chromium?"dark":"light",isMobile:true,hasTouch:true});
    const errors=[],hashes=[];
    p.on("pageerror",e=>{errors.push(e.message);console.log(e.message.slice(0,250))});
    p.on("console",e=>{if(e.type()==="error")console.log(e.text().slice(0,180))});
    p.on("response",async response=>{
      if(response.url().endsWith("/call")&&response.ok()){
        const r=await response.json();
        if(r.structuredContent.sha256)hashes.push(r.structuredContent.sha256);
      }
    });
    await p.goto(process.argv[2]||"http://127.0.0.1:9361/");
    const a=p.frameLocator("iframe");
    const tap=s=>a.locator(s).tap({timeout:4500});
    const ready=()=>a.locator(".wav:enabled").waitFor({timeout:25000});
    await ready();
    assert.equal(await a.locator("html").getAttribute("data-theme"), engine===chromium?"dark":"light");
    assert.equal(await a.locator("#sound svg").isVisible(),true);
    assert.match(await a.locator("#choose").innerText(),/Heart/);
    const initial=await a.locator("textarea").inputValue();
    await tap("#play");
    await a.locator("#reader:visible").waitFor({timeout:3500});
    await p.waitForTimeout(650);
    assert(await a.locator("audio").evaluate(el=>el.currentTime>0));
    if(process.env.SHOTS)await p.screenshot({path:process.env.SHOTS+"/"+engine.name()+"-speech.png"});
    await p.locator("nav button").last().tap();
    await a.getByText("Emma",{exact:true}).first().waitFor({timeout:4500});
    await ready();
    assert.equal(await a.locator("textarea").inputValue(),initial);
    await tap("#choose");
    await a.locator(".hear").first().tap();
    await a.locator(".previewing").waitFor({timeout:3000});
    await a.locator(".pick").filter({hasText:"Bella"}).tap();
    await a.locator("textarea").fill("Our voice test is working.");
    await tap("#play");await ready();
    await tap(".speed");
    assert.equal(await a.locator("audio").evaluate(el=>el.playbackRate),1.25);
    const download=p.waitForEvent("download",{timeout:8000});
    await tap(".wav");
    const wav=await readFile(await (await download).path());
    assert.equal(wav.toString("ascii",0,4),"RIFF");
    assert.equal(createHash("sha256").update(wav).digest("hex"),hashes.at(-1));
    assert.deepEqual(errors,[]);
    console.log(engine.name(),"Playback, original and revised takes, edited Bella speech, speed and exact WAV download passed");
  }finally{await browser.close()}
}
