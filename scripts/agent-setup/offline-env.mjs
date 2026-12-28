// Process and cache isolation shared by the offline installer and the benchmark.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";

export function defaultCache() {
  return process.env.npm_config_cache || (process.platform === "win32" ?
    join(process.env.LOCALAPPDATA || join(homedir(), "AppData/Local"), "npm-cache") : join(homedir(), ".npm"));
}

// Pass npm's JS entry point to this exact Node, including on Windows where
// npm.cmd requires a shell and quoting paths can change the arguments.
export function npmCommand(executable = process.execPath) {
  const dir = dirname(executable);
  const cli = [join(dir, "node_modules/npm/bin/npm-cli.js"), join(dir, "../lib/node_modules/npm/bin/npm-cli.js")].find(existsSync);
  if (cli) return [executable, cli];
  if (process.platform === "win32") throw Error("Use a Node installation with npm next to node.exe.");
  return ["npm"];
}

// npm and the CLI see only a disposable home. In particular, a user's .npmrc,
// global prefix, warm cache or QA model directory cannot help the proof pass.
export function offlineEnv(home, blocker) {
  const models = join(home, "models");
  const env = {
    PATH: [dirname(process.execPath), process.env.PATH].filter(Boolean).join(delimiter),
    HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
    TMPDIR: home, TEMP: home, TMP: home, npm_config_cache: join(home, "npm-cache"),
    npm_config_userconfig: join(home, "user.npmrc"), npm_config_globalconfig: join(home, "global.npmrc"),
    npm_config_offline: "true", npm_config_update_notifier: "false",
    TOOLDRAWER_CACHE_DIR: models, QA_MODEL_DIR: models,
    TOOLDRAWER_DIAGNOSTICS: "audit", TOOLDRAWER_QA_RUN: randomBytes(5).toString("hex"),
    NODE_OPTIONS: "--import=" + blocker.href, TD_VERIFY_NET_MODE: "block", TD_VERIFY_NET_LOG: join(home, "network.jsonl"),
  };
  for (const key of ["SystemRoot", "ComSpec", "PATHEXT", "WINDIR", "DO_NOT_TRACK"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

export function runOffline(cwd, env, [command, ...args]) {
  const start = performance.now();
  const result = spawnSync(command, args, { cwd, env, encoding: "utf8", timeout: 120_000, windowsHide: true });
  const ms = Math.round(performance.now() - start);
  if (result.error) throw result.error;
  if (result.signal) throw Error("Offline command stopped by " + result.signal);
  if (existsSync(env.TD_VERIFY_NET_LOG)) throw Error("Offline command attempted a network request.");
  return { ...result, ms };
}
