// Use decimal MB like the first-use note. Never round a partial transfer up
// to its final size, or announce each network chunk as a live status.
export function modelProgress({ received, total, unpacking, runtime }) {
  const title = received === total ? "Preparing model" : runtime ? "Loading engine" : "Downloading model";
  const mb = n => (n / 1e6).toFixed(1);
  const done = received === total;
  const amount = done ? mb(total) : received < 1e5 ? "<0.1" :
    (Math.min(Math.floor(received / 1e5), Math.round(total / 1e5) - 1) / 10).toFixed(1);
  const text = amount + " / " + mb(total) + (unpacking ? " MB unpacked" : " MB");
  return { title, text, fraction: received / total };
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
  if (label.textContent !== title) label.textContent = title;
  if (amount.textContent !== text) amount.textContent = text;
  track.setAttribute("aria-label", title);
  if (fraction == null) {
    track.removeAttribute("aria-valuenow");
    track.removeAttribute("aria-valuetext");
    track.firstChild.style.removeProperty("transform");
    return;
  }
  track.setAttribute("aria-valuenow", Math.floor(100 * fraction));
  track.setAttribute("aria-valuetext", estimated ? "estimated " + text : text.replace(" / ", " of "));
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

// Warm browser sample timings in ms per text character, second of speech, fixed-size
// cutout, or 256 × 256 image tile. Refine in memory for this tab only.
const msPerUnit = { voice: 18, transcribe: 25, cutout: 5100, upscale: 4400 };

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
      estimate ??= { start: now, units, expected: Math.max(250, units * msPerUnit[tool]) };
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
      const prior = msPerUnit[tool];
      // Limit the influence of a stalled run or a very short clip.
      msPerUnit[tool] = (prior + Math.max(prior / 2, Math.min(prior * 2, rate))) / 2;
    }
    const animate = started != null && performance.now() - started > 450 &&
      !document.hidden && !matchMedia("(prefers-reduced-motion: reduce)").matches;
    reset();
    renderMeter(host, "work-progress", workProgress("Done", 1, 0, true));
    // Let the last stretch of the fill paint on longer runs.
    if (animate) return new Promise(resolve => setTimeout(resolve, 180));
  }
  return { update, reset, finish };
}
