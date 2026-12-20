// Seeded fixtures for the text tools: Compare, Client Check, Private Copy, Fit Thread, Note Sorter,
// Feedback Themes and Find the Source. Pure and DOM free, so the benchmark page and Node tests
// build the same inputs. Every person, company, address and phone number is fictional; email
// addresses use example domains and phone numbers the 555-01xx range.
import { rng } from "./quality.mjs";

const pick = (r, list) => list[Math.floor(r() * list.length)];
function shuffle(r, list) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
// k distinct items, in a seeded order.
const draw = (r, list, k) => shuffle(r, list).slice(0, k);

// ---------------------------------------------------------------------------------------------
// Compare: a community garden handbook and a revision with planted edits. Each line is
// [original, light rewording, heavy rewording with other words].
export const HANDBOOK = [
  ["The kickoff meeting is on Monday at nine.", "The kickoff meeting is on Monday at 9 a.m.", "We begin with a short get-together first thing on the opening weekday."],
  ["Each team sends a weekly update by Friday noon.", "Every team sends its weekly update by noon on Friday.", "Progress notes are due from all groups before lunch at the end of each week."],
  ["The budget for printing is capped at 400 dollars.", "Printing costs are capped at 400 dollars.", "We cannot spend more than four hundred on anything printed."],
  ["New volunteers get a safety briefing before their first shift.", "Before their first shift, new volunteers get a safety briefing.", "Anyone joining us is walked through the safety rules before they start working."],
  ["Tools are stored in the green shed behind the library.", "The tools are kept in the green shed behind the library.", "You will find the equipment in the small hut at the back of the reading room building."],
  ["Watering happens every morning before eight.", "The beds are watered every morning before 8.", "Plants get their drink early each day, ahead of the commuter rush."],
  ["Compost bins are emptied on the first Saturday of each month.", "On the first Saturday of every month the compost bins are emptied.", "Once a month, at the start, someone clears out the rotting scraps."],
  ["Questions about plots go to the garden coordinator.", "Send questions about plots to the garden coordinator.", "If you are unsure about your patch of ground, ask the person running the place."],
  ["The harvest fair is planned for late September.", "We plan the harvest fair for late September.", "Our autumn celebration of the crops happens toward the end of the ninth month."],
  ["Plot fees are due by the end of March.", "Plot fees must be paid by the end of March.", "Renting a growing space has to be settled before April arrives."],
  ["Children under twelve must stay with an adult.", "Kids under 12 need to stay with an adult.", "Young visitors always need a grown-up close by."],
  ["The gate code changes every three months.", "Every three months the gate code changes.", "We pick a new entry number for the fence each quarter."],
  ["Rain barrels collect water from the shed roof.", "Water from the shed roof is collected in rain barrels.", "We catch what falls on the hut and save it for dry spells."],
  ["Seed orders are placed in January.", "We place seed orders in January.", "At the start of the year we buy what we will plant."],
  ["Lost keys should be reported the same day.", "Report lost keys on the same day.", "If you misplace your way in, tell us before nightfall."],
  ["Pesticides are not allowed on any plot.", "No plot may use pesticides.", "Chemical bug sprays are banned throughout the grounds."],
  ["The pruning workshop runs twice in spring.", "In spring, the pruning workshop runs twice.", "There are two sessions on cutting back branches during the warmer months ahead."],
  ["Members vote on the yearly plan in February.", "The yearly plan is voted on by members in February.", "Everyone who belongs gets a say on the annual roadmap early in the year."],
  ["Parking is available on Elm Street after six.", "After 6, you can park on Elm Street.", "Cars can be left on the nearby road in the evening."],
  ["A first aid kit hangs inside the shed door.", "Inside the shed door hangs a first aid kit.", "Bandages and basic medical supplies are by the hut's entrance."],
  ["Paths must be kept clear of hoses.", "Keep hoses off the paths.", "Do not leave watering lines lying where people walk."],
  ["Leftover produce goes to the food bank on Sundays.", "On Sundays, leftover produce goes to the food bank.", "Extra vegetables are donated to people in need at the end of the week."],
  ["The coordinator posts the rota on the notice board.", "The rota is posted on the notice board by the coordinator.", "Who works when is pinned up for everyone to see."],
  ["Bees from the hive on the roof visit every bed.", "Every bed is visited by bees from the rooftop hive.", "Pollinators living up top travel across all the planting areas."],
];
export const HANDBOOK_ADDED = [
  "A new bike rack will be installed by the entrance.", "Night lighting is being added along the main path.",
  "Members may bring one guest to the harvest fair.", "The library has agreed to lend us folding tables.",
  "Bird netting is available for berry plots.", "A sign-up sheet for the tool library is online.",
  "Workshops will be recorded for members who miss them.", "Each plot gets a numbered marker this year.",
];
const SECTIONS = ["Schedule:", "Rules:", "Facilities:", "Events:"];

// One draft pair. edits lists what was planted: reword (light or heavy), move (a line to
// another section), moveSection (the last section to the top), add and delete, each on its own
// line. The reference holds the line text of each edit; line numbers are left to the scorer.
export function draftPair(seed, { reword = 0, heavy = false, move = 0, moveSection = false, add = 0, remove = 0 }) {
  const r = rng(seed);
  const order = shuffle(r, [...HANDBOOK.keys()]);
  const sections = SECTIONS.map((title, s) => ({ title, lines: order.slice(s * 5, s * 5 + 5) }));
  const original = sections.map((s) => [s.title, ...s.lines.map((i) => HANDBOOK[i][0])]);
  const next = sections.map((s) => [s.title, ...s.lines.map((i) => HANDBOOK[i][0])]);
  const edits = [];
  // Lines to edit, never two edits on one line and never inside a moved section.
  const free = shuffle(r, next.flatMap((lines, s) => (moveSection && s === next.length - 1 ? [] : lines.slice(1).map((text) => [s, text]))));
  const take = () => free.pop();
  const at = (text) => next.findIndex((lines) => lines.includes(text));
  for (let k = 0; k < reword; k++) {
    const [, text] = take(), s = at(text), row = HANDBOOK.find((h) => h[0] === text);
    next[s][next[s].indexOf(text)] = row[heavy ? 2 : 1];
    edits.push({ kind: "reword", before: text, after: row[heavy ? 2 : 1] });
  }
  for (let k = 0; k < remove; k++) {
    const [, text] = take(), s = at(text);
    next[s].splice(next[s].indexOf(text), 1);
    edits.push({ kind: "delete", before: text });
  }
  // Added and moved lines go to sections that stay in place.
  const fixed = moveSection ? next.length - 1 : next.length;
  for (let k = 0; k < move; k++) {
    const [, text] = take(), s = at(text);
    next[s].splice(next[s].indexOf(text), 1);
    const to = (s + 1 + Math.floor(r() * (fixed - 1))) % fixed;
    next[to].splice(1 + Math.floor(r() * next[to].length), 0, text);
    edits.push({ kind: "move", before: text, after: text });
  }
  const added = draw(r, HANDBOOK_ADDED, add);
  for (const text of added) {
    const s = Math.floor(r() * fixed);
    next[s].splice(1 + Math.floor(r() * next[s].length), 0, text);
    edits.push({ kind: "add", after: text });
  }
  if (moveSection) {
    const last = next.pop();
    next.unshift(last);
    for (const text of last) edits.push({ kind: "move", before: text, after: text });
  }
  const join = (doc) => doc.map((lines) => lines.join("\n")).join("\n\n");
  return { original: join(original), revised: join(next), edits };
}

// ---------------------------------------------------------------------------------------------
// Client Check: proposals for one client with names of other clients left in. near lines name the
// intended client another way; plain lines use words that are also company names.
export const CLIENTS = ["Bramblewood Studio", "Fernhollow Bakery", "Quillmere Dental", "Saltmarsh Cycles",
  "Oakhaven Books", "Tidewell Physio"];
export const OTHER_CLIENTS = ["Larkspur Analytics", "Copperfield Logistics", "Wrenfield Partners", "Harrowgate Foods",
  "Mossgate Realty", "Thistlecombe Legal", "Velloway Outdoor", "Pinecrest Optics"];
// Other clients whose name is also an everyday word.
export const WORD_CLIENTS = ["Summit", "Keystone", "Beacon", "Harbor"];
const PROPOSAL = {
  heads: ["Project overview:", "Scope of work:", "Timeline:", "Pricing:", "Next steps:"],
  plain: [
    "We will redesign the product pages and the checkout.",
    "Our team has run similar projects for shops of every size.",
    "We will share weekly progress notes every Friday.",
    "Payment is due within 30 days of each invoice.",
    "All designs stay editable after handover.",
    "Design and build come to 18,000 dollars in total.",
    "Hosting is billed monthly from the launch date.",
    "Sign and return this proposal to begin.",
    "The discovery workshop takes two half days.",
    "Each milestone ends with a short review call.",
    "Photography is not part of this estimate.",
    "Launch is planned for the second week of May.",
  ],
  // Everyday words that are also company names elsewhere in the fixture.
  lookalike: [
    "Reaching launch day is the summit of a long season.",
    "Our help desk is a beacon for busy store owners.",
    "Each milestone is an anchor for the timeline.",
    "The checkout is the keystone of the whole store.",
    "Every product page gets a clear harbor for questions.",
  ],
  client: ["{C} wants a faster online store before the spring sale.", "The {C} team joins the discovery workshop in week one.",
    "Thanks again to everyone at {C} for the warm welcome."],
  // The intended client named another way.
  near: ["{S} asked for product pages in two languages.", "{C}'s marketing lead will join each review.",
    "We will train {S} staff on the new editor."],
  recipient: ["Prepared for: {C}", "Invoice to: {C}"],
  other: ["This plan follows the layout we built for {O} last year.", "Copy the {O} style guide into the shared folder.",
    "As with {O}, we will send weekly progress notes.", "{O} approved a similar budget within two weeks.",
    "The photos from the {O} shoot can be reused here."],
};
// The other client written the hard way: lowercase, possessive, split over two lines, or a
// name that is also an everyday word.
const HARD_OTHER = {
  lowercase: (o) => ["send the final files to " + o.toLowerCase() + " by friday."],
  possessive: (o) => ["We reused " + o + "'s checkout flow as a starting point."],
  split: (o) => { const [a, ...b] = o.split(" "); return ["The pricing mirrors what we agreed with " + a, b.join(" ") + " in March."]; },
  word: (w) => [w + " signed off on the same timeline in May."],
};

// One proposal: lines of text, the intended client, and each planted other client with the
// lines (1-based, as the panel numbers them) it appears on.
export function proposal(seed, { others = 3, hard = false, near = 1, lookalike = 1 }) {
  const r = rng(seed), client = pick(r, CLIENTS), short = client.split(" ")[0];
  const names = draw(r, OTHER_CLIENTS, others), fill = (t, o) => t.replaceAll("{C}", client).replaceAll("{S}", short).replaceAll("{O}", o);
  // Blocks of lines; a planted block keeps its lines together.
  const blocks = [
    ...draw(r, PROPOSAL.plain, 7).map((t) => ({ lines: [t] })),
    ...draw(r, PROPOSAL.client, 2).map((t) => ({ lines: [fill(t)] })),
    ...draw(r, PROPOSAL.near, near).map((t) => ({ lines: [fill(t)], near: true })),
    ...draw(r, PROPOSAL.lookalike, lookalike).map((t) => ({ lines: [t], lookalike: true })),
  ];
  const kinds = hard ? ["lowercase", "possessive", "split", "word"] : [];
  names.forEach((o, k) => {
    const kind = kinds[k];
    const word = kind === "word" ? pick(r, WORD_CLIENTS) : null;
    blocks.push({ lines: kind ? HARD_OTHER[kind](word || o) : [fill(pick(r, PROPOSAL.other), o)], other: word || o, kind: kind || "plain" });
  });
  const body = shuffle(r, blocks);
  const per = Math.ceil(body.length / PROPOSAL.heads.length), lines = [fill(PROPOSAL.recipient[0])], planted = [], flagsNear = [];
  PROPOSAL.heads.forEach((head, h) => {
    lines.push(head);
    for (const b of body.slice(h * per, (h + 1) * per)) {
      const from = lines.length + 1;
      lines.push(...b.lines);
      const at = b.lines.map((_, i) => from + i);
      if (b.other) planted.push({ name: b.other, kind: b.kind, lines: at });
      if (b.near || b.lookalike) flagsNear.push(...at);
    }
    if (head === "Pricing:") lines.push(fill(PROPOSAL.recipient[1]));
  });
  const recipients = lines.flatMap((l, i) => (l.startsWith("Prepared for:") || l.startsWith("Invoice to:") ? [i + 1] : []));
  return { text: lines.join("\n"), client, planted, recipients, decoys: flagsNear };
}

// ---------------------------------------------------------------------------------------------
// Private Copy: notes and emails that name fictional people, with their email, phone and street.
export const PEOPLE = [
  { first: "Avery", last: "Lockwood", nick: "Ave" }, { first: "Jordan", last: "Pemberton", nick: "Jordy" },
  { first: "Marisol", last: "Quillon", nick: "Mari" }, { first: "Tobias", last: "Fairbanks", nick: "Toby" },
  { first: "Henrietta", last: "Galloway", nick: "Hetty" }, { first: "Dashiell", last: "Northcott", nick: "Dash" },
];
export const STREETS = ["Larch Street", "Wicker Lane", "Bramble Road", "Osier Avenue"];
const TOWNS = ["Fairview", "Clayton", "Milton", "Auburn"];
// Templates name an entity slot: {n:k} a person's full name, {f:k} first name, {e:k} email,
// {p:k} phone, {a:k} street address. Hard forms add {N:k} uppercase name, {l:k} lowercase
// name, {s:k} possessive first name, {k:k} nickname, {E:k} uppercase email, {P:k} and {Q:k}
// other phone formats, {A:k} abbreviated street.
const PRIVATE_PAGES = [
  ["Hi team, a quick note after the site visit.", "{n:0} will lead the handover and can be reached at {e:0}.",
    "Please send the signed forms to {a:1} before Friday.", "If anything is urgent, call {n:1} on {p:1}.",
    "The budget stays the same as last month.", "Thanks, and see you at the review."],
  ["Meeting notes, planning call.", "Attendees: {n:0}, {n:1} and {n:2}.",
    "{n:2} will book the venue and share the floor plan.", "Questions about invoices go to {e:2}.",
    "The next call is on the first Tuesday of the month.", "Action: {n:0} to confirm the catering order."],
  ["Hello {n:1},", "Thank you for the quick reply about the delivery.", "We will ship the order to {a:1} as agreed.",
    "For changes, please write to {e:1} or call {p:1}.", "Kind regards,", "{n:2}"],
];
const PRIVATE_HARD_PAGES = [
  ["hi all, notes from the site visit.", "{l:0} will lead the handover; {s:0} email is {E:0}.",
    "Signed forms go to {A:1}, and {k:1} has the spare keys.", "Call {f:1} on {P:1} if the gate is locked.",
    "The budget stays the same as last month.", "Thanks!"],
  ["PLANNING CALL", "Attendees: {N:0}, {f:1} and {n:2}.", "{k:2} books the venue (mobile {Q:2}).",
    "Invoices: {e:2}, copy {E:0}.", "The next call is on the first Tuesday of the month.", "Action: {k:0} to confirm catering."],
  ["Dear {f:1},", "Thanks for the reply about the delivery to {a:1}.", "Your number on file is {p:1}; {s:2} number is {P:2}.",
    "Please confirm with {l:2} by Thursday.", "Best,", "{N:2}"],
];

// One batch of pages. mentions holds every planted span: the entity it belongs to and its
// start and end in the pages joined by a blank line, as the panel joins them.
export function privatePages(seed, { hard = false }) {
  const r = rng(seed), people = draw(r, PEOPLE, 3), streets = draw(r, STREETS, 3);
  const entity = (k) => {
    const p = people[k], email = p.first.toLowerCase() + "." + p.last.toLowerCase() + "@" + pick(r, ["example.com", "example.org"]);
    const area = String(200 + Math.floor(r() * 700)), line = "01" + String(10 + Math.floor(r() * 90));
    const street = String(10 + Math.floor(r() * 180)) + " " + streets[k];
    return { ...p, email, area, line, street, town: pick(r, TOWNS) };
  };
  const ents = [0, 1, 2].map(entity);
  const forms = {
    n: (e) => [e.first + " " + e.last, "person"], f: (e) => [e.first, "person"], N: (e) => [(e.first + " " + e.last).toUpperCase(), "person"],
    l: (e) => [(e.first + " " + e.last).toLowerCase(), "person"], s: (e) => [e.first + "'s", "person"], k: (e) => [e.nick, "person"],
    e: (e) => [e.email, "email"], E: (e) => [e.email.toUpperCase(), "email"],
    p: (e) => ["(" + e.area + ") 555-" + e.line, "phone"], P: (e) => [e.area + ".555." + e.line, "phone"],
    Q: (e) => ["+1 " + e.area + " 555 " + e.line, "phone"],
    a: (e) => [e.street + ", " + e.town, "address"], A: (e) => [e.street.replace(/Street$/, "St.").replace(/Lane$/, "Ln.").replace(/Road$/, "Rd.").replace(/Avenue$/, "Ave."), "address"],
  };
  const pages = [], mentions = [];
  let offset = 0;
  for (const template of hard ? PRIVATE_HARD_PAGES : PRIVATE_PAGES) {
    let text = "";
    for (const [i, row] of template.entries()) {
      if (i) text += "\n";
      let last = 0;
      for (const m of row.matchAll(/\{([a-zA-Z]):(\d)\}/g)) {
        text += row.slice(last, m.index);
        const [value, type] = forms[m[1]](ents[Number(m[2])]);
        // A possessive keeps its "'s" outside the span, and an address its town: only the name
        // and the street are private.
        const span = m[1] === "s" ? value.slice(0, -2) : m[1] === "a" ? value.split(",")[0] : value;
        mentions.push({ entity: type + ":" + m[2], type, start: offset + text.length, end: offset + text.length + span.length, text: span });
        text += value;
        last = m.index + m[0].length;
      }
      text += row.slice(last);
    }
    pages.push(text);
    offset += text.length + 2;
  }
  // Strings that must not survive anywhere in the copy, in any case: names and nicknames,
  // emails, phone line numbers and street names.
  const secrets = ents.flatMap((e, k) => [
    ...[e.first, e.last, ...(hard ? [e.nick] : [])].map((s) => ({ entity: "person:" + k, word: s })),
    { entity: "email:" + k, text: e.email }, { entity: "phone:" + k, word: e.line },
    { entity: "address:" + k, word: e.street.split(" ")[1] },
  ]).filter((s) => mentions.some((m) => m.entity === s.entity));
  return { pages, mentions, secrets };
}

// ---------------------------------------------------------------------------------------------
// Fit Thread: a group chat with planted messages that answer each question among filler.
const MEMBERS = ["Mira", "Sam", "Tove", "Arlo", "Inez", "Pax"];
export const THREAD_TOPICS = [
  { question: "When will the delivery arrive?",
    decisive: ["The delivery is booked for Thursday, May 14, between 9 and 11."],
    reversal: "Correction: the supplier moved the delivery to Monday, May 18.",
    ask: "Which day does the supplier drop everything off?",
    near: ["The delivery van company has a new logo, ha.", "Last year's delivery was a mess, remember?", "Can the delivery people use the side door?"] },
  { question: "How much is the venue deposit?",
    decisive: ["The venue deposit is 450 dollars, due when we sign."],
    reversal: "Update: they waived part of it, the deposit is now 300 dollars.",
    ask: "What do we have to pay up front to book the hall?",
    near: ["Deposits at the old venue were always a pain.", "Is the venue still doing the free parking?", "I love that venue's garden."] },
  { question: "Who is presenting at the launch?",
    decisive: ["Decision: Inez presents the launch demo and Arlo takes questions."],
    reversal: "Change of plan, Tove will present the launch demo instead of Inez.",
    ask: "Whose turn is it to show the product on stage?",
    near: ["I watched a great launch talk online last night.", "Who is bringing snacks to the launch?", "The launch slides need a new font."] },
  { question: "What is the deadline for the poster files?",
    decisive: ["Poster files must reach the printer by 5 pm on Wednesday the 6th."],
    reversal: "The printer pushed the poster deadline to Friday the 8th at noon.",
    ask: "By when does the print shop need our artwork?",
    near: ["Posters in the hallway are looking faded.", "Do we want matte or glossy posters?", "The poster draft looks great, nice work."] },
  { question: "Which color did we pick for the banners?",
    decisive: ["We agreed on dark teal for the banners, code 1F6F78."],
    reversal: "After the vote, the banners are going orange, code E8772E.",
    ask: "What shade are the hanging signs going to be?",
    near: ["Banner stands are stacked in the back room.", "The old banners can go to recycling.", "Who designed last year's banners?"] },
  { question: "How many chairs do we need?",
    decisive: ["We need 120 chairs: 100 for guests and 20 for staff."],
    reversal: "RSVPs jumped, so make it 150 chairs in total.",
    ask: "How many seats should the rental company bring?",
    near: ["My chair at home squeaks so much.", "Folding chairs are so uncomfortable.", "Can someone count the chairs in storage?"] },
];
const CHATTER = ["Sounds good.", "Thanks!", "Ha, yes.", "I'll check later.", "Anyone seen my charger?", "Lunch at noon?",
  "On my way.", "Running five minutes late.", "Nice work, everyone.", "Can someone grab coffee?", "Brb.",
  "Did the heating get fixed?", "Good morning!", "That meme was great.", "I'm out tomorrow afternoon.", "Noted.",
  "Who has the spare key?", "The wifi is slow again.", "Happy Friday!", "See you there.", "Okay, works for me.",
  "Can we move standup?", "Thanks for sorting that.", "Ping me if you need anything.", "Sorry, missed this.",
  "The kettle is broken again.", "Great photo!", "Let's talk after lunch.", "I can take that one.", "Perfect, thanks."];

// One thread and its questions. planted maps each question to the indices of the lines that
// answer it; reversal, in the hard tier, is the late correction the person most needs. near
// adds same-topic chatter that answers nothing; ask asks each question in other words.
export function chatThread(seed, { topics = 4, filler = 30, reversals = false, near = false, ask = false }) {
  const r = rng(seed), chosen = draw(r, THREAD_TOPICS, topics);
  const items = [];
  for (let k = 0; k < filler; k++) items.push({ text: pick(r, CHATTER) });
  chosen.forEach((t, q) => {
    for (const d of t.decisive) items.splice(Math.floor(r() * (items.length * (reversals ? 0.4 : 1))), 0, { text: d, q });
    if (near) for (const text of t.near) items.splice(Math.floor(r() * items.length), 0, { text });
  });
  // A late reversal sits in the last fifth of the thread.
  if (reversals) chosen.forEach((t, q) => items.splice(Math.floor(items.length * (0.8 + 0.2 * r())), 0, { text: t.reversal, q, reversal: true }));
  const lines = items.map((it) => pick(r, MEMBERS) + ": " + it.text);
  return {
    thread: lines.join("\n"),
    questions: chosen.map((t) => (ask ? t.ask : t.question)),
    planted: chosen.map((_, q) => items.flatMap((it, i) => (it.q === q ? [i] : []))),
    reversals: chosen.map((_, q) => items.findIndex((it) => it.q === q && it.reversal)),
  };
}

// ---------------------------------------------------------------------------------------------
// Note Sorter: notes from known topics. The second set shares vocabulary across topics.
export const NOTE_TOPICS = {
  travel: ["Book flights to Lisbon for the conference", "Find a hotel near the old town", "Renew my passport before June",
    "Check baggage rules for the budget airline", "Reserve a rental car at the airport", "Print the train tickets to Porto",
    "Ask about a window seat on the return flight", "Pack the travel adapter and charger", "Buy travel insurance for the trip"],
  login: ["Password reset link does not work", "Login fails after changing my password", "Two-factor code never arrives by text",
    "Account locked after three wrong tries", "Sign-in page keeps reloading on mobile", "Forgotten passwords should be easier to recover",
    "Remember me checkbox does nothing", "Single sign-on button shows an error", "Session expires every few minutes"],
  kitchen: ["Choose tiles for the kitchen backsplash", "Get quotes for new cabinet doors", "Replace the leaking sink tap",
    "Measure the space for a bigger fridge", "Pick a paint color for the kitchen walls", "Fix the drawer that sticks",
    "Install brighter lights over the counter", "Order a new oven hood filter", "Seal the gap behind the countertop"],
  garden: ["Plant tomatoes after the last frost", "Mulch the rose beds in autumn", "Prune the apple tree in late winter",
    "Fix the dripping garden hose", "Sow carrots in the raised bed", "Build a compost bin by the fence",
    "Mow the lawn before the barbecue", "Repot the herbs on the windowsill", "Net the strawberries against birds"],
  // Topics that share money and account words.
  invoices: ["Send the invoice for the May project", "Invoice number 1042 is missing a due date", "Add the tax line to the client invoice",
    "Resend last month's invoice as a PDF", "Invoice totals should round to the cent", "Number invoices by year from now on",
    "The invoice template needs our new address", "Chase the unpaid invoice from March", "Split the invoice into two payments"],
  refunds: ["Customer wants a refund for the broken lamp", "Refund the double charge on order 88", "Refunds take too long to reach cards",
    "Approve the refund for the late delivery", "Partial refund for the missing cushion", "Explain the refund policy on the website",
    "Track refunds issued this quarter"],
  pricing: ["Raise the price of the yearly plan", "Test a cheaper starter plan", "Show prices with tax included",
    "Compare our plan prices with last year", "Offer a student discount on the monthly plan"],
  payroll: ["Pay the contractors by the 25th", "Update bank details for two staff members", "Payroll export is missing overtime hours"],
  bank: ["Reconcile the business bank account", "Move savings to the account with better interest"],
  office: ["Order more printer paper"],
};
export const NOTE_SETS = {
  distinct: { travel: 6, login: 6, kitchen: 6, garden: 6 },
  overlapping: { invoices: 9, refunds: 7, pricing: 5, payroll: 3, bank: 2, office: 1, login: 4 },
};
// The notes in a seeded order, with each note's topic.
export function noteSet(seed, sizes) {
  const r = rng(seed);
  const notes = Object.entries(sizes).flatMap(([topic, k]) => draw(r, NOTE_TOPICS[topic], k).map((text) => ({ text, topic })));
  const order = shuffle(r, notes);
  return { text: order.map((n) => n.text).join("\n"), topics: order.map((n) => n.topic) };
}

// ---------------------------------------------------------------------------------------------
// Feedback Themes: survey replies from known themes in a spreadsheet export.
export const FEEDBACK_THEMES = {
  delivery: ["My order took over a week to arrive.", "Shipping was slower than the website promised.",
    "The parcel came two days late and nobody told me.", "Delivery tracking never updated after dispatch.",
    "I waited ten days for a small package.", "Please offer faster shipping options."],
  price: ["The new subscription price is too high for me.", "I would pay monthly if it were a bit cheaper.",
    "Prices went up twice this year.", "Too expensive compared with similar apps.",
    "A family discount would make the plan worth it.", "I cancelled because the yearly fee doubled."],
  support: ["The support team answered within an hour, thank you.", "Lena from support fixed my account quickly.",
    "Chat support was friendly and patient.", "I got a helpful reply to my email the same day.",
    "Customer service solved my billing question fast.", "Support walked me through the setup step by step."],
  bugs: ["The app crashes when I open the calendar.", "Sync fails every time I add a photo.",
    "Notifications arrive twice on my phone.", "The search bar freezes the whole screen.",
    "Dark mode makes some buttons invisible.", "I get logged out after every update."],
};
// Short and mixed replies for the hard tier. The theme is the reply's main complaint or praise.
export const FEEDBACK_HARD = {
  delivery: ["Slow shipping.", "Late again.", "Great app, but the delivery took three weeks.", "Arrived late"],
  price: ["Too pricey.", "Cheaper please", "Love the features, hate the price hike.", "Expensive"],
  support: ["Support rocks!", "Helpful staff", "App is buggy but support sorted it out fast.", "Kind support"],
  bugs: ["Crashes a lot.", "Buggy", "Nice design, though it freezes on launch.", "Keeps crashing"],
};
// A CSV export as a survey tool writes it. rows are spreadsheet row numbers: the heading is
// row 1, and a blank line or an empty reply still takes a row. quirks adds commas, doubled
// quotes and line breaks inside replies, and empty replies.
export function surveyExport(seed, { perTheme = 5, hard = false }) {
  const r = rng(seed);
  const replies = Object.entries(FEEDBACK_THEMES).flatMap(([theme, list]) =>
    [...draw(r, list, perTheme), ...(hard ? FEEDBACK_HARD[theme] : [])].map((text) => ({ text, theme })));
  const order = shuffle(r, replies);
  const cell = (s) => (/[",\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s);
  const lines = ["Submitted,Rating,Comment"], reference = [];
  let row = 2;
  order.forEach((reply, i) => {
    let text = reply.text;
    if (hard && i % 5 === 1) text = text.replace(/\.$/, ", honestly."); // a comma inside the reply
    if (hard && i % 7 === 3) text = 'They said "soon". ' + text; // doubled quotes
    if (hard && i % 6 === 2) text = text.replace(" ", "\n"); // a line break inside the reply
    lines.push("2026-11-" + String(1 + (i % 28)).padStart(2, "0") + "," + (1 + Math.floor(r() * 5)) + "," + cell(text));
    reference.push({ row, text, theme: reply.theme });
    row++;
    if (hard && i % 9 === 4) { lines.push("2026-11-29,3,"); row++; } // an empty reply
    if (hard && i % 11 === 6) { lines.push(""); row++; } // a blank line
  });
  return { csv: lines.join("\r\n") + "\r\n", replies: reference };
}

// ---------------------------------------------------------------------------------------------
// Find the Source: a multi-page PDF with a known passage on each of several pages, found by the
// words a person remembers and by a question in other words. Look-alikes share the topic.
export const SOURCE_PASSAGES = [
  { key: "Employees may carry over up to five unused vacation days into the next year.", words: "carry over up to five",
    related: "how many days off can I keep for next year", lookalike: "Unused sick days cannot be carried over and expire every December." },
  { key: "Expense reports must be filed within 30 days of the purchase date.", words: "within 30 days of the purchase",
    related: "how long do I have to claim costs back", lookalike: "Mileage is reimbursed at the rate set each January by finance." },
  { key: "The fire assembly point is the north parking lot beside the bike shelter.", words: "north parking lot",
    related: "where do we gather during an evacuation", lookalike: "Fire drills happen twice a year and last about fifteen minutes." },
  { key: "Remote staff receive a one-time home office allowance of 600 dollars.", words: "home office allowance",
    related: "money for a desk and chair when working from home", lookalike: "Remote staff should keep their camera on during team meetings." },
  { key: "Visitors must sign in at reception and wear a badge at all times.", words: "sign in at reception",
    related: "what guests need to do when they arrive", lookalike: "Reception is staffed from eight in the morning until six." },
  { key: "Laptops are replaced every four years or sooner if repairs cost more than half.", words: "replaced every four years",
    related: "when do I get a new computer", lookalike: "Laptops must be locked with a password when left unattended." },
  { key: "Parental leave is sixteen weeks at full pay for every new parent.", words: "sixteen weeks at full pay",
    related: "time off after having a baby", lookalike: "Bereavement leave is five days and can be extended by a manager." },
  { key: "Security incidents must be reported to the help desk within one hour.", words: "reported to the help desk",
    related: "who to tell if my account is hacked", lookalike: "The help desk resets passwords during office hours only." },
];
export const SOURCE_FILLER = [
  "This handbook applies to all staff and contractors at every office.",
  "Managers review these policies each spring and publish changes by email.",
  "Questions about any section can go to the people team.",
  "Local laws take priority where they give more generous terms.",
  "Teams may agree on extra practices as long as they follow this guide.",
  "The latest version of this document is always on the intranet.",
  "Shared spaces should be left tidy at the end of each day.",
  "Meeting rooms can be booked up to two weeks ahead.",
  "Quiet zones are marked with green signs on each floor.",
  "The kitchen is cleaned every evening by the building service.",
  "Lost property is kept at reception for one month.",
  "Training budgets are agreed with your manager at the start of the year.",
  "Team lunches are paid from the social budget once a quarter.",
  "Printing in color needs approval for runs over fifty pages.",
  "Plants on desks are welcome but should not block walkways.",
  "Bicycle storage is available in the basement with a key card.",
];
// The document's pages as lines of text, and the page each passage is on (1-based). hard puts
// a look-alike before each passage and wraps lines narrowly, so remembered words can break
// across a line as they do in a real PDF.
export function sourceDocument(seed, { pages = 8, hard = false }) {
  const r = rng(seed), width = hard ? 58 : 200;
  const placed = shuffle(r, [...Array(pages).keys()]).slice(0, SOURCE_PASSAGES.length);
  // Each page has seven filler paragraphs, no two alike.
  const filler = [...Array(pages)].map(() => draw(r, SOURCE_FILLER, 7));
  const text = filler.map((f) => [f[0]]);
  SOURCE_PASSAGES.forEach((p, i) => {
    text[placed[i]].push(p.key);
    if (hard) text[(placed[i] + 1 + Math.floor(r() * (pages - 1))) % pages].push(p.lookalike);
  });
  text.forEach((page, p) => { for (const f of filler[p].slice(1)) page.splice(Math.floor(r() * (page.length + 1)), 0, f); });
  // Wrap each paragraph at the width, as a layout program would.
  const wrap = (s) => {
    const out = [];
    let row = "";
    for (const word of s.split(" ")) {
      if (row && (row + " " + word).length > width) { out.push(row); row = word; } else row = row ? row + " " + word : word;
    }
    return [...out, row];
  };
  return { pages: text.map((paras) => paras.flatMap(wrap)), passagePage: placed.map((p) => p + 1) };
}

// A minimal PDF with one Helvetica text line per row, built from text so no binary is stored.
export function textPDF(pages, { size = 10, leading = 14 } = {}) {
  const esc = (s) => s.replace(/[\\()]/g, (c) => "\\" + c);
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", null, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"];
  const kids = [];
  for (const lines of pages) {
    const stream = "BT /F1 " + size + " Tf " + leading + " TL 56 760 Td " + lines.map((l) => "(" + esc(l) + ") Tj T*").join(" ") + " ET";
    objects.push("<< /Length " + stream.length + " >>\nstream\n" + stream + "\nendstream");
    objects.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents " + objects.length + " 0 R >>");
    kids.push(objects.length + " 0 R");
  }
  objects[1] = "<< /Type /Pages /Kids [" + kids.join(" ") + "] /Count " + pages.length + " >>";
  let out = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const at = out.length;
    out += i + 1 + " 0 obj\n" + body + "\nendobj\n";
    return at;
  });
  const xref = out.length;
  out += "xref\n0 " + (objects.length + 1) + "\n0000000000 65535 f \n" + offsets.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("");
  out += "trailer\n<< /Size " + (objects.length + 1) + " /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF\n";
  if (/[^\x00-\x7f]/.test(out)) throw Error("textPDF takes ASCII text only");
  return new TextEncoder().encode(out);
}

// ---------------------------------------------------------------------------------------------
// The tiers each text task runs on the benchmark page (text-bench.mjs), by seed, and the one
// adapter each runs: the app's own worker for the shipped model. There is no candidate path yet,
// so another adapter id is refused rather than silently running the shipped model.
export const TEXT_ADAPTERS = { compare: "minilm", "client-check": "ettin", "private-copy": "ettin", "fit-thread": "granite",
  cluster: "bge-micro", feedback: "bge-micro", "find-source": "bge-micro" };
export function textFixtures(task) {
  const tier = (name, seeds, make) => ({ name, seed: seeds[0], ...make(seeds) });
  if (task === "compare") {
    const pairs = (seeds, opts) => {
      const list = seeds.map((s) => draftPair(s, opts));
      return { input: list.map((d) => [d.original, d.revised]), reference: list.map((d) => d.edits) };
    };
    return [
      tier("easy", [111, 112, 113], (s) => pairs(s, { reword: 2, move: 1, add: 1, remove: 1 })),
      tier("paraphrase", [121, 122, 123], (s) => pairs(s, { reword: 4 })),
      tier("hard", [131, 132, 133], (s) => pairs(s, { reword: 3, heavy: true, move: 1, moveSection: true, add: 1, remove: 1 })),
    ];
  }
  if (task === "client-check") {
    const set = (seeds, opts) => {
      const list = seeds.map((s) => proposal(s, opts));
      return { input: list.map((p) => [p.text, p.client]), reference: list };
    };
    return [
      tier("easy", [211, 212, 213], (s) => set(s, { others: 3 })),
      tier("hard", [221, 222, 223], (s) => set(s, { others: 4, hard: true, near: 2, lookalike: 2 })),
    ];
  }
  if (task === "private-copy") {
    const set = (seeds, opts) => {
      const list = seeds.map((s) => privatePages(s, opts));
      return { input: list.map((b) => b.pages), reference: list.map((b) => ({ ...b, text: b.pages.join("\n\n") })) };
    };
    return [tier("easy", [311, 312], (s) => set(s, {})), tier("hard", [321, 322], (s) => set(s, { hard: true }))];
  }
  if (task === "fit-thread") {
    const one = (seeds, opts) => {
      const t = chatThread(seeds[0], opts);
      return { input: [t.thread, ...t.questions], reference: { ...t, lines: t.thread.split("\n") } };
    };
    return [
      tier("short", [411], (s) => one(s, { topics: 4, filler: 30 })),
      tier("long-reversals", [421], (s) => one(s, { topics: 5, filler: 120, reversals: true, near: true, ask: true })),
    ];
  }
  if (task === "cluster") {
    const one = (seeds, sizes) => {
      const n = noteSet(seeds[0], sizes);
      return { input: n.text, reference: n.topics };
    };
    return [tier("distinct", [511], (s) => one(s, NOTE_SETS.distinct)), tier("overlapping", [521], (s) => one(s, NOTE_SETS.overlapping))];
  }
  if (task === "feedback") {
    const one = (seeds, opts) => {
      const e = surveyExport(seeds[0], opts);
      return { input: e.csv, reference: e.replies };
    };
    return [tier("easy", [611], (s) => one(s, { perTheme: 5 })), tier("short-mixed", [621], (s) => one(s, { perTheme: 4, hard: true }))];
  }
  if (task === "find-source") {
    const one = (seeds, opts) => {
      const d = sourceDocument(seeds[0], opts);
      return { input: textPDF(d.pages), reference: d.passagePage };
    };
    return [tier("plain", [711], (s) => one(s, { pages: 8 })), tier("lookalikes-wrapped", [721], (s) => one(s, { pages: 12, hard: true }))];
  }
  return null;
}
