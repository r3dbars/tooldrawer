// Kokoro's usual English phonemizer needs WebAssembly. Convert CMUdict
// pronunciations (ARPAbet) to the English symbols in Kokoro's tokenizer.
const phones = {
  AA: "ɑ",
  AE: "æ",
  AH: "ʌ",
  AO: "ɔ",
  AW: "aʊ",
  AY: "I",
  B: "b",
  CH: "ʧ",
  D: "d",
  DH: "ð",
  EH: "ɛ",
  ER: "ɜːɹ",
  EY: "A",
  F: "f",
  G: "ɡ",
  HH: "h",
  IH: "ɪ",
  IY: "i",
  JH: "ʤ",
  K: "k",
  L: "l",
  M: "m",
  N: "n",
  NG: "ŋ",
  OW: "O",
  OY: "ɔɪ",
  P: "p",
  R: "ɹ",
  S: "s",
  SH: "ʃ",
  T: "t",
  TH: "θ",
  UH: "ʊ",
  UW: "uː",
  V: "v",
  W: "w",
  Y: "j",
  Z: "z",
  ZH: "ʒ",
};
const pronunciations = {
  kokoro: "kˈOkəɹO",
  tooldrawer: "tˈuːl dɹˌɔɹ",
  grok: "ɡɹˈɑk",
  grokbot: "ɡɹˈɑk bˌɑt",
  the: "ðə",
  a: "ə",
  an: "ən",
  to: "tə",
  of: "əv",
  and: "ænd",
  for: "fɔɹ",
  in: "ɪn",
  is: "ɪz",
  it: "ɪt",
};
const letters = "A bi si di i ɛf ʤi Aʧ I ʤA kA ɛl ɛm ɛn O pi kju ɑɹ ɛs ti ju vi dʌbəlju ɛks wI zi".split(
  " ",
);
const digits =
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  );
const tens = "zero ten twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
function number(n) {
  if (n < 20) return digits[n];
  for (const [size, name] of [
    [1000000, "million"],
    [1000, "thousand"],
    [100, "hundred"],
    [10, ""],
  ]) {
    if (n < size) continue;
    const start = name ? number(Math.floor(n / size)) + " " + name : tens[Math.floor(n / 10)];
    return start + (n % size ? " " + number(n % size) : "");
  }
}
function word(token, dict, british) {
  const key = token.toLowerCase();
  if (Object.hasOwn(pronunciations, key)) return pronunciations[key];
  if (!Object.hasOwn(dict, key) || /^(AI|MCP|GPT|TTS|CPU|GPU|URL|API|USB|UI)$/i.test(token)) {
    return [...key]
      .map((c) => letters[c.charCodeAt(0) - 97])
      .filter(Boolean)
      .join(" ");
  }
  return dict[key]
    .split(" ")
    .map((phone) => {
      const code = phone.replace(/\d$/, "");
      if (phone === "AH0") return "ə";
      if (phone === "ER0") return british ? "ə" : "ɚ";
      const sound = british && code === "OW" ? "əʊ" : british && code === "ER" ? "ɜː" : phones[code];
      return (phone.endsWith("1") ? "ˈ" : phone.endsWith("2") ? "ˌ" : "") + sound;
    })
    .join("");
}
export function phonemes(text, dict, british = false) {
  const tokens =
    text
      .normalize("NFKD")
      .replace(/\p{Mark}/gu, "")
      .replace(/’/g, "'")
      .replace(/&/g, " and ")
      .replace(/%/g, " percent ")
      .replace(/(\d)\.(?=\d)/g, "$1 point ")
      .replace(/\d+/g, (s) =>
        s.length > 9 || s.startsWith("0") ? [...s].map((d) => digits[d]).join(" ") : number(+s),
      )
      .match(/[a-z]+(?:'[a-z]+)*|[.,?!:;]/gi) || [];
  return tokens
    .map((t) => (/^[a-z]/i.test(t) ? word(t, dict, british) : t))
    .join(" ")
    .replace(/ +([.,?!:;])/g, "$1")
    .trim();
}

export function groups(ipa, vocab) {
  if (!/[a-zA-Z\u0250-\u02af]/.test(ipa)) throw Error("Missing English words");
  const result = [];
  let group = [];
  for (const word of ipa.split(" ")) {
    const ids = [...word].map((c) => vocab[c]).filter(Number.isInteger);
    if (ids.length > 200) throw Error("Word too long");
    if (group.length && group.length + 1 + ids.length > 200) {
      result.push([0, ...group, 0]);
      group = [];
    }
    if (group.length) group.push(vocab[" "]);
    group.push(...ids);
  }
  if (group.length) result.push([0, ...group, 0]);
  return result;
}
