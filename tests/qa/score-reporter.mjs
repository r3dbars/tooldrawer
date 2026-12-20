// Playwright reporter: every QA run writes score records when it ends (docs/agent-loop.md).
// Per spec file (check qa.<flow>, tool null) and per registry tool a spec covers (same check, tool
// id): passed, failed, flaky, skipped and duration_ms. A flow whose tests were all skipped scores
// skip, never pass. Only labels and counts leave the run; titles, errors and paths stay behind.
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { fromQaTests } from "../../scripts/loop/collect.mjs";
import { writeGateScores } from "../../scripts/loop/gate-scores.mjs";
import { flowLabel, toolIndex, toolsFor } from "../../scripts/qa/flows.mjs";

const QA_DIR = fileURLToPath(new URL(".", import.meta.url));

export default class ScoreReporter {
  // options: { dir } scores directory; { root } the folder flow labels are relative to (tests/qa)
  constructor(options = {}) { this.options = options; }
  printsToStdio() { return false; }
  onBegin(config, suite) { this.suite = suite; this.started = new Date().toISOString(); }
  async onEnd() {
    // `--list` and a run stopped before any test started have no results: nothing was measured.
    if (!this.suite || !this.suite.allTests().some(t => t.results.length)) return;
    let tools = new Map();
    try { tools = await toolIndex(); } catch (e) { console.error("Score reporter: no tool registry, per-tool scores skipped (" + e.message.split("\n")[0] + ")"); }
    const root = this.options.root ?? QA_DIR;
    const tests = this.suite.allTests().map(test => {
      const flow = flowLabel(relative(root, test.location.file).replaceAll("\\", "/"));
      const tags = [...new Set((test.tags || []).map(t => t.replace(/^@/, "").toLowerCase()))];
      // titlePath: root, project, file, describes..., title. Only the describes can name a tool.
      const describes = test.titlePath().slice(3, -1);
      return { flow, tools: [...toolsFor(tags, flow, tools, describes)].sort(), outcome: test.outcome(), duration_ms: test.results.reduce((s, r) => s + (r.duration || 0), 0) };
    });
    if (!tests.length) return;
    try {
      writeGateScores("qa", fromQaTests(tests, { at: this.started, run_id: process.env.QA_RUN }),
        { ...(this.options.dir && { dir: this.options.dir }), log: m => console.log("Scores: " + m) });
    } catch (e) {
      // A run whose scores cannot be written must not look green.
      console.error("Score reporter failed: " + e.message);
      return { status: "failed" };
    }
  }
}
