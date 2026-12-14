// Test a producer slower than playback without downloading model weights.
import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";

for (const engine of [chromium,webkit]) {
  const browser=await engine.launch(engine===chromium?{channel:"chrome",args:["--mute-audio"]}:{});
  try {
    const p=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    const errors=[];
    p.on("pageerror",e=>errors.push(e.message));
    await p.addInitScript(()=>{
      // Reproduce the extra system-voice offer on devices with English speech.
      Object.defineProperty(window,"speechSynthesis",{value:Object.assign(new EventTarget(),{
        getVoices:()=>[{name:"Samantha",lang:"en-US",localService:true}]
      })});
      window.starts=[];
      const start=AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start=function(time,offset=0){
        if(this.buffer.duration>.4)starts.push({time,end:time+this.buffer.duration-offset,now:this.context.currentTime});
        return start.apply(this,arguments);
      };
      window.Worker=class {
        timers=[];
        terminate(){this.timers.forEach(clearTimeout)}
        postMessage({id,text,job}){
          if(!id)return;
          const send=data=>this.onmessage({data});
          if(!text)return this.timers.push(setTimeout(()=>send({ready:true}),5));
          const lines=text.match(/[^.]+[.]/g).map(x=>x.trim());
          const total=lines.length;
          send({job,total,units:lines.map(()=>20)});
          lines.forEach((line,index)=>this.timers.push(setTimeout(()=>{
            const pcm=Int16Array.from({length:24000},(_,i)=>Math.sin(i*.044)*4000);
            const peaks=Float32Array.from({length:250},(_,i)=>Math.abs(Math.cos(i*.2))*.22);
            send({job,line,total,index,render:1.6,part:{audio:new Uint8Array(pcm.buffer),peaks}});
          },(index+1)*1600)));
        }
      };
    });
    await p.goto(process.argv[2]||"http://localhost:9289/keys");
    await p.locator("textarea").fill("The sun is out. We walked to the park. The grass was green. The sky was blue. Time to go back.");
    const fallback=p.getByText(/Listen now with/i);
    assert.equal(await fallback.count(),0);
    await p.locator("#play").tap();
    await p.evaluate(()=>speechSynthesis.dispatchEvent(new Event("voiceschanged")));
    assert.equal(await fallback.count(),0);
    await p.waitForFunction(()=>document.querySelector("#track").style.getPropertyValue("--filled")==="40%");
    assert.equal(await p.evaluate(()=>starts.length),0);
    await p.waitForFunction(()=>document.querySelector("#play").textContent.includes("Replay"),null,{timeout:17000});
    const stamps=await p.evaluate(()=>starts);
    assert.equal(stamps.length,5);
    stamps.forEach(({time,now},i)=>{
      assert(time>=now-.002);
      if(i)assert(Math.abs(time-stamps[i-1].end)<.0001);
    });
    assert(stamps[0].now<stamps[4].now,"playback began before the last buffer arrived");
    const rect=await p.locator("#track").boundingBox();
    await p.mouse.move(rect.x+rect.width*.45,rect.y+45);
    await p.mouse.down();
    await p.waitForFunction(()=>getComputedStyle(document.querySelector("#track"),"::after").width==="5px");
    await p.mouse.up();
    await p.locator(".speed").tap();
    await p.locator("#play").tap();
    await p.waitForFunction(()=>starts.length===8);
    const last=await p.evaluate(()=>starts.at(-1));
    assert(Math.abs(last.end-last.time-.8)<.001);
    assert.deepEqual(errors,[]);
    console.log(engine.name(),"continuous slow-producer playback, drag and speed passed");
  } finally {await browser.close()}
}
