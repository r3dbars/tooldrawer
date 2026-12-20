// Isolation helpers for agent CLIs that have no write sandbox of their own (opencode, Cursor).
//
// sandboxed() wraps a command in macOS sandbox-exec with a profile that allows everything
// except file writes, and allows writes only under the folders given: the scratch work folder,
// the throwaway home and the shared model cache. Child processes (the agent's shell, the local
// MCP server) inherit the profile. On other systems it returns the command unchanged and says
// so in `sandbox`, so the trial summary never claims a sandbox that did not run.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SKILL_FILE } from "./common.mjs";

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

// Writes the agent may still make outside the listed folders: terminals and the null device.
const DEVICES = [`(literal "/dev/null")`, `(literal "/dev/zero")`, `(literal "/dev/tty")`, `(regex #"^/dev/ttys[0-9]+$")`, `(regex #"^/dev/fd/")`];

const real = p => { try { return realpathSync(p); } catch { return p; } };
const quote = p => `"${String(p).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

export function sandboxProfile(writable) {
  const paths = [...new Set(writable.filter(Boolean).flatMap(p => [p, real(p)]))];
  return [
    "(version 1)",
    "(allow default)",
    "(deny file-write*)",
    `(allow file-write* ${[...paths.map(p => `(subpath ${quote(p)})`), ...DEVICES].join(" ")})`,
  ].join("\n") + "\n";
}

export function sandboxAvailable() {
  return process.platform === "darwin" && existsSync(SANDBOX_EXEC);
}

// command: { cmd, args, env, model }. writable: folders the agent may write. home holds the profile.
export function sandboxed(command, { writable, home }) {
  if (!sandboxAvailable()) return { ...command, sandbox: "none" };
  for (const p of writable) if (p) mkdirSync(p, { recursive: true });
  const file = join(home, "write-sandbox.sb");
  writeFileSync(file, sandboxProfile(writable));
  return { ...command, cmd: SANDBOX_EXEC, args: ["-f", file, command.cmd, ...command.args], sandbox: "sandbox-exec" };
}

// Cursor's CLI setup: the agent skill as project instructions in the work folder's AGENTS.md.
// Claude, Codex and opencode install it as a user skill instead (installSkill in common.mjs).
export function writeSkillInstructions(cwd) {
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(cwd, "AGENTS.md"), readFileSync(SKILL_FILE));
}

// The scratch TMPDIR for one task, inside its throwaway home so the sandbox allows it.
export function scratchTmp(home) {
  const dir = join(home, "tmp");
  mkdirSync(dir, { recursive: true });
  return dir;
}
