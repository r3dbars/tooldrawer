import test from "node:test";
import assert from "node:assert/strict";
import { mask, maskedLines } from "../src/tools/formats.js";

test("a long unbroken OCR token without @ stays intact and later private fields are masked", () => {
  const token = "OCR_7X.-".repeat(8192);
  const lines = [token, "PATIENT # Ada Example", "ID 123-45-6789", "Card 4111 1111 1111 1111", "Total $42"].map(
    (text) => ({ text }),
  );
  assert.equal(
    mask(lines.map((line) => line.text).join("\n")),
    `${token}\n[redacted]\nID [redacted]\nCard [redacted]\nTotal $42`,
  );
  assert.deepEqual(maskedLines(lines), lines.slice(1, 4));
});

test("a long OCR page still masks an email near the end and a phone number on the same line", () => {
  const page = "Item 7   Paper clips   $2.50\n".repeat(3000);
  const contact = "Email Ada.Smith+work @ EXAMPLE.CO.UK, call +1 312-555-0144";
  const lines = [...page.trimEnd().split("\n"), contact, "End"].map((text) => ({ text }));
  assert.equal(mask(page + contact), page + "Email [redacted], call [redacted]");
  assert.deepEqual(maskedLines(lines), [lines.at(-2)]);
});

test("an email wrapped around @ covers exactly the three OCR lines it touches", () => {
  const lines = ["Header", "  ada.smith  ", " @ ", " example.org ", "", "Footer"].map((text) => ({ text }));
  assert.equal(mask("Header\nada.smith\n@\nexample.org\n\nFooter"), "Header\n[redacted]\n\nFooter");
  assert.deepEqual(maskedLines(lines), lines.slice(1, 4));
});

test("a stray @ leaves non-emails intact and preserves the same wrapped phone masks as the fast path", () => {
  for (const header of ["Invoice 42", "Invoice 42 @ 10:00 / user@localhost"]) {
    const lines = [header, "Call +1 312-555-", "0144", "End"].map((text) => ({ text }));
    assert.equal(mask(`${header}\nCall +1 312-555-\n0144\nEnd`), `${header}\nCall [redacted]\nEnd`);
    assert.deepEqual(maskedLines(lines), lines.slice(1, 3));
  }
});

test("a phone mask keeps the space before it", () => {
  assert.equal(mask("Call 415-555-0186 or (415) 555-0186, not 4155550186."),
    "Call [redacted] or [redacted], not [redacted].");
  assert.equal(mask("Call +1 312-555-0144 now"), "Call [redacted] now");
});

test("invoice recipient labels are masked while ordinary delivery directions survive", () => {
  const lines = ["Ship to: Rowan Pell", "BILL TO # Jay Sample", "Ship to the main gate", "Total $35"];
  assert.equal(mask(lines.join("\n")), "[redacted]\n[redacted]\nShip to the main gate\nTotal $35");
  const boxes = lines.map(text => ({ text }));
  assert.deepEqual(maskedLines(boxes), boxes.slice(0, 2));
});
