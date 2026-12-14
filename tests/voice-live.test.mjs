import test from "node:test";
import assert from "node:assert/strict";
import {liveArgs, reviewLive} from "../scripts/voice-live.mjs";

function fixture() {
  const release = "a".repeat(40), build = "b".repeat(12);
  const recipes = {};
  for (const [i,recipe] of ["nova","george","retry"].entries()) {
    const at = sec => new Date(i*60000+sec*1000).toISOString();
    recipes[recipe] = {recipe,sha:release,from:at(0),to:at(30),build_required:build,
      build_rows:{matched:4,missing:0,mismatched:0},panel_checks_passed:true,failed_checks:[],
      out_of_scope:0,controls_required:recipe!=="retry",linked_starts:0,
      runs:[{time:at(2),confirmed:1,audio_s:22},{time:at(10),confirmed:1,audio_s:6}]};
  }
  const file = duration_s => ({ok:true,format:{duration_s},sha256:{pcm:String(duration_s)}});
  return {release, build, recipes, audio:{nova:file(5.925),george:file(22.225)},
    vendor:{release,ok:true,expected:6,matched_posthog:6,sentry:{ok:true,failures:1,verified:1}}};
}
test("live receipts preserve unlinked starts and reject mixed proof",()=>{
  const result = reviewLive(fixture());
  assert.equal(result.receipts_agree, true);
  assert.equal(result.recipes_with_linked_starts, 0);
  assert.equal(result.link_required, false);
  assert.equal(result.recipes_with_verified_links, 0);
  for (const mutate of [
    d => d.recipes.nova.sha = "b".repeat(40),
    d => d.recipes.retry.build_rows.missing++,
    d => d.recipes.george.controls_required = false,
    d => d.recipes.nova.to = d.recipes.george.to,
    d => d.vendor.sentry.verified = 0,
    d => d.audio.george = d.audio.nova,
    d => d.audio.nova.format.duration_s = 12
  ]) {
    const f = fixture();
    mutate(f);
    assert.equal(reviewLive(f).receipts_agree, false);
  }
});

// Each recipe as scored by voice.mjs --require-link: one offer handed once,
// by host.linked or host.result, to one linked start and finish.
function linkedFixture() {
  const f = fixture();
  for (const [key,r] of Object.entries(f.recipes)) Object.assign(r, {link_required:true, linked_starts:1,
    link_rows:{offers:1, results:+(key === "george"), linked:+(key !== "george"), starts:1, finishes:1}});
  return f;
}
test("--require-link needs every recipe scored and passed with a verified link", () => {
  const plain = reviewLive({...fixture(), requireLink:true});
  assert.equal(plain.receipts_agree, false);
  assert.deepEqual(Object.keys(plain.checks).filter(k => !plain.checks[k]), ["nova_link","george_link","retry_link"]);
  assert.equal(reviewLive(linkedFixture()).receipts_agree, true);
  const linked = reviewLive({...linkedFixture(), requireLink:true});
  assert.equal(linked.receipts_agree, true);
  assert.equal(linked.link_required, true);
  assert.equal(linked.recipes_with_verified_links, 3);
  for (const mutate of [
    d => d.recipes.retry.link_required = false,
    d => d.recipes.retry.linked_starts = 0,
    d => d.recipes.nova.link_rows = null,
    d => d.recipes.george.link_rows.linked = 1,
    d => d.recipes.nova.link_rows.linked = 0,
    d => d.recipes.nova.link_rows.starts = 2,
    d => d.recipes.retry.link_rows.finishes = 0,
    d => d.recipes.george.link_rows.offers = 2,
  ]) {
    const f = linkedFixture();
    mutate(f);
    const r = reviewLive({...f, requireLink:true});
    assert.equal(r.receipts_agree, false, String(mutate));
    assert.equal(r.recipes_with_verified_links, 2, String(mutate));
  }
  assert.throws(() => reviewLive({...linkedFixture(), requireLink:"yes"}));
});

test("the command line takes --require-link only as an exact optional flag", () => {
  const dir = "evidence", release = "a".repeat(40), build = "b".repeat(12);
  assert.deepEqual(liveArgs([dir, release, build]), {dir, release, build, requireLink:false});
  assert.deepEqual(liveArgs([dir, release, build, "--require-link"]), {dir, release, build, requireLink:true});
  assert.deepEqual(liveArgs(["--require-link", dir, release, build]), {dir, release, build, requireLink:true});
  for (const argv of [[dir, release, build, "--require-links"], [dir, release, build, "--require-link=1"],
    [dir, release, build, "extra"], [dir, release], []])
    assert.throws(() => liveArgs(argv), /--require-link/, argv.join(" "));
});
