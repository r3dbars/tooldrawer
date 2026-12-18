import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";
import { iconLinks, shareImage } from "../src/brand.js";
import { guides, escapeHtml, pageData, renderGuide } from "../src/guides.js";
import { workflowGuides } from "../src/workflow-guides.js";
import { workflows } from "../src/tools/workflow-list.js";
import { hero, navigation, shortcuts, welcome } from "../src/worker/showcase.js";
import {
  injectAppRouteMeta,
  renderDocsPage,
  renderSupportPage,
  renderProPage,
  renderPrivacyPage,
  renderTermsPage,
} from "../src/worker/pages.js";

// html.generated.js is a git-ignored UI build. Stub only when absent so this test
// passes both before and after `npm run build:ui`.
const workerDir = new URL("../src/worker/", import.meta.url);
const generatedUrl = new URL("html.generated.js", workerDir);
const hasGenerated = existsSync(generatedUrl);
if (!hasGenerated) {
  registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "./html.generated.js" && context.parentURL?.startsWith(workerDir.href)) {
        return { url: generatedUrl.href, shortCircuit: true };
      }
      return next(specifier, context);
    },
    load(url, context, next) {
      if (url !== generatedUrl.href) return next(url, context);
      return {
        format: "module",
        source: `export const STORY_HTML = "<section id=\\"story\\"></section>";\nexport const HOME_VERSION = "stub";\nexport const STANDALONE_HTML = "";\n`,
        shortCircuit: true,
      };
    },
  });
}

const { renderLandingPage } = await import("../src/worker/landing.js");
const STANDALONE_HTML = hasGenerated ? (await import("../src/worker/html.generated.js")).STANDALONE_HTML : "";

const LIVE_TOOLS = TOOLS_CATALOG.filter((t) => t.status === "live");
const SYNTH_STANDALONE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>ToolDrawer</title>
<meta name="description" content="placeholder">
<link rel="icon" href="/favicon.png">
</head>
<body>
<nav class="topbar" id="topbar" aria-label="ToolDrawer" hidden></nav>
<div class="intro" id="intro" hidden><h1></h1><p></p></div>
<!--TOOL_GUIDE-->
</body>
</html>`;

test("renderLandingPage preserves origin normalization, JSON-LD, showcase markup, and bounded cache", () => {
  const canonical = renderLandingPage("https://tooldrawer.app");
  assert.equal(renderLandingPage("https://tooldrawer.app"), canonical);
  assert.equal(renderLandingPage("https://TOOLDRAWER.APP:443/some/path?x=1"), canonical);
  assert.equal(renderLandingPage(""), canonical);
  assert.equal(renderLandingPage(undefined), canonical);
  assert.equal(renderLandingPage(null), canonical);
  assert.equal(renderLandingPage("not-a-url"), canonical);
  assert.equal(renderLandingPage("ftp://example.com"), canonical);
  assert.equal(renderLandingPage("javascript:alert(1)"), canonical);
  assert.equal(renderLandingPage("https://a.0x1"), canonical);
  assert.equal(renderLandingPage("https://example.com:99999"), canonical);
  assert.ok(renderLandingPage("https://xn--bcher-kva.example").includes('<link rel="canonical" href="https://xn--bcher-kva.example/">'));

  assert.ok(canonical.includes(navigation));
  assert.ok(canonical.includes(hero));
  assert.ok(canonical.includes(welcome));
  assert.ok(canonical.includes(shortcuts));
  assert.ok(canonical.includes('<link rel="canonical" href="https://tooldrawer.app/">'));
  assert.ok(canonical.includes(`<meta property="og:image" content="https://tooldrawer.app${shareImage}">`));

  // Exercise cache beyond the 16-origin cap and verify multi-origin fidelity.
  for (let i = 0; i < 24; i++) {
    const origin = `https://origin-${i}.example.test`;
    const html = renderLandingPage(origin);
    assert.ok(html.includes(`<link rel="canonical" href="${origin}/">`));
    assert.ok(html.includes(`<meta property="og:url" content="${origin}/">`));
    assert.ok(html.includes(`<meta property="og:image" content="${origin}${shareImage}">`));
    const ldMatch = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    assert.ok(ldMatch);
    const ld = JSON.parse(ldMatch[1]);
    assert.equal(ld["@graph"][0]["@id"], `${origin}/#website`);
    assert.deepEqual(ld["@graph"][1].itemListElement.map(t => [t.url, t.name]), [
      [origin + "/voice", "Text to Speech"], [origin + "/transcribe", "Speech to Text"],
      [origin + "/cutout", "Background Remover"], [origin + "/clean-audio", "Audio Enhancer"],
      [origin + "/upscale", "Image Upscaler"], [origin + "/youtube", "YouTube Transcript"],
    ]);
  }
  assert.equal(renderLandingPage("https://tooldrawer.app"), canonical);

  const local = renderLandingPage("http://localhost:8787/foo");
  assert.ok(local.includes('<link rel="canonical" href="http://localhost:8787/">'));
  assert.equal(renderLandingPage("http://localhost:8787"), local);
});

test("info page renderers preserve escaping, active nav, and bounded origin caching", () => {
  const special = `https://a&b"c<d>e'f\u2014g.example`;
  const escapedSpecial = "https://a&amp;b&quot;c&lt;d&gt;e&#39;f - g.example";

  const cases = [
    ["docs", "/docs", renderDocsPage, true],
    ["support", "/support", renderSupportPage, false],
    ["pro", "/pro", renderProPage, false],
    ["privacy", "/privacy", renderPrivacyPage, true],
    ["terms", "/terms", renderTermsPage, true],
  ];

  for (const [name, pathname, fn, hasActive] of cases) {
    const html = fn("https://tooldrawer.app");
    assert.equal(fn("https://tooldrawer.app"), html, `${name} warm cache`);
    assert.ok(html.includes(`<link rel="canonical" href="https://tooldrawer.app${pathname}">`));
    assert.ok(html.includes(`<meta property="og:image" content="https://tooldrawer.app${shareImage}">`));
    if (hasActive) {
      assert.ok(html.includes(`<a href="${pathname}" aria-current="page">`), `${name} active nav`);
    } else {
      assert.ok(!html.includes('aria-current="page"'), `${name} no active nav`);
    }

    const specialHtml = fn(special);
    assert.ok(specialHtml.includes(`<link rel="canonical" href="${escapedSpecial}${pathname}">`), `${name} special escape`);
    assert.ok(specialHtml.includes(`<meta property="og:image" content="${escapedSpecial}${shareImage}">`), `${name} special og:image`);
    assert.ok(!specialHtml.includes("\u2014"), `${name} em-dash replaced in escaped values`);

    // Exact null/undefined canonical behavior parity.
    const undefHtml = fn(undefined);
    assert.ok(undefHtml.includes(`<link rel="canonical" href="undefined${pathname}">`), `${name} undefined canonical`);
    assert.ok(undefHtml.includes(`<meta property="og:image" content="${shareImage}">`), `${name} undefined og:image`);

    // Roll over bounded 16-origin cache.
    for (let i = 0; i < 22; i++) {
      const origin = `https://${name}-${i}.example.test`;
      const out = fn(origin);
      assert.ok(out.includes(`<link rel="canonical" href="${origin}${pathname}">`));
    }
    assert.equal(fn("https://tooldrawer.app"), html, `${name} matches after eviction`);
  }

  const priv = renderPrivacyPage("https://staging.example");
  assert.equal((priv.match(/<code>https:\/\/staging\.example\/mcp<\/code>/g) || []).length, 2);

  const terms = renderTermsPage("https://staging.example");
  assert.ok(terms.includes("served from https://staging.example.</p>"));
});

test("injectAppRouteMeta handles all live tools, custom origins, and synthetic templates accurately", () => {
  const baseHtml = hasGenerated && STANDALONE_HTML ? STANDALONE_HTML : SYNTH_STANDALONE;
  const special = `https://a&b"c<d>e'f\u2014g.example`;

  for (const tool of LIVE_TOOLS) {
    const out = injectAppRouteMeta(baseHtml, tool.path, "https://tooldrawer.app");
    assert.equal(injectAppRouteMeta(baseHtml, tool.path, "https://tooldrawer.app"), out);
    assert.ok(out.includes(`<link rel="canonical" href="https://tooldrawer.app/${tool.id}">`));
    assert.ok(out.includes(`<body class="standalone">`));
    assert.ok(out.includes(iconLinks));
    assert.ok(out.includes(`<section id="tool-guide" data-tool="${tool.id}">`));
    assert.ok(out.includes(renderGuide(tool.id)));

    const ldMatch = out.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    assert.ok(ldMatch);
    const ld = JSON.parse(ldMatch[1]);
    assert.equal(ld["@id"], `https://tooldrawer.app/${tool.id}#app`);
    assert.equal(ld.isPartOf["@id"], "https://tooldrawer.app/#website");
  }

  // Special characters in origin: HTML escaped + JSON `<` escaped to \u003c (preserving `>` and `&`).
  const specialOut = injectAppRouteMeta(baseHtml, "/voice", special);
  assert.ok(specialOut.includes(`href="https://a&amp;b&quot;c&lt;d&gt;e&#39;f - g.example/voice"`));
  const specialLdRaw = specialOut.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1];
  assert.ok(!specialLdRaw.includes("<"));
  assert.ok(specialLdRaw.includes("\\u003c"));
  assert.equal(JSON.parse(specialLdRaw).url, `${special}/voice`);

  // Distinct synthetic HTML strings never collide in cache, including unusual layouts.
  const reversedHtml = `<div><!--TOOL_GUIDE--></div><title>A</title><meta name="description" content="B"><body>no h1</body>`;
  const conflictBeforeHead = `<body><title>X</title><meta name="description" content="Y"><h1></h1><p></p><!--TOOL_GUIDE--></body>`;
  const plainText = `no placeholders here`;

  const revOut = injectAppRouteMeta(reversedHtml, "/voice", "https://tooldrawer.app");
  assert.ok(revOut.includes('<body class="standalone">no h1</body>'));
  assert.ok(revOut.includes('<section id="tool-guide" data-tool="voice">'));
  assert.notEqual(revOut, injectAppRouteMeta(SYNTH_STANDALONE, "/voice", "https://tooldrawer.app"));

  const conflictOut = injectAppRouteMeta(conflictBeforeHead, "/transcribe", "https://tooldrawer.app");
  assert.ok(conflictOut.startsWith('<body class="standalone"><title>'));
  assert.ok(conflictOut.includes("<h1>Speech to Text</h1>"));

  assert.equal(injectAppRouteMeta(plainText, "/voice", "https://tooldrawer.app"), plainText);

  // Roll over template cache (>8 synthetic templates) and origin cache (>8 origins).
  for (let i = 0; i < 12; i++) {
    const customHtml = SYNTH_STANDALONE.replace("</html>", `<!--tpl-${i}--></html>`);
    const rendered = injectAppRouteMeta(customHtml, "/voice", `https://o-${i}.example.test`);
    assert.ok(rendered.includes(`<!--tpl-${i}-->`));
    assert.ok(rendered.includes(`https://o-${i}.example.test/voice`));
  }

  // Unknown pathname throws identically without polluting cache.
  assert.throws(() => injectAppRouteMeta(baseHtml, "/does-not-exist", "https://tooldrawer.app"), TypeError);
});

test("guides, workflowGuides, renderGuide, pageData, and escapeHtml preserve exact outputs", () => {
  assert.equal(escapeHtml("plain text"), "plain text");
  assert.equal(escapeHtml(`a & b <c> "d" 'e' \u2014`), `a &amp; b &lt;c&gt; &quot;d&quot; 'e' \u2014`);

  for (const wf of workflows) {
    assert.ok(Object.hasOwn(workflowGuides, wf.id), wf.id);
    assert.equal(guides[wf.id], workflowGuides[wf.id]);
  }

  for (const id of Object.keys(guides)) {
    const html1 = renderGuide(id);
    const html2 = renderGuide(id);
    assert.equal(html1, html2);
    assert.ok(html1.startsWith("<h2>"));
    assert.ok(html1.includes('<nav aria-label="Related tools">'));

    const d1 = pageData(id, "https://tooldrawer.app");
    const d2 = pageData(id, "https://tooldrawer.app");
    assert.deepEqual(d1, d2);
    assert.equal(d1.url, `https://tooldrawer.app/${id}`);
    assert.equal(d1.image, `https://tooldrawer.app/art/${id}.webp`);
    assert.equal(d1.schema["@id"], `https://tooldrawer.app/${id}#app`);
    assert.equal(d1.schema.isPartOf["@id"], "https://tooldrawer.app/#website");
  }

  // Roll over pageData origin cache (>8 origins).
  for (let i = 0; i < 12; i++) {
    const origin = `https://pd-${i}.example.test`;
    const d = pageData("voice", origin);
    assert.equal(d.url, `${origin}/voice`);
  }

  assert.throws(() => pageData("unknown-tool-id", "https://tooldrawer.app"), TypeError);
  assert.throws(() => renderGuide("unknown-tool-id"), TypeError);
});
