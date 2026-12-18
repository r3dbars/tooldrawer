import { test } from "node:test";
import assert from "node:assert/strict";
import { Forecast, leadTime } from "./stream.mjs";

test("a single extra section cannot cover an arbitrarily long slow render",()=>{
  const remaining=Array.from({length:4},()=>({render:10,seconds:5}));
  // Five seconds ready. The last section arrives in 40 seconds, but would
  // start playing after only 20 seconds without an initial delay.
  assert.equal(leadTime(5,1,remaining),20);
  assert.equal(leadTime(5,1,remaining,6),14);
  assert.equal(leadTime(5,.8,remaining),15);
  assert.equal(leadTime(5,1.5,remaining).toFixed(2),"26.67");
});
test("early large section determines the deadline even if later sections are cheap",()=>{
  assert.equal(leadTime(4,1,[{render:9,seconds:12},{render:1,seconds:1}]),5);
});
test("fast rendering starts after one sample, cached sections do not distort estimates",()=>{
  const plan=new Forecast([50,50,50,50,50]);
  plan.record(5,0,true);
  assert(!plan.canStart(5,1,0));
  plan.record(5,1,false);
  assert(plan.canStart(10,1.5,0));
  assert.equal(plan.fraction,.4);
});
test("slow rendering waits longer at higher playback rates",()=>{
  const plan=new Forecast([50,50,50,50,50]);
  for(let n=0;n<3;n++)plan.record(5,10,false);
  assert(!plan.canStart(15,1,0));
  assert(plan.canStart(15,1,3));
  assert(!plan.canStart(15,1.5,3));
  assert(!plan.canStart(15,1,15));
});
