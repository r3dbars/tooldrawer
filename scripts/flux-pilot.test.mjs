import test from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { spawnSync } from "node:child_process";
import { kit, sheet, summarize } from "./flux-pilot.mjs";

function page(userAgent, standard = false) {
  const element = () => ({
    children: [],
    add(child) { this.children.push(child); },
    append(child) { this.children.push(child); },
    replaceChildren() { this.children = []; },
  });
  const ids = { target: element(), prepare: element(), fields: element(), report: element() };
  const html = sheet(standard);
  assert.match(html, /default-src 'none'/);
  runInNewContext(html.match(/<script>([\s\S]+)<\/script>/)[1], {
    document: { getElementById: id => ids[id], createElement: element },
    navigator: { userAgent }, AbortController, setTimeout, clearTimeout,
    Option: class { constructor(text, value) { this.value = value; } },
  });
  return ids;
}

test("synthetic phone worksheet runs the real exclusion branch without storage or GPU", async () => {
  for (const [target, ua, gate] of [["iphone_safari", "iPhone", "desktop"], ["android_chrome", "Android", "desktop"],
    ["iphone_safari", "Macintosh", "missed"]]) {
    const ui = page(ua);
    ui.target.value = target;
    await ui.target.onchange();
    ui.prepare.onclick();
    assert.deepEqual(JSON.parse(ui.report.textContent), { version: 1, target, gate });
    assert.equal(summarize(ui.report.textContent)[target]["gate." + gate], 1);
  }
});

test("preflight, partial, failed and complete desktop reports remain distinct", async () => {
  for (const target of ["mac_chrome", "windows_chrome"]) {
    const ui = page("Chrome");
    ui.target.value = target;
    await ui.target.onchange();
    const reports = [];
    function capture() {
      ui.prepare.onclick();
      reports.push(ui.report.textContent);
    }
    function choose(select, value) {
      select.value = value;
      select.onchange();
      assert.equal(ui.report.textContent, "");
    }
    const selects = ui.fields.children.map(label => label.children[0]);
    choose(selects[2], "ok");
    capture();
    for (const select of selects.slice(4)) choose(select, "pass");
    capture();
    choose(selects.at(-2), "not_run");
    capture();
    choose(selects.at(-1), "blocked");
    capture();
    choose(selects.at(-1), "fail");
    capture();
    const counts = summarize(reports.join("\n"))[target];
    assert.equal(counts.reports, 5);
    assert.equal(counts.corePassed, 2);
    assert.equal(counts.allChecksPassed, 1);
    assert.equal(counts["remove.fail"], 1);
    assert.equal(counts["remove.blocked"], 1);
    assert.equal(counts["png.not_run"], 1);
  }
});

test("reject unknown fields, wrong targets, raw errors and incomplete reports without echoing input", () => {
  const row = { version: 1, target: "iphone_safari", gate: "desktop" };
  for (const bad of [{ ...row, name: "private" }, { ...row, target: "__proto__" },
    { ...row, gate: "private" }, { ...row, target: "mac_chrome" }, { ...row, version: 2 }]) {
    assert.throws(() => summarize(JSON.stringify(bad)));
  }
  const result = spawnSync(process.execPath, ["scripts/flux-pilot.mjs", "--summary"], {
    input: JSON.stringify(row) + "\nprivate", encoding: "utf8",
  });
  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.doesNotMatch(result.stderr, /private/);
});

function desktop(userAgent, blocked = false, standard = false) {
  const html = kit(standard);
  assert.match(html, /default-src 'none'; worker-src blob:/);
  assert.doesNotMatch(html, /https?:|fetch\(|\.safetensors|XMLHttpRequest|sendBeacon/);
  const ids = Object.fromEntries(["check", "status", "report", "worker", "ram", "graphics"]
    .map(id => [id, { id, disabled: true, add() {} }]));
  ids.worker.textContent = html.match(/<script id="worker" type="text\/plain">([\s\S]+?)<\/script>/)[1];
  const workers = [];
  runInNewContext(html.match(/<script>([\s\S]+?)<\/script>/)[1], {
    document: { getElementById: id => ids[id] },
    navigator: { userAgent }, Option: class {}, Blob,
    URL: {
      createObjectURL(blob) { ids.blob = blob; return "blob:test"; },
      revokeObjectURL(url) { assert.equal(url, "blob:test"); ids.revoked = true; },
    },
    Worker: class {
      constructor() {
        if (blocked) throw Error("private path");
        workers.push(this);
      }
      postMessage() {}
      terminate() { this.stopped = true; }
    },
    setTimeout(callback) { ids.timeout = callback; }, clearTimeout() {},
  });
  return { ...ids, ids, workers };
}

test("portable kit runs the embedded worker against synthetic low memory and quota profiles", async () => {
  for (const [os, target, memory, probe] of [
    ["Macintosh", "mac_chromium", 4, "low_memory"],
    ["Windows NT", "windows_chromium", 8, "quota"],
  ]) {
    const ui = desktop(os + " Chrome/123 private");
    assert.equal(ui.workers.length, 0);
    ui.check.onclick();
    const worker = ui.workers[0];
    const context = {
      navigator: {
        deviceMemory: memory, locks: { request() {} },
        storage: { getDirectory() { assert.fail(); }, estimate: () => ({ quota: 1024, usage: 0 }) },
      },
      crypto: { subtle: { digest() {} }, randomUUID() {}, getRandomValues() {} },
      OffscreenCanvas: class { getContext() {} convertToBlob() {} },
      AbortController, setTimeout, clearTimeout,
      postMessage(data) { worker.onmessage({ data }); },
    };
    context.self = context;
    runInNewContext(await ui.ids.blob.text(), context);
    await context.onmessage();
    assert.ok(worker.stopped && ui.ids.revoked);
    assert.deepEqual(JSON.parse(ui.report.textContent), {
      version: 2, target, ram: "unknown", graphics: "unknown", probe,
      size: 512, assumedStoredBytes: 0, download: "not_run", generation: "not_run", savedPng: "not_run",
    });
  }
});

test("simulated success counts only as portable preflight and cannot include private details", () => {
  const lines = [];
  for (const [os, ram, graphics] of [["Macintosh", "16", "unified"], ["Macintosh", "24", "unified"], ["Windows NT", "32", "dedicated"],
    ["Windows NT", "under_24", "integrated"]]) {
    const ui = desktop(os + " Chrome/123 private");
    ui.check.onclick();
    ui.workers[0].onmessage({ data: { ok: true, code: "ok", message: "private", adapter: "private" } });
    ui.ram.value = ram;
    ui.graphics.value = graphics;
    ui.graphics.onchange();
    assert.doesNotMatch(ui.report.textContent + ui.status.textContent, /private/);
    lines.push(ui.report.textContent);
  }
  const counts = summarize(lines.join("\r\n"));
  assert.deepEqual(counts.mac_chrome, {});
  assert.deepEqual(counts.windows_chrome, {});
  assert.equal(counts.portable.mac_chromium["16.unified.ok"], 1);
  assert.equal(counts.portable.mac_chromium["24.unified.ok"], 1);
  assert.equal(counts.portable.windows_chromium["probe.ok"], 2);
  assert.equal(counts.portable.windows_chromium["under_24.integrated.ok"], 1);
  for (const patch of [{ savedPng: "pass" }, { generation: "pass" }, { probe: "private" },
    { target: "__proto__" }, { adapter: "private" }, { size: 1024 }, { ram: 24 }])
    assert.throws(() => summarize(JSON.stringify({ ...JSON.parse(lines[0]), ...patch })), /Invalid report/);
});

test("portable kit fails closed on blocked, stale and unexpected worker results", () => {
  for (const ua of ["Android Chrome/123", "Macintosh Safari/123", "Linux Chrome/123"])
    assert.equal(desktop(ua).check.disabled, true);
  const blocked = desktop("Windows NT Chrome/123", true);
  blocked.check.onclick();
  assert.equal(JSON.parse(blocked.report.textContent).probe, "worker");
  assert.ok(blocked.ids.revoked);
  const ui = desktop("Macintosh Chrome/123");
  ui.check.onclick();
  ui.check.onclick();
  assert.equal(ui.workers.length, 1);
  ui.ids.timeout();
  assert.equal(JSON.parse(ui.report.textContent).probe, "timeout");
  ui.check.onclick();
  ui.workers[0].onmessage({ data: { code: "ok", ok: true } });
  assert.equal(ui.report.textContent, "");
  ui.workers[1].onmessage({ data: { code: "ok", ok: false } });
  assert.equal(JSON.parse(ui.report.textContent).probe, "worker");
});

test("first-image worksheet to CLI keeps Mac tiers, Windows graphics and blockers separate", async () => {
  const lines = [];
  for (const [ram, graphics, probe, png] of [
    ["16", "unified", "ok", "pass"], ["24", "unified", "gpu_limit", "not_run"],
    ["32", "unified", "ok", "fail"], ["16", "integrated", "ok", "blocked"],
    ["32", "dedicated", "ok", "pass"], ["24", "dedicated_nvidia", "ok", "pass"],
    ["32", "dedicated_amd", "ok", "fail"], ["under_24", "unified", "ok", "pass"],
  ]) {
    const ui = page("Chrome");
    ui.target.value = graphics === "unified" ? "mac_chrome" : "windows_chrome";
    await ui.target.onchange();
    const answers = [ram, graphics, probe];
    if (probe === "ok") answers.push("30_to_119s", "pass", "not_run", "pass", "pass", png);
    answers.forEach((value, i) => {
      const select = ui.fields.children[i].children[0];
      assert.ok(select.children.some(option => option.value === value));
      select.value = value;
      select.onchange();
    });
    ui.prepare.onclick();
    lines.push(ui.report.textContent);
  }
  const result = spawnSync(process.execPath, ["scripts/flux-pilot.mjs", "--summary"], {
    input: lines.join("\r\n"), encoding: "utf8",
  });
  assert.equal(result.status, 0);
  const { mac_chrome: mac, windows_chrome: pc, desktop: matrix } = JSON.parse(result.stdout);
  assert.equal(matrix.mac_16.firstPng, 1);
  assert.equal(matrix.mac_24.probeOk, 0);
  assert.equal(matrix.mac_32.firstPng, 0);
  assert.equal(matrix.windows_integrated.firstPng, 0);
  assert.equal(matrix.windows_dedicated_nvidia.firstPng, 1);
  assert.equal(matrix.windows_dedicated_amd.firstPng, 0);
  assert.equal(matrix.other.firstPng, 2);
  for (const [key, cell] of Object.entries(matrix)) {
    assert.equal(cell.worksheets, key === "other" ? 2 : 1);
    assert.equal(cell.corePassed, 0);
    assert.equal(cell.portableReports, 0);
  }
  assert.equal(mac["first.16.unified.passed"], 1);
  assert.equal(mac["first.24.unified.probe.gpu_limit"], 1);
  assert.equal(mac["first.32.unified.png.fail"], 1);
  assert.equal(pc["first.16.integrated.png.blocked"], 1);
  assert.equal(pc["first.32.dedicated.time.30_to_119s"], 1);
  assert.equal(pc["first.32.dedicated.passed"], 1);
  assert.equal(mac.corePassed, undefined);
  assert.equal(pc.corePassed, undefined);
  for (const key of ["consent", "quality", "render", "png", "probe"]) {
    const row = { ...JSON.parse(lines[0]), [key]: key === "probe" ? "quota" : "fail" };
    assert.equal(summarize(JSON.stringify(row)).mac_chrome["first.16.unified.passed"], undefined);
  }
});

test("Standard desktop kit, worksheet and CLI separate portable probes from same-run PNG evidence", async () => {
  const lines = [];
  for (const graphics of ["integrated", "dedicated_nvidia", "dedicated_amd"]) {
    const ui = desktop("Windows NT Chrome/123", false, true);
    ui.check.onclick();
    ui.workers[0].onmessage({ data: { ok: true, code: "ok" } });
    ui.graphics.value = graphics;
    ui.graphics.onchange();
    lines.push(ui.report.textContent);
  }
  const form = page("Chrome", true);
  assert.deepEqual(form.target.children.map(option => option.value), ["mac_chrome", "windows_chrome"]);
  form.target.value = "windows_chrome";
  await form.target.onchange();
  const answers = ["32", "dedicated_amd", "ok", "under_30s"];
  form.fields.children.forEach(({ children: [select] }, i) => {
    select.value = answers[i] ?? "pass";
    select.onchange();
  });
  form.prepare.onclick();
  lines.push(form.report.textContent);
  for (const line of lines) {
    assert.equal(JSON.parse(line).model, "q4");
    assert.throws(() => summarize(line), /Invalid report/);
    const original = JSON.parse(line);
    delete original.model;
    assert.throws(() => summarize(line + "\n" + JSON.stringify(original), true), /Invalid report/);
  }
  const result = spawnSync(process.execPath, ["scripts/flux-pilot.mjs", "--standard", "--summary"], {
    input: lines.join("\n"), encoding: "utf8",
  });
  assert.equal(result.status, 0);
  const { model, desktop: matrix } = JSON.parse(result.stdout);
  assert.equal(model, "q4");
  assert.deepEqual(matrix.windows_dedicated_amd, {
    portableReports: 1, portableOk: 1, worksheets: 1, probeOk: 1, firstPng: 1, corePassed: 1, allChecksPassed: 1,
  });
  assert.equal(matrix.windows_integrated.portableOk, 1);
  assert.equal(matrix.windows_dedicated_nvidia.firstPng, 0);
  assert.equal(matrix.mac_32.worksheets, 0);
  const row = JSON.parse(lines.at(-1));
  for (const patch of [{ model: "q8" }, { graphics: "private adapter" }, { extra: "private" }])
    assert.throws(() => summarize(JSON.stringify({ ...row, ...patch }), true), /Invalid report/);
});
