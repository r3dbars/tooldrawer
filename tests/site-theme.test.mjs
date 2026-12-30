import assert from "node:assert/strict";
import test from "node:test";
import { withBuildFiles } from "./build-output.mjs";
import * as built from "../src/worker/html.generated.js";

const css = withBuildFiles(built).TOOLS_CSS;

test("the shared theme shortens only the page ancestor of a selector", () => {
  assert.ok(css.match(/(^|[{},]):root /g)?.length > 100, "theme rules should start at :root");
  // `body:root` or `.panel:root` can never match anything.
  assert.doesNotMatch(css, /[\w\])]:root/);
  // Rules for the body itself still name both pages: the website and the chat fallback.
  for (const theme of ["light", "dark"]) {
    assert.ok(css.includes(`html[data-theme="${theme}"] body:is(.td-theme,.standalone){`), theme);
  }
  // Outside a `:root` ancestor, <body> is not a target, so no rule may reach it by accident.
  const targets = [...css.matchAll(/(?:^|[{},]):root ([^{},]+)/g)].map(([, rest]) => rest);
  assert.deepEqual(targets.filter(rest => /^(?:[>+~*]|body\b|head\b|:(?!is|where|focus|hover))/.test(rest)), []);
});

test("both pages that use the shared stylesheet carry a theme class", () => {
  assert.match(built.UI_HTML ?? JSON.parse(built.UI_HTML_JSON), /<body class="td-theme">/);
});
