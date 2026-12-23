import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { appIconSvg, appIconDarkSvg } from "../src/brand.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";
import { serverCard } from "../src/worker/server-card.js";

const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const PUBLIC_DIR = path.resolve(ROOT, "public/");
const ORIGIN = "https://tooldrawer.app";
const PNG_MAGIC = "89504e470d0a1a0a";
const VALID_ICON_MIMES = new Set(["image/png", "image/jpeg", "image/jpg", "image/svg+xml", "image/webp"]);
const VALID_SIZE_RE = /^(\d+x\d+|any)$/;

const generatedUrl = new URL("../src/worker/html.generated.js", import.meta.url);

function parseHeadersFile(text) {
  const rules = [];
  let current = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (!rawLine.startsWith(" ") && !rawLine.startsWith("\t")) {
      current = { pattern: line, headers: new Map() };
      rules.push(current);
      continue;
    }
    if (!current) continue;
    if (line.startsWith("!")) {
      current.headers.delete(line.slice(1).trim().toLowerCase());
      continue;
    }
    const colon = line.indexOf(":");
    if (colon !== -1) {
      const k = line.slice(0, colon).trim().toLowerCase();
      const v = line.slice(colon + 1).trim();
      current.headers.set(k, v);
    }
  }
  return rules;
}

function matchPattern(pattern, pathname) {
  if (pattern === pathname) return true;
  if (pattern.endsWith("/*")) {
    const prefix = pattern.slice(0, -1);
    return pathname.startsWith(prefix);
  }
  return false;
}

function headersForPath(rules, pathname) {
  const out = new Headers();
  for (const rule of rules) {
    if (matchPattern(rule.pattern, pathname)) {
      for (const [k, v] of rule.headers) out.set(k, v);
    }
  }
  return out;
}

const MIME_BY_EXT = new Map([
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".ico", "image/x-icon"],
  [".webp", "image/webp"],
  [".jpg", "image/jpeg"],
  [".webmanifest", "application/manifest+json; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".md", "text/markdown; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
]);

const HEADER_RULES = parseHeadersFile(readFileSync(path.join(PUBLIC_DIR, "_headers"), "utf8"));

function createPublicAssetsEnv() {
  return {
    ASSETS: {
      async fetch(input) {
        const req = input instanceof Request ? input : new Request(input);
        const url = new URL(req.url);
        const rel = decodeURIComponent(url.pathname).replace(/^\/+/, "");
        const full = path.resolve(PUBLIC_DIR, rel);
        if (!full.startsWith(PUBLIC_DIR + path.sep) || !existsSync(full)) {
          return new Response("Not Found", { status: 404 });
        }
        const buf = readFileSync(full);
        const headers = headersForPath(HEADER_RULES, url.pathname);
        if (!headers.has("content-type")) {
          const ext = path.extname(full).toLowerCase();
          headers.set("content-type", MIME_BY_EXT.get(ext) || "application/octet-stream");
        }
        return new Response(req.method === "HEAD" ? null : buf, { status: 200, headers });
      },
    },
  };
}

function assertValidImageBytes(pathname, bytes, expectedMime, expectedSizes) {
  assert.ok(bytes.length > 0, `${pathname} must be non-empty`);
  const mime = expectedMime.split(";")[0].trim().toLowerCase();
  if (mime === "image/png") {
    assert.equal(bytes.subarray(0, 8).toString("hex"), PNG_MAGIC, `${pathname} valid PNG signature`);
    const width = bytes.readUInt32BE(16);
    const height = bytes.readUInt32BE(20);
    assert.ok(width > 0 && height > 0, `${pathname} positive PNG dimensions`);
    if (expectedSizes?.length) {
      const dim = `${width}x${height}`;
      assert.ok(expectedSizes.includes(dim), `${pathname} dimensions ${dim} should match declared sizes ${JSON.stringify(expectedSizes)}`);
    }
  } else if (mime === "image/svg+xml") {
    const text = bytes.toString("utf8").trim();
    assert.ok(text.startsWith("<svg") && text.endsWith("</svg>"), `${pathname} valid SVG root`);
    assert.ok(!/<script\b/i.test(text), `${pathname} SVG must not contain <script>`);
  } else if (mime === "image/x-icon" || mime === "image/vnd.microsoft.icon") {
    assert.ok(bytes.length > 22, `${pathname} ICO header size`);
    assert.equal(bytes.readUInt16LE(0), 0, `${pathname} ICO reserved`);
    assert.equal(bytes.readUInt16LE(2), 1, `${pathname} ICO type`);
    assert.ok(bytes.readUInt16LE(4) >= 1, `${pathname} ICO image count`);
    const offset = bytes.readUInt32LE(18);
    assert.equal(bytes.subarray(offset, offset + 8).toString("hex"), PNG_MAGIC, `${pathname} ICO embeds PNG frame`);
  } else if (mime === "image/webp") {
    assert.equal(bytes.toString("ascii", 0, 4), "RIFF", `${pathname} RIFF header`);
    assert.equal(bytes.toString("ascii", 8, 12), "WEBP", `${pathname} WEBP header`);
  } else if (mime === "application/manifest+json") {
    const parsed = JSON.parse(bytes.toString("utf8"));
    assert.ok(parsed.name && parsed.short_name, `${pathname} manifest has name and short_name`);
    assert.ok(Array.isArray(parsed.icons) && parsed.icons.length > 0, `${pathname} manifest has icons`);
  }
}

function extractHtmlIconAndImageUrls(html, baseOrigin) {
  const urls = [];
  for (const match of html.matchAll(/<link\b([^>]+)>/gi)) {
    const attrs = match[1];
    const rel = attrs.match(/\brel=["']([^"']+)["']/i)?.[1]?.toLowerCase() || "";
    if (!/\b(icon|apple-touch-icon|manifest)\b/.test(rel)) continue;
    const href = attrs.match(/\bhref=["']([^"']+)["']/i)?.[1];
    const type = attrs.match(/\btype=["']([^"']+)["']/i)?.[1] || null;
    const sizes = attrs.match(/\bsizes=["']([^"']+)["']/i)?.[1] || null;
    if (href) urls.push({ source: `link[rel="${rel}"]`, url: new URL(href, baseOrigin), type, sizes: sizes ? sizes.split(/\s+/) : null });
  }
  for (const match of html.matchAll(/<meta\b([^>]+)>/gi)) {
    const attrs = match[1];
    const prop = attrs.match(/\b(?:property|name)=["']([^"']+)["']/i)?.[1]?.toLowerCase() || "";
    if (prop !== "og:image" && prop !== "twitter:image") continue;
    const content = attrs.match(/\bcontent=["']([^"']+)["']/i)?.[1];
    if (content) urls.push({ source: `meta[${prop}]`, url: new URL(content, baseOrigin), type: null, sizes: null });
  }
  return urls;
}

test("server.json and server-card icons conform to MCP schema and cover light and dark themes", () => {
  const server = JSON.parse(readFileSync(path.join(ROOT, "server.json"), "utf8"));
  assert.ok(Array.isArray(server.icons) && server.icons.length >= 4, "server.json must declare icons");
  assert.deepEqual(serverCard.icons, server.icons, "serverCard.icons must match server.json");

  const byTheme = { light: new Set(), dark: new Set() };
  for (const icon of server.icons) {
    assert.equal(typeof icon.src, "string");
    assert.ok(icon.src.length <= 255, `icon src too long: ${icon.src}`);
    const parsed = new URL(icon.src);
    assert.equal(parsed.origin, ORIGIN, `icon src must be on ${ORIGIN}: ${icon.src}`);
    assert.ok(VALID_ICON_MIMES.has(icon.mimeType), `invalid mimeType: ${icon.mimeType}`);
    assert.ok(Array.isArray(icon.sizes) && icon.sizes.length > 0, `sizes required for ${icon.src}`);
    for (const s of icon.sizes) assert.match(s, VALID_SIZE_RE, `invalid size ${s}`);
    assert.ok(icon.theme === "light" || icon.theme === "dark", `explicit theme expected for ${icon.src}`);
    byTheme[icon.theme].add(icon.mimeType);
  }
  for (const theme of ["light", "dark"]) {
    assert.ok(byTheme[theme].has("image/png"), `missing mandatory image/png icon for theme=${theme}`);
    assert.ok(byTheme[theme].has("image/svg+xml"), `missing image/svg+xml icon for theme=${theme}`);
  }
  assert.equal(readFileSync(path.join(PUBLIC_DIR, "favicon.svg"), "utf8").trim(), appIconSvg);
  assert.equal(readFileSync(path.join(PUBLIC_DIR, "icon-dark.svg"), "utf8").trim(), appIconDarkSvg);
  assert.ok(
    readFileSync(path.join(PUBLIC_DIR, "icon-512.png")).equals(readFileSync(path.join(ROOT, "plugin/assets/tooldrawer.png"))),
    "public/icon-512.png must match plugin/assets/tooldrawer.png"
  );
});

test(
  "MCP initialize, /.well-known/*, manifest.webmanifest, favicon.ico and all HTML icon/image URLs resolve with 200, valid bytes and cache/CORS headers",
  { skip: !existsSync(generatedUrl) && "run npm run build:ui first" },
  async () => {
    const { default: worker } = await import("../src/worker/index.js");
    const env = createPublicAssetsEnv();

    const assetTargets = new Map();
    const recordTarget = (pathname, expectedMime, expectedSizes, source) => {
      const existing = assetTargets.get(pathname);
      if (!existing) {
        assetTargets.set(pathname, { expectedMime, expectedSizes, sources: [source] });
      } else {
        existing.sources.push(source);
        if (!existing.expectedMime && expectedMime) existing.expectedMime = expectedMime;
        if (!existing.expectedSizes && expectedSizes) existing.expectedSizes = expectedSizes;
      }
    };

    // 1. MCP initialize on /mcp and /mcp/claude across all supported protocol versions.
    for (const endpoint of ["/mcp", "/mcp/claude"]) {
      for (const protocolVersion of ["2025-03-26", "2025-06-18", "2025-11-25"]) {
        const res = await worker.fetch(
          new Request(ORIGIN + endpoint, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "initialize",
              params: { protocolVersion, capabilities: {}, clientInfo: { name: "icon-audit", version: "1.0" } },
            }),
          }),
          env,
          { waitUntil() {}, passThroughOnException() {} }
        );
        assert.equal(res.status, 200, `${endpoint} initialize ${protocolVersion}`);
        const { result } = await res.json();
        assert.equal(result.serverInfo.name, "tooldrawer");
        assert.equal(result.serverInfo.title, "ToolDrawer");
        assert.equal(result.serverInfo.websiteUrl, ORIGIN);
        assert.deepEqual(result.serverInfo.icons, serverCard.icons);
        for (const icon of result.serverInfo.icons) {
          const u = new URL(icon.src);
          assert.equal(u.origin, ORIGIN);
          recordTarget(u.pathname, icon.mimeType, icon.sizes, `${endpoint} serverInfo.icons (${icon.theme})`);
        }
      }
    }

    // 2. /.well-known/* and /mcp/server-card discovery endpoints.
    const catalogRes = await worker.fetch(new Request(ORIGIN + "/.well-known/ai-catalog.json"), env);
    assert.equal(catalogRes.status, 200);
    assert.equal(catalogRes.headers.get("content-type"), "application/ai-catalog+json");
    assert.equal(catalogRes.headers.get("access-control-allow-origin"), "*");
    const catalog = await catalogRes.json();
    const cardUrl = new URL(catalog.entries[0].url);
    assert.equal(cardUrl.pathname, "/mcp/server-card");

    const cardRes = await worker.fetch(new Request(ORIGIN + cardUrl.pathname), env);
    assert.equal(cardRes.status, 200);
    assert.equal(cardRes.headers.get("content-type"), "application/mcp-server-card+json");
    const card = await cardRes.json();
    assert.deepEqual(card.icons, serverCard.icons);
    for (const icon of card.icons) {
      recordTarget(new URL(icon.src).pathname, icon.mimeType, icon.sizes, "/mcp/server-card");
    }

    const skillsRes = await worker.fetch(new Request(ORIGIN + "/.well-known/agent-skills/index.json"), env);
    assert.equal(skillsRes.status, 200);
    assert.equal(skillsRes.headers.get("access-control-allow-origin"), "*");
    const skills = await skillsRes.json();
    for (const skill of skills.skills) {
      const skillRes = await worker.fetch(new Request(new URL(skill.url, ORIGIN)), env);
      assert.equal(skillRes.status, 200, skill.url);
      const skillText = await skillRes.text();
      assert.equal(skill.digest, "sha256:" + createHash("sha256").update(skillText).digest("hex"), skill.url);
    }

    // 3. Root /favicon.ico and /manifest.webmanifest
    recordTarget("/favicon.ico", "image/x-icon", null, "root /favicon.ico");
    recordTarget("/manifest.webmanifest", "application/manifest+json", null, "root /manifest.webmanifest");
    const manifest = JSON.parse(readFileSync(path.join(PUBLIC_DIR, "manifest.webmanifest"), "utf8"));
    for (const icon of manifest.icons) {
      const u = new URL(icon.src, ORIGIN);
      recordTarget(u.pathname, icon.type, icon.sizes ? icon.sizes.split(/\s+/) : null, "manifest.webmanifest");
    }

    // 4. Every HTML route rendered by the Worker
    const livePaths = TOOLS_CATALOG.filter((t) => t.status === "live").map((t) => t.path);
    const htmlRoutes = [
      "/",
      "/tools",
      "/docs",
      "/support",
      "/pro",
      "/privacy",
      "/terms",
      "/install",
      ...livePaths,
    ];
    for (const route of htmlRoutes) {
      const res = await worker.fetch(new Request(ORIGIN + route), env);
      assert.equal(res.status, 200, `HTML route ${route}`);
      const html = await res.text();
      const refs = extractHtmlIconAndImageUrls(html, ORIGIN);
      assert.ok(refs.some((r) => r.source.includes('rel="icon"')), `${route} missing <link rel="icon">`);
      assert.ok(refs.some((r) => r.source.includes('rel="apple-touch-icon"')), `${route} missing apple-touch-icon`);
      assert.ok(refs.some((r) => r.source === "meta[og:image]"), `${route} missing og:image`);
      for (const ref of refs) {
        assert.equal(ref.url.origin, ORIGIN, `${route} ${ref.source} must stay on ${ORIGIN}`);
        recordTarget(ref.url.pathname, ref.type, ref.sizes, `${route} ${ref.source}`);
      }
    }

    // 5. Verify every collected asset resolves with HTTP 200, valid MIME, valid bytes, cache & CORS/CORP headers.
    assert.ok(assetTargets.size >= 10, `expected >= 10 unique icon/image assets, found ${assetTargets.size}`);
    for (const [pathname, meta] of assetTargets) {
      const res = await env.ASSETS.fetch(new Request(ORIGIN + pathname));
      assert.equal(res.status, 200, `${pathname} (from ${meta.sources[0]}) returned ${res.status}`);
      const contentType = res.headers.get("content-type") || "";
      const expectedMime = meta.expectedMime || MIME_BY_EXT.get(path.extname(pathname).toLowerCase());
      assert.ok(
        contentType.toLowerCase().startsWith(expectedMime.split(";")[0].toLowerCase()),
        `${pathname} content-type expected ${expectedMime}, got ${contentType}`
      );
      const cacheControl = res.headers.get("cache-control") || "";
      assert.match(cacheControl, /public,\s*max-age=\d+/i, `${pathname} missing public Cache-Control`);
      assert.equal(res.headers.get("access-control-allow-origin"), "*", `${pathname} missing CORS header`);
      assert.equal(res.headers.get("cross-origin-resource-policy"), "cross-origin", `${pathname} missing CORP header`);
      const bytes = Buffer.from(await res.arrayBuffer());
      assertValidImageBytes(pathname, bytes, contentType, meta.expectedSizes);
    }
  }
);
