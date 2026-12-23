// Flags for commands that start real work, so that typing one is safe. --help prints the usage before
// anything runs. A typo, a stray word or a flag that npm kept stops with the usage, the reason last.
import { parseArgs } from "node:util";

export function refuse(reason, usage) {
  console.error(`${usage}\n\n${reason}`);
  process.exit(2);
}

// command is the npm script's name. options are parseArgs options, without help. Returns the values.
export function readArgs(command, usage, options = {}) {
  // `npm run x --flag` without the extra -- never reaches the script: npm takes it as its own setting.
  // A command that x starts with node inherits that setting, so only the script npm started looks.
  const kept = process.env.npm_lifecycle_event === command && Object.keys(options).find(name =>
    process.env["npm_config_" + name.replaceAll("-", "_")] === "true" && !process.argv.some(arg => arg.split("=")[0] === "--" + name));
  if (kept) refuse(`npm kept --${kept} for itself. Put -- before it: npm run ${command} -- --${kept}`, usage);
  try {
    const { values } = parseArgs({ options: { ...options, help: { type: "boolean", short: "h" } } });
    if (!values.help) return values;
  } catch (error) {
    refuse(error.message.split(". To specify")[0], usage);
  }
  console.log(usage);
  process.exit(0);
}
