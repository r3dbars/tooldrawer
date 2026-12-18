// GET /api/status: what is running and whether the model mirror answers.
// The payload holds public facts only: the release, the build, tool counts,
// the pinned model lock and which reporting switches are on. Never bindings,
// secrets, tokens, internal URLs or anything a visitor sent.
// See docs/mcp-tools.md#status-endpoint.

export const MIRROR_ORIGIN = "https://models.tooldrawer.app";
export const MIRROR_TTL_MS = 5 * 60_000;
export const MIRROR_TIMEOUT_MS = 2500;
export const MIRROR_CHECKS = ["ok", "fail", "skipped"];

// The object key a pinned file has on the content-addressed mirror. Same rule
// as scripts/models.mjs: ".gz" names keep their name under the digest.
export function mirrorKey(name, file) {
  return file.sha256 + (name.endsWith(".gz") ? "/" + name : ".bin");
}

// One row per pinned model. `mirror_path` is the model's largest file, the one
// a slow or missing mirror hurts most.
export function modelSummaries(manifest) {
  return Object.entries(manifest).map(([id, model]) => {
    const files = Object.entries(model.files || {});
    let bytes = 0, largest = null;
    for (const [name, file] of files) {
      bytes += file.bytes;
      if (!largest || file.bytes > largest[1].bytes) largest = [name, file];
    }
    return {
      id,
      revision_short: typeof model.revision === "string" ? model.revision.slice(0, 12) : null,
      files: files.length,
      bytes,
      mirror_path: largest ? "/v1/" + mirrorKey(largest[0], largest[1]) : null,
    };
  });
}

// The smallest pinned object: a cheap HEAD that still proves the mirror serves.
export function mirrorProbePath(manifest) {
  let best = null;
  for (const model of Object.values(manifest)) {
    for (const [name, file] of Object.entries(model.files || {})) {
      if (!best || file.bytes < best[1].bytes) best = [name, file];
    }
  }
  return best ? "/v1/" + mirrorKey(best[0], best[1]) : null;
}

// SHA-256 of the lock's compact JSON. The CLI computes the same value from its
// byte-identical copy, so one string says whether both pin the same models.
export async function manifestSha(manifest) {
  const bytes = new TextEncoder().encode(JSON.stringify(manifest));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  let hex = "";
  for (const b of digest) hex += b.toString(16).padStart(2, "0");
  return hex;
}

const onOff = value => value === "on" ? "on" : "off";

// Pure: every input is passed in, so tests can pin the shape.
export function buildStatus({ release, appBuild, version, editions, live, total, models, manifestSha: sha, env, mirror }) {
  const check = MIRROR_CHECKS.includes(mirror?.status) ? mirror.status : "skipped";
  return {
    ok: check !== "fail",
    release: release || "local",
    app_build: appBuild,
    version,
    mcp_editions: editions.map(e => ({ path: e.path, tools: e.tools })),
    tools: { live, total },
    models,
    manifest_sha: sha,
    metrics: {
      app: onOff(env?.APP_METRICS),
      mcp: onOff(env?.MCP_METRICS),
      posthog: onOff(env?.MCP_POSTHOG),
    },
    checks: {
      mirror: check,
      ms: check === "skipped" || !Number.isFinite(mirror?.ms) ? null : mirror.ms,
      age_s: check === "skipped" || !Number.isFinite(mirror?.age_s) ? null : mirror.age_s,
    },
  };
}

// One HEAD to one small object, shared by every request in this isolate for
// MIRROR_TTL_MS, so a caller cannot turn /api/status into traffic at the
// mirror. Concurrent callers wait on the same request.
export function createMirrorCheck({ fetch: fetchImpl, path, now = Date.now, ttlMs = MIRROR_TTL_MS, timeoutMs = MIRROR_TIMEOUT_MS }) {
  let last = null;
  let inflight = null;
  const view = () => ({ status: last.status, ms: last.ms, age_s: Math.max(0, Math.round((now() - last.at) / 1000)) });
  return async function check() {
    if (last && now() - last.at < ttlMs) return view();
    if (!inflight) {
      inflight = (async () => {
        const start = now();
        let status = "fail";
        try {
          if (!path) throw Error("no probe");
          const res = await fetchImpl(MIRROR_ORIGIN + path, {
            method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(timeoutMs),
          });
          status = res.status === 200 ? "ok" : "fail";
        } catch {
          status = "fail";
        }
        const at = now();
        last = { status, ms: Math.max(0, at - start), at };
      })().finally(() => { inflight = null; });
    }
    await inflight;
    return view();
  };
}
