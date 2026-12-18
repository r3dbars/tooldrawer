import { inputError } from "../core/errors.mjs";

export const DEFAULT_VOICE = "af_heart";

export const VOICES = Object.freeze([
  Object.freeze({
    id: "af_heart",
    name: "Heart",
    accent: "American",
    gender: "female",
    description: "Warm, natural American female voice",
    aliases: Object.freeze(["heart", "default", "warm", "warm female", "american female", "us female"]),
  }),
  Object.freeze({
    id: "af_bella",
    name: "Bella",
    accent: "American",
    gender: "female",
    description: "Soft, gentle American female voice",
    aliases: Object.freeze(["bella", "soft", "soft female", "gentle female", "calm female"]),
  }),
  Object.freeze({
    id: "af_nova",
    name: "Nova",
    accent: "American",
    gender: "female",
    description: "Clear, lively American female voice",
    aliases: Object.freeze(["nova", "clear", "clear female", "energetic female", "upbeat female"]),
  }),
  Object.freeze({
    id: "af_sky",
    name: "Sky",
    accent: "American",
    gender: "female",
    description: "Bright, airy American female voice",
    aliases: Object.freeze(["sky", "bright", "airy", "bright female", "airy female"]),
  }),
  Object.freeze({
    id: "am_michael",
    name: "Michael",
    accent: "American",
    gender: "male",
    description: "Steady, resonant American male voice",
    aliases: Object.freeze(["michael", "steady", "steady male", "american male", "us male"]),
  }),
  Object.freeze({
    id: "am_adam",
    name: "Adam",
    accent: "American",
    gender: "male",
    description: "Deep, direct American male voice",
    aliases: Object.freeze(["adam", "deep", "deep male", "low male", "direct male"]),
  }),
  Object.freeze({
    id: "bf_emma",
    name: "Emma",
    accent: "British",
    gender: "female",
    description: "Poised, articulate British female voice",
    aliases: Object.freeze(["emma", "poised", "british female", "uk female", "refined female"]),
  }),
  Object.freeze({
    id: "bm_george",
    name: "George",
    accent: "British",
    gender: "male",
    description: "Crisp, classic British male voice",
    aliases: Object.freeze(["george", "crisp", "classic", "british male", "uk male", "storyteller"]),
  }),
]);

export const voiceIds = Object.freeze(VOICES.map((voice) => voice.id));

const VOICE_BY_ID = new Map(VOICES.map((voice) => [voice.id, voice]));
const VOICE_BY_NAME = new Map(VOICES.map((voice) => [voice.name.toLowerCase(), voice]));

const VOICE_TONES = new Map([
  [
    "af_heart",
    {
      label: "warm",
      primary: ["warm", "friendly", "natural", "expressive", "balanced"],
      secondary: ["clear", "calm", "classic", "storyteller", "storytelling"],
    },
  ],
  [
    "af_bella",
    {
      label: "soft",
      primary: ["soft", "gentle", "calm", "soothing", "smooth", "quiet", "tender", "relaxed"],
      secondary: ["warm", "light", "natural"],
    },
  ],
  [
    "af_nova",
    {
      label: "clear",
      primary: ["clear", "energetic", "lively", "upbeat", "cheerful", "vibrant", "modern"],
      secondary: ["bright", "crisp", "friendly", "direct"],
    },
  ],
  [
    "af_sky",
    {
      label: "bright",
      primary: ["bright", "airy", "light", "breezy", "breathy", "delicate", "ethereal"],
      secondary: ["soft", "gentle", "clear"],
    },
  ],
  [
    "am_michael",
    {
      label: "steady",
      primary: ["steady", "resonant", "rich", "authoritative", "warm", "baritone"],
      secondary: ["deep", "low", "calm", "soft", "gentle", "natural", "friendly", "soothing", "smooth", "balanced"],
    },
  ],
  [
    "am_adam",
    {
      label: "deep",
      primary: ["deep", "low", "bass", "direct", "sharp", "clean", "articulate", "punchy"],
      secondary: ["crisp", "clear", "bright", "energetic", "upbeat", "lively", "modern", "friendly", "steady"],
    },
  ],
  [
    "bf_emma",
    {
      label: "poised",
      primary: ["poised", "polished", "refined", "articulate", "elegant", "posh"],
      secondary: ["clear", "crisp", "warm", "soft", "bright", "natural", "classic", "friendly"],
    },
  ],
  [
    "bm_george",
    {
      label: "crisp",
      primary: ["crisp", "classic", "storyteller", "storytelling", "audiobook", "distinguished", "formal"],
      secondary: ["warm", "deep", "refined", "posh", "clear", "calm", "natural", "resonant", "authoritative", "steady"],
    },
  ],
]);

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

const KNOWN_TONES = new Set(
  Array.from(VOICE_TONES.values(), (entry) => [...entry.primary, ...entry.secondary]).flat(),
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

const SUPPORTED_SUMMARY = VOICES.map((voice) => {
  const label = VOICE_TONES.get(voice.id)?.label ?? voice.description;
  return `${voice.id} (${voice.name}, ${voice.accent} ${voice.gender}, ${label})`;
}).join(", ");

const VOICE_HINT = "Use a Kokoro voice ID (e.g. af_heart, bf_emma, bm_george), a short name (heart, emma), or a description (warm female, british male).";

function unsupportedVoiceError(raw, detail) {
  const suffix = detail ? `: ${detail}` : "";
  return inputError(
    `Unsupported voice "${raw}"${suffix}. Supported voices: ${SUPPORTED_SUMMARY}.`,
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
    .replace(/\b([ab][fm])[- ](heart|bella|nova|sky|michael|adam|emma|george)\b/g, "$1_$2")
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
      `Voice must be a string. Supported voices: ${SUPPORTED_SUMMARY}.`,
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
    const profile = VOICE_TONES.get(voice.id);
    let score = 0;
    for (const tone of tones) {
      if (profile.primary.includes(tone)) {
        score += 10;
      } else if (profile.secondary.includes(tone)) {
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
