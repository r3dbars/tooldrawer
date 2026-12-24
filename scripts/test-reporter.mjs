// The reporter behind `npm test`. A passing test prints nothing. A failing one prints where it is
// and why, then the run ends with counts and every skip. node's own reporters do not fit an agent's
// context: `spec` prints 300 KB of passing names here, and `dot` says only "test failed" when a file
// cannot load.
import { writeSync } from "node:fs";
import { inspect } from "node:util";
import { changedSinceBuild } from "../tests/build-output.mjs";
import { inRepo, testResults } from "./test-results.mjs";

const MAX_LINES = 40;
const STILL_RUNNING_MS = Number(process.env.TEST_STILL_RUNNING_MS) || 60_000;
// Frames inside node say nothing about the failure. An error starts with its reason; what a crashed
// file printed ends with it.
const readable = (text, { end = false } = {}) => {
  const lines = String(text).trimEnd().split("\n").filter(line => !/^\s+at .*\bnode:/.test(line));
  const more = lines.length - MAX_LINES;
  return (more <= 0 ? lines : end ? [`… ${more} earlier lines`, ...lines.slice(-MAX_LINES)] : [...lines.slice(0, MAX_LINES), `… ${more} more lines`])
    .map(line => "    " + line.slice(0, 400)).join("\n");
};
// An assertion's message holds the diff. Its actual and expected values can be whole pages.
const reason = ({ error, output }) => error === null ? output || "It printed nothing." : typeof error === "string" ? error
  : error?.stack && error.code === "ERR_ASSERTION" ? error.stack : inspect(error, { depth: 4 });

export default async function* brief(events) {
  const started = Date.now();
  const results = testResults(), running = new Set();
  // A test that loops for ever would otherwise look like a slow run. Straight to stderr: a yield waits for the next event.
  const alive = setInterval(() => running.size &&
    writeSync(2, `Still running after ${Math.round((Date.now() - started) / 1000)}s: ${[...running].join(" ")}\n`), STILL_RUNNING_MS);
  for await (const event of events) {
    const { type, data } = event;
    if (data?.nesting === 0 && data.file && inRepo(data.name) === inRepo(data.file)) {
      if (type === "test:dequeue") running.add(inRepo(data.file));
      if (type === "test:complete") running.delete(inRepo(data.file));
    }
    const failure = results.add(event);
    if (failure) yield `\n✖ ${failure.file}${failure.line ? ":" + failure.line : ""} — ${failure.name}\n${readable(reason(failure), { end: failure.error === null })}\n`;
  }
  clearInterval(alive);
  const { counts, files, skipped, failures } = results;
  const why = new Map();
  for (const { file, why: text } of skipped) why.set(`${file}: ${text}`, (why.get(`${file}: ${text}`) ?? 0) + 1);
  if (skipped.length) yield `\nSkipped, which is not a pass:\n${[...why].map(([k, n]) => `  ${n} in ${k}`).join("\n")}\n`;
  if (failures.length) yield `\nFailed: ${[...new Set(failures.map(f => f.file))].join(" ")}\nRun one alone: node --test <file>\n`;
  // node itself passes a file in which no test ran. The exit code must agree with the last line.
  if (counts.failed) process.exitCode = 1;
  // The CLI package's own tests never read the UI build.
  // check:fast needs no such line: it builds first, or none of the tests it picked reads the build.
  const newer = process.env.npm_lifecycle_event === "test" && Object.keys(files).some(file => file.startsWith("tests/")) && changedSinceBuild();
  if (newer) yield `\nThe UI build is older than ${newer}, so the tests that read it checked the old one. Run npm run build:ui, then test again.\n`;
  yield `\n${counts.failed ? "✖" : "✔"} ${counts.passed} passed, ${counts.failed} failed, ${counts.skipped} skipped` +
    `${counts.todo ? `, ${counts.todo} todo` : ""} in ${((Date.now() - started) / 1000).toFixed(1)}s\n`;
}
