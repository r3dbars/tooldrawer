import { inputError } from "../core/errors.mjs";
import { KOKORO_VOICES } from "../shared/kokoro-voices.js";

export const DEFAULT_VOICE = "af_heart";

// The website's voices and tone labels (src/tools/kokoro-voices.js) are the one
// source, so describing a voice picks the same voice everywhere.
const ACCENTS = { US: "American", UK: "British" };
export const VOICES = Object.freeze(KOKORO_VOICES.map(({ id, name, reg, tone }) => {
  const accent = ACCENTS[reg], gender = id[1] === "f" ? "female" : "male";
  return Object.freeze({ id, name, accent, gender, tone: tone.toLowerCase(), description: `${tone} ${accent} ${gender} voice` });
}));

// Each voice as the schemas and errors describe it: "Heart (af_heart, warm US female)".
export const VOICE_LIST = KOKORO_VOICES.map(({ id, name, reg, tone }) =>
  `${name} (${id}, ${tone.toLowerCase()} ${reg} ${id[1] === "f" ? "female" : "male"})`).join(", ");

export const voiceIds = Object.freeze(VOICES.map((voice) => voice.id));

const VOICE_BY_ID = new Map(VOICES.map((voice) => [voice.id, voice]));
const VOICE_BY_NAME = new Map(VOICES.map((voice) => [voice.name.toLowerCase(), voice]));

// Other words people use for each voice, closest first. The voice's own tone
// label always counts for more.
const VOICE_WORDS = {
  af_heart: {
    primary: ["friendly", "natural", "expressive", "balanced"],
    secondary: ["clear", "calm", "classic", "storyteller", "storytelling"],
  },
  af_bella: {
    primary: ["gentle", "calm", "soothing", "smooth", "quiet", "tender", "relaxed"],
    secondary: ["warm", "light", "natural"],
  },
  af_nova: {
    primary: ["energetic", "lively", "upbeat", "cheerful", "vibrant", "modern"],
    secondary: ["clear", "crisp", "friendly", "direct"],
  },
  af_sky: {
    primary: ["light", "breezy", "breathy", "delicate", "ethereal"],
    secondary: ["bright", "soft", "gentle", "clear"],
  },
  am_michael: {
    primary: ["low", "bass", "baritone", "steady", "resonant", "rich", "authoritative", "warm"],
    secondary: ["calm", "soft", "gentle", "natural", "friendly", "soothing", "smooth", "balanced"],
  },
  am_adam: {
    primary: ["direct", "sharp", "clean", "articulate", "punchy"],
    secondary: ["clear", "bright", "energetic", "upbeat", "lively", "modern", "friendly", "steady"],
  },
  bf_emma: {
    primary: ["poised", "polished", "refined", "articulate", "elegant", "posh"],
    secondary: ["crisp", "warm", "soft", "bright", "natural", "classic", "friendly"],
  },
  bm_george: {
    primary: ["storyteller", "storytelling", "audiobook", "distinguished", "formal"],
    secondary: ["warm", "deep", "crisp", "refined", "posh", "clear", "calm", "natural", "resonant", "authoritative", "steady"],
  },
};

const ACCENT_ALIASES = new Map([
  ["us", "American"],
  ["usa", "American"],
  ["american", "American"],
  ["america", "American"],
  ["uk", "British"],
  ["gb", "British"],
  ["britain", "British"],
  ["british", "British"],
  ["england", "British"],
]);

const GENDER_ALIASES = new Map([
  ["female", "female"],
  ["woman", "female"],
  ["women", "female"],
  ["lady", "female"],
  ["feminine", "female"],
  ["male", "male"],
  ["man", "male"],
  ["men", "male"],
  ["guy", "male"],
  ["gentleman", "male"],
  ["masculine", "male"],
]);

for (const { id } of VOICES) if (!VOICE_WORDS[id]) throw new Error(`${id} needs an entry in VOICE_WORDS in src/tools/voices.mjs.`);

const KNOWN_TONES = new Set(
  VOICES.flatMap((voice) => [voice.tone, ...VOICE_WORDS[voice.id].primary, ...VOICE_WORDS[voice.id].secondary]),
);

const DEFAULT_TOKENS = new Set([
  "default",
  "auto",
  "standard",
  "recommended",
  "good",
  "nice",
  "great",
  "best",
  "pleasant",
  "quality",
]);

const FILLER_TOKENS = new Set([
  "a",
  "an",
  "the",
  "voice",
  "voices",
  "narrator",
  "narration",
  "speaker",
  "reader",
  "accent",
  "tone",
  "style",
  "sound",
  "sounding",
  "with",
  "in",
  "for",
  "of",
  "and",
  "please",
  "very",
  "really",
  "slightly",
  "quite",
  "somewhat",
  "more",
  "most",
  "kokoro",
  "english",
]);

// "af heart" is the ID af_heart.
const SPACED_ID = new RegExp(`\\b([ab][fm])[- ](${VOICES.map((voice) => voice.name.toLowerCase()).join("|")})\\b`, "g");

const VOICE_HINT = "Use a Kokoro voice ID (e.g. af_heart, bf_emma, bm_george), a short name (heart, emma), or a description (warm female, british male).";

function unsupportedVoiceError(raw, detail) {
  const suffix = detail ? `: ${detail}` : "";
  return inputError(
    `Unsupported voice "${raw}"${suffix}. Supported voices: ${VOICE_LIST}.`,
    VOICE_HINT,
    { voice: raw, supportedVoices: voiceIds },
  );
}

function normalizePhrase(raw) {
  return raw
    .trim()
    .toLowerCase()
    .replace(/\ben[-_]us\b/g, "us")
    .replace(/\ben[-_](?:gb|uk)\b/g, "uk")
    .replace(/\bu\.s\.a\.?(?=\s|$|[,.;:!?/()-])/g, "us")
    .replace(/\bu\.s\.?(?=\s|$|[,.;:!?/()-])/g, "us")
    .replace(/\bu\.k\.?(?=\s|$|[,.;:!?/()-])/g, "uk")
    .replace(/\bunited\s+states\b/g, "us")
    .replace(/\bunited\s+kingdom\b/g, "uk")
    .replace(/\bgreat\s+britain\b/g, "uk")
    .replace(/\b(british|uk)\s+english\b/g, "uk")
    .replace(/\b(american|us|usa)\s+english\b/g, "us")
    .replace(/\benglish\s+accent\b/g, "british accent")
    .replace(/\bsoft[\s-]+spoken\b/g, "soft")
    .replace(/\bwell[\s-]+spoken\b/g, "articulate")
    .replace(SPACED_ID, "$1_$2")
    .replace(/['’]s\b/g, "");
}

function tokenize(normalized) {
  const rawTokens = normalized
    .replace(/[,.;:!?()[\]"'’/\\-]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  const tokens = [];
  for (const token of rawTokens) {
    if (VOICE_BY_ID.has(token) || !token.includes("_")) {
      tokens.push(token);
      continue;
    }
    const parts = token.split("_").filter(Boolean);
    // Split underscore-separated descriptive aliases (e.g. "british_male", "warm_female"),
    // while preserving unrecognized voice-ID-like tokens (e.g. "af_sarah", "bm_heart") intact.
    if (
      parts.length >= 2 &&
      parts.every(
        (part) =>
          ACCENT_ALIASES.has(part) ||
          GENDER_ALIASES.has(part) ||
          KNOWN_TONES.has(part) ||
          DEFAULT_TOKENS.has(part) ||
          FILLER_TOKENS.has(part),
      )
    ) {
      tokens.push(...parts);
    } else {
      tokens.push(token);
    }
  }
  return tokens;
}

export function getVoice(id) {
  return VOICE_BY_ID.get(id);
}

export function resolveVoice(input) {
  if (input === undefined || input === null) {
    return DEFAULT_VOICE;
  }
  if (typeof input !== "string") {
    throw inputError(
      `Voice must be a string. Supported voices: ${VOICE_LIST}.`,
      VOICE_HINT,
      { voice: input, supportedVoices: voiceIds },
    );
  }

  const trimmed = input.trim();
  if (!trimmed) {
    return DEFAULT_VOICE;
  }

  const directKey = trimmed
    .toLowerCase()
    .replace(/^voices\//, "")
    .replace(/\.bin$/, "")
    .replace(/[\s-]+/g, "_");
  if (VOICE_BY_ID.has(directKey)) {
    return directKey;
  }

  const normalized = normalizePhrase(trimmed);
  const tokens = tokenize(normalized);

  if (tokens.length === 0) {
    throw unsupportedVoiceError(trimmed);
  }

  let namedVoice = null;
  let accent = null;
  let gender = null;
  let hasDefaultSignal = false;
  const tones = [];
  const unknown = [];

  for (const token of tokens) {
    if (VOICE_BY_ID.has(token)) {
      const voice = VOICE_BY_ID.get(token);
      if (namedVoice && namedVoice.id !== voice.id) {
        throw unsupportedVoiceError(trimmed, `conflicting voices "${namedVoice.id}" and "${voice.id}"`);
      }
      namedVoice = voice;
      continue;
    }

    if (VOICE_BY_NAME.has(token)) {
      const voice = VOICE_BY_NAME.get(token);
      if (namedVoice && namedVoice.id !== voice.id) {
        throw unsupportedVoiceError(trimmed, `conflicting voices "${namedVoice.name}" and "${voice.name}"`);
      }
      namedVoice = voice;
      continue;
    }

    if (ACCENT_ALIASES.has(token)) {
      const nextAccent = ACCENT_ALIASES.get(token);
      if (accent && accent !== nextAccent) {
        throw unsupportedVoiceError(trimmed, `conflicting accents "${accent}" and "${nextAccent}"`);
      }
      accent = nextAccent;
      continue;
    }

    if (GENDER_ALIASES.has(token)) {
      const nextGender = GENDER_ALIASES.get(token);
      if (gender && gender !== nextGender) {
        throw unsupportedVoiceError(trimmed, `conflicting genders "${gender}" and "${nextGender}"`);
      }
      gender = nextGender;
      continue;
    }

    if (KNOWN_TONES.has(token)) {
      tones.push(token);
      continue;
    }

    if (DEFAULT_TOKENS.has(token)) {
      hasDefaultSignal = true;
      continue;
    }

    if (FILLER_TOKENS.has(token)) {
      continue;
    }

    unknown.push(token);
  }

  if (unknown.length > 0) {
    throw unsupportedVoiceError(trimmed, `unrecognized term${unknown.length > 1 ? "s" : ""} "${unknown.join(", ")}"`);
  }

  if (namedVoice) {
    if (accent && namedVoice.accent !== accent) {
      throw unsupportedVoiceError(
        trimmed,
        `${namedVoice.name} (${namedVoice.id}) is ${namedVoice.accent}, not ${accent}`,
      );
    }
    if (gender && namedVoice.gender !== gender) {
      throw unsupportedVoiceError(
        trimmed,
        `${namedVoice.name} (${namedVoice.id}) is ${namedVoice.gender}, not ${gender}`,
      );
    }
    return namedVoice.id;
  }

  if (!accent && !gender && tones.length === 0) {
    if (hasDefaultSignal) {
      return DEFAULT_VOICE;
    }
    throw unsupportedVoiceError(trimmed);
  }

  const candidates = VOICES.filter(
    (voice) => (!accent || voice.accent === accent) && (!gender || voice.gender === gender),
  );

  if (candidates.length === 0) {
    throw unsupportedVoiceError(trimmed);
  }

  if (tones.length === 0) {
    return candidates[0].id;
  }

  let best = candidates[0];
  let bestScore = -1;

  for (const voice of candidates) {
    const { primary, secondary } = VOICE_WORDS[voice.id];
    let score = 0;
    for (const tone of tones) {
      if (voice.tone === tone) {
        score += 20;
      } else if (primary.includes(tone)) {
        score += 10;
      } else if (secondary.includes(tone)) {
        score += 4;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      best = voice;
    }
  }

  return best.id;
}
