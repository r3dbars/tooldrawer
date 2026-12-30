import assert from "node:assert/strict";
import test from "node:test";
import { Element } from "./helpers.mjs";
import { analyze } from "../src/tools/edit-video/analyze.js";
import { transcript } from "../src/tools/edit-video/caption-editor.js";
import { captionPosition, readWordTimes, paint, phrases, cueAt, styles } from "../src/tools/edit-video/caption-paint.js";
import { finishCaption } from "../src/tools/edit-video/caption-text.js";

const list = [
  { text: "A", start: 0.1, end: 0.3 },
  { text: "red", start: 0.32, end: 0.6 },
  { text: "kite.", start: 0.58, end: 1 },
  { text: "Look!", start: 2, end: 2.4 },
];

test("word timing handoff accepts seconds on the finished video and rejects stale or incomplete timing", () => {
  assert.deepEqual(readWordTimes({ words: list }, 3), list);
  assert.deepEqual(readWordTimes(list, 3), list);
  for (const bad of [[], null, list.toReversed(), [{ text: "missing time" }], [{ ...list[0], start: -1 }],
    [{ ...list[0], end: NaN }], [{ ...list[0], text: " " }], [{ ...list[0], end: 4 }]]) {
    assert.throws(() => readWordTimes(bad, 3), { code: "unsupported_format" });
  }
});

test("a deleted caption word has its own undo step between corrections on the same line", t => {
  class CaptionNode extends Element {
    getBoundingClientRect() { return { top: 0, bottom: 80, height: 80 }; }
    contains(node) { return this.all().includes(node); }
    setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
  }
  const page = globalThis.document;
  globalThis.document = { createElement: tag => new CaptionNode(tag) };
  t.after(() => { globalThis.document = page; });
  let now = 100;
  t.mock.method(performance, "now", () => now);
  const player = new Element("div");
  player.innerHTML = '<input class="scrub">';
  // Delete the next word at the caret, or select "red " and press Backspace.
  for (const [type, selectionEnd] of [["deleteWordForward", 2], ["deleteContentBackward", 6]]) {
    const video = new Element("video");
    video.currentTime = 0;
    let revised, repaintFailed = false;
    const keep = new Element("button");
    const { panel } = transcript(list, video, { parentElement: player }, words => {
      revised = words;
      keep.disabled = !words.length;
      if (repaintFailed) throw new Error("Preview failed");
    }, keep);
    const field = panel.querySelector("textarea");
    const [undo, redo] = panel.querySelectorAll(".cc-history-key");
    function edit(inputType, start, end, text, caret) {
      field.setSelectionRange(start, end);
      const isComposing = inputType === "insertCompositionText";
      field.onbeforeinput({ inputType, isComposing, cancelable: !isComposing });
      field.value = text;
      field.setSelectionRange(caret, caret);
      field.oninput({ inputType, isComposing });
    }
    edit("insertText", 10, 11, "A red kite!", 11);
    edit(type, 2, selectionEnd, "A kite!", 2);
    const kite = { ...list[2], text: "kite!" };
    assert.deepEqual(revised, [list[0], kite, list[3]]);
    edit("insertText", 0, 1, "M kite!", 1);
    edit("insertText", 1, 1, "My kite!", 2);
    field.onkeydown({ key: "z", ctrlKey: true, preventDefault() {} });
    assert.equal(field.value, "A kite!", type);
    undo.click();
    assert.equal(field.value, "A red kite!", type);
    assert.deepEqual(revised, [list[0], list[1], kite, list[3]]);
    assert.deepEqual(cueAt(phrases(revised), video.currentTime).word, list[1]);
    redo.click();
    assert.deepEqual(revised, [list[0], kite, list[3]]);

    function compose(word) {
      field.setSelectionRange(2, 5);
      field.dispatchEvent(new Event("compositionstart"));
      repaintFailed = type === "deleteWordForward";
      const interim = () => edit("insertCompositionText", 2, 5, "A あか kite!", 4);
      if (repaintFailed) assert.throws(interim, /Preview failed/);
      else interim();
      repaintFailed = false;
      assert.ok(undo.disabled && redo.disabled && keep.disabled);
      undo.click();
      assert.equal(field.value, "A あか kite!");
      now += 1200;
      edit("insertCompositionText", 2, 4, `A ${word} kite!`, 2 + word.length);
      field.dispatchEvent(new Event("compositionend"));
      assert.equal(keep.disabled, false);
    }
    undo.click();
    compose("赤");
    undo.click();
    assert.deepEqual(revised, [list[0], list[1], kite, list[3]]);
    compose("red"); // No net change. Redo must still restore the committed word.
    redo.click();
    assert.deepEqual(revised, [list[0], { ...list[1], text: "赤" }, kite, list[3]]);
  }
});

test("the latest word wins across an overlap, and captions disappear during pauses", () => {
  const cues = phrases(list);
  assert.equal(cueAt(cues, 0), null);
  assert.equal(cueAt(cues, 0.32).word.text, "red");
  assert.equal(cueAt(cues, 0.58).word.text, "kite.");
  assert.equal(cueAt(cues, 1.25), null);
  assert.equal(cueAt(cues, 2.12).word.text, "Look!");
  assert.equal(cueAt(cues, 2.99), null);
  assert.equal(cues[1].lines, cues[2].lines);
  assert.notEqual(cues[2].lines, cues[3].lines);
});

test("caption analysis observes cancellation before allocating the video worker", async () => {
  await assert.rejects(analyze(new Float32Array(1), () => {}, AbortSignal.abort(), { wordsOnly: true }), { name: "AbortError" });
});

test("an automatically timed last word does not linger a second into a quiet tail", () => {
  const pcm = new Float32Array(16000 * 3).fill(0.0005);
  pcm.fill(-0.12, 16000, 16000 * 1.6);
  const words = [{ text: "the", start: 0.7, end: 1 }, { text: "lighthouse.", start: 1, end: 2.6 }];
  const timed = finishCaption(words, pcm);
  assert.equal(timed[0], words[0]);
  assert.equal(timed[1].start, 1);
  const cues = phrases(timed);
  assert.equal(cueAt(cues, 1.7).word.text, "lighthouse.");
  assert.equal(cueAt(cues, 1.85), null);
  assert.equal(words[1].end, 2.6);
  assert.equal(readWordTimes(words, 3)[1].end, 2.6, "a supplied time stays exact");
});

test("a held note, soft ending, short pause or uncertain sound keeps the model timing", () => {
  const words = [{ text: "home", start: 0, end: 2 }];
  for (const [peak, seconds, tail] of [[0.3, 2, 0], [0.3, 1, 0.002], [0.2, 1.55, 0], [0.005, 1, 0], [0, 0, 0]]) {
    const pcm = new Float32Array(32000).fill(tail).fill(peak, 0, seconds * 16000);
    assert.equal(finishCaption(words, pcm), words);
  }
  assert.deepEqual(finishCaption([], new Float32Array(0)), []);
});

test("a short gap inside a phrase keeps the line steady without extending a single word", () => {
  const cues = phrases([{ text: "Hello", start: 0, end: 0.2 }, { text: "there.", start: 0.5, end: 0.8 },
    { text: "Welcome", start: 1.2, end: 1.6 }]);
  assert.equal(cueAt(cues, 0.4, "mark")?.lines, cues[1].lines);
  assert.equal(cueAt(cues, 0.4, "solo"), null);
  assert.equal(cueAt(cues, 1, "mark"), null);
  assert.equal(cueAt(cues, 2, "mark"), null);
});

// Records what the painter draws, with letters half as wide as the type size.
function drawn(width, height, style, position, options, lines = [[list[0], list[1]], [list[2]]]) {
  let y = 0, size = 0;
  const saved = [], marks = [];
  const g = {
    canvas: { width, height }, save: () => saved.push(y), restore: () => { y = saved.pop(); },
    translate: (_, by) => { y += by; }, scale() {}, rotate() {}, beginPath() {}, roundRect() {}, fill() {},
    set font(value) { size = parseFloat(/([\d.]+)px/.exec(value)[1]); },
    measureText: text => ({ width: text.length * size / 2 }),
    strokeText: text => marks.push(["edge", text]), fillText: text => marks.push(["word", text, y]),
  };
  const spot = paint(g, { word: lines.at(-1).at(-1), lines }, 5, style, "#ffdc41", false, position, options);
  return { ...spot, marks, middle: marks.filter(m => m[0] === "word").map(m => m[2]) };
}

test("every word without a box behind it gets a dark edge", () => {
  for (const [style] of styles) {
    const { marks } = drawn(1080, 1920, style);
    const edged = marks.filter(m => m[0] === "edge").length, words = marks.filter(m => m[0] === "word").length;
    assert.equal(edged, style === "classic" ? 0 : style === "mark" ? words - 1 : words, style);
  }
});

test("captions start low on a wide picture, stay put on an upright one, and never leave it", () => {
  for (const [style] of styles) {
    assert.ok(drawn(1920, 1080, style).at > 0.84, style);
    assert.equal(drawn(1080, 1920, style).at.toFixed(3), style === "classic" ? "0.790" : "0.705", style);
    for (const [width, height] of [[1920, 1080], [1080, 1080], [1080, 1920]]) for (const position of [0, 0.1, 0.5, 0.9, 1]) {
      const { at, tall } = drawn(width, height, style, position, { fontSize: height / 8 });
      assert.ok(at - tall / 2 >= 0.0199 && at + tall / 2 <= 0.9801, `${style} ${width}x${height} at ${position}`);
    }
  }
  assert.equal(drawn(400, 100, "mark", 0.9, { fontSize: 90 }).at, 0.5, "a block taller than the picture is centered");
  assert.equal(captionPosition("bottom", false, true), 0.86);
  assert.equal(captionPosition("bottom", false, false), 0.79);
});

test("the place the painter reports is where it drew the words", () => {
  const { at, middle } = drawn(1920, 1080, "mark", 0.3);
  assert.equal(at, 0.3);
  assert.ok(Math.abs((middle[0] + middle.at(-1)) / 2 - 0.3 * 1080) < 1e-6);
});
