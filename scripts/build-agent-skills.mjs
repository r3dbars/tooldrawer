// Canonical Markdown lives at the public discovery URLs. Package the same bytes for offline stdio.
//
//   node scripts/build-agent-skills.mjs          write the public index and the package's copy
//   node scripts/build-agent-skills.mjs --check  fail if either is stale
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { readArgs } from "./args.mjs";

const { check } = readArgs(null, import.meta, { check: { type: "boolean" } });
const base = new URL("../public/.well-known/agent-skills/", import.meta.url);
const names = readdirSync(base, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name).sort();
const skills = ["tooldrawer", ...names.filter(n => n !== "tooldrawer")].map(name => {
  const text = readFileSync(new URL(name + "/SKILL.md", base), "utf8");
  const front = /^---\nname: ([a-z0-9-]+)\ndescription: (.+)\n---\n/.exec(text);
  if (front?.[1] !== name || front[2].length > 1024) throw Error("Invalid skill " + name);
  const digest = "sha256:" + createHash("sha256").update(text).digest("hex");
  return { name, description: front[2], digest, text };
});
function emit(url, data) {
  const content = JSON.stringify(data, null, 2) + "\n";
  if (!check) writeFileSync(url, content);
  else if (readFileSync(url, "utf8") !== content) throw Error("Rebuild " + fileURLToPath(url));
}
emit(new URL("index.json", base), {
  $schema: "https://schemas.agentskills.io/discovery/0.2.0/schema.json",
  skills: skills.map(({name, description, digest}) => ({
    name, description, type: "skill-md", url: "/.well-known/agent-skills/" + name + "/SKILL.md", digest,
  })),
});
emit(new URL("../packages/tooldrawer/src/skills.generated.json", import.meta.url), skills);
