// `tooldrawer install [client]`: add the local MCP server to the AI apps on this
// computer. An app with its own `mcp add` command gets that command. The others
// get one entry in their JSON settings file, and so does an older entry in any
// app. Nothing is written before the person has seen the change, and other
// settings are never touched.
import { execFile } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { access, chmod, constants, copyFile, lstat, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, join, normalize, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { isDeepStrictEqual, promisify } from "node:util";
import { LOCAL_TOOLS } from "./catalog.mjs";
import { ToolError, inputError, serializeError } from "./core/errors.mjs";
import { atomicWriteFile } from "./core/io.mjs";
import { LOCAL_MCP_COMMAND, LOCAL_NAME, LOCAL_STDIO } from "./shared/connectors.js";
import { clientSetup } from "./shared/client-setup.js";
import { planSkills, applySkill } from "./install-skill.mjs";
import { VERSION } from "./version.mjs";

const WINDOWS = process.platform === "win32";
const START_TIMEOUT_MS = 180_000; // npx may download the package first
const inHome = (...parts) => join(homedir(), ...parts);

// Clients this command can set up. `saved` is where a client keeps its servers
// when it has its own add command or a variable that moves its settings. An older
// entry is updated there, since `claude mcp add` refuses one and `codex mcp add`
// and `gemini mcp add` drop its environment. `folder` exists once the app has run.
// COPILOT_HOME replaces ~/.copilot. GEMINI_CLI_HOME replaces the home folder, so
// .gemini is still inside it. `note` is a step the app itself may ask for before it uses the server.
const CLIENTS = {
  "claude-code": { saved: () => join(process.env.CLAUDE_CONFIG_DIR || homedir(), ".claude.json") },
  codex: { saved: () => join(process.env.CODEX_HOME || inHome(".codex"), "config.toml") },
  gemini: {
    saved: () => join(resolve(process.env.GEMINI_CLI_HOME || homedir()), ".gemini", "settings.json"),
    note: `Gemini CLI keeps ${LOCAL_NAME} off in a folder you have not trusted. If it asks, choose Trust folder only for a project you trust.`,
  },
  cursor: {
    folder: () => inHome(".cursor"),
    note: `If Cursor asks, review ${LOCAL_NAME} before you approve it. To enable it in a terminal, run cursor-agent mcp enable ${LOCAL_NAME}.`,
  },
  vscode: {
    folder: () => inHome(".vscode"),
    saved: () => process.env.COPILOT_HOME ? join(resolve(process.env.COPILOT_HOME), "mcp-config.json") : settingsFile("vscode"),
  },
  "claude-desktop": { folder: () => dirname(settingsFile("claude-desktop")) },
};
export const INSTALL_CLIENTS = Object.keys(CLIENTS);
// The names people and our docs use, where they differ from the id.
const ALIASES = { "vs-code": "vscode", "codex-cli": "codex", "gemini-cli": "gemini" };

function settingsFile(id) {
  const { files } = clientSetup(id).local;
  const file = files.global ?? files.user ?? files[{ darwin: "macos", win32: "windows" }[process.platform] ?? "linux"];
  return normalize(file.replace(/^~/, homedir).replace("%APPDATA%", () => process.env.APPDATA || inHome("AppData", "Roaming")));
}

function onPath(name) {
  const endings = WINDOWS ? (process.env.PATHEXT || ".EXE;.CMD").split(";") : [""];
  return (process.env.PATH ?? "").split(delimiter).some((dir) => dir && endings.some((end) => existsSync(join(dir, name + end))));
}

const program = (id) => clientSetup(id).local.command?.split(" ")[0];
const detected = (id) => program(id) ? onPath(program(id)) : existsSync(CLIENTS[id].folder());
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

async function readOrNull(file) {
  try {
    return await readFile(file, "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") return null;
    throw err;
  }
}

const OURS = { command: LOCAL_STDIO.command, args: [...LOCAL_STDIO.args] };
// Keep what the person added, such as env. An entry that starts no command is another kind of server.
const updated = (old, ours) => ({ ...(typeof old?.command === "string" ? old : {}), ...ours });
const isToolList = (value) => Array.isArray(value) && value.every((name) => typeof name === "string");
const withoutComments = (text) => text.replace(/("(?:\\.|[^"\\])*")|\/\/.*|\/\*[\s\S]*?\*\//g, "$1");

const TOML_STRING = `"(?:[^"\\\\\n]|\\\\.)*"|'[^'\n]*'`;
const tomlValue = (string) => string[0] === "'" ? string.slice(1, -1) : JSON.parse(string);

// Codex keeps TOML, often with comments, so change only the two values. Returns
// null without an entry, or { old, after }, with no `after` when it cannot tell.
function codexEntry(text) {
  const header = new RegExp(`^[ \\t]*\\[mcp_servers\\.(?:"${LOCAL_NAME}"|${LOCAL_NAME})\\].*$`, "m").exec(text);
  if (!header) return null;
  const from = header.index + header[0].length;
  const length = text.slice(from).search(/^[ \t]*\[/m);
  const to = length < 0 ? text.length : from + length;
  const table = text.slice(from, to);
  const command = new RegExp(`^([ \\t]*command[ \\t]*=[ \\t]*)(${TOML_STRING})`, "m");
  const args = new RegExp(`^([ \\t]*args[ \\t]*=[ \\t]*)(\\[(?:[\\s,]|${TOML_STRING})*\\])`, "m");
  const [, , oldCommand] = command.exec(table) ?? [], [, , oldArgs] = args.exec(table) ?? [];
  if (!oldCommand || (!oldArgs && /^[ \t]*args\b/m.test(table))) return {};
  try {
    const old = { command: tomlValue(oldCommand), args: (oldArgs?.match(new RegExp(TOML_STRING, "g")) ?? []).map(tomlValue) };
    const list = `[${OURS.args.map((arg) => JSON.stringify(arg)).join(", ")}]`;
    const edited = (oldArgs ? table.replace(args, (_, name) => name + list) : table)
      .replace(command, (_, name) => name + JSON.stringify(OURS.command) + (oldArgs ? "" : `\nargs = ${list}`));
    return { old, after: text.slice(0, from) + edited + text.slice(to) };
  } catch {
    return {};
  }
}

// What one client needs: status "current" (nothing to do), "planned" or "failed".
async function planClient(id) {
  const { name, local } = clientSetup(id);
  const plan = { id, name };
  if (local.command && !onPath(program(id))) {
    return { ...plan, status: "failed", message: `The ${program(id)} command was not found. Install ${name} first.` };
  }
  const config = local.config ?? { mcpServers: { [LOCAL_NAME]: OURS } };
  const [[key, servers]] = Object.entries(config);
  const ours = { ...servers[LOCAL_NAME] };
  // Follow a link, so a settings file kept in a dotfiles folder stays one.
  const saved = CLIENTS[id].saved?.() ?? settingsFile(id);
  let file = saved, dangling = false;
  try {
    file = await realpath(saved);
  } catch (err) {
    dangling = err?.code === "ENOENT" && await lstat(saved).then(() => true, () => false);
  }
  const refuse = (why, entry = JSON.stringify(config)) => ({
    ...plan, file, status: "failed", message: `${why} Nothing was changed.${entry ? " Add this yourself: " + entry : ""}`,
  });
  if (dangling) return refuse(`${file} is a link to a file that does not exist. Restore that file or remove the link, then try again.`, null);
  let before;
  try {
    before = await readOrNull(file);
  } catch {
    return refuse(`${file} could not be read.`);
  }
  // Replacing a file needs only a writable folder, so a read-only file has to be refused here.
  const readOnly = before !== null && (
    ((await stat(file)).mode & 0o222) === 0 ||
    !await access(file, constants.W_OK).then(() => true, () => false)
  );
  const add = readOnly ? refuse(`${file} is read-only.`, local.toml) : { ...plan, file, before, status: "planned", action: "add", command: local.command };

  if (id === "codex") {
    const { old, after } = codexEntry(before ?? "") ?? { old: null };
    if (old === null) return add;
    const values = `command = "${OURS.command}", args = ${JSON.stringify(OURS.args)}`;
    if (!after) return refuse(`${file} has a ${LOCAL_NAME} entry this command cannot read.`, values);
    if (isDeepStrictEqual(old, OURS)) return { ...plan, file, status: "current" };
    if (readOnly) return refuse(`${file} is read-only.`, values);
    return { ...plan, file, status: "planned", before, after, entry: OURS, old, action: "update" };
  }

  const text = before?.replace(/^\uFEFF/, "") ?? "";
  let settings = {}, plain = true;
  try {
    if (text.trim()) settings = JSON.parse(text);
  } catch {
    plain = false;
    try {
      settings = JSON.parse(withoutComments(text));
    } catch {
      if (id === "claude-code" && !text.includes(`"${LOCAL_NAME}"`)) return add;
      // The entry may be in there with a shorter tools list, so never suggest replacing that.
      if (ours.tools && text.includes(`"${LOCAL_NAME}"`)) {
        return refuse(`${file} is not plain JSON. Fix the JSON and try again. If you already have a "tools" list there, keep yours.`, null);
      }
      return refuse(`${file} is not plain JSON.`);
    }
  }
  const old = settings?.[key]?.[LOCAL_NAME];
  if (local.command && old === undefined) {
    // `gemini mcp add` puts a new file in place of the old one, which breaks a link. Edit plain JSON here instead.
    // With comments only Gemini can edit it, and applyPlan keeps the file mode.
    const linked = file !== saved && (await lstat(saved)).isSymbolicLink();
    if (id !== "gemini" || before === null || (!plain && !linked)) return add;
  }
  // Which tools an app may use is the person's choice. Keep their list, even an empty one.
  if (ours.tools && old?.tools !== undefined) {
    if (!isToolList(old.tools)) {
      return refuse(`The tools setting for ${LOCAL_NAME} in ${file} is not a list of names.`, '"tools": ["speak"] to allow only speech, or a list of the tools you want');
    }
    ours.tools = old.tools;
  }
  const entry = updated(old, ours);
  if (isDeepStrictEqual(old, entry)) return { ...plan, file, status: "current" };
  if (!plain || readOnly) return refuse(`${file} is ${readOnly ? "read-only" : "not plain JSON"}.`, JSON.stringify({ [key]: { [LOCAL_NAME]: ours } }));
  if (!isObject(settings) || !isObject(settings[key] ?? {})) return refuse(`${file} does not have the expected layout.`);
  settings[key] = { ...settings[key], [LOCAL_NAME]: entry };
  const indent = /^[ \t]+(?=")/m.exec(before ?? "")?.[0] ?? "  ";
  const after = JSON.stringify(settings, null, indent) + "\n";
  return {
    ...plan, file, status: "planned", before, entry: ours, old,
    after: before?.includes("\r\n") ? after.replaceAll("\n", "\r\n") : after,
    action: before === null ? "create" : old === undefined ? "add" : "update",
  };
}

// What an older entry runs. Its `env` may hold keys, so nothing prints that.
const oldCommand = ({ old }) => typeof old?.command === "string" ? [old.command].concat(old.args ?? []).join(" ") : undefined;

function describe(plan) {
  if (plan.status === "failed") return `${plan.name}: ${plan.message}`;
  if (plan.status === "current") return `${plan.name}: ${LOCAL_NAME} server is already configured.`;
  if (plan.command) return `${plan.name}: run\n  ${plan.command}`;
  const what = {
    create: `create ${plan.file} with`,
    add: `add to ${plan.file} (a backup is saved beside it)`,
    update: `update in ${plan.file} (a backup is saved beside it)`,
  }[plan.action];
  const now = oldCommand(plan);
  return `${plan.name}: ${what}\n  "${LOCAL_NAME}": ${JSON.stringify(plan.entry)}${now ? `\n  It now runs: ${now}` : ""}`;
}

async function applyPlan(plan) {
  // Check the permissions, link target and previous contents again after the prompt.
  if (!isDeepStrictEqual(await planClient(plan.id), plan)) {
    throw new Error(`The settings for ${plan.name} changed in the meantime. Run this command again.`);
  }
  if (plan.command) {
    const [command, ...args] = plan.command.split(" ");
    // The command runs in the home folder. A relative GEMINI_CLI_HOME must still mean the folder checked above.
    const env = { ...process.env };
    if (env.GEMINI_CLI_HOME) env.GEMINI_CLI_HOME = resolve(env.GEMINI_CLI_HOME);
    const file = plan.file;
    const gemini = plan.id === "gemini";
    const mode = gemini && plan.before !== null && !WINDOWS ? (await stat(file)).mode & 0o777 : null;
    try {
      const options = { cwd: homedir(), env, timeout: 60_000 };
      if (gemini && !WINDOWS) {
        // Gemini replaces the file. Restrict the child alone, from the first byte.
        await promisify(execFile)("/bin/sh", ["-c", 'umask 077 && exec "$@"', "sh", command, ...args], options);
      } else {
        // Windows installs these commands as .cmd files, which need a shell. The arguments are fixed text.
        await promisify(execFile)(command, args, { ...options, shell: WINDOWS });
      }
    } catch (err) {
      throw new Error((err.stderr || err.stdout || err.message).trim().split("\n")[0]);
    } finally {
      if (mode !== null) await chmod(file, mode);
    }
    // Gemini reports success even when it could not save.
    if (gemini && (await planClient("gemini")).status !== "current") {
      throw new Error(`Gemini CLI did not save ${LOCAL_NAME} in ${file}. Check that you can write to that folder.`);
    }
    return {};
  }
  if (plan.before === null) {
    await atomicWriteFile(plan.file, plan.after);
    return {};
  }
  const backup = `${plan.file}.${new Date().toISOString().replace(/[:.]/g, "-")}.bak`;
  await copyFile(plan.file, backup);
  await atomicWriteFile(plan.file, plan.after, { mode: (await stat(plan.file)).mode & 0o777, preserveMode: true });
  return { backup };
}

// Start the server the way the clients will and ask for its tools.
async function checkServer() {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  const client = new Client({ name: "tooldrawer-install", version: VERSION });
  const transport = new StdioClientTransport({ command: LOCAL_STDIO.command, args: [...LOCAL_STDIO.args], cwd: homedir(), stderr: "pipe" });
  let stderr = "";
  transport.stderr.on("data", (chunk) => { stderr += chunk; });
  try {
    await client.connect(transport, { timeout: START_TIMEOUT_MS });
    const { tools } = await client.listTools();
    return { ok: tools.length > 0, version: client.getServerVersion()?.version, tools: tools.map((tool) => tool.name) };
  } catch (err) {
    return { ok: false, message: stderr.trim().split("\n")[0] || err.message };
  } finally {
    await client.close().catch(() => {});
  }
}

async function confirm(question, { stdin, stdout }) {
  const prompt = createInterface({ input: stdin, output: stdout });
  try {
    // Ctrl-C and Ctrl-D close the prompt. Newer Node versions reject the question then, older ones leave it open.
    const closed = once(prompt, "close").then(() => { stdout.write("\n"); return ""; });
    const answer = prompt.question(question).catch(() => closed);
    return /^y(es)?$/i.test((await Promise.race([answer, closed])).trim());
  } finally {
    prompt.close();
  }
}

const shown = ({ id, name, status, action, command, file, entry, old, backup, message }) => ({
  id, name, status, action, command, file, entry, old: oldCommand({ old }), backup, message,
  note: status === "added" || status === "current" ? CLIENTS[id].note : undefined,
});

/**
 * Plan, confirm, apply and check. `say` prints one block of text for a person.
 * Returns the --json result; `ok` is false when a client or the server failed.
 */
export async function install({ client, skill = true, dryRun = false, yes = false, say = () => {}, terminal = null }) {
  const typed = client?.trim().toLowerCase().replace(/[\s_]+/g, "-");
  const query = ALIASES[typed] ?? typed;
  if (query && !INSTALL_CLIENTS.includes(query)) {
    throw inputError(`Cannot set up "${client}".`, `Choose ${INSTALL_CLIENTS.join(", ")}. Other apps: https://tooldrawer.app/install`);
  }
  const ids = query ? [query] : INSTALL_CLIENTS.filter(detected);
  if (!ids.length) {
    throw inputError("No supported AI app was found on this computer.",
      `Name one to set it up anyway: ${INSTALL_CLIENTS.join(", ")}. Other apps: https://tooldrawer.app/install`);
  }

  const plans = await Promise.all(ids.map(planClient));
  const planned = plans.filter((plan) => plan.status === "planned");
  const skills = skill ? await planSkills(plans) : [];
  const pending = skills.filter(s => s.status === "planned");
  const changes = new Set([...planned.map(p => p.id), ...pending.flatMap(s => s.ids)]);
  const details = () => ({ clients: plans.map(shown), skills: skills.map(({ before, ...visible }) => visible) });
  const result = (extra, error) => {
    const failed = [...plans, ...skills].filter((item) => item.status === "failed");
    if (failed.length) {
      const lines = failed.map((item) => item.name ? describe(item) : `Skill for ${item.ids.join(", ")}: ${item.message}`);
      error ??= new ToolError(lines.join("\n"), { hint: "Fix that, then run the same command again." });
    }
    return {
      ok: !error, dryRun, server: LOCAL_NAME, command: LOCAL_MCP_COMMAND, ...details(), ...extra,
      ...(error && { error: serializeError(error).error }),
    };
  };
  say(plans.map(describe).join("\n\n"));
  for (const s of skills) {
    const action = s.message || s.action || (s.status === "preserved" ? "keep existing file" : "already installed");
    say(`Skill for ${s.ids.join(", ")}: ${action} ${s.file}`);
  }
  if (dryRun) {
    say("\nDry run. Nothing was changed.");
    return result();
  }
  if (changes.size && !yes) {
    if (!terminal) throw inputError("Nothing was changed.", "Pass --yes to make this change, or --dry-run to only see it.", details());
    if (!await confirm(`\nMake ${changes.size === 1 ? "this change" : "these changes"}? [y/N] `, terminal)) {
      say("Nothing was changed.");
      return result();
    }
  }

  for (const plan of planned) {
    try {
      Object.assign(plan, await applyPlan(plan), { status: "added" });
      say(`\n${plan.name}: done.${plan.backup ? ` Backup: ${plan.backup}` : ""}`);
    } catch (err) {
      Object.assign(plan, { status: "failed", message: err.message });
      say(`\n${plan.name}: ${err.message}`);
    }
  }
  const ready = plans.filter((plan) => plan.status !== "failed");
  for (const s of pending) {
    if (!ready.some(p => s.ids.includes(p.id))) {
      s.status = "skipped";
      continue;
    }
    try {
      await applySkill(s);
      say("Installed skill at " + s.file);
    } catch (err) {
      Object.assign(s, { status: "failed", message: err.message });
      say("Could not install the skill at " + s.file + ". " + err.message);
    }
  }
  if (!ready.length) return result();

  say(`\nStarting ${LOCAL_NAME} to check it. npx downloads ToolDrawer first if it is not on this computer.`);
  const check = await checkServer();
  if (!check.ok) {
    const reason = check.message ?? "it listed no tools.", hint = "The setup is saved. Run `tooldrawer doctor` to find the cause.";
    say(`It did not start: ${reason}\n${hint}`);
    return result({ check }, new ToolError(`${LOCAL_NAME} did not start: ${reason}`, { hint }));
  }
  say(`It works: ${check.tools.length} tools (${check.tools.join(", ")}).`);
  if (check.version !== VERSION) say(`Your apps will run ToolDrawer ${check.version}. This command is ${VERSION}. Run \`tooldrawer doctor\` to see why.`);
  const notes = ready.map((plan) => CLIENTS[plan.id].note).filter(Boolean);
  if (notes.length) say(`\n${notes.join("\n")}`);
  const next = 'Use ToolDrawer to make a voiceover: "The red kite sailed over the dunes."';
  const size = LOCAL_TOOLS.find((tool) => tool.id === "speak").approxSize.match(/~\d+ MB/)[0].slice(1);
  say(`\n${changes.size ? `Restart ${ready.map((plan) => plan.name).join(", ")}, then ask` : "Try asking"}:\n  ${next}\nThe first voiceover downloads a ${size} voice model once.`);
  return result({ check, next });
}
