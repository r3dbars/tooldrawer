// Prepare an offline Image Generator browser check or worksheet or count consented reports.
// Run node scripts/flux-pilot.mjs --kit > check.html
// Run node scripts/flux-pilot.mjs --sheet > pilot.html
// Run node scripts/flux-pilot.mjs --summary < reports.jsonl
// See docs/flux-pilot.md for physical device checks and sharing rules.
import { readFileSync } from "node:fs";
import { isMain, readArgs, refuse } from "./args.mjs";
import { handheld } from "../src/tools/device.js";

const targets = ["mac_chrome", "windows_chrome", "iphone_safari", "android_chrome"];
const probes = ["not_run", "ok", "desktop", "inventory", "size", "low_memory", "opfs", "quota",
  "quota_unknown", "webgpu", "gpu_limit", "gpu_size", "gpu_test", "gpu_memory", "timeout", "unavailable", "worker"];
const checks = {
  consent: "No model request before approval",
  resume: "Cancelled download resumed from saved blocks",
  render: "First 512 × 512 picture appeared",
  quality: "Blue tool chest on wood, no obvious corruption",
  png: "Reopened saved PNG matches preview and dimensions",
  cancel: "Stopped render kept previous image and retry worked",
  reuse: "After restart, generated again without downloading weights",
  edit: "Reference edit changed chest to red and kept the scene",
  upscale: "Upscaler received the right picture",
  repair: "Damaged block repaired and generation succeeded",
  remove: "Model removed, saved PNG still opens",
};
const fields = {
  ram: ["unknown", "under_24", "24", "32", "over_32"],
  graphics: ["unknown", "unified", "integrated", "dedicated"],
  probe: probes,
  firstRender: ["unknown", "under_30s", "30_to_119s", "120s_plus"],
  ...Object.fromEntries(Object.keys(checks).map(key => [key, ["not_run", "pass", "fail", "blocked"]])),
};
const phoneFields = { gate: ["not_run", "desktop", "missed", "error"] };

export function summarize(input) {
  const counts = Object.fromEntries(targets.map(target => [target, {}]));
  for (const line of input.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    if (row?.version === 2) {
      const expected = portableReport(row.target, row.ram, row.graphics, row.probe, profiles);
      if (Object.keys(row).length !== Object.keys(expected).length ||
          Object.entries(expected).some(([key, value]) => row[key] !== value)) throw Error("Invalid report");
      const group = counts.portable ??= {};
      const results = group[row.target] ??= {};
      for (const key of ["reports", "probe." + row.probe, [row.ram, row.graphics, row.probe].join(".")])
        results[key] = (results[key] ?? 0) + 1;
      continue;
    }
    const index = targets.indexOf(row?.target);
    const phone = index >= 2;
    const schema = phone ? phoneFields : fields;
    if (index < 0 || row.version !== 1 || Object.keys(row).length !== Object.keys(schema).length + 2 ||
        Object.entries(schema).some(([key, options]) => !options.includes(row[key]))) throw Error("Invalid report");
    const group = counts[row.target];
    const add = key => { group[key] = (group[key] ?? 0) + 1; };
    add("reports");
    for (const key of Object.keys(schema)) add(key + "." + row[key]);
    if (phone || row.probe !== "ok") continue;
    const core = ["consent", "resume", "render", "quality", "png", "cancel", "reuse", "remove"];
    if (core.every(key => row[key] === "pass")) {
      add("corePassed");
      add("core." + row.ram + "." + row.graphics);
    }
    if (Object.keys(checks).every(key => row[key] === "pass")) {
      add("allChecksPassed");
      add("passed." + row.ram + "." + row.graphics);
    }
  }
  return counts;
}

function worksheet(targets, fields, checks, phoneFields, handheld, total) {
  const byId = id => document.getElementById(id);
  const target = byId("target");
  const form = byId("fields");
  const output = byId("report");
  for (const value of targets) target.add(new Option(value.replace("_", " "), value));
  let current;
  target.onchange = async () => {
    output.textContent = "";
    form.replaceChildren();
    const phone = targets.indexOf(target.value) >= 2;
    const row = current = { version: 1, target: target.value };
    byId("prepare").disabled = !target.value;
    if (!target.value) return;
    if (phone) {
      byId("prepare").disabled = true;
      row.gate = "error";
      try {
        if (!handheld()) row.gate = "missed";
        else {
          const result = await globalThis.probeFluxDevice({ handheld: true, size: 512, total });
          if (phoneFields.gate.includes(result.code)) row.gate = result.code;
        }
      } catch { /* keep the fixed error label */ }
      if (current !== row) return;
      form.textContent = "Phone exclusion check: " + row.gate + ". Stop here.";
      byId("prepare").disabled = false;
      return;
    }
    for (const [key, values] of Object.entries(fields)) {
      const label = document.createElement("label");
      label.textContent = checks[key] ?? key;
      const select = document.createElement("select");
      for (const value of values) select.add(new Option(value.replaceAll("_", " "), value));
      select.autocomplete = "off";
      row[key] = values[0];
      select.onchange = () => {
        output.textContent = "";
        row[key] = select.value;
      };
      label.append(select);
      form.append(label);
    }
  };
  byId("prepare").onclick = () => { output.textContent = JSON.stringify(current); };
  target.value = "";
}

const profiles = {
  target: ["mac_chromium", "windows_chromium"],
  ram: fields.ram,
  graphics: fields.graphics,
  probe: probes.filter(code => code !== "not_run"),
};

// Shared by the offline page and the batch reader. Do not serialize worker data directly.
function portableReport(target, ram, graphics, probe, profiles) {
  const labels = { target, ram, graphics, probe };
  for (const [key, value] of Object.entries(labels))
    if (!profiles[key].includes(value)) throw Error("Invalid report");
  return {
    version: 2, ...labels, size: 512, assumedStoredBytes: 0,
    download: "not_run", generation: "not_run", savedPng: "not_run",
  };
}

function portablePage(handheld, profiles, portableReport) {
  const byId = id => document.getElementById(id);
  const button = byId("check"), status = byId("status"), report = byId("report");
  const ua = navigator.userAgent;
  const target = /Windows NT/.test(ua) ? "windows_chromium" : /Macintosh/.test(ua) ? "mac_chromium" : null;
  if (!target || handheld() || !/Chrome\//.test(ua)) {
    status.textContent = "Use desktop Chrome on Windows or macOS. No check ran.";
    return;
  }
  const ram = byId("ram"), graphics = byId("graphics");
  let code;
  function review() {
    if (code) report.textContent = JSON.stringify(portableReport(target, ram.value, graphics.value, code, profiles));
  }
  for (const select of [ram, graphics]) {
    for (const value of profiles[select.id]) select.add(new Option(value.replaceAll("_", " "), value));
    select.value = "unknown";
    select.onchange = review;
  }
  button.disabled = false;
  button.onclick = () => {
    if (button.disabled) return;
    button.disabled = true;
    code = undefined;
    report.textContent = "";
    status.textContent = "Checking this browser…";
    let worker, url, done = false;
    const timer = setTimeout(() => finish({ code: "timeout", ok: false }), 20000);
    function finish(result) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      worker?.terminate();
      if (url) URL.revokeObjectURL(url);
      code = profiles.probe.includes(result?.code) && result.ok === (result.code === "ok") ? result.code : "worker";
      status.textContent = code === "ok"
        ? "Small checks passed. Verify free disk space separately. Generation may still run out of memory."
        : "Stopped (" + code + "). Local file restrictions can block checks. Leave browser protections on.";
      review();
      button.disabled = false;
    }
    try {
      url = URL.createObjectURL(new Blob([byId("worker").textContent], { type: "text/javascript" }));
      worker = new Worker(url);
      worker.onerror = worker.onmessageerror = () => finish();
      worker.onmessage = event => finish(event.data);
      worker.postMessage(null);
    } catch {
      finish();
    }
  };
}

export function kit() {
  const { total, source } = candidate();
  return `<!doctype html><html lang="en"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; worker-src blob:; script-src 'unsafe-inline'; style-src 'unsafe-inline'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Image Generator browser check</title>
<style>body{font:17px/1.5 system-ui;margin:2em auto;padding:0 1em;max-width:40em}
button,select{font:inherit;padding:.5em}label{display:block;margin:1em 0}
pre{white-space:pre-wrap;overflow-wrap:anywhere;user-select:all}</style>
<h1>Check this browser for Image Generator</h1>
<p>Allow 20 seconds. This checks browser space for a fresh ${(total / 1e9).toFixed(2)} GB model,
writes and removes a tiny temporary file, encodes a one-pixel PNG and tries a small GPU calculation
for the 512 × 512 settings. It stops at the first blocker.</p>
<p>No download, generation or saved image test. Nothing is sent. System details below are optional.</p>
<label>Memory (GB) <select id="ram" autocomplete="off"></select></label>
<label>Graphics <select id="graphics" autocomplete="off"></select></label>
<button id="check" disabled>Check this browser</button>
<p id="status" role="status"></p>
<p>Review the local report. Copy only this line if you agree to share it.</p>
<pre id="report"></pre>
<script id="worker" type="text/plain">${source}
self.onmessage = async () => {
  const { ok, code } = await self.probeFluxDevice({ handheld: false, total: ${total}, stored: 0, size: 512 });
  self.postMessage({ ok, code });
};
</script>
<script> (${portablePage})(${handheld}, ${JSON.stringify(profiles)}, ${portableReport});</script></html>`;
}

function candidate() {
  const read = name => readFileSync(new URL("../public/flux/" + name, import.meta.url), "utf8");
  const total = Object.values(JSON.parse(read("manifest.json")).files).reduce((sum, file) => sum + file.bytes, 0);
  if (!Number.isSafeInteger(total) || total <= 0) throw Error("Invalid model inventory");
  return { total, source: read("device.js") };
}

export function sheet() {
  const { total, source } = candidate();
  return `<!doctype html><html lang="en"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Image Generator pilot</title>
<style>body{font:17px/1.5 system-ui;margin:2em auto;padding:0 1em;max-width:42em}
label{display:flex;align-items:center;justify-content:space-between;gap:1em;border-bottom:1px solid #ccc}
button,select{font:inherit;padding:.55em;margin:.4em 0}pre{white-space:pre-wrap;overflow-wrap:anywhere}</style>
<h1>Image Generator pilot</h1>
<p>Use the pilot instructions. This sheet sends and saves nothing. Choosing a phone checks
local browser hints for desktop-only protection. Changing device clears answers.</p>
<label>Physical device<select id="target"><option value="">Choose</option></select></label>
<div id="fields"></div>
<button id="prepare" disabled>Review report</button>
<p>Sharing is optional. Only copy the line below if you agree to share it.</p>
<pre id="report"></pre>
<script>${source}
(${worksheet})(${[targets, fields, checks, phoneFields].map(value => JSON.stringify(value)).join(",")}, ${handheld}, ${total});
</script></html>`;
}

if (isMain(import.meta)) {
  const args = readArgs(null, import.meta, { kit: { type: "boolean" }, sheet: { type: "boolean" }, summary: { type: "boolean" } });
  if (Object.keys(args).length !== 1) refuse("Choose one mode.", import.meta);
  if (args.kit) console.log(kit());
  else if (args.sheet) console.log(sheet());
  else {
    try {
      console.log(JSON.stringify(summarize(readFileSync(0, "utf8")), null, 2));
    } catch {
      refuse("Cannot read pilot reports. Check each line locally.", import.meta);
    }
  }
}
