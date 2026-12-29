import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { narrate, review } from "../examples/local-media/narrate.mjs";
import { MAX_SPEECH_CHARS } from "../packages/tooldrawer/src/catalog.mjs";

const cues = "1\n00:00:00,100 --> 00:00:01,200\nThe ferry\nleaves now.\n\n2\n00:00:01,300 --> 00:00:02,000\nBring lunch.\n";
const heard = "The ferry leaves now. Bring lunch.";

test("compare every heard word across lines, ignoring case and punctuation", () => {
  assert.deepEqual(review("The ferry leaves now, bring lunch!", heard, cues, 2),
    { scriptWords: 6, transcriptWords: 6, firstDifference: null });
  assert.equal(review(heard + " Please.", heard, cues, 2).firstDifference, 7);
  assert.equal(review("The ferry leaves", heard, cues, 2).firstDifference, 4);
  assert.equal(review(heard.replace("now", "later"), heard, cues, 2).firstDifference, 4);
  const ferry = "Don't miss the ferry.";
  assert.deepEqual(review("Don’t miss the ferry!", ferry, "1\n00:00:00,000 --> 00:00:02,000\n" + ferry, 2),
    { scriptWords: 4, transcriptWords: 4, firstDifference: null });
});

test("reject missing, overlapping, out-of-range or inconsistent subtitles", () => {
  assert.throws(() => review(heard, heard, "", 2), /Missing subtitles/);
  assert.throws(() => review(heard, heard, cues.replace("01,300", "01,100"), 2), /non-overlapping/);
  assert.throws(() => review(heard, heard, cues, 1.8), /after the recording/);
  assert.throws(() => review(heard, heard, cues.replace("lunch", "dinner"), 2), /disagree/);
});

test("reject invalid scripts before creating files and never reuse an existing folder", async t => {
  const dir = await mkdtemp(join(tmpdir(), "narrate-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = join(dir, "my script.txt"), output = join(dir, "out");
  await assert.rejects(narrate(dir, output), /text file/);
  await writeFile(input, " \n");
  await assert.rejects(narrate(input, output), /nonempty/);
  await writeFile(input, Buffer.of(0xff));
  await assert.rejects(narrate(input, output), { code: "ERR_ENCODING_INVALID_ENCODED_DATA" });
  await writeFile(input, "a".repeat(MAX_SPEECH_CHARS + 1));
  await assert.rejects(narrate(input, output), /Split the script/);
  await writeFile(input, heard);
  await assert.rejects(narrate(input, output, "NoSuchVoice"), /voice/i);
  await assert.rejects(narrate(input, dir), { code: "EEXIST" });
  assert.deepEqual(await readdir(dir), ["my script.txt"]);
  assert.equal(await readFile(input, "utf8"), heard);
});
