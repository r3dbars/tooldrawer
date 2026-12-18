import test from "node:test";
import assert from "node:assert/strict";
import { verifyProbe } from "../../scripts/voice/probe.mjs";

// A manifest as sendProbe saves it: six disposable v4 ids and the live release.
const RELEASE = "3f9c2a7e1b5d8046c2e9a1f7b3d5e8c0a4f6b2d9";
const PREVIOUS = "8e1d4b6a2c9f7053e1a8d4c6b2f9e7a1c3d5b8f0";
const manifest = {
  release: RELEASE,
  ids: [
    "0b6f3c2e-9a41-4d7e-8c15-2f7a9e3b6d01", "1c7a4d3f-0b52-4e8f-9d26-3a8b0f4c7e12",
    "2d8b5e4a-1c63-4f90-ae37-4b9c1a5d8f23", "3e9c6f5b-2d74-4a01-bf48-5cad2b6e9a34",
    "4fad7a6c-3e85-4b12-8a59-6dbe3c7fab45", "5abe8b7d-4f96-4c23-9b6a-7ecf4d8abc56",
  ],
};
// The six audit steps the collector accepted, in manifest order.
const STEPS = [["td_run_started", "script"], ["td_run_finished", "ready"], ["td_playback", "blocked"],
  ["td_playback", "started"], ["td_export", "requested"], ["td_export", "declined"]];

const rows = (audit = () => RELEASE) => STEPS.map(([event, action], i) =>
  ({ uuid: manifest.ids[i], event, action, release: "local", audit_release: audit(i) }));

// The PostHog connector prints taxonomy warnings, then the probe projection as pipe-delimited
// text with "(null)" for missing values. The probe query has no ORDER BY, so rows arrive shuffled.
const pipe = (list) => ["<taxonomy_warnings>", "Property audit_release has mixed types", "</taxonomy_warnings>",
  "uuid|event|action|release|audit_release",
  ...[...list].reverse().map((r) => [r.uuid, r.event, r.action, r.release, r.audit_release ?? "(null)"].join("|")),
].join("\n") + "\n";

// Only the blocked playback reaches Sentry, under the PostHog uuid without dashes.
const receipt = (release = RELEASE) =>
  [{ event_id: manifest.ids[2].replaceAll("-", ""), environment: "audit", release }];

test("control: a complete single-page pipe export with the live audit release verifies", () => {
  const r = verifyProbe(manifest, { results: pipe(rows()), hasMore: false }, receipt());
  assert.equal(r.ok, true);
  assert.equal(r.release, RELEASE);
  assert.deepEqual([r.expected, r.matched_posthog], [6, 6]);
  assert.deepEqual([r.sentry.failures, r.sentry.verified, r.sentry.ok], [1, 1, true]);
});

test("a paged pipe export is refused even when its page already holds all six rows", () => {
  const text = pipe(rows());
  for (const posthog of [
    { results: text, hasMore: true },
    { results: text, next: "https://us.posthog.com/api/projects/1/query/?offset=100" },
    { results: text, hasMore: true, next: "https://us.posthog.com/api/projects/1/query/?offset=100" },
  ]) assert.throws(() => verifyProbe(manifest, posthog, receipt()), /Incomplete vendor export/, JSON.stringify(Object.keys(posthog)));

  // A first page that stops mid-probe is refused for paging, not scored as a partial match.
  assert.throws(() => verifyProbe(manifest, { results: pipe(rows().slice(0, 3)), hasMore: true }, receipt()),
    /Incomplete vendor export/);
});

test("rows tagged with the previous audit release never verify the live release", () => {
  // Every row came from an earlier probe of PREVIOUS, with its own consistent Sentry receipt.
  const stale = verifyProbe(manifest, { results: pipe(rows(() => PREVIOUS)) }, receipt(PREVIOUS));
  assert.equal(stale.ok, false);
  assert.equal(stale.release, RELEASE);
  assert.equal(stale.matched_posthog, 0);

  // One stale row (the blocked playback) costs its PostHog match and its Sentry receipt.
  const one = verifyProbe(manifest, { results: pipe(rows((i) => i === 2 ? PREVIOUS : RELEASE)) }, receipt());
  assert.equal(one.ok, false);
  assert.equal(one.matched_posthog, 5);
  assert.equal(one.sentry.wrong_release, 1);
  assert.equal(one.sentry.verified, 0);
});

test("audit release look-alikes in the pipe export do not match", () => {
  for (const [label, audit] of [
    ["short sha", RELEASE.slice(0, 7)],
    ["upper case", RELEASE.toUpperCase()],
    ["missing", null],
    ["worker prefix", "audit-" + RELEASE],
  ]) {
    const r = verifyProbe(manifest, { results: pipe(rows(() => audit)) }, receipt());
    assert.equal(r.ok, false, label);
    assert.equal(r.matched_posthog, 0, label);
  }

  // A production row (real release, no audit_release) is not an audit receipt.
  const prod = rows().map((r) => ({ ...r, release: RELEASE, audit_release: null }));
  const r = verifyProbe(manifest, { results: pipe(prod) }, receipt());
  assert.equal(r.ok, false);
  assert.equal(r.matched_posthog, 0);
});

test("a correct PostHog export with a Sentry receipt from the previous release fails", () => {
  const r = verifyProbe(manifest, { results: pipe(rows()) }, receipt(PREVIOUS));
  assert.equal(r.matched_posthog, 6);
  assert.equal(r.sentry.wrong_release, 1);
  assert.equal(r.ok, false);
});

test("rereading the same audit uses a fixed time window and checks full Sentry connector results", async () => {
  const {probeQuery} = await import("../../scripts/voice/probe.mjs");
  const m = {...manifest, sent_at:Date.parse("2026-12-14T21:30:23Z")/1000};
  const a = probeQuery(m), b = probeQuery(m, 1);
  assert.notEqual(a,b);
  assert.equal(a.split(" --")[0],b.split(" --")[0]);
  assert.doesNotMatch(a,/now\(/);
  assert.throws(()=>probeQuery(m,-1));
  const error = {values:{id:receipt()[0].event_id,release:RELEASE,environment:"audit",timestamp:"2026-12-14T21:30:23Z"}};
  const prior = {values:{...error.values,timestamp:"2026-12-14T20:30:23Z"}};
  const run = exportData => verifyProbe(m,rows(),exportData);
  assert.equal(run({results:[prior,error]}).ok,true);
  assert.equal(run({results:[error,{values:{...error.values,id:m.ids[1].replaceAll("-","")}}]}).ok,false);
  for (const bad of [{results:[error],hasMore:true},{results:Array(25).fill(error)},{results:[{}]}])
    assert.throws(()=>run(bad));
});
