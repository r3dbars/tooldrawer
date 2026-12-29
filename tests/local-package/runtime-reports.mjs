// ONNX Runtime has its own usage reports, separate from ToolDrawer's. It queues
// them in the home folder even offline. The package must keep them off.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

// Any of these turns the reports off without the package doing anything.
const HIDES_REPORTS = ["ORT_DISABLE_TELEMETRY", "ORT_RUNNING_UNIT_TESTS", "CI", "TF_BUILD", "GITHUB_ACTIONS", "GITLAB_CI", "CIRCLECI",
  "TRAVIS", "JENKINS_URL", "CODEBUILD_BUILD_ID", "BUILDKITE", "TEAMCITY_VERSION", "APPVEYOR", "BITBUCKET_BUILD_NUMBER",
  "SYSTEM_TEAMFOUNDATIONCOLLECTIONURI"];
const PROXIES = ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY"];
const REGISTRY = "HKCU\\SOFTWARE\\Microsoft\\DeveloperTools\\.onnxruntime";

// What a person's computer looks like: a home folder and none of the above.
// The dead proxy stops the control's own report from leaving on Mac and Linux.
export function personEnv(env, home) {
  const own = Object.fromEntries(Object.entries(env).filter(([key]) =>
    ![...HIDES_REPORTS, ...PROXIES].includes(key.toUpperCase()) && !/^(HOME|USERPROFILE|LOCALAPPDATA|APPDATA)$/i.test(key)));
  return {
    ...own, HOME: home, USERPROFILE: home, XDG_CACHE_HOME: join(home, ".cache"),
    LOCALAPPDATA: join(home, "AppData", "Local"), APPDATA: join(home, "AppData", "Roaming"),
    ...Object.fromEntries(PROXIES.map((key) => [key, "http://127.0.0.1:9"])),
  };
}

// Files and, on Windows, the saved device ID.
export function reportTraces(home, platform = process.platform) {
  const files = existsSync(home) ? readdirSync(home, { recursive: true }).map(String).filter((file) => /onnxruntime|developertools/i.test(file)) : [];
  if (platform !== "win32") return files;
  try {
    execFileSync("reg", ["query", REGISTRY], { stdio: "ignore", windowsHide: true });
    return [...files, REGISTRY];
  } catch {
    return files;
  }
}

// Loads the library the way the package does not, and opens a one-step model.
export const CONTROL = `
  const ort = require("onnxruntime-node");
  ort.InferenceSession.create(Buffer.from("CAg6NwoQCgF4EgF5IghJZGVudGl0eRIBZ1oPCgF4EgoKCAgBEgQKAggBYg8KAXkSCgoICAESBAoCCAFCAhAN", "base64"))
    .then((session) => session.release()).then(() => console.log("opened"));
`;
