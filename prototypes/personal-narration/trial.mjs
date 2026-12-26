import { encodeWav } from "../../src/tools/encode-wav.js";

// Only these fixture IDs are accepted. No files, free text or voice profiles.
const lifetime = 120_000;
const examples = new Map([
  ["garden", { script: "Water the seedlings before noon.", hz: 380 }],
  ["trail", { script: "Follow the trail past the old bridge.", hz: 620 }],
]);

function testTone(hz) {
  const rate = 16000;
  const samples = new Int16Array(rate / 4);
  for (let i = 0; i < samples.length; i++) {
    const fade = Math.min(1, i / 160, (samples.length - i) / 160);
    samples[i] = Math.round(3000 * fade * Math.sin(2 * Math.PI * hz * i / rate));
  }
  return encodeWav([samples], rate);
}

// Only the trusted local prompt receives the decision callback. Its return
// value, a saved preference or a field on a job cannot grant permission.
function ask(prompt, details, signal) {
  if (signal.aborted || typeof prompt !== "function") return false;
  return new Promise(resolve => {
    const deny = () => decide(false, false);
    function decide(first, second) {
      signal.removeEventListener("abort", deny);
      resolve(first === true && second === true);
    }
    signal.addEventListener("abort", deny, { once: true });
    try {
      Promise.resolve(prompt(Object.freeze({ ...details, signal, decide }))).catch(deny);
    } catch {
      deny();
    }
  });
}

export function narrationTrial({ requestConsent, review } = {}) {
  let current;

  function revoke() {
    const previous = current;
    current = undefined;
    previous?.abort();
  }

  async function start(id) {
    const previous = current;
    const job = new AbortController();
    const { signal } = job;
    current = job;
    previous?.abort();
    // An abort listener may itself start a replacement.
    if (signal.aborted) return { status: "cancelled" };
    const example = examples.get(id);
    const deadline = Date.now() + lifetime;
    const expired = () => signal.aborted || Date.now() >= deadline;
    const expiry = setTimeout(() => job.abort(), lifetime);
    try {
      if (!example) return { status: "unsupported" };
      const allowed = await ask(requestConsent, {
        script: example.script,
        notice: "Simulation only. This device makes one test tone for this script. " +
          "No voice is recorded or stored. You can cancel before saving.",
        checks: Object.freeze([
          "I would use only my own voice for this script once. No other speakers or impersonation.",
          "I would tell listeners the narration is synthetic.",
        ]),
      }, signal);
      if (expired()) return { status: "cancelled" };
      if (!allowed) return { status: "declined" };

      const wav = testTone(example.hz);
      const name = "synthetic-test-tone.wav";
      const approved = await ask(review, {
        wav, name,
        notice: "Synthetic test tone. A saved copy stays on your device after cancellation.",
        checks: Object.freeze(["I checked the preview.", "Save this WAV on this device."]),
      }, signal);
      if (expired()) return { status: "cancelled" };
      if (!approved) return { status: "discarded" };
      return { status: "approved", name, wav };
    } finally {
      clearTimeout(expiry);
      if (current === job) revoke();
    }
  }

  return { start, revoke };
}
