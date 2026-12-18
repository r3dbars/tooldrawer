// Package the demo as a single offline document, including the two actual voice takes.
import { execFileSync } from "node:child_process";
import { TOOLS_CATALOG } from "../../src/worker/catalog.js";
import { iconSvg, wordmarkSvg, markSvg } from "../../src/brand.js";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  HOSTED_MCP_URL,
  CHATGPT_PLUGINS_URL,
  CLAUDE_CONNECTORS_URL,
  CLI_COMMANDS,
  SETUP,
} from "../../src/connectors.js";
import { receipt, csv } from "../../src/tools/formats.js";

const receipts = [
  ["Sun Grove", "06/12/26", "Lemons", "12.50"],
  ["Ice House", "06/13/26", "Ice", "4.00"],
  ["Cup Shop", "06/14/26", "Cups", "8.25"],
];
const slips = receipts
  .map(
    ([shop, date, item, total]) =>
      `<div class="slip"><strong>${shop}</strong><span>${date}</span><b>${item}</b><span>TOTAL $${total}</span><i></i></div>`,
  )
  .join("");
const rows = receipts.map(([shop, date, item, total]) =>
  receipt({ name: item + ".txt", text: [shop, date, item, "TOTAL $" + total].join("\n") }),
);
const base = fileURLToPath(new URL("./", import.meta.url));
const read = (file) => readFileSync(base + file, "utf8");
// Reuse catalog artwork. Builds without libwebp can embed the originals.
function thumbnail(art) {
  const file = base + "../../public/art/" + art + ".webp";
  try {
    return execFileSync("cwebp", ["-quiet", "-resize", "132", "0", "-q", "78", file, "-o", "-"]);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return readFileSync(file);
  }
}
const tools = TOOLS_CATALOG.filter((t) => t.status === "live").map(
  ({ name, path, art, tagline, tags, category, examplePrompt }) => ({
    name,
    tagline,
    url: new URL(path, HOSTED_MCP_URL).href,
    icon: "data:image/webp;base64," + thumbnail(art).toString("base64"),
    search: [name, tagline, category, examplePrompt, ...tags].join(" ").toLowerCase(),
  }),
);
const config = {
  tools,
  rows,
  url: HOSTED_MCP_URL,
  chatgpt: CHATGPT_PLUGINS_URL,
  claude: CLAUDE_CONNECTORS_URL,
  codex: CLI_COMMANDS.find((x) => x.id === "codex").cmd,
  setup: SETUP,
};
const type = { woff2: "font/woff2", webp: "image/webp", png: "image/png", mp3: "audio/mpeg" };
const page = read("index.html")
  .replace("{{wordmark}}", () => wordmarkSvg)
  .replaceAll("{{drawer-t}}", () => markSvg)
  .replaceAll("{{app-t}}", () => iconSvg)
  .replace("/* styles */", () => read("chat.css"))
  .replace(
    "/* script */",
    () =>
      "const config = " +
      JSON.stringify(config).replaceAll("<", "\\u003c") +
      ";\n" +
      csv.toString() +
      "\n" +
      read("story.js"),
  )
  .replaceAll("{{repo}}", "https://github.com/r3dbars/tooldrawer")
  .replaceAll("{{count}}", String(tools.length))
  .replace("{{receipts}}", () => slips)
  .replaceAll("{{question}}", () => read("question.html"))
  .replace(/{{icon:(.*?)}}/g, (_, name) =>
    read("../../public/art/apps/" + name + ".svg").replace("<svg ", '<svg aria-hidden="true" '),
  )
  .replace(/{{file:(.*?)}}/g, (_, file) => {
    const path = file === "inter.woff2" ? "../../public/fonts/" : "assets/";
    return (
      "data:" + type[file.split(".").pop()] + ";base64," + readFileSync(base + path + file).toString("base64")
    );
  });
const dist = base + "../../dist/";
mkdirSync(dist, { recursive: true });
for (const embed of [true, false]) {
  const file = embed ? "ToolDrawer-chat-inline.html" : "ToolDrawer-chat.html";
  const html = page.replace(
    "/* frame */",
    embed
      ? ".stage{height:700px;border-radius:var(--radius,16px)}"
      : "html,body{margin:0;padding:0}.stage{height:100dvh}",
  );
  if (embed) {
    for (const section of ["how", "more-tools"]) {
      const focused = html.replace('class="stage"', 'class="stage" data-review="' + section + '"');
      writeFileSync(dist + "ToolDrawer-" + section + "-inline.html", focused);
    }
  }
  writeFileSync(dist + file, html);
  console.log(file, Math.round(Buffer.byteLength(html) / 1024), "KB");
}
