// Seeded reference data for the document, OCR and data tool metrics (Searchable PDF, Support
// Ticket, Compare Estimates, Handwriting, Fill Forms, YouTube, Charts and Redact). Pure and DOM
// free: the benchmark page draws inputs from these and Node tests check them. Every person,
// company and address is fictional; emails use example domains and phone numbers the unassigned
// 555 area code.
import { rng } from "./quality.mjs";

const pick = (r, list) => list[Math.floor(r() * list.length)];
const shuffle = (r, list) => {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

const FIRST = ["Avery", "Jordan", "Priya", "Mateo", "Rowan", "Imani", "Soren", "Lena", "Callum", "Noor", "Tobias", "Wren"];
const LAST = ["Lindqvist", "Okafor", "Brennan", "Halvorsen", "Castellano", "Whitfield", "Marchetti", "Ashby", "Delacroix", "Penrose"];
const STREETS = ["Juniper Lane", "Harbor Street", "Copper Hill Road", "Maple Court", "Willow Avenue", "Orchard Way"];
const CITIES = ["Fairview", "Lakemont", "Brookhaven", "Cedar Falls", "Millbrook"];
export const fictionalName = (r) => pick(r, FIRST) + " " + pick(r, LAST);
const phone = (r) => "(555) 01" + Math.floor(r() * 10) + "-" + String(1000 + Math.floor(r() * 9000));
const emailOf = (name, r) => name.toLowerCase().replace(" ", ".") + "@" + pick(r, ["example.com", "example.org", "example.net"]);
const digits = (r, n) => Array.from({ length: n }, (_, i) => (i ? Math.floor(r() * 10) : 1 + Math.floor(r() * 9))).join("");

// Ordinary business prose, for page text that is neither sensitive nor a figure.
const WORDS = ("the quarterly review covers supply costs shipping times and the new storage plan for the north warehouse " +
  "our team will replace worn shelving check every loading door and update the inventory labels before the spring season " +
  "please confirm the delivery window with the front desk so the crew can reach the dock without delays " +
  "each section below lists the planned work the expected cost and the people responsible for follow up").split(" ");
export function prose(seed, words) {
  const r = rng(seed), out = [];
  let sentence = [];
  for (let i = 0; i < words; i++) {
    sentence.push(pick(r, WORDS));
    if (sentence.length > 6 + r() * 8 || i === words - 1) {
      const s = sentence.join(" ");
      out.push(s[0].toUpperCase() + s.slice(1) + ".");
      sentence = [];
    }
  }
  return out.join(" ");
}

// Searchable PDF: pages of paragraphs. Each page is a list of paragraphs.
export function scanPages(seed, { pages, paragraphs }) {
  return Array.from({ length: pages }, (_, p) =>
    Array.from({ length: paragraphs }, (_, k) => prose(seed * 97 + p * 13 + k, 28 + ((seed + k) % 3) * 9)));
}

// Support Ticket: screenshots of a fictional billing app. Each has a screen title, a highlighted
// button (the step), filler, sometimes an error banner, and sometimes a signed-in email or phone
// number the report must hide. Distractors in the hard tier contain words the error rule matches.
const SCREENS = [
  { title: "Account settings", button: "Edit billing address" },
  { title: "Billing address", button: "Save changes" },
  { title: "Payment method", button: "Add new card" },
  { title: "Card details", button: "Confirm card" },
  { title: "Plan summary", button: "Upgrade plan" },
  { title: "Invoices", button: "Download invoice" },
];
const ERRORS = ["Error 409: Could not save address", "Payment failed: card declined", "Request timeout while loading invoices",
  "Access denied for this workspace"];
const TICKET_FILLER = ["Changes apply to your next invoice", "Need help? Visit the help center", "Last updated two days ago",
  "Your plan renews on the first of the month"];
const TICKET_DISTRACTORS = ["Session timeout: 30 minutes", "Retry failed payments automatically", "Error reports: send weekly"];
export function ticketScreens(seed, { screens, errors, distractors }) {
  const r = rng(seed), start = Math.floor(r() * (SCREENS.length - screens + 1));
  const failing = new Set(shuffle(r, Array.from({ length: screens - 1 }, (_, i) => i + 1)).slice(0, errors));
  const errs = shuffle(r, ERRORS);
  let e = 0;
  return SCREENS.slice(start, start + screens).map((s, i) => {
    const person = fictionalName(r);
    return {
      ...s,
      filler: [pick(r, TICKET_FILLER), pick(r, TICKET_FILLER)],
      error: failing.has(i) ? errs[e++] : null,
      distractor: distractors && i % 2 === 0 ? TICKET_DISTRACTORS[(i / 2) % TICKET_DISTRACTORS.length] : null,
      // What the report must hide: the signed-in email on every screen, a phone number on some.
      private: [emailOf(person, r), ...(i % 2 ? [phone(r)] : [])],
    };
  });
}

// Compare Estimates: bids for the same job. Each item is listed with a price, listed as
// included, written as excluded, or left out. The hard tier writes some items with other words
// ("Site clean-up" for cleanup), which the panel's word match cannot find.
export const ESTIMATE_ITEMS = ["installation", "delivery", "cleanup", "permit fee", "haul away", "warranty", "materials", "inspection"];
const OTHER_WORDING = { cleanup: "Site clean-up", "haul away": "Removal of old unit", "permit fee": "City permits", inspection: "Final walkthrough" };
const COMPANIES = ["Example Remodeling Co", "Example Builders Co", "Example Home Services", "Example Contractors"];
export function estimateBids(seed, { bids, items, reworded = 0 }) {
  const r = rng(seed), names = shuffle(r, ESTIMATE_ITEMS).slice(0, items);
  return shuffle(r, COMPANIES).slice(0, bids).map((company, b) => {
    const lines = [];
    for (const item of names) {
      const roll = r();
      const status = roll < 0.18 ? "absent" : roll < 0.32 ? "excluded" : roll < 0.5 ? "included" : "priced";
      if (status === "absent") { lines.push({ item, status }); continue; }
      const words = OTHER_WORDING[item] && r() < reworded ? OTHER_WORDING[item] : item[0].toUpperCase() + item.slice(1);
      const price = "$" + (40 + Math.floor(r() * 60) * 10).toLocaleString("en-US") + ".00";
      const text = status === "priced" ? words + " " + price : status === "included" ? words + " included" : words + " not included";
      lines.push({ item, status, text });
    }
    return { company, number: "Estimate " + digits(r, 4), contact: phone(r), lines: shuffle(r, lines) };
  });
}

// Handwriting: short everyday notes, as on a shopping list or a recipe card. The shipped model
// reads two to four words to a line far better than a long line, so the panel asks for one line.
const HAND_LINES = ["Buy eggs today", "Water the tomatoes", "Call the plumber", "Bake for forty minutes", "Meet Wren at noon",
  "Pay the electric bill", "Fix the squeaky gate", "Pack snacks for Friday", "Return the ladder", "Add a pinch of salt",
  "Pick up the jacket", "Send a thank you card"];
export function handwritingLines(seed, count) {
  return shuffle(rng(seed), HAND_LINES).slice(0, count);
}

// Fill Forms: fictional answers and the field names each form uses for them. A key is the
// answer a field needs; two fields with one key should share one typed answer.
export function formAnswers(seed, { accents = false } = {}) {
  const r = rng(seed), name = accents ? pick(r, ["Zoë", "José", "Renée", "Søren"]) + " " + pick(r, ["Ångström", "Muñoz", "Brennan", "O’Hara"]) : fictionalName(r);
  const emergency = fictionalName(r);
  return {
    name, email: emailOf(fictionalName(r), r), phone: phone(r), street: 10 + Math.floor(r() * 980) + " " + pick(r, STREETS),
    city: pick(r, CITIES), zip: "0" + digits(r, 4), dob: "0" + (1 + Math.floor(r() * 9)) + "/1" + Math.floor(r() * 9) + "/19" + (60 + Math.floor(r() * 39)),
    emergencyName: emergency, emergencyPhone: phone(r), phone2: phone(r),
  };
}
// Field names per form: [key, name]. The easy tier spells one field several ways the panel's
// rule treats as one (case, spaces, dots, dashes, underscores). The hard tier renames fields,
// reorders them and reuses "Name" for an emergency contact.
export const FORM_SETS = {
  easy: [
    [["name", "Full name"], ["email", "Email"], ["phone", "Phone"], ["street", "Street address"], ["city", "City"]],
    [["name", "full_name"], ["phone", "PHONE"], ["email", "e-mail"], ["city", "city"], ["zip", "Zip"]],
    [["name", "Full.Name"], ["email", "EMAIL"], ["street", "street-address"], ["zip", "ZIP"], ["dob", "Date of birth"]],
  ],
  hard: [
    [["name", "Applicant name"], ["email", "Email"], ["phone", "Phone"], ["phone2", "Phone 2"], ["street", "Street address"], ["zip", "Zip"], ["dob", "DOB"]],
    [["zip", "ZIP code"], ["email", "E-mail address"], ["name", "applicant.name"], ["emergencyName", "Name"], ["emergencyPhone", "Emergency phone"], ["dob", "Date of birth"]],
    [["emergencyPhone", "Emergency Phone"], ["name", "Name"], ["phone", "Telephone"], ["street", "Address"], ["city", "City"], ["email", "email"]],
  ],
};
// Fields that are not the person's to fill: a read-only form number, a password-style PIN, a
// signature line and a box for office use that already has a value. They must stay unchanged.
export const FORM_LOCKED = [["Form number", "readonly"], ["PIN", "password"], ["Signature", "text"], ["Office use only", "prefilled"]];

// YouTube: caption cues with known text and start times. Every format is written from these.
const CAPTION_WORDS = ("welcome back to the workshop today we are building a small cedar planter box " +
  "first measure each board twice then mark the cut with a sharp pencil " +
  "sand the edges smooth before you join the corners with wood glue and brass screws " +
  "finally rub in a coat of oil and let it dry overnight in a warm room").split(" ");
export function captionCues(seed, { cues, start = 0, entities = false, overlap = false }) {
  const r = rng(seed), out = [];
  let t = start, w = Math.floor(r() * 20);
  for (let i = 0; i < cues; i++) {
    const n = 4 + Math.floor(r() * 6), words = [];
    for (let k = 0; k < n; k++) words.push(CAPTION_WORDS[w++ % CAPTION_WORDS.length]);
    if (entities && i % 4 === 1) words.splice(2, 0, pick(r, ["&", "<3", "\"cedar\"", "Rowan's", "5 > 4"]));
    const ms = Math.round(t * 1000), dur = 1.2 + r() * 2.2;
    out.push({ ms, end: ms + Math.round(dur * 1000), text: words.join(" ") });
    t += overlap && i % 3 === 2 ? dur * 0.5 : dur + r() * 0.6;
  }
  return out;
}

// Charts: where figures and tables sit on a page, and what each shows. Boxes are [x, y, w, h]
// in page pixels (a US Letter page rendered at 2x, as the panel renders PDF pages).
export const PAGE = { width: 1224, height: 1584 };
export function chartLayout(seed, { columns, figures, scale }) {
  const r = rng(seed), margin = 90, gap = 40, colW = (PAGE.width - 2 * margin - gap * (columns - 1)) / columns;
  const kinds = ["bar", "line", "table", "pie"], items = [];
  const cursor = Array(columns).fill(170);
  for (let i = 0; i < figures; i++) {
    const col = i % columns, kind = kinds[Math.floor(r() * kinds.length)];
    const w = Math.round(colW * scale * (0.85 + r() * 0.15)), h = Math.round(w * (kind === "table" ? 0.45 : 0.62));
    const x = Math.round(margin + col * (colW + gap) + (colW - w) / 2);
    cursor[col] += 60 + Math.floor(r() * 80);
    const y = cursor[col];
    cursor[col] += h + 50;
    if (y + h > PAGE.height - 80) break;
    items.push({ kind, box: [x, y, w, h], seed: Math.floor(r() * 1e6) });
  }
  return { margin, gap, colW, columns, items };
}

// Redact: a letter with sensitive details. Each span is the text that must be hidden; the
// label before it (such as "Email:") may stay visible.
export function redactDocument(seed, { labeled, bare, split }) {
  const r = rng(seed), lines = [], spans = [];
  const name = fictionalName(r), other = fictionalName(r);
  const add = (text, sensitive = []) => {
    lines.push(text);
    for (const s of sensitive) spans.push({ line: lines.length - 1, text: s });
  };
  add("Example Community Clinic");
  add(prose(seed + 1, 12));
  if (labeled) {
    add("Patient: " + name, [name]);
    const email = emailOf(name, r);
    add("Email: " + email, [email]);
    const tel = phone(r);
    add("Phone: " + tel, [tel]);
    const account = digits(r, 4) + " " + digits(r, 4) + " " + digits(r, 4) + " " + digits(r, 4);
    add("Account #: " + account, [account]);
  }
  add(prose(seed + 2, 14));
  if (bare) {
    // Names and numbers inside sentences, with no label before them.
    add("Please ask " + other + " to bring the signed forms on Monday.", [other]);
    const ref = digits(r, 3) + "-" + digits(r, 2) + "-" + digits(r, 4);
    add("The member number on file is " + ref + " for this visit.", [ref]);
  }
  if (split) {
    // A phone number and an account number broken across two lines, as in a narrow column.
    const tel = phone(r), [area, rest] = [tel.slice(0, 5), tel.slice(6)];
    add("For questions about billing call " + area, [area]);
    add(rest + " during office hours.", [rest]);
    const a = digits(r, 4) + " " + digits(r, 4), b = digits(r, 4) + " " + digits(r, 4);
    add("Card on file " + a, [a]);
    add(b + " expires next year.", [b]);
  }
  add(prose(seed + 3, 10));
  add("Thank you, " + pick(r, ["the front desk", "the billing team"]) + ".");
  return { lines, spans };
}
