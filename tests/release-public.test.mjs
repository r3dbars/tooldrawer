// Offline only. Simulate a separately reviewed hold removal in this test's module instance.
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import * as held from "../scripts/release.mjs";
import { cloudflare, tagReceipt } from "./helpers.mjs";

const url = new URL("../scripts/release.mjs?after-review", import.meta.url).href;
const hooks = registerHooks({
  load(id, context, next) {
    const loaded = next(id, context);
    if (id !== url) return loaded;
    return { ...loaded, source: String(loaded.source).replace("const PUBLIC_RELEASE_HOLD = true;", "const PUBLIC_RELEASE_HOLD = false;") };
  },
});
const future = await import(url);
hooks.deregister();

const sha = "a".repeat(40), other = "b".repeat(40), tag = "live-20261227-aaaaaaa";
const repo = { full_name: "r3dbars/tooldrawer" };
const origin = "https://github.com/r3dbars/tooldrawer.git";
const integrity = "sha512-" + createHash("sha512").update("reviewed").digest("base64");
const green = { head_sha: sha, head_branch: "main", event: "push", head_repository: repo,
  run_number: 1, status: "completed", conclusion: "success" };
const previous = "11111111-1111-4111-8111-111111111111";
function fixture(changes = {}) {
  const state = {
    origin, branch: "main", head: sha, main: sha, remote: sha, dirty: "", tags: "", peeled: sha,
    pr: { merged_at: "2026-12-27", merge_commit_sha: sha, base: { ref: "main", repo }, head: { ref: "dev", repo } },
    ...changes,
  };
  const calls = [], messages = [];
  const io = {
    integrity, compare(spec, options) {
      assert.equal(options.integrity, integrity);
      future.requireArchiveIntegrity(Buffer.from(state.archive ?? "reviewed"), options.integrity);
    },
    site: "https://example.com", wrangler: "mock", log: line => messages.push(line), delay: async () => {},
    read: cloudflare([{ id: previous }]),
    git(cmd, arg, ref, ...rest) {
      if (cmd === "remote") return ref === "--push" ? state.push ?? state.origin : state.origin;
      if (cmd === "branch") return state.branch;
      if (cmd === "status") return state.dirty;
      if (cmd === "tag") return state.localTag || "";
      if (ref === "refs/tags/live-*") {
        assert.deepEqual(rest, ["refs/heads/main"]);
        const main = state.mainReply ?? state.remote + "\trefs/heads/main";
        return [main, state.tags].filter(Boolean).join("\n");
      }
      if (cmd === "ls-remote" && ref === "refs/tags/" + tag) {
        if (state.unreadable) throw Error("Command failed: git ls-remote private-marker");
        if (state.switchDuringRead) state.origin = "https://example.com/other";
        if (state.advanceDuringRead) state.remote = other;
        if (state.localSwap) state.localObject = other;
        const main = state.remote + "\trefs/heads/main";
        if (state.absent) return main;
        const receipt = tagReceipt(cmd, arg, ref, state.peeled, { object: state.object, main: state.remote });
        if (state.incomplete) return receipt.split("\n").filter(line => !line.endsWith("^{}")).join("\n");
        assert.deepEqual(rest, [ref + "^{}", "refs/heads/main"]);
        return receipt;
      }
      if (cmd === "rev-parse" && arg.startsWith("refs/tags/")) return tagReceipt(cmd, arg, ref, sha, { object: state.localObject });
      if (cmd === "rev-parse") return { HEAD: state.head, "origin/main": state.main, "--show-prefix": "" }[arg];
      if (cmd === "ls-remote" && ref === "refs/heads/main") return state.mainReply ?? state.remote + "\t" + ref;
      throw Error("Unexpected git read " + [cmd, arg, ref]);
    },
    run(...args) {
      calls.push(args);
      if (args[1] === "tag" && state.tagFails) throw Error("cannot create");
      if (args[1] === "push") {
        if (state.changed) state.origin = "https://example.com/changed";
        if (state.lost) throw Error("lost reply");
      }
      if (args[0] === "node") {
        if (state.smokeFails) throw Error("smoke failed");
        if (state.reverted) state.health = other;
        if (state.tagDuringSmoke) state.tags = other + "\trefs/tags/" + tag;
        if (state.switchOrigin) state.origin = origin;
        if (state.advance) state.remote = other;
      }
    },
    published() { calls.push(["package"]); if (state.missing) throw Error("package missing"); },
    async fetch(path, options) {
      calls.push([path]);
      if (path === "https://api.github.com/repos/r3dbars/tooldrawer/commits/" + sha + "/pulls")
        return Response.json([state.pr], { status: state.status || 200 });
      if (path.includes("/actions/workflows/check.yml/runs?")) return Response.json({ workflow_runs: state.runs ?? [green] });
      assert.equal(options.headers["X-ToolDrawer-Probe"], "audit");
      assert.equal(options.headers["X-ToolDrawer-QA-Run"], process.env.QA_RUN);
      assert.equal(options.cache, "no-store");
      assert.equal(options.redirect, "error");
      return Response.json(state.body ?? { ok: true, release: state.health ?? sha });
    },
    recordPublished(id) { calls.push(["record", id]); },
  };
  return { calls, io, state, messages };
}

test("public hold stops both entry points before fetch, package checks or deploy", async () => {
  const { host, pathname } = new URL(origin);
  for (const remote of [origin, `git@${host}:${pathname.slice(1, -4)}`, `ssh://git@${host}${pathname}`, "git@example.com:r3dbars/tooldrawer"]) {
    const { calls, io } = fixture({ origin: remote });
    assert.throws(() => held.verify(sha, null, io), /on hold/);
    await assert.rejects(held.publishRelease(sha, tag, io), /on hold/);
    assert.deepEqual(calls, []);
  }
});

test("the merged SHA on main or detached passes, historical dev and stale or dirty candidates fail", () => {
  for (const branch of ["main", ""]) assert.equal(future.verify(sha, null, fixture({ branch }).io), origin);
  for (const changes of [{ branch: "dev" }, { dirty: "?? edit" }, { main: other }, { head: other },
    { localTag: tag }, { push: origin + ".other" }, { origin: "https://example.com/fork" }])
    assert.throws(() => future.verify(sha, null, fixture(changes).io));
  assert.throws(() => future.verify(sha, null, { ...fixture().io, historical: true }), /--from-dev/);
});

test("merged public main is independently checked and only the annotated live tag is pushed", async () => {
  const { calls, io } = fixture();
  await future.publishRelease(sha, tag, io);
  const operations = calls.filter(c => !c[0].startsWith("https://api.github.com/"));
  assert.deepEqual(operations.map(c => c[0]), ["package", "mock", io.site + "/health", "node", io.site + "/health", "record", "git", "git"]);
  assert.ok(operations[1].includes("RELEASE_SHA:" + sha));
  assert.equal(operations[3][1], "tests/mcp-smoke.mjs");
  assert.deepEqual(operations[6].slice(0, 5), ["git", "tag", "-a", tag, sha]);
  assert.deepEqual(operations[7], ["git", "push", "--no-follow-tags", "origin", "refs/tags/" + tag]);
  assert.deepEqual(operations[5], ["record", sha]);
});

test("public deployment refuses missing package, unmerged or unrelated PRs, moved refs and existing tags", async () => {
  const pr = { merged_at: "2026-12-27", merge_commit_sha: sha, base: { ref: "main", repo }, head: { ref: "dev", repo } };
  for (const changes of [{ archive: "different bytes" }, { runs: [] }, { runs: [green, { ...green, run_number: 2, status: "queued" }] }, { missing: true }, { status: 403 }, { pr: { ...pr, merged_at: null } },
    { pr: { ...pr, merge_commit_sha: other } }, { pr: { ...pr, head: { ref: "dev", repo: { full_name: "fork/tooldrawer" } } } },
    { pr: { ...pr, base: { ref: "dev", repo } } }, { main: other }, { remote: other }, { head: other },
    { mainReply: "" }, { mainReply: sha + "\trefs/heads/dev" }, { mainReply: sha + "\trefs/heads/main\n" + other + "\trefs/heads/main" },
    { dirty: " M edit" }, { localTag: tag }, { tags: other + "\trefs/tags/" + tag }, { tags: sha + "\trefs/tags/live-old^{}" }]) {
    const { calls, io } = fixture(changes);
    await assert.rejects(future.publishRelease(sha, tag, io));
    assert.ok(!calls.some(([cmd]) => cmd === "mock" || cmd === "git"), JSON.stringify(changes));
  }
});

test("failed health, smoke or main recheck requires reconciliation without tagging", async () => {
  for (const changes of [{ health: other }, { smokeFails: true }, { advance: true }, { reverted: true },
    { body: { ok: false, release: sha } }, { body: { release: sha } }]) {
    const { calls, io } = fixture(changes);
    await assert.rejects(future.publishRelease(sha, tag, io), /Current traffic is unconfirmed.*release-recovery/);
    assert.ok(!calls.some(([cmd]) => cmd === "git"));
    assert.equal(calls.some(([cmd]) => cmd === "record"), !!changes.advance);
  }
});

test("an existing local tag cannot prove release or authorize another deployment", async () => {
  const { io, calls } = fixture({ localTag: tag });
  const check = error => {
    assert.match(error.message, /local.*tag.*release-recovery/i);
    assert.doesNotMatch(error.message, /already released|git push|retry/i);
    return true;
  };
  assert.throws(() => future.verify(sha, null, io), check);
  await assert.rejects(future.publishRelease(sha, tag, io), check);
  assert.deepEqual(calls.filter(([cmd]) => cmd === "git" || cmd === "mock").map(([, action]) => action), ["fetch"]);
});

test("a new tag during smoke stops before Git writes and preserves the separate site record", async () => {
  const { io, calls } = fixture({ tagDuringSmoke: true });
  await assert.rejects(future.publishRelease(sha, tag, io), error => {
    assert.match(error.message, /Remote release tag found.*record saved/);
    assert.equal(error.message.split("release-recovery/README.md").length, 2);
    return true;
  });
  assert.deepEqual(calls.filter(([cmd]) => cmd === "record" || cmd === "git"), [["record", sha]]);
});

test("an origin switch while inspecting the local tag stops the push", async () => {
  const { io, calls, state } = fixture();
  const read = io.git;
  io.git = (...args) => {
    const result = read(...args);
    if (args[0] === "rev-parse" && args[1].endsWith("^{}")) state.origin = "https://example.com/other";
    return result;
  };
  await assert.rejects(future.publishRelease(sha, tag, io), /origin changed/);
  assert.deepEqual(calls.filter(([cmd]) => cmd === "git").map(([, action]) => action), ["tag"]);
});

test("a pushed tag must peel to the exact deployed commit", async () => {
  const { io } = fixture({ peeled: other });
  await assert.rejects(future.publishRelease(sha, tag, io), /remote annotated tag/);
});

test("a matching remote receipt cannot hide a concurrent change to the local tag", async () => {
  for (const lost of [false, true]) {
    const { calls, io, messages } = fixture({ lost, localSwap: true });
    await assert.rejects(future.publishRelease(sha, tag, io), /Local tag changed.*record saved.*release-recovery/s);
    assert.equal(calls.filter(([, action]) => action === "push").length, 1);
    assert.doesNotMatch(messages.join("\n"), /Verified remote/);
  }
});

test("a private release never pushes main to an origin substituted during smoke checks", async () => {
  const { calls, io } = fixture({ origin: "https://github.com/r3dbars/tooldrawer-dev.git", switchOrigin: true });
  await assert.rejects(held.publishRelease(sha, tag, io), /origin changed during smoke checks/);
  assert.ok(!calls.some(([cmd]) => cmd === "git"));
});

test("private dev still requires a pushed tip or an ancestor in a matching historical checkout", () => {
  const privateUrl = "https://github.com/r3dbars/tooldrawer-dev.git";
  const { io } = fixture({ origin: privateUrl, branch: "dev", main: other });
  const read = io.git;
  let tip = sha;
  io.git = (cmd, ref, ...args) => {
    if (cmd === "rev-parse" && ref === "origin/dev") return tip;
    if (cmd === "merge-base") return ref === "origin/main" ? other : sha;
    return read(cmd, ref, ...args);
  };
  assert.equal(held.verify(sha, null, io), privateUrl);
  tip = "c".repeat(40);
  assert.throws(() => held.verify(sha, null, io), /match origin\/dev/);
  assert.equal(held.verify(sha, privateUrl, io), privateUrl);
  assert.throws(() => held.verify(sha, origin, io), /same origin/);
});

test("public qualification requires reviewed bytes and forbids drift", async () => {
  assert.equal(future.parseReleaseArgs(["--integrity", integrity], sha).integrity, integrity);
  for (const overrides of [{ integrity: null }, { allowDrift: "owner exception" }]) {
    const { io, calls } = fixture();
    await assert.rejects(future.publishRelease(sha, tag, { ...io, ...overrides }), /integrity|drift/);
    assert.ok(!calls.some(([cmd]) => cmd === "mock"));
  }
});

test("a lost tag reply needs a matching receipt and never triggers another write", async () => {
  for (const [change, reason] of [[{}, null], [{ absent: true }, /missing/], [{ unreadable: true }, /unreadable/],
    [{ object: other }, /Conflicting/], [{ incomplete: true }, /incomplete/i], [{ changed: true }, /origin changed/],
    [{ switchDuringRead: true }, /origin changed/], [{ advanceDuringRead: true }, /main changed/],
    [{ tagFails: true }, /Local tag creation/]]) {
    const { io, calls, messages } = fixture({ lost: true, ...change });
    const result = future.publishRelease(sha, tag, io);
    if (!reason) {
      await result;
      assert.match(messages.join("\n"), /reply uncertain.*Verified remote annotated tag/s);
    } else await assert.rejects(result, error => {
      assert.match(error.message, reason);
      assert.match(error.message, /record saved.*release-recovery/is);
      assert.ok(error.message.includes(tag));
      assert.doesNotMatch(error.message, /git push|wrangler rollback|private-marker/);
      return true;
    });
    assert.equal(calls.filter(([cmd]) => cmd === "record").length, 1);
    assert.equal(calls.filter(([, action]) => action === "push").length, change.tagFails ? 0 : 1);
  }
});
