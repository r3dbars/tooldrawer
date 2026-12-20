import { test, expect } from "../fixture.mjs";
import { escapeHtml, guides } from "../../../src/guides.js";
import { TOOLS_CATALOG } from "../../../src/worker/catalog.js";
import { listedCall } from "../../../src/tools/call-modes.js";

const marker = "SecretX";

async function representation(request, url, type, accept) {
  const options = { maxRedirects: 0, headers: accept ? { Accept: accept } : {} };
  const get = await request.get(url, options);
  const head = await request.head(url, options);
  const label = `${url} (Accept: ${accept ?? "*/*"})`;

  for (const response of [get, head]) {
    expect(response.status(), label).toBe(200);
    const headers = response.headers();
    expect(headers["content-type"]?.split(";")[0].trim().toLowerCase(), label).toBe(type);
    expect(Object.values(headers).join("\n"), label).not.toContain(marker);
    if (accept) expect(headers.vary, label).toMatch(/(?:^|,)\s*accept\s*(?:,|$)/i);
  }
  expect(head.headers()["content-type"], label).toBe(get.headers()["content-type"]);
  expect(await head.body(), label).toHaveLength(0);
  const body = await get.text();
  expect(body, label).not.toContain(marker);
  return body;
}

for (const tool of TOOLS_CATALOG.filter(tool => tool.status === "live")) {
  test(`@design @site ${tool.path} serves the same public guide via .md and Accept`, async ({ request, baseURL }) => {
    const { question, answer } = guides[tool.id];
    const canonical = new URL(tool.path, baseURL).href;
    const markdown = await representation(request, tool.path + ".md", "text/markdown");
    expect(markdown).toContain(question);
    expect(markdown).toContain(answer);
    expect(markdown.match(/https?:\/\/[^\s<>"'()`\]]+/g)).toContain(canonical);
    expect(markdown).toMatch(new RegExp(`\\b${listedCall(tool).name}\\b`));

    for (const query of ["", `?text=${marker}`]) {
      if (query) expect(await representation(request, tool.path + ".md" + query, "text/markdown")).toBe(markdown);
      const url = tool.path + query;
      expect(await representation(request, url, "text/markdown", "text/markdown")).toBe(markdown);
      const html = await representation(request, url, "text/html", "text/html");
      const guide = html.match(/<section\b[^>]*\bid=["']tool-guide["'][^>]*>([\s\S]*?)<\/section>/i)?.[1];
      expect(guide).toContain(escapeHtml(question));
      expect(guide).toContain(escapeHtml(answer));
    }
  });
}
