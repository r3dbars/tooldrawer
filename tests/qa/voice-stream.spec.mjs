import { capture } from "./capture-metrics.mjs";
import {test,expect,download,wav} from "./fixture.mjs";

// Slow, deterministic sentence boundaries. Keep the real AudioContext,
// scheduling clock, player, WAV encoder and download path.
const reports = new WeakMap();
test.beforeEach(async ({page})=>{
  reports.set(page, await capture(page));
  await page.addInitScript(()=>{
    localStorage.setItem("td-sound","off");
    localStorage.setItem("td-metrics-v1","on");
    window.schedule=[];
    window.stops=0;
    const stop=AudioBufferSourceNode.prototype.stop;
    AudioBufferSourceNode.prototype.stop=function(...args){
      if(this.buffer.duration>=1) stops++;
      return stop.apply(this,args);
    };
    const start=AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start=function(at,...rest){
      if(this.buffer.duration>=1) schedule.push([at,this.buffer.duration,this.context.currentTime]);
      return start.call(this,at,...rest);
    };
    window.Worker=class extends Worker {
      constructor(url,options){
        if(options?.name==="ToolDrawer inference") url=URL.createObjectURL(new Blob([`
          postMessage({started:true});
          onmessage=({data:{input}})=>{
            if(input.prepare)return postMessage({result:{}});
            const pcm=Int16Array.from({length:48000},(_,i)=>Math.round(Math.sin(i/11)*14000));
            setTimeout(()=>postMessage({result:{audio:new Uint8Array(pcm.buffer),peaks:new Float32Array(500).fill(.3),sampling_rate:24000}}),300)
          }`],{type:"text/javascript"}));
        super(url,options);
      }
    };
  });
  await page.goto("/voice");
  await page.locator("#v-editBtn").click();
  await page.locator("#v-editor").fill("First line. Second line. Third line. Last line.");
  await page.locator("#v-editBtn").click();
  await page.locator("#v-playBtn").click();
  await expect(page.locator("#v-playBtn")).toHaveAccessibleName("Pause");
  await expect(page.locator("#v-wavBtn")).toBeDisabled();
});

test("@voice early playback queues contiguous PCM, exports every sentence and resumes in place",{tag:"@required"},async({page})=>{
  const play=page.locator("#v-playBtn");
  await expect(page.locator("#v-wavBtn")).toBeEnabled();
  const schedule=await page.evaluate(()=>window.schedule);
  expect(schedule).toHaveLength(4);
  for(const [i,[at,length,now]] of schedule.entries()){
    expect(length).toBe(2);
    expect(at).toBeCloseTo(schedule[0][0]+i*2,4);
    expect(at).toBeGreaterThan(now);
  }
  await play.click();
  const t=await page.evaluate(()=>player.currentTime);
  expect(t).toBeGreaterThan(.3);
  expect(t).toBeLessThan(3);
  await play.click();
  await page.waitForFunction(t=>player.currentTime>t+.1,t);
  expect(wav(await download(page,page.locator("#v-wavBtn"),/\.wav$/))).toBeCloseTo(8,2);
  expect(await page.evaluate(()=>window.schedule.length)).toBe(4);
});
test("@voice pause during generation survives completion",async({page})=>{
  const play=page.locator("#v-playBtn");
  await play.click();
  await expect(page.locator("#v-wavBtn")).toBeEnabled();
  await expect(play).toHaveAccessibleName("Play");
  expect(await page.evaluate(()=>player.paused)).toBe(true);
  await play.click();
  await page.waitForFunction(()=>!player.paused && player.currentTime>.15);
});
test("@voice cancelling a stream stops every scheduled sentence",async({page})=>{
  const progress = page.locator("#v-deckLeft .work-progress");
  await expect(progress).toHaveText(/^Preparing audio(25|50|75)%$/);
  await expect(progress.getByRole("progressbar")).toHaveAttribute("aria-valuenow", /^(25|50|75)$/);
  await expect(page.locator("#v-prog.show")).toHaveCount(0);
  await page.locator("#v-cancel").click();
  await expect(page.locator("#v-playBtn")).toHaveAccessibleName("Play");
  await expect(page.locator("#v-wave")).toHaveAttribute("aria-valuenow","0");
  await page.waitForTimeout(700);
  await expect(progress).toHaveCount(0);
  await expect.poll(() => reports.get(page).some(e => e.action === "cancelled")).toBe(true);
  const counts=await page.evaluate(()=>[window.schedule.length,window.stops]);
  expect(counts[0]).toBeGreaterThan(0);
  expect(counts[1]).toBe(counts[0]);
});

test("@voice early stream records clock advance even after pausing before completion", async({page})=>{
  await page.waitForFunction(()=>Number(document.querySelector("#v-wave").getAttribute("aria-valuenow")) > .05);
  await page.locator("#v-playBtn").click();
  await expect(page.locator("#v-wavBtn")).toBeDisabled();
  const events = reports.get(page);
  await expect.poll(()=>events.some(e=>e.event==="run_finished")).toBe(true);
  const starts = events.filter(e=>e.event==="playback" && e.action==="started");
  expect(starts).toHaveLength(1);
  expect(starts[0]).toMatchObject({player:"stream",run:events.find(e=>e.event==="run_started").run});
  expect(starts[0].ms).toBeGreaterThan(0);
});
