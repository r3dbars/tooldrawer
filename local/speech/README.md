# Text to Speech on a local agent

Use this server with an MCP client that can launch a local process. The hosted ToolDrawer connector remains separate. This proof uses Node 24, the eight English Kokoro voices and the same speech model files as the website.

## Try it

From the repository root, run `npm ci --prefix local/speech`. Configure your client to run `node` with the absolute path to `local/speech/server.mjs` as its only argument, over stdio. Give the tool a few minutes on first use for model downloads or longer scripts.

Ask your agent to use ToolDrawer’s local **Text to Speech** tool.

1. “Give this a warm female voice and return the WAV. The last train pulled away just as the sun came up.”
2. “Try a British female voice, 15% faster. Keep the original.”
3. “Open the second take so I can change a line.”

The first call runs `text_to_speech({text, voice: "warm female"})`. For the second, use `text_to_speech({takeId, voice: "british female", speed: 1.15})`. Changed scripts, voices or speeds get a new WAV. An identical request in the same session reuses a previous take if the file still matches its checksum. Use the returned absolute path for local file handoff or read the returned MCP resource for the audio bytes. Whether the chat displays an attachment depends on the client.

Use `open_speech({takeId})` in an MCP Apps host for interactive review. It returns the source script, narrator and speed along with the existing WAV in result metadata. In the player, Play creates a new take only after a change. The speed key changes listening speed. To bake a speed into the WAV, pass it to the agent tool.

## Limits and privacy

- English only, up to 1,800 characters, speed 0.75–1.5. Uncommon words may be spelled out. Word highlights are estimates.
- The latest 32 takes can be reopened within the same process. Restarting the server clears the script history. WAV files remain under `~/Downloads/ToolDrawer` or the directory set by the operator in `TD_SPEECH_DIR`.
- Speech runs locally. The first use downloads model assets from models.tooldrawer.app and checks their hashes against the repository manifest. A model cache is shared with local QA under `dist/qa-models`. Your agent and its host can see tool arguments and results. Use synthetic text for testing.
- The player requires a host that supports MCP Apps, passes through tool result metadata and lets the app call tools for edits. Host message limits can constrain long recordings. Without Apps support the agent still gets a WAV.

## Check the proof

Run `npm test --prefix local/speech` for real model and protocol tests. Run `npm run review --prefix local/speech` for a six-hour loopback preview at http://127.0.0.1:9361/. This starts a real stdio server and shows two generated takes in a simulated host. Preview files go to `dist/speech-review`. With the preview running, use `npm run test:review --prefix local/speech` for Chrome and WebKit. The page uses the same player source as `prototypes/voice`. The production website and hosted connector are unchanged.
