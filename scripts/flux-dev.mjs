// Usage: npm run dev:flux -- [--hugging-face | --packed | --compact [--q4-package <dir>] [--q8-package <dir>]] [--port 60948] [--site-port 60949]
// Build the private image generator and start its loopback website and model relay.
// The default source is the local Hugging Face cache. --hugging-face lets the
// browser request missing blocks from Hugging Face after explicit consent (16 GB).
// --packed serves losslessly packed blocks from the local cache only.
// --compact (npm run dev:flux:compact, ports 61748 and 61749) starts the page on
// a pinned 4.04 GB four-bit model and also offers a 7.54 GB eight-bit one and
// the original. Both packages are read from this computer.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { isMain, readArgs, refuse } from "./args.mjs";
import { cachedPart } from "./flux-delivery.mjs";
import { startFluxPreview } from "./flux-preview.mjs";

async function start() {
  const small = process.argv.includes("--compact");
  const flags = readArgs("dev:flux", import.meta, {
    port: { type: "string", default: small ? "61748" : "60948" },
    "site-port": { type: "string", default: process.argv.includes("--beta") ? "61548" : small ? "61749" : "60949" },
    beta: { type: "boolean" },
    "hugging-face": { type: "boolean" },
    packed: { type: "boolean" },
    compact: { type: "boolean" },
    "q4-package": { type: "string" },
    "q8-package": { type: "string" },
  });
  const beta = Boolean(flags.beta);
  if (beta && flags["hugging-face"]) refuse("Beta already uses direct downloads.", import.meta);
  const port = Number(flags.port), sitePort = Number(flags["site-port"]);
  if (![flags.port, flags["site-port"]].every(value => /^[1-9]\d{0,4}$/.test(value) && Number(value) <= 65535) ||
      port === sitePort) refuse("Choose two distinct ports from 1 to 65535.", import.meta);
  const direct = Boolean(flags["hugging-face"]), packed = Boolean(flags.packed);
  if (packed && (direct || beta)) refuse("--packed requires the local cache without --beta or --hugging-face.", import.meta);
  if (flags.compact && (direct || beta || packed)) refuse("--compact runs without --beta, --hugging-face or --packed.", import.meta);
  if ((flags["q4-package"] || flags["q8-package"]) && !flags.compact) refuse("A package folder needs --compact.", import.meta);
  const compact = flags.compact ? await (await import("./flux-compact-worker.mjs"))
    .openCompact({ q4: flags["q4-package"], q8: flags["q8-package"] }) : null;
  if (!direct && !beta) {
    const { files } = JSON.parse(readFileSync(new URL("../public/flux/manifest.json", import.meta.url)));
    try {
      for (const pin of Object.values(files))
        await cachedPart(pin, { start: 0, size: Math.min(pin.bytes, 4194304), index: 0 });
    } catch {
      console.warn("Local model incomplete. A saved browser copy can still run. For a new download restart with npm run dev:flux -- --hugging-face.");
    }
  }
  const env = { ...process.env, TOOLDRAWER_FLUX_DEV: beta ? "0" : "1",
    TOOLDRAWER_FLUX_BETA: beta ? "1" : "0", TOOLDRAWER_FLUX_COMPACT: compact ? "1" : "0",
    WRANGLER_SEND_METRICS: "false" };
  const build = spawn("npm", ["run", "build:ui"], { env, stdio: "inherit", shell: process.platform === "win32" });
  const [code] = await once(build, "exit");
  if (code !== 0) return process.exitCode = code ?? 1;

  const host = "127.0.0.1";
  const page = "/generate-image?td_probe=audit";
  const site = spawn(process.execPath, ["node_modules/wrangler/bin/wrangler.js", "dev", "--infer-origin-from-routes=false",
    "--local", "--inspector-port", "0", "--ip", host, "--port", String(sitePort),
    "--persist-to", ".wrangler/flux-" + sitePort, "--show-interactive-dev-session=false",
    "--var", beta ? "FLUX_BETA:1" : "FLUX_DEV:1",
    "--define", "__FLUX_BETA__:" + beta, "--define", "__FLUX_COMPACT__:" + Boolean(compact)], { env, stdio: "inherit" });
  const done = once(site, "exit");
  let proxy;
  const stop = () => site.kill("SIGTERM");
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  try {
    for (let i = 0; i < 120 && site.exitCode === null && !site.signalCode; i++) {
      try {
        const res = await fetch("http://" + host + ":" + sitePort + page, {
          headers: { "x-tooldrawer-flux": "local", "x-tooldrawer-probe": "audit" },
          redirect: "error", signal: AbortSignal.timeout(1500),
        });
        if (res.ok && (await res.text()).includes("Image Generator")) break;
      } catch { /* Wrangler is still starting. */ }
      if (i === 119) throw Error("The local image page did not become ready.");
      await delay(250);
    }
    if (site.exitCode !== null || site.signalCode) return process.exitCode = site.exitCode ?? 1;
    if (!beta) proxy = await startFluxPreview({ port, sitePort, direct, packed, compact });
    console.log(beta || direct ? "Hugging Face downloads enabled (up to 16 GB)." : "Local model cache only.");
    if (compact) console.log("Image model: 4.04 GB (default), 7.54 GB or the original.");
    console.log("http://" + host + ":" + (beta ? sitePort : port) + page);
    const [status] = await done;
    process.exitCode = status ?? 0;
  } finally {
    proxy?.close();
    stop();
  }
}

if (isMain(import.meta)) await start();
