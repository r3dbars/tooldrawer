// The public docs, support, privacy and terms pages are what directory
// reviewers and new users read first. Keep their setup commands, links,
// processor list and registry metadata in step with the code.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import worker from "../src/worker/index.js";
import { renderDocsPage, renderSupportPage, renderPrivacyPage, renderTermsPage, GLAMA_LISTING_URL } from "../src/worker/pages.js";
import { TOOLS_BY_NAME } from "../src/worker/mcp.js";
import { getToolById } from "../src/worker/catalog.js";
import { websiteApps } from "../src/website.js";
import { guides, renderGuideFacts } from "../src/guides.js";
import { VIDEO_ASSETS } from "../src/tools/edit-video/assets.js";
import { CLARITY_URL } from "../src/tools/edit-video/clarity.js";
import { AGENT_COMMANDS, CLI_COMMANDS, HOSTED_MCP_URL, INSTALL_PATH } from "../src/connectors.js";

const ORIGIN = "https://tooldrawer.app";
const server = JSON.parse(readFileSync(new URL("../server.json", import.meta.url), "utf8"));
const PUBLIC = new URL("../public/", import.meta.url);
const env = {
  ASSETS: {
    async fetch(request) {
      const file = new URL("." + new URL(request.url).pathname, PUBLIC);
      return existsSync(file) ? new Response(readFileSync(file)) : new Response("", { status: 404 });
    },
  },
};
const pages = {
  "/docs": renderDocsPage(ORIGIN),
  "/support": renderSupportPage(ORIGIN),
};
const decode = (s) => s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const ids = (html) => new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
const section = (html, id) => {
  const start = html.indexOf(`id="${id}"`);
  assert.ok(start > 0, `section #${id}`);
  const next = html.indexOf(html.startsWith("<summary ", start - 9) ? "</details>" : "<h2", start + 1);
  return html.slice(start, next < 0 ? undefined : next);
};

test("docs separate the local npm server for coding agents from the hosted chat connector", () => {
  const docs = pages["/docs"];
  const local = section(docs, "coding-agents");
  for (const { cmd } of AGENT_COMMANDS) assert.ok(local.includes(`<code>${cmd}</code>`), cmd);
  assert.ok(local.includes(`href="${INSTALL_PATH}"`));
  assert.ok(!local.includes(HOSTED_MCP_URL), "local setup must not point at the hosted server");
  for (const { cmd } of CLI_COMMANDS) assert.ok(!docs.includes(cmd), `hosted command left on /docs: ${cmd}`);

  assert.ok(section(docs, "connect").includes(`<code>${HOSTED_MCP_URL}</code>`));
  assert.ok(section(docs, "hosted-clients").includes(HOSTED_MCP_URL));
});

test("docs link to the Glama listing, server card and source for directory backlinks", () => {
  const listings = section(pages["/docs"], "listings");
  assert.equal(GLAMA_LISTING_URL, `https://glama.ai/mcp/connectors/${server.name}`);
  assert.ok(listings.includes(`href="${GLAMA_LISTING_URL}"`));
  assert.ok(listings.includes('href="/mcp/server-card"'));
  assert.ok(listings.includes(`href="${server.repository.url}"`));
  assert.ok(listings.includes(`<code>${server.name}</code>`));
});

test("docs list the featured tools and every listed tool is offered by the hosted server", async () => {
  const res = await worker.fetch(new Request(`${ORIGIN}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  }), {});
  const text = await res.text();
  const body = JSON.parse(text.startsWith("{") ? text : text.slice(text.indexOf("{")));
  const served = new Set(body.result.tools.map((t) => t.name));
  const listed = [...pages["/docs"].matchAll(/<span class="tag">([^<]+)<\/span>/g)].map((m) => m[1]).sort();
  const expected = ["find_tool", "open_tool", "read_aloud", "transcribe_audio", "cutout", "clean_audio", "upscale", "edit_video", "add_captions", "reframe_video", "find_moments", "identify_speakers", "remove_music"].sort();
  for (const name of expected) assert.ok(served.has(name), `/docs tool ${name} missing from tools/list`);
  // Tools past the direct calls are named too. They answer by name.
  assert.deepEqual(listed, ["find_tool", "open_tool", ...Object.keys(websiteApps).map((id) => getToolById(id).mcpToolName)].sort());
  for (const name of expected) assert.ok(listed.includes(name), `/docs leaves out ${name}`);
  for (const name of listed) assert.ok(TOOLS_BY_NAME.has(name), `/docs tool ${name} has no hosted call`);
});

test("Help, Privacy and Terms share one canonical page and unique anchors", () => {
  const html = pages["/support"];
  assert.equal(renderPrivacyPage(ORIGIN), html);
  assert.equal(renderTermsPage(ORIGIN), html);
  assert.ok(html.includes(`rel="canonical" href="${ORIGIN}/support"`));
  const targets = ids(html);
  assert.equal(targets.size, html.match(/\sid="/g).length);
  for (const id of ["help", "privacy", "terms", "usage", "detailed", "downloads", "diagnostics-log"])
    assert.ok(targets.has(id), id);
  const [help, privacy, terms] = html.split(/<h2 id="(?:privacy|terms)">/);
  assert.ok(help.includes('<h1 id="help">Help</h1>'));
  assert.equal(privacy.match(/<details class="topic">/g).length, 11);
  assert.equal(terms.match(/<summary/g).length, 6);
});

test("privacy names every processor and covers the npm package's opt-in reports", () => {
  const privacy = pages["/support"].split('id="privacy"')[1].split('id="terms"')[0];
  const processors = section(privacy, "processors");
  for (const name of ["Cloudflare", "PostHog", "Sentry"]) assert.ok(processors.includes(`<strong>${name}</strong>`), name);
  const cli = section(privacy, "cli");
  for (const words of ["TOOLDRAWER_DIAGNOSTICS=1", "DO_NOT_TRACK=1", "--offline", "off by default", "models.tooldrawer.app", "PostHog"])
    assert.ok(cli.includes(words), words);
  assert.ok(section(privacy, "contact").includes('href="mailto:hello@tooldrawer.app"'));
});

test("privacy names every host Edit Video downloads from, its notices and a way to delete the files", () => {
  const downloads = section(pages["/support"], "downloads");
  for (const host of new Set([CLARITY_URL, ...VIDEO_ASSETS.map((a) => a.url)].map((url) => new URL(url).host)))
    assert.ok(downloads.includes(`<code>${host}</code>`), host);
  assert.match(downloads, /text, audio or video is sent to them/);
  for (const file of ["edit-video", "clarity"]) assert.ok(downloads.includes(`href="/licenses/${file}.txt"`), file);
});

test("support gives contact and steps for connectors, downloads, iPhone and coding agents", () => {
  const support = pages["/support"];
  assert.ok(support.includes('href="mailto:hello@tooldrawer.app"'));
  assert.ok(section(support, "connector").includes(`<code>${HOSTED_MCP_URL}</code>`));
  assert.ok(section(support, "download-help").includes('href="#downloads"'));
  assert.ok(section(support, "iphone").includes("chatgpt.com"));
  assert.ok(section(support, "coding-agents").includes("npx -y tooldrawer doctor"));
});

test("terms link the MIT source and the privacy policy", () => {
  const terms = pages["/support"].split('id="terms"')[1];
  assert.ok(terms.includes(`href="${server.repository.url}"`));
  assert.ok(terms.includes('href="#privacy"'));
});

test("every same-site link and anchor on the trust pages resolves", async () => {
  const cache = new Map();
  const fetchPage = async (path) => {
    if (!cache.has(path)) {
      const res = await worker.fetch(new Request(ORIGIN + path), env);
      cache.set(path, { status: res.status, html: await res.text() });
    }
    return cache.get(path);
  };
  for (const [from, html] of Object.entries(pages)) {
    const own = ids(html);
    for (const [, raw] of html.matchAll(/href="([^"]+)"/g)) {
      const href = decode(raw);
      if (href.startsWith("mailto:")) continue;
      if (href.startsWith("#")) {
        assert.ok(own.has(href.slice(1)), `${from} links to missing ${href}`);
        continue;
      }
      const url = new URL(href, ORIGIN + from);
      if (url.origin !== ORIGIN) continue;
      // The home page opens its add dialog from #add-chatgpt and #add-claude in script.
      if (url.pathname === "/" && /^#add-(chatgpt|claude|code)$/.test(url.hash)) continue;
      const onDisk = existsSync(new URL("." + url.pathname, PUBLIC)) && !url.pathname.endsWith("/");
      const { status, html: target } = await fetchPage(url.pathname);
      assert.ok(onDisk || status < 400, `${from} links to ${url.pathname} (${status})`);
      if (url.hash) assert.ok(ids(target).has(url.hash.slice(1)), `${from} links to missing ${url.pathname}${url.hash}`);
    }
  }
});

test("the served server card matches server.json", async () => {
  const card = await (await worker.fetch(new Request(`${ORIGIN}/mcp/server-card`), {})).json();
  for (const key of ["name", "title", "description", "version", "repository", "websiteUrl", "icons", "remotes", "packages"])
    assert.deepEqual(card[key], server[key], key);
});

test("a tool's license note links to a file that exists", () => {
  const linked = Object.keys(guides).filter(id => /\/licenses\//.test(renderGuideFacts(id)));
  assert.ok(linked.length >= 5, linked.join());
  for (const id of linked) {
    const html = renderGuideFacts(id);
    const [, path] = html.match(/<a href="(\/licenses\/[\w-]+\.txt)" target="_blank" rel="noopener">Full notices<\/a>/) ?? [];
    assert.ok(path && existsSync(new URL("." + path, PUBLIC)), id);
    assert.doesNotMatch(html, /Full notices are at/, id);
  }
});
