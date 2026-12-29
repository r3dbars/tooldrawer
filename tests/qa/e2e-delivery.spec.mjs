// Does a report from every live tool really arrive? For each tool, on the website and in a
// simulated chat card, against the public site: fail a run (its model download is blocked), press
// Retry, finish the run and save the result. Every request is marked as an audit probe of $QA_RUN
// and every event ID goes to $E2E_AUDIT_LOG. A collector reply is not proof of delivery, so look
// the IDs up afterwards:
//
//   export QA_RUN=$(node scripts/loop/qa-run.mjs) E2E_AUDIT_LOG=$(mktemp)
//   E2E_PROD=1 npx playwright test --config=tests/qa/e2e-delivery.config.mjs --grep "@cutout"
//   node scripts/qa/verify-delivery.mjs "$E2E_AUDIT_LOG" "$QA_RUN" --cells [--all]
//
// The website opts in to detailed reports, because only those name the run a retry repeats. The
// card keeps the default (basic). Text to Speech never makes new speech here: its retry fails too,
// and what it plays and saves is the recorded Draft check. A card has no recorded sample, so there
// it only fails and retries. Inputs are the site's own samples.
import { appendFile } from "node:fs/promises";
import { test, expect, rpc } from "./fixture.mjs";
import { intercepted } from "./capture-metrics.mjs";
import { liveTools } from "./live-tools.mjs";
import { EDIT_VIDEO_READY, EDIT_VIDEO_SAVE, reopenVideoSample } from "./helpers/video.mjs";
import { WIDE_CLIP } from "./helpers/reframe.mjs";
import { FAILURE, SUCCESS, settledWeb } from "../../scripts/qa/telemetry-coverage.mjs";

const SITE = "https://tooldrawer.app";
const AUDIT = { "x-tooldrawer-probe": "audit", "x-tooldrawer-qa-run": process.env.QA_RUN };
const CLAUDE_ORIGIN = "https://3da28b88c7427c8a7884cee6973cfb50.claudemcpcontent.com";
const SCRIPT = "A yellow sail crossed the quiet harbor.";
const VIDEO = ["add-captions", "edit-video", "reframe-video"];

// Relay every report as an audit probe and keep what the collector accepted.
async function relay(page) {
  const events = [], accepted = new Set(), refused = [];
  let pending = 0;
  // A keepalive report sent as the page closes skips routing and would miss the audit header.
  await page.addInitScript(() => {
    const send = self.fetch;
    self.fetch = function (input, init) {
      if (init?.keepalive && /\/api\/(panel-)?events$/.test(String(input))) init = { ...init, keepalive: false };
      return send.call(this, input, init);
    };
  });
  await page.route(url => url.origin === SITE, route =>
    route.fallback({ headers: { ...route.request().headers(), ...AUDIT } }));
  await page.route(/\/cdn-cgi\/rum/, route => {
    intercepted.add(route.request());
    return route.abort();
  });
  await page.route(/\/api\/(panel-)?events$/, async route => {
    const req = route.request();
    if (req.method() !== "POST") return route.fallback();
    intercepted.add(req);
    const body = req.postDataJSON(), list = body.events ?? body, card = !!body.events;
    for (const e of list) if (!events.some(x => x.id === e.id)) events.push(e);
    pending++;
    try {
      const response = await route.fetch({ headers: { ...req.headers(), ...AUDIT, origin: card ? CLAUDE_ORIGIN : SITE } });
      if (response.status() === 202 && Number(response.headers()["x-accepted-events"]) === list.length)
        for (const e of list) accepted.add(e.id);
      // The page sends a rate-limited batch again.
      else if (response.status() !== 429) refused.push(response.status());
      await route.fulfill({ response });
    } catch {
      await route.abort().catch(() => {});
    } finally { pending--; }
  });
  return { events, refused, waiting: () => pending + events.filter(e => !accepted.has(e.id)).length };
}

// Everything but the site itself fails while `network.blocked`, as with a content blocker.
async function blockable(page) {
  const network = { blocked: true };
  await page.route(url => url.protocol === "https:" && url.origin !== SITE,
    route => network.blocked ? route.abort("blockedbyclient") : route.fallback());
  return network;
}

async function website(page, id) {
  const marks = "td_probe=audit&td_qa_run=" + process.env.QA_RUN;
  await page.goto("/support?" + marks + "#usage");
  await page.locator("#usage-choice").check();
  await page.goto("/" + id + "?" + marks);
  return { root: page.locator(`main[data-panel="${id}"]`), confirm: async () => {} };
}

async function card(page, request, id) {
  const headers = { ...AUDIT, "User-Agent": "Claude-audit" };
  const { resources } = await rpc(request, "resources/list", {}, headers);
  const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri }, headers);
  const result = await rpc(request, "tools/call", id === "voice"
    ? { name: "read_aloud", arguments: { text: SCRIPT } }
    : { name: "open_tool", arguments: { tool_id: id } }, headers);
  expect(result?._meta?.["tooldrawer/report"], "production signs a reporting ticket").toBeTruthy();
  await page.goto("/health");
  await page.setContent('<style>body{margin:0}iframe{width:100%;height:100vh;border:0}</style><iframe></iframe>');
  await page.evaluate(({ html, result }) => {
    const frame = document.querySelector("iframe");
    window.addEventListener("message", event => {
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
      const { id, method, params } = event.data;
      const send = message => event.source.postMessage({ jsonrpc: "2.0", ...message }, "*");
      if (method === "ui/notifications/initialized") send({ method: "ui/notifications/tool-result", params: result });
      if (id != null) send({ id, result: method === "ui/initialize" ? {
        protocolVersion: params.protocolVersion, hostInfo: { name: "Local QA", version: "1" },
        hostCapabilities: { updateModelContext: { structuredContent: {} }, downloadFile: {} }, hostContext: {},
      } : {} });
    });
    frame.srcdoc = html;
  }, { html: contents[0].text, result });
  const app = page.frameLocator("iframe");
  return {
    root: app.locator(`main[data-panel="${id}"]`),
    confirm: () => app.getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Save", exact: true }).click({ timeout: EDIT_VIDEO_SAVE }),
  };
}

const press = (root, name) => root.getByRole("button", { name, exact: true }).filter({ visible: true }).first();
const saveButton = (root, id) => id === "transcribe" ? root.locator("#tx-txtBtn")
  : id === "voice" ? root.locator("#v-wavBtn")
  : root.getByRole("button", { name: /^Save / }).filter({ visible: true }).first();

for (const { id } of liveTools) for (const surface of ["website", "card"]) {
  const saves = !(id === "voice" && surface === "card");
  test(`@${id} ${surface}: a failed run${saves ? ", its retry and a save are all" : " and its retry are both"} reported`, { tag: "@delivery" }, async ({ page, request, modelOrigin }) => {
    test.setTimeout(EDIT_VIDEO_READY + EDIT_VIDEO_SAVE + 120_000);
    // QA_MODEL_CACHE=1 redirects model files to this computer. Chrome refuses that to a public page
    // without this permission, and the video models have no second address to fall back to.
    if (modelOrigin) await page.context().grantPermissions(["local-network-access"], { origin: SITE });
    const reports = await relay(page), network = await blockable(page);
    const { root, confirm } = surface === "website" ? await website(page, id) : await card(page, request, id);
    await expect(root).toBeVisible({ timeout: 30_000 });
    const mine = event => reports.events.filter(e => e.event === event && e.tool === id);
    const ended = labels => mine("run_finished").filter(e => labels.includes(e.action)).length;
    const wait = VIDEO.includes(id) ? EDIT_VIDEO_READY : 300_000;
    // The receipt says passed only when everything below did.
    let status = "failed";
    const steps = async () => {
      if (id === "voice" && surface === "website") {
        await root.locator("#v-editBtn").click();
        await root.locator("#v-editor").fill(SCRIPT);
        await root.locator("#v-editBtn").click();
      }
      if (id === "voice") await root.locator("#v-playBtn").click();
      else if (id === "transcribe") await root.locator("#tx-sampleBtn").click();
      // The video samples have prepared results. Only uploads need a model.
      else if (id === "edit-video") {
        await press(root, "Try a sample").click();
        await expect.poll(() => ended(SUCCESS), { timeout: wait }).toBe(1);
        await reopenVideoSample(root);
      } else if (VIDEO.includes(id)) await root.locator("input[type=file]").setInputFiles(WIDE_CLIP);
      else await press(root, "Try a sample").click();
      await expect.poll(() => ended(FAILURE), { message: "the blocked run failed", timeout: 180_000 }).toBe(1);

      const completed = ended(SUCCESS);
      if (id !== "voice") network.blocked = false;
      await press(root, id === "voice" ? /^(Read aloud again|Play)/ : / again$/).click();
      if (id === "voice") {
        await expect.poll(() => ended(FAILURE), { message: "the retry failed too", timeout: 180_000 }).toBe(2);
        if (!saves) return;
        // Pick the recording before the network returns, so the typed script is never spoken.
        await root.locator("#v-examples").click();
        await root.locator('[data-sample="draft"]').click();
        network.blocked = false;
        await root.locator("#v-playBtn").click();
      }
      const failures = ended(FAILURE);
      await expect.poll(() => ended(SUCCESS) + ended(FAILURE) - failures, { message: "the retry ended", timeout: wait }).toBeGreaterThan(completed);
      expect(ended(FAILURE), "the unblocked retry did not fail").toBe(failures);

      if (id === "edit-video") await press(root, "Remove fillers").click();
      const save = saveButton(root, id);
      await expect(save).toBeEnabled({ timeout: wait });
      await save.click();
      await confirm();
      const done = surface === "website" ? "browser_started" : "host_confirmed";
      await expect.poll(() => mine("export").map(e => e.action), { message: "the save was reported", timeout: EDIT_VIDEO_SAVE }).toContain(done);
      await expect.poll(() => settledWeb(reports.events, id), { timeout: 60_000 }).toBe(true);
    };
    try {
      await steps();
      await expect.poll(reports.waiting, { message: "every report was accepted", timeout: 45_000 }).toBe(0);
      expect(reports.refused, "batches the collector refused").toEqual([]);
      status = "passed";
    } finally {
      test.info().annotations.push({ type: "reports", description: `${reports.events.length} sent, ${reports.waiting()} not accepted` });
      if (process.env.E2E_AUDIT_LOG) await appendFile(process.env.E2E_AUDIT_LOG, reports.events.map(e => JSON.stringify({
        test: id + " " + surface, status, id: e.id, event: "td_" + e.event, action: e.action, tool: e.tool, surface: e.surface })).join("\n") + "\n");
    }
  });
}

// A person who changes their mind: the model download never answers, so the run is still working
// when Cancel is pressed. It must be reported once, as cancelled, and never as a failure.
for (const { id } of liveTools) for (const surface of ["website", "card"]) {
  test(`@${id} ${surface}: a cancelled run is reported once`, { tag: "@cancel" }, async ({ page, request }) => {
    test.setTimeout(150_000);
    const reports = await relay(page);
    // Everything outside the site hangs, except the host's visitor counter: the page waits for that
    // script before it counts as loaded, and it is not part of a run.
    await page.route(url => url.protocol === "https:" && url.origin !== SITE, route =>
      new URL(route.request().url()).hostname === "static.cloudflareinsights.com" ? route.abort() : undefined);
    const { root } = surface === "website" ? await website(page, id) : await card(page, request, id);
    await expect(root).toBeVisible({ timeout: 30_000 });
    const mine = event => reports.events.filter(e => e.event === event && e.tool === id);
    let status = "failed";
    try {
      if (id === "voice") {
        if (surface === "website") {
          await root.locator("#v-editBtn").click();
          await root.locator("#v-editor").fill(SCRIPT);
          await root.locator("#v-editBtn").click();
        }
        await root.locator("#v-playBtn").click();
      } else if (id === "transcribe") await root.locator("#tx-sampleBtn").click();
      else if (VIDEO.includes(id)) await root.locator("input[type=file]").setInputFiles(WIDE_CLIP);
      else await press(root, "Try a sample").click();
      await expect.poll(() => mine("run_started").length, { message: "the run started", timeout: 45_000 }).toBe(1);
      await root.getByRole("button", { name: /^Cancel( model download)?$/ }).filter({ visible: true }).first().click();
      await expect.poll(() => mine("run_finished").map(e => e.action), { message: "the cancel was reported", timeout: 30_000 }).toEqual(["cancelled"]);
      // Give a second or a wrong ending time to appear.
      await page.waitForTimeout(2000);
      expect(mine("run_finished").map(e => e.action)).toEqual(["cancelled"]);
      expect(mine("run_finished")[0].run).toBe(mine("run_started")[0].run);
      await expect.poll(reports.waiting, { message: "every report was accepted", timeout: 45_000 }).toBe(0);
      expect(reports.refused, "batches the collector refused").toEqual([]);
      status = "passed";
    } finally {
      if (process.env.E2E_AUDIT_LOG) await appendFile(process.env.E2E_AUDIT_LOG, reports.events.map(e => JSON.stringify({
        test: id + " " + surface + " cancel", status, id: e.id, event: "td_" + e.event, action: e.action, tool: e.tool, surface: e.surface })).join("\n") + "\n");
    }
  });
}
