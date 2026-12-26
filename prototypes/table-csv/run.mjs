import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { extract } from "./extract.mjs";

function read(path, limit) {
  const stat = statSync(path);
  if (!stat.isFile() || stat.size > limit) throw new Error("Check the file type and size.");
  return readFileSync(path);
}

function run(mode, input, directory, ...extra) {
  if (!["extract", "verify"].includes(mode) || !input || !directory || extra.length) {
    throw new Error("Usage: node run.mjs extract|verify source.json|source.tsv output-directory");
  }
  const bytes = read(input, 4_194_304);
  const format = extname(input).slice(1).toLowerCase();
  const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  const { csv, review, counts } = extract(source, format);
  const sourceSha256 = createHash("sha256").update(bytes).digest("hex");
  const files = [
    ["table.csv", Buffer.from(csv)],
    ["review.json", Buffer.from(JSON.stringify({ sourceSha256, format, ...review }) + "\n")],
  ];
  if (mode === "extract") {
    mkdirSync(directory, { mode: 0o700 });
    for (const [name, data] of files) writeFileSync(join(directory, name), data, { flag: "wx", mode: 0o600 });
  }
  for (const [name, data] of files) {
    if (!read(join(directory, name), data.length).equals(data)) throw new Error("Saved output differs from the source.");
  }
  return { status: "verified", ...counts, csv: join(directory, "table.csv"), review: join(directory, "review.json") };
}

try {
  console.log(JSON.stringify(run(...process.argv.slice(2))));
} catch (error) {
  // Do not echo source text, JSON parse context or filesystem error paths.
  const message = error.code === "EEXIST" ? "Choose a new output directory." :
    error.code ? "Check file access and UTF-8 encoding." : error.message;
  console.error(JSON.stringify({ status: "failed", message }));
  process.exitCode = 1;
}
