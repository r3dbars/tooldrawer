// /install.md: the setup on /install for agents, written from the same client data.
// Order and wording follow public/install.html. tests/install-page.test.mjs compares the two.
import { FILE_PRIVACY, HOSTED_MCP_URL, LOCAL_CLI_EXAMPLES, LOCAL_MCP_COMMAND, LOCAL_NPX, LOCAL_PREFETCH, SETUP, firstRun } from "../connectors.js";
import { CLIENT_SETUP } from "../client-setup.js";
import { FIRST_DOWNLOAD, SETUP_PROMPT } from "../setup-prompt.js";
import { TOOLS_CATALOG } from "./catalog.js";
import { localRecipes } from "./discovery.js";

export const INSTALL_LEDE = "Give your AI text to speech, transcription, audio cleanup, background removal, image upscaling, captions, video editing, video reframing, scene search, speaker labels and music removal. Free on your device. No ToolDrawer account or API key required.";
const RESULTS = {
  voice: "WAV voiceover",
  transcribe: "English transcript",
  "clean-audio": "WAV with less noise",
  cutout: "Transparent PNG",
  upscale: "Larger PNG",
  "edit-video": "Video without the ums and long pauses",
  "add-captions": "Video with permanent captions",
  "reframe-video": "Vertical video that follows the speaker",
  "find-moments": "Ranked video timestamps, thumbnails and optional clips",
  "identify-speakers": "Speaker-labeled turns as JSON, SRT, VTT or TXT",
  "remove-music": "Voice-only WAV or video without background music",
};
// In the source but not in the npm package these pages install. When a tool is added here or removed,
// update the table and notes in public/install.html with it.
export const NOT_ON_NPM = Object.keys(RESULTS).filter(id => !Object.hasOwn(LOCAL_CLI_EXAMPLES, id));
export const INSTALL_TOOLS = Object.entries(RESULTS).map(([id, result]) => {
  const tool = TOOLS_CATALOG.find(t => t.id === id);
  return { name: tool.name, path: tool.path, result, hosted: tool.mcpToolName, local: NOT_ON_NPM.includes(id) ? null : localRecipes[id]?.call.name ?? null };
});
// A tool the npm package has no command for.
const NO_LOCAL = "No local command";
export const VIDEO_NOTE = "Remove Fillers & Pauses needs desktop Chrome. The local command cuts ums and long pauses and downloads about 580 MB on first use. Use a Mac or Windows computer. Cutting chosen words by number needs a newer command-line version that isn’t published yet. To pick words on screen, open it in chat or on the website. Reframe Video needs the same setup. Its local command needs version 0.9.0 or later and downloads about 23 MB on first use.";
export const BATCH_NOTE = `For many files or several steps, your agent can call \`run_batch\`. For terminal examples, run \`${LOCAL_NPX} batch --help\`. Both batch options need version 0.9.0 or later.`;

const block = (language, text) => "```" + language + "\n" + text + "\n```";
const steps = list => list.map((step, i) => `${i + 1}. ${step}`).join("\n");

function localClient({ name, local }) {
  if (local.command) {
    const setup = `### ${name}\n\n${block("sh", LOCAL_PREFETCH + "\n" + local.command)}`;
    return local.note ? setup + "\n\n" + local.note : setup;
  }
  const file = local.files ? Object.values(local.files).map(f => "`" + f + "`").join(" or ") : local.file;
  return `### ${name}\n\nAdd to ${file}:\n\n` + (local.config ? block("json", JSON.stringify(local.config, null, 2)) : block("yaml", local.yaml));
}

export const installMarkdown = site => `# Add ToolDrawer to your AI

${INSTALL_LEDE}

| Tool | Result | Hosted call | Local call |
| --- | --- | --- | --- |
${INSTALL_TOOLS.map(t => `| [${t.name}](${site}${t.path}) | ${t.result} | \`${t.hosted}\` | ${t.local ? "`" + t.local + "`" : NO_LOCAL} |`).join("\n")}

${VIDEO_NOTE}

Find Video Moments, Identify Speakers and Remove Background Music need version 0.11.0 or later to run locally.

${BATCH_NOTE}

## Make a voiceover with subtitles

With Node.js 20.12 or newer, start in an empty folder. The first command downloads the package and the voice model.

${block("sh", LOCAL_NPX + ' speak "The red kite sailed over the dunes." -o kite.wav')}

Only continue if the command saved the new recording. In the same folder, run this to download the transcription model and save subtitles.

${block("sh", LOCAL_NPX + " transcribe kite.wav --format srt -o kite.srt")}

With local MCP, start a new conversation after setup. Try this request in an empty project folder.

${block("text", "Use ToolDrawer locally to read “The red kite sailed over the dunes.” Save kite.wav and make kite.srt from that recording. Check the subtitle timing and all seven words. Show me both file paths.")}

After a successful local MCP call, pass \`structuredContent.path\` from \`speak\` to \`transcribe\` as \`inputPath\`. Play the WAV and compare the words with the SRT. Check the last word and punctuation.

For a folder, see the agent skills for [narrating scripts](${site}/.well-known/agent-skills/free-text-to-speech/SKILL.md) and [making subtitles](${site}/.well-known/agent-skills/subtitle-generator/SKILL.md).

### Work offline or retry a download

While connected, run both lines to save the package and the two models.

${block("sh", `${LOCAL_NPX} cache prepare speak --voice af_heart
${LOCAL_NPX} cache prepare transcribe`)}

For offline runs, add \`--offline\` just after \`npx\` for npm and again at the end of each command for ToolDrawer. For local MCP, use \`offline: true\` on each call. The server must already be available.

If npm says \`ENOTCACHED\`, reconnect and run both preparation lines. If only the subtitle model is missing, prepare \`transcribe\`. Keep the WAV and retry just the subtitle step offline.

${block("sh", "npx --offline -y --ignore-scripts tooldrawer@latest transcribe kite.wav --format srt -o kite.srt --offline")}

## Coding agents: local server

Works on files on this computer. Paste this into the agent:

${block("text", SETUP_PROMPT)}

Or set it up by hand. Run this once first and wait for it to finish. It downloads ${FIRST_DOWNLOAD}.

${block("sh", LOCAL_PREFETCH)}

The server command is \`${LOCAL_MCP_COMMAND}\`. If a client says disconnected or timed out, wait a minute and check again. If a settings file already has servers, merge the entry in and keep the rest.

${CLIENT_SETUP.filter(client => client.local).map(localClient).join("\n\n")}

## Chat apps: hosted server

Add \`${HOSTED_MCP_URL}\` (Streamable HTTP, no sign-in). The tools open in a panel. Files the person chooses there stay on their device.

### ChatGPT

Open [Plugins](${SETUP.chatgpt.href}). Use \`${HOSTED_MCP_URL}\` for the MCP server URL.

${steps(SETUP.chatgpt.steps)}

${SETUP.chatgpt.limits}

### Claude

Open [the Claude connector form](${SETUP.claude.href}). The server URL should be \`${HOSTED_MCP_URL}\`.

${steps(SETUP.claude.steps)}

${SETUP.claude.limits}

### Check either connection

${firstRun("claude")} Replay the last line, compare it with the transcript and save the TXT file. If the panel or connector is unavailable, [open Speech to Text in the browser](${site}/transcribe).

${FILE_PRIVACY} Files attached to chat go to your chat provider.
`;
