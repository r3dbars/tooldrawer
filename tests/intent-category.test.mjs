import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyIntent, intentCategories } from '../src/tools/intent-category.js'

const cases = [
  ['Translate this letter into French', 'translation'],
  ['traducir subtítulos al inglés', 'translation'],
  ['Summarize this meeting', 'summarize'],
  ['resumir este artículo', 'summarize'],
  ['transcribe my voice memo', 'transcription'],
  ['add captions to a video', 'captions'],
  ['generate a lofi song', 'music_generation'],
  ['read this aloud', 'speech'],
  ['text to speech', 'speech'],
  ['read it out loud', 'speech'],
  ['speak this text', 'speech'],
  ['notes into audio', 'speech'],
  ['voice note to text', 'transcription'],
  ['speech to text', 'transcription'],
  ['label speakers in a podcast', 'audio'],
  ['turn a video into audio', 'audio'],
  ['scan invoice to text', 'document'],
  ['remove background noise from a podcast', 'audio'],
  ['trim a video', 'video'],
  ['upscale this photo', 'image'],
  ['make a scanned pdf searchable', 'document'],
  ['turn this csv into a chart', 'data'],
  ['動画を編集', 'video'],
  ['what is the weather', 'unknown'],
]

test('classifies broad intents', () => {
  for (const [q, want] of cases) assert.equal(classifyIntent(q), want, q)
})

test('falls back to unknown for empty or non-string input', () => {
  for (const q of ['', null, undefined, 42, {}]) assert.equal(classifyIntent(q), 'unknown')
})

test('returns only fixed category names, never query text', () => {
  const secret = 'Translate my SSN 123-45-6789 for jane@example.com'
  const out = classifyIntent(secret)
  assert.ok(intentCategories.includes(out))
  assert.ok(!out.includes('123') && !out.includes('@'))
})

test('category list is fixed and ends with unknown', () => {
  assert.equal(new Set(intentCategories).size, intentCategories.length)
  assert.equal(intentCategories.at(-1), 'unknown')
})
