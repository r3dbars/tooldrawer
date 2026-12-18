import { chromium } from "playwright";
import assert from "node:assert/strict";

const browser=await chromium.launch({channel:"chrome",args:["--mute-audio"]});
try {
  const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,"connection",{value:{saveData:true}});
    window.Audio=class extends Audio {constructor(...args){super(...args);window.sample=this}};
    window.effects=[];
    const original=AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start=function(...args){
      effects.push(this.buffer.duration);
      return original.apply(this,args);
    };
  });
  await page.goto(process.argv[2]||"http://localhost:9289/keys");
  const tap=s=>page.locator(s).tap();
  const sound=page.locator("#sound");
  assert.equal(await sound.getAttribute("aria-pressed"),"true");
  assert.equal((await sound.innerText()).trim(),"");
  assert.match(await page.locator("textarea").inputValue(),/^ToolDrawer/);
  assert.equal(await page.locator("select").count(),0);
  for(const rate of [1.25,1.5,0.8,1]){
    await tap(".speed");await page.waitForTimeout(160);
    assert.equal(await page.locator(".speed").innerText(),rate+"×");
    assert.equal(await page.locator("audio").evaluate(a=>a.playbackRate),rate);
  }
  assert.deepEqual(await page.evaluate(()=>effects.map(t=>Math.round(t*1000))),[200,100,200,100,200,100,200,100]);
  await tap("#sound");
  await page.reload();
  assert.equal(await sound.getAttribute("aria-pressed"),"false");
  await tap("#choose");
  const names=await page.locator(".pick strong").allTextContents();
  assert.equal(names.length,12);
  for(const [i,name] of names.entries()){
    const key=name.toLowerCase();
    await page.locator(".hear").nth(i).tap();
    await page.waitForFunction(key=>sample.src.endsWith(key+"-name.mp3")&&sample.currentTime>.05,key,{timeout:4500});
    assert.equal(await page.locator(".previewing strong").innerText(),name);
    await page.locator(".pick").nth(i).tap();
    await page.waitForSelector(".previewing",{state:"detached"});
    await tap("#play");
    await page.waitForFunction(key=>{
      const a=document.querySelector("audio");
      return a.src.endsWith(key+"-intro.mp3") && a.duration>5 && a.currentTime>.05;
    },key,{timeout:4500});
    console.log(name,"both clips playing");
    await tap("#choose");
  }
  assert.deepEqual(await page.evaluate(()=>effects),[]);
  assert.deepEqual(errors,[]);
}finally{await browser.close()}
