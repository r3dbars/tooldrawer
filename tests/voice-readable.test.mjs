import test from "node:test";
import assert from "node:assert/strict";
import { CUT, LINE, PARAGRAPH, SENTENCE, canRead, readable, speechText, splitSentences, unreadableNote, voiceParts } from "../src/tools/voice-sentences.js";
import { phonemes } from "../src/tools/kokoro-js/english.js";

test("English as people type it is never flagged", () => {
  for (const text of [
    "Plain words, 3 numbers and $1,250.75.", "Café naïve résumé Ångström Łódź Straße", "“Smart” ‘quotes’ — don’t…",
    "€5 £3 ¥900 ₹20", "🎉 👨‍👩‍👧 ℹ️ ☎ ™ ½ ²", "ＡＢＣ ﬁne", "Hawaiʻi",
  ]) {
    assert.deepEqual(readable(text), { text, skipped: [] }, text);
    assert.equal(unreadableNote(text), "", text);
  }
});

test("a Greek symbol is read by its name", () => {
  assert.deepEqual(readable("A 5 µm gap, π and Ω."), { text: "A 5 micro m gap, pi and omega.", skipped: [] });
});

test("words in other scripts are left out whole, and named", () => {
  for (const [text, said, skipped] of [
    ["Hello 你好世界 friend.", "Hello friend.", ["你好世界"]],
    ["I love 寿司.", "I love.", ["寿司"]],
    ["Tokyo (東京) is big.", "Tokyo is big.", ["東京"]],
    ["Say 안녕하세요, then がんばって!", "Say, then!", ["안녕하세요", "がんばって"]],
    ["用iPhone拍照", "iPhone", ["用", "拍照"]],
    ["The word हिन्दी here", "The word here", ["हिन्दी"]],
    ["Room ٣٤ is open", "Room is open", ["٣٤"]],
    ["Да is yes", "is yes", ["Да"]],
  ]) assert.deepEqual(readable(text), { text: said, skipped }, text);
});

test("the note names up to three words, and says so when there is nothing to read", () => {
  assert.equal(unreadableNote("Привет, как дела?"), "This voice reads English text only.");
  assert.equal(unreadableNote("Hi один два два три четыре пять."), "This voice reads English text only. It skips один, два, три and 2 more.");
  const long = "字".repeat(300);
  assert.equal(unreadableNote("Hi " + long), `This voice reads English text only. It skips ${"字".repeat(20)}….`);
  assert.equal(canRead("!!!"), false);
  assert.equal(unreadableNote("!!!"), "", "nothing was typed in another script");
  assert.equal(canRead("123"), true);
});

test("a panel keeps unreadable sentences beside readable ones and changes nothing else", () => {
  assert.deepEqual(voiceParts("你好。 Hello there. Привет! Как дела? Bye now."), ["你好。 Hello there. Привет! Как дела?", "Bye now."]);
  assert.deepEqual(voiceParts("Привет! Как дела?"), ["Привет! Как дела?"]);
  const english = "Dr. Lee keeps a log. “Quite right,” she said! It cost €5.";
  assert.deepEqual(voiceParts(english), splitSentences(english));
});

test("euro prices are spoken in English without changing the displayed script", () => {
  const script = "The café 咖啡店 opens at nine for €5.";
  assert.equal(speechText(script), "The café opens at nine for 5 euros.");
  assert.deepEqual(voiceParts(script), [script]);
  assert.equal(unreadableNote(script), "This voice reads English text only. It skips 咖啡店.");
  assert.equal(speechText("€1, €0.01, €0.50 and € 1,250.75."), "1 euro, 1 cent, 50 cents and 1,250 euros and 75 cents.");
  assert.equal(speechText("€0.00, €3,50, €1.5 and €5.01."), "0 euros, 3 euros and 50 cents, 1 euro and 50 cents and 5 euros and 1 cent.");
  const other = "€1.234,56 €5K €1.2.3 € $5 £3 ¥900 ₹20";
  assert.equal(speechText(other), other);
});

test("length cuts keep units and currency scales with the numbers they change", () => {
  // An empty dictionary spells each word, so the comparison checks the exact expansion.
  const say = text => phonemes(speechText(text), {});
  for (const [quantity, words] of [
    ["100 %", "one hundred percent"],
    ["20 ℃", "twenty degrees Celsius"],
    ["72 ℉", "seventy two degrees Fahrenheit"],
    ["90 °", "ninety degrees"],
    ["20 °C", "twenty degrees Celsius"],
    ["20 ° C", "twenty degrees Celsius"],
    ["72° F", "seventy two degrees Fahrenheit"],
    ["$3.50 million", "three point five zero million dollars"],
    ["$1,250.25 Billion", "one thousand two hundred fifty point two five billion dollars"],
    ["$5 thousand", "five thousand dollars"],
    ["$2 trillion", "two trillion dollars"],
    ["€ 5", "five euros"],
    ["€2 million", "two million euros"],
    ["€3.50 million", "three point five zero million euros"],
    ["€ 1,250.25 Billion", "one thousand two hundred fifty point two five billion euros"],
  ]) {
    for (let start = 219 - quantity.length; start <= 221; start++) {
      const prefix = "read ".repeat(39) + "x".repeat(start - 196) + " ";
      const text = prefix + quantity + ".";
      const parts = splitSentences(text);
      const label = quantity + " at " + start;
      assert.equal(parts.join(" "), text, label);
      assert.ok(parts.every(p => p.length <= 220 && canRead(p)), label);
      assert.ok(parts.at(-1).endsWith(quantity + "."), label);
      assert.deepEqual(voiceParts(text), parts, label);
      assert.equal(parts.map(say).join(" "), say(prefix + words + "."), label);
    }
  }
});

test("a clock can end a sentence or continue it", () => {
  const parts = ["Dr. Vale paid $3.50 at 8:05 p.m.", "Then we met at 8:05 p.m. sharp."];
  for (const split of [splitSentences, voiceParts]) {
    const starts = [];
    assert.deepEqual(split(parts.join(" "), starts), parts);
    assert.deepEqual(starts, [SENTENCE, SENTENCE]);
  }
});

test("length cuts keep am and pm with the clock time so the reader spells them out", () => {
  const say = text => phonemes(speechText(text), { am: "AE1 M" });
  for (const time of ["7 am", "12 PM", "8:05 p.m.", "11:30 A.M."]) {
    // Put the space inside the time at the 220-character limit.
    const first = "x".repeat(219 - time.indexOf(" "));
    const rest = time + " today.";
    const text = first + " " + rest;
    const starts = [];
    const parts = splitSentences(text, starts);
    assert.deepEqual(parts, [first, rest], time);
    assert.deepEqual(starts, [SENTENCE, CUT], time);
    assert.equal(parts.map(say).join(" "), say(text), time);
  }
});

test("ordinary cuts still use the last space and ignore punctuation alone", () => {
  for (const [left, right] of [
    ["100", "days."], ["3.50", "million."], ["$3.50", "millionaires."], ["Plan", "C."], ["5", "amps."], ["I", "am."],
  ]) {
    const first = "x".repeat(219 - left.length) + " " + left;
    assert.deepEqual(splitSentences(first + " " + right), [first, right]);
  }
  assert.deepEqual(splitSentences("... %. ℃. ℉. Done."), ["Done."]);
});

test("marks that only format the words are not read out, on screen or aloud", () => {
  const said = text => voiceParts(text).join(" ");
  for (const [text, words] of [
    ["This is **very** important. Use the *blue* key.", "This is very important. Use the blue key."],
    ["# Launch plan", "Launch plan"], ["## Next steps ##", "Next steps"], ["> Quoted words", "Quoted words"],
    ["_Quieter_ fans, __really__ quiet", "Quieter fans, really quiet"], ["***Both*** and **very *much* so**", "Both and very much so"],
    ["- [ ] Milk", "Milk"], ["- [x] Eggs", "Eggs"], ["• Salt", "Salt"], ["Run `npm test` today", "Run npm test today"],
    ["Read [the **new** guide](https://example.com/a_(b)) first", "Read the new guide first"], ["![A red kite](kite.png)", "A red kite"],
    ["| Plan | Price |\n|---|---|\n| Basic | $5 |", /^Plan, Price,? Basic, \$5$/], ["```js\nrun it\n```", "run it"],
  ]) words instanceof RegExp ? assert.match(said(text), words) : assert.equal(said(text), words, text);
});

test("a link is read by its words alone, with a title in either kind of quotes", () => {
  for (const address of ["https://example.org/a", "https://example.org/a_(2020)", "paper.md", "#ice"]) for (const title of ["", ' "Report"', " 'Report'", ` 'The "big" report (2020)'`, ` "Ana's report"`]) {
    assert.deepEqual(voiceParts(`Read [the report](${address}${title}) first. Then rest.`), ["Read the report first.", "Then rest."], address + title);
    assert.deepEqual(voiceParts(`![A kite](${address}${title})`), ["A kite"], address + title);
  }
  // No link: a call, a remark, a title without its second quote.
  for (const text of ["See [1](2 'two').", "Read the report (a 'draft') first.", "It's [late] (ask 'Ana')."]) assert.deepEqual(voiceParts(text), [text]);
  assert.deepEqual(voiceParts("Read [one](a.md 'One') and [two](b.md 'Two'), it's 'fine'."), ["Read one and two, it's 'fine'."]);
});

test("the same characters stay when they are part of the text", () => {
  for (const text of ["5 * 3 = 15", "2*3*4 and 2**3", "snake_case and some_other_name", "-4 degrees", "It is -4 degrees.", "#1 rule", ">50% of us",
    "*required, *optional", "f(*args, **kwargs)", "Name: ____ Date: ____", "See [1] and [1](2).", "Price* and tax*", "C# and F#", "one | two", "Well - maybe"])
    assert.deepEqual(voiceParts(text), [text]);
});

test("lines stay lines, and only wrapped text runs on", () => {
  const read = text => { const starts = [], parts = voiceParts(text, starts); return parts.map((part, i) => [starts[i], part]); };
  assert.deepEqual(read("Shopping list\n\nMilk\nEggs\n\n\nCall the plumber"),
    [[SENTENCE, "Shopping list"], [PARAGRAPH, "Milk"], [LINE, "Eggs"], [PARAGRAPH, "Call the plumber"]]);
  assert.deepEqual(read("milk\r\neggs\rbread"), [[SENTENCE, "milk"], [LINE, "eggs"], [LINE, "bread"]]);
  assert.deepEqual(read("# Plan\nfirst part of it. Then more\n---\n- one\n- two"),
    [[SENTENCE, "Plan"], [LINE, "first part of it."], [SENTENCE, "Then more"], [PARAGRAPH, "one"], [LINE, "two"]]);
  const wrapped = "The committee met on Tuesday evening and agreed that the plan from\nMara should go ahead once the budget for the northern office has been\nchecked. The next meeting is in the library.";
  assert.deepEqual(voiceParts(wrapped), splitSentences(wrapped.replaceAll("\n", " ")));
  assert.deepEqual(voiceParts("We walked down to the old harbor\nand looked at the boats."), ["We walked down to the old harbor and looked at the boats."]);
  assert.deepEqual(voiceParts("The drawings are with Mr.\nLind."), ["The drawings are with Mr. Lind."]);
  // A sentence cut only for its length has no pause of its own.
  const long = "word ".repeat(60).trim();
  assert.deepEqual(read(long).map(([begins]) => begins), [SENTENCE, CUT]);
  assert.deepEqual(read("你好\nHello.\nBye."), [[SENTENCE, "你好 Hello."], [LINE, "Bye."]]);
});

test("phone numbers, dates and short forms are spoken the way a person says them", () => {
  const said = text => voiceParts(text).map(speechText).join(" / ");
  for (const [text, words] of [
    ["Call 555-0142 now. Or 212-555-0142.", "Call 5 5 5, 0 1 4 2 now. / Or 2 1 2, 5 5 5, 0 1 4 2."],
    ["Ring (212) 555-0142 or 1-800-555-0142.", "Ring 2 1 2, 5 5 5, 0 1 4 2 or 1, 8 0 0, 5 5 5, 0 1 4 2."],
    ["We met on Dec. 31st, 1999. See you Jan 5.", "We met on December 31st, 1999. / See you January 5."],
    ["The party is on 12/03/2026.", "The party is on 12, 3, 2026."],
    ["It is approx. 5 km from 48 St. James St. in Boston.", "It is approximately 5 km from 48 Saint James Street in Boston."],
    ["The box weighs 3 lbs. and is 10 in. wide.", "The box weighs 3 pounds and is 10 inches wide."],
    ["Add 1 lb. of flour. It is 5 in. The rest is not.", "Add 1 pound of flour. / It is 5 inches. / The rest is not."],
    ["I live at 12 Elm St.", "I live at 12 Elm Street."],
  ]) assert.equal(said(text), words, text);
  // The script on the page keeps what was typed.
  assert.deepEqual(voiceParts("Call 555-0142."), ["Call 555-0142."]);
});

test("ranges, fractions and names that only look like short forms are left alone", () => {
  for (const text of ["It takes 3-5 days.", "The 2020-2024 plan.", "About 500-1000 people came.", "It cost $500-1000.", "Call 500-1000 people.",
    "From 476-1453 nothing moved.", "Part 123-4567-89.", "Add 1/2 cup, open 24/7.", "Take 45/50/60.", "We rest in Dec. and Jan. here.", "Dec. 5:30 is late.",
    "We climbed Mount St. Helens.", "He checked in. Then he left.", "It fell in May 1999.", "Mark 5 boxes.", "Room 204 at 3:45 p.m."])
    assert.equal(voiceParts(text).map(speechText).join(" "), text);
});
