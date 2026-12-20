import { test, expect } from "../fixture.mjs";
import { liveTools, expectLiveRoutes } from "../live-tools.mjs";

test("@design @site live tool URLs drop the trailing slash and preserve the query", async ({ request, baseURL }) => {
  expectLiveRoutes();
  const paths = liveTools.map(tool => tool.path);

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
