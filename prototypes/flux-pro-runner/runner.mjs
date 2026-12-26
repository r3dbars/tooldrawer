import { fixturePNG } from "./fixture.mjs";

const shapes = new Set(["512x512", "1024x1024", "1024x768", "768x1024", "1024x576", "576x1024"]);

// The only simulated dispatch boundary. No transport, queue history or cache.
function simulateHosted({ prompt, reference, width, height }, complete) {
  if (!prompt || (reference && !(reference instanceof Blob))) throw new Error("invalid_job");
  return setTimeout(complete, 0, { width, height });
}

// Keep model inspection, removal and every ordinary job on the existing worker.
// Select the route outside the payload, before constructing the worker.
export function imageWorker({ route = "local", local, requestConsent, simulateFailure = false }) {
  if (route === "local") return local();
  if (route !== "pro-simulation") throw new Error("unknown_route");

  let state = "new";
  let job;
  let timer;
  let dispatched = false;
  const life = new AbortController();
  const worker = {
    onmessage: null,
    postMessage,
    terminate: () => close(),
    get dispatched() { return dispatched; },
    get active() { return job !== undefined; },
  };

  function close(data) {
    if (state === "closed") return;
    state = "closed";
    clearTimeout(timer);
    job = timer = requestConsent = undefined;
    const receive = worker.onmessage;
    worker.onmessage = null;
    life.abort();
    if (data) receive?.({ data });
  }

  function fail(code, error) {
    close({ code, error });
  }

  function finish({ width, height }) {
    if (state !== "running") return;
    let blob;
    try {
      if (simulateFailure) throw new Error("simulation_failed");
      blob = fixturePNG(width, height);
    } catch {
      return fail("pro_failed", "The simulation failed. Try again.");
    }
    close({ blob, width, height, origin: "pro-simulation" });
  }

  function decide(answer) {
    if (state !== "waiting") return;
    if (answer !== true) return fail("declined", "Nothing was sent.");
    state = "running";
    timer = simulateHosted(job, finish);
    dispatched = true;
    worker.onmessage?.({ data: { status: "Simulating generation on ToolDrawer Pro…" } });
  }

  function postMessage(input) {
    if (state !== "new") throw new Error("worker_used");
    const { action, prompt, width, height, reference } = input ?? {};
    if (action !== "generate" || typeof prompt !== "string" || !prompt.trim() ||
        prompt.length > 1200 || !Number.isInteger(width) || !Number.isInteger(height) ||
        !shapes.has(width + "x" + height) ||
        (reference !== undefined && (!(reference instanceof Blob) || !reference.size ||
          reference.size > 32 * 1024 ** 2 || !["image/png", "image/jpeg", "image/webp"].includes(reference.type))))
      return fail("invalid_input", "Check the description, size and reference image.");

    // Snapshot the reviewed values. Strip File name and local model/cache flags.
    job = { prompt, width, height, reference: reference?.slice(0, reference.size, reference.type) };
    state = "waiting";
    const fields = reference ? "description, dimensions and reference image" : "description and dimensions";
    const notice = "Offline simulation. Nothing leaves this device and there is no charge. " +
      "ToolDrawer Pro would send your " + fields + " to ToolDrawer’s server for this image only. " +
      "The server would discard the input and result when the job ends. Simulate this job?";
    try {
      if (typeof requestConsent !== "function") return decide(false);
      const pending = requestConsent({ notice, width, height, signal: life.signal, decide });
      Promise.resolve(pending).catch(() => decide(false));
    } catch {
      if (state === "waiting") decide(false);
    }
  }
  return worker;
}
