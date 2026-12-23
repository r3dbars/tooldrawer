// What a checkout needs before a scoring or browser run can measure anything: checked in seconds, so
// a run never fails minutes in for a missing install.
// Every check returns the exact fix. File access is injectable so tests need no checkout.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const fsDefault = {
  exists: existsSync,
  read: f => readFileSync(f, "utf8"),
  list: d => { try { return readdirSync(d); } catch { return []; } },
};

// needs: "wrangler" (check), "package" (check's package tests, local-package), "models" (unit tests
// that read pinned model files), "page" (the browser specs import the built page). `source` is the checkout the fix should run in when the
// dependencies are linked from elsewhere (a seed's temporary worktree).
export function preflight(root, { needs = ["wrangler", "package", "models"], source = root, fs = fsDefault } = {}) {
  root = resolve(root); source = resolve(source);
  const problems = [];
  const json = f => { try { return JSON.parse(fs.read(f)); } catch { return null; } };
  const pkg = json(join(root, "package.json")) ?? {};
  if (needs.includes("wrangler")) {
    const want = pkg.devDependencies?.wrangler ?? pkg.dependencies?.wrangler;
    const bin = join(root, "node_modules/.bin/wrangler");
    const have = json(join(root, "node_modules/wrangler/package.json"))?.version;
    if (!fs.exists(join(root, "node_modules"))) problems.push({ need: "wrangler", problem: `${join(root, "node_modules")} is missing`,
      fix: source === root ? `npm ci   (in ${root})` : `npm ci   (in ${source}), or pass --install to install this commit's own dependencies` });
    else if (!fs.exists(bin) || !have) problems.push({ need: "wrangler", problem: `the pinned wrangler${want ? " " + want : ""} is not installed`,
      fix: `npm ci   (in ${source})` });
    // An exact pin must match: check runs `npm run check:worker` and `wrangler dev` with it.
    else if (want && /^\d+\.\d+\.\d+$/.test(want) && have !== want) problems.push({ need: "wrangler",
      problem: `node_modules has wrangler ${have}, package.json pins ${want}`,
      fix: source === root ? `npm ci   (in ${root})` : `pass --install so the worktree installs the wrangler its own package.json pins` });
  }
  if (needs.includes("package")) {
    const sub = json(join(root, "packages/tooldrawer/package.json"));
    const hasDeps = sub && Object.keys({ ...sub.dependencies, ...sub.devDependencies }).length > 0;
    if (hasDeps && !fs.exists(join(root, "packages/tooldrawer/node_modules"))) problems.push({ need: "package",
      problem: `${join(root, "packages/tooldrawer/node_modules")} is missing`,
      fix: `npm ci --prefix packages/tooldrawer   (in ${source})` });
  }
  if (needs.includes("models")) {
    // tests/moonshine-js.test.mjs and the compact Kokoro tests skip without it; a skip is not a pass.
    const dir = join(root, "dist/qa-models");
    if (!fs.list(dir).some(f => f.endsWith(".bin"))) problems.push({ need: "models",
      problem: `the model cache ${dir} is missing or empty`,
      fix: `npm run models -- --cache   (in ${source})` });
  }
  if (needs.includes("page") && !fs.exists(join(root, "src/worker/html.generated.js"))) problems.push({ need: "page",
    problem: "the page is not built", fix: `npm run build:ui   (in ${source})` });
  return problems;
}

export function preflightError(problems, what) {
  return Error(`${what} cannot start:\n` + problems.map(p => `  ${p.problem}. Fix: ${p.fix}`).join("\n"));
}
