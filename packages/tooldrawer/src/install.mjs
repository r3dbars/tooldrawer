// `tooldrawer install [client]`: add the local MCP server to the AI apps on this
// computer. An app with its own `mcp add` command gets that command. The others
// get one entry in their JSON settings file, and so does an older entry in any
// app. Nothing is written before the person has seen the change, and other
// settings are never touched.
import { execFile } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { access, chmod, constants, lstat, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join, normalize, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, promisify } from "node:util";
import { LOCAL_TOOLS } from "./catalog.mjs";
import { ToolError, inputError, serializeError } from "./core/errors.mjs";
import { atomicWriteFile, localPath, writeOutputFile } from "./core/io.mjs";
import { LOCAL_MCP_COMMAND, LOCAL_NAME, LOCAL_NPX, LOCAL_PREFETCH, LOCAL_STDIO } from "./shared/connectors.js";
import { CLIENT_SETUP, clientSetup } from "./shared/client-setup.js";
import { planSkills, applySkill } from "./install-skill.mjs";
import { VERSION } from "./version.mjs";

const WINDOWS = process.platform === "win32";
const START_TIMEOUT_MS = 180_000; // npx may download the package first
const NPM_RETRY_CODE = /\b(?:ENOTCACHED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|ECONNREFUSED)\b/;
const inHome = (...parts) => join(homedir(), ...parts);

// Clients this command can set up. `saved` is where a client keeps its servers
// when it has its own add command or a variable that moves its settings. An older
// entry is updated there, since `claude mcp add` refuses one and `codex mcp add`
// and `gemini mcp add` drop its environment. `folder` exists once the app has run.
// COPILOT_HOME replaces ~/.copilot. GEMINI_CLI_HOME replaces the home folder, so
// .gemini is still inside it. `note` is a step the app itself may ask for before it uses the server.
const CLIENTS = {
  "claude-code": {
    saved: () => join(process.env.CLAUDE_CONFIG_DIR || homedir(), ".claude.json"),
    note: clientSetup("claude-code").local.note,
  },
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
const CONFIG_CLIENTS = CLIENT_SETUP.filter(c => c.local?.config || ["claude-code", "gemini", "codex"].includes(c.id)).map(c => c.id);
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

async function readSettings(file) {
  try {
    const info = await stat(file);
    if (!info.isFile()) throw new Error("Expected a regular file.");
    // A backup made from the reviewed text must be byte-for-byte identical.
    const before = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await readFile(file));
    return { before, target: { dev: info.dev, ino: info.ino, mode: info.mode & 0o777 } };
  } catch (err) {
    if (err?.code === "ENOENT") return { before: null };
    throw err;
  }
}

const OURS = { command: LOCAL_STDIO.command, args: [...LOCAL_STDIO.args] };
// Explicit profiles use this installation. Do not fetch a package or run a
// command from the target file, even for the connection check.
const LOCAL_COPY = { command: process.execPath, args: [fileURLToPath(new URL("../bin/tooldrawer.mjs", import.meta.url)), "mcp"] };
const isStringList = (value) => Array.isArray(value) && value.every((name) => typeof name === "string");
// Never replace a different transport or claim a disabled server is ready.
const canUpdate = old => isObject(old) && typeof old.command === "string" && old.command.trim() &&
  (old.args === undefined || isStringList(old.args)) &&
  (old.enabled === undefined || old.enabled === true) && (old.disabled === undefined || old.disabled === false) &&
  [old.type, old.transport].every(value => value === undefined || value === "stdio") &&
  !["url", "uri", "serverUrl", "httpUrl", "endpoint", "headers"].some(key => Object.hasOwn(old, key));
const withoutComments = (text) => text.replace(/("(?:\\.|[^"\\])*")|\/\/.*|\/\*[\s\S]*?\*\//g, "$1");

// Compare values as written, including decimals that JSON.parse silently rounds.
// For example, 0.125 and 1250e-4 both reduce to 125e-3.
function decimal(literal) {
  const [mantissa, power = "0"] = literal.split(/[eE]/);
  const [whole, fraction = ""] = mantissa.split(".");
  const digits = (whole + fraction).replace(/^(-?)0+/, "$1");
  if (!digits || digits === "-") return digits;
  const significant = digits.replace(/0+$/, "");
  return significant + "e" + (Number(power) - fraction.length + digits.length - significant.length);
}

function preservesSettings(text, settings) {
  // Count property separators outside strings. Fewer after parsing means duplicate keys.
  const unquoted = json => json.replace(/"(?:\\.|[^"\\])*"/g, "");
  const raw = unquoted(text);
  if (raw.split(":").length !== unquoted(JSON.stringify(settings)).split(":").length) return false;
  for (const [literal] of raw.matchAll(/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g)) {
    const value = Number(literal);
    if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) return false;
    if (literal !== String(value) && decimal(literal) !== decimal(String(value))) return false;
  }
  return true;
}

// Only allow escapes shared by JSON and TOML. JSON also accepts \/ and
// surrogate pairs, but every TOML Unicode escape must name a scalar value.
const TOML_ESCAPE = String.raw`\\(?:["\\bfnrt]|u(?![dD][89a-fA-F])[\da-fA-F]{4})`;
const TOML_STRING = String.raw`"(?:[^"\\\n]|${TOML_ESCAPE})*"|'[^'\n]*'`;
const tomlValue = (string) => string[0] === "'" ? string.slice(1, -1) : JSON.parse(string);

const codexArgs = launch => `[${launch.args.map(arg => JSON.stringify(arg)).join(", ")}]`;
function codexBlock(launch, newline = "\n") {
  return [`[mcp_servers.${LOCAL_NAME}]`, `command = ${JSON.stringify(launch.command)}`, `args = ${codexArgs(launch)}`].join(newline);
}

// An explicit profile bypasses Codex's parser. Only edit simple TOML with bare
// keys, one assignment per line, and no inline tables or multiline strings.
function simpleCodexProfile(text) {
  const seen = new Set(), values = new Set(), parents = new Set();
  let section = "";
  const server = "mcp_servers." + LOCAL_NAME;
  const quoted = `(?:${TOML_STRING})`;
  const strings = `\\[[ \t]*(?:${quoted}(?:[ \t]*,[ \t]*${quoted})*[ \t]*,?[ \t]*)?\\]`;
  const assignment = new RegExp(`^([\\w-]+)[ \t]*=[ \t]*(${TOML_STRING}|${strings}|true|false|-?(?:0|[1-9]\\d*)(?:\\.\\d+)?)[ \t]*(?:#.*)?$`);
  // Match the editor's space and tab rules. trim() also hides a BOM or a
  // nonbreaking space before a table or a disabled setting.
  for (const raw of text.split(/\r?\n/)) {
    if (/[\x00-\x08\x0b-\x1f\x7f\u2028\u2029]/.test(raw)) return false;
    const line = raw.replace(/^[ \t]+/, "");
    if (!line || line.startsWith("#")) continue;
    const table = /^\[([\w-]+(?:\.[\w-]+)*)\][ \t]*(?:#.*)?$/.exec(line);
    const pair = assignment.exec(line);
    if (!table && !pair) return false;
    if (table) section = table[1] + ".";
    const key = table ? table[1] : section + pair[1];
    if (seen.has(key)) return false;
    if (pair) {
      if (parents.has(key) || key === "mcp_servers" || key === server) return false;
      try {
        for (const [value] of pair[2].matchAll(new RegExp(TOML_STRING, "g"))) {
          if (!tomlValue(value).isWellFormed()) return false;
        }
      } catch {
        return false;
      }
      values.add(key);
    } else {
      if (key.startsWith(server + ".") && (key !== server + ".env" || !seen.has(server))) return false;
      for (let i = key.indexOf("."); i >= 0; i = key.indexOf(".", i + 1)) {
        const parent = key.slice(0, i);
        if (values.has(parent)) return false;
        parents.add(parent);
      }
    }
    seen.add(key);
  }
  return true;
}

// Codex keeps TOML, often with comments, so change only the two values. Returns
// null without an entry, or { old, after }, with no `after` when it cannot tell.
function codexEntry(text, launch) {
  const section = new RegExp(`^[ \\t]*\\[mcp_servers\\.(?:"${LOCAL_NAME}"|'${LOCAL_NAME}'|${LOCAL_NAME})\\].*$`, "gm");
  const header = section.exec(text);
  if (!header) return null;
  if (section.test(text)) return {};
  const from = header.index + header[0].length;
  const length = text.slice(from).search(/^[ \t]*\[/m);
  const to = length < 0 ? text.length : from + length;
  const table = text.slice(from, to);
  if (/^[ \t]*["']?(?:url|headers|http_headers|bearer_token_env_var|transport|type|disabled)["']?\s*=/m.test(table) ||
      /^[ \t]*["']?enabled["']?\s*=(?![ \t]*true[ \t]*(?:#.*)?$)/m.test(table)) return {};
  const command = new RegExp(`^([ \\t]*command[ \\t]*=[ \\t]*)(${TOML_STRING})`, "m");
  const args = new RegExp(`^([ \\t]*args[ \\t]*=[ \\t]*)(\\[(?:[\\s,]|${TOML_STRING})*\\])`, "m");
  const [, , oldCommand] = command.exec(table) ?? [], [, , oldArgs] = args.exec(table) ?? [];
  if (!oldCommand || (!oldArgs && /^[ \t]*args\b/m.test(table))) return {};
  try {
    const old = { command: tomlValue(oldCommand), args: (oldArgs?.match(new RegExp(TOML_STRING, "g")) ?? []).map(tomlValue) };
    if (!old.command.trim()) return {};
    const list = codexArgs(launch);
    const newline = text.includes("\r\n") ? "\r\n" : "\n";
    const changed = table.replace(command, (_, name) => name + JSON.stringify(launch.command));
    const edited = oldArgs ? changed.replace(args, (_, name) => name + list)
      : changed.replace(/^[ \t]*command[ \t]*=.*$/m, line => line + newline + "args = " + list);
    return { old, after: text.slice(0, from) + edited + text.slice(to) };
  } catch {
    return {};
  }
}

// What one client needs: status "current" (nothing to do), "planned" or "failed".
async function planClient(id, configFile) {
  const { name, local } = clientSetup(id);
  const plan = { id, name, configFile };
  const command = configFile ? undefined : local.command;
  if (command && !onPath(program(id))) {
    return { ...plan, status: "failed", message: `The ${program(id)} command was not found. Install ${name} first.` };
  }
  const [[key, servers]] = Object.entries(local.config ?? { mcpServers: {} });
  const ours = { ...servers[LOCAL_NAME], ...(configFile ? LOCAL_COPY : OURS) };
  const config = { [key]: { [LOCAL_NAME]: ours } };
  if (configFile) plan.section = id === "codex" ? "mcp_servers" : key;
  const saved = configFile ?? CLIENTS[id].saved?.() ?? settingsFile(id);
  let file = saved, dangling = false;
  const refuse = (why, entry = id === "codex" ? codexBlock(ours) : JSON.stringify(config)) => ({
    ...plan, file, status: "failed", message: `${why} Nothing was changed.${entry ? " Add this yourself: " + entry : ""}`,
  });
  if (configFile) {
    try {
      file = join(await realpath(dirname(saved)), basename(saved));
      const info = await lstat(file).catch(err => { if (err.code !== "ENOENT") throw err; });
      if (info && (!info.isFile() || info.nlink !== 1)) return refuse("Choose an ordinary settings file without links.", null);
    } catch {
      return refuse("Choose a settings file in an existing, accessible folder.", null);
    }
  } else {
    // Keep links to dotfiles when updating the client's usual location.
    try {
      file = await realpath(saved);
    } catch (err) {
      dangling = err?.code === "ENOENT" && await lstat(saved).then(() => true, () => false);
    }
  }
  if (dangling) return refuse(`${file} is a link to a file that does not exist. Restore that file or remove the link, then try again.`, null);
  let before;
  try {
    ({ before, target: plan.target } = await readSettings(file));
  } catch {
    return refuse(`${file} could not be read.`);
  }
  // Replacing a file needs only a writable folder, so a read-only file has to be refused here.
  const readOnly = before !== null && (
    (plan.target.mode & 0o222) === 0 ||
    !await access(file, constants.W_OK).then(() => true, () => false)
  );
  const add = readOnly ? refuse(`${file} is read-only.`, local.toml) : { ...plan, file, before, status: "planned", action: "add", command };

  if (id === "codex") {
    const text = before ?? "";
    if (configFile && !simpleCodexProfile(text)) {
      return refuse("Use a simple Codex TOML profile with bare keys and one setting per line.", null);
    }
    const { old, after } = codexEntry(text, ours) ?? { old: null };
    if (old === null && !configFile) return add;
    if (old === null) {
      if (readOnly) return refuse(`${file} is read-only.`, null);
      const newline = text.includes("\r\n") ? "\r\n" : "\n";
      const gap = !text ? "" : text.endsWith("\n") ? newline : newline + newline;
      return {
        ...plan, file, before, status: "planned", entry: ours, action: before === null ? "create" : "add",
        after: text + gap + codexBlock(ours, newline) + newline,
      };
    }
    const values = configFile ? null : codexBlock(ours);
    if (!after) return refuse(`${file} has a ${LOCAL_NAME} entry this command cannot read.`, values);
    if (isDeepStrictEqual(old, ours)) return { ...plan, file, status: "current" };
    if (readOnly) return refuse(`${file} is read-only.`, values);
    return { ...plan, file, status: "planned", before, after, entry: ours, old, action: "update" };
  }

  const text = before?.replace(/^\uFEFF/, "") ?? "";
  let settings = {}, plain = true, json = text;
  try {
    if (text.trim()) settings = JSON.parse(text);
  } catch {
    plain = false;
    try {
      json = withoutComments(text);
      settings = JSON.parse(json);
    } catch {
      // The entry may be in there with a shorter tools list, so never suggest replacing that.
      if (ours.tools && text.includes(`"${LOCAL_NAME}"`)) {
        return refuse(`${file} is not plain JSON. Fix the JSON and try again. If you already have a "tools" list there, keep yours.`, null);
      }
      return refuse(`${file} is not plain JSON.`);
    }
  }
  if (!isObject(settings) || (settings[key] !== undefined && !isObject(settings[key]))) {
    return refuse(`${file} does not have the expected layout.`);
  }
  if (!preservesSettings(json, settings)) {
    return refuse("This file has duplicate keys or numbers that cannot be saved exactly. Review the settings first.", null);
  }
  if (configFile && ["mcpServers", "context_servers", "servers", "mcp_servers"].some(k => k !== key && Object.hasOwn(settings, k))) {
    return refuse(`Use a ${name} settings file with a "${key}" section.`, null);
  }
  const old = settings[key]?.[LOCAL_NAME];
  if (old !== undefined && !canUpdate(old)) {
    return refuse(`Review ${LOCAL_NAME} in ${file}. It is disabled or is not a local stdio command.`, null);
  }
  if (command && old === undefined) {
    // `gemini mcp add` puts a new file in place of the old one, which breaks a link. Edit plain JSON here instead.
    // With comments only Gemini can edit it, and applyPlan keeps the file mode.
    const linked = file !== saved && (await lstat(saved)).isSymbolicLink();
    if (id !== "gemini" || before === null || (!plain && !linked)) return add;
  }
  // Which tools an app may use is the person's choice. Keep their list, even an empty one.
  if (ours.tools && old?.tools !== undefined) {
    if (!isStringList(old.tools)) {
      return refuse(`The tools setting for ${LOCAL_NAME} in ${file} is not a list of names.`, '"tools": ["speak"] to allow only speech, or a list of the tools you want');
    }
    ours.tools = old.tools;
  }
  const entry = { ...old, ...ours };
  if (isDeepStrictEqual(old, entry)) return { ...plan, file, status: "current" };
  if (!plain || readOnly) return refuse(`${file} is ${readOnly ? "read-only" : "not plain JSON"}.`, JSON.stringify({ [key]: { [LOCAL_NAME]: ours } }));
  settings[key] = { ...settings[key], [LOCAL_NAME]: entry };
  const indent = /^[ \t]+(?=")/m.exec(before ?? "")?.[0] ?? "  ";
  const after = (before?.startsWith("\uFEFF") ? "\uFEFF" : "") + JSON.stringify(settings, null, indent) + "\n";
  return {
    ...plan, file, status: "planned", before, entry: ours, old,
    after: before?.includes("\r\n") ? after.replaceAll("\n", "\r\n") : after,
    action: before === null ? "create" : old === undefined ? "add" : "update",
  };
}

// Custom command paths and arguments can hold credentials, just like env.
function oldCommand({ old }) {
  if (!old) return;
  const line = [old.command].concat(old.args ?? []).join(" ");
  return /^npx -y (?:--ignore-scripts )?(?:--fetch-retries=0 )?tooldrawer(?:@(?:latest|\d+\.\d+\.\d+))? mcp$/.test(line)
    ? line : "custom command (details hidden)";
}

function describe(plan) {
  if (plan.status === "failed") return `${plan.name}: ${plan.message}`;
  if (plan.status === "current") return `${plan.name}: ${LOCAL_NAME} server is already configured.`;
  if (plan.command) return `${plan.name}: ${plan.before === null ? "" : `save a backup beside ${plan.file}, then `}run\n  ${plan.command}`;
  const what = {
    create: `create ${plan.file} with`,
    add: `add to ${plan.file} (a backup is saved beside it)`,
    update: `update in ${plan.file} (a backup is saved beside it)`,
  }[plan.action];
  const now = oldCommand(plan);
  const entry = plan.id === "codex" ? codexBlock(plan.entry) : plan.section
    ? JSON.stringify({ [plan.section]: { [LOCAL_NAME]: plan.entry } }) : `"${LOCAL_NAME}": ${JSON.stringify(plan.entry)}`;
  return `${plan.name}: ${what}\n  ${entry}${now ? `\n  It now runs: ${now}` : ""}`;
}

async function applyPlan(plan) {
  // Recheck contents, file identity and permissions after the prompt and before publishing.
  const reviewed = { ...plan };
  const check = async () => {
    if (!isDeepStrictEqual(await planClient(plan.id, plan.configFile), reviewed)) {
      throw new Error(`The settings for ${plan.name} changed in the meantime. Run this command again.`);
    }
  };
  await check();
  if (plan.before !== null) {
    const backup = `${plan.file}.${new Date().toISOString().replace(/[:.]/g, "-")}.bak`;
    await writeOutputFile(backup, plan.before, { beforeCommit: check });
    plan.backup = backup;
  }
  if (plan.command) {
    await check();
    const [command, ...args] = plan.command.split(" ");
    // The command runs in the home folder. A relative GEMINI_CLI_HOME must still mean the folder checked above.
    const env = { ...process.env };
    if (env.GEMINI_CLI_HOME) env.GEMINI_CLI_HOME = resolve(env.GEMINI_CLI_HOME);
    const file = plan.file;
    const gemini = plan.id === "gemini";
    const mode = gemini && plan.target && !WINDOWS ? plan.target.mode : null;
    try {
      const options = { cwd: homedir(), env, timeout: 60_000 };
      if (gemini && !WINDOWS) {
        // Gemini replaces the file. Restrict the child alone, from the first byte.
        await promisify(execFile)("/bin/sh", ["-c", 'umask 077 && exec "$@"', "sh", command, ...args], options);
      } else {
        // Windows installs these commands as .cmd files, which need a shell. The arguments are fixed text.
        await promisify(execFile)(command, args, { ...options, shell: WINDOWS });
      }
    } catch {
      throw new Error("The setup command failed. Check that the app can save its settings and try again.");
    } finally {
      if (mode !== null) await chmod(file, mode);
    }
    // Gemini reports success even when it could not save.
    if (gemini && (await planClient("gemini")).status !== "current") {
      throw new Error(`Gemini CLI did not save ${LOCAL_NAME} in ${file}. Check that you can write to that folder.`);
    }
    return;
  }
  if (plan.before === null) {
    await writeOutputFile(plan.file, plan.after, { beforeCommit: check });
    return;
  }
  await atomicWriteFile(plan.file, plan.after, {
    mode: plan.target.mode, preserveMode: true, beforeCommit: check,
  });
}

// The SDK starts with a short environment. Keep an explicit npm offline run in
// the same cache. Never copy shell settings into a client's saved configuration.
function offlineNpmEnv() {
  const offline = process.env.npm_config_offline ?? process.env.NPM_CONFIG_OFFLINE;
  if (!/^(true|1)$/i.test(offline ?? "")) return undefined;
  const cache = process.env.npm_config_cache ?? process.env.NPM_CONFIG_CACHE;
  return { npm_config_offline: "true", ...(cache && { npm_config_cache: resolve(cache) }) };
}

// Start the server the way the clients will and ask for its tools.
async function checkServer(launch = OURS, cwd = homedir()) {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  const client = new Client({ name: "tooldrawer-install", version: VERSION });
  const transport = new StdioClientTransport({ ...launch, cwd, stderr: "pipe" });
  let stderr = "";
  transport.stderr.on("data", (chunk) => { stderr += chunk; });
  // A local profile has nothing to download. Give the whole check one deadline.
  const local = launch === LOCAL_COPY ? { signal: AbortSignal.timeout(10_000) } : undefined;
  try {
    await client.connect(transport, local ?? { timeout: START_TIMEOUT_MS });
    const { tools } = await client.listTools(undefined, local);
    const server = client.getServerVersion();
    const names = tools.map(tool => tool.name);
    if (local) {
      const { MAX_DIRECT_LOCAL_TOOLS } = await import("./mcp-discovery.mjs");
      const expected = LOCAL_TOOLS.length > MAX_DIRECT_LOCAL_TOOLS
        ? ["find_tool", "run_tool", "run_batch"] : [...LOCAL_TOOLS.map(tool => tool.mcpName), "run_batch"];
      if (server?.name !== "tooldrawer" || server.version !== VERSION || !isDeepStrictEqual([...names].sort(), expected.sort())) {
        return { ok: false, message: "This copy did not report the expected ToolDrawer server and tools." };
      }
    }
    return { ok: names.length > 0, version: server?.version, tools: names };
  } catch (err) {
    if (local?.signal.aborted) return { ok: false, message: "This copy did not respond within 10 seconds." };
    // Only carry a known recovery code out of the subprocess diagnostics.
    const code = !local && NPM_RETRY_CODE.exec([stderr, err?.code, err?.message].join("\n"))?.[0];
    return { ok: false, message: code ? "npm reported " + code + "." : "The server did not return its list of tools." };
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

const shown = ({ id, name, status, action, command, file, section, entry, old, before, backup, message }) => ({
  id, name, status, action, command, file, section, entry, old: oldCommand({ old }), backup, message,
  willBackUp: status === "planned" ? before !== null : undefined,
  note: !section && (status === "added" || status === "current") ? CLIENTS[id]?.note : undefined,
});

/**
 * Plan, confirm, apply and check. `say` prints one block of text for a person.
 * Returns the --json result; `ok` is false when a client or the server failed.
 */
export async function install({ client, configFile, skill = true, refreshSkill = false, dryRun = false, yes = false, viaNpx = false, say = () => {}, terminal = null }) {
  if (refreshSkill && configFile !== undefined) {
    throw inputError("Choose either --config or --refresh-skill.", "Use --config for one server profile or --refresh-skill for existing guides.");
  }
  if (refreshSkill && !skill) throw inputError("Choose either --refresh-skill or --no-skill.", "Use --refresh-skill alone to update existing guides.");
  const typed = client?.trim().toLowerCase().replace(/[\s_]+/g, "-");
  const query = ALIASES[typed] ?? typed;
  if (configFile !== undefined) {
    if (!CONFIG_CLIENTS.includes(query)) throw inputError("Name one client that accepts a settings file.", `Choose ${CONFIG_CLIENTS.join(", ")}.`);
    configFile = localPath(configFile);
    const extension = query === "codex" ? ".toml" : ".json";
    if (!configFile.toLowerCase().endsWith(extension) || /[\x00-\x1f\x7f]/.test(configFile)) {
      throw inputError(`Choose a ${extension} settings file.`, `Use --config with a ${extension} path in an existing folder.`);
    }
  } else if (client !== undefined && !INSTALL_CLIENTS.includes(query)) {
    throw inputError(`Cannot set up "${client}".`, `Choose ${INSTALL_CLIENTS.join(", ")}. Other apps: https://tooldrawer.app/install`);
  }
  // A guide can outlive the client command. Refresh without reading settings,
  // running a setup command or starting the server.
  const ids = query ? [query] : refreshSkill ? INSTALL_CLIENTS : INSTALL_CLIENTS.filter(detected);
  if (!ids.length) {
    throw inputError("No supported AI app was found on this computer.",
      `Name one to set it up anyway: ${INSTALL_CLIENTS.join(", ")}. Other apps: https://tooldrawer.app/install`);
  }

  const plans = refreshSkill ? [] : await Promise.all(ids.map(id => planClient(id, configFile)));
  const planned = plans.filter((plan) => plan.status === "planned");
  const skillClients = refreshSkill ? ids.map(id => ({ id })) : plans;
  const skills = skill && !configFile ? await planSkills(skillClients, { refreshOnly: refreshSkill }) : [];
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
      ok: !error, dryRun,
      ...(refreshSkill ? { refreshSkill }
        : configFile ? { server: LOCAL_NAME, launch: LOCAL_COPY }
        : { server: LOCAL_NAME, command: LOCAL_MCP_COMMAND }),
      ...details(), ...extra,
      ...(error && { error: serializeError(error).error }),
    };
  };
  if (refreshSkill) say("Checking existing ToolDrawer guides only. Client settings stay unchanged.");
  else say(plans.map(describe).join("\n\n"));
  for (const s of skills) {
    const action = s.message || s.action || ({ preserved: "keep existing file", missing: "no guide at", current: "already installed" })[s.status];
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

  let localCheck;
  if (configFile) {
    if (plans[0].status === "failed") return result();
    say("\nChecking this copy of ToolDrawer before saving.");
    localCheck = await checkServer(LOCAL_COPY, dirname(plans[0].file));
    if (!localCheck.ok) {
      const error = new ToolError(`Local server check failed. ${localCheck.message} Nothing was changed.`, {
        hint: "Check this installation with `tooldrawer doctor --offline`.",
      });
      Object.assign(plans[0], { status: "failed", message: error.message });
      say(error.message);
      return result({ check: localCheck }, error);
    }
  }
  for (const plan of planned) {
    try {
      await applyPlan(plan);
      plan.status = "added";
      say(`\n${plan.name}: done.${plan.backup ? ` Backup: ${plan.backup}` : ""}`);
    } catch (err) {
      Object.assign(plan, { status: "failed", message: err.message });
      say(`\n${plan.name}: ${err.message}${plan.backup ? ` Backup: ${plan.backup}` : ""}`);
    }
  }
  const ready = plans.filter((plan) => plan.status !== "failed");
  for (const s of pending) {
    if (!refreshSkill && !ready.some(p => s.ids.includes(p.id))) {
      s.status = "skipped";
      continue;
    }
    try {
      await applySkill(s);
      say(s.backup ? `Updated skill at ${s.file}. Backup saved at ${s.backup}` : "Installed skill at " + s.file);
    } catch (err) {
      Object.assign(s, { status: "failed", message: err.message });
      say("Could not install the skill at " + s.file + ". " + err.message);
    }
  }
  if (refreshSkill) {
    if (skills.some(s => s.status === "updated")) say("Restart the agent to use the updated guide.");
    else if (!pending.length) say("No guides were changed.");
    return result();
  }
  if (!ready.length) return result();
  if (configFile) {
    say(`The server listed ${localCheck.tools.length} tools. Open this profile in ${ready[0].name} to check which tools it allows.`);
    return result({ check: localCheck });
  }

  const npmEnv = offlineNpmEnv();
  const doctor = (viaNpx ? LOCAL_NPX : "tooldrawer") + " doctor";
  say(npmEnv
    ? `\nChecking ${LOCAL_NAME} with npm offline. Your client needs access to the same npm cache.`
    : `\nStarting ${LOCAL_NAME} to check it. npx downloads ToolDrawer first if it is not on this computer.`);
  const check = await checkServer({ ...OURS, env: npmEnv });
  if (!check.ok) {
    const reason = check.message ?? "it listed no tools.";
    const hint = NPM_RETRY_CODE.test(reason)
      ? `The setup is saved. Use the same npm cache as your client. When connected, run \`${LOCAL_PREFETCH}\` and repeat setup.`
      : `The setup is saved. Run \`${doctor}\` to find the cause.`;
    say(`It did not start: ${reason}\n${hint}`);
    return result({ check }, new ToolError(`${LOCAL_NAME} did not start: ${reason}`, { hint }));
  }
  say(`It works: ${check.tools.length} tools (${check.tools.join(", ")}).`);
  if (check.version !== VERSION) say(`Your apps will run ToolDrawer ${check.version}. This command is ${VERSION}. Run \`${doctor}\` to see why.`);
  const notes = ready.map((plan) => CLIENTS[plan.id].note).filter(Boolean);
  if (notes.length) say(`\n${notes.join("\n")}`);
  const next = 'Use ToolDrawer to make a voiceover: "The red kite sailed over the dunes."';
  const size = LOCAL_TOOLS.find((tool) => tool.id === "speak").approxSize.match(/~\d+ MB/)[0].slice(1);
  say(`\n${changes.size ? `Restart ${ready.map((plan) => plan.name).join(", ")}, then ask` : "Try asking"}:\n  ${next}\nThe first voiceover downloads a ${size} voice model once.`);
  return result({ check, next });
}
