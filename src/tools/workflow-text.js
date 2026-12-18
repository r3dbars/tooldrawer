import { el, editor, button, line, select } from "./controls.js";
import { parseCSV } from "./workflow-tables.js";
import { field, note, check, report, ordered } from "./workflow-kit.js";
import { mask, maskPattern } from "./formats.js";
import { readPDF, raster, png } from "./local-vision.js";
import { infer } from "./inference.js";
import { groupNotes, groupedText, noteLines } from "./notes.js";
import { narrate } from "./sound.js";
import { control, reportError } from "../ui/metrics.js";
import { editShape } from "../telemetry/vocab.js";

// One control event per editing session: the length change between focus and the
// committed change (blur). Never the words themselves.
export function trackEdits(area, id, data) {
  let before = area.value;
  area.addEventListener("focus", () => (before = area.value));
  area.addEventListener("change", () => {
    try {
      control(id, { ...data?.(), ...editShape(before, area.value) });
      before = area.value;
    } catch {}
  });
  return area;
}

export function substitute(text, names) {
  const map = new Map();
  let number = 1;
  // Aliases already in the text, found in one pass rather than one search each.
  const taken = new Set(text.match(/\[Private \d+\]/g));
  const terms = [...new Set(names.map((s) => s.trim()).filter(Boolean))].sort((a, b) => b.length - a.length);
  const esc = (s) => s.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
  const contacts = maskPattern(text).source;
  const pattern = new RegExp([contacts, ...terms.map(esc)].join("|"), "gi");
  const copy = text.replace(pattern, (match) => {
    const key = match.toLowerCase();
    if (!map.has(key)) {
      while (taken.has("[Private " + number + "]")) number++;
      map.set(key, { alias: "[Private " + number + "]", match });
      number++;
    }
    return map.get(key).alias;
  });
  return { copy, changes: [...map.values()] };
}
async function privateCopy(ctx, pages) {
  const text = pages.map((p) => p.text).join("\n\n");
  const detected = await infer(
    ctx,
    "private-copy",
    pages.map((p) => p.text),
  ).catch((e) => {
    ctx.signal.throwIfAborted();
    // The person sees "Name detection unavailable"; keep the original reason.
    reportError("model_infer", e, { tool: ctx.tool.id });
    return null;
  });
  ctx.measure?.("private_copy_names", new Set(detected?.flat()).size, detected === null ? 1 : 0);
  const tool = ctx.tool.id;
  const names = trackEdits(
    editor([...new Set(detected?.flat())].join("\n"), "Names to hide, one per line"),
    "text_tools.private_names_edit",
    () => ({ tool }),
  );
  const results = el("div", "wf-list");
  names.oninput = () => results.replaceChildren();
  function review() {
    const { copy, changes } = substitute(text, names.value.split("\n"));
    if (!changes.length) {
      results.replaceChildren(note("No replacements yet. Add a name above."));
      return 0;
    }
    const key = el("details");
    key.append(el("summary", "", changes.length + (changes.length === 1 ? " replacement" : " replacements") + " · kept here"));
    for (const m of changes) key.append(el("p", "", m.alias + " = " + m.match));
    const reply = trackEdits(editor("", "Paste the rewritten reply here"), "text_tools.private_reply_edit", () => ({ tool }));
    const restore = button("Restore names locally", () => {
      const lookup = new Map(changes.map((m) => [m.alias, m.match]));
      let count = 0;
      reply.value = reply.value.replace(/\[Private \d+\]/g, (m) => (lookup.has(m) && count++, lookup.get(m) || m));
      control("text_tools.private_restore", { tool, count, chars: reply.value.length });
    });
    results.replaceChildren(key, report(ctx, copy, true), reply, line(restore));
    return changes.length;
  }
  ctx.show(
    note(
      detected === null
        ? "Name detection unavailable. Enter the names to replace manually."
        : "Check the suggested names and add any the detector missed. Email and phone masking runs automatically.",
    ),
    names,
    line(button("Review replacements", () => control("text_tools.private_review", { tool, count: review() }), true)),
    results,
  );
  review();
}

export function compareLines(pages, items, suggestions) {
  // Split and lowercase each page once rather than once per item.
  const split = pages.map((p) => p.text.split(/\n/).map((l) => [l, l.toLowerCase()]));
  return items
    .map((term) => {
      const tokens = term.toLowerCase().split(/\s+/);
      return [
        term,
        ...pages.map((p, k) => {
          const lines = split[k]
            .filter(([, l]) => tokens.every((t) => l.includes(t)))
            .map(([l]) => l);
          const suggested = suggestions?.get(term)?.get(p);
          if (!lines.length && suggested) return p.name + " — Possible match · " + suggested;
          return (
            p.name +
            " — " +
            (lines.length
              ? lines
                  .map((l) => {
                    const status = /\b(exclud\w*|not included|not covered|by owner|omit\w*|extra)\b/i.test(l)
                      ? "Excluded or extra"
                      : /(?:\d|included|covered)/i.test(l)
                        ? "Listed"
                        : "Unclear";
                    return status + " · " + l.trim();
                  })
                  .join("\n")
              : "Unclear")
          );
        }),
      ].join("\n");
    })
    .join("\n\n");
}
const unclear = (text) => (text.match(/ — Unclear$/gm) || []).length;
function estimates(ctx, pages) {
  const defaults = pages
    .flatMap((p) => p.text.split("\n"))
    .filter((l) => /[$€£\d]|includ|exclud/i.test(l))
    .map((l) =>
      l
        .split(/[-:$€£\d]| (?:not |exclud|includ|extra)/i)[0]
        .trim()
        .toLowerCase(),
    )
    .filter(Boolean);
  const tool = ctx.tool.id;
  const terms = trackEdits(
    editor([...new Set(defaults)].slice(0, 24).join("\n"), "Items to compare, one per line"),
    "text_tools.estimate_items_edit",
    () => ({ tool }),
  );
  const result = el("div");
  const itemCount = () => terms.value.split("\n").filter((t) => t.trim()).length;
  function compare() {
    const items = terms.value
      .split("\n")
      .map((t) => t.trim())
      .filter(Boolean);
    if (!items.length) return result.replaceChildren();
    const text = compareLines(pages, items);
    ctx.measure?.("estimate_lines", items.length * pages.length, unclear(text));
    result.replaceChildren(report(ctx, text));
  }
  const related = button("Related wording", () => {
    control("text_tools.estimate_related", { tool, count: itemCount() });
    return ctx.run(async (job) => {
      const items = terms.value
        .split("\n")
        .map((t) => t.trim())
        .filter(Boolean);
      const lines = pages
        .flatMap((p) => p.text.split("\n").map((text) => ({ p, text: text.trim() })))
        .filter((l) => l.text);
      if (!items.length || items.length + lines.length > 320)
        throw Object.assign(Error("Enter some items and keep the comparison below 320 lines."), {
          code: items.length ? "too_large" : "empty_input",
        });
      const vectors = await infer(job, "cluster", [...items, ...lines.map((l) => l.text)]);
      job.signal.throwIfAborted();
      const matches = new Map();
      items.forEach((term, i) => {
        const byPage = new Map(),
          scores = new Map();
        lines.forEach(({ p, text }, j) => {
          const score = vectors[i].reduce((sum, v, k) => sum + v * vectors[items.length + j][k], 0);
          if (score > (scores.get(p) ?? 0.56)) {
            scores.set(p, score);
            byPage.set(p, text);
          }
        });
        matches.set(term, byPage);
      });
      const text = compareLines(pages, items, matches);
      job.measure?.("estimate_related", items.length * pages.length, unclear(text));
      result.replaceChildren(report(ctx, text));
    });
  });
  terms.oninput = () => result.replaceChildren();
  ctx.show(
    note("Check each line and its units. A missing price is unknown. Use one item per line."),
    terms,
    line(
      button(
        "Compare items",
        () => {
          control("text_tools.estimate_compare", { tool, count: itemCount() });
          compare();
        },
        true,
      ),
      related,
    ),
    result,
  );
  compare();
}

function assemble(ctx, pages) {
  const ticket = ctx.tool.id === "support-ticket";
  const tool = ctx.tool.id;
  // Index is the section's original position, so it stays the same after reordering.
  pages.forEach((p, index) => {
    p.keep = true;
    p.area = trackEdits(editor(ticket ? mask(p.text) : p.text, p.name), "text_tools.section_edit", () => ({ tool, index }));
  });
  const position = new Map(pages.map((p, i) => [p, i]));
  const result = el("div");
  const list = ordered(pages, (p) => [
    check("Include", (v) => {
      p.keep = v;
      control("text_tools.section_include", { tool, on: v, index: position.get(p) });
    }, p.keep),
    p.area,
  ]);
  list.oninput = list.onclick = () => result.replaceChildren();
  const go = button(
    ticket ? "Build report" : "Set up chapters",
    () => {
      const chosen = pages.filter((p) => p.keep && p.area.value.trim());
      control(ticket ? "text_tools.ticket_build" : "text_tools.queue_chapters", {
        tool,
        count: chosen.length,
        chars: chosen.reduce((n, p) => n + p.area.value.length, 0),
      });
      if (!chosen.length) return result.replaceChildren(note("Include at least one nonempty section."));
      const empty = pages.filter((p) => p.keep && !p.area.value.trim()).length;
      if (!ticket) ctx.measure?.("queue_sections", chosen.length, empty);
      if (!ticket)
        return narrate(ctx, chosen.map((p, i) => "Chapter " + (i + 1) + ".\n" + p.area.value).join("\n\n"));
      const steps = chosen.map((p, i) => i + 1 + ". " + p.area.value);
      const errors = steps
        .join("\n")
        .split("\n")
        .filter((s) => /error|fail|exception|denied|timeout/i.test(s));
      ctx.measure?.("ticket_steps", chosen.length, errors.length ? 0 : 1);
      result.replaceChildren(
        report(
          ctx,
          "Steps to reproduce\n" + steps.join("\n\n") + "\n\nObserved\n" + errors.join("\n") + "\n\nExpected\n",
          true,
        ),
      );
    },
    true,
  );
  ctx.show(
    note(
      ticket
        ? "Replace screen text with steps. Check suggested masks and add the expected behavior."
        : "Trim each section before narration. Up to 30,000 characters.",
    ),
    list,
    line(go),
    result,
  );
}
export async function feedback(ctx, file) {
  if (file.size > 2_000_000)
    throw Object.assign(Error("Choose a smaller survey. You can group up to 120 replies at a time."), { code: "too_large" });
  const text = await file.text();
  if (!/\.csv$/i.test(file.name) && file.type !== "text/csv") {
    const notes = noteLines(text);
    const positions = text.split(/\r\n?|\n/).flatMap((row, i) => row.trim() ? [i + 1] : []);
    return groupFeedback(ctx, notes, positions);
  }
  const rows = [];
  const [fields, ...records] = parseCSV(text, rows);
  const column = select("Response column", fields.map((name, i) => [i, name.trim() || "Column " + (i + 1)]));
  const suggested = fields.findIndex(name => /comment|feedback|response|reply|answer|review/i.test(name));
  if (suggested >= 0) column.selectedIndex = suggested;
  const count = note("");
  count.role = "status";
  let replies, positions;
  const group = button("Group responses", () => {
    control("text_tools.feedback_group", { tool: ctx.tool.id, count: replies.length });
    return ctx.run(job => groupFeedback(job, noteLines(replies.join("\n")), positions));
  }, true);
  column.onchange = () => {
    replies = [];
    positions = [];
    records.forEach((record, i) => {
      const reply = record[column.selectedIndex].replace(/[\r\n]+/g, " ").trim();
      if (!reply) return;
      replies.push(reply);
      positions.push(rows[i + 1]);
    });
    group.disabled = replies.length < 2 || replies.length > 120;
    count.textContent = group.disabled ? "Choose a column with 2 to 120 replies." :
      replies.length + " replies. Only this column will be grouped.";
  };
  column.onchange();
  // Registered after onchange so the count is the new column's. Only a person's change dispatches it.
  column.addEventListener("change", () =>
    control("text_tools.feedback_column", { tool: ctx.tool.id, index: column.selectedIndex, count: replies.length }));
  ctx.show(el("strong", "", "Which column has the replies?"), column, count, group);
}

async function groupFeedback(ctx, notes, positions) {
  const groups = groupNotes(await infer(ctx, "cluster", notes));
  ctx.measure?.("feedback_themes", notes.length, groups.filter((g) => g.length === 1).length);
  const out = el("div"),
    list = el("div", "wf-list");
  const enabled = notes.map(() => true);
  const tool = ctx.tool.id;
  const labels = groups.map((g, i) => {
    const title = trackEdits(
      field("Theme " + (i + 1), groupedText(notes, [g]).split("\n")[0].slice(2)),
      "text_tools.feedback_theme_edit",
      () => ({ tool, index: i }),
    );
    const card = el("section", "wf-card");
    const quotes = el("details", "wf-quotes");
    quotes.open = notes.length <= 8;
    const summary = el("summary");
    const update = () => {
      summary.textContent = g.filter(j => enabled[j]).length + " of " + g.length +
        (g.length === 1 ? " quote included" : " quotes included");
    };
    update();
    quotes.append(summary, ...g.map(j => check("Row " + positions[j] + " · " + notes[j], on => {
      enabled[j] = on;
      control("text_tools.feedback_quote", { tool, on, index: i });
      update();
    }, true)));
    card.append(title, quotes);
    list.append(card);
    return title;
  });
  function refresh() {
    const merged = new Map();
    groups.forEach((group, i) => {
      const name = labels[i].value.trim() || "Theme " + (i + 1);
      merged.set(name, [...(merged.get(name) || []), ...group]);
    });
    const text = [...merged]
      .map(([title, rows]) => {
        const quotes = rows.filter((j) => enabled[j]);
        return quotes.length
          ? [
              title + " · " + rows.length + (rows.length === 1 ? " response" : " responses"),
              ...quotes.map((j) => "Row " + positions[j] + " · " + notes[j]),
            ].join("\n")
          : "";
      })
      .filter(Boolean)
      .join("\n\n");
    out.replaceChildren(...(text ? [report(ctx, text)] : []));
  }
  list.onchange = refresh;
  list.oninput = () => out.replaceChildren();
  ctx.show(
    note("Give themes the same name to combine them. Uncheck a quote to leave it out of the report. The response count stays the same."),
    list,
    out,
  );
  refresh();
}
function search(ctx, pages) {
  const tool = ctx.tool.id;
  const query = trackEdits(field("Search for words or ask a question"), "text_tools.search_query_edit", () => ({ tool })),
    list = el("div", "wf-list"),
    out = el("div");
  // Overlap adjacent chunks so a match across a boundary remains quotable.
  // Lowercase each passage once, not on every search.
  const passages = [],
    lower = [];
  for (const p of pages) {
    for (let i = 0; i < p.text.length; i += 540) {
      const text = p.text.slice(i, i + 640).trim();
      if (text) {
        passages.push({ ...p, text });
        lower.push(text.toLowerCase());
      }
      if (i + 640 >= p.text.length) break;
    }
  }
  let vectors;
  const find = async (job, semantic) => {
    const q = query.value.toLowerCase().trim();
    if (!q) throw Error("Enter a search phrase.");
    const terms =
      q
        .match(/[\p{L}\d]+/gu)
        ?.filter(
          (w) =>
            !["which", "of", "these", "is", "what", "the", "in", "and", "to", "a", "my", "does", "where"].includes(
              w,
            ),
        ) || [];
    let target;
    if (semantic) {
      if (passages.length > 250)
        throw Error("Use exact search or select fewer than 250 passages for related wording.");
      vectors ??= await infer(
        job,
        "cluster",
        passages.map((p) => p.text),
      );
      [target] = await infer(job, "cluster", [q]);
    }
    const ranked = passages
      .map((p, i) => {
        const s = lower[i];
        const score = semantic
          ? vectors[i].reduce((sum, v, j) => sum + v * target[j], 0)
          : s.includes(q)
            ? 2
            : terms.filter((t) => s.includes(t)).length / Math.max(terms.length, 1);
        return { ...p, score };
      })
      .filter((p) => p.score >= (semantic ? 0.35 : 0.4))
      .sort((a, b) => b.score - a.score)
      .slice(0, 25);
    job.measure?.(semantic ? "search_related" : "search_words", passages.length, ranked.length ? 0 : 1);
    const selection = new Map();
    list.replaceChildren(
      note(
        ranked.length
          ? "Read each match in context. Select passages for your reply."
          : "No close match. Try another phrase.",
      ),
    );
    out.replaceChildren();
    for (const [index, hit] of ranked.entries()) {
      const card = el("section", "wf-card");
      if (hit.preview) {
        const image = el("img", "wf-preview");
        image.src = hit.preview;
        image.alt = hit.name;
        card.append(image);
      }
      if (hit.pageFile) {
        const open = button("View source page", () => {
          control("text_tools.search_view_page", { tool, index });
          return ctx.run(async (child) => {
            await readPDF(hit.pageFile, child, async (page, i) => {
              if (i !== hit.pageIndex) return;
              const image = el("img", "wf-preview");
              image.src = child.url(await png(await raster(page, true), true));
              image.alt = hit.name;
              open.replaceWith(image);
            });
          });
        });
        card.append(open);
      }
      const label = hit.name + "\n" + hit.text;
      card.append(
        check(label, (yes) => {
          if (yes) selection.set(hit, label);
          else selection.delete(hit);
          control("text_tools.search_select", { tool, on: yes, index, count: selection.size });
          out.replaceChildren(...(selection.size ? [report(ctx, [...selection.values()].join("\n\n"))] : []));
        }),
      );
      list.append(card);
    }
  };
  query.oninput = () => {
    list.replaceChildren();
    out.replaceChildren();
  };
  // Enter presses this button too, so one search is one event either way.
  const go = button("Search", () => {
    control("text_tools.search_words", { tool, count: passages.length, chars: query.value.length });
    return ctx.run((job) => find(job, false));
  }, true);
  query.onkeydown = (e) => {
    if (e.key === "Enter" && !e.isComposing) go.click();
  };
  ctx.show(
    note((pages.length === 1 ? "1 page" : pages.length + " pages") + " · Search the text or try related wording."),
    query,
    line(
      go,
      button("Related wording", () => {
        control("text_tools.search_related", { tool, count: passages.length, chars: query.value.length });
        return ctx.run((job) => find(job, true));
      }),
    ),
    list,
    out,
  );
}
export async function textWorkflow(ctx, pages) {
  if (!pages.some((p) => p.text.trim()))
    throw Object.assign(Error("No readable words. Try a clearer page."), { code: "empty_input" });
  switch (ctx.tool.id) {
    case "private-copy":
      return privateCopy(ctx, pages);
    case "compare-estimates":
      return estimates(ctx, pages);
    case "support-ticket":
    case "listening-queue":
      return assemble(ctx, pages);
    default:
      return search(ctx, pages);
  }
}
