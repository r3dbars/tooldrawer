import { test, expect } from "../fixture.mjs";
import { guides } from "../../../src/guides.js";
import { TOOLS_CATALOG } from "../../../src/worker/catalog.js";
import { listedCall } from "../../../src/tools/call-modes.js";

const marker = "PrivateQuery7a93";

async function readIndex(request, url) {
  const get = await request.get(url, { maxRedirects: 0 });
  const head = await request.head(url, { maxRedirects: 0 });
  for (const response of [get, head]) {
    expect(response.status(), url).toBe(200);
    expect(response.headers()["content-type"], url).toMatch(/^text\/plain\b/i);
    expect(Object.values(response.headers()).join("\n"), url).not.toContain(marker);
  }
  expect(head.headers()["content-type"], url).toBe(get.headers()["content-type"]);
  expect(await head.body(), url).toHaveLength(0);
  const body = await get.text();
  expect(body, url).not.toContain(marker);
  return body;
}

test("@design @site the full agent index includes every live guide and MCP call", async ({ request }) => {
  const full = await readIndex(request, "/llms-full.txt");
  const index = await readIndex(request, "/llms.txt");
  expect(Buffer.byteLength(index)).toBeLessThan(Buffer.byteLength(full));
  for (const tool of TOOLS_CATALOG.filter(tool => tool.status === "live")) {
    const { question, answer } = guides[tool.id];
    expect(full, tool.id).toContain(question);
    expect(full, tool.id).toContain(answer);
    // A route like /redact alone doesn't identify the MCP call.
    expect(full, tool.id).toMatch(new RegExp(`(?:\`|\\b(?:Call|MCP(?: tool| call)?):? +)${listedCall(tool).name}\\b`, "i"));
  }
});

for (const path of ["/llms.txt", "/llms-full.txt"]) {
  test(`@design @site ${path} ignores user input and keeps upcoming tools out of ready listings`, async ({ request }) => {
    const body = await readIndex(request, path);
    expect(await readIndex(request, `${path}?text=${marker}&q=${marker}`)).toBe(body);

    const ready = body.split(/(?=^## )/m)
      .filter(section => !/^## (?:Coming soon|Upcoming)\b/i.test(section))
      .join("");
    for (const tool of TOOLS_CATALOG.filter(tool => tool.status === "soon")) {
      expect(ready, tool.id).not.toMatch(new RegExp(`\\b(?:${tool.name}|${tool.id})\\b`, "i"));
    }
  });
}
