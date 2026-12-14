// Black-box test: starts the real local speech server over stdio and drives it
// with the MCP client SDK. Synthesis is real, so calls get generous timeouts.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.join(here, 'server.mjs');
const CALL_TIMEOUT = 10 * 60 * 1000;
const TEST_TIMEOUT = CALL_TIMEOUT + 60 * 1000;
const TEXT = 'The quick brown fox jumps over the lazy dog. This is a local speech test.';

let dir;
let client;
let transport;
let stderr = '';
const takes = {};

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

function parseWav(buf) {
  assert.ok(Buffer.isBuffer(buf), 'WAV must be a buffer');
  assert.ok(buf.length > 44, `WAV too small: ${buf.length} bytes`);
  assert.equal(buf.toString('ascii', 0, 4), 'RIFF', 'missing RIFF header');
  assert.equal(buf.toString('ascii', 8, 12), 'WAVE', 'missing WAVE marker');
  let fmt;
  let data;
  let off = 12;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === 'fmt ') {
      fmt = {
        format: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bitsPerSample: buf.readUInt16LE(body + 14),
      };
    } else if (id === 'data') {
      data = buf.subarray(body, Math.min(body + size, buf.length));
    }
    off = body + size + (size % 2);
  }
  assert.ok(fmt, 'missing fmt chunk');
  assert.ok(data && data.length > 0, 'missing or empty data chunk');
  assert.ok([1, 3].includes(fmt.format), `not PCM/float WAV (format ${fmt.format})`);
  assert.ok(fmt.channels >= 1, 'no channels');
  assert.ok(fmt.sampleRate >= 8000 && fmt.sampleRate <= 192000, `odd sample rate ${fmt.sampleRate}`);
  const bytes = fmt.bitsPerSample / 8;
  const frames = data.length / (bytes * fmt.channels);
  // Real audio: a meaningful share of samples must be non-silent.
  const count = Math.floor(data.length / bytes);
  let loud = 0;
  let peak = 0;
  for (let i = 0; i < count; i++) {
    let v;
    if (fmt.format === 3 && bytes === 4) v = data.readFloatLE(i * 4);
    else if (bytes === 2) v = data.readInt16LE(i * 2) / 32768;
    else if (bytes === 4) v = data.readInt32LE(i * 4) / 2147483648;
    else if (bytes === 1) v = (data[i] - 128) / 128;
    else assert.fail(`unsupported bit depth ${fmt.bitsPerSample}`);
    const a = Math.abs(v);
    if (a > peak) peak = a;
    if (a > 0.01) loud++;
  }
  assert.ok(peak > 0.05, `audio looks silent (peak ${peak})`);
  assert.ok(loud / count > 0.05, `audio mostly silent (${loud}/${count} samples above 1%)`);
  return { ...fmt, frames, durationSec: frames / fmt.sampleRate };
}

async function call(name, args) {
  return client.callTool({ name, arguments: args }, undefined, { timeout: CALL_TIMEOUT });
}

async function speak(args) {
  const res = await call('text_to_speech', args);
  assert.ok(!res.isError, `text_to_speech failed: ${JSON.stringify(res.content)}\n${stderr}`);
  const sc = res.structuredContent;
  assert.ok(sc, 'text_to_speech must return structuredContent');
  for (const key of ['takeId', 'path', 'voice', 'speed', 'durationSec', 'sha256']) {
    assert.ok(key in sc, `structuredContent missing ${key}`);
  }
  assert.equal(typeof sc.takeId, 'string');
  assert.ok(sc.takeId.length > 0);
  assert.ok(path.isAbsolute(sc.path), `path not absolute: ${sc.path}`);
  assert.match(sc.path, /\.wav$/i);
  assert.ok(
    path.resolve(sc.path).startsWith(path.resolve(dir) + path.sep),
    `take ${sc.path} not under TD_SPEECH_DIR ${dir}`,
  );
  const buf = await readFile(sc.path);
  assert.equal(sc.sha256, sha256(buf), 'sha256 does not match file');
  const wav = parseWav(buf);
  assert.equal(typeof sc.durationSec, 'number');
  assert.ok(Math.abs(sc.durationSec - wav.durationSec) < 0.05,
    `durationSec ${sc.durationSec} vs WAV ${wav.durationSec}`);
  assert.ok(wav.durationSec > 1, `speech too short: ${wav.durationSec}s`);
  return { ...sc, buf, wav };
}

async function expectRejected(name, args, label) {
  let res;
  try {
    res = await call(name, args);
  } catch (err) {
    return err; // protocol-level validation error is acceptable
  }
  assert.ok(res.isError, `${label}: expected an error, got ${JSON.stringify(res.structuredContent ?? res.content)}`);
  assert.ok(!res.structuredContent?.path, `${label}: error result must not report a take`);
  return res;
}

function metaAudioBase64(meta) {
  const a = meta?.audio;
  if (typeof a === 'string') return a;
  return a?.data ?? a?.blob ?? a?.base64;
}

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'td-speech-test-'));
  transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverPath],
    cwd: here,
    env: { ...process.env, TD_SPEECH_DIR: dir },
    stderr: 'pipe',
  });
  transport.stderr?.on('data', (d) => { stderr = (stderr + d).slice(-8000); });
  client = new Client({ name: 'speech-test', version: '0.0.0' });
  await client.connect(transport);
});

after(async () => {
  await client?.close().catch(() => {});
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('lists text_to_speech and open_speech', async () => {
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name);
  assert.ok(names.includes('text_to_speech'), `tools: ${names}`);
  assert.ok(names.includes('open_speech'), `tools: ${names}`);
});

test('text_to_speech makes a female take as a real WAV', { timeout: TEST_TIMEOUT }, async () => {
  const t = await speak({ text: TEXT, voice: 'female', speed: 1 });
  assert.equal(t.voice, 'af_heart');
  assert.equal(t.speed, 1);
  takes.first = t;
});

test('follow-up by takeId changes voice and speed without overwriting', { timeout: TEST_TIMEOUT }, async () => {
  assert.ok(takes.first, 'first take required');
  const t = await speak({ takeId: takes.first.takeId, voice: 'british female', speed: 1.2 });
  assert.equal(t.voice, 'bf_emma');
  assert.equal(t.speed, 1.2);
  assert.notEqual(t.takeId, takes.first.takeId, 'follow-up must be a new take');
  assert.notEqual(path.resolve(t.path), path.resolve(takes.first.path), 'follow-up must use a new file');
  assert.notEqual(t.sha256, takes.first.sha256, 'audio should change');
  const original = await readFile(takes.first.path);
  assert.equal(sha256(original), takes.first.sha256, 'original take was overwritten');
  takes.second = t;
});

test('speed-only follow-up keeps the voice and changes pacing', { timeout: TEST_TIMEOUT }, async () => {
  assert.ok(takes.second, 'second take required');
  const t = await speak({ takeId: takes.second.takeId, speed: 0.8 });
  assert.equal(t.voice, 'bf_emma', 'voice should carry over from source take');
  assert.equal(t.speed, 0.8);
  assert.notEqual(t.takeId, takes.second.takeId);
  assert.notEqual(path.resolve(t.path), path.resolve(takes.second.path));
  assert.ok(t.durationSec > takes.second.durationSec,
    `slower take should be longer: ${t.durationSec}s vs ${takes.second.durationSec}s`);
  for (const prev of [takes.first, takes.second]) {
    assert.equal(sha256(await readFile(prev.path)), prev.sha256, `${prev.takeId} was overwritten`);
  }
  takes.third = t;
});

test('rejects invalid input', { timeout: TEST_TIMEOUT }, async () => {
  await expectRejected('text_to_speech', {}, 'no text or takeId');
  await expectRejected('text_to_speech', { text: '' }, 'empty text');
  await expectRejected('text_to_speech', { text: '   ' }, 'blank text');
  await expectRejected('text_to_speech', { text: TEXT, voice: 'definitely-not-a-voice' }, 'unknown voice');
  await expectRejected('text_to_speech', { text: TEXT, speed: 0 }, 'zero speed');
  await expectRejected('text_to_speech', { text: TEXT, speed: -1 }, 'negative speed');
  await expectRejected('text_to_speech', { text: TEXT, speed: 100 }, 'huge speed');
  await expectRejected('text_to_speech', { takeId: 'no-such-take' }, 'unknown takeId');
  await expectRejected('text_to_speech', { takeId: '../../etc/passwd' }, 'path-like takeId');
  await expectRejected('open_speech', { takeId: 'no-such-take' }, 'open unknown take');
  await expectRejected('open_speech', {}, 'open without takeId');
  await assert.rejects(
    client.readResource({ uri: 'speech://takes/no-such-take' }),
    'reading an unknown take resource should fail',
  );
});

test('resources/read returns the take WAV as a blob', { timeout: TEST_TIMEOUT }, async () => {
  assert.ok(takes.first, 'first take required');
  const uri = `speech://takes/${takes.first.takeId}`;
  const res = await client.readResource({ uri });
  assert.ok(res.contents?.length >= 1, 'no resource contents');
  const c = res.contents[0];
  assert.equal(c.uri, uri);
  assert.match(c.mimeType ?? '', /wav/i);
  assert.equal(typeof c.blob, 'string', 'resource must be a base64 blob');
  const buf = Buffer.from(c.blob, 'base64');
  assert.equal(sha256(buf), takes.first.sha256, 'resource bytes differ from take file');
  parseWav(buf);
});

test('open_speech returns take details and inline WAV audio', { timeout: TEST_TIMEOUT }, async () => {
  assert.ok(takes.second, 'second take required');
  const res = await call('open_speech', { takeId: takes.second.takeId });
  assert.ok(!res.isError, `open_speech failed: ${JSON.stringify(res.content)}`);
  const sc = res.structuredContent;
  assert.ok(sc, 'open_speech must return structuredContent');
  assert.equal(sc.takeId, takes.second.takeId);
  assert.equal(sc.text, TEXT, 'follow-up take should keep the source text');
  assert.equal(sc.voice, 'bf_emma');
  assert.equal(sc.speed, 1.2);
  const b64 = metaAudioBase64(res._meta);
  assert.equal(typeof b64, 'string', `_meta.audio missing: ${JSON.stringify(Object.keys(res._meta ?? {}))}`);
  const buf = Buffer.from(b64, 'base64');
  assert.equal(sha256(buf), takes.second.sha256, '_meta.audio differs from take file');
  parseWav(buf);
});

test('identical requests reuse a verified take, changed files are never returned', {timeout:TEST_TIMEOUT}, async()=>{
  const {writeFile}=await import('node:fs/promises');
  const original=takes.first;
  const again=await speak({text:TEXT,voice:'Heart'});
  assert.equal(again.takeId,original.takeId);
  await writeFile(original.path,'changed');
  const [one,two]=await Promise.all([speak({text:TEXT}),speak({text:TEXT})]);
  assert.notEqual(one.takeId,original.takeId);
  assert.equal(one.takeId,two.takeId);
  assert.equal(await readFile(original.path,'utf8'),'changed');
});
