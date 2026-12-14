import {chromium} from "playwright";
import assert from "node:assert/strict";
const browser=await chromium.launch({channel:"chrome",args:["--mute-audio"]});
try {
  const p=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  await p.addInitScript(()=>{
    window.starts=[];
    const start=AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start=function(when,offset=0,...args){
      if(this.buffer.sampleRate===24000 && this.buffer.duration>.25)
        starts.push({when,end:when+this.buffer.duration-offset,now:this.context.currentTime});
      return start.call(this,when,offset,...args);
    };
    window.Worker=class extends Worker {
      constructor(...args){
        super(...args);
        this.addEventListener("message",({data})=>{
          if(data.ready)window.warm=true;
          if(data.part)(window.lines??=[]).push([data.line,data.part.audio.byteLength]);
        });
      }
    };
  });
  await p.goto(process.argv[2]||"http://localhost:9289/keys");
  const tap=s=>p.locator(s).tap();
  await tap("#play");
  await p.waitForSelector("#reader .current");
  await tap("#play");
  const track=await p.locator("#track").boundingBox();
  const x=f=>track.x+track.width*f,y=track.y+track.height-7;
  await p.touchscreen.tap(x(.72),y);
  const fraction=()=>p.locator("canvas").evaluate(el=>Number(el.getAttribute("aria-valuenow")));
  assert(await fraction()>68);
  const previous=await p.locator(".current").innerText();
  await p.mouse.move(x(.7),y);
  await p.mouse.down();
  await p.mouse.move(x(.2),track.y-8,{steps:6});
  await p.mouse.up();
  assert(await fraction()<25);
  assert.notEqual(await p.locator(".current").innerText(),previous);
  assert(await p.locator("audio").evaluate(a=>a.paused));
  await tap("#edit"); await p.locator("textarea").waitFor({state:"visible",timeout:2200});
  const text=`We started early this morning. A winding footpath continued through the evergreens to a peaceful clearing by the river. We brought a woven basket of apples and a blanket for the afternoon. On the far side of the water a family had gathered to watch the fishing boats come home. Children hurried alongside us with paper flags and a playful retriever chased them over the bridge. By noon the sun was high enough to warm the cobblestones along the bank. I took a photograph of the lighthouse and sent it to my sister. She called me back to ask about the traditional bakery near the station. We arranged to meet there tomorrow for coffee and fresh croissants before we caught the train home together late that evening.`.split(" ").slice(0,127).join(" ");
  assert.equal(text.split(" ").length,127);
  await p.locator("textarea").fill(text);
  assert.equal(await p.locator("textarea").inputValue(),text);
  await p.waitForFunction(()=>window.warm,null,{timeout:120000});
  const start=Date.now();
  await tap("#play");
  await p.waitForFunction(()=>window.lines?.length>=1,null,{timeout:120000});
  await p.screenshot({path:"dist/reading-progress.png"});
  await p.waitForFunction(()=>starts.length>0,null,{timeout:210000});
  console.log("Playback",Date.now()-start,await p.evaluate(()=>lines.length));
  await p.waitForFunction(()=>document.querySelector("#save").href.startsWith("blob:"),null,{timeout:200000});
  const [lines,size]=await p.evaluate(async()=>[window.lines,(await (await fetch(document.querySelector("#save").href)).blob()).size]);
  console.log("Complete",Date.now()-start,size);
  assert.equal(lines.map(([s])=>s).join(" "),text);
  assert.equal(lines.reduce((n,[,bytes])=>n+bytes,44),size);
  await p.waitForFunction(()=>document.querySelector("#play").textContent.includes("Replay"),null,{timeout:110000});
  const scheduled=await p.evaluate(()=>starts);
  console.log("Scheduled",scheduled);
  assert.equal(scheduled.length,lines.length);
  scheduled.forEach(({when,now},i)=>{
    assert(when>=now-.002);
    if(i)assert(Math.abs(when-scheduled[i-1].end)<.0001);
  });
  await p.touchscreen.tap(x(.82),y);
  assert(await fraction()>80);
  await tap("#play");
  await p.waitForFunction(()=>document.querySelector("#play").textContent.includes("Pause"));
  await p.touchscreen.tap(x(.4),y);
  await p.waitForFunction(()=>Number(document.querySelector("canvas").getAttribute("aria-valuenow"))<45,null,{timeout:2000});
  assert(await fraction()>34);
  assert.deepEqual(errors,[]);
}finally{await browser.close()}
