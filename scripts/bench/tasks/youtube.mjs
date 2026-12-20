// YouTube quality task. No model and no network: seeded caption tracks are written in each
// format the app reads, parsed by the app's own code and scored. Runs in Node from run.mjs.
//
//   json3        the caption track the server lookup reads (src/worker/youtube.js) and the CLI
//                reads (packages/tooldrawer/src/tools/youtube.mjs)
//   vtt, srt     subtitle files pasted into the panel (src/tools/pasted-captions.js)
//   transcript   text copied from YouTube's "Show transcript" panel, pasted the same way
//
// The web paths end in the panel's transcript text (src/tools/caption-transcript.js), the CLI
// path in its own plain transcript (formatPlainTranscript).
import { createHash } from "node:crypto";
import { parseCaptions as webParse } from "../../../src/worker/youtube.js";
import { parseCaptions as cliParse, formatPlainTranscript } from "../../../packages/tooldrawer/src/tools/youtube.mjs";
import { pastedCaptions } from "../../../src/tools/pasted-captions.js";
import { captionTranscript } from "../../../src/tools/caption-transcript.js";
import { captionCues } from "../references-docs.mjs";
import { cueScores } from "../quality-docs.mjs";
import { errors } from "../metrics.mjs";

const pad = (n, w = 2) => String(n).padStart(w, "0");
const clock = (ms, sep) => pad(Math.floor(ms / 3600000)) + ":" + pad(Math.floor(ms / 60000) % 60) + ":" + pad(Math.floor(ms / 1000) % 60) + sep + pad(ms % 1000, 3);
const short = (ms) => {
  const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  return (h ? h + ":" + pad(m) : String(m)) + ":" + pad(s % 60);
};
const escape = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
// Two lines when the cue is long, as caption editors wrap them.
const wrap = (text) => {
  const w = text.split(" ");
  return w.length > 6 ? w.slice(0, Math.ceil(w.length / 2)).join(" ") + "\n" + w.slice(Math.ceil(w.length / 2)).join(" ") : text;
};

// A manual json3 track, or an automatic one: a window event, one event per cue with a segment
// per word, and line-break events between cues.
export function json3(cues, auto) {
  if (!auto) return { events: cues.map((c) => ({ tStartMs: c.ms, dDurationMs: c.end - c.ms, segs: [{ utf8: wrap(c.text) }] })) };
  const events = [{ tStartMs: 0, dDurationMs: cues.at(-1).end, id: 1, wpWinPosId: 1, wsWinStyleId: 1 }];
  cues.forEach((c, i) => {
    const words = c.text.split(" ");
    events.push({ tStartMs: c.ms, dDurationMs: c.end - c.ms, wWinId: 1,
      segs: words.map((w, k) => ({ utf8: (k ? " " : "") + w, ...(k && { tOffsetMs: k * 300 }) })) });
    if (i < cues.length - 1) events.push({ tStartMs: c.end, dDurationMs: 10, wWinId: 1, aAppend: 1, segs: [{ utf8: "\n" }] });
  });
  return { events };
}
// WebVTT. The automatic style repeats the previous line above each new one, with word timing
// tags, and adds a 10 ms cue that holds the previous line, as YouTube's automatic files do.
export function vtt(cues, auto) {
  let out = "WEBVTT\nKind: captions\nLanguage: en\n\n";
  cues.forEach((c, i) => {
    if (!auto) { out += clock(c.ms, ".") + " --> " + clock(c.end, ".") + "\n" + escape(wrap(c.text)) + "\n\n"; return; }
    const words = c.text.split(" ").map(escape), prev = i ? escape(cues[i - 1].text) : "";
    const timed = words.map((w, k) => (k ? "<" + clock(c.ms + k * 300, ".") + "><c> " + w + "</c>" : w)).join("");
    out += clock(c.ms, ".") + " --> " + clock(c.end, ".") + " align:start position:0%\n" + (prev ? prev + "\n" : "") + timed + "\n\n";
    out += clock(c.end, ".") + " --> " + clock(c.end + 10, ".") + " align:start position:0%\n" + escape(c.text) + "\n \n\n";
  });
  return out;
}
// SubRip. The hard tier marks some cues italic and escapes entities.
export function srt(cues, styled) {
  return cues.map((c, i) => {
    let text = wrap(c.text);
    if (styled) text = i % 3 === 0 ? "<i>" + escape(text) + "</i>" : escape(text);
    return i + 1 + "\n" + clock(c.ms, ",") + " --> " + clock(c.end, ",") + "\n" + text + "\n";
  }).join("\n");
}
// The "Show transcript" copy: a time on its own line, then the words. The hard tier has
// chapter titles between cues, as the panel copies them.
export function transcriptCopy(cues, chapters) {
  return cues.map((c, i) => (chapters && i && i % 5 === 0 ? "Chapter " + (i / 5) + ": next steps\n" : "") + short(c.ms) + "\n" + c.text).join("\n");
}

// Seconds shown in a transcript line's [mm:ss] or [hh:mm:ss] stamp.
const stampSeconds = (line) => {
  const m = /^\[(?:(\d+):)?(\d+):(\d\d)\]/.exec(line);
  return m ? (Number(m[1] || 0) * 60 + Number(m[2])) * 60 + Number(m[3]) : null;
};
// A transcript against the reference: word error of its words, and the mean error in seconds of
// each stamp against the start it should show (whole seconds), over the lines matched in order.
export function transcriptScores(reference, text) {
  const lines = text.split("\n").filter(Boolean);
  const words = lines.map((l) => l.replace(/^\[[\d:]+\]\s*/, "")).join(" ");
  const w = errors(reference.map((c) => c.text).join(" "), words, "word");
  const stamps = lines.map(stampSeconds);
  const diffs = reference.map((c, i) => (stamps[i] == null ? null : Math.abs(stamps[i] - Math.floor(c.ms / 1000)))).filter((d) => d != null);
  return { wer: w.rate, stampErrorS: diffs.length ? diffs.reduce((a, b) => a + b, 0) / diffs.length : null, lines: lines.length };
}

const TIERS = {
  // A manual English track: single speaker, a minute long.
  easy: { seed: 171, cues: 18, start: 2, entities: false, overlap: false, auto: false, styled: false, chapters: false },
  // An automatic track near the end of a long video: overlapping cues, symbols and entities,
  // rolling duplicate lines, italics and chapter titles.
  hard: { seed: 173, cues: 24, start: 3590, entities: true, overlap: true, auto: true, styled: true, chapters: true },
};

export function cases() {
  const out = [];
  for (const [tier, t] of Object.entries(TIERS)) {
    const cues = captionCues(t.seed, t);
    // The copied transcript only has whole seconds.
    const whole = cues.map((c) => ({ ...c, ms: Math.floor(c.ms / 1000) * 1000 }));
    const track = JSON.stringify(json3(cues, t.auto));
    out.push(
      { name: tier + "-json3-web", seed: t.seed, input: track, reference: cues,
        run: (s) => { const parsed = webParse(JSON.parse(s)); return { cues: parsed, text: captionTranscript(parsed.map((c) => ({ ...c }))) }; } },
      { name: tier + "-json3-cli", seed: t.seed, input: track, reference: cues,
        run: (s) => { const parsed = cliParse(JSON.parse(s)); return { cues: parsed, text: formatPlainTranscript(parsed) }; } },
      { name: tier + "-vtt", seed: t.seed, input: vtt(cues, t.auto), reference: cues, run: pasted },
      { name: tier + "-srt", seed: t.seed, input: srt(cues, t.styled), reference: cues, run: pasted },
      { name: tier + "-transcript", seed: t.seed, input: transcriptCopy(cues, t.chapters), reference: whole, run: pasted },
    );
  }
  return out;
}
function pasted(text) {
  const parsed = pastedCaptions(text);
  return { cues: parsed, text: captionTranscript(parsed.map((c) => ({ ...c }))) };
}

export function score({ name, seed, reference }, out) {
  return { name, seed, ...cueScores(reference, out.cues), ...transcriptScores(reference, out.text) };
}

// One bench row: first run, three timed repeats, then scores. Synthetic text only.
export async function run(report) {
  const list = cases();
  report.fixtureHashes.youtube = list.map((c) => createHash("sha256").update(c.input).digest("hex"));
  const start = performance.now();
  const outputs = list.map((c) => c.run(c.input));
  const firstMs = performance.now() - start, timings = [];
  for (let i = 0; i < 3; i++) {
    const t = performance.now();
    list.forEach((c) => c.run(c.input));
    timings.push(performance.now() - t);
  }
  return { loadMs: 0, firstMs, coldBytes: 0, requests: 0, repeatMs: timings, medianMs: [...timings].sort((a, b) => a - b)[1],
    scores: list.map((c, i) => score(c, outputs[i])) };
}
