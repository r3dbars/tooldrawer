import assert from "node:assert/strict";
import { TOOLS_CATALOG } from "../../src/worker/catalog.js";

function directoryLinks(html) {
  const grid = /<div\b[^>]*\sid=["']tools["'][^>]*>/i.exec(html);
  assert(grid, "/tools missing #tools");
  const links = [];
  let depth = 1;
  // Each card contains its own nested div. Stop at the grid's closing tag.
  for (const [tag] of html.slice(grid.index + grid[0].length).matchAll(/<\/?div\b[^>]*>|<a\b[^>]*>/gi)) {
    if (/^<a\b/i.test(tag)) {
      const href = /\shref=(["'])(.*?)\1/i.exec(tag);
      assert(href, `Missing href in ${tag}`);
      links.push(href[2]);
    } else {
      depth += tag.startsWith("</") ? -1 : 1;
      if (!depth) return links;
    }
  }
  assert.fail("/tools missing closing tag for #tools");
}

export async function parity(base) {
  const worker = new URL(base);
  assert(["http:", "https:"].includes(worker.protocol) &&
    ["127.0.0.1", "[::1]", "localhost"].includes(worker.hostname) &&
    !worker.username && !worker.password, "Expected a loopback Worker URL");

  async function read(path, type = "text/html") {
    const url = new URL(path, worker);
    assert.equal(url.origin, worker.origin, `Off-origin route ${path}`);
    const response = await fetch(url, {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: { Accept: type, "X-ToolDrawer-Probe": "smoke" },
    });
    assert.equal(response.status, 200, `${path} returned ${response.status}`);
    assert.equal(response.headers.get("content-type")?.split(";")[0].trim(), type, path);
    return response;
  }

  const live = TOOLS_CATALOG.filter(tool => tool.status === "live");
  const byPath = new Map(live.map(tool => [tool.path, tool.id]));
  assert.equal(live.length, 44);
  assert.equal(byPath.size, 44);
  const health = await (await read("/health", "application/json")).json();
  assert.deepEqual([...health.catalog.live].sort(), [...byPath.values()].sort(), "Worker live IDs");
  const links = directoryLinks(await (await read("/tools")).text());
  assert.deepEqual([...links].sort(), [...byPath.keys()].sort(), "/tools live links");

  for (const path of links) {
    assert(health.routes.includes(path), `Missing Worker route ${path}`);
    const html = await (await read(path)).text();
    assert(html.includes(`<link rel="canonical" href="${worker.origin}${path}">`), `${path} canonical`);
    assert(html.includes(`<section id="tool-guide" data-tool="${byPath.get(path)}">`), `${path} tool guide`);
    assert.match(html, /<h1>[^<]+<\/h1>/i, `${path} heading`);
  }
  return { checked: links.length, paths: links };
}
