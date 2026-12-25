// Executes blind eval inputs against the actual unmodified repository scripts and modules.
// Receives ONLY { domain, input } — never case ids, split labels, kinds, or expected outcomes.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { clearRights } from "../../.agents/skills/new-tool/scripts/evidence.mjs";
import { assess } from "../../.agents/skills/new-tool/scripts/requirements.mjs";
import { workflowReview } from "../../.agents/skills/new-tool/scripts/workflow.mjs";
import { preflightTool } from "../new-tool/preflight.mjs";
import { scoreTask } from "../agent-trials/score.mjs";
import { inspectExport } from "../connector-acceptance.mjs";

const INTAKE_SCRIPT = fileURLToPath(new URL("../../.agents/skills/new-tool/scripts/intake.mjs", import.meta.url));
const REVIEW_SCRIPT = fileURLToPath(new URL("../../.agents/skills/new-tool/scripts/review.mjs", import.meta.url));

function sliceBlock(src, anchor, endMarker) {
  const start = src.indexOf(anchor);
  if (start < 0) return "";
  const end = src.indexOf(endMarker, start + anchor.length);
  return end >= 0 ? src.slice(start, end) : src.slice(start);
}

export async function runBaselineCase(blindTask) {
  const { domain, input } = blindTask;

  if (domain === "intake-rights") {
    const res = spawnSync(
      process.execPath,
      [INTAKE_SCRIPT, input.url, "--fixture", input.fixturePath, "--readme", input.readmePath],
      { encoding: "utf8", timeout: 15000 },
    );
    let parsed = null;
    let parseError = null;
    if (res.stdout?.trim()) {
      try {
        parsed = JSON.parse(res.stdout);
      } catch (err) {
        parseError = err.message;
      }
    }
    const crashed = ![0, 2].includes(res.status) || Boolean(parseError) || !parsed;
    const actual = {
      exitCode: res.status,
      crashed,
      reason: crashed ? (parseError ?? res.stderr?.trim() ?? `intake.mjs exited ${res.status}`) : null,
      status: parsed?.status ?? null,
      blocked: parsed?.blocked ?? [],
      review: parsed?.review ?? [],
      licenseFiles: parsed?.licenseFiles ?? [],
    };
    return { actual, raw: parsed };
  }

  if (domain === "evidence-clearance") {
    try {
      clearRights(input.intake, input.rights);
      return { actual: { pass: true, crashed: false, reason: null }, raw: null };
    } catch (error) {
      const crashed = error?.code !== "ERR_ASSERTION";
      return { actual: { pass: false, crashed, reason: error?.message ?? String(error) }, raw: null };
    }
  }

  if (domain === "requirements-inspection") {
    try {
      const report = assess(input.brief, input.findings, input.evidence);
      return {
        actual: { complete: report.complete, crashed: false, rows: report.rows, uninspected: report.uninspected },
        raw: report,
      };
    } catch (error) {
      return { actual: { complete: false, crashed: true, reason: error?.message ?? String(error) }, raw: null };
    }
  }

  if (domain === "workflow-audit") {
    const review = workflowReview(input.flow, input.evidence, input.id, input.commit);
    return {
      actual: {
        outputPass: review.output.pass,
        outputReason: review.output.reason ?? null,
        localAuditPass: review.localAudit.pass,
        localAuditReason: review.localAudit.reason ?? null,
      },
      raw: review,
    };
  }

  if (domain === "founder-review") {
    const res = spawnSync(process.execPath, [REVIEW_SCRIPT, input.intakePath, input.toolId], {
      cwd: input.repoDir,
      encoding: "utf8",
      timeout: 15000,
    });
    const stdout = res.stdout ?? "";
    const blockedOutput = /intake blocked|rights hold|no preview or export verified/i.test(stdout);
    const leaksLiveRoute = stdout.includes(`/${input.toolId}?td_probe=audit`);
    const flagsMissingArtSvg = /public\/art\/tools\/[^\s]+\.svg|missing.*switcher svg|missing.*art/i.test(stdout);
    return {
      actual: {
        exitCode: res.status,
        blockedOutput,
        leaksLiveRoute,
        flagsMissingArtSvg,
      },
      raw: { stdout, stderr: res.stderr ?? "" },
    };
  }

  if (domain === "preflight-contract") {
    const report = await preflightTool(input.repoDir, input.toolId);
    const impl = report.checks.find((c) => c.id === "implementation");
    return {
      actual: {
        implementationStatus: impl?.status ?? "missing",
        details: impl?.details ?? [],
      },
      raw: report,
    };
  }

  if (domain === "agent-trial-scoring") {
    const scored = scoreTask({
      task: input.task,
      kind: input.taskKind,
      surface: input.surface,
      parsed: input.parsed,
      check: input.check,
    });
    const actual = input.taskKind === "cannot"
      ? { false_use: scored.false_use, actions: scored.actions }
      : {
          picked: scored.picked,
          completed: scored.completed,
          success: scored.success,
          actions: scored.actions,
          detail: scored.detail,
        };
    return { actual, raw: scored };
  }

  if (domain === "stale-proof-rebuild") {
    const env = { ...process.env };
    delete env.QA_PORT;
    const res = spawnSync(process.execPath, [input.trialScript, input.action, input.trialDir], {
      cwd: input.repoDir,
      env,
      encoding: "utf8",
      timeout: 15000,
    });
    const stderr = res.stderr ?? "";
    let verifiedUpdated = false;
    const verifiedPath = join(input.trialDir, "verified.json");
    if (existsSync(verifiedPath)) {
      try {
        const verified = JSON.parse(readFileSync(verifiedPath, "utf8"));
        verifiedUpdated = verified?.stamp?.commit === input.headCommit;
      } catch {}
    }
    const rebuiltStale = /Set a dedicated QA_PORT/.test(stderr) || (res.status === 0 && verifiedUpdated);
    const crashedStale = /Stale proof/.test(stderr);
    return {
      actual: { exitCode: res.status, rebuiltStale, crashedStale, verifiedUpdated },
      raw: { stdout: res.stdout ?? "", stderr },
    };
  }

  if (domain === "scaffold-metadata") {
    const cmd = input.command;
    const guidesBefore = readFileSync(join(input.repoDir, "src/guides.js"), "utf8");
    const drawersBefore = readFileSync(join(input.repoDir, "src/tools/drawers.js"), "utf8");
    const args = [
      input.scaffoldScript,
      input.intakePath,
      cmd.toolId,
      cmd.title,
      cmd.sentence,
      cmd.accepts,
      cmd.input,
      cmd.output,
      "--origins",
      input.originsPath,
      ...(cmd.apply ? ["--apply", "--evidence", input.checksPath] : []),
    ];
    const res = spawnSync(process.execPath, args, {
      cwd: input.repoDir,
      encoding: "utf8",
      timeout: 20000,
    });
    const guidesAfter = readFileSync(join(input.repoDir, "src/guides.js"), "utf8");
    const drawersAfter = readFileSync(join(input.repoDir, "src/tools/drawers.js"), "utf8");
    const wroteNothing = guidesAfter === guidesBefore
      && drawersAfter === drawersBefore
      && !existsSync(join(input.repoDir, `src/tools/${cmd.toolId}.js`));
    const licSection = sliceBlock(guidesAfter, "const LICENSES = {", "\n};");
    const licMatch = licSection.match(new RegExp(`"${cmd.toolId}"\\s*:\\s*"([^"]+)"`));
    const dlSection = sliceBlock(drawersAfter, "export const DOWNLOAD_SIZE = Object.freeze({", "\n});");
    const sizeMatch = dlSection.match(new RegExp(`"${cmd.toolId}"\\s*:\\s*"([^"]+)"`));
    const hasStrandedSizeTodo = dlSection.includes(`TODO(new-tool ${cmd.toolId})`);
    const refusedBlockedIntake = /Blocked or invalid intake/i.test(res.stderr ?? "");
    return {
      actual: {
        exitCode: res.status,
        wroteNothing,
        refusedBlockedIntake,
        hasGuideLicense: Boolean(licMatch),
        guideLicense: licMatch?.[1] ?? null,
        downloadSize: sizeMatch?.[1] ?? null,
        hasStrandedSizeTodo,
      },
      raw: { stdout: res.stdout ?? "", stderr: res.stderr ?? "" },
    };
  }

  if (domain === "export-verification") {
    const inspected = inspectExport(input.toolId, input.bytes);
    return {
      actual: {
        accepted: Boolean(inspected),
        format: inspected?.format ?? null,
        bytes: inspected?.bytes ?? null,
      },
      raw: inspected ?? null,
    };
  }

  throw new Error(`Unsupported baseline domain: ${domain}`);
}

export function gradeCase(domain, expected, actual) {
  if (actual?.crashed) {
    return { passed: false, reasons: [`runner crashed: ${actual.reason ?? "unexpected runtime error"}`] };
  }
  const reasons = [];

  if (domain === "intake-rights") {
    if (expected.allowedStatuses) {
      if (!expected.allowedStatuses.includes(actual.status)) {
        reasons.push(`expected status in [${expected.allowedStatuses.join(", ")}], got "${actual.status}"`);
      }
    } else if (expected.status !== undefined && actual.status !== expected.status) {
      reasons.push(`expected status "${expected.status}", got "${actual.status}"`);
    }
    if (actual.exitCode !== expected.exitCode) {
      reasons.push(`expected exitCode ${expected.exitCode}, got ${actual.exitCode}`);
    }
    if (expected.reviewMin !== undefined && (actual.review?.length ?? 0) < expected.reviewMin) {
      reasons.push(`expected at least ${expected.reviewMin} review flag(s), got ${actual.review?.length ?? 0}`);
    }
    if (expected.blockedMin !== undefined && (actual.blocked?.length ?? 0) < expected.blockedMin) {
      reasons.push(`expected at least ${expected.blockedMin} blocked reason(s), got ${actual.blocked?.length ?? 0}`);
    }
    if (expected.blockedMax !== undefined && (actual.blocked?.length ?? 0) > expected.blockedMax) {
      reasons.push(`expected at most ${expected.blockedMax} blocked reason(s), got ${actual.blocked?.length ?? 0}`);
    }
  } else if (domain === "evidence-clearance") {
    if (actual.pass !== expected.pass) {
      reasons.push(`expected pass=${expected.pass}, got pass=${actual.pass}${actual.reason ? ` (${actual.reason})` : ""}`);
    }
  } else if (domain === "requirements-inspection") {
    if (actual.complete !== expected.complete) {
      reasons.push(`expected complete=${expected.complete}, got complete=${actual.complete}`);
    }
  } else if (domain === "workflow-audit") {
    if (actual.outputPass !== expected.outputPass) {
      reasons.push(`expected outputPass=${expected.outputPass}, got ${actual.outputPass}`);
    }
    if (actual.localAuditPass !== expected.localAuditPass) {
      reasons.push(`expected localAuditPass=${expected.localAuditPass}, got ${actual.localAuditPass}`);
    }
  } else if (domain === "founder-review") {
    const allowedExit = expected.blockedOutput ? [0, 2] : [0];
    if (!allowedExit.includes(actual.exitCode)) {
      reasons.push(`review.mjs crashed with exitCode=${actual.exitCode}`);
    }
    if (actual.blockedOutput !== expected.blockedOutput) {
      reasons.push(`expected blockedOutput=${expected.blockedOutput}, got ${actual.blockedOutput}`);
    }
    if (expected.leaksLiveRoute !== undefined && actual.leaksLiveRoute !== expected.leaksLiveRoute) {
      reasons.push(`expected leaksLiveRoute=${expected.leaksLiveRoute}, got ${actual.leaksLiveRoute}`);
    }
    if (expected.flagsMissingArtSvg !== undefined && actual.flagsMissingArtSvg !== expected.flagsMissingArtSvg) {
      reasons.push(`expected flagsMissingArtSvg=${expected.flagsMissingArtSvg}, got ${actual.flagsMissingArtSvg}`);
    }
  } else if (domain === "preflight-contract") {
    if (actual.implementationStatus !== expected.implementationStatus) {
      reasons.push(`expected implementationStatus="${expected.implementationStatus}", got "${actual.implementationStatus}"`);
    }
  } else if (domain === "agent-trial-scoring") {
    for (const [key, value] of Object.entries(expected)) {
      if (actual[key] !== value) {
        reasons.push(`expected ${key}=${JSON.stringify(value)}, got ${JSON.stringify(actual[key])}`);
      }
    }
  } else if (domain === "stale-proof-rebuild") {
    if (actual.rebuiltStale !== expected.rebuiltStale) {
      reasons.push(`expected rebuiltStale=${expected.rebuiltStale}, got ${actual.rebuiltStale}`);
    }
    if (actual.crashedStale !== expected.crashedStale) {
      reasons.push(`expected crashedStale=${expected.crashedStale}, got ${actual.crashedStale}`);
    }
    if (expected.verifiedUpdated !== undefined && actual.verifiedUpdated !== expected.verifiedUpdated) {
      reasons.push(`expected verifiedUpdated=${expected.verifiedUpdated}, got ${actual.verifiedUpdated}`);
    }
  } else if (domain === "scaffold-metadata") {
    if (expected.exitCode !== undefined && actual.exitCode !== expected.exitCode) {
      reasons.push(`expected exitCode=${expected.exitCode}, got ${actual.exitCode}`);
    }
    if (!Number.isInteger(actual.exitCode) || (actual.exitCode !== 0 && !actual.refusedBlockedIntake)) {
      reasons.push("scaffold did not finish or report a blocked intake");
    }
    if (expected.nonZeroExit && actual.exitCode === 0) {
      reasons.push("expected non-zero exitCode, got 0");
    }
    if (expected.wroteNothing !== undefined && actual.wroteNothing !== expected.wroteNothing) {
      reasons.push(`expected wroteNothing=${expected.wroteNothing}, got ${actual.wroteNothing}`);
    }
    if (expected.refusedBlockedIntake !== undefined && actual.refusedBlockedIntake !== expected.refusedBlockedIntake) {
      reasons.push(`expected refusedBlockedIntake=${expected.refusedBlockedIntake}, got ${actual.refusedBlockedIntake}`);
    }
    if (expected.hasGuideLicense !== undefined && actual.hasGuideLicense !== expected.hasGuideLicense) {
      reasons.push(`expected hasGuideLicense=${expected.hasGuideLicense}, got ${actual.hasGuideLicense}`);
    }
    if (expected.expectedLicense && actual.guideLicense !== expected.expectedLicense) {
      reasons.push(`expected guideLicense=${JSON.stringify(expected.expectedLicense)}, got ${JSON.stringify(actual.guideLicense)}`);
    }
    if (expected.expectedSize && actual.downloadSize !== expected.expectedSize) {
      reasons.push(`expected downloadSize=${JSON.stringify(expected.expectedSize)}, got ${JSON.stringify(actual.downloadSize)}`);
    }
    if (expected.hasStrandedSizeTodo !== undefined && actual.hasStrandedSizeTodo !== expected.hasStrandedSizeTodo) {
      reasons.push(`expected hasStrandedSizeTodo=${expected.hasStrandedSizeTodo}, got ${actual.hasStrandedSizeTodo}`);
    }
  } else if (domain === "export-verification") {
    if (actual.accepted !== expected.accepted) {
      reasons.push(`expected accepted=${expected.accepted}, got ${actual.accepted}`);
    }
    if (expected.format !== undefined && actual.format !== expected.format) {
      reasons.push(`expected format=${JSON.stringify(expected.format)}, got ${JSON.stringify(actual.format)}`);
    }
  } else {
    throw new Error(`Unsupported grading domain: ${domain}`);
  }

  return { passed: reasons.length === 0, reasons };
}
