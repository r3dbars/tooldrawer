// Seeded Text to Speech passages, and written text as the words a listener hears. Pure, so the
// benchmark page and Node tests load the same file. Every name, street and company is invented.
import { rng } from "./quality.mjs";

const pick = (r, list) => list[Math.floor(r() * list.length)];
const between = (r, lo, hi) => lo + Math.floor(r() * (hi - lo + 1));
// `count` distinct items in seeded order.
function draw(r, list, count) {
  const pool = [...list], out = [];
  while (out.length < count && pool.length) out.push(pool.splice(Math.floor(r() * pool.length), 1)[0]);
  return out;
}

// ---- Numbers read aloud ---------------------------------------------------------------------
const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
  "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
export function numberWords(n) {
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? " " + ONES[n % 10] : "");
  if (n < 1000) return ONES[Math.floor(n / 100)] + " hundred" + (n % 100 ? " " + numberWords(n % 100) : "");
  if (n < 1e6) return numberWords(Math.floor(n / 1000)) + " thousand" + (n % 1000 ? " " + numberWords(n % 1000) : "");
  return String(n).split("").map((d) => ONES[+d]).join(" ");
}
// A year as people say it: 1987 "nineteen eighty seven", 2026 "twenty twenty six", 2005 "two thousand five".
export function yearWords(y) {
  if (y >= 2000 && y < 2010) return "two thousand" + (y % 10 ? " " + ONES[y % 10] : "");
  const lo = y % 100;
  return numberWords(Math.floor(y / 100)) + " " + (lo === 0 ? "hundred" : lo < 10 ? "oh " + ONES[lo] : numberWords(lo));
}
const ORDINAL = { one: "first", two: "second", three: "third", five: "fifth", eight: "eighth", nine: "ninth", twelve: "twelfth" };
export function ordinalWords(n) {
  const words = numberWords(n).split(" "), last = words.pop();
  return [...words, ORDINAL[last] ?? (last.endsWith("y") ? last.slice(0, -1) + "ieth" : last + "th")].join(" ");
}
export const ordinalSuffix = (n) => (n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th");

// Written text as the words a listener hears, so a recognizer's digits ("$42.50", "4:30 PM",
// "14th") score the same as its words ("forty two dollars and fifty cents"). Applied to both the
// script and what Moonshine heard. "and" is dropped on both sides: readers add it to numbers.
const ABBREVIATIONS = { dr: "doctor", mr: "mister", mrs: "missus", ms: "miz", prof: "professor", st: "street", ave: "avenue",
  rd: "road", mt: "mount", km: "kilometers" };
export function speakable(text) {
  let s = String(text ?? "").toLowerCase().replace(/(\d),(?=\d{3}\b)/g, "$1").replace(/&/g, " and ");
  s = s.replace(/\b([ap])\.\s?m\b\.?/g, " $1m ").replace(/(\d)([ap]m)\b/g, "$1 $2");
  s = s.replace(/\$(\d+)(?:\.(\d\d))?/g, (_, d, c) => numberWords(+d) + " dollars" + (c && +c ? " " + numberWords(+c) + " cents" : ""));
  s = s.replace(/(\d+(?:\.\d+)?)\s*(%|per\s?cent\b)/g, "$1 percent");
  s = s.replace(/\b(\d{1,2}):(\d\d)\b/g, (_, h, m) => numberWords(+h) + (+m === 0 ? "" : +m < 10 ? " oh " + ONES[+m] : " " + numberWords(+m)));
  s = s.replace(/\b(\d+)(st|nd|rd|th)\b/g, (_, n) => ordinalWords(+n));
  s = s.replace(/\b(1[1-9]\d\d|20\d\d)\b/g, (_, y) => yearWords(+y));
  s = s.replace(/\b(\d+)\.(\d+)\b/g, (_, a, b) => numberWords(+a) + " point " + b.split("").map((d) => ONES[+d]).join(" "));
  s = s.replace(/\b\d+\b/g, (n) => numberWords(+n));
  const words = s.replace(/[’']/g, "").match(/[a-z0-9]+/g) ?? [];
  const out = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w === "and" || (w === "o" && words[i + 1] === "clock") || w === "oclock") continue;
    if (w === "clock" && words[i - 1] === "o") continue;
    out.push(ABBREVIATIONS[w] ?? w);
  }
  return out.join(" ");
}

// ---- Text to Speech -------------------------------------------------------------------------
const FIRST = ["Harriet", "Desmond", "Marisol", "Tobias", "Imogen", "Cyrus", "Leonie", "Barnaby", "Priya", "Callum", "Odette", "Rafferty"];
const LAST = ["Calloway", "Pryce", "Whitlock", "Fenwick", "Ashdown", "Merriman", "Quill", "Hollis", "Dunmore", "Lindqvist"];
const STREETS = ["Juniper", "Alder", "Copperfield", "Larkspur", "Meadowbrook", "Thistle", "Briarwood", "Kestrel"];
const PEAKS = ["Harrow", "Ellery", "Bracken", "Corrin"];
const COMPANIES = ["Bluefinch Supply", "Northgate Print Works", "Tidewater Bakery", "Pemberton Hardware"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];

const EVERYDAY = [
  (r) => `${pick(r, FIRST)} left the keys on the kitchen table.`,
  () => "The bus to the library was late again this morning.",
  () => "Please water the plants before you go out.",
  () => "We should paint the garden fence green this weekend.",
  (r) => `${pick(r, FIRST)} found a small gray cat under the porch.`,
  () => "Can you call me back after lunch?",
  (r) => `${pick(r, FIRST)} baked fresh bread for the whole street.`,
  () => "The museum opens early on Saturdays.",
];
const HARD = [
  (r) => {
    const day = between(r, 1, 28), [a, b] = draw(r, LAST, 2);
    return `On ${pick(r, MONTHS)} ${day}${ordinalSuffix(day)}, ${between(r, 2019, 2027)}, Dr. ${a} told ${pick(r, FIRST)} ${b} that ` +
      `the follow-up visit at ${between(r, 12, 980)} ${pick(r, STREETS)} Ave. had moved to ${between(r, 1, 11)}:${String(between(r, 1, 11) * 5).padStart(2, "0")} p.m., ` +
      "because the clinic on the second floor was being painted.";
  },
  (r) => `The invoice from ${pick(r, COMPANIES)} listed ${between(r, 13, 96)} boxes of envelopes for $${between(r, 21, 480)}.${String(between(r, 11, 98))}, ` +
    `and Ms. ${pick(r, LAST)} asked whether the ${between(r, 2, 9) * 5}% discount promised in ${pick(r, MONTHS)} still applied to the order.`,
  (r) => {
    const [a, b] = draw(r, FIRST, 2);
    return `${a} and ${b} drove ${between(r, 14, 230)} km north on Route ${between(r, 7, 99)}, then stopped near Mt. ${pick(r, PEAKS)} ` +
      `to meet Prof. ${pick(r, LAST)}, who had been studying the same glacier since ${between(r, 1981, 2004)}.`;
  },
  (r) => {
    const [a, b] = draw(r, LAST, 2);
    return `Mr. ${a} said the meeting with ${pick(r, FIRST)} ${b} would start at ${between(r, 8, 11)}:${String(between(r, 1, 11) * 5).padStart(2, "0")} a.m. ` +
      `on ${pick(r, WEEKDAYS)}, in room ${between(r, 102, 948)} of the ${pick(r, STREETS)} Rd. office, and should take about ${between(r, 3, 9) * 5} minutes.`;
  },
];
// A seeded passage: three short everyday sentences, or three long ones with dates, money,
// times, abbreviations and names.
export function voicePassage(seed, tier) {
  const r = rng(seed), templates = tier === "hard" ? HARD : EVERYDAY;
  return draw(r, templates, 3).map((t) => t(r)).join(" ");
}
