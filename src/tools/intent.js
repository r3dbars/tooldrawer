import { searchCatalog } from "../worker/catalog.js";

export function intentFor(query) {
  const low = (typeof query === "string" ? query : String(query)).toLowerCase();
  const len = low.length;
  if (!len) return null;
  let d = intentFor._d;
  if (!d) {
    const wm = new Map();
    const banks = [
      [
        "pdf scan scanned screenshot image photo picture printed document jpg jpeg png",
        "audio speech video recording meeting interview voice voicemail podcast mp3 mp4 m4a wav webm mov",
        "pdf book ebook textbook article markdown chapter chapters",
        "denoise noise noisy hiss hum buzz chatter static",
        "clean",
        "aloud narrate",
        "loud listen read speech",
        "transcribe",
        "spoken txt text write type",
        "dictate",
        "talk",
        "mic speak",
        "note notes typing",
        "appear",
        "hear listen play",
        "reply answer draft email typo typos",
        "wrote",
        "cover hide mask",
        "scribble paint black",
        "name names personal signature signatures number numbers address",
        "receipt receipts invoice invoices",
        "spent total totals purchase purchases",
        "table ocr",
        "cells rows columns",
        "intro outro",
        "second seconds just only drop cut",
        "heatmap attention saliency gaze",
        "heat eye first",
        "chart charts figure figures graph graphs plot plots illustration illustrations",
        "table tables",
        "screenshot screenshots",
      ],
      [
        "grab magic",
        "whiteboard straighten perspective deskew",
        "board",
        "gesture",
        "thumb thumbs take takes",
        "false",
        "dumpling",
        "animated reaction",
        "coloring colouring stencil tracing",
        "art",
        "retouch inpaint eraser leash",
        "",
        "changed",
        "recipient proposal",
        "client",
        "thread",
        "history handoff messages",
        "upscale",
        "resolution",
        "enlarge sharpen bigger 3x",
        "cluster themes",
        "topic",
        "notes ideas feedback",
        "group sort organize organise",
        "youtube",
        "caption captions subtitle subtitles",
      ],
      [
        "voicemail",
        "tts voiceover speak",
        "over",
        "audiobook",
        "dictation stt transcription transcribe",
        "read transcript",
        "ocr",
        "editable",
        "csv excel spreadsheet",
        "sheets sheet extract",
        "srt vtt webvtt",
        "redact",
        "black",
        "transparent sticker stickers cutout",
        "cut",
        "background",
        "soundbite snippet",
        "bite make save cut clip",
        "",
        "trim",
        "book",
      ],
    ];
    for (let b = 0; b < 3; b++) {
      const rows = banks[b];
      for (let bit = 0; bit < rows.length; bit++) {
        if (!rows[bit]) continue;
        const m = 1 << bit;
        for (const w of rows[bit].split(" ")) {
          let e = wm.get(w);
          if (!e) { e = [0, 0, 0]; wm.set(w, e); }
          e[b] |= m;
        }
      }
    }

    const pfx = new Map();
    const pfxC0 = new Uint8Array(128);
    const addPfx = (p, b0, b1, b2) => {
      pfxC0[p.charCodeAt(0)] = 1;
      const k = (p.charCodeAt(0) << 16) | (p.charCodeAt(1) << 8) | p.charCodeAt(2);
      const list = pfx.get(k);
      if (list) list.push([p, b0, b1, b2]);
      else pfx.set(k, [[p, b0, b1, b2]]);
    };
    for (const p of ["trim", "shorten", "reduce", "tighten"]) addPfx(p, 1 << 4, 0, 0);
    addPfx("cut", 1 << 4, 0, 1 << 18);
    addPfx("remove", 1 << 4, 1 << 11, 1 << 12);
    for (const p of ["check", "verify", "confirm"]) addPfx(p, 1 << 8, 0, 0);
    for (const p of ["tap", "select", "pick", "lift", "isolate"]) addPfx(p, 0, 1 << 0, 0);
    addPfx("selfie", 0, 1 << 7, 0);
    addPfx("erase", 0, 1 << 11, 0);
    addPfx("compare", 0, 1 << 12, 0);
    addPfx("transcri", 0, 1 << 26, 0);
    for (const p of ["copy", "get", "read", "extract", "grab"]) addPfx(p, 0, 0, 1 << 7);
    addPfx("receipt", 0, 0, 1 << 9);
    for (const p of ["hide", "blur", "mask", "cover"]) addPfx(p, 0, 0, 1 << 12);
    for (const p of ["find", "save"]) addPfx(p, 0, 0, 1 << 18);

    const r = [
      /\b(?:clean (?:up )?(?:audio|.*recording)|(?:trim|cut|shorten|remove|reduce|tighten).*?(?:pauses?|silence|gaps?|dead air))\b/, // 0 clean
      /\b(?:out loud|listen to(?! .*(?:recording|meeting|memo|audio|video|article .*pasted))|read .*to me|(?:in)?to speech)\b/, // 1 read
      /\b(?:spoken words|(?:in)?to (?:plain )?te?xt|write down|type out|(?:check|verify|confirm).*quotes?)\b/, // 2 text
      /\btalk to type\b/, // 3
      /\bwords appear\b/, // 4
      /\bwhat you wrote\b/, // 5
      /\b(?:scribble over|paint over|black out)\b/, // 6
      /\b(?:seconds? of|just the audio|only the audio|drop the first|cut the last)\b/, // 7
      /\b(?:heat map|catch(?:es)? (?:the|my) eye|look first)\b/, // 8
      /\btables? as images\b/, // 9
      /\b(?:grab (?:an? |one |that |the )?(?:item|object|anything)|magic touch|(?:tap|select|pick|lift|isolate).*?(?:object|item|subject|one thing)|tap to cut)\b/, // 10
      /\b(?:white board|board photo|board picture)\b/, // 11
      /\b(?:thumbs? up|good takes?|video takes?|take markers?|best takes?|marked takes?)\b/, // 12
      /\bfalse starts?\b/, // 13
      /\b(?:animated sticker|reaction gif|selfie.*gif)\b/, // 14
      /\bline art\b/, // 15
      /\b(?:remove|erase).*?(?:distraction|object)\b/, // 16
      /\b(?:compare.*(?:versions|revisions|estimates|drafts)|what changed)\b/, // 17
      /\b(?:wrong client|client names?)\b/, // 18
      /\b(?:chat history|conversation handoff|relevant messages)\b/, // 19
      /\bsuper resolution\b/, // 20
      /\bhigher resolution\b/, // 21
      /\bby topic\b/, // 22
      /\bvoice over\b/, // 23
      /\baudio book\b/, // 24
      /\b(?:read .*voicemail|(?:a|written) transcript)\b/, // 25
      /\b(?:(?:copy|get|read|extract|grab).*?(?:words|text)|editable text)\b/, // 26
      /\b(?:google sheets|into a sheet|extract .*tables?|receipts?.*totals?)\b/, // 27
      /\b(?:black out|(?:remove|hide|blur|mask|cover).*(?:email|phone|address|name|contact|personal|sensitive|number))\b/, // 28
      /\bcut out .*photo\b/, // 29
      /\b(?:erase|remove) (?:the )?background(?! music)\b/, // 30
      /\b(?:sound bite|(?:make|save|cut) .*clip|^clip the)\b/, // 31
      /\b(?:find|save|cut).*(?:quote|moment|part)\b/, // 32
    ];
    d = intentFor._d = { wm, pfx, pfxC0, r, norm: /[\W_]+/g };
  }

  const { wm, pfx, pfxC0, r, norm } = d;
  let m0 = 0, m1 = 0, m2 = 0, words = 0;
  let i = 0;
  while (i < len) {
    let c = low.charCodeAt(i);
    if (!((c >= 97 && c <= 122) || (c >= 48 && c <= 57))) { i++; continue; }
    const start = i;
    i++;
    while (i < len) {
      c = low.charCodeAt(i);
      if (!((c >= 97 && c <= 122) || (c >= 48 && c <= 57))) break;
      i++;
    }
    words = 1;
    const w = low.slice(start, i);
    const e = wm.get(w);
    if (e) { m0 |= e[0]; m1 |= e[1]; m2 |= e[2]; }
    if (i - start >= 3) {
      const c0 = low.charCodeAt(start);
      if (pfxC0[c0]) {
        const list = pfx.get((c0 << 16) | (low.charCodeAt(start + 1) << 8) | low.charCodeAt(start + 2));
        if (list) {
          for (let k = 0; k < list.length; k++) {
            const pe = list[k];
            if (w.startsWith(pe[0])) { m0 |= pe[1]; m1 |= pe[2]; m2 |= pe[3]; }
          }
        }
      }
    }
  }
  if (!words) return null;

  let q = null;
  const page = (m0 & 1) !== 0;
  const audio = (m0 & 2) !== 0;
  const book = (m0 & 4) !== 0;
  let clean = -1, read = -1, text = -1;
  const test = (idx) => r[idx].test(q ?? (q = low.replace(norm, " ").trim()));
  const isClean = () => clean >= 0 ? clean === 1 : (clean = ((m0 & 8) !== 0 || ((m0 & 16) !== 0 && test(0))) ? 1 : 0) === 1;
  const isRead = () => read >= 0 ? read === 1 : (read = ((m0 & 32) !== 0 || ((m0 & 64) !== 0 && test(1))) ? 1 : 0) === 1;
  const isText = () => text >= 0 ? text === 1 : (text = ((m0 & 128) !== 0 || ((m0 & 256) !== 0 && test(2))) ? 1 : 0) === 1;

  // A request to listen to a draft differs from turning speech into a draft.
  if ((m0 & 512) || ((m0 & 1024) && test(3)) || ((m0 & 2048) && ((m0 & 4096) || ((m0 & 8192) && test(4))))) return "transcribe";
  if ((m0 & 16384) && !audio && !book && ((m0 & 32768) || ((m0 & 65536) && test(5)))) return "voice";
  if ((m0 & 524288) && ((m0 & 131072) || ((m0 & 262144) && test(6)))) return "redact";
  if (((m0 & 1048576) && (m0 & 2097152)) || ((m0 & 4194304) && (m0 & 8388608))) return "spreadsheet";
  if (audio && ((m0 & 16777216) || ((m0 & 33554432) && test(7))) && !isClean()) return "clip";
  if ((m0 & 67108864) || ((m0 & 134217728) && test(8))) return "attention";
  if (!(m0 & 1073741824) && ((m0 & 268435456) || ((m0 & 536870912) && test(9)))) return "charts";
  if ((m1 & 1) && test(10)) return "grab";
  if ((m1 & 2) || ((m1 & 4) && test(11))) return "whiteboard";
  if (((m1 & 8) || ((m1 & 16) && test(12))) && !((m1 & 32) && test(13))) return "takes";
  if ((m1 & 64) || ((m1 & 128) && test(14))) return "dumpling";
  if ((m1 & 256) || ((m1 & 512) && test(15))) return "trace";
  if ((m1 & 1024) || ((m1 & 2048) && test(16))) return "erase";
  if ((m1 & 4096) && test(17)) return "compare";
  if ((m1 & 8192) || ((m1 & 16384) && test(18))) return "client-check";
  if ((m1 & 32768) || ((m1 & 65536) && test(19))) return "fit-thread";
  if ((m1 & 131072) || ((m1 & 262144) && test(20)) || (page && ((m1 & 524288) || ((m1 & 262144) && test(21))))) return "upscale";
  if ((m1 & 1048576) || ((m1 & 2097152) && test(22)) || ((m1 & 4194304) && (m1 & 8388608))) return "cluster";
  if ((m1 & 16777216) && (m1 & (33554432 | 67108864))) return "transcribe";

  let hit = null;
  if (!(m2 & 1) && ((m2 & 2) || ((m2 & 4) && test(23)) || (!book && isRead()))) hit = "voice";
  if ((m2 & 8) || (audio && (m2 & 1048576) && test(24)) || (book && isRead())) { if (hit) return null; hit = "audiobook"; }
  if ((!page && ((m2 & 16) || ((m2 & 32) && test(25)))) || (audio && isText())) { if (hit) return null; hit = "transcribe"; }
  if ((m2 & 64) || (page && (isText() || ((m2 & 128) && test(26))))) { if (hit) return null; hit = "extract"; }
  if ((m2 & 256) || ((m2 & 512) && test(27))) { if (hit) return null; hit = "spreadsheet"; }
  if ((m1 & 33554432) || (m2 & 1024)) { if (hit) return null; hit = "caption"; }
  if ((m2 & 2048) || ((m2 & 4096) && test(28))) { if (hit) return null; hit = "redact"; }
  if (isClean()) { if (hit) return null; hit = "clean-audio"; }
  if ((m2 & 8192) || ((m2 & 16384) && test(29)) || ((m2 & 32768) && test(30) && !isClean())) { if (hit) return null; hit = "cutout"; }
  if ((m2 & 65536) || ((m2 & 131072) && test(31)) || (!page && (m2 & 262144) && test(32)) || ((m2 & 524288) && audio && !isClean())) { if (hit) return null; hit = "clip"; }
  return hit;
}

const RE_WHITESPACE = /\s/;

// Reuse the agent catalog entirely on-device. Never treat filler words
// (which return the whole catalog) as recommendations.
export function fallbackTools(query) {
  const q = query.trim();
  if (!q || q.length > 512 || (q.indexOf(" ") === -1 && !RE_WHITESPACE.test(q))) return [];
  const { liveMatches, totalLive } = searchCatalog(q);
  const len = liveMatches.length;
  if (len === totalLive || len === 0) return [];
  if (len === 1) return [liveMatches[0].id];
  if (len === 2) return [liveMatches[0].id, liveMatches[1].id];
  return [liveMatches[0].id, liveMatches[1].id, liveMatches[2].id];
}
