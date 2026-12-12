// Regenerate the table without touching the network or reloading a model.
import { readFile } from "node:fs/promises";

function quality({ task, scores }) {
  const rates = key => scores.map(s => s[key].toFixed(1)).join(" / ");
  const mean = key => scores.reduce((sum, s) => sum + s[key], 0) / scores.length;
  if (task === "cleanup") return "Aligned gain " + rates("alignedGainDb") + " dB";
  if (task === "cutout") return "IoU " + mean("iou").toFixed(3) + ", MAE " + mean("alphaMAE").toFixed(4);
  if (task === "transcribe") return "WER " + scores.map(s => (s.rate * 100).toFixed(1)).join(" / ") + "%";
  const items = task === "voice" ? scores.map(s => s.wer) : scores;
  if (items.some(s => !s)) throw Error("Missing Voice grading pass");
  const sum = key => items.reduce((total, s) => total + s[key], 0);
  return (task === "voice" ? "Round-trip WER " : "CER ") +
    (100 * sum("edits") / sum("count")).toFixed(1) + "% (" + sum("edits") + "/" + sum("count") + ")";
}

const input = process.argv[2] ?? "dist/bench-" + (process.env.QA_PORT || 8978) + "/results.json";
const { results } = JSON.parse(await readFile(input, "utf8"));
console.log("| Task | Adapter | Cold bytes | First ms | Repeat ms | RSS Δ MiB | Quality |");
console.log("| --- | --- | ---: | ---: | ---: | ---: | --- |");
for (const row of results) {
  if (row.error) throw Error(row.id + " failed: " + row.error);
  const round = n => n == null ? "—" : Math.round(n);
  console.log("| " + [row.task, row.id, row.coldBytes, round(row.firstMs), round(row.medianMs),
    round(row.deltaMiB), quality(row)].join(" | ") + " |");
}
