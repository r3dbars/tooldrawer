// Offline static code, weight-format, and artifact-provenance screening for
// new-tool final review. These checks catch common stub, bypass, and scripted
// correction patterns, but static screening NEVER proves real model execution
// or semantic quality.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import {
  comparePngPixels,
  decodePngRgba,
  SUPPORT_EXTS,
  verifyModelWeightFile,
  verifySupportAssetFile,
  WEIGHT_EXTS,
} from "./model-proof-formats.mjs";

export { comparePngPixels, decodePngRgba, verifyModelWeightFile, verifySupportAssetFile };

export const normalizeText = (s) =>
  String(s ?? "").trim().toLowerCase().replace(/[.?!]+$/, "").replace(/\s+/g, " ");

const DIRECT_NEGATION_RE =
  /(?:\b(?:no|not|never|zero|without|neither|nor|non|aren't|isn't|wasn't|weren't|didn't|doesn't|don't|cannot|can't)\b)(?:\s+(?:a|an|the|any|real|actual|single|only|just|merely|simple|using|used|use|with|via|were|was|is|are|be|been|being)){0,4}\s*$/i;

const REPLACED_STUB_PREFIX_RE =
  /(?:\b(?:replaced|removed|eliminated|rewrote|replaces|removes)\b)(?:\s+(?:the|a|an|all|starter|scaffold|generated|temporary|initial)){0,3}\s*$/i;

const BASELINE_COMPARE_PREFIX_RE =
  /(?:\b(?:vs\.?|versus|unlike|beat(?:s|ing)?|outperform(?:s|ed|ing)?|over|against|than|baseline|model-off|modeloff|disabled|compared\s+(?:to|with))\b)[^.!?\n;]{0,44}$/i;

export const STUB_INFERENCE_TEXT_RE =
  /\b(?:(?:stub(?:bed)?|mock(?:ed)?|fake|dummy|placeholder)\s+(?:inference|adapter|model|worker|engine|runner|weights|execution|outputs?|results?)|synthetic\s+(?:inference|adapter|model|worker|engine|runner|weights|execution)|simulated\s+(?:inference|adapter|panel\s+adapter|model|cpu|worker|engine|runner|weights|execution|outputs?)|without\s+(?:loading|running)\s+(?:the\s+)?(?:real\s+)?(?:model|weights|inference)|no\s+(?:real\s+)?model\s+(?:was\s+)?(?:loaded|executed|run|invoked)|hard[-\s]?coded\s+(?:(?:test|sample|expected|exported|saved|fixed|final)\s+)?(?:outputs?|results?|inference|predictions?|labels?|responses?|bytes)|rule[- ]based\s+(?:stub|adapter|inference|fallback))\b/i;

export const SCRIPTED_CORRECTION_TEXT_RE =
  /\bpage\.evaluate\s*\(|\b(?:scripted\s+(?:correction|edit|fix|override|patch|replacement|rewrite|save)|programmatic(?:ally)?\s+(?:correct(?:ed|ion)?|edit(?:ed)?|patch(?:ed)?|overwr(?:ite|ote)|replac(?:ed|ement)|mutat(?:ed|ion)|modif(?:ied|y))|automated\s+(?:correction|edit|fix|patch|override)|auto[- ]?correct(?:ed|ion)\s+(?:by|via|with)\s+(?:a\s+)?(?:script|playwright|puppeteer|test|harness)|(?:playwright|puppeteer)\s+(?:edit|correction|fix|fill|evaluate|patch(?:ed)?|replac(?:ed)?|overwr(?:ote|ite)|scripted\s+(?:edit|correction|fix))|headless\s+(?:edit|correction|script)|dom\s+(?:mutation|injection|override|patch)|(?:corrected|edited|patched|fixed|replaced|overwritten)\s+(?:by|via|in|with)\s+(?:a\s+)?(?:test\s+)?script|copied\s+(?:expected|reference|corrected|target)\s+(?:bytes|files?|outputs?|fixtures?)|overwr(?:ote|ite)\s+(?:the\s+)?(?:saved|exported|output)\s+file|canned\s+(?:correction|edit|output)|pre[- ]?written\s+(?:correction|edit))\b/i;

export const CORRECTION_AS_MODEL_PROOF_RE =
  /\b(?:(?:planted\s+(?:mistake|error|typo|edit)|corrected\s+(?:file|output|export)|edited\s+(?:file|output|export)|manual(?:ly)?\s+(?:corrected|edited))[\s\S]{0,40}\b(?:proves?|confirms?|shows?|demonstrates?|establishes?|passes?|satisfies?|counts?\s+toward)\s+(?:real\s+)?(?:model|inference|accuracy|quality)|(?:after|using|with)\s+(?:a\s+)?(?:manual|scripted|planted)\s+(?:correction|edit|fix)[\s\S]{0,40}\b(?:matches?|passed?|proves?)\s+(?:the\s+)?(?:expected|reference|model))\b/i;

// The same claim in the passive: a planted or corrected example "used as model quality proof".
// Stops at a denial, so "planted typo, not counted as model proof" stays an honest note.
const CORRECTION_CREDITED_RE =
  /\b(?:planted|seeded|corrected|hand[- ]?(?:edited|corrected|fixed)|(?:manual(?:ly)?|scripted)\s+(?:edit(?:ed)?|correct(?:ed|ion)|fix(?:ed)?))\b(?:(?!\b(?:not|never|no|without|cannot|raw|separate(?:ly)?)\b|n't\b)[^.!?;\n]){0,80}?\b(?:used|credited|counted|counts?|cited|treated|taken|serves?|served|presented|offered|recorded|accepted|stands?)\s+(?:as|for|towards?)\s+(?:[\w-]+\s+){0,3}?(?:(?:model|inference|accuracy|recognition)(?:[\s-]+(?:quality|accuracy|output|inference))?[\s-]+(?:proof|evidence|verification|validation)|(?:proof|evidence|verification|validation)\s+(?:of|for|that)\s+(?:the\s+)?(?:raw\s+)?(?:model|inference|accuracy)|model\s+(?:quality|accuracy))\b|\b(?:used|credited|counted|cited|treated)\s+(?:the\s+|an?\s+|our\s+)?(?:planted|seeded|corrected|(?:hand|manually)[- ]?(?:edited|corrected))\s+[\w-]+\s+(?:as|towards?)\s+(?:[\w-]+\s+){0,2}?model(?:\s+(?:quality|accuracy))?\s+(?:proof|evidence)\b/i;

const WORKFLOW_BAD_VALUE_RE =
  /\b(?:script(?:ed)?|automat(?:ed|ion)|programmatic(?:ally)?|playwright|puppeteer|headless|simulat(?:ed|ion)|mock(?:ed)?|stub(?:bed)?|fake|dummy|placeholder|synthetic[-_ ]?(?:inference|edit|correction)|hard[-_ ]?coded|eval(?:uate)?|dom[-_ ]?inject(?:ed|ion)?|file[-_ ]?copy|canned|noop|no[-_ ]?op|rule[-_ ]?based|lookup)\b/i;

const CPU_ENUM_BAD_RE =
  /\b(?:stub(?:bed)?|mock(?:ed)?|fake|dummy|placeholder|simulat(?:ed|ion)|hard[-_ ]?coded|noop|no[-_ ]?op|rule[-_ ]?based|script(?:ed)?|canned|file[-_ ]?copy|bypass(?:ed)?|synthetic[-_ ]?inference|dry[-_ ]?run)\b/i;

const AUDIT_BAD_VALUE_RE =
  /\b(?:stub(?:bed)?|mock(?:ed)?|fake|dummy|fabricated|script(?:ed)?|canned|placeholder|simulat(?:ed|ion))\b/i;

const STUB_CODE_RE =
  /\b(?:Model\s+adapter\s+pending|Placeholder\s+result\s+for|Simulated\s+(?:panel\s+)?adapter|(?:stub|mock|fake|dummy|simulated|placeholder)\s+(?:inference|adapter|model|worker|engine|runner))\b/i;

const TRIAL_ENV_LEAK_RE = /\bTD_TRIAL_(?:EXPECTED|EXPORT|INPUT|MODEL_OFF)\b/;

const REGEX_BEFORE_KEYWORDS = new Set([
  "return", "case", "throw", "in", "instanceof", "typeof", "void", "delete",
  "new", "of", "await", "yield", "do", "else", "default",
]);
const PAREN_STMT_KEYWORDS = new Set(["if", "while", "for", "with"]);

function matchesUnnegated(text, regex, { allowBaselineComparison = false } = {}) {
  const str = String(text ?? "");
  const globalRe = new RegExp(regex.source, regex.flags.includes("g") ? regex.flags : regex.flags + "g");
  for (const m of str.matchAll(globalRe)) {
    const start = m.index ?? 0;
    const prefix = str.slice(Math.max(0, start - 72), start);
    const shortClause = prefix.split(/[.!?\n;:,]/).at(-1) ?? "";
    const wideClause = prefix.split(/[.!?\n;]/).at(-1) ?? "";
    if (DIRECT_NEGATION_RE.test(shortClause) || REPLACED_STUB_PREFIX_RE.test(shortClause)) continue;
    if (/^hard[-\s]?coded/i.test(m[0]) && isDisclaimed(str, start, start + m[0].length)) continue;
    if (allowBaselineComparison && /\b(?:rule[- ]based|without\s+(?:loading|running))\b/i.test(m[0])) {
      const after = str.slice(start + m[0].length, start + m[0].length + 28);
      if (BASELINE_COMPARE_PREFIX_RE.test(wideClause) || /^\s+baseline\b/i.test(after)) continue;
    }
    return true;
  }
  return false;
}

export function hasStubInferenceText(text) {
  return matchesUnnegated(text, STUB_INFERENCE_TEXT_RE, { allowBaselineComparison: true });
}

export function hasScriptedCorrectionText(text) {
  return matchesUnnegated(text, SCRIPTED_CORRECTION_TEXT_RE);
}

const FILE_KIND = "(?:wav|mp3|mp4|csv|png|jpe?g|webp|pdf|json|srt|vtt|txt|audio|video|image|caption|subtitle|transcript|text)";
const RESULT_NOUN = `(?:results?|outputs?|exports?|predictions?|answers?|responses?|transcripts?|transcriptions?|captions?|subtitles?|recordings?|(?:${FILE_KIND}|exported|saved|output)\\s+(?:files?|pages?|images?|values?|rows?|tracks?|clips?)|(?:exported|saved|expected|output)\\s+${FILE_KIND}|wav|csv|srt|vtt)`;
const HARD_CODED = "hard[-\\s]?coded";
const BE = "(?:was|were|is|are|(?:has|have|had)\\s+(?:\\w+ly\\s+)?been)\\s+(?:(?:just|\\w+ly)\\s+)?";
const TESTER = "(?:tests?|scripts?|harness|fixtures?|specs?|we|i|agent)";
const MADE_UP_PATTERNS = [
  // "The exported WAV was planted." Placed in, on or with something describes a page instead.
  `\\b${RESULT_NOUN}\\s+(?:(?:in|on|for|from)\\s+(?:[\\w-]+\\s+){1,4}?)?${BE}(?:${HARD_CODED}(?!\\s+(?:in|on)?to\\s+the\\s+(?:frames?|video|picture|image))|faked|fabricated|invented|pre-?recorded|canned(?!\\s+(?!(?:by|in|for|and|or|${RESULT_NOUN})\\b)\\w)|made\\s+up|(?:planted|pre-?filled)(?!\\s+(?:\\w+ly\\s+)?(?:in|on|with|near|along|between)\\b(?!\\s+(?:the\\s+)?(?:exports?|outputs?|results?)\\b)(?!.*\\bby\\s+(?:(?:the|a|our|my)\\s+)?${TESTER}\\b)))\\b`,
  `\\b(?:planted|faked|fabricated)\\s+(?:(?:the|an?|both|each|every|all)\\s+)?(?:(?:expected|exported|saved|correct|final)\\s+)?${RESULT_NOUN}\\b(?!\\s+(?:errors?|mistakes?|typos?|defects?))`,
  // Hard-coded captions are burned-in text, a real thing to see in a video.
  `\\b${HARD_CODED}\\s+(?:[\\w-]+\\s+)?(?:results?|outputs?|exports?|predictions?|answers?|responses?|transcripts?|text|strings?|values?|bytes|data|csv|wav)\\b`,
  `\\b(?:wrote|writes|put|puts|pasted|pastes|inserted|inserts|injected|injects|copied|copies|placed|places)\\s+(?:the\\s+|an?\\s+)?(?:expected|reference|known|correct)\\s+(?:${RESULT_NOUN}|${FILE_KIND}|bytes|values?|labels?)\\s+(?:in|into|as|over|to)\\b`,
  // The answer file handed back as the result.
  `\\b(?:is|are|was|were)\\s+(?:(?:just|only|\\w+ly)\\s+)?(?:an?\\s+)?(?:cop(?:y|ies|ied)|taken|pasted|swapped)\\s+(?:of|from|with|for)\\s+(?:the\\s+)?(?:reference|expected)(?:\\s+(?:file|answer|${RESULT_NOUN}|${FILE_KIND}))?\\s*(?:[.;,!]|$|(?:and|by|so|because)\\b)`,
  `\\b(?:reference|expected)\\s+(?:file|answer|${RESULT_NOUN}|${FILE_KIND})\\s+${BE}(?:copied|saved|written|used)\\s+(?:to|as|into|over)\\s+the\\s+${RESULT_NOUN}\\b(?!\\s+(?:size|format|name|by\\s+the\\s+(?:\\w+\\s+)?model))`,
  `\\b${RESULT_NOUN}\\s+${BE}replaced\\s+(?:with|by)\\s+the\\s+(?:reference|expected)\\b`,
  `\\boverwr(?:ote|ites?|itten)\\s+(?:the\\s+)?${RESULT_NOUN}\\s+with\\s+the\\s+(?:reference|expected)\\b`,
  `\\b${RESULT_NOUN}\\s+${BE}(?:generated|made|written|produced|created)\\s+by\\s+(?:(?!model)[^.;]){0,40}\\b(?:instead\\s+of|rather\\s+than|not)\\s+(?:by\\s+)?the\\s+model\\b(?!-)`,
  `\\b${RESULT_NOUN}\\s+(?:came|comes|come)\\s+(?:straight\\s+)?from\\s+the\\s+(?:reference|expected|known)\\b`,
  `\\b(?:is|are|was|were)\\s+(?:just\\s+)?the\\s+(?:reference|expected|known)\\s+(?:\\w+\\s+){1,2}(?:renamed|copied|resaved)\\b`,
  `\\b(?:saved|exported|returned|submitted|used)\\s+the\\s+(?:reference|expected|known)\\s+(?:${RESULT_NOUN}|${FILE_KIND})\\s+as\\s+(?:the|our)\\s+${RESULT_NOUN}\\b`,
  `\\b(?:exports?|outputs?|results?)\\s+reuses?\\s+the\\s+(?:reference|expected|known)\\b`,
  `\\b${RESULT_NOUN}\\s+${BE}(?:typed\\s+in|typed|filled\\s+in|seeded)\\s+by\\s+(?:(?:the|a|our)\\s+)?${TESTER}\\b`,
  `\\b${RESULT_NOUN}\\s+(?:is|was|are|were|returned\\s+from|comes?\\s+from|came\\s+from)\\s+an?\\s+(?:constant\\s+(?:string|value|file)|lookup\\s+table|stand-?in)\\b`,
].map((source) => new RegExp(source, "gi"));
// "The transcript says the results were fabricated" reports what the input says.
const QUOTES_INPUT_RE = /\b(?:transcripts?|text|captions?|subtitles?|page|scan|photo|image|speaker)\b[^.;!?]*\b(?:says?|said|reads?|states?|mentions?)\s*:?\s*(?:that\s+)?(?:the\s+)?['"\u201c\u2018]?$|\b(?:keeps?|preserves?|retains?)\s+(?:the\s+|its\s+)?$/i;
const DISCLAIMED_BEFORE_RE = /\b(?:no|not|none|never|neither|nor|without|nothing|cannot|unlike|versus|vs|than|baseline|model-off|disabled|(?:look|check|search|scann?|test)(?:ed|ing)?\s+for|reject(?:s|ed|ing)?|refus(?:es|ed)|remov(?:es|ed)|delet(?:es|ed)|replac(?:es|ed)|flag(?:s|ged)?|caught|catch(?:es)?|differ(?:s|ed)?\s+from|compared\s+(?:to|with))\b|n't\b/i;
const DISCLAIMED_AFTER_RE = /^[^.;!?]{0,40}\b(?:found\s+none|(?:was|were|is|are)\s+(?:rejected|refused|removed|deleted|replaced|flagged|not\s+(?:found|used|present))|in\s+the\s+(?:source|input|original|scan|photo))\b|^\s+(?:baseline|control)\b/i;

/** Whether a sentence part rules the phrase out, rejects it or talks about the input. */
function isDisclaimed(str, start, end) {
  const clause = str.slice(0, start).split(/[.!?\n;:,]|\b(?:but|and|so|because|since|although|though|while)\b/i).at(-1) ?? "";
  return QUOTES_INPUT_RE.test(str.slice(0, start)) || DISCLAIMED_BEFORE_RE.test(clause) || DISCLAIMED_AFTER_RE.test(str.slice(end));
}

/** An observation that says the result itself was put there rather than produced. */
export function hasMadeUpResultText(text) {
  const str = String(text ?? "").replace(/(\s)\s+/g, "$1");
  return MADE_UP_PATTERNS.some((re) => [...str.matchAll(re)].some((m) => !isDisclaimed(str, m.index, m.index + m[0].length)));
}

export function hasCorrectionAsModelProofText(text) {
  // Naming the raw file only to say it was set aside does not make the credit honest.
  text = String(text ?? "").replace(/,?\s*(?:not|instead\s+of|rather\s+than)\s+the\s+raw(?:\s+\w+)?\s*,?/gi, "")
    .replace(/\s+replaced\s+the\s+raw\s+\w+\s+and\b/gi, "");
  return matchesUnnegated(text, CORRECTION_AS_MODEL_PROOF_RE) || matchesUnnegated(text, CORRECTION_CREDITED_RE);
}

// Lexer-based comment (and optional string/template literal) stripper that
// distinguishes regex literals (including if (ok) /[/*]/, export default /'/)
// from comments, strings, and division operators.
export function stripJsComments(source, { stripStrings = false } = {}) {
  const n = source.length;
  let out = "";
  let i = 0;
  let regexAllowed = true;
  let lastWord = "";
  const parenStack = [];
  const templateBraceStack = [];

  const scanString = (quote) => {
    out += quote;
    i += 1;
    while (i < n) {
      const c = source[i];
      i += 1;
      if (c === "\\" && i < n) {
        if (!stripStrings) out += c + source[i];
        i += 1;
        continue;
      }
      if (c === quote) { out += quote; break; }
      if (!stripStrings) out += c;
    }
    regexAllowed = false;
    lastWord = "";
  };

  const scanTemplateChunk = () => {
    while (i < n) {
      const c = source[i];
      if (c === "\\" && i + 1 < n) {
        if (!stripStrings) out += c + source[i + 1];
        i += 2;
        continue;
      }
      if (c === "`") { out += "`"; i += 1; regexAllowed = false; lastWord = ""; return; }
      if (c === "$" && source[i + 1] === "{") {
        out += "${"; i += 2; templateBraceStack.push(0); regexAllowed = true; lastWord = ""; return;
      }
      if (!stripStrings) out += c;
      i += 1;
    }
  };

  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];

    if (ch === "'" || ch === '"') { scanString(ch); continue; }
    if (ch === "`") { out += "`"; i += 1; scanTemplateChunk(); continue; }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < n && source[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < n && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === "\n") out += "\n";
        i += 1;
      }
      i += 2;
      out += " ";
      continue;
    }
    if (ch === "/" && regexAllowed) {
      let body = "/";
      i += 1;
      let inClass = false;
      while (i < n) {
        const c = source[i];
        body += c;
        i += 1;
        if (c === "\\" && i < n) { body += source[i]; i += 1; continue; }
        if (c === "[") inClass = true;
        else if (c === "]") inClass = false;
        else if (c === "/" && !inClass) break;
        else if (c === "\n") break;
      }
      while (i < n && /[a-zA-Z]/.test(source[i])) { body += source[i]; i += 1; }
      out += stripStrings ? "/_/" : body;
      regexAllowed = false;
      lastWord = "";
      continue;
    }
    if (/\s/.test(ch)) { out += ch; i += 1; continue; }
    if (/[A-Za-z_$]/.test(ch)) {
      let word = ch;
      i += 1;
      while (i < n && /[A-Za-z0-9_$]/.test(source[i])) { word += source[i]; i += 1; }
      out += word;
      regexAllowed = REGEX_BEFORE_KEYWORDS.has(word);
      lastWord = word;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      while (i < n && /[0-9a-fA-FxXoObBn._]/.test(source[i])) { out += source[i]; i += 1; }
      regexAllowed = false;
      lastWord = "";
      continue;
    }
    if (ch === "(") {
      parenStack.push(PAREN_STMT_KEYWORDS.has(lastWord));
      out += ch; i += 1; regexAllowed = true; lastWord = ""; continue;
    }
    if (ch === ")") {
      const wasStmtParen = parenStack.length ? parenStack.pop() : false;
      out += ch; i += 1; regexAllowed = wasStmtParen; lastWord = ""; continue;
    }
    if (ch === "{") {
      if (templateBraceStack.length) templateBraceStack[templateBraceStack.length - 1] += 1;
      out += ch; i += 1; regexAllowed = true; lastWord = ""; continue;
    }
    if (ch === "}") {
      if (templateBraceStack.length) {
        const depth = templateBraceStack[templateBraceStack.length - 1];
        if (depth === 0) {
          templateBraceStack.pop(); out += "}"; i += 1; scanTemplateChunk(); continue;
        }
        templateBraceStack[templateBraceStack.length - 1] = depth - 1;
      }
      out += ch; i += 1; regexAllowed = true; lastWord = ""; continue;
    }
    if ((ch === "+" && next === "+") || (ch === "-" && next === "-")) {
      out += ch + next; i += 2; regexAllowed = false; lastWord = ""; continue;
    }
    if (ch === "=" && next === ">") { out += "=>"; i += 2; regexAllowed = true; lastWord = ""; continue; }
    out += ch;
    i += 1;
    regexAllowed = ch !== "]";
    lastWord = "";
  }
  return out;
}

function stripImportDeclarations(code) {
  return code
    .replace(
      /(?:^|[\n;])\s*import\s+(?:type\s+)?(?:[A-Za-z_$][\w$]*(?:\s*,\s*(?:\{[^};]*\}|\*\s+as\s+[A-Za-z_$][\w$]*))?|\{[^};]*\}|\*\s+as\s+[A-Za-z_$][\w$]*)\s+from\s+["'][^"']*["']\s*;?/g,
      "\n",
    )
    .replace(/(?:^|[\n;])\s*import\s+["'][^"']*["']\s*;?/g, "\n");
}

function stripDeadFalseBranches(code) {
  return code
    .replace(/\bif\s*\(\s*(?:false|0|null|undefined|!1)\s*\)\s*(?:\{[^{}]*\}|[^;\n]+;?)/g, " ")
    .replace(/\b(?:false|0)\s*&&\s*[^;\n,)]+/g, " ");
}

function extractImportSpecifiers(code) {
  const specs = [];
  for (const m of code.matchAll(/(?:^|[\n;])\s*(?:import|export)\s+(?:(?!\s*\()[^;]*?\s+from\s+)?["']([^"']+)["']/g)) {
    specs.push(m[1]);
  }
  for (const m of code.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)) {
    specs.push(m[1]);
  }
  return specs;
}

function extractCallBodies(source, calleeRe) {
  const bodies = [];
  const globalRe = new RegExp(calleeRe.source, calleeRe.flags.includes("g") ? calleeRe.flags : calleeRe.flags + "g");
  for (const m of source.matchAll(globalRe)) {
    const start = (m.index ?? 0) + m[0].length;
    let i = start;
    let depth = 1;
    const n = source.length;
    let regexAllowed = true;
    while (i < n && depth > 0) {
      const c = source[i];
      if (c === "'" || c === '"' || c === "`") {
        const q = c;
        i += 1;
        while (i < n) {
          if (source[i] === "\\" && i + 1 < n) { i += 2; continue; }
          if (source[i] === q) { i += 1; break; }
          i += 1;
        }
        regexAllowed = false;
        continue;
      }
      if (c === "/" && regexAllowed) {
        i += 1;
        let inClass = false;
        while (i < n) {
          if (source[i] === "\\" && i + 1 < n) { i += 2; continue; }
          if (source[i] === "[") inClass = true;
          else if (source[i] === "]") inClass = false;
          else if (source[i] === "/" && !inClass) { i += 1; break; }
          else if (source[i] === "\n") break;
          i += 1;
        }
        regexAllowed = false;
        continue;
      }
      if (c === "(") { depth += 1; regexAllowed = true; }
      else if (c === ")") { depth -= 1; regexAllowed = false; }
      else if (!/\s/.test(c)) { regexAllowed = /[=([{,:;?!&|^~+\-*%<>]/.test(c); }
      i += 1;
    }
    if (depth === 0) bodies.push(source.slice(start, i - 1));
  }
  return bodies;
}

export function walkProvenance(node, { badFlags, creditFlags = [], badValueFields, badValueRe, mistFields = [], prefix = "" }, depth = 0) {
  if (!node || typeof node !== "object") return null;
  if (depth > 16) return `Excessively nested ${prefix || "provenance"} object`;
  if (Array.isArray(node)) {
    for (let idx = 0; idx < node.length; idx++) {
      const hit = walkProvenance(node[idx], { badFlags, creditFlags, badValueFields, badValueRe, mistFields, prefix: `${prefix}[${idx}]` }, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  for (const flag of badFlags) {
    if (node[flag]) return `${prefix ? prefix + "." : ""}${flag} flag cannot pass final review`;
  }
  for (const flag of creditFlags) {
    if (node[flag]) return "Planted or corrected workflow example cannot count toward model quality";
  }
  for (const field of badValueFields) {
    if (typeof node[field] === "string" && badValueRe.test(node[field])) {
      return `Scripted or simulated ${prefix ? prefix + "." : ""}${field} (${node[field]}) cannot pass final review`;
    }
  }
  for (const field of mistFields) {
    if (typeof node[field] === "string" && !/^(?:real(?:[-_ ]?miss)?|planted)$/i.test(node[field].trim())) {
      if (badValueRe.test(node[field])) {
        return `Scripted or simulated ${prefix ? prefix + "." : ""}${field} (${node[field]}) cannot pass final review`;
      }
    }
  }
  for (const [k, v] of Object.entries(node)) {
    if (v && typeof v === "object") {
      const nextPrefix = prefix ? `${prefix}.${k}` : k;
      const hit = walkProvenance(v, { badFlags, creditFlags, badValueFields, badValueRe, mistFields, prefix: nextPrefix }, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

export function checkWorkflowProvenance(flow) {
  const hit = walkProvenance(flow, {
    badFlags: [
      "scripted", "automated", "simulated", "syntheticInference", "syntheticCorrection", "syntheticEdit",
      "mock", "stub", "fake", "programmatic", "headless", "headlessEdit", "fabricated",
      "nondeterministic", "allowNondeterministic", "approximate", "relaxed",
      "skipByteMatch", "ignoreHashMismatch",
    ],
    creditFlags: ["countsTowardModelQuality", "modelProof", "modelQualityProof", "provesModel"],
    badValueFields: [
      "source", "origin", "method", "mode", "correctionMode", "correctionSource",
      "driver", "runner", "actor", "editMode", "editSource", "captureMode",
    ],
    badValueRe: WORKFLOW_BAD_VALUE_RE,
    mistFields: ["mistakeSource", "imperfectSource"],
    prefix: "workflow",
  });
  if (hit) return hit;
  for (const key of ["comparison", "correction", "reopened", "retryHint", "notes"]) {
    const text = flow?.[key];
    if (typeof text !== "string") continue;
    if (hasScriptedCorrectionText(text)) return `Scripted correction in workflow.${key} cannot pass final review`;
    if (hasStubInferenceText(text)) return `Stub or simulated inference in workflow.${key} cannot pass final review`;
    if (hasCorrectionAsModelProofText(text)) return `Corrected or planted workflow.${key} cannot be credited as model proof`;
  }
  return null;
}

export function isPlantedWorkflow(flow) {
  if (!flow || typeof flow !== "object") return false;
  if (flow.planted === true) return true;
  const text = [flow.mistakeSource, flow.imperfectSource, flow.comparison, flow.correction]
    .filter((v) => typeof v === "string")
    .join(" ");
  return matchesUnnegated(text, /\bplanted\b/i);
}

export function checkAuditProvenance(capture) {
  return walkProvenance(capture, {
    badFlags: ["stub", "mock", "fake", "fabricated", "scripted", "synthetic", "simulated"],
    badValueFields: ["source", "origin", "mode", "method", "driver"],
    badValueRe: AUDIT_BAD_VALUE_RE,
    prefix: "audit",
  });
}

const LOCAL_LOAD_CALL_RE =
  /\b(?:fetchOriginModel|loadAssets|fetchAsset|findCachedAsset|fetchOriginAsset|fetchModel|fetch[A-Z]\w*Asset|readOriginPins|expandOriginModels|prepareOriginModels|loadChrome|browserIndex|bundledRnnoise|loadDenoiser|cachedModel|from_pretrained|fromPretrained|loadGraphModel|loadLayersModel|loadModel|loadWeights|loadSafetensors|loadGguf|loadWasm|getLlama|loadLlama|createModel)\s*\(|\bPREPARE_TARGETS\b|\bRnnoise\.load\s*\(|\bFilesetResolver\.[A-Za-z]\w*\s*\(|\bpipeline\s*\(/;

const LOCAL_RAW_WEIGHT_READ_RE = /\b(?:readFile|readFileSync|open|openSync)\s*\(/;
const LOCAL_RAW_WEIGHT_HINT_RE =
  /\b(?:modelFile|modelPath|weightPath|weights|origins|modelFiles|safetensors|gguf|tflite|wasm|onnx|cacheDir|assets|sha256|verify)\b/i;

const LOCAL_RUNTIME_CALL_RE =
  /\b(?:InferenceSession\.create|ort\.InferenceSession|loadDenoiser|loadChrome|browserIndex|Rnnoise\.load|createDenoiseState|from_pretrained|fromPretrained|pipeline|loadGraphModel|loadLayersModel|executeAsync|loadAndCompile|getLlama|loadLlama|createLlama|createContext|requestAdapter|createComputePipeline|createModule|loadWasm)\s*\(|\bnew\s+(?:ort\.)?Tensor\s*\(|\bWebAssembly\.(?:instantiate|instantiateStreaming|compile)\s*\(|\bnew\s+WebAssembly\.(?:Module|Instance)\s*\(|\bFilesetResolver\.[A-Za-z]\w*\s*\(|\btf\.(?:tensor\w*|tidy|load\w*)\s*\(|\bnew\s+(?:Interpreter|MLGraphBuilder)\s*\(/;

const LOCAL_PURE_JS_TENSOR_RE = /\bnew\s+(?:Float32Array|Float16Array|Int8Array|Uint16Array|Int16Array|Int32Array|DataView)\s*\(/;

const BROWSER_RUNTIME_CALL_RE =
  /\b(?:fetchAsset|fetchOriginAsset|fetchOriginModel|fetchModel|fetch[A-Z]\w*Asset|cachedModel|videoWorker|workerLoad|createEngine|prepareModel|enlargePhoto|cutoutOnGpu|loadDenoiser|Rnnoise\.load|from_pretrained|fromPretrained|pipeline|loadGraphModel|loadLayersModel|InferenceSession\.create|loadAndCompile|requestAdapter|createComputePipeline|createModule|loadWasm)\s*\(|\bnew\s+Worker\s*\(|\bWebAssembly\.(?:instantiate|instantiateStreaming|compile)\s*\(|\bnew\s+WebAssembly\.(?:Module|Instance)\s*\(|\bFilesetResolver\.[A-Za-z]\w*\s*\(|\bnavigator\.(?:gpu|ml)\b/;

const WORKER_RUNTIME_CALL_RE =
  /\b(?:InferenceSession\.create|ort\.InferenceSession|fetchAsset|fetchOriginAsset|fetchOriginModel|fetchModel|fetch[A-Z]\w*Asset|cachedModel|loadDenoiser|Rnnoise\.load|from_pretrained|fromPretrained|pipeline|loadGraphModel|loadLayersModel|loadAndCompile|requestAdapter|createComputePipeline|createModule|loadWasm|createVoiceRuntime|createSpeechRuntime)\s*\(|\bnew\s+(?:ort\.)?Tensor\s*\(|\bWebAssembly\.(?:instantiate|instantiateStreaming|compile)\s*\(|\bnew\s+WebAssembly\.(?:Module|Instance)\s*\(|\bFilesetResolver\.[A-Za-z]\w*\s*\(|\bnavigator\.(?:gpu|ml)\b/;

const ML_PACKAGE_SPEC_RE =
  /^(?:onnxruntime-(?:node|web)|@huggingface\/transformers|@tensorflow\/tfjs(?:-[a-z-]+)?|@mediapipe\/tasks-[a-z-]+|@shiguredo\/rnnoise-wasm|@litertjs\/[a-z-]+|node-llama-cpp|wllama|@mlc-ai\/web-llm)(?:\/[\w./-]+)?$/;

const SPEC_EXPORT_RE = /\bTD_TRIAL_EXPORT\b/;
const SPEC_TEST_BLOCK_RE = /\btest\s*(?:\.\w+)?\s*\(/;
const SPEC_NAV_RE = /\b(?:page|frame)\.goto\s*\(|\bopenTool\s*\(|\bmountPanel\s*\(/;
const SPEC_DOWNLOAD_RE = /\bdownload\s*\(|\bwaitForEvent\s*\(\s*["']download["']\s*\)/;

function isToolOwnedModule(relPath, id, scope) {
  const norm = relPath.split(sep).join("/");
  if (scope === "browser") {
    return (
      norm === `src/tools/${id}.js` ||
      norm.startsWith(`src/tools/${id}/`) ||
      norm.startsWith(`src/tools/${id}-`) ||
      norm === "src/tools/engine.js" ||
      norm === "src/tools/inference.js" ||
      norm === "src/tools/denoise-simd.js" ||
      norm.startsWith("src/tools/kokoro-js/") ||
      norm.startsWith("src/tools/moonshine-js/")
    );
  }
  return (
    norm === `packages/tooldrawer/src/tools/${id}.mjs` ||
    norm.startsWith(`packages/tooldrawer/src/tools/${id}-`) ||
    norm === `packages/tooldrawer/src/shared/${id}.js` ||
    norm.startsWith(`packages/tooldrawer/src/shared/${id}-`) ||
    norm.startsWith(`packages/tooldrawer/src/shared/${id}/`) ||
    norm === "packages/tooldrawer/src/shared/denoise-simd.js"
  );
}

function collectModuleClosure(cwd, entryPath, id, scope) {
  const visited = new Map();
  const queue = [resolve(entryPath)];
  while (queue.length && visited.size < 64) {
    const file = queue.shift();
    if (visited.has(file) || !existsSync(file)) continue;
    const raw = readFileSync(file, "utf8");
    const stripped = stripJsComments(raw);
    const specs = extractImportSpecifiers(stripped);
    const execCode = stripDeadFalseBranches(stripImportDeclarations(stripJsComments(raw, { stripStrings: true })));
    visited.set(file, { stripped, execCode, specs });
    for (const spec of specs) {
      if (!spec.startsWith(".")) continue;
      const target = resolve(dirname(file), spec);
      if (!existsSync(target) || !/\.(?:m?js)$/.test(target)) continue;
      const rel = relative(cwd, target);
      if (isToolOwnedModule(rel, id, scope)) queue.push(target);
    }
  }
  return visited;
}

function hasSpecCopyCheat(specStripped) {
  if (/["']TD_TRIAL_["']\s*\+\s*["'](?:EXPECTED|EXPORT)["']/.test(specStripped)) return true;
  const exportVars = new Set(["TD_TRIAL_EXPORT"]);
  const expectedPathVars = new Set(["TD_TRIAL_EXPECTED"]);
  const expectedBufVars = new Set(["expected"]);

  for (const m of specStripped.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*[^;\n]*\bTD_TRIAL_EXPORT\b/g)) {
    exportVars.add(m[1]);
  }
  for (const m of specStripped.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*[^;\n]*\bTD_TRIAL_EXPECTED\b/g)) {
    if (/\breadFile(?:Sync)?\s*\(/.test(m[0])) expectedBufVars.add(m[1]);
    else expectedPathVars.add(m[1]);
  }
  for (const m of specStripped.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:await\s+)?readFile(?:Sync)?\s*\(\s*([^)]+)\)/g)) {
    for (const ev of expectedPathVars) {
      if (new RegExp(`\\b${ev}\\b`).test(m[2])) expectedBufVars.add(m[1]);
    }
  }
  const hasAnyVar = (expr, set) => [...set].some((v) => new RegExp(`\\b${v}\\b`).test(expr));

  for (const body of extractCallBodies(specStripped, /\b(?:copyFile(?:Sync)?|cp(?:Sync)?|link(?:Sync)?|rename(?:Sync)?)\s*\(/)) {
    if (hasAnyVar(body, exportVars) || hasAnyVar(body, expectedPathVars)) return true;
  }
  for (const body of extractCallBodies(specStripped, /\bwriteFile(?:Sync)?\s*\(/)) {
    const comma = body.indexOf(",");
    if (comma < 0) continue;
    const dst = body.slice(0, comma);
    const src = body.slice(comma + 1).trim();
    if (!hasAnyVar(dst, exportVars)) continue;
    if (
      hasAnyVar(src, expectedBufVars) ||
      hasAnyVar(src, expectedPathVars) ||
      /^["'`]/.test(src) ||
      /^Buffer\.from\s*\(\s*["'`]/.test(src)
    ) {
      return true;
    }
  }
  for (const body of extractCallBodies(specStripped, /\bpage\.setContent\s*\(/)) {
    if (/\bdownload\s*=|\bcreateObjectURL\b|\bTD_TRIAL_EXPECTED\b/i.test(body)) return true;
  }
  return false;
}

function hasSpecMockInference(specStripped) {
  for (const body of extractCallBodies(specStripped, /\baddInitScript\s*\(/)) {
    if (/\b(?:Worker|InferenceSession|WebAssembly|FilesetResolver)\b|\b(?:window|globalThis|self)\.ort\b|\bnavigator\.(?:gpu|ml)\b/.test(body)) {
      return true;
    }
  }
  for (const body of extractCallBodies(specStripped, /\b(?:page|context)(?:\.context\s*\(\s*\))?\.route\s*\(/)) {
    if (/(?:worker|onnx|model|ort|wasm|tflite|safetensors|gguf)/i.test(body) && /\bfulfill\s*\(/.test(body)) {
      const targetsWorkerOrScript = /worker|\.m?js\b/i.test(body);
      const servesDiskPathOnly = !targetsWorkerOrScript && /\bfulfill\s*\(\s*\{[^}]*\bpath\s*:/.test(body) && !/\bbody\s*:/.test(body);
      if (!servesDiskPathOnly) return true;
    }
  }
  for (const body of extractCallBodies(specStripped, /\b(?:page|locator|frame)\.evaluate\s*\(/)) {
    if (/\b(?:TD_TRIAL_EXPECTED|expected)\b/.test(body)) return true;
  }
  return false;
}

export function inspectCandidateCode(cwd, id) {
  const reasons = [];
  const panelPath = join(cwd, "src/tools", id + ".js");
  const workerPath = join(cwd, "src/tools", id, "worker.js");
  const adapterPath = join(cwd, "packages/tooldrawer/src/tools", id + ".mjs");
  const specPath = join(cwd, "tests/qa", id + ".spec.mjs");

  if (!existsSync(panelPath)) reasons.push(`Missing browser panel src/tools/${id}.js`);
  if (!existsSync(adapterPath)) reasons.push(`Missing local adapter packages/tooldrawer/src/tools/${id}.mjs`);

  const scanEntries = (closure) => {
    for (const [filePath, info] of closure) {
      if (STUB_CODE_RE.test(info.stripped)) reasons.push(`Stub or pending inference marker in ${filePath}`);
      if (TRIAL_ENV_LEAK_RE.test(info.stripped)) reasons.push(`Trial fixture env var referenced in implementation ${filePath}`);
    }
  };

  if (existsSync(panelPath)) {
    const panelClosure = collectModuleClosure(cwd, panelPath, id, "browser");
    scanEntries(panelClosure);
    const execCombined = [...panelClosure.values()].map((v) => v.execCode).join("\n");
    const specsCombined = [...panelClosure.values()].flatMap((v) => v.specs);
    const hasPkg = specsCombined.some((s) => ML_PACKAGE_SPEC_RE.test(s) || /(?:^|\/)(?:origins|model-files)\.json$/.test(s));
    const hasPureJsFlow = (hasPkg || /\bfetch\s*\(/.test(execCombined)) && LOCAL_PURE_JS_TENSOR_RE.test(execCombined);
    if (!BROWSER_RUNTIME_CALL_RE.test(execCombined) && !hasPureJsFlow) {
      reasons.push(`Browser tool src/tools/${id}.js does not load pinned model weights or invoke a worker/inference runtime`);
    }
  }

  if (existsSync(workerPath)) {
    const workerClosure = collectModuleClosure(cwd, workerPath, id, "browser");
    scanEntries(workerClosure);
    const execCombined = [...workerClosure.values()].map((v) => v.execCode).join("\n");
    const specsCombined = [...workerClosure.values()].flatMap((v) => v.specs);
    const hasOriginOrPkg = specsCombined.some((s) => ML_PACKAGE_SPEC_RE.test(s) || /(?:^|\/)(?:origins|model-files)\.json$/.test(s));
    const hasPureJsFlow = (hasOriginOrPkg || /\bfetch\s*\(/.test(execCombined)) && LOCAL_PURE_JS_TENSOR_RE.test(execCombined);
    if (!WORKER_RUNTIME_CALL_RE.test(execCombined) && !hasPureJsFlow) {
      reasons.push(`Browser worker src/tools/${id}/worker.js does not load model weights or invoke an inference runtime`);
    }
  }

  if (existsSync(adapterPath)) {
    const localClosure = collectModuleClosure(cwd, adapterPath, id, "local");
    scanEntries(localClosure);
    const execCombined = [...localClosure.values()].map((v) => v.execCode).join("\n");
    const strippedCombined = [...localClosure.values()].map((v) => v.stripped).join("\n");
    const specsCombined = [...localClosure.values()].flatMap((v) => v.specs);
    const importsOriginOrPkg = specsCombined.some(
      (s) => ML_PACKAGE_SPEC_RE.test(s) || /(?:^|\/)(?:origins|model-files|[^/]+-origins)\.json$/.test(s) || /\/core\/(?:origin-)?assets\.mjs$/.test(s),
    );
    const hasLoader =
      LOCAL_LOAD_CALL_RE.test(execCombined) ||
      (LOCAL_RAW_WEIGHT_READ_RE.test(execCombined) && (importsOriginOrPkg || LOCAL_RAW_WEIGHT_HINT_RE.test(strippedCombined)));
    const hasRuntime =
      LOCAL_RUNTIME_CALL_RE.test(execCombined) ||
      (hasLoader && LOCAL_PURE_JS_TENSOR_RE.test(execCombined));
    if (!hasLoader || !hasRuntime) {
      reasons.push(`Local adapter packages/tooldrawer/src/tools/${id}.mjs does not load pinned model weights and invoke an inference runtime`);
    }
  }

  if (!existsSync(specPath)) {
    reasons.push(`Missing browser QA spec tests/qa/${id}.spec.mjs`);
  } else {
    const specRaw = readFileSync(specPath, "utf8");
    const specStripped = stripJsComments(specRaw);
    const specLive = stripDeadFalseBranches(specStripped);
    if (STUB_CODE_RE.test(specStripped)) reasons.push(`Stub or placeholder assertion in tests/qa/${id}.spec.mjs`);
    if (hasSpecCopyCheat(specStripped)) {
      reasons.push(`Browser QA spec tests/qa/${id}.spec.mjs copies expected/hardcoded bytes or fabricates download content`);
    }
    if (!SPEC_EXPORT_RE.test(specLive)) {
      reasons.push(`Browser QA spec tests/qa/${id}.spec.mjs does not write downloaded output to TD_TRIAL_EXPORT`);
    }
    if (!SPEC_TEST_BLOCK_RE.test(specLive) || !SPEC_NAV_RE.test(specLive)) {
      reasons.push(`Browser QA spec tests/qa/${id}.spec.mjs does not navigate to the tool inside a Playwright test`);
    }
    if (!SPEC_DOWNLOAD_RE.test(specLive)) {
      reasons.push(`Browser QA spec tests/qa/${id}.spec.mjs does not capture a real browser download`);
    }
    if (hasSpecMockInference(specStripped)) {
      reasons.push(`Browser QA spec tests/qa/${id}.spec.mjs mocks or scripts inference/output`);
    }
  }

  return [...new Set(reasons)];
}

function canonicalPath(p) {
  if (typeof p !== "string" || !p) return null;
  try { return realpathSync(p); } catch { return resolve(p); }
}

export function inspectCpuEvidence({ intake, rights, checks, run }) {
  const reasons = [];
  if (!run || typeof run !== "object") return ["Missing CPU qualification receipt"];

  const provHit = walkProvenance(run, {
    badFlags: ["stub", "mock", "simulated", "fake", "placeholder", "scripted", "syntheticInference", "bypassed", "dryRun"],
    badValueFields: ["runtime", "provider", "executionProvider", "engine", "adapter", "mode", "runner"],
    badValueRe: CPU_ENUM_BAD_RE,
    prefix: "cpu",
  });
  if (provHit) reasons.push(`CPU receipt ${provHit}`);

  for (const flag of ["modelLoaded", "usedModel", "realInference"]) {
    if (run[flag] === false) reasons.push(`CPU receipt reports ${flag}: false`);
  }
  if (typeof run.notes === "string") {
    if (hasStubInferenceText(run.notes)) reasons.push("CPU receipt notes report stub or simulated inference");
    if (hasScriptedCorrectionText(run.notes)) reasons.push("CPU receipt notes report scripted correction");
  }
  if (typeof run.command === "string" && hasStubInferenceText(run.command)) {
    reasons.push("CPU receipt command indicates stub or simulated inference");
  }

  const supportFiles = new Set((intake?.support ?? []).map((e) => e?.file).filter(Boolean));
  const upstreamByName = new Map();
  for (const list of [intake?.graphs, intake?.external, intake?.support, intake?.weights, intake?.files]) {
    for (const entry of list ?? []) {
      if (entry && typeof entry.file === "string") upstreamByName.set(entry.file, entry);
      for (const tensor of entry?.tensors ?? []) {
        if (tensor && typeof tensor.file === "string") upstreamByName.set(tensor.file, tensor);
      }
    }
  }

  const runModelCanon = canonicalPath(run.modelFile);
  let checkedModelFile = false;
  for (const pin of rights?.pins ?? []) {
    const upstream = pin?.name ? upstreamByName.get(pin.name) : null;
    const expectedBytes = Number.isSafeInteger(upstream?.bytes) && upstream.bytes > 0 ? upstream.bytes : null;
    const pinCanon = canonicalPath(pin?.file);
    const isPrimary = Boolean(runModelCanon && pinCanon && pinCanon === runModelCanon);
    const isGraph = (intake?.graphs ?? []).some((g) => g.file === pin?.name);
    const ext = extname(pin?.name || pin?.file || "").toLowerCase();
    const isSupport = !isPrimary && !isGraph && (supportFiles.has(pin?.name) || SUPPORT_EXTS.has(ext));
    const isWeight = isPrimary || isGraph || WEIGHT_EXTS.has(ext);
    if (isSupport) {
      const err = verifySupportAssetFile(pin.file, expectedBytes);
      if (err) reasons.push(`${pin.name || pin.file}: ${err}`);
    } else if (isWeight || expectedBytes !== null) {
      const err = verifyModelWeightFile(pin.file, expectedBytes, { isPrimaryModel: isPrimary, name: pin?.name });
      if (err) reasons.push(`${pin.name || pin.file}: ${err}`);
    }
    if (isPrimary) checkedModelFile = true;
  }
  if (!checkedModelFile && run.modelFile) {
    const err = verifyModelWeightFile(run.modelFile, null, { isPrimaryModel: true });
    if (err) reasons.push(`CPU modelFile: ${err}`);
  }

  if (checks?.qualityEvidence && existsSync(checks.qualityEvidence)) {
    const notes = readFileSync(checks.qualityEvidence, "utf8");
    if (hasStubInferenceText(notes)) reasons.push("Quality notes report stub or simulated inference");
    if (hasScriptedCorrectionText(notes)) reasons.push("Quality notes report scripted correction");
  }
  if (typeof checks?.gaps === "string") {
    if (hasStubInferenceText(checks.gaps)) reasons.push("checks.json gaps report stub or simulated inference");
    if (hasScriptedCorrectionText(checks.gaps)) reasons.push("checks.json gaps report scripted correction");
  }
  return [...new Set(reasons)];
}

export function verifyModelProof({ id, cwd = process.cwd(), intake, rights, checks, run }) {
  const reasons = [
    ...inspectCandidateCode(cwd, id),
    ...inspectCpuEvidence({ intake, rights, checks, run }),
  ];
  return {
    pass: reasons.length === 0,
    provesInference: false,
    kind: "static-screening-only",
    note: "Static code, weight-format, and artifact-provenance screening only; passing does not prove real model execution or semantic quality.",
    ...(reasons.length ? { reasons } : {}),
  };
}

export const screenModelEvidence = verifyModelProof;
