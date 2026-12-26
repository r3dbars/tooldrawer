// Setup text and measurements that change after an npm publish. Keep this file out of
// scripts/sync-cli-shared.mjs: src/client-setup.js ships inside the package, so editing that after a
// publish makes the release guard stop the site.
import { LOCAL_NAME, LOCAL_PREFETCH, LOCAL_STDIO } from "./connectors.js";

export const CLIENTS_RUN = "2026-12-21"; // scripts/verify-client-configs.mjs

// The npm cache after LOCAL_PREFETCH on an empty cache, 0.6.0 on macOS arm64 and npm 11.19. Measure
// it again after a publish.
export const FIRST_DOWNLOAD = "about 160 MB";

// The block a person pastes into a coding agent. /install and /install.md show the same text.
export const SETUP_PROMPT = `Set up ToolDrawer, a local MCP server for speech, audio, images and video, in this coding agent.

1. Check that Node.js 20.12 or newer is installed.
2. Run this and wait for it to finish. It downloads ${FIRST_DOWNLOAD} once.
${LOCAL_PREFETCH}
3. Use this agent’s own MCP setup to add a local stdio server named ${LOCAL_NAME} with command ${LOCAL_STDIO.command} and arguments ${JSON.stringify(LOCAL_STDIO.args).replaceAll(",", ", ")}. Keep all other settings. If ${LOCAL_NAME} is already there, update it instead of adding a second one.
4. List the tools on ${LOCAL_NAME}. Check for speak and transcribe. For version 0.10.0 or later, also check for add_captions, reframe_video and run_batch. Report any missing tools. If it says disconnected or timed out, wait a minute and check again.
5. Tell me what you verified and whether I need to restart. If you can’t change the settings, give me the exact steps for this agent.`;
