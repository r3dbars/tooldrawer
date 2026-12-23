import { existsSync } from "node:fs";
import { ToolError, unsupportedError } from "./errors.mjs";
import { coded } from "./reasons.mjs";

function missingChrome(tool, platform) {
  const name = tool === "reframe-video" ? "Reframe Video" : tool === "add-captions" ? "Add Captions" : "Remove Fillers & Pauses";
  const web = `https://tooldrawer.app/${tool}`;
  let hint = `Install it from https://www.google.com/chrome and run the command again, or use ${web}.`;
  if (platform === "linux") {
    hint = tool === "reframe-video"
      ? `Install Google Chrome from https://www.google.com/chrome. On Linux, try a silent video or an MP4 with AAC audio. For other sound formats, try a Mac or Windows computer or ${web}.`
      : `Chrome on Linux usually cannot encode AAC audio. Use Google Chrome (https://www.google.com/chrome) on a Mac or Windows computer, or try ${web} there.`;
  }
  return unsupportedError(`${name} needs Google Chrome on this computer.`, hint);
}

export function chromeLaunchError(tool, cause) {
  if (cause instanceof ToolError) return cause;
  if (/distribution '.*' is not (found|supported)/.test(String(cause?.message))) {
    return missingChrome(tool, process.platform);
  }
  return coded(new ToolError("Google Chrome could not start.", {
    hint: `Update Chrome and try again, or use https://tooldrawer.app/${tool}.`, cause,
  }), "worker_failed");
}

export async function loadChrome(tool, platform = process.platform, exists = existsSync) {
  // The pinned Playwright chrome channel has just this one path on Linux.
  // It creates two temporary folders before discovering a missing browser.
  if (platform === "linux" && !exists("/opt/google/chrome/chrome")) throw missingChrome(tool, platform);
  try {
    return (await import("playwright-core")).chromium;
  } catch (cause) {
    const name = tool === "reframe-video" ? "video reframer" : "video editor";
    throw new ToolError(`The ${name} is not installed completely.`, { hint: "Reinstall the tooldrawer package.", cause });
  }
}
