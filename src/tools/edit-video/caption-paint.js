// Seconds on the video being captioned. An edited video must come with times
// measured after its cuts, never the original recording's clock.
import { remapWords } from "./cut-ranges.js";

export function readWordTimes(json, length, fromVtt = false) {
  const list = Array.isArray(json) ? json : json?.words;
  const invalid = () => { throw Object.assign(new Error("Choose timed words for this video. Check that each word has text, start and end times in seconds."), { plain: true, code: "unsupported_format" }); };
  if (!Array.isArray(list) || !list.length || list.length > 30000) invalid();
  // A single WebVTT tick can outlast the whole clip. Redistribute only
  // estimated words that would start too late. Keep JSON timings strict.
  if (fromVtt && length > 0 && length < 0.001 && list[0]?.start === 0 &&
      list.at(-1)?.end === 0.001 && list.at(-1).start >= length) {
    const words = readWordTimes(list, 0.001);
    const step = length / list.length;
    return words.map(({ text }, i) => ({ text, start: i * step, end: i + 1 === words.length ? length : (i + 1) * step }));
  }
  return list.map((item, i) => {
    const { text, start, end } = item ?? {};
    if (typeof text !== "string" || !text.trim() || text.length > 128 || !Number.isFinite(start) ||
        !Number.isFinite(end) || start < 0 || end <= start || start >= length || end > length + 0.1 ||
        i && start <= list[i - 1].start) invalid();
    return { text: text.trim(), start, end: Math.min(end, length) };
  });
}

export const styles = [
  ["solo", "One word", 2], ["mark", "Highlight", 0], ["sing", "Karaoke", 1],
  ["stack", "Stack", 3], ["serif", "Editorial", 0], ["classic", "Classic", 4],
];
export const colors = [["Gold", "#ffdc41"], ["Mint", "#77ffbc"], ["Pink", "#ff98d1"], ["Sky", "#92e4ff"], ["White", "#ffffff"]];

function captionWords(words, { kept, length } = {}) {
  const timed = kept?.length ? remapWords(words, kept, length) : words;
  return (timed ?? []).filter(word => typeof word?.text === "string" && word.text.trim()
    && Number.isFinite(word.start) && Number.isFinite(word.end) && word.end > word.start);
}

// Short, steady lines. Never carry a phrase through a pause or put the
// previous sentence above the first words of the next one.
export function phrases(words, options = {}) {
  const list = captionWords(words, options);
  const { maxWords = 5, maxLines = 2 } = options;
  const cues = [];
  for (let i = 0; i < list.length;) {
    const first = i++;
    let size = list[first].text.length;
    while (i < list.length && i - first < maxWords && size + list[i].text.length < 28 &&
      list[i].start - list[i - 1].end < 0.52 && !/[.!?…]["’”']?$/.test(list[i - 1].text)) {
      size += 1 + list[i++].text.length;
    }
    const group = list.slice(first, i);
    let split = group.length, best = Infinity;
    if (maxLines > 1 && (group.length > 3 || size > 15)) {
      for (let k = 1, n = 0; k < group.length; k++) {
        n += group[k - 1].text.length + 1;
        const gap = Math.abs(n * 2 - size - 1);
        if (gap < best) { best = gap; split = k; }
      }
    }
    const lines = [group.slice(0, split)];
    if (split < group.length) lines.push(group.slice(split));
    for (const word of group) cues.push({ word, lines });
  }
  return cues;
}

export function cueAt(cues, time, style) {
  let a = 0, b = cues.length;
  while (a < b) {
    const mid = (a + b) >>> 1;
    if (cues[mid].word.start <= time) a = mid + 1;
    else b = mid;
  }
  const cue = cues[a - 1];
  // A line that will still be on screen for the next word should not blink.
  const sameLine = style && style !== "solo" && cue && cue.lines === cues[a]?.lines;
  return cue && (sameLine || time < cue.word.end + 0.16) ? cue : null;
}

// Both the transparent preview and the encoded picture call this painter.
// Work in display pixels after rotation. Measure the entire line before
// drawing any of it so highlighting a word never moves its neighbours.
// Returns where the words are, as fractions of the picture: the middle of the
// block from the top, its height and its width.
export function paint(g, cue, time, style, ink, motion = true, position, options = {}) {
  if (!cue) return;
  const { width, height } = g.canvas;
  const solo = style === "solo", mark = style === "mark", stack = style === "stack",
    serif = style === "serif", classic = style === "classic", sing = style === "sing";
  const lines = solo ? [[cue.word]] : cue.lines;
  const size = options.fontSize ?? Math.min(width, height * 0.84) * (solo ? 0.158 : serif ? 0.115 : classic ? 0.068 : 0.09);
  const face = options.font ?? (serif ? "Georgia,serif" : "InterLocal,system-ui,sans-serif");
  const font = active => (solo || serif && active ? "italic " : "") +
    (serif ? 400 : classic ? 600 : 900) + " " + size + "px " + face;
  const age = Math.max(0, time - cue.word.start);
  const gap = size * (mark ? 0.36 : 0.22);
  g.save();
  g.textBaseline = "middle";
  g.textAlign = "center";
  g.lineJoin = "round";
  g.font = font(false);
  const rows = lines.map(line => {
    const parts = line.map(word => {
      const text = solo || mark || stack ? word.text.toUpperCase() : word.text;
      return { word, text, width: g.measureText(text).width };
    });
    return { parts, span: parts.reduce((s, part) => s + part.width, gap * (parts.length - 1)) };
  });
  const scale = Math.min(1, ...rows.map(r => width * (1 - 2 * (options.safeMargin ?? 0.065)) / (r.span + size * 0.3)));
  const span = Math.max(...rows.map(r => r.span));
  const tall = scale * (rows.length * size * 1.24 + (solo ? span * 0.085 : 0)) / height;
  // Wide pictures start low, below the speaker's mouth. Keep the whole block in
  // the picture, or centered when it is taller than that.
  const room = Math.max(0, 0.48 - tall / 2);
  const at = 0.5 + Math.max(-room, Math.min(room, (position ?? (width > height ? 0.86 : classic ? 0.79 : 0.705)) - 0.5));
  g.translate(width / 2, height * at);
  g.scale(scale, scale);
  if (solo) {
    const pop = motion ? 1 - 0.2 * Math.exp(-age * 19) * Math.cos(age * 32) : 1;
    g.rotate(-0.085);
    g.scale(pop, pop);
  }
  const box = (x, y, w, color) => {
    g.fillStyle = color;
    g.beginPath();
    g.roundRect(x - w / 2, y - size * 0.61, w, size * 1.22, size * 0.15);
    g.fill();
  };
  rows.forEach(({ parts, span }, row) => {
    const y = (row - (rows.length - 1) / 2) * size * 1.24;
    if (classic) box(0, y, span + size * 0.55, "rgba(12,12,16,.88)");
    let x = -span / 2;
    for (const { word, text, width: w } of parts) {
      if (stack && word.start > time) break;
      const active = word === cue.word;
      g.save();
      g.translate(x + w / 2, y);
      if (stack && active && motion) g.translate(0, size * 0.25 * Math.exp(-age * 28));
      if (mark && active) box(0, 0, w + size * 0.24, ink);
      g.font = font(active);
      // Words with no box behind them need a dark edge to read on a bright picture.
      if (!classic && !(mark && active)) {
        g.strokeStyle = "#15121d";
        g.lineWidth = size * (serif ? 0.075 : 0.102);
        g.strokeText(text, 0, 0, w);
      }
      const accent = solo || classic || sing && word.start <= time || serif && active || stack && row === rows.length - 1;
      g.fillStyle = mark && active ? "#15121d" : accent ? ink : (options.textColor ?? "#fff");
      g.fillText(text, 0, 0, w);
      g.restore();
      x += w + gap;
    }
  });
  g.restore();
  return { at, tall, wide: scale * (span + size * 0.3) / width };
}


export function captionPosition(position, split, wide) {
  if (position === "top") return 0.22;
  // Never above where a wide picture starts on its own.
  if (position === "bottom") return wide ? 0.86 : 0.79;
  if (position === "center" || split) return 0.5;
}
