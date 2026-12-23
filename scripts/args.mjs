// Flags for commands that start real work, so that typing one is safe. --help prints the usage before
// anything runs. A typo, a stray word, an empty value or a flag that npm kept stops with the usage, the
// reason last.
//
// usage is the text to print, or import.meta for the comment at the top of the script. command is the
// npm script's name, a list when it has two, or null for a file without one.
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

// `if (isMain(import.meta))` holds the part that runs only when Node starts this file itself. It sees
// through a symlink such as /tmp. import.meta.main is missing before Node 24.2, and the script would
// then do nothing and exit 0.
export function isMain(meta) {
  try { return meta.main ?? realpathSync(process.argv[1]) === realpathSync(fileURLToPath(meta.url)); } catch { return false; }
}

export const usageText = usage => typeof usage === "string" ? usage
  : readFileSync(fileURLToPath(usage.url), "utf8").match(/(?:^\/\/.*\n)+/m)[0].replace(/^\/\/ ?/gm, "").trimEnd();

export function refuse(reason, usage) {
  console.error(`${usageText(usage)}\n\n${reason}`);
  process.exit(2);
}

// What was typed for this script. After a bare -- come the words of a command that it starts.
function typed() {
  const args = process.argv.slice(2), end = args.indexOf("--");
  return end < 0 ? args : args.slice(0, end);
}

// `npm run x --flag` without the extra -- never reaches the script: npm takes it as its own setting,
// and --no-flag turns that setting off. A command that x starts with node inherits it, so only the
// script npm started looks. npm gives every script its own two folders, cache and prefix.
function refuseKept(names, usage, flags) {
  const command = [names].flat().find(name => name === process.env.npm_lifecycle_event);
  const npmHas = name => !["cache", "prefix"].includes(name) && "npm_config_" + name.replace(/^no-/, "").replaceAll("-", "_") in process.env;
  const kept = command && flags.find(name =>
    npmHas(name) && !typed().some(arg => arg.split("=")[0] === "--" + name));
  if (kept) refuse(`npm kept --${kept} for itself. Put -- before it: npm run ${command} -- --${kept}`, usage);
}

// For a command that reads its own flags. Call it before that, with a usage that names every flag.
export function guardArgs(command, usage) {
  refuseKept(command, usage, usageText(usage).match(/(?<=--)[a-z][a-z-]*/g) ?? []);
  if (!typed().some(arg => arg === "--help" || arg === "-h")) return;
  console.log(usageText(usage));
  process.exit(0);
}

// options are parseArgs options, without help. Returns the values.
export function readArgs(command, usage, options = {}) {
  refuseKept(command, usage, Object.keys(options));
  let values;
  try { ({ values } = parseArgs({ options: { ...options, help: { type: "boolean", short: "h" } } })); } catch (error) {
    refuse(error.message.split(". To specify")[0], usage);
  }
  if (values.help) {
    console.log(usageText(usage));
    process.exit(0);
  }
  // An unset shell variable arrives as an empty value. Read as no flag, --only "" would run everything.
  const empty = Object.keys(values).find(name => values[name] === "");
  if (empty) refuse(`--${empty} is empty. Give it a value or leave it out.`, usage);
  return values;
}
