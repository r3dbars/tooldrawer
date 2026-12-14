import test from "node:test";
import assert from "node:assert/strict";
import {reviewLive} from "../scripts/voice-live.mjs";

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
