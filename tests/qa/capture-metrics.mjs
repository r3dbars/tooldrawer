export const intercepted = new WeakSet();
// The signed ticket a card sent each captured event with, so a test can replay it
// through the same collector endpoint (/api/panel-events) the card used.
export const ticketOf = new WeakMap();
import { expect } from "@playwright/test";
// The production collector answers an audit probe with X-ToolDrawer-Probe:
// audit, and the page then adds probe:"audit" to every later event. The
// collector removes the mark before validation, so a test checks it here and
// reads the event without it. Locally nothing sets the mark.
// A marked event may also name this QA run (qa_run); it must be this run's id.
export function withoutAuditMark(event, prod) {
  if (!event || typeof event !== "object" || !(Object.hasOwn(event, "probe") || Object.hasOwn(event, "qa_run"))) return event;
  expect(prod, "probe mark outside a production audit run: " + JSON.stringify(event)).toBe(true);
  expect(event.probe, "probe mark").toBe("audit");
  if (Object.hasOwn(event, "qa_run")) expect(event.qa_run, "QA run mark").toBe(process.env.QA_RUN);
  const { probe, qa_run, ...rest } = event;
  return rest;
}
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
      const sent = (body.events ?? body).filter(e => !(e?.basic && e.surface === "web"));
      if (body.ticket) for (const e of sent) if (e && typeof e === "object") ticketOf.set(e, body.ticket);
      events.push(...sent);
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
