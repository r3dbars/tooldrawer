import { diagnosticSummary } from "../metrics.js";

// A percentage, not MB: the bytes counted here are unpacked, so their total is
// larger than the download size people were told. Never round a partial
// transfer up to 100%, or announce each network chunk as a live status.
export function modelProgress({ received, total, runtime }) {
  const title = received === total ? "Preparing model" : runtime ? "Loading engine" : "Downloading model";
  const fraction = received / total;
  return { title, text: Math.floor(100 * fraction) + "%", fraction };
}

export function showTransfer(host, transfer) {
  renderMeter(host, "model-progress", modelProgress(transfer));
}

function renderMeter(host, kind, { title, text, fraction, estimated }) {
  let meter = host.querySelector("." + kind);
  if (!meter) {
    meter = document.createElement("span");
    meter.className = "td-meter " + kind;
    const amount = document.createElement("span");
    amount.setAttribute("aria-live", "off");
    const track = document.createElement("span");
    track.setAttribute("role", "progressbar");
    track.setAttribute("aria-live", "off");
    track.append(document.createElement("i"));
    meter.append(document.createElement("span"), amount, track);
    host.replaceChildren(meter);
  }
  const [label, amount, track] = meter.children;
  // A second line in the title is a small note under it.
  const [name, hint] = title.split("\n");
  if (label.textContent !== name + (hint ?? "")) {
    label.textContent = name;
    if (hint) {
      const small = document.createElement("small");
      small.textContent = hint;
      label.append(small);
    }
  }
  if (amount.textContent !== text) amount.textContent = text;
  track.setAttribute("aria-label", name);
  // A class, not :has(…[aria-valuenow]): the voice waveform changes that
  // attribute many times a second, and each change restyled every word.
  meter.classList.toggle("is-open", fraction == null);
  if (fraction == null) {
    track.removeAttribute("aria-valuenow");
    track.removeAttribute("aria-valuetext");
    track.firstChild.style.removeProperty("transform");
    return;
  }
  track.setAttribute("aria-valuenow", Math.floor(100 * fraction));
  track.setAttribute("aria-valuetext", estimated ? "estimated " + text : text);
  track.firstChild.style.transform = "scaleX(" + fraction + ")";
}

// Only completed work can reach 100%. Setup, file reads and permission
// prompts have no reliable denominator and keep their elapsed timer.
export function workProgress(title, fraction, elapsed, complete = false) {
  if (!complete && !Number.isFinite(fraction)) {
    const seconds = Math.floor(elapsed / 1000);
    return { title, text: Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0") + " elapsed" };
  }
  const value = complete ? 1 : Math.min(0.99, Math.max(0, fraction));
  return { title, text: Math.floor(100 * value) + "%", fraction: value };
}

// Warm timings from a laptop in ms per text character, second of speech, cutout or
// 256 × 256 image tile. Refine in memory for this tab only.
const msPerUnit = {
  voice: 50, "voice on GPU": 8, transcribe: 13, cutout: 2700, "cutout on GPU": 90, upscale: 950,
};
function paceOf(tool) {
  const onGpu = tool + " on GPU";
  return diagnosticSummary().backend === "webgpu" && msPerUnit[onGpu] ? onGpu : tool;
}

export function estimatedProgress(title, elapsed, expected) {
  // Keep moving beyond the expected time without implying completion.
  const ratio = Math.max(0, elapsed) / expected;
  const fraction = 0.96 * (1 - 1 / (1 + ratio + 3 * ratio * ratio));
  return { ...workProgress(title, fraction, elapsed), estimated: true };
}

export function processingMeter(host, tool) {
  let started, clock, estimate;
  function reset() {
    clearInterval(clock);
    clock = started = estimate = undefined;
  }
  function update(message, fraction, units) {
    const now = performance.now();
    started ??= now;
    const title = message.replace(/(?:…|\.\.\.)$/, "");
    clearInterval(clock);
    if (!Number.isFinite(fraction) && units > 0 && msPerUnit[tool]) {
      if (!estimate) {
        const pace = paceOf(tool);
        estimate = { start: now, units, pace, expected: Math.max(250, units * msPerUnit[pace]) };
      }
      const draw = () => renderMeter(host, "work-progress",
        estimatedProgress(title, performance.now() - estimate.start, estimate.expected));
      draw();
      clock = setInterval(draw, 80);
      return;
    }
    estimate = undefined;
    const draw = () => renderMeter(host, "work-progress", workProgress(title, fraction, performance.now() - started));
    draw();
    if (!Number.isFinite(fraction)) clock = setInterval(draw, 1000);
  }
  function finish() {
    if (estimate && !document.hidden) {
      const rate = (performance.now() - estimate.start) / estimate.units;
      const prior = msPerUnit[estimate.pace];
      // Limit the influence of a stalled run or a very short clip.
      msPerUnit[estimate.pace] = (prior + Math.max(prior / 2, Math.min(prior * 2, rate))) / 2;
    }
    reset();
    renderMeter(host, "work-progress", workProgress("Done", 1, 0, true));
  }
  return { update, reset, finish };
}
