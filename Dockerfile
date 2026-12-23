# ToolDrawer local stdio MCP server (packages/tooldrawer).
#
#   docker build -t tooldrawer .
#   docker run -i --rm tooldrawer
#
# Speaks MCP over stdin/stdout. To let tools read and write files in the current folder and
# keep downloaded models between runs:
#
#   docker run -i --rm -v "$PWD:/work" -w /work -e TD_SPEECH_DIR=/work \
#     -v tooldrawer-models:/home/node/.cache/tooldrawer tooldrawer
#
# The image holds code only. No model weights are baked in or fetched at build or start, so
# `initialize` and `tools/list` answer offline. Each tool downloads its pinned, SHA-256
# checked model on first use. ffmpeg, which reads audio other than WAV, is not installed.
# Neither is Chrome, so edit_video and reframe_video are listed but cannot run here.
FROM node:24-slim

ENV NODE_ENV=production \
    ONNXRUNTIME_NODE_INSTALL=skip \
    TOOLDRAWER_CACHE_DIR=/home/node/.cache/tooldrawer

WORKDIR /opt/tooldrawer

# Install scripts are skipped: onnxruntime-node and sharp ship prebuilt Linux binaries, and
# onnxruntime-node's script only fetches optional CUDA files this CPU image never loads.
# Its macOS and Windows binaries (~160 MB) are removed; Linux loads only bin/napi-v6/linux.
COPY packages/tooldrawer/package.json packages/tooldrawer/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
 && rm -rf node_modules/onnxruntime-node/bin/napi-v6/darwin node_modules/onnxruntime-node/bin/napi-v6/win32 \
 && npm cache clean --force

COPY packages/tooldrawer/bin ./bin
COPY packages/tooldrawer/src ./src
COPY packages/tooldrawer/README.md packages/tooldrawer/LICENSE ./

# The model cache exists up front so a volume mounted there is writable by the node user.
RUN ln -s /opt/tooldrawer/bin/tooldrawer.mjs /usr/local/bin/tooldrawer \
 && mkdir -p "$TOOLDRAWER_CACHE_DIR" \
 && chown -R node:node /home/node/.cache

USER node
WORKDIR /home/node

CMD ["tooldrawer", "mcp"]
