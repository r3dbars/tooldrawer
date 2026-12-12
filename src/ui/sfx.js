let ac = null;

function getAudioContext() {
  if (document.documentElement.dataset.sound === "off") return null;
  try {
    if (!ac) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      ac = new Ctx();
    }
    if (ac.state === "suspended") {
      ac.resume().catch(() => {});
    }
    return ac;
  } catch {
    return null;
  }
}

export function tick(soft = false) {
  const a = getAudioContext();
  if (!a) return;
  try {
    const t = a.currentTime + 0.002;
    const len = Math.floor(a.sampleRate * 0.016);
    const buf = a.createBuffer(1, len, a.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 5);
    }
    const src = a.createBufferSource();
    src.buffer = buf;
    const bp = a.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = soft ? 2600 : 3400;
    bp.Q.value = 0.8;
    const g = a.createGain();
    g.gain.value = soft ? 0.05 : 0.085;
    src.connect(bp);
    bp.connect(g);
    g.connect(a.destination);
    src.start(t);

    const o = a.createOscillator();
    o.type = "sine";
    o.frequency.setValueAtTime(190, t);
    o.frequency.exponentialRampToValueAtTime(70, t + 0.045);
    const og = a.createGain();
    og.gain.setValueAtTime(soft ? 0.025 : 0.05, t);
    og.gain.exponentialRampToValueAtTime(0.0001, t + 0.055);
    o.connect(og);
    og.connect(a.destination);
    o.start(t);
    o.stop(t + 0.07);
  } catch {
    // ignore autoplay restriction
  }
}

export function chime(hz) {
  const a = getAudioContext();
  if (!a) return;
  try {
    const t0 = a.currentTime + 0.01;
    const lp = a.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 2600;
    lp.Q.value = 0.3;
    lp.connect(a.destination);

    const note = (f, at, peak, dur) => {
      const out = a.createGain();
      out.gain.setValueAtTime(0.0001, at);
      out.gain.exponentialRampToValueAtTime(peak, at + 0.008);
      out.gain.exponentialRampToValueAtTime(0.0001, at + dur);
      out.connect(lp);
      [
        [1, 1],
        [2, 0.22],
        [3.01, 0.06],
      ].forEach(([mult, gainVal]) => {
        const o = a.createOscillator();
        o.type = "sine";
        o.frequency.value = f * mult;
        const g = a.createGain();
        g.gain.value = gainVal;
        o.connect(g);
        g.connect(out);
        o.start(at);
        o.stop(at + dur + 0.05);
      });
    };
    note(hz, t0, 0.06, 0.5);
    note(hz * 1.5, t0 + 0.07, 0.03, 0.42);
  } catch {
    // ignore autoplay restriction
  }
}
