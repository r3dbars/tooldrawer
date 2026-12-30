// Regression tests for site script delivery, Brotli-11 wire savings,
// deploy-transition resilience under max-age=300 HTML, and cold/warm tool prefetch.
import test from "node:test";
import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, brotliDecompressSync, constants as zlibConstants } from "node:zlib";

const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const PUBLIC_DIR = path.join(ROOT, "public");
const HEADERS_PATH = path.join(ROOT, "public/_headers");
const GENERATED_PATH = path.join(ROOT, "src/worker/html.generated.js");
const HAS_GENERATED = existsSync(GENERATED_PATH);
const ORIGIN = "https://tooldrawer.app";

function parseHeaders(text) {
  const rules = [];
  let current = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (!raw.startsWith(" ") && !raw.startsWith("\t")) {
      current = { pattern: line, ops: [] };
      rules.push(current);
      continue;
    }
    if (!current) continue;
    if (line.startsWith("!")) {
      current.ops.push([line.slice(1).trim().toLowerCase(), null]);
      continue;
    }
    const colon = line.indexOf(":");
    if (colon !== -1) {
      current.ops.push([line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim()]);
    }
  }
  return rules;
}

function headersForStaticPath(rules, pathname) {
  const out = new Headers();
  for (const { pattern, ops } of rules) {
    const matched = pattern === pathname
      || (pattern.endsWith("*") && pathname.startsWith(pattern.slice(0, -1)));
    if (!matched) continue;
    for (const [k, v] of ops) {
      if (v === null) out.delete(k);
      else out.append(k, v);
    }
  }
  return out;
}

function fontUrl(name) {
  const bytes = readFileSync(path.join(PUBLIC_DIR, "fonts", name + ".woff2"));
  const version = createHash("sha256").update(bytes).digest("hex").slice(0, 12);
  return `/static/fonts/${name}-${version}.woff2`;
}

function checkFont(html, css, url) {
  const links = html.match(/<link [^>]*as="font"[^>]*>/g) ?? [];
  assert.equal(links.length, 1);
  const [link] = links;
  assert.match(link, /\srel="preload"/);
  assert.match(link, /\scrossorigin(?:="(?:anonymous)?")?(?=[\s>])/);
  assert.ok(link.includes(` href="${url}"`), link);
  assert.ok(css.includes(`url(${url})`), url);
}

test("static pages preload the same immutable Inter file as the shared stylesheet", () => {
  const css = readFileSync(path.join(PUBLIC_DIR, "page/page.css"), "utf8");
  for (const file of ["install.html", "local-models.html", "local-model-benchmarks.html"]) {
    checkFont(readFileSync(path.join(PUBLIC_DIR, file), "utf8"), css, fontUrl("inter"));
  }
});

test("public/_headers gives static bundles and chunks immutable caching and baseline security headers", () => {
  const rules = parseHeaders(readFileSync(HEADERS_PATH, "utf8"));
  for (const samplePath of ["/static/0123456789ab/guides/voice.json", "/chunk-abcdefgh.js"]) {
    const h = headersForStaticPath(rules, samplePath);
    assert.equal(h.get("cache-control"), "public, max-age=31536000, immutable", samplePath);
    assert.equal(h.get("cross-origin-resource-policy"), null, `${samplePath} stays same-origin by default`);
    assert.equal(h.get("x-content-type-options"), "nosniff", samplePath);
    assert.equal(h.get("referrer-policy"), "strict-origin-when-cross-origin", samplePath);
    assert.equal(h.get("strict-transport-security"), "max-age=31536000; includeSubDomains", samplePath);
    assert.equal(h.get("x-frame-options"), "SAMEORIGIN", samplePath);
    assert.match(h.get("permissions-policy") || "", /microphone=\(self\)/, samplePath);
    assert.equal(h.get("cross-origin-opener-policy"), "same-origin", samplePath);
  }
  // Cloudflare _headers appends across matching blocks unless unset with `! Header`.
  const speech = headersForStaticPath(rules, "/examples/speech/v1/af_heart-radio.mp3");
  assert.equal(speech.get("cache-control"), "public, max-age=31536000, immutable");
  // A chat card draws captions with the site's font, from the chat app's address.
  const font = headersForStaticPath(rules, "/fonts/inter.woff2");
  assert.equal(font.get("cache-control"), "public, max-age=31536000, immutable");
  assert.equal(font.get("access-control-allow-origin"), "*");
  assert.equal(font.get("cross-origin-resource-policy"), "cross-origin");
  for (const name of ["inter", "inter-display"]) {
    assert.deepEqual([...headersForStaticPath(rules, fontUrl(name))], [...font]);
  }
  const engine = headersForStaticPath(rules, "/voice-engine.html");
  assert.equal(engine.get("x-frame-options"), null);
  assert.equal(engine.get("cross-origin-opener-policy"), null);
  assert.equal(engine.get("x-content-type-options"), "nosniff");
});

test(
  "site pages serve versioned Worker scripts with Brotli-11 savings, warm 304s, deploy-transition fallback and intact SEO",
  { skip: !HAS_GENERATED && "run npm run build:ui first" },
  async () => {
    const { default: worker } = await import("../src/worker/index.js");
    const { DESIGN, STATIC_ASSETS } = await import("../src/worker/html.generated.js");
    const { publicAssets } = await import("./build-output.mjs");

    const rules = parseHeaders(readFileSync(HEADERS_PATH, "utf8"));
    const env = { ASSETS: publicAssets };
    const ctx = { waitUntil() {}, passThroughOnException() {} };
    const fetchWorker = (urlPath, headers = {}) =>
      worker.fetch(new Request(ORIGIN + urlPath, { headers }), env, ctx);

    for (const ver of [DESIGN.startVersion, DESIGN.tourVersion, DESIGN.plainVersion, DESIGN.infoVersion, DESIGN.pagesJsVersion]) {
      assert.match(ver || "", /^[0-9a-f]{12}$/);
    }

    // 1. Homepage uses Worker-routed ?v= URLs for start.js and tour.js (not raw /static/<ver>/*.js).
    const homeRes = await fetchWorker("/");
    assert.equal(homeRes.status, 200);
    assert.equal(homeRes.headers.get("cache-control"), "public, max-age=300");
    const homeTag = homeRes.headers.get("etag");
    assert.match(homeTag || "", /^W\/"[0-9a-f]{16}"$/);
    const homeWarm = await fetchWorker("/", { "if-none-match": homeTag });
    assert.equal(homeWarm.status, 304);
    assert.equal(await homeWarm.text(), "");
    const homeHtml = await homeRes.text();
    checkFont(homeHtml, homeHtml, fontUrl("inter-display"));
    for (const name of ["inter", "inter-display"]) {
      assert.deepEqual(readFileSync(path.join(PUBLIC_DIR, fontUrl(name))), readFileSync(path.join(PUBLIC_DIR, "fonts", name + ".woff2")));
    }
    assert.ok(homeHtml.includes(`<link rel="canonical" href="${ORIGIN}/">`));
    assert.ok(homeHtml.includes("<title>"));
    assert.ok(homeHtml.includes('<meta name="description"'));
    assert.ok(homeHtml.includes('<meta property="og:image"'));
    assert.ok(homeHtml.includes('<meta name="twitter:card"'));
    assert.ok(homeHtml.includes('<script type="application/ld+json">'));
    const startSrc = homeHtml.match(/<script\b[^>]*type="module"[^>]*\ssrc="([^"]+)"/)?.[1];
    const tourSrc = homeHtml.match(/id="tour"[^>]*data-module="([^"]+)"/)?.[1];
    assert.equal(startSrc, `/start.js?v=${DESIGN.startVersion}`);
    assert.ok(homeHtml.includes(`data-plain="/plain.js?v=${DESIGN.plainVersion}"`));
    assert.equal(tourSrc, `/tour.js?v=${DESIGN.tourVersion}`);
    assert.match(tourSrc, /\/tour\.js\?/, "must keep query format matched by tests/qa/start.spec.mjs");

    // 2. Directory and info pages cache HTML for 300s, preserve exact canonicals, and use versioned scripts.
    const infoPages = [
      ["/tools", "/tools"],
      ["/docs", "/docs"],
      ["/support", "/support"],
      ["/pro", "/pro"],
      ["/privacy", "/support"],
      ["/terms", "/support"],
    ];
    for (const [route, canonicalPath] of infoPages) {
      const res = await fetchWorker(route);
      assert.equal(res.status, 200, route);
      assert.equal(res.headers.get("cache-control"), "public, max-age=300", route);
      if (route === "/support") {
        const supportTag = res.headers.get("etag");
        assert.match(supportTag || "", /^W\/"[0-9a-f]{16}"$/, route);
        const warmSupport = await fetchWorker(route, { "if-none-match": supportTag });
        assert.equal(warmSupport.status, 304, `${route} warm 304`);
        assert.equal(await warmSupport.text(), "", `${route} warm 304 body`);
      }
      const html = await res.text();
      checkFont(html, html, fontUrl("inter"));
      assert.ok(html.includes(`<link rel="canonical" href="${ORIGIN}${canonicalPath}">`), `${route} canonical ${canonicalPath}`);
      assert.ok(html.includes("<title>"), `${route} title`);
      assert.ok(html.includes('<meta name="description"'), `${route} meta description`);
      assert.ok(html.includes('<meta property="og:image"'), `${route} og:image`);
      assert.ok(html.includes('<meta name="twitter:card"'), `${route} twitter:card`);
      const pagesSrc = html.match(/<script\b[^>]*type="module"[^>]*\ssrc="([^"]+)"/)?.[1];
      assert.equal(pagesSrc, route === "/tools" ? `/pages.js?v=${DESIGN.pagesJsVersion}` : `/info.js?v=${DESIGN.infoVersion}`, route);
    }

    // 3. Cold Brotli-11 delivery beats edge on-the-fly Brotli-4, warm ETag returns 304,
    //    and stale ?v= survives deploy transitions where old /static/<oldVer>/ is gone.
    const staleVer = "000000000000";
    const brChecked = new Set(["/start.js", "/tour.js", "/plain.js", "/info.js", "/pages.js", "/tools.js", "/tools.css"]);
    for (const route of ["/start.js", "/tour.js", "/plain.js", "/info.js", "/pages.js", "/tools.js", "/tools.css", "/guides.js"]) {
      const { version, file } = STATIC_ASSETS[route];
      const raw = readFileSync(path.join(PUBLIC_DIR, file));

      const cold = await fetchWorker(`${route}?v=${version}`, { "accept-encoding": "gzip, deflate, br" });
      assert.equal(cold.status, 200, route);
      assert.equal(cold.headers.get("content-encoding"), "br", route);
      assert.equal(cold.headers.get("x-content-type-options"), "nosniff", route);
      assert.equal(cold.headers.get("cache-control"), "public, max-age=31536000, immutable, no-transform", route);
      assert.equal(cold.headers.get("etag"), `"${version}"`, route);
      const br11 = Buffer.from(await cold.arrayBuffer());
      assert.deepEqual(brotliDecompressSync(br11), raw, `${route} br11 round-trip`);
      if (brChecked.has(route)) {
        const br4Size = brotliCompressSync(raw, {
          params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 },
        }).length;
        assert.ok(br11.length < br4Size, `${route} br11 (${br11.length}) should beat edge br4 (${br4Size})`);
      }

      // Verify site bundle import hygiene: start.js/pages.js use root-relative /chunk-* imports (no ./),
      // and tour.js stays self-contained with zero external module imports.
      if (route === "/start.js" || route === "/pages.js" || route === "/info.js") {
        const text = raw.toString("utf8");
        const relativeImports = [...text.matchAll(/(?:from|import\s*\(?)\s*["'](\.{1,2}\/[^"']+)["']/g)].map(m => m[1]);
        assert.deepEqual(relativeImports, [], `${route} must not emit relative module imports`);
        const chunkImports = [...new Set(
          [...text.matchAll(/(?:from|import\s*\(?)\s*["'](\/chunk-[\w-]+\.js)["']/g)].map(m => m[1])
        )];
        assert.ok(chunkImports.length > 0, `${route} should import at least one shared /chunk-*.js`);
        for (const chunkPath of chunkImports) {
          const full = path.join(PUBLIC_DIR, chunkPath.slice(1));
          assert.ok(existsSync(full) && statSync(full).size > 0, `${route} missing imported chunk ${chunkPath}`);
          assert.equal(headersForStaticPath(rules, chunkPath).get("cache-control"), "public, max-age=31536000, immutable");
        }
      } else if (route === "/tour.js" || route === "/plain.js") {
        const text = raw.toString("utf8");
        const externalImports = [...text.matchAll(/(?:from|import\s*\(?)\s*["']((?:\/|\.{1,2}\/)[^"']+\.js)["']/g)].map(m => m[1]);
        assert.deepEqual(externalImports, [], route + " should stay self-contained");
      }

      // Warm conditional request returns 304 with empty body.
      const warm = await fetchWorker(`${route}?v=${version}`, {
        "accept-encoding": "gzip, deflate, br",
        "if-none-match": `"${version}"`,
      });
      assert.equal(warm.status, 304, `${route} warm 304`);
      assert.equal(await warm.text(), "", `${route} warm 304 empty body`);

      // Stale ?v= after a deploy still returns 200 with today's file (no-store) and never 304s.
      const stale = await fetchWorker(`${route}?v=${staleVer}`, {
        "accept-encoding": "gzip, deflate, br",
        "if-none-match": `"${version}"`,
      });
      assert.equal(stale.status, 200, `${route} stale ?v= must survive deploy`);
      assert.equal(stale.headers.get("cache-control"), "no-store, no-transform", route);
      assert.equal(stale.headers.get("etag"), null, `${route} stale response must not set ETag`);
      assert.deepEqual(brotliDecompressSync(Buffer.from(await stale.arrayBuffer())), raw, `${route} stale serves current body`);

      const stalePlain = await fetchWorker(`${route}?v=${staleVer}`, { "accept-encoding": "" });
      assert.equal(stalePlain.status, 200, `${route} stale plain 200`);
      assert.equal(stalePlain.headers.get("content-encoding"), null, route);
      assert.equal(stalePlain.headers.get("cache-control"), "no-store", route);
      assert.deepEqual(Buffer.from(await stalePlain.arrayBuffer()), raw, `${route} stale plain body`);

      // Direct old /static/<staleVer>/* would 404 once build-html replaces public/static/.
      const staleStatic = await fetchWorker(`/static/${staleVer}${route}`);
      assert.equal(staleStatic.status, 404, `deleted /static/${staleVer}${route} is not rescued by Worker`);
    }
  }
);

test(
  "only the intended tool is warmed, with no misses, duplicate downloads or metered prefetch",
  { skip: !HAS_GENERATED && "run npm run build:ui first" },
  async () => {
    const { default: worker } = await import("../src/worker/index.js");
    const { websiteCatalog } = await import("../src/worker/site-tools.js");
    const { publicAssets } = await import("./build-output.mjs");

    const rules = parseHeaders(readFileSync(HEADERS_PATH, "utf8"));
    const env = { ASSETS: publicAssets };
    const ctx = { waitUntil() {}, passThroughOnException() {} };
    const fetchWorker = (urlPath, headers = {}) =>
      worker.fetch(new Request(ORIGIN + urlPath, { headers }), env, ctx);

    // Collect every stylesheet, entry module, and modulepreload from the actual Worker-served tool HTML.
    const perToolNeeded = new Map();
    const allNeeded = new Set();
    for (const tool of websiteCatalog) {
      const pageRes = await fetchWorker(tool.path);
      assert.equal(pageRes.status, 200, tool.path);
      assert.equal(pageRes.headers.get("cache-control"), "no-cache", tool.path);
      assert.equal(pageRes.headers.get("cross-origin-opener-policy"), "same-origin", tool.path);
      assert.equal(pageRes.headers.get("cross-origin-embedder-policy"), "require-corp", tool.path);
      const tag = pageRes.headers.get("etag");
      assert.match(tag || "", /^W\/"[0-9a-f]{16}"$/, tool.path);
      const rendered = await pageRes.text();
      const warmPage = await fetchWorker(tool.path, { "if-none-match": tag });
      assert.equal(warmPage.status, 304, `${tool.path} warm 304`);
      assert.equal(await warmPage.text(), "", `${tool.path} warm 304 body`);

      const urls = [...rendered.matchAll(/(?:rel="(?:modulepreload|stylesheet)" href|type="module" src)="([^"]+)"/g)]
        .map(m => m[1]);
      assert.ok(urls.length >= 4, `${tool.path} should preload stylesheet, entry and chunks`);
      perToolNeeded.set(tool.path, urls);
      for (const u of urls) allNeeded.add(u);
    }

    let verifiedPrefetchUrls = null;
    for (const landingPath of ["/", "/tools"]) {
      const html = await (await fetchWorker(landingPath)).text();

      // Speculation rules prefetch tool pages on moderate eagerness.
      const specRaw = html.match(/<script type="speculationrules">([\s\S]*?)<\/script>/)?.[1];
      assert.ok(specRaw, `${landingPath} missing speculationrules`);
      const spec = JSON.parse(specRaw);
      assert.equal(spec.prefetch?.[0]?.eagerness, "moderate");
      assert.deepEqual(spec.prefetch?.[0]?.where?.href_matches, websiteCatalog.map(t => t.path));

      // Run the inline script with real Worker URLs. No visitor intention, no requests.
      const script = html.match(/<script>\(\(\) => \{[\s\S]*?<\/script>/)?.[0].slice(8, -9);
      assert.ok(script);
      const boot = connection => {
        const listeners = {}, saved = [];
        runInNewContext(script, {
          document: { addEventListener: (type, fn) => { listeners[type] = fn; } },
          location: { origin: ORIGIN }, navigator: { connection },
          fetch: async (url, options) => {
            saved.push(url);
            assert.equal(options.priority, "low");
            return { blob: () => {} };
          },
        });
        assert.deepEqual(saved, []);
        return { saved, hit(path, event = "pointerdown", key) {
          listeners[event]({ key, target: { closest: () => new URL(path, ORIGIN) } });
        } };
      };
      for (const connection of [{ saveData: true }, { effectiveType: "3g" }, { effectiveType: "slow-2g" }]) {
        const run = boot(connection);
        run.hit("/voice");
        assert.deepEqual(run.saved, []);
      }
      const combined = boot();
      combined.hit("/install");
      combined.hit("https://other.example/voice");
      assert.deepEqual(combined.saved, []);
      for (const [toolPath, needed] of perToolNeeded) {
        const run = boot();
        run.hit(toolPath, "keydown", "Tab");
        assert.deepEqual(run.saved, []);
        run.hit(toolPath, "keydown", "Enter");
        run.hit(toolPath);
        assert.deepEqual(run.saved.sort(), [...new Set(needed)].sort(), landingPath + " -> " + toolPath);
        combined.hit(toolPath);
      }
      assert.deepEqual(combined.saved.sort(), [...allNeeded].sort());
      verifiedPrefetchUrls ??= combined.saved;
    }

    // Every prefetched URL resolves cleanly and is immutable for warm repeat visits.
    for (const u of verifiedPrefetchUrls) {
      const pathname = u.split("?")[0];
      if (pathname.startsWith("/chunk-")) {
        const full = path.join(PUBLIC_DIR, pathname.slice(1));
        assert.ok(existsSync(full) && statSync(full).size > 0, `missing static chunk ${pathname}`);
        assert.equal(
          headersForStaticPath(rules, pathname).get("cache-control"),
          "public, max-age=31536000, immutable",
          `${pathname} immutable header`
        );
      } else {
        const cold = await fetchWorker(u, { "accept-encoding": "gzip, deflate, br" });
        assert.equal(cold.status, 200, u);
        assert.equal(cold.headers.get("content-encoding"), "br", u);
        assert.match(cold.headers.get("cache-control") || "", /\bimmutable\b/, u);
        const etag = cold.headers.get("etag");
        assert.ok(etag, `${u} ETag`);
        const warm = await fetchWorker(u, { "accept-encoding": "gzip, deflate, br", "if-none-match": etag });
        assert.equal(warm.status, 304, `${u} warm 304`);
        assert.equal(await warm.text(), "", `${u} warm 304 body`);
      }
    }
  }
);
