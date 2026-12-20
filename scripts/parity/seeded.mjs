// The seeded input for each website-and-panel tool: a second case beside the tool's built-in
// sample, so the surfaces are compared on input the tool's own sample does not cover. Each surface
// gets the same files and chooses them the way a person would, with the panel's file button (and,
// for Compare, its "Choose a revision" button). The text inputs are generated here from a seed;
// pictures, audio, PDFs and video are drawn in Chrome by scripts/parity/seeded-page.mjs from the
// model benchmark's seeded builders. Every name, address and number is fictional.
//
// Each entry: `steps` run after the files are chosen (the same step language as the sample
// recipes in tests/qa/parity.spec.mjs, plus `label:<field>=<text>` and `revision`), and `save`
// when it differs from the sample's save button. `browser: true` means seeded-page.mjs builds the
// files; otherwise `text(seed)` returns [{ name, text }].
import { contactList, SCREENSHOTS } from "../bench/references.mjs";
import { rng } from "../bench/quality.mjs";
import { readFileSync } from "node:fs";

const pickFrom = (r, list) => list[Math.floor(r() * list.length)];
function shuffle(r, list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
const lines = (...xs) => xs.join("\n");

// Spanish subtitles from the translation bench's harder tier, timed two seconds apart.
function subtitles() {
  const { tiers } = JSON.parse(readFileSync(new URL("../bench/references/translate-es-en.json", import.meta.url), "utf8"));
  const t = s => `00:00:${String(s).padStart(2, "0")},000`;
  return tiers.hard.slice(0, 5).map(([es], i) => `${i + 1}\n${t(i * 3)} --> ${t(i * 3 + 2)}\n${es}`).join("\n\n");
}

const NOTES = {
  travel: ["Book the ferry to Calder Island", "Pack the rain jackets", "Confirm the cabin for three nights", "Print the trail map for the ridge walk"],
  money: ["Pay the plumber's invoice", "Move 200 to the holiday savings", "Ask why the water bill doubled", "Cancel the unused gym plan"],
  garden: ["Plant the tomato seedlings", "Fix the leaking hose by the shed", "Buy mulch for the front beds", "Prune the apple tree before spring"],
};

export const SEEDED_CASES = {
  attention: { browser: true },
  audiobook: {
    text: s => { const r = rng(s); return [{ name: "Ferry.txt", text: shuffle(r, ["The ferry left the dock at dawn.", "Gulls followed the wake for an hour.", "By noon the island was in sight."]).join(" ") }]; },
    steps: ["click:Make audiobook"],
  },
  "blur-faces": { browser: true, steps: ["check-last"] },
  bleep: { browser: true, steps: ["word", "click:Preview edit"] },
  caption: { browser: true },
  charts: { browser: true },
  "clean-contacts": {
    text: s => {
      const { headers, rows } = contactList(s, { people: 14, duplicates: 6, variants: ["email", "typo", "spacing"], lookalikes: 2 });
      return [{ name: "Members.csv", text: [headers, ...rows].map(r => r.join(",")).join("\n") }];
    },
  },
  "client-check": {
    text: s => { const r = rng(s); return [{ name: "Proposal.txt", text: lines(
      "Prepared for: Lumen Ridge Bakery",
      `Our team will refresh the menu boards for ${pickFrom(r, ["Lumen Ridge Bakery", "Fernhollow Tea Room", "Brightwater Deli"])}.`,
      "The window decals follow the Fernhollow Tea Room style guide.",
      "Invoice to: Lumen Ridge Bakery") }]; },
    steps: ["label:Intended client=Lumen Ridge Bakery", "click:Check names"],
  },
  clip: { browser: true },
  "clip-proof": { browser: true, steps: ["list"] },
  cluster: {
    text: s => { const r = rng(s); return [{ name: "Notes.txt", text: shuffle(r, Object.values(NOTES).flat()).join("\n") }]; },
    steps: ["click:Group notes"],
  },
  compare: {
    text: () => [
      { name: "Lease v1.txt", text: lines("Included", "Parking space 14", "Water and trash", "Rent $1,450", "Excluded", "Electricity", "Internet") },
      { name: "Lease v2.txt", text: lines("Included", "Parking space 14", "Water", "Internet", "Rent $1,525", "Excluded", "Electricity", "Trash pickup") },
    ],
    // The first file is the original; the second is chosen with "Choose a revision".
    steps: ["revision", "click:Compare versions"],
  },
  "compare-estimates": {
    text: s => { const r = rng(s), price = () => 100 + Math.round(r() * 40) * 10; return [
      { name: "Alder Roofing.txt", text: lines(`Tear-off and disposal $${price()}`, `New gutters $${price()}`, "Cleanup included", "Permit excluded") },
      { name: "Birch & Sons.txt", text: lines(`Tear-off included`, `Permit $${price()}`, `Skylight flashing $${price()}`) },
      { name: "Cobalt Exteriors.txt", text: lines(`Permit included`, `Cleanup $${price()}`, "Gutters excluded", `Disposal $${price()}`) },
    ]; },
  },
  "depth-pop": { browser: true, steps: ["depth-map"] },
  dumpling: { browser: true },
  "edit-audio": { browser: true, steps: ["word", "click:Preview edit"] },
  erase: { browser: true, steps: ["brush", "click:Erase"] },
  feedback: {
    text: s => { const r = rng(s); return [{ name: "Survey.txt", text: shuffle(r, [
      "The checkout page froze twice.", "Shipping to the islands costs too much.", "Love the new recipe cards!",
      "The app logs me out every morning.", "Delivery came two days early, thanks.", "Please add a cheaper small box.",
      "Checkout keeps spinning on my phone.", "Recipe cards are easy to follow."]).join("\n") }]; },
  },
  "fill-forms": { browser: true, steps: ["label:Full name=Harper Quill", "check-name:Volunteer.pdf · Full name", "check-name:Parking.pdf · Full name"] },
  "find-screenshot": { browser: true, steps: ["search:" + SCREENSHOTS[1].words, "check-first"] },
  "find-sound": { browser: true, steps: ["list"] },
  "find-source": {
    text: () => [
      { name: "Venue contract.txt", text: lines("The hall opens at 4 pm for setup.", "Catering must leave by 11 pm.", "A refundable deposit of $300 is due on signing.") },
      { name: "Caterer quote.txt", text: lines("Menu for 60 guests.", "Staff arrive two hours before service.", "Linens and glassware are included.") },
      { name: "Band email.txt", text: lines("We need a 3 by 4 meter stage area.", "Our set runs two 45-minute halves.", "Parking for one van, please.") },
    ],
    steps: ["search:linens included", "check-first"],
  },
  "fit-thread": {
    text: () => [{ name: "Thread.txt", text: lines(
      "Odile: The printer quoted 400 flyers for Thursday.", "Bram: Can we switch to recycled paper?",
      "Odile: Recycled adds one day, so Friday.", "Bram: Friday works. Who picks them up?",
      "Odile: I can collect them after 3 pm.", "Bram: Also the poster size is A2, not A3.") }],
    steps: ["label:What do you need from this thread?=When will the flyers be ready?", "click:Find excerpts"],
  },
  grab: { browser: true, steps: ["touch"] },
  handwriting: { browser: true, steps: ["click:Read line"] },
  "listening-queue": {
    text: () => [
      { name: "Chapter one.txt", text: "The lighthouse keeper counted the boats each evening." },
      { name: "Chapter two.txt", text: "One night a small green boat did not come back." },
    ],
    steps: ["click:Set up chapters", "click:Make audiobook"],
  },
  "missing-receipts": { browser: true },
  "private-copy": {
    text: () => [
      { name: "Intake.txt", text: "Call Wren Abernathy at 555-0142 or wren.abernathy@example.net about the kitchen tiles." },
      { name: "Follow-up.txt", text: "Wren Abernathy approved the tiles; send the invoice to wren.abernathy@example.net." },
    ],
    steps: ["check-last"],
  },
  "product-photos": { browser: true, save: "Save ZIP" },
  "searchable-pdf": { browser: true },
  "speaker-turns": { browser: true },
  "split-song": { browser: true, steps: ["click:Karaoke"] },
  spreadsheet: { browser: true },
  "support-ticket": {
    text: () => [
      { name: "Step 1.txt", text: "Signed in as dana.ortiz@example.com and opened Billing." },
      { name: "Step 2.txt", text: "Clicked Update card. Error 502: payment service unavailable." },
    ],
    steps: ["click:Build report", "check-last"],
  },
  takes: { browser: true },
  trace: { browser: true },
  "translate-subtitles": { text: () => [{ name: "Ferry.srt", text: subtitles() }] },
  whiteboard: { browser: true, steps: ["click:Straighten"] },
};

export const SEED = 101;
export const seededTools = () => Object.keys(SEEDED_CASES);
