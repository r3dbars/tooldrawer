import assert from "node:assert/strict";

export async function widths(browser, base) {
  const { origin, hostname, port } = new URL(base);
  assert.ok(hostname === "127.0.0.1" && port, `Expected a 127.0.0.1 origin with a port, got ${base}`);
  for (const colorScheme of ["light", "dark"]) {
    for (const width of [320, 390, 1440]) {
      for (const path of ["/", "/tools", "/voice"]) {
        const label = `${path} · ${colorScheme} · ${width}px`;
        const page = await browser.newPage({
          colorScheme,
          viewport: { width, height: 900 },
          serviceWorkers: "block",
        });
        try {
          const errors = [];
          page.on("pageerror", error => errors.push(error.stack || error.message));
          await page.route("**/*", route => {
            const url = new URL(route.request().url());
            return url.origin === origin || ["data:", "blob:"].includes(url.protocol)
              ? route.continue()
              : route.abort();
          });

          const response = await page.goto(new URL(path, base).href);
          assert.ok(response?.ok(), `${label} returned HTTP ${response?.status()}`);
          await page.evaluate(() => document.fonts.ready.then(() => undefined));
          const broken = await page.locator("img:visible").evaluateAll(async images => {
            // Include lazy images below the fold without scrolling the page.
            await Promise.allSettled(images.map(image => {
              image.loading = "eager";
              return image.decode();
            }));
            return images
              .filter(image => !image.complete || !image.naturalWidth)
              .map(image => image.currentSrc || image.src || image.outerHTML);
          });
          const { scrollWidth, clientWidth } = await page.evaluate(() => ({
            scrollWidth: document.documentElement.scrollWidth,
            clientWidth: document.documentElement.clientWidth,
          }));
          assert.deepEqual(errors, [], `${label} page errors`);
          assert.deepEqual(broken, [], `${label} broken visible images`);
          assert.ok(scrollWidth <= clientWidth, `${label} document width ${scrollWidth}px exceeds ${clientWidth}px`);
        } finally {
          await page.close();
        }
      }
    }
  }
}
