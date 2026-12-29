import assert from "node:assert/strict";
import test from "node:test";
import { issueTicket } from "../src/worker/panel-ticket.js";
import { newQaRun } from "../src/telemetry/qa-run.js";

for (const from of ["basic", "detailed", "unsigned detailed"]) for (const target of ["ordinary", "different audit", "same audit"]) {
  if (from === "unsigned detailed" && target === "same audit") continue;
  test(`card renewal during a run with ${from} reports to ${target} keeps attribution separate`, async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1800000000000 });
    const batches = [], made = [];
    let details;
    const globals = {
      self: globalThis, innerWidth: 800, window: { addEventListener() {} },
      navigator: { userAgent: "Linux Chrome/130" },
      document: {
        getElementById: id => id === details?.id ? details : null,
        body: { prepend(el) { details = el; } },
        createElement: () => {
          const el = { append() {}, setAttribute() {} };
          made.push(el);
          return el;
        },
      },
      fetch: async (_url, init) => {
        batches.push(JSON.parse(init.body));
        return new Response("{}", { status: 202 });
      },
    };
    for (const [key, value] of Object.entries(globals)) {
      const prior = Object.getOwnPropertyDescriptor(globalThis, key);
      Object.defineProperty(globalThis, key, { configurable: true, value });
      t.after(() => {
        if (prior) Object.defineProperty(globalThis, key, prior);
        else delete globalThis[key];
      });
    }
    const card = await import("../src/ui/metrics.js?" + crypto.randomUUID());
    const secret = crypto.randomUUID(), run = newQaRun();
    card.startMetrics("panel", true);
    card.opened("voice", "host");
    card.connected("ChatGPT", {});
    // Unsigned reports are ordinary use, so an ordinary first ticket goes on with them.
    const unsigned = from === "unsigned detailed", detailed = from !== "basic";
    if (!unsigned) card.acceptPanelTicket(await issueTicket(secret, Date.now(), "cursor", { audit: true, run }));
    // Only detailed reports carry the retry link and the workflow.
    if (detailed) {
      card.offerPanelMetrics({ append() {} });
      const share = made.find(el => el.className === "td-panel-metrics");
      share.checked = true;
      share.onchange();
    }
    const finish = card.begin("voice", "script");
    const model = card.modelTimer("kokoro");
    model.mark("fetch_start");
    const save = card.outcome("export", "voice"), play = card.mediaPlayback("voice");
    const starts = () => batches.flatMap(batch => Array.isArray(batch) ? batch : batch.events).filter(e => e.event === "run_started");
    const [start] = starts();
    t.mock.timers.tick(1);
    const next = await issueTicket(secret, Date.now(), "cursor", {
      audit: target !== "ordinary", run: target === "same audit" ? run : newQaRun(),
    });
    card.acceptPanelTicket(next);
    model.done();
    save("browser_started");
    play("play");
    finish("failed");
    t.mock.timers.tick(500);
    card.begin("voice", "script", { retry: true })("ready");
    t.mock.timers.tick(500);
    const renewed = batches.filter(batch => batch.ticket === next).flatMap(batch => batch.events);
    const same = target === "same audit" || (unsigned && target === "ordinary"), runs = renewed.filter(e => e.event.startsWith("run_"));
    assert.equal(runs.filter(e => e.run === start.run).length, same ? 1 : 0);
    const later = runs.filter(e => e.run !== start.run);
    assert.deepEqual(later.map(e => e.event), ["run_started", "run_finished"]);
    // The old run, and a model load that began in it, are never named in another test's reports.
    assert.equal(later[0].retry_of, same && detailed ? start.run : undefined);
    assert.equal(renewed.filter(e => e.event === "model_load").length, same ? 1 : 0);
    // Nor are a save or playback of the old result.
    for (const event of ["export", "playback"])
      assert.equal(renewed.filter(e => e.event === event).length, same ? 1 : 0, event);
    if (!same) assert.equal(JSON.stringify(renewed).includes(start.run), false);
    // A later step keeps its workflow in the same test run and starts a new one in another.
    const step = () => {
      card.begin("voice", "step")("ready");
      t.mock.timers.tick(500);
      return starts().at(-1);
    };
    assert.equal(step().workflow, detailed ? later[0].workflow : undefined);
    const last = await issueTicket(secret, Date.now(), "cursor", same && unsigned ? {} : { audit: true, run: same ? run : newQaRun() });
    card.acceptPanelTicket(last);
    const stepped = step();
    if (detailed) assert.equal(stepped.workflow, same ? start.workflow : stepped.run);
    // A load that begins after the change is reported from start to finish.
    const fresh = card.modelTimer("kokoro");
    fresh.mark("fetch_start");
    fresh.done();
    t.mock.timers.tick(500);
    assert.equal(batches.filter(batch => batch.ticket === last).flatMap(batch => batch.events)
      .filter(e => e.event === "model_load").length, 2);
  });
}
