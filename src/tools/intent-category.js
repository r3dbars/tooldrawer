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

export function classifyIntent(query) {
  const q = typeof query === 'string' ? query.slice(0, 500).toLowerCase() : ''
  for (const [name, re] of rules) if (re.test(q)) return name
  return 'unknown'
}
