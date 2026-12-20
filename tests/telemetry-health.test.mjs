import test from "node:test";
import assert from "node:assert/strict";
import { health as app } from "../scripts/app-health.mjs";
import { health as voice } from "../scripts/analytics/voice-health.mjs";
import { QA_WINDOWS, outsideQa } from "../scripts/analytics/voice-dashboard.mjs";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";

test("health queries exclude local builds, audits and known QA windows", () => {
  const tiles = [...app, ...voice];
  assert.equal(new Set(tiles.map(t => t.name)).size, 13);
  for (const {query: {source}} of tiles) {
    assert.equal(source.kind, "HogQLQuery");
    for (const clause of ["properties.release != 'local'", "properties.audit_release IS NULL", outsideQa(QA_WINDOWS)])
      assert.ok(source.query.includes(clause), clause);
  }
});

test("health includes every live tool even without activity and separates missing results", () => {
  const sql = name => app.find(t => t.name.includes(name)).query.source.query;
  const catalog = sql("All tools");
  assert.match(catalog, /LEFT JOIN/);
  for (const t of TOOLS_CATALOG.filter(t => t.status === "live")) assert.ok(catalog.includes("'"+t.id+"'"));
  assert.match(sql("Failures"), /NOT IN \('sample','step'\).*INTERVAL 1 HOUR/);
  assert.match(sql("Missing client"), /argMax\(properties.client, properties.seq\)/);
});
