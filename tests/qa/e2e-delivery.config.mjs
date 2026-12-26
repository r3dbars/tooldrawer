// The delivery check alone, against the public site (e2e-delivery.spec.mjs says how to run it).
// Its own config, so `--config=tests/qa/e2e-prod.config.mjs` keeps running the same tests.
import prod from "./e2e-prod.config.mjs";

export default { ...prod, testMatch: ["e2e-delivery.spec.mjs"], testIgnore: [] };
