export const DEFAULT_VOICE = "af_heart";

const VOICES = Object.freeze([
  Object.freeze({
    id: "af_heart",
    name: "Heart",
    region: "us",
    gender: "female",
    tone: "warm",
    primary: ["warm", "friendly", "natural", "expressive", "balanced"],
    secondary: ["clear", "calm", "classic", "storyteller", "storytelling"],
  }),
  Object.freeze({
    id: "af_bella",
    name: "Bella",
    region: "us",
    gender: "female",
    tone: "soft",
    primary: ["soft", "gentle", "calm", "soothing", "smooth", "quiet", "tender", "relaxed"],
    secondary: ["warm", "light", "natural"],
  }),
  Object.freeze({
    id: "af_nova",
    name: "Nova",
    region: "us",
    gender: "female",
    tone: "bright",
    primary: ["bright", "energetic", "lively", "upbeat", "cheerful", "vibrant", "modern"],
    secondary: ["crisp", "clear", "friendly", "direct"],
  }),
  Object.freeze({
    id: "af_sky",
    name: "Sky",
    region: "us",
    gender: "female",
    tone: "airy",
    primary: ["airy", "light", "breezy", "breathy", "delicate", "ethereal"],
    secondary: ["soft", "gentle", "bright"],
  }),
  Object.freeze({
    id: "am_michael",
    name: "Michael",
    region: "us",
    gender: "male",
    tone: "deep",
    primary: ["deep", "low", "resonant", "rich", "baritone", "bass", "steady", "authoritative"],
    secondary: ["warm", "calm", "soft", "gentle", "natural", "friendly", "soothing", "smooth"],
  }),
  Object.freeze({
    id: "am_adam",
    name: "Adam",
    region: "us",
    gender: "male",
    tone: "crisp",
    primary: ["crisp", "direct", "sharp", "clean", "articulate", "punchy"],
    secondary: ["clear", "bright", "energetic", "upbeat", "lively", "modern", "friendly"],
  }),
  Object.freeze({
    id: "bf_emma",
    name: "Emma",
    region: "uk",
    gender: "female",
    tone: "clear",
    primary: ["clear", "polished", "refined", "articulate", "elegant", "posh"],
    secondary: ["crisp", "warm", "soft", "bright", "natural", "classic", "friendly"],
  }),
  Object.freeze({
    id: "bm_george",
    name: "George",
    region: "uk",
    gender: "male",
    tone: "classic",
    primary: ["classic", "storyteller", "storytelling", "audiobook", "distinguished", "formal"],
    secondary: ["warm", "deep", "refined", "posh", "clear", "calm", "natural", "resonant", "authoritative"],
  }),
]);

export const voiceIds = Object.freeze(VOICES.map((voice) => voice.id));

const VOICE_BY_ID = new Map(VOICES.map((voice) => [voice.id, voice]));
const VOICE_BY_NAME = new Map(VOICES.map((voice) => [voice.name.toLowerCase(), voice]));

const REGION_ALIASES = new Map([
  ["us", "us"],
  ["usa", "us"],
  ["american", "us"],
  ["uk", "uk"],
  ["gb", "uk"],
  ["britain", "uk"],
  ["british", "uk"],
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

const KNOWN_TONES = new Set(VOICES.flatMap((voice) => [...voice.primary, ...voice.secondary]));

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

const SUPPORTED_SUMMARY = VOICES.map(
  (v) => `${v.id} (${v.name}, ${v.region.toUpperCase()} ${v.gender}, ${v.tone})`
).join(", ");

function unsupportedError(raw, detail) {
  const suffix = detail ? `: ${detail}` : "";
  return new Error(`Unsupported voice "${raw}"${suffix}. Supported voices: ${SUPPORTED_SUMMARY}.`);
}

function normalizePhrase(raw) {
  return raw
    .trim()
    .toLowerCase()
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
    .replace(/['’]s\b/g, "");
}

export function resolveVoice(input) {
  if (input === undefined || input === null) {
    return DEFAULT_VOICE;
  }
  if (typeof input !== "string") {
    throw new TypeError(`Voice must be a string. Supported voices: ${voiceIds.join(", ")}.`);
  }

  const trimmed = input.trim();
  if (!trimmed) {
    return DEFAULT_VOICE;
  }

  const directKey = trimmed.toLowerCase().replace(/[\s-]+/g, "_");
  if (VOICE_BY_ID.has(directKey)) {
    return directKey;
  }

  const normalized = normalizePhrase(trimmed);
  const tokens = normalized
    .replace(/[,.;:!?()[\]"'’/\\-]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  if (tokens.length === 0) {
    throw unsupportedError(trimmed);
  }

  let namedVoice = null;
  let region = null;
  let gender = null;
  let hasDefaultSignal = false;
  const tones = [];
  const unknown = [];

  for (const token of tokens) {
    if (VOICE_BY_ID.has(token)) {
      const voice = VOICE_BY_ID.get(token);
      if (namedVoice && namedVoice.id !== voice.id) {
        throw unsupportedError(trimmed, `conflicting voices "${namedVoice.id}" and "${voice.id}"`);
      }
      namedVoice = voice;
      continue;
    }

    if (VOICE_BY_NAME.has(token)) {
      const voice = VOICE_BY_NAME.get(token);
      if (namedVoice && namedVoice.id !== voice.id) {
        throw unsupportedError(trimmed, `conflicting voices "${namedVoice.name}" and "${voice.name}"`);
      }
      namedVoice = voice;
      continue;
    }

    if (REGION_ALIASES.has(token)) {
      const nextRegion = REGION_ALIASES.get(token);
      if (region && region !== nextRegion) {
        throw unsupportedError(trimmed, `conflicting accents "${region.toUpperCase()}" and "${nextRegion.toUpperCase()}"`);
      }
      region = nextRegion;
      continue;
    }

    if (GENDER_ALIASES.has(token)) {
      const nextGender = GENDER_ALIASES.get(token);
      if (gender && gender !== nextGender) {
        throw unsupportedError(trimmed, `conflicting genders "${gender}" and "${nextGender}"`);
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
    throw unsupportedError(trimmed, `unrecognized term${unknown.length > 1 ? "s" : ""} "${unknown.join(", ")}"`);
  }

  if (namedVoice) {
    if (region && namedVoice.region !== region) {
      throw unsupportedError(
        trimmed,
        `${namedVoice.name} (${namedVoice.id}) is ${namedVoice.region.toUpperCase()}, not ${region.toUpperCase()}`
      );
    }
    if (gender && namedVoice.gender !== gender) {
      throw unsupportedError(
        trimmed,
        `${namedVoice.name} (${namedVoice.id}) is ${namedVoice.gender}, not ${gender}`
      );
    }
    return namedVoice.id;
  }

  if (!region && !gender && tones.length === 0) {
    if (hasDefaultSignal) {
      return DEFAULT_VOICE;
    }
    throw unsupportedError(trimmed);
  }

  const candidates = VOICES.filter(
    (voice) => (!region || voice.region === region) && (!gender || voice.gender === gender)
  );

  if (candidates.length === 0) {
    throw unsupportedError(trimmed);
  }

  if (tones.length === 0) {
    return candidates[0].id;
  }

  let best = candidates[0];
  let bestScore = -1;

  for (const voice of candidates) {
    let score = 0;
    for (const tone of tones) {
      if (voice.primary.includes(tone)) {
        score += 10;
      } else if (voice.secondary.includes(tone)) {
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
