// Guard sets for the quality hill-climb targets (scripts/loop/targets.mjs, "guard"). A fixer
// tunes against a target's own cases; it never sees these. Each guard case is built at run time by
// the same drawing or synthesis code and scored by the same code as the tuning case of the same
// name, but from its own seeds and its own vocabulary, voices, recordings or sentence templates.
// A fix that only fits the tuning cases leaves a guard flat or drops it; a real fix lifts both.
//
// Pure and DOM free, so Node tests can check that every guard is deterministic for its seed and
// disjoint from the tuning set. Every name is fictional; addresses use example domains.
//
// Never show a fixer this file, its cases or their outputs, and never let a fix edit it:
// guardPaths() and protectedPaths() in scripts/loop/targets.mjs list it for loop:fix and loop:auto.
import { rng } from "./quality.mjs";

const pick = (r, list) => list[Math.floor(r() * list.length)];
function shuffled(r, list) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// ---------------------------------------------------------------- tables and receipts

// Spreadsheet and Missing Receipts: shops and items none of the tuning tables use.
export const GUARD_MERCHANTS = ["Pinecrest Grocer", "Saltmarsh Bakery", "Larkspur Garden Supply", "Ironwood Tool Shed",
  "Tidewater Deli", "Hollowbrook Stationers"];
export const GUARD_ITEMS = ["Garden gloves", "Dish soap", "Trash bags", "Bread flour", "Masking tape", "Index cards",
  "Zip ties", "Wood glue", "Seed packets", "Lunch bags", "Glass cleaner", "Pencils"];
const SHOPS = { merchants: GUARD_MERCHANTS, items: GUARD_ITEMS };

// Same tiers and drawing options as the tuning cases, other seeds and words. The small receipt
// tier has six receipts, so one lucky read moves the guard less.
export const GUARD_TABLES = [
  { name: "clean", seed: 1003, rows: 6, style: { font: 22, gap: 48, stripes: false, grain: 0 }, vocab: SHOPS },
  { name: "dense", seed: 1005, rows: 12, style: { font: 15, gap: 22, stripes: true, grain: 40 }, vocab: SHOPS },
];
export const GUARD_RECEIPTS = [
  { name: "clean", seed: 1007, count: 4, style: { font: 20, grain: 0 }, vocab: SHOPS },
  { name: "small", seed: 1009, count: 6, style: { font: 13, grain: 45 }, vocab: SHOPS },
];

// ---------------------------------------------------------------- faces

// Blur Faces: the same three layouts at other seeds (other places, sizes, tones and tilts).
export const GUARD_FACES = [
  { name: "one", seed: 1021, layout: { width: 640, height: 480, count: 1, min: 260, max: 300 } },
  { name: "group", seed: 1023, layout: { width: 960, height: 640, count: 4, min: 110, max: 190 } },
  { name: "small-tilted", seed: 1025, layout: { width: 960, height: 640, count: 6, min: 50, max: 90, tilt: 0.35, contrast: 0.85 } },
];

// ---------------------------------------------------------------- speech

// Caption: other sentences, other voices, other gaps. Under 24 s, like the tuning clip.
export const GUARD_CAPTION = {
  sentences: [
    "Bring the blue kettle to the garden shed",
    "Nadia painted four boats along the pier",
    "Stop at the library and call my brother",
    "A sleepy fox crossed the frozen pond",
  ],
  voices: ["am_adam", "af_bella", "bm_george", "af_nova"],
  gapSeed: 111,
};

// The two shipped sample scripts the tuning clips never use (src/tools/voice.js): the Pitch sample
// and the default Radio line. Every shipped voice has a recording of each.
export const GUARD_SPEECH_TEXTS = {
  pitch: "ToolDrawer gives you free AI tools that run on your own device. " +
    "No uploads. No sign-up. No waiting on a server. Open it, pick a tool, and it just works.",
  radio: "A tiny radio sat on the windowsill. Every morning at seven, it played the sound of the sea.",
};
export const guardSpeechText = (clip) => GUARD_SPEECH_TEXTS[clip.split("-").at(-1)];

// Transcribe, harder tier: the same three kinds of trouble (two voices in noise, babble, small
// voices at 0 dB) over the other scripts, other voices and another noise seed.
export const GUARD_HARD_SPEECH = [
  { name: "two-voices-5dB", clips: ["af_bella-pitch", "am_adam-radio", "af_bella-radio", "am_adam-pitch"], noise: "white", db: 5,
    noiseSeed: 1073 },
  { name: "four-voices-babble-3dB", clips: ["af_sky-radio", "bm_george-pitch", "bf_emma-radio", "am_michael-pitch", "af_nova-radio"],
    noise: "babble", babble: ["af_heart-radio", "am_adam-pitch", "af_nova-pitch"], db: 3 },
  { name: "small-voices-0dB", clips: ["quick_luna-pitch", "quick_jasper-radio", "quick_luna-radio", "quick_jasper-pitch"],
    noise: "white", db: 0, noiseSeed: 1079 },
];

// Who Said What: other voice pairs, cut from the other scripts, with other turn seeds.
export const GUARD_DIALOGUES = [
  { name: "two-voices", seed: 161, voices: { A: "bm_george", B: "af_bella" }, db: null, clips: ["pitch", "radio"] },
  { name: "similar-voices-10dB", seed: 163, voices: { A: "af_heart", B: "af_bella" }, db: 10, clips: ["pitch", "radio"],
    noiseSeed: 1163 },
];

// ---------------------------------------------------------------- contacts

// Clean Contacts: other people in other towns, the same kinds of duplicates.
export const GUARD_PEOPLE = {
  first: ["Alden", "Briar", "Corin", "Dallas", "Ember", "Finley", "Greer", "Hayden", "Indigo", "Jules", "Kai", "Lennox",
    "Monroe", "Noel", "Oakes", "Palmer", "Remy", "Shiloh", "Teagan", "Wren"],
  last: ["Ashdown", "Birchwood", "Carrow", "Dunmore", "Everly", "Fenwick", "Garrick", "Hartwell", "Ingram", "Kestrel",
    "Langworth", "Marchetti", "Netherby", "Ostrander", "Penhallow", "Quarrington", "Rowntree", "Sallow", "Tremaine", "Underhill"],
  cities: ["Ashford", "Brookfield", "Cedar Falls", "Danbury", "Elmwood", "Glenhaven", "Kingsport", "Lakemont"],
};
export const GUARD_CONTACTS = [
  { name: "easy", seed: 141, opts: { people: 16, duplicates: 6, variants: ["email", "spacing"], ...GUARD_PEOPLE } },
  { name: "messy", seed: 143, opts: { people: 18, duplicates: 10, variants: ["email", "typo", "spacing", "order"], lookalikes: 3,
    ...GUARD_PEOPLE } },
];

// ---------------------------------------------------------------- screenshots

// Find a Screenshot: other screens, other remembered words and other related-wording questions.
export const GUARD_SCREENSHOTS = [
  { title: "Weather", key: "Rain expected after 4 PM with gusts to 30 mph", words: "gusts to 30", related: "will it be windy this afternoon" },
  { title: "Gym", key: "Spin class starts at 6:15 in studio B", words: "spin class", related: "what time is my cycling workout" },
  { title: "Pharmacy", key: "Prescription 7730 is ready for pickup", words: "ready for pickup", related: "can I collect my medicine yet" },
  { title: "Tickets", key: "Row F seats 9 and 10 for the Saturday matinee", words: "row f", related: "where do we sit at the show" },
  { title: "School", key: "Field trip permission slip due Wednesday", words: "permission slip", related: "when must the class outing form be signed" },
  { title: "Utilities", key: "Water bill of 64.20 is due on the 15th", words: "water bill", related: "what do I owe the city for tap usage" },
  { title: "Hotel", key: "Check-in after 3 PM, room 507, breakfast included", words: "room 507", related: "which suite did they give us at the inn" },
  { title: "Rideshare", key: "Driver arrives in 4 minutes in a gray hatchback", words: "gray hatchback", related: "what car is picking me up" },
  { title: "Garden", key: "Water the tomatoes every other morning", words: "water the tomatoes", related: "how often should I irrigate the vegetables" },
  { title: "Vet", key: "Biscuit's booster shot is booked for May 9", words: "booster shot", related: "when is the dog's vaccine appointment" },
];
export const GUARD_SCREENSHOT_LOOKALIKES = [
  { title: "Weather", key: "Sunny tomorrow with a high of 72" },
  { title: "Gym", key: "Yoga class moved to studio A at 7:30" },
  { title: "Pharmacy", key: "Prescription 7703 needs a doctor's approval" },
  { title: "Tickets", key: "Row K seats 3 and 4 for the Friday evening show" },
  { title: "School", key: "Picture day forms are due next Monday" },
  { title: "Utilities", key: "Electric bill of 46.02 was paid on the 1st" },
  { title: "Hotel", key: "Late checkout until noon is available for room 705" },
  { title: "Rideshare", key: "Your last trip was in a white sedan" },
  { title: "Garden", key: "Feed the roses once a month in spring" },
  { title: "Vet", key: "Biscuit's dental cleaning was on March 2" },
];
export const GUARD_SCREEN_FILLER = ["Synced a moment ago", "See all", "Done", "Open in app", "Pull to refresh", "More options",
  "Saved", "Privacy settings"];
export const GUARD_SCREENSHOT_CASES = [
  { name: "light", seed: 181, style: { dark: false, crowded: false } },
  { name: "crowded-dark", seed: 183, style: { dark: true, crowded: true } },
];

// ---------------------------------------------------------------- subtitles

// Translate Subtitles: cues built from sentence templates none of the tuning cues use. Slots are
// filled per seed: names, times, numbers and places. Each template carries its own English.
const NAMES_F = ["Elena", "Inés", "Carmen", "Paula"];
const NAMES_M = ["Tomás", "Rodrigo", "Andrés", "Julián"];
const SURNAMES = ["Salgado", "Ferrer", "Quintana", "Robles"];
const PLACES = [["la farmacia", "the pharmacy"], ["el museo", "the museum"], ["la panadería", "the bakery"], ["el banco", "the bank"]];
const THINGS = [["la sal", "the salt"], ["el agua", "the water"], ["el pan", "the bread"], ["el azúcar", "the sugar"]];
const HOURS = [["nueve", "nine"], ["diez", "ten"], ["once", "eleven"], ["seis", "six"]];
const AGES = [["ochenta", "eighty"], ["noventa", "ninety"], ["setenta", "seventy"]];
const TIMES = ["6:20", "9:15", "8:40", "5:50"];
const PERCENT = ["8", "15", "23", "31"];
const COPIES = [["2.300", "2,300"], ["4.750", "4,750"], ["1.200", "1,200"], ["6.080", "6,080"]];
const YEARS = ["12", "15", "18", "20"];

// [spanish, english] for one seed; r is the seeded random source.
const EVERYDAY_TEMPLATES = [
  (r) => { const [es, en] = pick(r, PLACES); return [`¿A qué hora abre ${es}?`, `What time does ${en} open?`]; },
  (r) => { const n = pick(r, [...NAMES_F, ...NAMES_M]); return [`Voy a llamar a ${n} esta tarde.`, `I am going to call ${n} this afternoon.`]; },
  () => ["Hoy hace mucho calor.", "It is very hot today."],
  (r) => { const [es, en] = pick(r, THINGS); return [`¿Me pasas ${es}, por favor?`, `Can you pass me ${en}, please?`]; },
  () => ["Mi perro duerme todo el día.", "My dog sleeps all day."],
  (r) => { const [es, en] = pick(r, HOURS); return [`Tenemos que salir antes de las ${es}.`, `We have to leave before ${en}.`]; },
  () => ["El café está demasiado caliente.", "The coffee is too hot."],
  () => ["¿Quieres ver una película esta noche?", "Do you want to watch a movie tonight?"],
  () => ["Los niños están jugando en el parque.", "The children are playing in the park."],
  () => ["Todavía no tengo hambre.", "I'm not hungry yet."],
  () => ["Olvidé mi paraguas en el autobús.", "I forgot my umbrella on the bus."],
  () => ["Esta tienda cierra los domingos.", "This shop closes on Sundays."],
  () => ["¿Cuánto cuesta este libro?", "How much does this book cost?"],
  (r) => { const [es, en] = pick(r, AGES); return [`Mi abuelo cumple ${es} años mañana.`, `My grandfather turns ${en} tomorrow.`]; },
];
const HARD_TEMPLATES = [
  (r) => { const n = pick(r, [...NAMES_F, ...NAMES_M]), t = pick(r, TIMES);
    return [`${n}, el vuelo sale a las ${t}, así que no te entretengas.`, `${n}, the flight leaves at ${t}, so don't get distracted.`]; },
  () => ["Ese abrigo me costó un ojo de la cara.", "That coat cost me an arm and a leg."],
  (r) => { const p = pick(r, PERCENT); return [`Las ventas cayeron un ${p} %\nen el último trimestre.`, `Sales fell ${p}%\nin the last quarter.`]; },
  (r) => { const n = pick(r, NAMES_F);
    return [`${n} me contó que había perdido las llaves del piso dos veces esta semana.`,
      `${n} told me she had lost the apartment keys twice this week.`]; },
  () => ["¡Ojalá no hubiera dicho nada!", "I wish I hadn't said anything!"],
  () => ["No me di cuenta\nde que ya era tan tarde.", "I didn't realize\nthat it was already so late."],
  (r) => { const s = pick(r, SURNAMES);
    return [`El doctor ${s} revisará los análisis en cuanto lleguen.`, `Doctor ${s} will review the tests as soon as they arrive.`]; },
  () => ["Aunque estaba muerto de cansancio, terminó el informe.", "Although he was dead tired, he finished the report."],
  (r) => { const [es, en] = pick(r, COPIES);
    return [`Se han vendido ${es} ejemplares del libro en un mes.`, `${en} copies of the book have been sold in a month.`]; },
  () => ["Si me hubieras avisado, te habría esperado.", "If you had told me, I would have waited for you."],
  () => ["No hay mal que por bien no venga.", "Every cloud has a silver lining."],
  () => ["Estoy hasta las narices de este ruido.", "I'm fed up with this noise."],
  (r) => { const t = pick(r, TIMES);
    return [`La reunión se ha adelantado\nal jueves a las ${t}.`, `The meeting has been moved up\nto Thursday at ${t}.`]; },
  (r) => { const y = pick(r, YEARS);
    return [`Llevo ${y} años trabajando en esta empresa y nunca había visto algo así.`,
      `I have been working at this company for ${y} years and I had never seen anything like this.`]; },
];
export const GUARD_TRANSLATE = [
  { name: "everyday", seed: 201, count: 12, templates: EVERYDAY_TEMPLATES },
  { name: "hard", seed: 203, count: 12, templates: HARD_TEMPLATES },
];
// count cues as [spanish, english] pairs: templates in a seeded order, slots filled per seed.
export function guardCues(seed, count, templates) {
  const r = rng(seed);
  if (count > templates.length) throw Error("More cues than templates");
  return shuffled(r, templates).slice(0, count).map((t) => t(r));
}

// ---------------------------------------------------------------- per task

// The bench tasks (scripts/bench/run.mjs) that have a guard set, and the seeds each uses, so a
// test can check every seed differs from the tuning set's.
export const GUARD_TASKS = ["blur-faces", "missing-receipts", "spreadsheet", "caption", "transcribe-hard", "translate-subtitles",
  "clean-contacts", "speaker-turns", "find-screenshot"];
