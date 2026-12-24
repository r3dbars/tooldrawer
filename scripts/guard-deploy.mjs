// Wrangler runs this before it bundles the Worker ([build] in wrangler.toml). That config is production's,
// so without this a plain `wrangler deploy` would put this folder on tooldrawer.app.
const { WRANGLER_COMMAND: command, TOOLDRAWER_DEPLOY: reason } = process.env;
if (!["dev", "types"].includes(command) && !["release", "dry-run"].includes(reason)) {
  console.error("Refused: this config deploys to tooldrawer.app. To go live use npm run release. To check the bundle use npm run check:worker.");
  process.exitCode = 1;
}
