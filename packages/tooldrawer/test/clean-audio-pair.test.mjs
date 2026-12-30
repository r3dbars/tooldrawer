import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openAudio } from "../src/core/audio.mjs";
import { wavHeader } from "../src/shared/encode-wav.js";

test("cleaning keeps a reversed mic only when the entire stereo WAV cancels", async t => {
  const dir = await mkdtemp(join(tmpdir(), "clean-pair-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "pair.wav");
  const frames = 65537;
  const wav = Buffer.alloc(44 + 4 * frames);
  Buffer.from(wavHeader(4 * frames, 48000, 2)).copy(wav);
  for (let i = 0; i < frames; i++) {
    const left = i % 2 ? -8192 : 8192;
    wav.writeInt16LE(left, 44 + i * 4);
    wav.writeInt16LE(-left + (i % 2), 46 + i * 4);
  }
  async function read(recoverInverted) {
    await writeFile(path, wav);
    const audio = await openAudio(path, 48000, { recoverInverted });
    const samples = [];
    for await (const block of audio.blocks) samples.push(...block);
    return samples;
  }
  assert.deepEqual((await read(false)).slice(0, 2), [0, 1 / 65536]);
  assert.deepEqual((await read(true)).slice(0, 2), [0.25, -0.25]);
  wav.writeInt16LE(0, wav.length - 2);
  const independent = await read(true);
  assert.deepEqual(independent.slice(0, 2), [0, 1 / 65536]);
  assert.equal(independent.at(-1), 0.125);
});
