import {chromium,webkit} from "playwright";
import assert from "node:assert/strict";

for(const engine of [chromium,webkit]){
  const b=await engine.launch(engine===chromium?{channel:"chrome",args:["--mute-audio"]}:{});
  try{
    const p=await b.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    const errors=[];
    p.on("pageerror",e=>errors.push(e.message));
    await p.addInitScript(()=>{
      Object.defineProperty(navigator,"connection",{value:{saveData:true}});
      window.sounds=[];
      window.levels=[];
      const connect=AudioNode.prototype.connect;
      AudioNode.prototype.connect=function(...args){
        if(this instanceof GainNode)levels.push(this.gain.value);
        return connect.apply(this,args);
      };
      const start=AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start=function(...args){
        const pcm=this.buffer.getChannelData(0);
        sounds.push({rate:this.playbackRate.value,hz:this.buffer.sampleRate,
          peak:pcm.reduce((x,y)=>Math.max(x,Math.abs(y)),0),duration:this.buffer.duration});
        return start.apply(this,args);
      };
    });
    await p.goto(process.argv[2]||"http://localhost:9289/keys");
    const tap=s=>p.locator(s).tap();
    await tap("textarea");await tap("textarea");
    await p.keyboard.press("ArrowRight");
    await p.waitForTimeout(180);
    assert.equal(await p.evaluate(()=>sounds.length),0,"cursor placement is silent");
    const durations=()=>p.evaluate(()=>sounds.map(s=>Math.round(s.duration*1000)));
    await tap("#done");
    assert.deepEqual(await durations(),[108]);
    await tap("#choose");
    assert.equal(await p.locator(".sheet-title small").count(),0);
    await p.locator(".hear").first().tap();
    await p.waitForSelector(".previewing .sample-wave");
    await p.locator(".hear").nth(1).tap();
    await p.waitForSelector(".item:nth-child(2).previewing");
    assert.equal(await p.locator(".previewing").count(),1);
    if(process.env.SHOTS)await p.screenshot({path:process.env.SHOTS+"/"+engine.name()+"-picker.png"});
    await p.locator(".hear").nth(1).tap();
    assert.equal(await p.locator(".previewing").count(),0);
    await p.locator(".pick").first().tap();
    assert.deepEqual(await durations(),[108,95,35,35,45,135]);
    await tap("#choose");await p.waitForTimeout(170);
    await tap("#close");await p.waitForTimeout(170);
    assert.deepEqual((await durations()).slice(-2),[95,78]);
    await tap("#play");
    await p.waitForFunction(()=>document.querySelector("audio").currentTime>.45);
    await tap("#play");
    await p.waitForTimeout(165);
    assert.deepEqual((await durations()).slice(-4),[200,100,200,100]);
    await p.evaluate(()=>document.querySelector("#save").addEventListener("click",e=>e.preventDefault()));
    await tap(".wav");await p.waitForTimeout(175);
    assert.deepEqual((await durations()).slice(-2),[200,100]);
    const levels=await p.evaluate(()=>window.levels);
    assert(levels.length>=6 && levels.slice(-6).every(v=>Math.abs(v-.85*10**(-2/20))<.0001));
    const rect=await p.locator("#track").boundingBox();
    const move=x=>p.mouse.move(rect.x+x,rect.y+40);
    await move(70);await p.mouse.down();
    const sweep=async (from,step)=>{
      for(let i=1;i<=9;i++){await p.waitForTimeout(29);await move(from+step*i)}
    };
    await sweep(70,3);await sweep(97,16);await sweep(241,-16);
    await p.mouse.up();
    const sounds=await p.evaluate(()=>window.sounds);

    const grains=sounds.filter(s=>s.hz===24000 && s.peak>0);
    assert(grains.length>10);
    assert(Math.max(...grains.map(g=>g.rate))>Math.min(...grains.map(g=>g.rate))*2);
    assert(await p.locator("audio").evaluate(a=>a.paused));
    const directions=await p.evaluate(async()=>{
      const {Scrubber}=await import("/feedback.js");
      const test=new Scrubber(),order=[];
      test.begin(1,0);
      for(const [time,stamp] of [[1.1,50],[1,100]]){
        const reads=[];
        test.move(time,stamp,i=>{reads.push(i);return 0});
        order.push(Math.sign(reads.at(-1)-reads[0]));
      }
      return order;
    });
    assert.deepEqual(directions,[1,-1]);
    const peaks=await p.evaluate(async()=>{
      const {Scrubber}=await import("/feedback.js");
      return [false,true].map(playing=>{
        const scrub=new Scrubber();
        scrub.begin(1,0,playing);scrub.move(1.05,50,()=>1);
        return sounds.at(-1).peak;
      });
    });
    assert(Math.abs(peaks[0]-.5)<.001 && Math.abs(peaks[1]-.63)<.001);
    await tap("#choose");
    await p.locator(".hear").first().tap();
    await p.waitForSelector(".previewing");
    await p.waitForSelector(".previewing",{state:"detached",timeout:6000});
    await tap("#close");
    await tap("#sound");await p.waitForTimeout(220);
    assert.equal((await durations()).at(-1),380);
    const n=await p.evaluate(()=>sounds.length);
    await p.mouse.down();await sweep(97,8);await p.mouse.up();
    assert.equal(await p.evaluate(()=>sounds.length),n);
    assert.deepEqual(errors,[]);
    console.log(engine.name(),grains.length,"audible windows, rate, direction, mute and pause passed");
  }finally{await b.close()}
}
