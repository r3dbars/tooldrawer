import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

test("CLI discovery works without loading job helpers or model metadata", async (t) => {
  const loaded = [];
  const hooks = registerHooks({
    load(url, context, next) {
      if (/\/(?:diagnostics|io|receipt|model-identity)\.mjs$|\/model-files\.json$/.test(url)) loaded.push(url);
      return next(url, context);
    },
  });
  t.after(() => hooks.deregister());
  const { runCli } = await import("../src/cli.mjs");
  const io = { stdout: { write() {} }, stderr: { write() {} } };
  for (const args of [
    [], ["--help"], ["--version"], ["list"], ["list", "--json"], ["--json", "list", "--index"],
    ["schema"], ["capabilities", "speak"],
  ]) {
    assert.equal(await runCli(args, io), 0, args.join(" "));
  }
  assert.equal(await runCli(["schema", "unknown"], io), 2);
  assert.deepEqual(loaded, []);
});
