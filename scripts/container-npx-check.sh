#!/usr/bin/env bash
# Runs the packed tooldrawer tarball the way a fresh machine gets it: through
# `npx -y`, as a non-root user, with an empty HOME and npm cache, and checks
# real output. CI runs it inside a clean node:22-bookworm-slim container
# (.github/workflows/local-package.yml, job "Clean container").
#
#   scripts/container-npx-check.sh <tooldrawer-x.y.z.tgz> <expected version>
#
# Writes a summary to $SUMMARY (default: ./container-summary.md).
set -euo pipefail

TARBALL="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
EXPECTED="$2"
HERE="$(cd "$(dirname "$0")" && pwd)"
SUMMARY="${SUMMARY:-$PWD/container-summary.md}"
SPEC="file:$TARBALL"
WORK="$(mktemp -d)"
cd "$WORK"

note() { echo "$*" | tee -a "$SUMMARY"; }
fail() { note "FAIL: $*"; exit 1; }
td() { npx -y "$SPEC" "$@"; }

note "## Clean container: npx -y tooldrawer $EXPECTED"
note ""
note "- OS: $(. /etc/os-release && echo "$PRETTY_NAME"), $(uname -m)"
note "- Node $(node --version)"
note "- User: $(id -un) (uid $(id -u)), HOME=$HOME"
[ "$(id -u)" != "0" ] || fail "running as root"
[ -z "$(ls -A "$HOME")" ] || fail "HOME is not empty: $(ls -A "$HOME")"
NPM_CACHE="${npm_config_cache:-$HOME/.npm}"
note "- npm cache: $NPM_CACHE (exists before the first npx: $([ -e "$NPM_CACHE" ] && echo yes || echo no))"
[ ! -e "$NPM_CACHE" ] || fail "npm cache is not empty"
note "- ONNXRUNTIME_NODE_INSTALL=${ONNXRUNTIME_NODE_INSTALL:-unset}"

start=$(date +%s)
version="$(td --version | tail -n 1)"
note "- \`npx -y <tarball> --version\` → $version ($(( $(date +%s) - start )) s from an empty cache)"
[ "$version" = "$EXPECTED" ] || fail "version $version, expected $EXPECTED"
# npm 10.5 creates its cache even for --version. Read it only after the cold start.
note "- npm $(npm --version)"

td list --json > list.json
count="$(node -e 'const j=require("./list.json"); if (!j.ok) process.exit(1); console.log(j.count)')"
note "- \`list --json\` → $count tools"

set +e
td doctor --json --offline > doctor.json
doctor_exit=$?
set -e
node -e '
  const j = require("./doctor.json");
  const c = j.checks;
  const line = Object.entries(c).map(([k, v]) => k + "=" + v.status).join(", ");
  console.log(line);
  if (c.node.status !== "ok" || c.platform.status !== "ok" || c.cache.status !== "ok") process.exit(1);
' > doctor.txt || fail "doctor checks: $(cat doctor.txt)"
note "- \`doctor --json --offline\` → exit $doctor_exit, $(cat doctor.txt)"

node "$HERE/mcp-list-tools.mjs" npx -y "$SPEC" mcp > mcp.json
mcp_tools="$(node -e 'const j=require("./mcp.json"); console.log(j.tools.length + " tools, server " + j.server + " " + j.version)')"
note "- \`npx -y <tarball> mcp\` initialize + tools/list → $mcp_tools"
node -e 'const j=require("./mcp.json"), l=require("./list.json"); const a=j.tools.sort().join(), b=[...l.tools.map(t=>t.mcpName),"run_batch"].sort().join(); if (a!==b) { console.error(a, "vs", b); process.exit(1); }' \
  || fail "MCP tools differ from list --json"

# A real model-backed round trip: speak a sentence, then transcribe it back.
SENTENCE="The quick brown fox jumps over the lazy dog."
td speak "$SENTENCE" -o fox.wav --json > speak.json
node -e '
  const fs = require("fs");
  const b = fs.readFileSync("fox.wav");
  if (b.toString("ascii", 0, 4) !== "RIFF" || b.toString("ascii", 8, 12) !== "WAVE") throw new Error("not a WAV");
  const rate = b.readUInt32LE(24), bytesPerSec = b.readUInt32LE(28);
  const seconds = (b.length - 44) / bytesPerSec;
  if (seconds < 1 || seconds > 10) throw new Error("duration " + seconds);
  const s = require("./speak.json");
  if (!s.ok) throw new Error("speak not ok");
  console.log(rate + " Hz, " + seconds.toFixed(2) + " s, " + b.length + " bytes, source " + (s.source ?? "n/a"));
' > speak.txt || fail "speak output: $(cat speak.txt)"
note "- \`speak\` → fox.wav $(cat speak.txt)"

td transcribe fox.wav --json > transcript.json
node -e '
  const t = require("./transcript.json");
  const text = (t.text ?? (t.segments ?? []).map(s => s.text).join(" ")).toLowerCase();
  const words = ["quick", "brown", "fox", "lazy", "dog"].filter(w => text.includes(w));
  console.log(JSON.stringify(text.trim()) + " (" + words.length + "/5 key words)");
  if (words.length < 4) process.exit(1);
' > transcript.txt || fail "transcript: $(cat transcript.txt)"
note "- \`transcribe fox.wav\` → $(cat transcript.txt)"

# Edit Video needs Google Chrome, which this container does not have. It must say
# so at once: exit 4, where to get Chrome, no model download and no output file.
set +e
td edit-video fox.wav -o refused.mp4 --offline --json > video.json
video_exit=$?
set -e
[ "$video_exit" = "4" ] || fail "edit-video without Chrome exited $video_exit, expected 4: $(cat video.json)"
[ ! -e refused.mp4 ] || fail "edit-video without Chrome left an output file"
node -e '
  const { ok, error } = require("./video.json");
  if (ok || error.code !== "unsupported" || !/Google Chrome/.test(error.message) || !/google\.com\/chrome/.test(error.hint)) process.exit(1);
  console.log(error.message);
' > video.txt || fail "edit-video without Chrome: $(cat video.json)"
note "- \`edit-video\` without Chrome → exit 4, \"$(cat video.txt)\" (editing itself is not tested here)"

# The releases people get from npm today. Recorded, not required.
for published in tooldrawer@0.5.2 tooldrawer@latest; do
  set +e
  out="$(npx -y "$published" --version 2>&1 | tail -n 1)"
  code=$?
  tools="$(node "$HERE/mcp-list-tools.mjs" npx -y "$published" mcp 2>&1 | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);console.log(j.tools.length+" MCP tools")}catch{console.log("MCP failed: "+s.slice(0,200))}})')"
  set -e
  note "- Published \`npx -y $published\` → exit $code, version $out, $tools"
done

note ""
note "PASS"
