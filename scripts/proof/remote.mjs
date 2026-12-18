// npm run proof -- --host <alias>[,<alias>]: run proofs on other computers and keep their reports here.
//
//   npm run proof -- --host m1mac --only field-regression
//   npm run proof -- --host m1mac,omarchy --mutate-only --only field-regression
//   npm run proof -- --host local --only field-regression   same steps in a fresh folder on this Mac
//
// The controller packs every Git-listed file as it is in the working tree (the same snapshot for
// every host), sends it over SSH with batch authentication and strict host keys, and the host:
//   1. checks the archive digest and unpacks it in ~/.cache/tooldrawer-qa/proof-<id>/repo,
//   2. commits it to a throwaway Git repo there, so patch mutations get their scratch worktrees,
//   3. links node_modules from ~/.cache/tooldrawer-qa/proof-modules/<package-lock digest>, running
//      `npm ci --ignore-scripts` there once per lock file,
//   4. runs `node scripts/proof/run.mjs --only <ids> ...` with TOOLDRAWER_PROOF_HOST=<label>, its loop
//      home and TMPDIR beside the checkout, and prints the report.json the run wrote,
//   5. removes the run folder when the run passed (a failed one stays for diagnosis).
// Nothing outside ~/.cache/tooldrawer-qa changes on the host apart from npm's own download cache.
//
// The report comes back to dist/proof/<stamp>-<label>/ and $TOOLDRAWER_LOOP_HOME/proofs/<stamp>-<label>.json
// with `host` set to the label: the alias up to its first dot, lowercased, never a user name.
// Proofs that need `iphone` or `keychain` refuse to run on another host. An unreachable host
// exits 1 with the SSH reason and stores no report, because no proof ran.
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

// run.mjs passes loadProofs, loopHome and markdown in: importing them here would wait on run.mjs,
// which is still awaiting this module.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// Needs that only this Mac can meet: the paired phone and the login Keychain.
export const LOCAL_ONLY = ["iphone", "keychain"];
const PASS_FLAGS = new Set(["--mutate", "--mutate-only"]);
const PASS_VALUES = new Set(["--only", "--skip", "--timeout-min"]);

// A short, stable label for a host alias: "m1mac", "omarchy". Aliases with a user part are refused.
export function hostLabel(alias) {
  if (alias === "local") return "local";
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/.test(alias || "")) throw Error("Use an SSH host alias (letters, digits, dot, dash, underscore), not " + JSON.stringify(alias));
  const label = alias.split(".")[0].toLowerCase().replace(/[^a-z0-9-]/g, "").replace(/^-+|-+$/g, "").slice(0, 32);
  if (!label || label === "local") throw Error("Host alias " + alias + " gives no usable label");
  return label;
}

export function parseRemote(argv) {
  const o = { hosts: [], pass: [], only: null, skip: [], mutate: false, mutateOnly: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--host") {
      const v = argv[++i];
      if (!v || v.startsWith("--")) throw Error("--host needs a comma-separated list of SSH aliases, or local");
      o.hosts.push(...v.split(",").filter(Boolean));
    } else if (PASS_FLAGS.has(a)) {
      o.pass.push(a);
      o.mutate = true;
      if (a === "--mutate-only") o.mutateOnly = true;
    } else if (PASS_VALUES.has(a)) {
      const v = argv[++i];
      if (!v || v.startsWith("--")) throw Error(a + " needs a value");
      if (a === "--only") o.only = v.split(",").filter(Boolean);
      else if (a === "--skip") o.skip = v.split(",").filter(Boolean);
      else { if (!(Number(v) > 0)) throw Error("--timeout-min needs a positive number"); o.pass.push(a, String(Number(v))); }
    } else throw Error("Unknown or unsupported argument with --host: " + a);
  }
  if (!o.hosts.length) throw Error("--host needs at least one host");
  if (new Set(o.hosts).size !== o.hosts.length || o.hosts.length > 8) throw Error("Give up to 8 different hosts");
  const labels = o.hosts.map(hostLabel);
  if (new Set(labels).size !== labels.length) throw Error("Two hosts share the label " + labels.find((l, i) => labels.indexOf(l) !== i));
  return o;
}

// Proofs that cannot run away from this Mac, with the need that keeps them here.
export function localOnly(chosen) {
  return chosen.map(p => ({ id: p.id, needs: (p.needs || []).filter(n => LOCAL_ONLY.includes(n)) })).filter(x => x.needs.length);
}

const sq = s => "'" + String(s).replace(/'/g, "'\\''") + "'";

// The host-side script. Every substitution is a validated label, a hex digest, a generated id,
// a proof id or a number; paths are single-quoted.
export function hostScript({ id, sha, label, args, base = null, modules = null, slotDir = null }) {
  const baseExpr = base ? sq(base) : '"$HOME/.cache/tooldrawer-qa"';
  return `set -eu
umask 077
export PATH="$HOME/.local/node/bin:$HOME/.bun/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
say() { echo "proof-host: $*" >&2; }
for bin in node npm bun git tar; do command -v "$bin" >/dev/null 2>&1 || { say "$bin is missing from PATH"; exit 3; }; done
say "node $(node --version), $(uname -sm)"
base=${baseExpr}
run="$base/proof-${id}"
mkdir -p "$base"
mkdir "$run" "$run/repo" "$run/home" "$run/tmp"
cd "$run/repo"
cat > ../inputs.tar.gz
node -e 'const h=require("node:crypto").createHash("sha256").update(require("node:fs").readFileSync("../inputs.tar.gz")).digest("hex");if(h!=="${sha}"){console.error("proof-host: archive digest mismatch");process.exit(1)}'
tar -xzf ../inputs.tar.gz
rm ../inputs.tar.gz
git -c init.defaultBranch=proof init -q
git add -A -f .
git -c user.name=Proof -c user.email=proof@example.com -c commit.gpgsign=false commit -q -m "proof inputs ${id}"
# The linked packages and the run's outputs are never inputs a mutation's scratch worktree copies.
printf 'node_modules\ndist/\n' >> .git/info/exclude
${modules ? `ln -s ${sq(modules)} node_modules` : `lock=$(node -e 'process.stdout.write(require("node:crypto").createHash("sha256").update(require("node:fs").readFileSync("package-lock.json")).digest("hex").slice(0,16))')
mods="$base/proof-modules/$lock"
if [ ! -f "$mods/.complete" ]; then
  say "installing packages for lock $lock (once per lock file)"
  tmp="$mods.tmp-$$"
  rm -rf "$tmp"; mkdir -p "$tmp"
  cp package.json package-lock.json "$tmp/"
  (cd "$tmp" && npm ci --ignore-scripts --no-audit --no-fund) >&2
  rm -rf "$mods"; mv "$tmp" "$mods"; touch "$mods/.complete"
fi
ln -s "$mods/node_modules" node_modules`}
export TOOLDRAWER_PROOF_HOST=${label} TOOLDRAWER_LOOP_HOME="$run/home" TMPDIR="$run/tmp"
export TOOLDRAWER_SLOT_DIR=${slotDir ? sq(slotDir) : '"$base/locks"'}
set +e
node scripts/proof/run.mjs ${args.join(" ")} >&2
code=$?
set -e
reports=$(ls dist/proof/*/report.json 2>/dev/null | wc -l | tr -d ' ')
[ "$reports" = 1 ] || { say "expected one report.json, found $reports"; exit 3; }
cat dist/proof/*/report.json
cd "$base"
if [ "$code" = 0 ]; then rm -rf "$run"; else say "run folder kept for diagnosis: $run"; fi
exit "$code"
`;
}

// Why an SSH attempt produced no report, in words a person can act on.
export function sshReason(stderr, exit) {
  if (/tailnet policy does not permit/i.test(stderr)) return "SSH denied by tailnet policy";
  if (/Connection refused/i.test(stderr)) return "SSH connection refused (port 22)";
  if (/Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(stderr)) return "SSH host key not trusted";
  if (/Permission denied|does not permit/i.test(stderr)) return "SSH denied";
  if (/Could not resolve|Name or service not known|nodename nor servname/i.test(stderr)) return "host alias does not resolve";
  if (/timed out/i.test(stderr)) return "SSH connection timed out";
  const said = stderr.split("\n").filter(l => l.startsWith("proof-host: ")).at(-1);
  if (said) return said.slice("proof-host: ".length);
  return "no report (exit " + exit + ")";
}

const git = (...a) => execFileSync("git", a, { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 26 }).trim();

// Every Git-listed file as it is in the working tree. Refuses environment files and anything
// that resolves outside the checkout.
function pack(dir) {
  const files = git("ls-files", "-z").split("\0").filter(Boolean).filter(f => existsSync(join(ROOT, f)) || lstatSafe(join(ROOT, f)));
  const real = realpathSync(ROOT);
  // A digest of the file names and contents, stable across runs (the archive's own changes with gzip times).
  const source = createHash("sha256");
  for (const f of [...files].sort()) {
    const st = lstatSync(join(ROOT, f));
    source.update(f).update("\0").update(createHash("sha256").update(st.isSymbolicLink() ? "link:" + readlinkSync(join(ROOT, f)) : readFileSync(join(ROOT, f))).digest());
  }
  for (const f of files) {
    if (/(^|\/)\.(env|dev\.vars)(\.|$)/.test(f)) throw Error("Refusing to send " + f);
    let p;
    try { p = realpathSync(join(ROOT, f)); } catch { throw Error(f + " is a broken link"); }
    if (p !== real && !p.startsWith(real + sep)) throw Error(f + " resolves outside the checkout");
  }
  const archive = join(dir, "inputs.tar.gz");
  const list = join(dir, "files.txt");
  writeFileSync(list, files.join("\n") + "\n");
  // macOS tar would add extended attributes that GNU tar on a Linux host warns about.
  const quiet = process.platform === "darwin" ? ["--no-xattrs", "--no-mac-metadata"] : [];
  execFileSync("tar", [...quiet, "-czf", archive, "-C", ROOT, "-T", list], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
  return { archive, files: files.length, source: source.digest("hex"), sha: createHash("sha256").update(readFileSync(archive)).digest("hex") };
}
function lstatSafe(p) { try { return lstatSync(p); } catch { return null; } }

function dispatch({ alias, label, script, archive, dir, log }) {
  const local = alias === "local";
  const args = local ? ["-c", script] : ["-T", "-oBatchMode=yes", "-oStrictHostKeyChecking=yes", "-oConnectTimeout=8",
    "-oClearAllForwardings=yes", "-oForwardAgent=no", "-oForwardX11=no", "-oServerAliveInterval=15", "-oServerAliveCountMax=4",
    alias, script];
  const fd = openSync(archive, "r");
  const proc = spawn(local ? "sh" : "ssh", args, { cwd: dir, stdio: [fd, "pipe", "pipe"] });
  closeSync(fd);
  let stdout = "", stderr = "", partial = "";
  proc.stdout.on("data", b => (stdout += b));
  proc.stderr.on("data", b => {
    stderr += b;
    const lines = (partial + b).split("\n");
    partial = lines.pop();
    for (const l of lines) log("[" + label + "] " + l);
  });
  return new Promise(done => {
    proc.on("error", e => done({ exit: -1, stdout, stderr: stderr + "\n" + e.message }));
    proc.on("close", exit => { if (partial) log("[" + label + "] " + partial); done({ exit, stdout, stderr }); });
  });
}

function stampFree(stamp, label, outBase, keep) {
  for (let n = 0; ; n++) {
    const name = stamp + "-" + label + (n ? "-" + n : "");
    if (!existsSync(join(outBase, name)) && !existsSync(join(keep, name + ".json"))) return name;
  }
}

export async function remoteMain(argv, { log = console.error, outBase = join(ROOT, "dist", "proof"), loadProofs, loopHome, markdown }) {
  let o, proofs;
  try { o = parseRemote(argv); proofs = await loadProofs(); } catch (e) { log(e.message); return 2; }
  const known = new Set(proofs.map(p => p.id));
  for (const id of [...(o.only || []), ...o.skip]) if (!known.has(id)) { log("Unknown proof " + id + ". Known: " + [...known].join(", ")); return 2; }
  const chosen = proofs.filter(p => (!o.only || o.only.includes(p.id)) && !o.skip.includes(p.id));
  if (!chosen.length) { log("No proofs to run."); return 2; }
  const stuck = localOnly(chosen);
  if (stuck.length) {
    log("These proofs need this Mac and cannot run on another host: " + stuck.map(s => s.id + " (needs " + s.needs.join(", ") + ")").join("; ") +
      ". Choose others with --only, or leave them out with --skip " + stuck.map(s => s.id).join(",") + ".");
    return 2;
  }
  const tracked = new Set(git("ls-files", "scripts/proof").split("\n"));
  const untracked = chosen.filter(p => !tracked.has("scripts/proof/proofs/" + p.id + ".mjs"));
  if (untracked.length) { log("Add these proof files to Git first, so the host gets them: " + untracked.map(p => "scripts/proof/proofs/" + p.id + ".mjs").join(", ")); return 2; }

  const id = new Date().toISOString().replace(/[-:.]/g, "").slice(0, 15) + "-" + randomUUID().slice(0, 8);
  const work = join(outBase, "hosts-" + id);
  mkdirSync(work, { recursive: true, mode: 0o700 });
  const commit = git("rev-parse", "HEAD"), dirty = !!git("status", "--porcelain");
  let packed;
  try { packed = pack(work); } catch (e) { log("Could not pack the checkout: " + e.message); return 2; }
  log("packed " + packed.files + " files at " + commit.slice(0, 12) + (dirty ? " with local edits" : "") + ", source " + packed.source.slice(0, 12));
  const args = ["--only", chosen.map(p => p.id).join(","), ...o.pass];
  const keep = join(loopHome(), "proofs");
  mkdirSync(keep, { recursive: true });

  const results = await Promise.all(o.hosts.map(async alias => {
    const label = hostLabel(alias);
    const local = alias === "local";
    const script = hostScript({ id, sha: packed.sha, label, args,
      ...(local && { base: join(work, "local"), modules: realpathSync(join(ROOT, "node_modules")), slotDir: process.env.TOOLDRAWER_SLOT_DIR || join(loopHome(), "locks") }) });
    log("[" + label + "] " + (local ? "running in a fresh folder on this Mac" : "connecting over SSH"));
    const r = await dispatch({ alias, label, script, archive: packed.archive, dir: work, log });
    writeFileSync(join(work, label + ".log"), r.stderr);
    let report = null;
    try { report = JSON.parse(r.stdout); } catch {}
    const sent = chosen.map(p => p.id).join(",");
    if (!report || report.v !== 1 || !Array.isArray(report.proofs) || report.host !== label || report.proofs.map(p => p.id).join(",") !== sent) {
      const reason = report ? "the host's report does not match what was sent" : sshReason(r.stderr, r.exit);
      log("[" + label + "] BLOCKED: " + reason + ". Log: " + join(work, label + ".log"));
      return { label, status: "blocked", reason };
    }
    // The host ran a throwaway commit of the same files; record this checkout's commit and the source digest.
    Object.assign(report, { host: label, commit, dirty, source_sha256: packed.source, files: packed.files });
    const name = stampFree(report.stamp, label, outBase, keep);
    mkdirSync(join(outBase, name), { recursive: true });
    const json = JSON.stringify(report, null, 2) + "\n";
    writeFileSync(join(outBase, name, "report.json"), json);
    writeFileSync(join(outBase, name, "report.md"), markdown(report));
    writeFileSync(join(keep, name + ".json"), json);
    const consistent = (report.verdict === "pass") === (r.exit === 0);
    log("[" + label + "] " + report.verdict.toUpperCase() + (consistent ? "" : " (host exit " + r.exit + " disagrees)") +
      "\n  report: " + join(outBase, name, "report.md") + "\n  copy: " + join(keep, name + ".json"));
    console.log(markdown(report));
    return { label, status: consistent ? report.verdict : "fail" };
  }));
  rmSync(packed.archive, { force: true });
  log("host logs: " + work);
  return results.every(r => r.status === "pass") ? 0 : 1;
}
