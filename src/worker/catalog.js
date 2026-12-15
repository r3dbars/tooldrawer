import { workflowIntent } from "../tools/workflow-intent.js";
import { tagline } from "../tagline.js";
import { DRAWERS } from "../tools/drawers.js";
// ToolDrawer brand and tool catalog.
// One source of truth for the landing page and the MCP find_tool showcase.
// Writing rule: plain words, short sentences, and no em dashes anywhere.

export const BRAND = Object.freeze({
  name: "ToolDrawer",
  slogan: tagline,
});

const SEARCH_ALIASES = {
  voice: ["sentence", "script", "narration", "voice over", "speech synthesis"],
  transcribe: ["transcription", "timestamps", "mp4", "webm", "mov", "ogg", "flac"],
  redact: ["block out", "censor", "obscure", "account number", "address", "confidential", "pdf", "name"],
  "clean-audio": ["hum", "buzz", "fan", "rumble", "cleanup", "chatter", "traffic", "wind", "clicks", "rain"],
  cutout: ["foreground", "silhouette", "backdrop", "sticker", "headshot", "jpg", "jpeg", "webp"],
  extract: ["digitize", "printed", "selectable", "worksheet", "newspaper", "txt"],
  spreadsheet: ["google sheets", "cells", "line items", "tabular", "totals"],
  caption: ["subtitle track", "dialogue", "subtitling", "hardcode"],
  audiobook: ["md", "txt", "narrator", "ebook"],
  clip: ["passage", "segment", "highlight", "sound bite", "portion"],
};

function tool(def) {
  return Object.freeze({ ...def, tags: Object.freeze([...def.tags, ...(SEARCH_ALIASES[def.id] ?? [])]) });
}

export const TOOLS_CATALOG = Object.freeze([
  tool({
    id: "voice",
    mcpToolName: "read_aloud",
    name: "Text to Speech",
    art: "voice",
    fullName: "Text to Speech",
    category: "Audio",
    status: "live",
    path: "/voice",
    model: "Kokoro-82M",
    size: "92 / 326 MB",
    tagline: "Choose a voice and save a WAV.",
    description:
      "Kokoro-82M reads drafts, emails, and articles aloud in natural voices, right on your device. Handy for catching clunky sentences before you hit send.",
    tags: ["text to speech", "tts", "speech", "read", "aloud", "audio", "voice", "kokoro", "narrate", "wav", "voiceover", "speak", "reader"],
    examplePrompt: "Read my last draft aloud in a warm voice",
  }),
  tool({
    id: "transcribe",
    mcpToolName: "transcribe_audio",
    name: "Transcribe",
    art: "transcribe",
    fullName: "Audio Transcriber",
    category: "Audio",
    status: "live",
    path: "/transcribe",
    model: "Moonshine-Tiny",
    size: "~50 MB",
    tagline: "Transcribe audio or get YouTube captions.",
    description:
      "Transcribe a recording on your device with Moonshine-Tiny, or paste a YouTube link to search public captions and jump to a timestamp.",
    tags: ["youtube", "youtube transcript", "speech to text", "stt", "speech", "audio", "transcribe", "transcript", "voice", "memo", "mic", "mp3", "m4a", "wav", "moonshine", "dictation", "meeting", "recording", "microphone"],
    examplePrompt: "Open ToolDrawer so I can transcribe this voice memo privately",
  }),
  ...DRAWERS.map(tool),
]);

// Little filler words that should never decide a match.
const STOPWORDS = new Set([
  "a", "an", "and", "any", "are", "can", "do", "does", "for", "from", "get", "have", "help",
  "i", "in", "is", "it", "me", "my", "of", "on", "or", "please", "so", "some", "something",
  "that", "the", "this", "to", "tool", "tools", "tooldrawer", "with", "you", "your", "want",
  "list", "all", "available", "ready", "show", "now", "today",
  "need", "there", "what", "which", "who", "how", "into", "out", "up", "be", "has", "got",
]);

function normalize(value) {
  return String(value ?? "").toLowerCase().trim();
}

// Everyday phrases people type, mapped to the words the catalog uses.
const RE_PHRASE_0 = /\b(?:mask|obscure|black out|block(?:ed|ing)? out|anonymize)\b/g;
const RE_PHRASE_1 = /\b(?:remove|hide|cover)\s+(?:(?:my|our|their|the|a|an)\s+)?(?:address|names?|email|phone|sensitive|personal|private|account number)\b/g;
const RE_PHRASE_2 = /\baudio[\s-]*books?\b/g;
// Treat a filename like "interview.webm" as two searchable words.
const RE_PHRASE_3 = /\.(mp3|m4a|wav|mp4|webm|mov|ogg|flac|pdf|txt|md|jpe?g|png|webp|csv|srt|vtt)\b/g;
const RE_PHRASE_4 = /\b(?:mp3|m4a|wav|mp4|webm|mov|ogg|flac)[\s-]+(?:in)?to[\s-]+(?:text|txt)\b/g;
const RE_PHRASE_5 = /\b(?:mp3|m4a|wav|mp4|webm|mov|ogg|flac)[\s-]+(?:in)?to[\s-]+(?:srt|vtt|webvtt)\b/g;
const RE_PHRASE_6 = /\b(?:pdf|md|markdown|txt)[\s-]+(?:in)?to[\s-]+(?:a\s+)?(?:wav|audio|speech)\b/g;
const RE_PHRASE_7 = /\b(?:pdf|jpe?g|png|webp)[\s-]+(?:in)?to[\s-]+(?:text|txt)\b/g;
const RE_PHRASE_8 = /\b(?:pdf|jpe?g|png|webp)[\s-]+(?:in)?to[\s-]+(?:csv|excel)\b/g;
const RE_PHRASE_9 = /\btext[\s-]*(?:in)?to[\s-]*(?:speech|audio|wav)\b/g;
const RE_PHRASE_10 = /\b(?:speech|audio|video)[\s-]*(?:in)?to[\s-]*(?:text|notes?)\b/g;
const RE_PHRASE_11 = /\bextract\s+(?:an?\s+)?(tables?|receipts?|invoices?)\b/g;
const RE_PHRASE_12 = /\bout[\s-]*loud\b/g;
const RE_PHRASE_13 = /\bvoice[\s-]*notes?\b/g;
const RE_PHRASE_14 = /\bbackground[\s-]+(?:noise|chatter|hiss)\b/g;
const RE_PHRASE_15 = /\bno[\s-]*background\b/g;

const RE_HAS_MEDIA_FMT = /\b(?:mp[34]|m4a|wav|webm|mov|ogg|flac)\b/;
const RE_HAS_DOC_FMT = /\b(?:pdf|md|markdown|txt|jpe?g|png|webp)\b/;

function expandPhrases(phrase, pMask) {
  if (!pMask) return phrase;
  let out = phrase;
  if (pMask & 1) out = out.replace(RE_PHRASE_0, " redact ");
  if (pMask & 2) out = out.replace(RE_PHRASE_1, " redact ");
  if (pMask & 4) out = out.replace(RE_PHRASE_2, " narrate chapters ");
  if (pMask & 8) out = out.replace(RE_PHRASE_3, " $1");
  if (pMask & 16) {
    if (RE_HAS_MEDIA_FMT.test(out)) {
      out = out.replace(RE_PHRASE_4, " stt ").replace(RE_PHRASE_5, " subtitles ");
    }
    if (RE_HAS_DOC_FMT.test(out)) {
      out = out
        .replace(RE_PHRASE_6, " chapters ")
        .replace(RE_PHRASE_7, " ocr ")
        .replace(RE_PHRASE_8, " spreadsheet ");
    }
    if (out.indexOf("text") !== -1) out = out.replace(RE_PHRASE_9, " tts ");
    if (out.indexOf("speech") !== -1 || out.indexOf("audio") !== -1 || out.indexOf("video") !== -1) {
      out = out.replace(RE_PHRASE_10, " stt ");
    }
  }
  if (pMask & 32) out = out.replace(RE_PHRASE_11, " $1 ");
  if (pMask & 64) {
    out = out.replace(RE_PHRASE_12, " aloud ").replace(RE_PHRASE_13, " memo ");
  }
  if (pMask & 128) {
    out = out.replace(RE_PHRASE_14, " denoise ").replace(RE_PHRASE_15, " cutout ");
  }
  return out;
}

const TOK_CHAR = new Uint8Array(128);
for (let c = 97; c <= 122; c++) TOK_CHAR[c] = 1;
for (let c = 48; c <= 57; c++) TOK_CHAR[c] = 1;
TOK_CHAR[43] = 1; // +
TOK_CHAR[46] = 1; // .
TOK_CHAR[35] = 1; // #

function tokenizeNormalized(str, dedup) {
  const out = [];
  const len = str.length;
  let seen = null;
  let i = 0;
  while (i < len) {
    let c = str.charCodeAt(i);
    if (c >= 128 || !TOK_CHAR[c]) { i++; continue; }
    let start = i;
    i++;
    while (i < len) {
      c = str.charCodeAt(i);
      if (c >= 128 || !TOK_CHAR[c]) break;
      i++;
    }
    let end = i;
    while (start < end) {
      const ch = str.charCodeAt(start);
      if (ch !== 46 && ch !== 35) break;
      start++;
    }
    while (end > start) {
      const ch = str.charCodeAt(end - 1);
      if (ch !== 46 && ch !== 35) break;
      end--;
    }
    if (start < end) {
      const t = str.slice(start, end);
      if (!STOPWORDS.has(t)) {
        if (dedup) {
          if (seen) {
            if (seen.has(t)) continue;
            seen.add(t);
          } else if (out.length >= 12) {
            seen = new Set(out);
            if (seen.has(t)) continue;
            seen.add(t);
          } else {
            let dup = false;
            for (let k = 0; k < out.length; k++) {
              if (out[k] === t) { dup = true; break; }
            }
            if (dup) continue;
          }
        }
        out.push(t);
      }
    }
  }
  return out;
}

// Rough stem so "transcribing", "transcribes", and "transcribe" all meet in the middle.
function stem(word) {
  const len = word.length;
  if (len <= 4) return word;
  const last = word.charCodeAt(len - 1);
  if (last === 115) { // s
    if (word.endsWith("ions")) return word.slice(0, len - 4);
    if (word.endsWith("ers")) return word.slice(0, len - 3);
    if (word.endsWith("es")) return word.slice(0, len - 2);
    return word.slice(0, len - 1);
  }
  if (last === 101) return word.slice(0, len - 1); // e
  if (last === 103) return word.endsWith("ing") ? word.slice(0, len - 3) : word; // g
  if (last === 114) return word.endsWith("er") ? word.slice(0, len - 2) : word; // r
  if (last === 100) return word.endsWith("ed") ? word.slice(0, len - 2) : word; // d
  if (last === 110) return word.endsWith("ion") ? word.slice(0, len - 3) : word; // n
  return word;
}

// Requested outputs carry more information than incidental input words.
// For example "fan noise in a voice memo" has both Text to Speech and Transcribe tags.
const VISUAL_IDS = ["attention", "charts", "grab", "whiteboard", "takes"];
const VISUAL_RES = [
  /\b(?:heat ?map|attention|saliency|catch(?:es)? (?:the|my) eye|gaze|look first|highlight distracting areas)\b/,
  /\b(?:charts?|figures?|graphs?|plots?|illustrations?|tables? as images)\b/,
  /\b(?:grab (?:an? |one |that |the )?(?:item|object|anything)|magic touch|(?:tap|select|pick|lift|isolate).*?(?:object|item|subject|one thing)|tap to cut|thing i touch|transparent.*?from a tap)\b/,
  /\b(?:white ?board|straighten|perspective|deskew|board photo|board picture)\b/,
  /\b(?:thumbs?[- ]up|good takes?|video takes?|gesture|take markers?|best takes?|marked takes?)\b/,
];
const RE_FALSE_STARTS = /false starts?/;

function visualIntent(phrase, vMask) {
  let m = vMask;
  while (m) {
    const bit = m & -m;
    const i = 31 - Math.clz32(bit);
    m ^= bit;
    if (i === 4 && RE_FALSE_STARTS.test(phrase)) continue;
    if (VISUAL_RES[i].test(phrase)) return VISUAL_IDS[i];
  }
  return null;
}

const OUTCOME_ORDER = [
  "upscale", "cluster", "voice", "trace", "erase", "compare",
  "client-check", "fit-thread", "dumpling", "transcribe", "redact", "clean-audio",
  "cutout", "extract", "spreadsheet", "caption", "audiobook", "clip",
];

const RE_OUT_UPSCALE = /\b(?:upscal\w*|super resolution|enlarge|sharpen|bigger|higher resolution|3x|low res(?:olution)?)\b/;
const RE_OUT_CLUSTER = /\b(?:clusters?|sort(?:ing)?|organi[sz]e|group(?:ing)?|themes?|by topic|similar ideas)\b/;
const RE_OUT_VOICE = /\b(?:tts|voiceover|voice over|recording that says|read (?:\w+ ){0,3}aloud|speak|^say|hear (?:\w+ ){0,3}(?:sentence|paragraph|draft)|spoken version|reading (?:a|my|the|this)|(?:american|british) accent|listen to (?:\w+ ){0,3}pasted)\b/;
const RE_OUT_ERASE = /\b(?:inpaint|retouch|leash|eraser|erase (?!the background)|remove (?:a |the )?(?:distraction|object))\b/;
const RE_OUT_COMPARE = /\b(?:revisions?|versions|estimates?|what changed|diff)\b/;
const RE_OUT_CLIENT = /\b(?:wrong client|proposal|recipient|client names?)\b/;
const RE_OUT_DUMPLING = /\b(?:dumpling|reaction gif|animated sticker)\b/;
const RE_OUT_TRANSCRIBE = /\b(?:youtube|stt|transcri\w*|dictat\w*|voicemail|into writing|write (?:out|down)|type up)\b/;
const RE_OUT_REDACT = /\b(?:redact\w*|mask\w*|censor\w*|scrub|hide|obscure|cover|blur|black out|block(?:ed|ing)? out|anonym\w*)\b/;
const RE_OUT_CLEAN_AUDIO = /\b(?:denoise|noise|noisy|hiss\w*|buzz\w*|static|hum|humming|rumble|chatter|keyboard clicks|muffle\w*|clean up)\b/;
const RE_OUT_CUTOUT = /\b(?:transparent|erase (?:the )?(?:background|scene)|isolate(?! (?:the )?(?:speaker|voice|audio))|cutout|cut out|backdrop|remove (?:the )?background(?! noise))\b/;
const RE_OUT_EXTRACT = /\b(?:ocr|digitize|selectable|(?:copy|extract|grab) (?:\w+ ){0,3}(?:words|text))\b/;
const RE_OUT_SPREADSHEET = /\b(?:spreadsheet|csv|excel|sheets?|tabular|grid|columns|rows)\b/;
const RE_OUT_CAPTION = /\b(?:srt|(?:web)?vtt|subtitl\w*|caption\w*|words on (?:the )?screen)\b/;
const RE_OUT_AUDIOBOOK = /\b(?:chapters?|novel|audiobooks?|narrator|markdown)\b/;
const RE_OUT_CLIP = /\b(?:trim\w*|snippets?|excerpts?|sound ?bites?|segment|portion|shorten|cut (?:\w+ ){0,3}(?:down|off|section|part|from)|find (?:\w+ ){0,2}(?:part|quote|moment)|keep (?:just|only))\b/;

// Written notes the person wants to hear. "Voice notes" are already audio, and
// "audio into notes" or "take notes" point the other way.
const NOTES = String.raw`(?<!\bvoice[\s-]*)notes?\b`;
const notesToSpeech = new RegExp([
  String.raw`\b${NOTES}[\s-]+(?:(?:in)?to|as)[\s-]+(?:an? |some )?(?:\w+ )?(?:audio|speech|sound|spoken|voice|mp3|wav|podcast)\b`,
  String.raw`\bnotes?[\s-]+(?:(?:in)?to|as)[\s-]+something (?:i|we) can (?:listen to|hear)\b`,
  String.raw`\b(?:audio|spoken|listenable) (?:version|recording|file|copy|track) of (?:\w+ ){0,3}${NOTES}`,
  String.raw`\b(?:audio|speech|sound|mp3|wav) (?:out of|of|from) (?:\w+ ){0,3}${NOTES}`,
  String.raw`\b(?:listen to|hear) (?:(?:my|our|the|these|those|this|all|your) )?(?:\w+ )?${NOTES}`,
].join("|"));

const RE_OSC_AB_24 = /\.md\b.*\b(wav|audio|listen)\b/;
const RE_OSC_UPSCALE_26 = /\b(?:enlarge|upscal\w*|larger|super resolution)\b/;
const RE_OSC_EX_24A = /\b(?:scans?|scanned)\b/;
const RE_OSC_EX_24B = /\b(?:plain text|get the text)\b/;
const RE_OSC_TRACE_32 = /\b(?:colou?ring|tracing|outline|stencil|line art|drawing)\b/;
const RE_OSC_ERASE_28 = /\b(?:brush (?:over|out)|leash|retouch|inpaint|blemish|(?:remove|erase|paint out) (?:\w+ ){0,3}(?:object|distraction|smudge))\b/;
const RE_OSC_FIT_30 = /\b(?:thread|chat (?:history|context)|conversation|relevant messages)\b/;
const RE_OSC_TR_42A = /\b(?:spoken words|speech|dialogue)\b/;
const RE_OSC_TR_42B = /\b(?:video|mp4|webm|mov)\b/;
const RE_OSC_TR_42C = /\b(?:extract|copy|get|transcribe)\b/;
const RE_OSC_CA_30 = /\b(?:shorten|trim|reduce|remove|cut|tighten) (?:\w+ ){0,3}(?:pauses?|silences?|gaps?|dead air)\b/;
const RE_OSC_QUOTES = /\b(?:check|verify|confirm|compare) (?:\w+ ){0,3}(?:quotes?|quotations?)\b/;
const RE_OSC_EX_22 = /\b(?:documents?|pdfs?|scans?|scanned|screenshots?|images?|photos?|pages?)\b/;
const RE_OSC_TR_22A = /\b(?:transcripts?|transcription|audio|recordings?|interviews?|meetings?|video|voice memo)\b/;
const RE_OSC_SS_20A = /\b(?:receipts?|invoices?)\b/;
const RE_OSC_SS_20B = /\btotals?\b/;
const RE_OSC_TR_22B1 = /\b(?:audio|speech|recording|mp3|wav|m4a)\b/;
const RE_OSC_TR_22B2 = /\b(?:extract|copy|get) (?:\w+ ){0,2}(?:text|words)\b/;
const RE_OSC_CLIP_22 = /\b(?:trim|trimming|make a clip|save a clip|(?:find|save|clip|cut) (?:\w+ ){0,3}quotes?)\b/;
const RE_OSC_EX_19A = /\b(?:printed|scan(?:ned)?|photo|pdf|screenshot)\b/;
const RE_OSC_EX_19B = /\b(?:transcribe|copy(?! of)|type out|reading order)\b/;
const RE_OSC_CA_18A = /\b(?:reduce|turn down|cut down|soften|suppress|tone down)\b/;
const RE_OSC_CA_18B = /\b(?:audio|sounds?|interview|podcast|background|recording|voice|speech)\b/;
const RE_OSC_TR_20A = /\b(?:what (?:\w+ ){0,4}say|write down|word for word)\b/;
const RE_OSC_TR_20B = /\b(?:audio|recording|video|voice|speaker)\b/;
const RE_OSC_AB_18A = /\b(?:pdf|book|ebook|textbook|pages)\b/;
const RE_OSC_AB_18B = /\b(?:read|hear|listen|narrat\w*|aloud)\b/;
const RE_OSC_EX_10A = /\b(?:image|picture|scan|screenshot|photo|jpg|jpeg|png|pdf)\b/;
const RE_OSC_EX_10B = /\b(?:text|words|type|editable)\b/;
const RE_OSC_TR_12A = /\b(?:audio|speech|voice|recording|wav|mp3|mp4|m4a)\b/;
const RE_OSC_TR_12B = /\b(?:type out|(?:to|into) (?:plain )?text)\b/;

function outcomeScoreBit(bit, phrase) {
  switch (bit) {
    case 0: // upscale
      return RE_OSC_UPSCALE_26.test(phrase) ? 26 : RE_OUT_UPSCALE.test(phrase) ? 14 : 0;
    case 1: // cluster
      return RE_OUT_CLUSTER.test(phrase) ? 14 : 0;
    case 2: // voice
      if (phrase.indexOf("note") !== -1 && notesToSpeech.test(phrase)) return 24;
      return RE_OUT_VOICE.test(phrase) ? 14 : 0;
    case 3: // trace
      return RE_OSC_TRACE_32.test(phrase) ? 32 : 0;
    case 4: // erase
      return RE_OSC_ERASE_28.test(phrase) ? 28 : RE_OUT_ERASE.test(phrase) ? 14 : 0;
    case 5: // compare
      return RE_OUT_COMPARE.test(phrase) ? 14 : 0;
    case 6: // client-check
      return RE_OUT_CLIENT.test(phrase) ? 14 : 0;
    case 7: // fit-thread
      return RE_OSC_FIT_30.test(phrase) ? 30 : 0;
    case 8: // dumpling
      return RE_OUT_DUMPLING.test(phrase) ? 14 : 0;
    case 9: // transcribe
      if (RE_OSC_TR_42A.test(phrase) && RE_OSC_TR_42B.test(phrase) && RE_OSC_TR_42C.test(phrase)) return 42;
      if (phrase.indexOf("quot") !== -1 && RE_OSC_QUOTES.test(phrase) && RE_OSC_TR_22A.test(phrase)) return 22;
      if ((phrase.indexOf("text") !== -1 || phrase.indexOf("words") !== -1) && RE_OSC_TR_22B2.test(phrase) && RE_OSC_TR_22B1.test(phrase)) return 22;
      if (RE_OSC_TR_20A.test(phrase) && RE_OSC_TR_20B.test(phrase)) return 20;
      if (RE_OUT_TRANSCRIBE.test(phrase)) return 14;
      if ((phrase.indexOf("text") !== -1 || phrase.indexOf("type out") !== -1) && RE_OSC_TR_12B.test(phrase) && RE_OSC_TR_12A.test(phrase)) return 12;
      return 0;
    case 10: // redact
      return RE_OUT_REDACT.test(phrase) ? 20 : 0;
    case 11: // clean-audio
      if (
        (phrase.indexOf("pause") !== -1 || phrase.indexOf("silence") !== -1 || phrase.indexOf("gap") !== -1 || phrase.indexOf("dead air") !== -1) &&
        RE_OSC_CA_30.test(phrase)
      ) return 30;
      if (RE_OSC_CA_18A.test(phrase) && RE_OSC_CA_18B.test(phrase)) return 18;
      return RE_OUT_CLEAN_AUDIO.test(phrase) ? 14 : 0;
    case 12: // cutout
      return RE_OUT_CUTOUT.test(phrase) ? 14 : 0;
    case 13: // extract
      if (phrase.indexOf("scan") !== -1 && RE_OSC_EX_24A.test(phrase) && RE_OSC_EX_24B.test(phrase)) return 24;
      if (phrase.indexOf("quot") !== -1 && RE_OSC_QUOTES.test(phrase) && RE_OSC_EX_22.test(phrase)) return 22;
      if (RE_OSC_EX_19A.test(phrase) && RE_OSC_EX_19B.test(phrase)) return 19;
      if (RE_OUT_EXTRACT.test(phrase)) return 14;
      if (RE_OSC_EX_10A.test(phrase) && RE_OSC_EX_10B.test(phrase)) return 10;
      return 0;
    case 14: // spreadsheet
      if (phrase.indexOf("total") !== -1 && RE_OSC_SS_20B.test(phrase) && RE_OSC_SS_20A.test(phrase)) return 20;
      return RE_OUT_SPREADSHEET.test(phrase) ? 20 : 0;
    case 15: // caption
      return RE_OUT_CAPTION.test(phrase) ? 20 : 0;
    case 16: // audiobook
      if (phrase.indexOf(".md") !== -1 && RE_OSC_AB_24.test(phrase)) return 24;
      if (RE_OUT_AUDIOBOOK.test(phrase)) return 14;
      if (RE_OSC_AB_18A.test(phrase) && RE_OSC_AB_18B.test(phrase)) return 18;
      return 0;
    case 17: // clip
      return RE_OSC_CLIP_22.test(phrase) ? 22 : RE_OUT_CLIP.test(phrase) ? 14 : 0;
    default:
      return 0;
  }
}

// Unified Aho-Corasick trigger automaton over phrase:
// bits 0..17 = outcome tools, bits 18..22 = visual outcomes, bits 23..30 = expandPhrases gates.
const AC_ALPHA = 32;
const AC_SYMS = 31;
const AC_CHAR = new Uint8Array(128);
for (let c = 97; c <= 122; c++) AC_CHAR[c] = c - 96;
AC_CHAR[32] = 27; // space
AC_CHAR[46] = 28; // .
AC_CHAR[51] = 29; // 3
AC_CHAR[52] = 30; // 4

function buildPhraseAC() {
  const rows = [
    // Outcome tools 0..17
    "enlarge|upscal|larger|super resolution|sharpen|bigger|higher resolution|3x|low res",
    "cluster|sort|organize|organise|group|theme|by topic|similar ideas",
    "note|tts|voiceover|voice over|recording that says|aloud|speak|say|sentence|paragraph|draft|spoken version|reading |accent|pasted",
    "coloring|colouring|tracing|outline|stencil|line art|drawing",
    "brush |leash|retouch|inpaint|blemish|object|distraction|smudge|eraser|erase ",
    "revision|versions|estimate|what changed|diff",
    "wrong client|proposal|recipient|client name",
    "thread|chat history|chat context|conversation|relevant messages",
    "dumpling|reaction gif|animated sticker",
    "spoken words|speech|dialogue|quot|audio|recording|mp3|wav|m4a|say|write down|word for word|youtube|stt|transcri|dictat|voicemail|into writing|write out|type up|type out|to text|into text|plain text",
    "redact|mask|censor|scrub|hide|obscure|cover|blur|black out|block out|blocked out|blocking out|anonym",
    "pause|silence|gap|dead air|reduce|turn down|cut down|soften|suppress|tone down|denoise|noise|noisy|hiss|buzz|static|hum|rumble|chatter|keyboard clicks|muffle|clean up",
    "transparent|background|scene|isolate|cutout|cut out|backdrop",
    "ocr|digitize|selectable|quot|transcribe|copy|reading order|text|words|type|editable",
    "total|spreadsheet|csv|excel|sheet|tabular|grid|columns|rows",
    "srt|vtt|subtitl|caption|words on ",
    ".md|chapter|novel|audiobook|narrator|markdown|pdf|book|pages",
    "trim|clip|quote|snippet|excerpt|soundbite|sound bite|segment|portion|shorten|cut |find |keep just|keep only",
    // Visual outcomes 18..22
    "heatmap|heat map|attention|saliency|eye|gaze|look first|highlight distracting areas",
    "chart|figure|graph|plot|illustration|as images",
    "grab |magic touch|object|item|subject|one thing|tap to cut|thing i touch|from a tap",
    "whiteboard|white board|straighten|perspective|deskew|board photo|board picture",
    "thumb|good take|video take|gesture|take marker|best take|marked take",
    // expandPhrases gates 23..30
    "mask|obscure|black out|block out|blocked out|blocking out|anonymize",
    "address|name|email|phone|sensitive|personal|private|account number",
    "book",
    ".mp3|.m4a|.wav|.mp4|.webm|.mov|.ogg|.flac|.pdf|.txt|.md|.jpg|.jpeg|.png|.webp|.csv|.srt|.vtt",
    "to",
    "extract",
    "loud|note",
    "background",
  ];
  const next = [new Int32Array(AC_SYMS).fill(-1)];
  const out = [0];
  for (let i = 0; i < rows.length; i++) {
    const bit = 1 << i;
    for (const pat of rows[i].split("|")) {
      let s = 0;
      for (let k = 0; k < pat.length; k++) {
        const sym = AC_CHAR[pat.charCodeAt(k)];
        let ns = next[s][sym];
        if (ns === -1) {
          ns = next.length;
          next[s][sym] = ns;
          next.push(new Int32Array(AC_SYMS).fill(-1));
          out.push(0);
        }
        s = ns;
      }
      out[s] |= bit;
    }
  }
  const nStates = next.length;
  const trans = new Int32Array(nStates * AC_ALPHA);
  const fail = new Int32Array(nStates);
  const queue = [];
  for (let sym = 0; sym < AC_SYMS; sym++) {
    const ns = next[0][sym];
    if (ns !== -1) {
      trans[sym] = ns;
      queue.push(ns);
    }
  }
  for (let head = 0; head < queue.length; head++) {
    const s = queue[head];
    const f = fail[s];
    out[s] |= out[f];
    const sOff = s << 5;
    const fOff = f << 5;
    for (let sym = 0; sym < AC_SYMS; sym++) {
      const ns = next[s][sym];
      if (ns !== -1) {
        trans[sOff + sym] = ns;
        fail[ns] = trans[fOff + sym];
        queue.push(ns);
      } else {
        trans[sOff + sym] = trans[fOff + sym];
      }
    }
  }
  return { acTrans: trans, acOut: new Int32Array(out) };
}

// The catalog is frozen. Build its lookup maps once and search index on first keyword search.
const CATALOG_LEN = TOOLS_CATALOG.length;
const live = TOOLS_CATALOG.filter((entry) => entry.status === "live");
const soon = TOOLS_CATALOG.filter((entry) => entry.status !== "live");
const HAS_SOON = soon.length > 0;

const TOOL_BY_KEY = new Map();
const ID_TO_INDEX = new Map();
const IS_LIVE = new Uint8Array(CATALOG_LEN);
const IS_WORKFLOW = new Uint8Array(CATALOG_LEN);

for (let i = 0; i < CATALOG_LEN; i++) {
  const t = TOOLS_CATALOG[i];
  ID_TO_INDEX.set(t.id, i);
  if (t.status === "live") IS_LIVE[i] = 1;
  if (t.workflow) IS_WORKFLOW[i] = 1;
  const k1 = normalize(t.id);
  if (k1 && !TOOL_BY_KEY.has(k1)) TOOL_BY_KEY.set(k1, t);
  const k2 = normalize(t.name);
  if (k2 && !TOOL_BY_KEY.has(k2)) TOOL_BY_KEY.set(k2, t);
  if (t.mcpToolName) {
    const k3 = normalize(t.mcpToolName);
    if (k3 && !TOOL_BY_KEY.has(k3)) TOOL_BY_KEY.set(k3, t);
  }
}

const OUTCOME_TOOL_IDX = new Int32Array(OUTCOME_ORDER.length);
for (let i = 0; i < OUTCOME_ORDER.length; i++) {
  OUTCOME_TOOL_IDX[i] = ID_TO_INDEX.get(OUTCOME_ORDER[i]) ?? -1;
}

const DIRECT_LIVE_MAP = new Map();
for (let i = 0; i < live.length; i++) {
  const entry = live[i];
  if (entry.mcpToolName && entry.mcpToolName === entry.mcpToolName.toLowerCase() && !DIRECT_LIVE_MAP.has(entry.mcpToolName)) {
    DIRECT_LIVE_MAP.set(entry.mcpToolName, entry);
  }
  const lowerName = entry.name.toLowerCase();
  if (!DIRECT_LIVE_MAP.has(lowerName)) DIRECT_LIVE_MAP.set(lowerName, entry);
}

const SCORES = new Float64Array(CATALOG_LEN);
const HITS = new Uint16Array(CATALOG_LEN);
const FIRST_HIT = new Int32Array(CATALOG_LEN);
const TOK_BEST = new Uint8Array(CATALOG_LEN);
const TOK_TOUCHED = new Uint16Array(CATALOG_LEN);

function cmpToolIdx(a, b) {
  return SCORES[b] - SCORES[a] || FIRST_HIT[a] - FIRST_HIT[b] || a - b;
}

function applyPostings(p, touchedCount) {
  for (let j = 0; j < p.length; j += 2) {
    const ti = p[j];
    const w = p[j + 1];
    const prev = TOK_BEST[ti];
    if (prev === 0) {
      TOK_TOUCHED[touchedCount++] = ti;
      TOK_BEST[ti] = w;
    } else if (w > prev) {
      TOK_BEST[ti] = w;
    }
  }
  return touchedCount;
}

let searchIndex;

function buildSearchIndex() {
  const shortWordAcc = new Map();
  const prefixAcc = new Map();
  const word4Acc = new Map();
  const rootAcc = new Map();
  const phrase3Acc = new Map();
  const phrasePairAcc = new Map();
  const toolTexts = new Array(CATALOG_LEN);
  const toolChunks = new Array(CATALOG_LEN);
  const allCatalogWords = new Set();

  const addAcc = (map, key, toolIdx, weight) => {
    let inner = map.get(key);
    if (!inner) {
      inner = new Map();
      map.set(key, inner);
    }
    const prev = inner.get(toolIdx);
    if (prev === undefined || weight > prev) inner.set(toolIdx, weight);
  };

  const addSetAcc = (map, key, toolIdx) => {
    let set = map.get(key);
    if (!set) {
      set = new Set();
      map.set(key, set);
    }
    set.add(toolIdx);
  };

  for (let idx = 0; idx < CATALOG_LEN; idx++) {
    const entry = TOOLS_CATALOG[idx];
    const fields = [
      [entry.id, 6],
      [entry.name, 6],
      [entry.fullName, 5],
      [entry.mcpToolName, 5],
      [entry.tags.join(" "), 4],
      [entry.category, 3],
      [entry.model, 3],
      [entry.tagline, 2],
      [entry.description, 1],
    ];
    const texts = new Array(fields.length);
    const seenWords = new Map();
    let chunk = "";
    for (let f = 0; f < fields.length; f++) {
      const norm = normalize(fields[f][0]);
      const weight = fields[f][1];
      texts[f] = norm;
      chunk += " " + norm + "\0";
      // Index word-boundary phrase starts for O(1) phrase-bonus filtering.
      const nLen = norm.length;
      for (let start = 0; start < nLen; ) {
        if (start + 3 <= nLen) addSetAcc(phrase3Acc, norm.slice(start, start + 3), idx);
        const sp = norm.indexOf(" ", start);
        if (sp === -1) break;
        if (sp + 1 < nLen) addSetAcc(phrasePairAcc, norm.slice(start, sp + 2), idx);
        start = sp + 1;
      }
      const words = tokenizeNormalized(norm, false);
      for (let w = 0; w < words.length; w++) {
        const word = words[w];
        if (!seenWords.has(word)) seenWords.set(word, weight);
      }
    }
    toolTexts[idx] = texts;
    toolChunks[idx] = chunk;

    for (const [word, weight] of seenWords) {
      allCatalogWords.add(word);
      const wLen = word.length;
      if (wLen < 3) {
        addAcc(shortWordAcc, word, idx, weight);
      } else {
        for (let k = 3; k <= wLen; k++) {
          addAcc(prefixAcc, word.slice(0, k), idx, weight);
        }
        if (wLen >= 4) {
          addAcc(word4Acc, word, idx, weight);
        }
      }
      const wRoot = stem(word);
      if (wRoot.length >= 4) {
        addAcc(rootAcc, wRoot, idx, weight);
      }
    }
  }

  const packInner = (inner) => {
    const arr = new Uint16Array(inner.size * 2);
    let p = 0;
    for (const [toolIdx, weight] of inner) {
      arr[p++] = toolIdx;
      arr[p++] = weight;
    }
    return arr;
  };

  const packMap = (acc) => {
    const packed = new Map();
    for (const [key, inner] of acc) packed.set(key, packInner(inner));
    return packed;
  };

  const packIdxSetMap = (acc) => {
    const packed = new Map();
    for (const [key, set] of acc) packed.set(key, Uint16Array.from(set));
    return packed;
  };

  // Group length>=4 catalog words by their 4-char prefix to avoid multi-slice probing.
  const word4ByPfx4 = new Map();
  for (const [word, inner] of word4Acc) {
    const p4 = word.slice(0, 4);
    const entry = [word, packInner(inner)];
    const list = word4ByPfx4.get(p4);
    if (list) list.push(entry);
    else word4ByPfx4.set(p4, [entry]);
  }

  // Pre-merge all 4 match conditions for every catalog word & root so common tokens do 1 Map lookup.
  const exactMergedMap = new Map();
  const premergeKeys = new Set(allCatalogWords);
  for (const r of rootAcc.keys()) premergeKeys.add(r);
  const mergeInto = (dst, src) => {
    if (!src) return;
    for (const [ti, w] of src) {
      const prev = dst.get(ti);
      if (prev === undefined || w > prev) dst.set(ti, w);
    }
  };
  for (const token of premergeKeys) {
    const merged = new Map();
    const tLen = token.length;
    if (tLen < 3) {
      mergeInto(merged, shortWordAcc.get(token));
    } else {
      mergeInto(merged, prefixAcc.get(token));
      for (let k = 4; k < tLen; k++) {
        mergeInto(merged, word4Acc.get(token.slice(0, k)));
      }
      const rt = stem(token);
      if (rt.length >= 4) mergeInto(merged, rootAcc.get(rt));
    }
    if (merged.size) exactMergedMap.set(token, packInner(merged));
  }

  const { acTrans, acOut } = buildPhraseAC();
  return {
    exactMergedMap,
    shortWordMap: packMap(shortWordAcc),
    prefixMap: packMap(prefixAcc),
    word4ByPfx4,
    rootMap: packMap(rootAcc),
    phrase3Map: packIdxSetMap(phrase3Acc),
    phrasePairMap: packIdxSetMap(phrasePairAcc),
    toolChunks,
    toolTexts,
    acTrans,
    acOut,
  };
}

const LIVE_IDX = new Uint16Array(CATALOG_LEN);

function sortIndices(arr, count) {
  for (let i = 1; i < count; i++) {
    const key = arr[i];
    const keyScore = SCORES[key];
    const keyHit = FIRST_HIT[key];
    let j = i - 1;
    while (j >= 0) {
      const prev = arr[j];
      const diff = SCORES[prev] - keyScore;
      if (diff > 0 || (diff === 0 && (FIRST_HIT[prev] < keyHit || (FIRST_HIT[prev] === keyHit && prev < key)))) {
        break;
      }
      arr[j + 1] = prev;
      j--;
    }
    arr[j + 1] = key;
  }
}

/**
 * Search the drawer by plain keywords.
 * Blank queries return everything: live tools first, then the ones in the workshop.
 */
export function searchCatalog(query) {
  const raw = typeof query === "string" ? query : "";
  const phrase = raw.toLowerCase().trim();
  const totalLive = live.length;
  const totalCatalog = CATALOG_LEN;

  // An exact MCP name identifies one drawer, even when its words match other tools.
  const direct = phrase ? DIRECT_LIVE_MAP.get(phrase) : undefined;
  if (direct) return { query: raw, totalLive, totalCatalog, liveMatches: [direct], upcomingMatches: [] };

  if (!phrase) {
    return { query: raw, totalLive, totalCatalog, liveMatches: [...live], upcomingMatches: HAS_SOON ? [...soon] : [] };
  }

  const idx = searchIndex || (searchIndex = buildSearchIndex());
  const {
    exactMergedMap, shortWordMap, prefixMap, word4ByPfx4, rootMap,
    phrase3Map, phrasePairMap, toolChunks, toolTexts, acTrans, acOut,
  } = idx;

  // Single linear pass over phrase computes trigger masks for outcomes, visual intents, and phrase expansion.
  let acState = 0;
  let acMask = 0;
  for (let i = 0, pLen = phrase.length; i < pLen; i++) {
    const c = phrase.charCodeAt(i);
    acState = acTrans[(acState << 5) + (c < 128 ? AC_CHAR[c] : 0)];
    acMask |= acOut[acState];
  }

  const tokens = tokenizeNormalized(expandPhrases(phrase, acMask >>> 23), true);
  const tokenCount = tokens.length;
  // Blank, or only filler words like "tools" or "what do you have": show the whole drawer.
  if (!tokenCount) {
    return { query: raw, totalLive, totalCatalog, liveMatches: [...live], upcomingMatches: HAS_SOON ? [...soon] : [] };
  }

  SCORES.fill(0);
  HITS.fill(0);
  FIRST_HIT.fill(0x7fffffff);

  let oMask = acMask & 0x3ffff;
  while (oMask) {
    const bit = oMask & -oMask;
    const b = 31 - Math.clz32(bit);
    oMask ^= bit;
    const s = outcomeScoreBit(b, phrase);
    if (s) {
      const ti = OUTCOME_TOOL_IDX[b];
      if (ti >= 0) SCORES[ti] = s;
    }
  }

  for (let pos = 0; pos < tokenCount; pos++) {
    const token = tokens[pos];
    const exactP = exactMergedMap.get(token);
    if (exactP) {
      for (let j = 0; j < exactP.length; j += 2) {
        const ti = exactP[j];
        if (HITS[ti] === 0) FIRST_HIT[ti] = pos;
        HITS[ti]++;
        SCORES[ti] += exactP[j + 1];
      }
      continue;
    }
    const tLen = token.length;
    let touchedCount = 0;
    if (tLen < 3) {
      const p = shortWordMap.get(token);
      if (p) touchedCount = applyPostings(p, touchedCount);
    } else {
      const p = prefixMap.get(token);
      if (p) touchedCount = applyPostings(p, touchedCount);
      if (tLen >= 5) {
        const list = word4ByPfx4.get(token.slice(0, 4));
        if (list) {
          for (let k = 0; k < list.length; k++) {
            const w = list[k][0];
            if (w.length < tLen && token.startsWith(w)) {
              touchedCount = applyPostings(list[k][1], touchedCount);
            }
          }
        }
      }
      const root = stem(token);
      if (root.length >= 4) {
        const rp = rootMap.get(root);
        if (rp) touchedCount = applyPostings(rp, touchedCount);
      }
    }
    for (let j = 0; j < touchedCount; j++) {
      const ti = TOK_TOUCHED[j];
      if (HITS[ti] === 0) FIRST_HIT[ti] = pos;
      HITS[ti]++;
      SCORES[ti] += TOK_BEST[ti];
      TOK_BEST[ti] = 0;
    }
  }

  if (phrase.length >= 3) {
    // Match at a word boundary so "read" does not promote "spreadsheet".
    const sp = phrase.indexOf(" ");
    const cands = sp !== -1 ? phrasePairMap.get(phrase.slice(0, sp + 2)) : phrase3Map.get(phrase.slice(0, 3));
    if (cands) {
      const spaced = " " + phrase;
      if (phrase.indexOf("\0") === -1) {
        for (let c = 0; c < cands.length; c++) {
          const ti = cands[c];
          if (toolChunks[ti].indexOf(spaced) !== -1) SCORES[ti] += 4;
        }
      } else {
        for (let c = 0; c < cands.length; c++) {
          const ti = cands[c];
          const texts = toolTexts[ti];
          for (let k = 0; k < texts.length; k++) {
            const txt = texts[k];
            if (txt.startsWith(phrase) || txt.indexOf(spaced) !== -1) {
              SCORES[ti] += 4;
              break;
            }
          }
        }
      }
    }
  }

  const vMask = (acMask >>> 18) & 31;
  const preferred = workflowIntent(raw) || (vMask ? visualIntent(phrase, vMask) : null);
  const preferredIdx = preferred ? (ID_TO_INDEX.get(preferred) ?? -1) : -1;

  let top = 0;
  for (let i = 0; i < CATALOG_LEN; i++) {
    let sc = SCORES[i];
    // Reward tools that match more of the request.
    if (tokenCount > 1 && HITS[i] === tokenCount) sc += 3;
    if (i === preferredIdx) sc += 35;
    else if (IS_WORKFLOW[i]) sc *= 0.5;
    SCORES[i] = sc;
    if (sc > top) top = sc;
  }

  // Drop weak hits that only brushed a long description, relative to the best match.
  const floor = Math.max(2, top * (preferred ? 0.21 : 0.4));
  let liveCount = 0;
  const soonIdx = HAS_SOON ? [] : null;
  for (let i = 0; i < CATALOG_LEN; i++) {
    const sc = SCORES[i];
    if (sc > 0 && sc >= floor) {
      if (IS_LIVE[i]) LIVE_IDX[liveCount++] = i;
      else if (soonIdx) soonIdx.push(i);
    }
  }

  let liveMatches;
  if (liveCount === 0) {
    liveMatches = [];
  } else if (liveCount === 1) {
    liveMatches = [TOOLS_CATALOG[LIVE_IDX[0]]];
  } else if (liveCount === 2) {
    const a = LIVE_IDX[0];
    const b = LIVE_IDX[1];
    liveMatches = cmpToolIdx(a, b) <= 0 ? [TOOLS_CATALOG[a], TOOLS_CATALOG[b]] : [TOOLS_CATALOG[b], TOOLS_CATALOG[a]];
  } else {
    sortIndices(LIVE_IDX, liveCount);
    liveMatches = new Array(liveCount);
    for (let i = 0; i < liveCount; i++) liveMatches[i] = TOOLS_CATALOG[LIVE_IDX[i]];
  }

  let upcomingMatches;
  if (soonIdx && soonIdx.length) {
    if (soonIdx.length > 1) soonIdx.sort(cmpToolIdx);
    upcomingMatches = new Array(soonIdx.length);
    for (let i = 0; i < soonIdx.length; i++) upcomingMatches[i] = TOOLS_CATALOG[soonIdx[i]];
  } else {
    upcomingMatches = [];
  }

  return { query: raw, totalLive, totalCatalog, liveMatches, upcomingMatches };
}

/** Find a tool by catalog id ("voice") or MCP tool name ("read_aloud"). */
export function getToolById(id) {
  if (typeof id === "string") {
    if (!id) return null;
    const direct = TOOL_BY_KEY.get(id);
    if (direct) return direct;
    const key = id.toLowerCase().trim();
    return key ? TOOL_BY_KEY.get(key) || null : null;
  }
  const key = normalize(id);
  return key ? TOOL_BY_KEY.get(key) || null : null;
}
