export const intercepted = new WeakSet();
import { expect } from "@playwright/test";
export async function capture(page) {
  const events = [];
  // Fulfil both browser and panel requests locally. No vendor or real collector.
  await page.route(/\/api\/(panel-)?events$/, async (route) => {
    const req = route.request();
    if (req.method() === "POST") {
      expect(req.headers().referer).toBeUndefined();
      expect(req.headers().cookie).toBeUndefined();
      intercepted.add(req);
      const body = JSON.parse(req.postData());
      // Website basic diagnostics are on by default. These specs check detailed
      // reports, so they leave web basic events out; card events stay.
      events.push(...(body.events ?? body).filter(e => !(e?.basic && e.surface === "web")));
    }
    return route.fulfill({
      status: 202,
      headers: {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "POST",
        "access-control-allow-headers": "content-type",
      },
    });
  });
  return events;
}
