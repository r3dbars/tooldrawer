// The reporter behind `npm test`. A passing test prints nothing. A failing one prints where it is
// and why, then the run ends with counts and every skip. node's own reporters do not fit an agent's
// context: `spec` prints 300 KB of passing names here, and `dot` says only "test failed" when a file
// cannot load.
import { inspect } from "node:util";
import { changedSinceBuild } from "../tests/build-output.mjs";
import { testResults } from "./test-results.mjs";

const MAX_LINES = 40;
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
  const results = testResults();
  for await (const event of events) {
    const failure = results.add(event);
    if (failure) yield `\n✖ ${failure.file}${failure.line ? ":" + failure.line : ""} — ${failure.name}\n${readable(reason(failure), { end: failure.error === null })}\n`;
  }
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
