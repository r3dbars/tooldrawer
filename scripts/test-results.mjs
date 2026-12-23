// Folds node's test events into what a caller needs: counts, one outcome per file, failures, skips.
// As a reporter it prints that as one JSON object, for scripts such as check:fast:
//   node --test --test-reporter=./scripts/test-results.mjs --test-reporter-destination=<file> …
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
// Repo-relative, so a path can be pasted into a command run from the root. Other files stay absolute.
// node names a file as it was passed for its output, and in full for its tests.
const inRepo = file => {
  if (!file) return "(unknown file)";
  const full = path.resolve(file), relative = path.relative(ROOT, full).split(path.sep).join("/");
  return relative.startsWith("../") ? full : relative;
};

export function testResults() {
  const counts = { passed: 0, failed: 0, skipped: 0, todo: 0 };
  const files = {}, failures = [], skipped = [], stderr = {}, names = [];
  return {
    counts, files, failures, skipped,
    // Returns the failure this event adds, or undefined.
    add({ type, data }) {
      if (type === "test:stderr") {
        const file = inRepo(data.file);
        stderr[file] = ((stderr[file] ?? "") + data.message).slice(-20_000);
        return;
      }
      if (type === "test:start") { names.length = data.nesting; names[data.nesting] = data.name; return; }
      if (type !== "test:pass" && type !== "test:fail") return;
      const file = inRepo(data.file);
      const name = [...names.slice(0, data.nesting), data.name].join(" > ");
      const known = data.todo !== undefined && data.todo !== false; // node does not fail a run for a todo test
      const failed = type === "test:fail" && !known;
      files[file] = failed || files[file] === "fail" ? "fail" : "pass";
      if (data.skip !== undefined && data.skip !== false) {
        counts.skipped++;
        skipped.push({ file, name, why: typeof data.skip === "string" && data.skip ? data.skip : "no reason given" });
      } else if (known) counts.todo++;
      else if (data.details?.type === "suite") return; // its tests are counted one by one
      else if (!failed) counts.passed++;
      else {
        const error = data.details?.error;
        if (error?.failureType === "subtestsFailed") return; // the subtest that failed has its own event
        counts.failed++;
        // A file that cannot load has no test to blame. The reason is only in what it printed.
        const crashed = error?.exitCode !== undefined;
        const failure = crashed
          ? { file, line: null, name: `the file stopped early (${error.signal ?? "exit code " + error.exitCode})`, error: null, output: stderr[file] ?? "" }
          : { file, line: data.line, name, error: error?.cause ?? error, output: "" };
        failures.push(failure);
        return failure;
      }
    },
  };
}

export default async function* json(events) {
  const { add, counts, files, skipped } = testResults();
  for await (const event of events) add(event);
  yield JSON.stringify({ counts, files, skipped }) + "\n";
}
