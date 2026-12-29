// The website builds with stand-ins for run-outcome.js. A name metrics.js or app.js
// imports without one breaks the build, and no unit test loads the built pages.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { siteOutcomes } from "../scripts/site-outcomes.mjs";

test("the website has a stand-in for every name it takes from run-outcome.js", async () => {
  let load;
  siteOutcomes.setup({ onLoad: (_, fn) => { load = fn; } });
  const standIns = await import("data:text/javascript," + encodeURIComponent(load().contents));
  for (const file of ["metrics.js", "app.js"]) {
    const source = readFileSync(new URL("../src/ui/" + file, import.meta.url), "utf8");
    const [, names] = /import \{([^}]+)\} from "\.\/run-outcome\.js"/.exec(source);
    for (const name of names.split(",").map(n => n.trim()).filter(Boolean))
      assert.ok(name in standIns, file + " needs " + name);
  }
});
