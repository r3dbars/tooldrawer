// Pure-JS reference builders, fail-closed fixture checks and metric scorers for
// Find Video Moments, Identify Speakers and Remove Background Music.
// Zero DOM and zero Node-only imports so both the browser benchmark (media-tools.mjs)
// and Node unit tests (tests/media-tools-bench.test.mjs) execute the exact same code.
import { rng } from "../quality.mjs";

// ---- Fail-closed missing fixture validation --------------------------------------------------

export function splitCases(spec, { localMedia = null } = {}) {
  const cases = Array.isArray(spec?.cases) ? spec.cases : [];
  const runnable = [];
  const missingFixtures = [];
  for (const c of cases) {
    if (c?.status === "missing_fixture") {
      if (typeof c.blocker !== "string" || !c.blocker.trim()) {
        throw Error(`Case ${c.name || "?"} is marked missing_fixture without a blocker explanation`);
      }
      missingFixtures.push({ name: c.name, seed: c.seed, blocker: c.blocker });
    } else if (c?.fixtureSource === "external_local") {
      if (typeof c.blocker !== "string" || !c.blocker.trim()) {
        throw Error(`External local case ${c.name || "?"} is missing a blocker explanation`);
      }
      const state = localMedia?.[c.name];
      if (state?.ready === true) {
        runnable.push(c);
      } else {
        missingFixtures.push({ name: c.name, seed: c.seed, blocker: state?.error || c.blocker });
      }
    } else {
      runnable.push(c);
    }
  }
  return { runnable, missingFixtures };
}

export function formatMissingFixtures(task, missingFixtures) {
  return `Missing required fixture(s) for ${task}: ` +
    missingFixtures.map((m) => `${m.name} (${m.blocker})`).join("; ");
}

// ---- Find Video Moments ----------------------------------------------------------------------

// Deterministically permute scenes from a seed and build frame timestamps + target windows.
export function planMomentsTimeline(test) {
  const scenes = Array.isArray(test?.scenes) ? test.scenes : [];
  if (!scenes.length) throw Error(`Find Video Moments case ${test?.name || "?"} has no scenes`);
  const fps = Number(test.fps) > 0 ? Number(test.fps) : 1;
  const sceneDur = Number(test.sceneDurationSec) > 0 ? Number(test.sceneDurationSec) : 4;
  const random = rng(test.seed);
  const order = scenes.map((s, idx) => ({ ...s, origIndex: idx }));
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }

  const framesPerScene = Math.max(1, Math.round(sceneDur * fps));
  const durationSec = order.length * sceneDur;
  const framePlan = [];
  const queries = [];
  for (let s = 0; s < order.length; s++) {
    const startSec = s * sceneDur;
    const endSec = (s + 1) * sceneDur;
    const scene = order[s];
    const hasClip = typeof scene.clip === "string" && scene.clip.length > 0;
    if (hasClip) {
      const clipStartSec = Number(scene.clipStartSec);
      if (!Number.isFinite(clipStartSec) || clipStartSec < 0) {
        throw Error(`Find Video Moments scene ${s} in ${test?.name || "?"} has invalid clipStartSec`);
      }
      for (let k = 0; k < framesPerScene; k++) {
        framePlan.push({
          t: startSec + k / fps,
          sceneIndex: s,
          clip: scene.clip,
          clipTimeSec: clipStartSec + k / fps,
        });
      }
      queries.push({
        prompt: scene.prompt,
        clip: scene.clip,
        clipStartSec,
        targetWindowSec: [startSec, endSec],
      });
    } else {
      for (let k = 0; k < framesPerScene; k++) {
        framePlan.push({
          t: startSec + k / fps,
          sceneIndex: s,
          image: scene.image,
        });
      }
      queries.push({
        prompt: scene.prompt,
        image: scene.image,
        targetWindowSec: [startSec, endSec],
      });
    }
  }
  return { name: test.name, seed: test.seed, fps, durationSec, framePlan, queries };
}

// Score Precision@1 and Precision@3 using the panel's rankQueryMoments output.
// A ranked moment hits when its peakSec lies inside the query's target [start, end) window.
export function scoreMomentsCase(reference, output) {
  const queries = reference?.queries;
  const rankings = output?.rankings;
  if (!Array.isArray(queries) || !queries.length) throw Error("No queries in Find Video Moments reference");
  if (!Array.isArray(rankings) || rankings.length !== queries.length) {
    throw Error(`Expected ${queries.length} query rankings, got ${rankings?.length ?? 0}`);
  }
  let hitsAt1 = 0;
  let hitsAt3 = 0;
  const details = [];
  for (let i = 0; i < queries.length; i++) {
    const { prompt, targetWindowSec: [t0, t1] } = queries[i];
    const ranked = Array.isArray(rankings[i]) ? rankings[i] : [];
    const inTarget = (m) => m && Number.isFinite(m.peakSec) && m.peakSec >= t0 - 1e-6 && m.peakSec < t1 - 1e-6;
    const hit1 = inTarget(ranked[0]);
    const hit3 = ranked.slice(0, 3).some(inTarget);
    if (hit1) hitsAt1++;
    if (hit3) hitsAt3++;
    details.push({
      prompt,
      targetWindowSec: [t0, t1],
      top1PeakSec: ranked[0]?.peakSec ?? null,
      top1Score: ranked[0]?.score ?? null,
      top3PeakSecs: ranked.slice(0, 3).map((m) => m?.peakSec ?? null),
      hitAt1: hit1,
      hitAt3: hit3,
    });
  }
  return {
    precisionAt1: hitsAt1 / queries.length,
    precisionAt3: hitsAt3 / queries.length,
    hitsAt1,
    hitsAt3,
    queries: queries.length,
    details,
  };
}

// ---- Identify Speakers -----------------------------------------------------------------------

// Place trimmed speaker utterances sequentially with seeded inter-turn gaps.
// Returns the mixed 16 kHz mono PCM and exact ground-truth speaker turns.
export function composeDialogue(test, utterances, sampleRate = 16000) {
  if (!Array.isArray(utterances) || !utterances.length) throw Error("No utterances to compose dialogue");
  const random = rng(test.seed);
  const [minGap, maxGap] = test.gapRangeSec ?? [0.55, 0.8];
  const leadSec = 0.5;
  const tailSec = 0.6;
  const fadeSamples = Math.round(0.015 * sampleRate);

  const placed = [];
  let cursorSec = leadSec;
  for (const u of utterances) {
    if (!(u?.pcm?.length > 0)) throw Error(`Empty utterance for speaker ${u?.speaker}`);
    const durSec = u.pcm.length / sampleRate;
    placed.push({ speaker: u.speaker, start: cursorSec, end: cursorSec + durSec, pcm: u.pcm });
    cursorSec += durSec + minGap + (maxGap - minGap) * random();
  }
  const durationSec = cursorSec + tailSec;
  const pcm = new Float32Array(Math.ceil(durationSec * sampleRate));
  for (const p of placed) {
    const dst = Math.round(p.start * sampleRate);
    const n = Math.min(p.pcm.length, pcm.length - dst);
    const fade = Math.min(fadeSamples, Math.floor(n / 4));
    for (let i = 0; i < n; i++) {
      let gain = 1;
      if (fade > 0 && i < fade) gain = i / fade;
      else if (fade > 0 && i >= n - fade) gain = (n - 1 - i) / fade;
      pcm[dst + i] = Math.max(-0.98, Math.min(0.98, pcm[dst + i] + p.pcm[i] * gain));
    }
  }
  return {
    pcm,
    reference: {
      expectedSpeakers: test.expectedSpeakers,
      durationSec: pcm.length / sampleRate,
      turns: placed.map(({ speaker, start, end }) => ({ speaker, start, end })),
    },
  };
}

// Exact maximum-weight bipartite matching (branch-and-bound) for small speaker counts (<= 12).
function bestSpeakerMapping(weights, refCount, hypCount) {
  let bestScore = -1;
  let bestMap = new Int32Array(refCount).fill(-1);
  const current = new Int32Array(refCount).fill(-1);
  const used = new Uint8Array(hypCount);

  // Precompute upper bound from max weight per remaining ref speaker.
  const rowMax = new Float64Array(refCount);
  for (let r = 0; r < refCount; r++) {
    let m = 0;
    for (let h = 0; h < hypCount; h++) if (weights[r * hypCount + h] > m) m = weights[r * hypCount + h];
    rowMax[r] = m;
  }
  const suffixBound = new Float64Array(refCount + 1);
  for (let r = refCount - 1; r >= 0; r--) suffixBound[r] = suffixBound[r + 1] + rowMax[r];

  function search(r, score) {
    if (score + suffixBound[r] <= bestScore) return;
    if (r === refCount) {
      bestScore = score;
      bestMap = Int32Array.from(current);
      return;
    }
    for (let h = 0; h < hypCount; h++) {
      if (used[h]) continue;
      used[h] = 1;
      current[r] = h;
      search(r + 1, score + weights[r * hypCount + h]);
      used[h] = 0;
    }
    current[r] = -1;
    search(r + 1, score);
  }
  search(0, 0);
  return bestMap;
}

// NIST-style Diarization Error Rate with 250 ms forgiveness collar around reference boundaries.
export function scoreDiarizationCase(reference, output, { collarSec = 0.25, stepSec = 0.01 } = {}) {
  const refTurns = Array.isArray(reference?.turns) ? reference.turns : [];
  if (!refTurns.length) throw Error("No reference turns for diarization scoring");
  if (!output || !Array.isArray(output.turns)) throw Error("Invalid diarization output");

  const hypTurns = output.turns;
  const maxTurnEnd = Math.max(
    reference.durationSec || 0,
    ...refTurns.map((t) => Number(t.end) || 0),
    ...hypTurns.map((t) => Number(t.end) || 0),
  );
  const numFrames = Math.ceil(maxTurnEnd / stepSec);
  if (!(numFrames > 0)) throw Error("Invalid diarization duration");

  const refIds = [...new Set(refTurns.map((t) => String(t.speaker)))];
  const hypIds = [...new Set(hypTurns.map((t) => String(t.speakerId ?? t.speaker)))];
  const refIndex = new Map(refIds.map((id, i) => [id, i]));
  const hypIndex = new Map(hypIds.map((id, i) => [id, i]));

  const boundaries = [];
  for (const t of refTurns) {
    boundaries.push(Number(t.start), Number(t.end));
  }

  const refActiveByFrame = new Array(numFrames);
  const hypActiveByFrame = new Array(numFrames);
  const weights = new Float64Array(refIds.length * Math.max(1, hypIds.length));

  for (let f = 0; f < numFrames; f++) {
    const t = (f + 0.5) * stepSec;
    let collared = false;
    for (let b = 0; b < boundaries.length; b++) {
      if (Math.abs(t - boundaries[b]) < collarSec) {
        collared = true;
        break;
      }
    }
    if (collared) continue;

    const rSet = [];
    for (const turn of refTurns) {
      if (t >= turn.start && t < turn.end) {
        const ri = refIndex.get(String(turn.speaker));
        if (!rSet.includes(ri)) rSet.push(ri);
      }
    }
    const hSet = [];
    for (const turn of hypTurns) {
      if (t >= turn.start && t < turn.end) {
        const hi = hypIndex.get(String(turn.speakerId ?? turn.speaker));
        if (!hSet.includes(hi)) hSet.push(hi);
      }
    }
    refActiveByFrame[f] = rSet;
    hypActiveByFrame[f] = hSet;
    for (const ri of rSet) {
      for (const hi of hSet) weights[ri * hypIds.length + hi] += 1;
    }
  }

  const mapping = hypIds.length ? bestSpeakerMapping(weights, refIds.length, hypIds.length) : new Int32Array(refIds.length).fill(-1);

  let refTotal = 0;
  let missed = 0;
  let falseAlarm = 0;
  let confusion = 0;
  for (let f = 0; f < numFrames; f++) {
    const rSet = refActiveByFrame[f];
    const hSet = hypActiveByFrame[f];
    if (!rSet) continue;
    const rn = rSet.length;
    const hn = hSet.length;
    refTotal += rn;
    if (rn > hn) missed += rn - hn;
    else if (hn > rn) falseAlarm += hn - rn;
    let matched = 0;
    for (const ri of rSet) {
      const mapped = mapping[ri];
      if (mapped >= 0 && hSet.includes(mapped)) matched++;
    }
    confusion += Math.min(rn, hn) - matched;
  }

  if (!(refTotal > 0)) throw Error("No unscored reference speech frames remain after collar");
  const expectedSpeakers = Number.isInteger(reference.expectedSpeakers) ? reference.expectedSpeakers : refIds.length;
  const predictedSpeakers = Number.isInteger(output.speakerCount) ? output.speakerCount : hypIds.length;
  return {
    der250ms: (missed + falseAlarm + confusion) / refTotal,
    speakerCountError: Math.abs(predictedSpeakers - expectedSpeakers),
    missedRate: missed / refTotal,
    falseAlarmRate: falseAlarm / refTotal,
    confusionRate: confusion / refTotal,
    expectedSpeakers,
    predictedSpeakers,
  };
}

// ---- Remove Background Music -----------------------------------------------------------------

// Pure-JS 16-bit stereo PCM WAV decoder (bit-exact across browser and Node, no resampling).
// Fails closed on malformed headers, non-PCM encodings, wrong channel counts or sample rates.
export function decodeStereoPcm16Wav(input, expectedRate = 44100) {
  const bytes = input instanceof Uint8Array
    ? input
    : ArrayBuffer.isView(input)
      ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
      : new Uint8Array(input);
  if (bytes.byteLength < 44) throw Error("WAV buffer too short");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (off) => String.fromCharCode(bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]);
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") throw Error("Invalid WAV header");

  if (view.getUint32(4, true) + 8 !== bytes.byteLength) throw Error("Invalid RIFF length");
  let fmt = null;
  let dataStart = -1;
  let dataSize = 0;
  let off = 12;
  while (off + 8 <= bytes.byteLength) {
    const id = tag(off);
    const sz = view.getUint32(off + 4, true);
    const body = off + 8;
    if (id === "fmt ") {
      if (sz < 16 || body + 16 > bytes.byteLength) throw Error("Truncated WAV fmt chunk");
      fmt = {
        format: view.getUint16(body, true),
        channels: view.getUint16(body + 2, true),
        sampleRate: view.getUint32(body + 4, true),
        bitsPerSample: view.getUint16(body + 14, true),
      };
    } else if (id === "data") {
      dataStart = body;
      if (sz % 4 || body + sz > bytes.byteLength) throw Error("Invalid stereo WAV data length");
      dataSize = sz;
      break;
    }
    off = body + sz + (sz & 1);
  }
  if (!fmt || dataStart < 0) throw Error("WAV missing fmt or data chunk");
  if (fmt.format !== 1 || fmt.bitsPerSample !== 16) {
    throw Error(`Expected 16-bit PCM WAV, got format ${fmt.format} / ${fmt.bitsPerSample}-bit`);
  }
  if (fmt.channels !== 2) throw Error(`Expected 2-channel stereo WAV, got ${fmt.channels} channel(s)`);
  if (expectedRate && fmt.sampleRate !== expectedRate) {
    throw Error(`Expected ${expectedRate} Hz WAV, got ${fmt.sampleRate} Hz`);
  }
  const frames = Math.floor(dataSize / 4);
  if (!(frames > 0)) throw Error("Empty WAV data chunk");

  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    const pos = dataStart + i * 4;
    left[i] = view.getInt16(pos, true) / 32768;
    right[i] = view.getInt16(pos + 2, true) / 32768;
  }
  return { left, right, sampleRate: fmt.sampleRate };
}

// Validate a pinned saved (mix, voice, music) stereo stem triple and build input + reference.
// Verifies matching lengths, active speech/pause windows and mix == voice + music linearity.
export function buildSavedStemCase(test, { mix, voice, music }) {
  const sampleRate = mix?.sampleRate;
  if (!(sampleRate > 0) || voice?.sampleRate !== sampleRate || music?.sampleRate !== sampleRate) {
    throw Error(`Sample rate mismatch across saved stems for ${test?.name || "?"}`);
  }
  const n = mix.left?.length ?? 0;
  if (!(n > 0) || mix.right?.length !== n || voice.left?.length !== n || voice.right?.length !== n ||
      music.left?.length !== n || music.right?.length !== n) {
    throw Error(`Length mismatch across saved stems for ${test?.name || "?"}`);
  }
  if (test.durationSec != null && n !== Math.round(test.durationSec * sampleRate)) {
    throw Error(`Duration mismatch for ${test.name}`);
  }
  const toSampleWindows = (list, label) => {
    if (!Array.isArray(list) || !list.length) throw Error(`Missing ${label} for ${test?.name || "?"}`);
    return list.map(([t0, t1]) => {
      const s0 = Math.round(Number(t0) * sampleRate);
      const s1 = Math.round(Number(t1) * sampleRate);
      if (!Number.isFinite(s0) || !Number.isFinite(s1) || s0 < 0 || s1 <= s0 || s1 > n) {
        throw Error(`Out-of-bounds ${label} [${t0}, ${t1}] for ${test?.name || "?"}`);
      }
      return [s0, s1];
    });
  };
  const speechWindows = toSampleWindows(test.speechWindowsSec, "speechWindowsSec");
  const pauseWindows = toSampleWindows(test.pauseWindowsSec, "pauseWindowsSec");

  let maxErr = 0;
  for (let i = 0; i < n; i++) {
    const eL = Math.abs(mix.left[i] - (voice.left[i] + music.left[i]));
    const eR = Math.abs(mix.right[i] - (voice.right[i] + music.right[i]));
    maxErr = Math.max(maxErr, eL, eR);
  }
  if (!(maxErr <= 1e-3)) {
    throw Error(`Saved stem linearity check failed for ${test?.name || "?"}: max |mix - (voice + music)| = ${maxErr}`);
  }

  return {
    input: { mixL: mix.left, mixR: mix.right, sampleRate },
    reference: {
      voiceL: voice.left,
      voiceR: voice.right,
      musicL: music.left,
      musicR: music.right,
      speechWindows,
      pauseWindows,
      sampleRate,
    },
  };
}

// Mix known stereo voice segments with an existing stereo music bed at a target speech-to-music SNR (dB).
// Returns the mixture input and exact reference stems + speech/pause sample windows.
export function mixSpeechAndMusic(test, segments, bedL, bedR, sampleRate = 44100) {
  const n = Math.min(bedL.length, bedR.length);
  if (!(n > 0)) throw Error("Empty music bed");
  if (!Array.isArray(segments) || !segments.length) throw Error("No speech segments for remove-music case");

  const voiceL = new Float32Array(n);
  const voiceR = new Float32Array(n);
  const speechWindows = [];
  const fadeSamples = Math.round(0.03 * sampleRate);

  for (const seg of segments) {
    const start = Math.round(seg.atSec * sampleRate);
    const len = Math.min(seg.pcm.length, n - start);
    if (!(len > 0)) throw Error(`Speech segment at ${seg.atSec}s does not fit in ${n / sampleRate}s clip`);
    const fade = Math.min(fadeSamples, Math.floor(len / 4));
    for (let i = 0; i < len; i++) {
      let env = 1;
      if (fade > 0 && i < fade) env = i / fade;
      else if (fade > 0 && i >= len - fade) env = (len - 1 - i) / fade;
      const v = seg.pcm[i] * env;
      voiceL[start + i] += v;
      voiceR[start + i] += v;
    }
    speechWindows.push([start, start + len]);
  }
  speechWindows.sort((a, b) => a[0] - b[0]);

  // Pause windows: regions strictly outside speechWindows (inset by 100 ms guard margin and 100 ms clip edges).
  const edgeMargin = Math.round(0.1 * sampleRate);
  const guardMargin = Math.round(0.1 * sampleRate);
  const pauseWindows = [];
  let cursor = edgeMargin;
  for (const [s0, s1] of speechWindows) {
    const pEnd = s0 - guardMargin;
    if (pEnd - cursor >= Math.round(0.2 * sampleRate)) pauseWindows.push([cursor, pEnd]);
    cursor = Math.max(cursor, s1 + guardMargin);
  }
  if (n - edgeMargin - cursor >= Math.round(0.2 * sampleRate)) pauseWindows.push([cursor, n - edgeMargin]);
  if (!pauseWindows.length) throw Error(`Remove-music case ${test?.name || "?"} has no music-only pause window`);

  // Compute RMS over active speech windows so speechToMusicDb is exact.
  let voiceEnergy = 0;
  let bedEnergy = 0;
  for (const [s0, s1] of speechWindows) {
    for (let i = s0; i < s1; i++) {
      voiceEnergy += voiceL[i] * voiceL[i] + voiceR[i] * voiceR[i];
      bedEnergy += bedL[i] * bedL[i] + bedR[i] * bedR[i];
    }
  }
  if (!(voiceEnergy > 0) || !(bedEnergy > 0)) throw Error("Speech or music energy is zero");
  const snrDb = Number(test.speechToMusicDb ?? 0);
  const musicScale = Math.sqrt(voiceEnergy / bedEnergy) * Math.pow(10, -snrDb / 20);

  // Peak-normalize the combined mixture cleanly below 0.90 so neither input nor stems ever clip.
  const rawMixL = new Float32Array(n);
  const rawMixR = new Float32Array(n);
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const ml = bedL[i] * musicScale;
    const mr = bedR[i] * musicScale;
    const xl = voiceL[i] + ml;
    const xr = voiceR[i] + mr;
    rawMixL[i] = xl;
    rawMixR[i] = xr;
    const p = Math.max(Math.abs(xl), Math.abs(xr));
    if (p > peak) peak = p;
  }
  const norm = peak > 0.9 ? 0.9 / peak : 1;

  const mixL = new Float32Array(n);
  const mixR = new Float32Array(n);
  const refVoiceL = new Float32Array(n);
  const refVoiceR = new Float32Array(n);
  const refMusicL = new Float32Array(n);
  const refMusicR = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    mixL[i] = rawMixL[i] * norm;
    mixR[i] = rawMixR[i] * norm;
    refVoiceL[i] = voiceL[i] * norm;
    refVoiceR[i] = voiceR[i] * norm;
    refMusicL[i] = bedL[i] * musicScale * norm;
    refMusicR[i] = bedR[i] * musicScale * norm;
  }

  return {
    input: { mixL, mixR, sampleRate },
    reference: {
      voiceL: refVoiceL,
      voiceR: refVoiceR,
      musicL: refMusicL,
      musicR: refMusicR,
      speechWindows,
      pauseWindows,
      sampleRate,
    },
  };
}

// Compute active-speech stereo Vocal SI-SDR (dB) and music-only pause suppression (dB).
export function scoreRemoveMusicCase(reference, output) {
  if (!output?.voiceL?.length || !output?.voiceR?.length) throw Error("Empty remove-music output");
  const n = reference.voiceL.length;
  if (output.voiceL.length !== n || output.voiceR.length !== n) {
    throw Error(`Length mismatch: expected ${n} samples, got ${output.voiceL.length}/${output.voiceR.length}`);
  }
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(output.voiceL[i]) || !Number.isFinite(output.voiceR[i])) {
      throw Error("Non-finite sample in remove-music output");
    }
  }

  // Zero-mean SI-SDR over active speech windows across both stereo channels.
  let count = 0;
  let refMean = 0;
  let estMean = 0;
  for (const [s0, s1] of reference.speechWindows) {
    for (let i = s0; i < s1; i++) {
      refMean += reference.voiceL[i] + reference.voiceR[i];
      estMean += output.voiceL[i] + output.voiceR[i];
      count += 2;
    }
  }
  if (!(count > 0)) throw Error("Empty speech windows in remove-music reference");
  refMean /= count;
  estMean /= count;

  let dot = 0;
  let refEnergy = 0;
  for (const [s0, s1] of reference.speechWindows) {
    for (let i = s0; i < s1; i++) {
      const rL = reference.voiceL[i] - refMean;
      const rR = reference.voiceR[i] - refMean;
      const eL = output.voiceL[i] - estMean;
      const eR = output.voiceR[i] - estMean;
      dot += eL * rL + eR * rR;
      refEnergy += rL * rL + rR * rR;
    }
  }
  if (!(refEnergy > 0)) throw Error("Reference vocal energy is zero");
  const alpha = dot / refEnergy;
  let targetEnergy = 0;
  let noiseEnergy = 0;
  for (const [s0, s1] of reference.speechWindows) {
    for (let i = s0; i < s1; i++) {
      const rL = reference.voiceL[i] - refMean;
      const rR = reference.voiceR[i] - refMean;
      const eL = output.voiceL[i] - estMean;
      const eR = output.voiceR[i] - estMean;
      const tL = alpha * rL;
      const tR = alpha * rR;
      const dL = eL - tL;
      const dR = eR - tR;
      targetEnergy += tL * tL + tR * tR;
      noiseEnergy += dL * dL + dR * dR;
    }
  }
  const vocalSisdrDb = 10 * Math.log10((targetEnergy + 1e-20) / (noiseEnergy + 1e-20));

  // Music suppression (dB) during music-only pause windows.
  let pauseMusicEnergy = 0;
  let pauseLeakEnergy = 0;
  for (const [p0, p1] of reference.pauseWindows) {
    for (let i = p0; i < p1; i++) {
      pauseMusicEnergy += reference.musicL[i] * reference.musicL[i] + reference.musicR[i] * reference.musicR[i];
      pauseLeakEnergy += output.voiceL[i] * output.voiceL[i] + output.voiceR[i] * output.voiceR[i];
    }
  }
  if (!(pauseMusicEnergy > 0)) throw Error("Pause music energy is zero");
  const musicSuppressionDb = 10 * Math.log10(pauseMusicEnergy / Math.max(pauseLeakEnergy, 1e-20));

  return { vocalSisdrDb, musicSuppressionDb };
}
