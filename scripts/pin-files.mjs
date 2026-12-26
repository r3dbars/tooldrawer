// Every file under src/tools that pins models, whatever it is called: a JSON object with an
// entry that lists `files`. Paths are relative to the repo. check-fast.mjs loads this before
// anything is built, so it imports nothing from the app.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

export function pinFiles(root = ROOT) {
  return readdirSync(path.join(root, "src/tools"), { recursive: true })
    .filter(name => name.endsWith(".json"))
    .map(name => "src/tools/" + name.split(path.sep).join("/")).sort()
    .filter(name => {
      let data;
      // A file that does not parse stays in the list, so add-model --check names it.
      try { data = JSON.parse(readFileSync(path.join(root, name), "utf8")); } catch { return true; }
      return Object.values(data).some(entry => entry?.files);
    });
}
