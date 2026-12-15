// Broad, fixed task intents. Returns only a category name, never query text.
// Order matters: the first matching rule wins.
const rules = [
  ['translation', /translat|traduc|tradu|übersetz|翻訳|翻译/],
  ['summarize', /summar|tl;?dr|resum|zusammenfass|要約|总结|摘要/],
  ['transcription', /transcri|dictat|\b(?:voice|speech|audio|recording).*to (?:text|notes?)\b|write (?:down|out) what|mitschrift|文字起こし|转录/],
  ['captions', /caption|subtit|untertitel|sous-titr|字幕/],
  ['music_generation', /music|song|melod|beat|música|musique|musik|音楽|音乐/],
  ['speech', /aloud|out loud|tts|narrat|\bspeak\b|to speech|\b(?:text|note).*to (?:an? )?(?:audio|mp3)|(?:listen to|audio version of) (?:\w+ ){0,3}notes|\bvoice|voz|vorlesen|読み上げ|朗读/],
  ['audio', /audio|sound|noise|podcast|bleep|sonido|bruit|音声|音频/],
  ['video', /video|\bclips?\b|movie|film|vídeo|vidéo|動画|视频/],
  ['image', /image|photo|picture|cutout|background|upscale|blur|foto|bild|画像|图片/],
  ['document', /pdf|ocr|scan|\bforms?\b|redact|receipt|document|dokument|書類|文档/],
  ['data', /spreadsheet|csv|excel|chart|table|tabelle|表/],
]

export const intentCategories = [...rules.map(r => r[0]), 'unknown']

const MAYBE_RE = {
  2: /\b(?:voice|speech|audio|recording).*to (?:text|notes?)\b/,
  5: /\bspeak\b|\bvoice|\b(?:text|note).*to (?:an? )?(?:audio|mp3)|(?:listen to|audio version of) (?:\w+ ){0,3}notes/,
  7: /\bclips?\b/,
  9: /\bforms?\b/,
}

// ASCII Aho-Corasick automaton over [other, a..z, ' ', '-', ';'] (30 symbols, stride 32).
const AC_ALPHA = 32
const AC_SYMS = 30
const CHAR_MAP = new Uint8Array(128)
for (let c = 97; c <= 122; c++) CHAR_MAP[c] = c - 96
for (let c = 65; c <= 90; c++) CHAR_MAP[c] = c - 64
CHAR_MAP[32] = 27
CHAR_MAP[45] = 28
CHAR_MAP[59] = 29

let acTrans, acExact, acMaybe

function initAC() {
  const exactPats = [
    'translat|tradu',
    'summar|tldr|tl;dr|resum|zusammenfass',
    'transcri|dictat|write down what|write out what|mitschrift',
    'caption|subtit|untertitel|sous-titr',
    'music|song|melod|beat|musique|musik',
    'aloud|out loud|tts|narrat|to speech|voz|vorlesen',
    'audio|sound|noise|podcast|bleep|sonido|bruit',
    'video|movie|film',
    'image|photo|picture|cutout|background|upscale|blur|foto|bild',
    'pdf|ocr|scan|redact|receipt|document|dokument',
    'spreadsheet|csv|excel|chart|table|tabelle',
  ]
  const maybePats = [
    [2, 'to text|to note'],
    [5, 'speak|voice|notes|to a|to m'],
    [7, 'clip'],
    [9, 'form'],
  ]
  const next = [new Int32Array(AC_SYMS).fill(-1)]
  const exact = [0]
  const maybe = [0]
  const addPat = (pat, bit, target) => {
    let s = 0
    for (let k = 0; k < pat.length; k++) {
      const sym = CHAR_MAP[pat.charCodeAt(k)]
      let ns = next[s][sym]
      if (ns === -1) {
        ns = next.length
        next[s][sym] = ns
        next.push(new Int32Array(AC_SYMS).fill(-1))
        exact.push(0)
        maybe.push(0)
      }
      s = ns
    }
    target[s] |= bit
  }
  for (let i = 0; i < exactPats.length; i++) {
    for (const pat of exactPats[i].split('|')) addPat(pat, 1 << i, exact)
  }
  for (let i = 0; i < maybePats.length; i++) {
    const bit = 1 << maybePats[i][0]
    for (const pat of maybePats[i][1].split('|')) addPat(pat, bit, maybe)
  }

  const nStates = next.length
  const trans = new Int32Array(nStates * AC_ALPHA)
  const fail = new Int32Array(nStates)
  const queue = []
  for (let sym = 0; sym < AC_SYMS; sym++) {
    const ns = next[0][sym]
    if (ns !== -1) {
      trans[sym] = ns
      queue.push(ns)
    }
  }
  for (let head = 0; head < queue.length; head++) {
    const s = queue[head]
    const f = fail[s]
    exact[s] |= exact[f]
    maybe[s] |= maybe[f]
    const sOff = s << 5
    const fOff = f << 5
    for (let sym = 0; sym < AC_SYMS; sym++) {
      const ns = next[s][sym]
      if (ns !== -1) {
        trans[sOff + sym] = ns
        fail[ns] = trans[fOff + sym]
        queue.push(ns)
      } else {
        trans[sOff + sym] = trans[fOff + sym]
      }
    }
  }
  acTrans = trans
  acExact = new Int32Array(exact)
  acMaybe = new Int32Array(maybe)
}

export function classifyIntent(query) {
  if (typeof query !== 'string' || !query.length) return 'unknown'
  if (!acTrans) initAC()
  const len = query.length > 500 ? 500 : query.length
  const trans = acTrans
  const outExact = acExact
  const outMaybe = acMaybe
  let state = 0
  let exactMask = 0
  let maybeMask = 0
  for (let i = 0; i < len; i++) {
    const c = query.charCodeAt(i)
    if (c >= 128) {
      const q = (query.length > 500 ? query.slice(0, 500) : query).toLowerCase()
      for (let r = 0; r < rules.length; r++) if (rules[r][1].test(q)) return rules[r][0]
      return 'unknown'
    }
    state = trans[(state << 5) + CHAR_MAP[c]]
    exactMask |= outExact[state]
    maybeMask |= outMaybe[state]
  }
  const bestExact = exactMask ? 31 - Math.clz32(exactMask & -exactMask) : 11
  let m = maybeMask & ((1 << bestExact) - 1)
  if (m) {
    const q = (query.length > 500 ? query.slice(0, 500) : query).toLowerCase()
    while (m) {
      const bit = m & -m
      const idx = 31 - Math.clz32(bit)
      m ^= bit
      if (MAYBE_RE[idx].test(q)) return intentCategories[idx]
    }
  }
  return intentCategories[bestExact]
}
