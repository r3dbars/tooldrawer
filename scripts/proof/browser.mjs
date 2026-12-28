// A proof owns a fresh Playwright report and Worker state. A port can be reused by
// another run, so never read or clear the ordinary dist/qa-<port> directories.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { basename, join } from "node:path";
import { currentQaRun } from "../loop/qa-run.mjs";

async function freePort(preferred, defaults) {
  const ports = preferred ? [Number(preferred)] : defaults;
  for (const port of ports) {
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error("Invalid QA_PORT");
    const ok = await new Promise(res => {
      const server = createServer().once("error", () => res(false));
      server.listen(port, "127.0.0.1", () => server.close(() => res(true)));
    });
    if (ok) return port;
  }
  throw Error("No free QA_PORT in " + ports.join(", "));
}

export async function runBrowser(ctx, spec, defaults, reportName = "results.json") {
  const port = await freePort(ctx.env.PROOF_QA_PORT || ctx.env.QA_PORT, defaults);
  const env = { ...ctx.env, QA_PORT: String(port) };
  // These reporter overrides take precedence over the paths in the QA config.
  delete env.PLAYWRIGHT_JSON_OUTPUT_FILE;
  delete env.PLAYWRIGHT_HTML_OUTPUT_DIR;
  delete env.PLAYWRIGHT_HTML_REPORT;
  const run = currentQaRun(env);
  const dist = join(ctx.root, "dist");
  mkdirSync(dist, { recursive: true });
  const out = mkdtempSync(join(dist, "qa-proof-"));
  try {
    ctx.log(spec + " on QA_PORT " + port);
    const qa = spawnSync(process.execPath, ["scripts/qa/run.mjs", spec], {
      cwd: ctx.root, encoding: "utf8", timeout: 20 * 60000, maxBuffer: 1 << 26,
      env: { ...env, TD_QA_PROOF_DIR: basename(out), PLAYWRIGHT_HTML_OPEN: "never" },
    });
    if (qa.error) throw qa.error;
    const file = join(out, "results.json");
    if (!existsSync(file)) throw Error("Playwright wrote no JSON report (exit " + qa.status + ")");
    const report = JSON.parse(readFileSync(file, "utf8"));
    if (report.config?.metadata?.qa_run !== run) throw Error("Playwright report belongs to another QA run");
    copyFileSync(file, join(ctx.outDir, reportName));
    return { port, run, report, code: qa.status ?? 1 };
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}
