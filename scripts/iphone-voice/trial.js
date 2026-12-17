import { createEngine } from "./engine.js";
import { encodeWav } from "./encode-wav.js";
const el = id => document.getElementById(id);
const input = { text:"The red kite sailed over the dunes.", voice:"am_michael" };
const status = el("status"), run = el("run");
let id, submissions = 0;
const report = (step,...values) => fetch("./result", {method:"POST", keepalive:true,
  body:JSON.stringify({run:id,step,values})}).catch(()=>{});

// Count submissions inside the actual inference worker, independently of the requested backend.
const makeURL = URL.createObjectURL.bind(URL);
URL.createObjectURL = blob => {
  if (blob.type === "text/javascript") {
    blob = new Blob([`try {
      const submit = GPUQueue.prototype.submit;
      let count = 0;
      GPUQueue.prototype.submit = function(buffers) {
        const result = submit.call(this, buffers);
        count++;
        return result;
      };
      const send = self.postMessage.bind(self);
      self.postMessage = (data, ...rest) => send({...data, submissions:count}, ...rest);
    } catch {}\n`, blob], {type:blob.type});
  }
  return makeURL(blob);
};
const NativeWorker = window.Worker;
window.Worker = class extends NativeWorker {
  constructor(...args) {
    super(...args);
    this.addEventListener("message", e => { submissions = e.data.submissions || 0; });
  }
};

async function measure(gpu) {
  const row = el(gpu ? "gpu" : "cpu"), audio = el(gpu ? "b" : "a");
  const engine = createEngine("voice", {allowIPhoneGPU:gpu});
  submissions = 0;
  let stage = 0;
  try {
    if (gpu && !await engine.canAccelerate()) {
      row.value = "No eligible GPU adapter. Check Safari and Low Data Mode.";
      report("unavailable");
      return;
    }
    engine.setSmallModel(!gpu);
    const progress = event => {
      if (event.phase === "fallback") {
        report("fallback", stage);
        row.value = "GPU failed. Retrying on CPU…";
      } else if (event.phase === "download") row.value = "Loading " + Math.round(event.mb) + " MB";
    };
    const start = performance.now();
    row.value = "Starting model…";
    await engine.run({prepare:true},progress);
    const load = Math.round(performance.now()-start);
    let out, count = 0;
    const times = [];
    for (stage=1;stage<=2;stage++) {
      row.value = "Generating speech " + stage + " of 2…";
      const t = performance.now(), before = submissions;
      out = await engine.run(input,progress);
      count += Math.max(0, submissions-before);
      times.push(Math.round(performance.now()-t));
    }
    const samples = new Int16Array(out.audio.buffer, out.audio.byteOffset, out.audio.byteLength/2);
    let sum=0, clipped=0;
    for (const v of samples) { sum += v*v; if (Math.abs(v)>=32767) clipped++; }
    const seconds = samples.length/out.sampling_rate, rms = Math.sqrt(sum/samples.length)/32768;
    if (!(seconds>1 && seconds<10 && rms>0.001 && clipped/samples.length<0.001)) throw Error("audio");
    const verified = !gpu || (engine.backend==="WebGPU" && count>0);
    const label = verified ? engine.backend : engine.backend==="WASM" ? "CPU fallback" : "GPU unverified";
    row.value = label+" · "+times[1]+" ms warm · "+seconds.toFixed(1)+" s audio";
    audio.src = makeURL(encodeWav([out.audio],out.sampling_rate));
    audio.hidden = false;
    audio.onplaying = () => report("played", Number(gpu));
    audio.onended = () => report("finished", Number(gpu));
    report(!gpu?"cpu":verified?"gpu":"unverified",load,...times,count,seconds,rms,clipped);
    return verified ? times[1] : undefined;
  } catch {
    row.value = "Couldn’t finish " + (!stage ? "loading." : stage>2 ? "the audio check." : "speech generation.");
    report("failed",Number(gpu),stage);
  } finally { engine.clear(); }
}
run.disabled=false;
status.textContent="Ready to test";
run.onclick=async()=>{
  run.disabled=true;
  id=crypto.randomUUID().replaceAll("-","").slice(0,12);
  for(const a of document.querySelectorAll("audio")) {
    a.pause(); a.hidden=true;
    if(a.src) URL.revokeObjectURL(a.src);
    a.removeAttribute("src");
  }
  report("started");
  el("gpu").value="Waiting";
  status.textContent="Testing CPU first…";
  const cpu=await measure(false);
  status.textContent="Testing WebGPU…";
  const gpu=await measure(true);
  status.textContent=cpu && gpu ? (gpu<cpu ? "WebGPU" : "CPU")+" was faster on the second reading. Compare the recordings below." :
    "Test complete. Play any available recordings below.";
  run.textContent="Run again";
  run.disabled=false;
};
