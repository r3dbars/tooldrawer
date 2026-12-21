import test from "node:test";
import assert from "node:assert/strict";
import { phonemes, groups } from "../src/tools/kokoro-js/english.js";
import { conv } from "../src/tools/kokoro-js/kernels.js";
import { createEngine } from "../src/tools/engine.js";

test("Grok Voice converts English and bounds long phoneme sequences without dropping words", () => {
  const dict = { kite: "K AY1 T", two: "T UW1", red: "R EH1 D" };
  assert.equal(phonemes("The red kite.", dict), "ðə ɹˈɛd kˈIt.");
  assert.equal(phonemes("2 AI", dict), "tˈuː A I");
  const chunks = groups(Array(150).fill("ab").join(" "), { a: 1, b: 2, " ": 3 });
  assert.ok(chunks.every(ids => ids[0] === 0 && ids.at(-1) === 0 && ids.length <= 202));
  assert.equal(chunks.flat().filter(id => id === 1).length, 150);
  assert.throws(() => groups("...", {}), /English/);
});

test("CPU voice and the CLI say ordinals, times, titles and degrees as words", () => {
  // Unknown words are spelled letter by letter, so "3rd" used to become
  // "threerd" and was spelled out, and "Dr." was the dictionary's "drive".
  const dict = { dr: "D R AY1 V", doctor: "D AA1 K T ER0", mr: "M IH1 S T ER0", third: "TH ER1 D", seven: "S EH1 V AH0 N",
    b: "B IY1", x: "EH1 K S", ten: "T EH1 N", twelve: "T W EH1 L V", three: "TH R IY1", am: "AE1 M", twentieth: "T W EH1 N T IY0 AH0 TH" };
  const says = (text, words) => assert.equal(phonemes(text, dict), phonemes(words, dict), text);
  says("March 3rd, the 21st and 100th day.", "March third, the twenty first and one hundredth day.");
  assert.equal(phonemes("20th", dict), "twˈɛntiəθ");
  says("Gate B12, 10x, MP3", "Gate B twelve, ten x, MP three");
  says("At 8:00, 9:05 and 12:30.", "At eight o'clock, nine oh five and twelve thirty.");
  says("The 1990s and 1900s.", "The nineteen nineties and nineteen hundreds.");
  says("Dr. Okafor met Mr. Reyes. It was 72°F, then 20 °C.", "Doctor Okafor met mr Reyes. It was seventy two degrees Fahrenheit, then twenty degrees Celsius.");
  // a.m. and p.m. are letters; "a" alone would be the article. Keep the stop only at a sentence end.
  assert.equal(phonemes("7 a.m. third", dict), "sˈɛvən A ɛm θˈɜːɹd");
  assert.equal(phonemes("7 p.m. Third", dict), "sˈɛvən pi ɛm. θˈɜːɹd");
  assert.equal(phonemes("8:00 a.m. third", dict), phonemes("eight o'clock", dict) + " A ɛm θˈɜːɹd");
  assert.equal(phonemes("am third", dict), "ˈæm θˈɜːɹd");
  // Plain words, lowercase titles and words that only look like "am" keep their old reading.
  says("Main Dr. is long. I am 3 amps.", "Main dr. is long. I am three amps.");
  // A stray marker character in pasted text is skipped, never read as a phoneme span.
  assert.equal(phonemes("third\u0002 seven", dict), "θˈɜːɹd sˈɛvən");
});

test("Kokoro CPU convolution respects integer zero points and zero padding", () => {
  const x = { s: [1, 1, 3], d: Uint8Array.of(4, 5, 6) };
  const w = { s: [1, 1, 3], d: Uint8Array.of(4, 5, 6) };
  const result = conv([x, w, { d: [3] }, { d: [4] }], { strides: [1], dilations: [1], pads: [1, 1] });
  assert.deepEqual([...result.d], [5, 8, 3]);
});

test("cancelling a pending speech worker download cannot start a stale take", async () => {
  let complete, signal, disposed = false;
  const engine = createEngine("voice", { frame: start => {
    signal = start;
    return new Promise(resolve => { complete = resolve; });
  }});
  engine.setSmallModel(true);
  const result = engine.run({ prepare: true }, () => {});
  engine.cancel();
  assert.equal(signal.aborted, true);
  complete({ terminate() { disposed = true; } });
  await assert.rejects(result, { name: "AbortError" });
  assert.equal(disposed, true);
  assert.equal(engine.ready, false);
});

test("English numbers read decimals, grouped thousands, money and years the way people say them", () => {
  // With an empty dictionary every word is spelled, so comparing against the
  // expected words compares the normalized text itself.
  const says = (text, words) => assert.equal(phonemes(text, {}), phonemes(words, {}), text);
  says("3.14", "three point one four");
  says("0.5", "zero point five");
  says("3.50", "three point five zero");
  says("Pi is 3.14.", "Pi is three point one four.");
  says("1,000", "one thousand");
  says("12,000 people", "twelve thousand people");
  says("1,234,567", "one million two hundred thirty four thousand five hundred sixty seven");
  says("1,234,567,890", "one billion two hundred thirty four million five hundred sixty seven thousand eight hundred ninety");
  says("10,000.25", "ten thousand point two five");
  says("$1,250.50", "one thousand two hundred fifty dollars and fifty cents");
  says("$1,250.75, due in 14 days", "one thousand two hundred fifty dollars and seventy five cents, due in fourteen days");
  says("$1", "one dollar");
  says("$1.01", "one dollar and one cent");
  says("$20.00", "twenty dollars");
  says("$0.99", "ninety nine cents");
  says("$3.5", "three point five dollars");
  says("$5 million", "five million dollars");
  says("$1.5 Billion budget", "one point five billion dollars budget");
  says("$12,000", "twelve thousand dollars");
  says("In 1999 we left", "In nineteen ninety nine we left");
  says("1905", "nineteen oh five");
  says("1900", "nineteen hundred");
  says("2026", "two thousand twenty six");
  says("1000", "one thousand");
  // Not grouped thousands: lists, short groups and long groups keep their commas.
  says("1,2,3", "one, two, three");
  says("3,50", "three, fifty");
  says("1,0000", "one, zero zero zero zero");
  // Several dots are a version or address, not a decimal.
  says("1.2.3", "one point two point three");
  says("10.0.12", "ten point zero point twelve");
  says("007", "zero zero seven");
  says("1234567890", "one two three four five six seven eight nine zero");
});
