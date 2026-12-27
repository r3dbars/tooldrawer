// Estimate operator USD per attempted, completed and saved image offline.
// node scripts/flux-economics.mjs < scenario.json
// Supply one JSON object with mode (local or pro), attempts, completed, saved,
// transferGB, usdPerGB and otherUsd. For pro also supply warmSeconds,
// coldSeconds (extra startup), wastedSeconds and usdPerGpuHour.
// See docs/flux-economics.md for units and synthetic examples.
import { readFileSync } from "node:fs";
import { isMain, readArgs } from "./args.mjs";

export function estimate(input) {
  if (!["local", "pro"].includes(input?.mode)) throw Error("Expected local or pro mode.");
  const counts = ["attempts", "completed", "saved"];
  const fields = [...counts, "transferGB", "usdPerGB", "otherUsd"];
  if (input.mode === "pro") fields.push("warmSeconds", "coldSeconds", "wastedSeconds", "usdPerGpuHour");
  if (Object.keys(input).some(key => key !== "mode" && !fields.includes(key))) {
    throw Error("Unexpected scenario field.");
  }
  for (const key of fields) {
    const valid = counts.includes(key) ? Number.isSafeInteger : Number.isFinite;
    if (!valid(input[key]) || input[key] < 0) throw Error("Invalid or missing " + key);
  }
  const { mode, attempts, completed, saved, transferGB, usdPerGB, otherUsd } = input;
  if (saved > completed || completed > attempts) throw Error("Expected saved <= completed <= attempts.");
  const gpuSeconds = mode === "local" ? 0 :
    completed * input.warmSeconds + input.coldSeconds + input.wastedSeconds;
  const gpuUsd = mode === "local" ? 0 : gpuSeconds * input.usdPerGpuHour / 3600;
  const transferUsd = transferGB * usdPerGB;
  const totalUsd = gpuUsd + transferUsd + otherUsd;
  if (!Number.isFinite(totalUsd)) throw Error("Scenario cost overflow.");
  const per = count => count ? totalUsd / count : null;
  return { mode, attempts, completed, saved, gpuSeconds, gpuUsd, transferUsd, otherUsd, totalUsd,
    usdPerAttempt: per(attempts), usdPerCompletion: per(completed), usdPerSavedImage: per(saved) };
}

if (isMain(import.meta)) {
  readArgs(null, import.meta);
  try {
    const scenario = JSON.parse(readFileSync(0, "utf8"));
    console.log(JSON.stringify(estimate(scenario), null, 2));
  } catch (error) {
    console.error(error instanceof SyntaxError ? "Expected one JSON scenario." : error.message);
    process.exitCode = 2;
  }
}
