// Browser side of the Edit Video task (scripts and scores in edit-video-refs.mjs). It runs the
// panel's own analyze(), which starts the built /edit-video-runtime/worker.js, then makes the same
// edits the panel's buttons make. The input is the 16 kHz sound the panel reads from a video;
// tests/qa/edit-video.spec.mjs covers reading and saving the video itself.
import { analyze } from "/edit-video/analyze.js";
import { precisePieces } from "/edit-video/cuts.js";
import { createEdits } from "/edit-video/edits.js";
import { noisy } from "../metrics.mjs";
import { trimSilence, resample } from "../tool-fixtures.mjs";
import { load as loadModel } from "../models.mjs";
import { cached } from "./cached.mjs";
import { soundsOf, placeSounds, idealKept, joinKept, findPhrase, editScores, wordScores, keptErrors } from "./edit-video-refs.mjs";

const RATE = 16000, VOICE_RATE = 24000;

// Each line is spoken alone by Kokoro, trimmed to its own sound and placed. Its samples are the
// only thing under its span, so the span is the truth.
async function recording(test) {
  return cached("edit-video-" + test.name + "-" + test.seed, async () => {
    const speak = await loadModel("kokoro"), sounds = [];
    for (const { text, voice, quiet } of soundsOf(test.script)) {
      const pcm = trimSilence(await speak(text, test.voices[voice]), VOICE_RATE);
      sounds.push(pcm.map((v) => v * 10 ** (quiet / 20)));
    }
    const truth = placeSounds(test, sounds.map((s) => s.length / VOICE_RATE));
    const mix = new Float32Array(Math.round(truth.length * VOICE_RATE));
    truth.events.forEach((e, i) => {
      const at = Math.round(e.start * VOICE_RATE);
      sounds[i].forEach((v, k) => { mix[at + k] += v; });
    });
    return { pcm: noisy(await resample(mix, VOICE_RATE, RATE), test.db, test.seed), reference: truth };
  });
}

export async function editVideoCases() {
  const { cases } = await (await fetch("/references/edit-video.json")).json(), out = [];
  for (const test of cases) {
    const { pcm, reference } = await recording(test);
    out.push({ name: test.name, seed: test.seed, input: pcm, reference });
  }
  return out;
}

// The panel hands over a copy of the sound and starts a new worker for every video.
export const editVideoAdapter = () => (pcm) => analyze(pcm, () => {}, new AbortController().signal);

// Moonshine reads the edit back. It is not part of this tool, so it cannot share its mistakes.
let grader;
async function hear(pcm) {
  const asr = await (grader ??= loadModel("moonshine")), cuts = window.appSpeech.speechCuts(pcm, RATE), texts = [];
  for (let i = 0; i + 1 < cuts.length; i++) texts.push(await asr(pcm.slice(cuts[i], cuts[i + 1])));
  return texts.join(" ");
}

export async function editVideoScore(truth, { pieces: found, held }, input) {
  const length = input.length / RATE, whole = { ...truth, length };
  const pieces = precisePieces(found, length, input);
  // One button at a time on a fresh edit, then both, as a person would.
  const edit = (act) => {
    const edits = createEdits(pieces.map((p) => ({ ...p })), length);
    act(edits);
    return edits.kept;
  };
  const drop = truth.events.find((e) => e.drop), range = drop && findPhrase(pieces, truth.events, drop);
  const kept = {
    fillers: edit((e) => e.removeFillers()), pauses: edit((e) => e.shortenPauses()),
    both: edit((e) => { e.removeFillers(); e.shortenPauses(); }),
    ...(drop && { phrase: range && edit((e) => e.cut(...range)) }),
  };
  const heard = await hear(joinKept(input, kept.both, RATE)), ideal = await hear(joinKept(input, idealKept(whole), RATE));
  return {
    ...editScores(whole, kept), ...wordScores(whole, found), held,
    keptWer: keptErrors(whole, heard), idealWer: keptErrors(whole, ideal),
    // Synthetic words, for reading a result by eye in results.json.
    text: found.filter((p) => !p.pause).map((p) => p.text).join(" "), heard,
  };
}
