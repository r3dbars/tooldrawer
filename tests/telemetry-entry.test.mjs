// How a website visit arrived: the referrer category and the listing label.
// Browser behavior end to end is in telemetry-basic-default.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { entryFields, refCategory, stripVia, viaLabel } from "../src/telemetry/entry.js";
import { REF_CATS, VIA_LABELS } from "../src/telemetry/vocab.js";
import worker from "../src/worker/index.js";

const LABEL = /^[a-z0-9][a-z0-9_-]{0,39}$/;

test("the two vocabularies are fixed labels", () => {
  for (const v of [...REF_CATS, ...VIA_LABELS]) assert.match(v, LABEL);
  assert.equal(new Set(VIA_LABELS).size, VIA_LABELS.length);
  assert.ok(REF_CATS.includes("direct") && REF_CATS.includes("other"));
});

test("referrers map to a category; the address never matters beyond its host", () => {
  const cases = {
    direct: [undefined, null, ""],
    internal: ["https://tooldrawer.app/tools", "https://www.tooldrawer.app/", "https://models.tooldrawer.app/x",
      "http://localhost:8964/voice"],
    search: ["https://www.google.com/", "https://www.google.co.uk/search?q=x", "https://google.de/", "https://www.bing.com/search?q=x",
      "https://duckduckgo.com/", "https://search.brave.com/search?q=x", "https://yandex.ru/", "https://www.ecosia.org/",
      "android-app://com.google.android.googlequicksearchbox/"],
    ai_chat: ["https://chatgpt.com/", "https://chat.openai.com/c/x", "https://claude.ai/chat/x", "https://gemini.google.com/app",
      "https://www.perplexity.ai/search/x", "https://copilot.microsoft.com/"],
    mcp_dir: ["https://glama.ai/mcp/servers/x", "https://registry.modelcontextprotocol.io/v0/servers", "https://mcpservers.org/",
      "https://www.pulsemcp.com/servers/x", "https://lobehub.com/mcp/x", "https://mcp.so/server/x", "https://smithery.ai/",
      "https://hub.docker.com/mcp/server/x", "https://mcp.directory/server/x"],
    github: ["https://github.com/example/list", "https://example.github.io/", "https://gist.github.com/x"],
    npm: ["https://www.npmjs.com/package/tooldrawer", "https://npmjs.org/"],
    social: ["https://t.co/abc", "https://x.com/", "https://www.reddit.com/r/x", "https://news.ycombinator.com/item?id=1",
      "https://www.linkedin.com/feed/", "https://bsky.app/"],
    other: ["https://example.test/", "https://notgoogle.com/", "https://google.example.test/", "https://github.com.example.test/",
      "file:///Users/avery/notes.html", "android-app://com.example.mail/", "not a url", "https://", "javascript:alert(1)"],
  };
  for (const [cat, refs] of Object.entries(cases))
    for (const ref of refs) assert.equal(refCategory(ref, ref?.startsWith("http://localhost") ? "localhost" : "tooldrawer.app"), cat, String(ref));
  for (const cat of Object.keys(cases)) assert.ok(REF_CATS.includes(cat), cat);
});

test("via is read only from the allowlist; everything else is dropped", () => {
  for (const v of VIA_LABELS) assert.equal(viaLabel("?via=" + v), v);
  assert.equal(viaLabel("?x=1&via=%20Glama%20"), "glama");
  for (const bad of ["", "?via=", "?via=avery.quill%40example.test", "?via=https%3A%2F%2Fexample.test", "?via=glama2",
    "?VIA=glama", "?via=someone-elses-site", "?via=" + "a".repeat(200), undefined, 7])
    assert.equal(viaLabel(bad), undefined, String(bad));
  // The referrer and the listing label stay independent.
  assert.deepEqual(entryFields({ referrer: "https://glama.ai/x", search: "?via=awesome_remote", self: "tooldrawer.app" }),
    { ref_cat: "mcp_dir", via: "awesome_remote" });
  assert.deepEqual(entryFields({}), { ref_cat: "direct" });
});

test("stripVia removes every via, keeps the rest of the address and never throws", () => {
  const run = (search, hash = "") => {
    const loc = { pathname: "/voice", search, hash };
    const calls = [];
    const changed = stripVia(loc, { state: { keep: 1 }, replaceState: (...a) => calls.push(a) });
    return { changed, calls };
  };
  assert.deepEqual(run("?via=glama").calls, [[{ keep: 1 }, "", "/voice"]]);
  assert.deepEqual(run("?td_debug=1&via=glama&Via=x#top", "#top").calls[0][2], "/voice?td_debug=1#top");
  assert.deepEqual(run("?td_debug=1").calls, []);
  assert.equal(run("").changed, false);
  assert.equal(stripVia({ search: "?via=x" }, {}), false);
  assert.equal(stripVia({ search: "?via=x", pathname: "/" }, { replaceState() { throw new Error("blocked"); } }), false);
});

test("canonical and share addresses never carry via", async () => {
  // /install is a static file with a fixed canonical (install-page.test.mjs).
  for (const path of ["/", "/tools", "/voice", "/transcribe", "/upscale", "/docs", "/privacy"]) {
    const res = await worker.fetch(new Request("https://tooldrawer.app" + path + "?via=glama&td_debug=1"), {});
    const html = await res.text();
    const refs = [...html.matchAll(/<link rel="canonical" href="([^"]*)"|<meta property="og:url" content="([^"]*)"/g)]
      .map(m => m[1] ?? m[2]);
    assert.ok(refs.length, path + " has a canonical address");
    for (const ref of refs) assert.doesNotMatch(ref, /via|td_debug|\?/, path);
    assert.doesNotMatch(res.headers.get("link") ?? "", /via=/, path);
  }
});
