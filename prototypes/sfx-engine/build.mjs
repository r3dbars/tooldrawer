// Builds everything into one folder: node build.mjs <output folder>
// Needs clang++ and ffmpeg. For live sliders it also needs wasm-ld (set WASM_LD, or have a Rust toolchain);
// without it the page plays the rendered MP3s instead.
import { execFile, execFileSync as run } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const here = dirname(fileURLToPath(import.meta.url)), out = process.argv[2];
if (!out) { console.error("usage: node build.mjs <output folder>"); process.exit(2); }
const tmp = mkdtempSync(join(tmpdir(), "sfx-")), audio = join(out, "audio");
const clang = process.platform === "darwin" ? "/usr/bin/clang++" : "clang++";
const flags = ["-std=c++20", "-O2", "-Wall", "-Wno-missing-designated-field-initializers"];

function wasm() {
  // Rust ships wasm-ld but not always the path to its own LLVM library, so point at it and use the first one that starts
  const chains = join(homedir(), ".rustup/toolchains"), found = process.env.WASM_LD ? [[process.env.WASM_LD, process.env]] : [];
  if (existsSync(chains)) for (const c of readdirSync(chains)) {
    const lib = join(chains, c, "lib"), env = { ...process.env, DYLD_LIBRARY_PATH: lib, LD_LIBRARY_PATH: lib };
    if (existsSync(join(lib, "rustlib"))) for (const t of readdirSync(join(lib, "rustlib"))) found.push([join(lib, "rustlib", t, "bin/gcc-ld/wasm-ld"), env]);
  }
  const [ld, env] = found.find(([f, env]) => { try { run(f, ["--version"], { env, stdio: "ignore" }); return true; } catch { return false; } }) || [];
  if (!ld) { console.warn("wasm-ld not found: building without live sliders"); return ""; }
  run(clang, ["--target=wasm32", ...flags, "-Os", "-nostdlib", "-mbulk-memory", "-fvisibility=hidden", "-c", join(here, "wasm.cpp"), "-o", join(tmp, "sfx.o")], { stdio: "inherit" });
  run(ld, ["--no-entry", "--export-dynamic", "--allow-undefined", "--strip-all", join(tmp, "sfx.o"), "-o", join(tmp, "sfx.wasm")], { env, stdio: "inherit" });
  const bytes = readFileSync(join(tmp, "sfx.wasm")), page = readFileSync(join(here, "page.html"), "utf8");
  const missing = WebAssembly.Module.imports(new WebAssembly.Module(bytes)).filter(i => !page.includes(`${i.name}:`));
  if (missing.length) throw new Error("page.html does not supply " + missing.map(i => i.name).join(", "));   // else the page would fall back silently
  return bytes.toString("base64");
}

// 26 bars, 0-9, so each button can show the shape of its sound
function bars(wav) {
  const b = readFileSync(wav), n = (b.length - 44) / 4, peaks = Array(26).fill(0);
  for (let i = 0; i < n; i++) { const k = Math.floor(i / n * 26); peaks[k] = Math.max(peaks[k], Math.abs(b.readInt16LE(44 + i * 4)), Math.abs(b.readInt16LE(46 + i * 4))); }
  const top = Math.max(...peaks); return peaks.map(p => Math.round(9 * Math.sqrt(p / top))).join("");
}

rmSync(audio, { recursive: true, force: true }); mkdirSync(audio, { recursive: true });
const cli = join(tmp, "sfx");
run(clang, [...flags, join(here, "render.cpp"), "-o", cli], { stdio: "inherit" });
const sounds = JSON.parse(run(cli, ["list"], { encoding: "utf8" }));
const rendered = run(cli, ["render", audio], { encoding: "utf8" }).trim().split("\n").map(l => l.split("\t"));
const manifest = [], page = [];
sounds.forEach((s, i) => {
  const variants = s.variants.map((label, v) => {
    const [id, seconds] = rendered[i * 3 + v], wav = join(audio, id + ".wav");
    manifest.push({ id, group: s.group, name: `${s.name}: ${label}`, sound: s.id, variant: label, description: s.description, duration: Number(seconds), file: `audio/${id}.mp3`, wav: `audio/${id}.wav` });
    return { id, label, bars: bars(wav) };
  });
  page.push({ name: s.name, group: s.group, about: s.description, variants });
});
const queue = manifest.map(m => m.id), encode = promisify(execFile);            // four encoders at a time
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let id; (id = queue.pop());) await encode("ffmpeg", ["-v", "error", "-y", "-i", join(audio, id + ".wav"), "-threads", "1", "-c:a", "libmp3lame", "-q:a", "2", "-map_metadata", "-1", join(audio, id + ".mp3")]);
}));
writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
const w = wasm();
writeFileSync(join(out, "index.html"), readFileSync(join(here, "page.html"), "utf8").replace("__SOUNDS__", () => JSON.stringify(page).replace(/</g, "\\u003c")).replace("__WASM__", () => w));
rmSync(tmp, { recursive: true });
console.log(`${sounds.length} sounds, ${manifest.length} files, wasm ${Math.round(w.length * .75 / 1024)} KB -> ${out}`);
