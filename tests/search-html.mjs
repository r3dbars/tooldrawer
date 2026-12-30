// Parse a batch of offline Worker responses in one Bun process. Use the HTML
// parser already required by build:ui. No browser, scripts, network or CSS layout.
// After npm run build:ui, tests/search-page-audit.test.mjs starts this with bun and
// pipes in a JSON list of pages. It prints what a reader can see on each.
import { readArgs } from "../scripts/args.mjs";

const entities = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " };
const decode = text => text.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, key) => entities[key]);

function readPage(html) {
  // Remove whole subtrees first. A hidden ancestor, template or script must
  // never supply an answer, a step, a heading or a working link.
  const visible = new globalThis.HTMLRewriter()
    .on('[hidden], [aria-hidden="true"], template, noscript, style, svg', { element(e) { e.remove(); } })
    .on("[style]", { element(e) {
      if (/(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(e.getAttribute("style"))) e.remove();
    } })
    .on("script", { element(e) { e.setInnerContent(""); } })
    .transform(html);

  const fields = {};
  const reader = new globalThis.HTMLRewriter();
  function collect(name, selector, attribute) {
    const values = fields[name] = [];
    reader.on(selector, {
      element(e) { values.push(attribute ? e.getAttribute(attribute) ?? "" : ""); },
      text(chunk) { if (!attribute) values[values.length - 1] += chunk.text; },
    });
  }
  collect("titles", "head title");
  collect("descriptions", 'head meta[name="description"]', "content");
  collect("canonical", 'head link[rel="canonical"]', "href");
  collect("alternate", 'head link[type="text/markdown"]', "href");
  collect("links", "a[href]", "href");
  collect("headings", "h1");
  collect("panel", "main[data-panel]", "data-panel");
  collect("modules", 'script[type="module"][src]', "src");
  collect("intro", "#search-hero p, #tool-guide p");
  collect("steps", "#search-first ol li, #search-page ol li, #tool-guide ol li");
  collect("bullets", "#search-page ul li");
  collect("commands", "#search-first pre code, #search-page pre code");
  collect("sections", "#search-first h2, #search-page h2, #tool-guide h2");
  collect("questions", "#search-page h3, #tool-guide h3");
  collect("paragraphs", "#search-page p, #tool-guide p");
  collect("labels", "#search-page dt, #tool-guide dt");
  collect("facts", "#search-page dd, #tool-guide dd");
  reader.transform(visible);
  for (const key of Object.keys(fields)) fields[key] = fields[key].map(value => decode(value).replace(/\s+/g, " ").trim());

  // Keep JSON encoded as authored. HTML entity decoding here could conceal
  // differences between the search engine's answer and the reader's answer.
  const raw = new globalThis.HTMLRewriter();
  for (const [name, selector] of [["schema", 'script[type="application/ld+json"]'], ["seed", "script#td-tool-data"]]) {
    const values = fields[name] = [];
    raw.on(selector, {
      element() { values.push(""); },
      text(chunk) { values[values.length - 1] += chunk.text; },
    });
  }
  fields.robots = [];
  raw.on("meta[name]", { element(e) {
    if (/^(robots|.*bot.*)$/i.test(e.getAttribute("name"))) fields.robots.push(e.getAttribute("content"));
  } });
  raw.transform(html);
  return fields;
}

readArgs(null, import.meta);
console.log(JSON.stringify((await Bun.stdin.json()).map(readPage)));
