import { test, expect } from "../fixture.mjs";
import { TOOLS_CATALOG } from "../../../src/worker/catalog.js";

test("@design @site live tool URLs drop the trailing slash and preserve the query", async ({ request, baseURL }) => {
  const paths = TOOLS_CATALOG.filter(tool => tool.status === "live").map(tool => tool.path);
  expect(new Set(paths).size).toBe(44);

  for (const path of paths) {
    for (const query of ["", "?text=one%20%26%20two&voice=af_bella"]) {
      const url = path + "/" + query;
      const response = await request.get(url, { maxRedirects: 0 });
      expect(response.status(), url).toBe(308);
      const location = response.headers().location;
      expect(location, url).toBeTruthy();
      expect(new URL(location, response.url()).href, url).toBe(new URL(path + query, baseURL).href);
    }
  }
});

test("@design @site unknown paths and MCP GET keep their error statuses", async ({ request }) => {
  for (const [path, status] of [["/unknown-tool/", 404], ["/unknown-tool", 404], ["/mcp", 405]]) {
    const response = await request.get(path, { maxRedirects: 0 });
    expect(response.status(), path).toBe(status);
  }
});
