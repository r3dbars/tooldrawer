// Clean Contacts' duplicate rules, shared with the quality benchmark (scripts/bench) so it
// scores the suggestions the panel makes. Pure, no imports.

// Letters and digits only, lowercased: how names and merchants are compared.
export const simple = (s) => (s || "").toLowerCase().replace(/[^\p{L}\d]/gu, "");
// Equal, or one letter added, dropped or changed in a name of five letters or more.
function near(a, b) {
  if (a === b) return !!a;
  if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
  if (a.length < b.length) return near(b, a);
  let i = 0;
  while (a[i] === b[i]) i++;
  return a.slice(i + 1) === b.slice(i + (a.length === b.length ? 1 : 0));
}

// The columns to compare: first and last name together when both exist (a shared first name
// alone is a poor reason to suggest a merge), else one name, company or organization column,
// and an email column. -1 when missing.
export function contactColumns(headers) {
  const first = headers.findIndex((h) => /first.?name|given.?name/i.test(h));
  const last = headers.findIndex((h) => /last.?name|surname|family.?name/i.test(h));
  const name =
    first >= 0 && last >= 0
      ? [first, last]
      : headers.findIndex((h) => /^(full.?name|name|company|organization)$/i.test(h.trim()));
  return { name, email: headers.findIndex((h) => /e.?mail/i.test(h)) };
}

// The next pair of rows to suggest as one contact, [i, j], or undefined. skipped maps a row to
// the rows the person chose to keep separate from it.
export function duplicate(rows, name, email, skipped = new Map()) {
  const keys = rows.map((r) => [
    simple(Array.isArray(name) ? name.map((k) => r[k]).join(" ") : r[name]),
    r[email]?.trim().toLowerCase(),
  ]);
  for (let i = 0; i < keys.length; i++)
    for (let j = i + 1; j < keys.length; j++) {
      if (skipped.get(rows[i])?.has(rows[j])) continue;
      const [a, m] = keys[i],
        [b, n] = keys[j];
      if ((m && m === n) || near(a, b)) return [i, j];
    }
}
