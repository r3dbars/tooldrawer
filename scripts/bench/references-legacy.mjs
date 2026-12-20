// Seeded references for the first five tools' harder tiers: Text to Speech passages, Extract
// Text documents and Translate Subtitles cues. Pure, so the benchmark page and Node tests load
// the same file. Every name, street and company is invented; addresses use example.com.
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

// ---- Extract Text ---------------------------------------------------------------------------
const ITEMS = ["Ceramic mug", "Notebook, lined", "Desk lamp", "Gel pens (box)", "Linen napkins", "Plant pot", "Wool socks", "Tea towels",
  "Glass jar", "Measuring tape", "Bike bell", "Cork board"];
const NOTES = [
  "Please leave parcels at the side door.", "Call ahead if the gate is closed.", "Fragile items are packed separately.",
  "Returns are accepted within thirty days.", "Questions? Reply to this notice by email.", "The workshop is closed on public holidays.",
  "Bring this slip when you collect the order.", "Payment is due within fourteen days.",
];
const PROSE = [
  "The library will close early on Friday so the old shelves can be replaced.",
  "Volunteers are needed to sort donated books in the back room next week.",
  "Parking behind the hall is free after six in the evening.",
  "The garden club meets on the first Tuesday of every month.",
  "Lost property is kept at the front desk for two weeks.",
  "Please return borrowed chairs to the storage room after events.",
  "A new reading group for older children starts in the spring.",
  "The coffee machine on the second floor is out of order until further notice.",
  "Tickets for the winter concert can be collected from the office.",
  "Bicycles must not be left in the entrance corridor.",
  "The quiet study room can be booked for up to three hours.",
  "Printing costs ten cents per page in black and white.",
];
const money = (r) => "$" + between(r, 2, 89) + "." + String(between(r, 0, 99)).padStart(2, "0");
// A seeded one-page notice as lines of text. `columns` gives two columns of short prose lines
// for the two-column tier; the reference reads the left column, then the right.
export function ocrDocument(seed, { columns = false } = {}) {
  const r = rng(seed), [first, second] = [pick(r, FIRST), pick(r, LAST)], number = between(r, 1200, 9800);
  const head = [`${pick(r, COMPANIES)}`, `Order ${number} for ${first} ${second}`,
    `${between(r, 4, 960)} ${pick(r, STREETS)} Ave, Fairview`, `${first.toLowerCase()}.${second.toLowerCase()}@example.com`];
  if (columns) return { head, left: draw(r, PROSE, 3), right: draw(r, PROSE.filter((p) => !head.includes(p)), 3) };
  const items = draw(r, ITEMS, 4).map((name) => `${between(r, 1, 9)} x ${name}  ${money(r)}`);
  return { head, lines: [...items, `Due ${pick(r, MONTHS)} ${between(r, 1, 28)}, ${between(r, 2026, 2028)}`, pick(r, NOTES)] };
}

// ---- Translate Subtitles --------------------------------------------------------------------
const NAMES = ["Lucía", "Mateo", "Elena", "Tomás", "Inés", "Rodrigo", "Carmen", "Joaquín", "Valeria", "Héctor"];
const OBJECTS = [["las llaves", "the keys"], ["el paraguas", "the umbrella"], ["la cartera", "the wallet"], ["el cargador", "the charger"],
  ["las entradas", "the tickets"], ["la mochila", "the backpack"]];
const PLACES = [["la estación", "the station"], ["el mercado", "the market"], ["la biblioteca", "the library"], ["el hospital", "the hospital"],
  ["la playa", "the beach"], ["el aeropuerto", "the airport"]];
const DAYS = [["lunes", "Monday"], ["martes", "Tuesday"], ["miércoles", "Wednesday"], ["jueves", "Thursday"], ["viernes", "Friday"],
  ["sábado", "Saturday"], ["domingo", "Sunday"]];
// "a la estación" and "de el" contract in Spanish: "al", "del".
const fix = (es) => es.replace(/\ba el\b/g, "al").replace(/\bde el\b/g, "del").replace(/\bA el\b/g, "Al");
const SUBTITLES = {
  everyday: [
    ["{N}, ¿has visto {O}?", "{N}, have you seen {O}?"],
    ["Nos vemos en {P} el {D}.", "See you at {P} on {D}."],
    ["El autobús sale a las {T}.", "The bus leaves at {T}."],
    ["No olvides {O}, por favor.", "Don't forget {O}, please."],
    ["{N} llega mañana por la tarde.", "{N} arrives tomorrow afternoon."],
    ["Te llamo cuando salga de {P}.", "I'll call you when I leave {P}."],
    ["Mi madre cumple {K} años el {D}.", "My mother turns {K} on {D}."],
    ["Hay {K} personas esperando fuera.", "There are {K} people waiting outside."],
    ["¿Dónde dejaste {O}?", "Where did you leave {O}?"],
    ["Vamos a {P} después de comer.", "Let's go to {P} after lunch."],
    ["{N} trabaja cerca de {P}.", "{N} works near {P}."],
    ["La reunión es el {D} a las {T}.", "The meeting is on {D} at {T}."],
  ],
  hard: [
    ["Si hubiera sabido que {N} venía,\nhabría preparado algo especial para la cena.", "If I had known that {N} was coming, I would have prepared something special for dinner."],
    ["No te preocupes, {N}: aunque perdamos el tren de las {T},\ntodavía podemos coger el siguiente.", "Don't worry, {N}: even if we miss the {T} train, we can still catch the next one."],
    ["{N} me dijo que no le diera más vueltas al asunto y que lo dejara correr.", "{N} told me to stop overthinking it and to let it go."],
    ["Me costó un ojo de la cara, pero por fin he recuperado {O}.", "It cost me an arm and a leg, but I finally got {O} back."],
    ["Por mucho que insistas, no pienso volver a {P} antes del {D}.", "No matter how much you insist, I'm not going back to {P} before {D}."],
    ["Cuando llegues a {P}, avísame\npara que {N} pueda ir a buscarte.", "When you get to {P}, let me know so that {N} can come and pick you up."],
    ["Le pedí a {N} que me devolviera {O} cuanto antes, pero se hizo el sueco.", "I asked {N} to give me back {O} as soon as possible, but they played dumb."],
    ["Estamos a {K} kilómetros de {P} y ya se nos ha acabado la gasolina.", "We are {K} kilometers from {P} and we have already run out of gas."],
    ["Ya era hora de que alguien dijera la verdad,\naunque a {N} no le haya hecho ninguna gracia.", "It was about time someone told the truth, even if {N} didn't find it funny at all."],
    ["De haberlo sabido antes, no habríamos reservado {K} noches en un hotel tan caro.", "Had we known earlier, we wouldn't have booked {K} nights in such an expensive hotel."],
    ["{N} siempre llega tarde, así que quedamos media hora antes de lo previsto.", "{N} is always late, so we arranged to meet half an hour earlier than planned."],
    ["No es que no quiera ir a {P}, es que estoy hecho polvo.", "It's not that I don't want to go to {P}, it's that I'm worn out."],
  ],
};
// Seeded Spanish cues with one English reference each: `count` templates drawn from the tier,
// their slots filled with invented names, everyday things, places, days, times and counts.
export function subtitlePairs(seed, tier, count = 10) {
  const r = rng(seed);
  return draw(r, SUBTITLES[tier], count).map(([es, en]) => {
    const fill = { N: pick(r, NAMES), O: pick(r, OBJECTS), P: pick(r, PLACES), D: pick(r, DAYS),
      T: `${between(r, 6, 11)}:${String(between(r, 0, 11) * 5).padStart(2, "0")}`, K: String(between(r, 3, 48)) };
    const put = (text, side) => text.replace(/\{([NOPDTK])\}/g, (_, k) => (Array.isArray(fill[k]) ? fill[k][side] : fill[k]));
    const english = put(en, 1);
    return [fix(put(es, 0)), english.charAt(0).toUpperCase() + english.slice(1)];
  });
}
// Cues as an SRT file, a few seconds each, as a person would pick in the panel.
export function srtOf(cues) {
  const t = (s) => `00:${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")},000`;
  return cues.map((text, i) => `${i + 1}\n${t(i * 4 + 1)} --> ${t(i * 4 + 4)}\n${text}`).join("\n\n") + "\n";
}
