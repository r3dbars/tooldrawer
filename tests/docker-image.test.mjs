// Contract checks for the root Dockerfile, .dockerignore and glama.json that MCP
// directories use to build and inspect the local stdio server in packages/tooldrawer.
// Static only: no Docker, no network. The image must install the package, start
// `tooldrawer mcp` on stdio and fetch no model weights while building or starting.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PKG_DIR = "packages/tooldrawer";
const read = (file) => readFileSync(path.join(ROOT, file), "utf8");
const pkg = JSON.parse(read(`${PKG_DIR}/package.json`));

// Instructions with continuation lines joined and comments removed.
function dockerInstructions(source) {
  const out = [];
  let current = "";
  for (const raw of source.split("\n")) {
    const line = raw.trim();
    if (!current && (!line || line.startsWith("#"))) continue;
    if (current && line.startsWith("#")) continue;
    if (line.endsWith("\\")) {
      current += line.slice(0, -1) + " ";
      continue;
    }
    current += line;
    const [, op, args] = current.match(/^(\w+)\s+([\s\S]*)$/) ?? [];
    assert.ok(op, `Unparseable Dockerfile line: ${current}`);
    out.push({ op: op.toUpperCase(), args: args.trim() });
    current = "";
  }
  assert.equal(current, "", "Dockerfile ends inside a continued line");
  return out;
}

// Docker's .dockerignore rules: later patterns win, "!" re-includes.
function dockerIgnored(patterns, file) {
  let ignored = false;
  for (const raw of patterns) {
    const negate = raw.startsWith("!");
    const pattern = (negate ? raw.slice(1) : raw).replace(/\/$/, "");
    const re = new RegExp(
      "^" + pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*") + "(/.*)?$",
    );
    if (re.test(file)) ignored = !negate;
  }
  return ignored;
}

const dockerfile = dockerInstructions(read("Dockerfile"));
const ignorePatterns = read(".dockerignore").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
const ops = (op) => dockerfile.filter((i) => i.op === op);

test("glama.json matches Glama's server schema and names the maintainer", () => {
  const glama = JSON.parse(read("glama.json"));
  assert.deepEqual(Object.keys(glama).sort(), ["$schema", "maintainers"]);
  assert.equal(glama.$schema, "https://glama.ai/mcp/schemas/server.json");
  assert.ok(Array.isArray(glama.maintainers) && glama.maintainers.length >= 1);
  assert.equal(new Set(glama.maintainers).size, glama.maintainers.length, "maintainers must be unique");
  for (const name of glama.maintainers) assert.match(name, /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/, `not a GitHub username: ${name}`);
  assert.ok(glama.maintainers.includes("r3dbars"));
});

test("Dockerfile builds from one official slim Node image that meets the package's engines", () => {
  const from = ops("FROM");
  assert.equal(from.length, 1, "one stage keeps the image simple to inspect");
  const [, major, variant] = from[0].args.match(/^node:(\d+)-(slim)$/) ?? [];
  assert.ok(major, `expected node:<major>-slim, got ${from[0].args}`);
  const floor = Number(pkg.engines.node.match(/>=\s*(\d+)/)[1]);
  assert.ok(Number(major) >= floor, `node ${major} is below engines ${pkg.engines.node}`);
  assert.ok(Number(major) % 2 === 0, "use an LTS (even) Node major");
  assert.equal(variant, "slim", "glibc slim image, so sharp and onnxruntime-node prebuilt binaries load");
});

test("Dockerfile installs only the package's production dependencies, without install scripts", () => {
  const runs = ops("RUN").map((i) => i.args).join("\n");
  assert.match(runs, /\bnpm ci\b/, "install from the lockfile");
  assert.match(runs, /--omit=dev/);
  assert.match(runs, /--ignore-scripts/, "install scripts would fetch optional CUDA files");
  const env = ops("ENV").map((i) => i.args).join(" ");
  assert.match(env, /ONNXRUNTIME_NODE_INSTALL=skip/);
  assert.doesNotMatch(env, /TOOLDRAWER_DIAGNOSTICS=(1|lab)/, "diagnostics stay off by default");
});

test("Dockerfile fetches no model weights while building or starting", () => {
  const all = dockerfile.map((i) => `${i.op} ${i.args}`).join("\n");
  assert.doesNotMatch(all, /\b(curl|wget|ADD\s+https?:)/i);
  assert.doesNotMatch(all, /models\.tooldrawer\.app|huggingface|\.onnx\b|traineddata/i);
  assert.doesNotMatch(all, /tooldrawer\s+(prepare|doctor|speak|transcribe|cutout|ocr|redact)\b/);
});

test("every file the Dockerfile copies exists and passes .dockerignore", () => {
  const copies = ops("COPY");
  assert.ok(copies.length >= 1);
  for (const { args } of copies) {
    assert.doesNotMatch(args, /--from=/);
    const parts = args.split(/\s+/).filter((p) => !p.startsWith("--"));
    for (const src of parts.slice(0, -1)) {
      assert.ok(src.startsWith(`${PKG_DIR}/`), `copy only the package: ${src}`);
      assert.ok(existsSync(path.join(ROOT, src)), `missing build input: ${src}`);
      assert.ok(!dockerIgnored(ignorePatterns, src), `.dockerignore drops ${src}`);
    }
  }
});

test("the image carries every published package file and the lockfile, and the build context nothing more", () => {
  const copied = ops("COPY").flatMap(({ args }) => args.split(/\s+/).slice(0, -1)).map((p) => p.replace(/\/$/, ""));
  for (const entry of [...pkg.files, "package.json", "package-lock.json"]) {
    const file = `${PKG_DIR}/${entry.replace(/\/$/, "")}`;
    assert.ok(copied.includes(file), `Dockerfile does not copy ${file}`);
    assert.ok(!dockerIgnored(ignorePatterns, file), `.dockerignore drops ${file}`);
  }
  assert.equal(ignorePatterns[0], "*", ".dockerignore starts from nothing");
  for (const file of ["src/worker/index.js", "public", "tests", ".env", `${PKG_DIR}/node_modules`, `${PKG_DIR}/test`]) {
    assert.ok(dockerIgnored(ignorePatterns, file), `${file} should stay out of the build context`);
  }
});

test("the container starts `tooldrawer mcp` on stdio as a non-root user", () => {
  const bin = pkg.bin.tooldrawer;
  assert.ok(statSync(path.join(ROOT, PKG_DIR, bin)).mode & 0o111, `${bin} must be executable`);
  const runs = ops("RUN").map((i) => i.args).join("\n");
  assert.ok(runs.includes(`/opt/tooldrawer/${bin} /usr/local/bin/tooldrawer`), "tooldrawer must be on PATH");
  const users = ops("USER");
  assert.ok(users.length >= 1 && !/^(root|0)$/.test(users.at(-1).args), "run as a non-root user");
  assert.equal(ops("ENTRYPOINT").length, 0, "no ENTRYPOINT, so hosts can wrap or replace the command");
  const cmd = ops("CMD");
  assert.equal(cmd.length, 1);
  assert.deepEqual(JSON.parse(cmd[0].args), ["tooldrawer", "mcp"], "exec-form CMD keeps stdio unbuffered by a shell");
  assert.equal(pkg.scripts.start, "node ./bin/tooldrawer.mjs mcp", "npm start and the image run the same server");
});
