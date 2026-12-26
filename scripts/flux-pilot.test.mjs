import test from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { spawnSync } from "node:child_process";
import { sheet, summarize } from "./flux-pilot.mjs";

function page(userAgent) {
  const element = () => ({
    children: [],
    add(child) { this.children.push(child); },
    append(child) { this.children.push(child); },
    replaceChildren() { this.children = []; },
  });
  const ids = { target: element(), prepare: element(), fields: element(), report: element() };
  const html = sheet();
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
