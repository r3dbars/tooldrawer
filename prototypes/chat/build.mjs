// Package the demo as a single offline document, including the two actual voice takes.
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  HOSTED_MCP_URL,
  CHATGPT_PLUGINS_URL,
  CLAUDE_CONNECTORS_URL,
  CLI_COMMANDS,
  SETUP,
} from "../../src/connectors.js";
const base = fileURLToPath(new URL("./", import.meta.url));
const read = (file) => readFileSync(base + file, "utf8");
const config = {
  url: HOSTED_MCP_URL,
  chatgpt: CHATGPT_PLUGINS_URL,
  claude: CLAUDE_CONNECTORS_URL,
  codex: CLI_COMMANDS.find((x) => x.id === "codex").cmd,
  setup: SETUP,
};
const type = { woff2: "font/woff2", webp: "image/webp", png: "image/png", mp3: "audio/mpeg" };
const page = read("index.html")
  .replace("/* styles */", () => read("chat.css"))
  .replace("/* script */", () => "const config = " + JSON.stringify(config) + ";\n" + read("story.js"))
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
  writeFileSync(dist + file, html);
  console.log(file, Math.round(Buffer.byteLength(html) / 1024), "KB");
}
