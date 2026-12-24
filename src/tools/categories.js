// Shared category and fallback-match helpers for /tools and the tool switcher.
// Pure and dependency-free so both the Worker and browser surfaces share one source.

const CATEGORY_ORDER = ["all", "audio", "images", "video", "text", "documents"];

const CATEGORY_LABELS = Object.freeze({
  all: "All",
  audio: "Audio",
  images: "Images",
  video: "Video",
  text: "Text",
  documents: "Documents",
});

export function categoryId(raw) {
  return String(raw || "").trim().toLowerCase();
}

export function categoryLabel(id) {
  const key = categoryId(id);
  if (Object.hasOwn(CATEGORY_LABELS, key)) return CATEGORY_LABELS[key];
  return key.replace(/(^|[\s_-])(\w)/g, (_, sep, ch) => (sep ? " " : "") + ch.toUpperCase());
}

/** True when a tool belongs under a category chip (its primary category or a matching tag). */
export function toolMatchesCategory(tool, catId) {
  const key = categoryId(catId);
  if (!key || key === "all") return true;
  if (categoryId(tool.category) === key) return true;
  return Array.isArray(tool.tags) && tool.tags.includes(key);
}

/**
 * Derive useful categories present in `tools`, starting with All and keeping
 * known categories in a steady order while automatically surfacing new ones.
 */
export function categoriesFor(tools, matcher = toolMatchesCategory) {
  const seen = new Set();
  for (const tool of tools) {
    const id = categoryId(tool.category);
    if (id && id !== "all") seen.add(id);
  }
  const ordered = [
    ...CATEGORY_ORDER.filter((id) => id !== "all" && seen.has(id)),
    ...[...seen].filter((id) => !CATEGORY_ORDER.includes(id)).sort(),
  ];
  return ["all", ...ordered].map((id) => ({
    id,
    label: categoryLabel(id),
    count: id === "all" ? tools.length : tools.filter((t) => matcher(t, id)).length,
  }));
}

/**
 * Expand a clear ranked match list with any remaining tool in `pool` whose own
 * title contains every query word, keeping ranked matches strictly first.
 * Prevents broad title searches (like "speech") from collapsing sibling tools
 * whose title literally contains the typed word.
 */
export function expandTitleMatches(query, matched, pool) {
  const terms = String(query || "")
    .toLowerCase()
    .replace(/[\W_]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 2);
  if (!terms.length || !matched.length) return matched;
  const out = [...matched];
  const seen = new Set(matched);
  for (const tool of pool) {
    if (seen.has(tool)) continue;
    const title = [tool.name, tool.label].filter(Boolean).join(" ").toLowerCase();
    if (terms.every((w) => title.includes(w))) {
      out.push(tool);
      seen.add(tool);
    }
  }
  return out;
}

/**
 * Instant local fallback while the shared intent-ranking chunk loads (or offline).
 * Keeps plain title, job-tagline and category matching working with zero delay.
 */
export function quickMatch(query, tools) {
  const terms = String(query || "")
    .toLowerCase()
    .replace(/[\W_]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!terms.length) return { tools, matched: tools.length, message: "" };
  const scored = [];
  for (let i = 0; i < tools.length; i++) {
    const t = tools[i];
    const hay = [t.name, t.label, t.tagline, t.blurb, t.id, t.category].filter(Boolean).join(" ").toLowerCase();
    const title = [t.name, t.label, t.id].filter(Boolean).join(" ").toLowerCase();
    if (!terms.every((w) => hay.includes(w))) continue;
    const score = terms.reduce((s, w) => s + (title.includes(w) ? 3 : 1), 0);
    scored.push({ tool: t, score, index: i });
  }
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  const hits = scored.map((x) => x.tool);
  const rest = tools.filter((t) => !hits.includes(t));
  const message = hits.length || String(query).trim().length < 3 ? "" : "No clear match for this request.";
  return { tools: [...hits, ...rest], matched: hits.length, message };
}
