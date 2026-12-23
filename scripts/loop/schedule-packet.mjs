#!/usr/bin/env node
// The loop's schedule, prepared for the owner's approval and never created by this script.
//
//   node scripts/loop/schedule-packet.mjs               # the owner packet as Markdown
//   node scripts/loop/schedule-packet.mjs --json        # the exact task definitions
//   node scripts/loop/schedule-packet.mjs --mark-scheduled daily-triage,weekly-auto-fix
//       # after the owner approved and the tasks were created: records it in <loop home>/schedule.json
//       # so loop:status stops listing the packet as waiting. It creates nothing.
//
// Each task is a T3 Code `schedule_task` on this Mac: the ledger, score store, fixer worktrees and the
// PostHog key (macOS Keychain) all live here, so a cloud task would start with none of them.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import os from "node:os";
import { pathToFileURL } from "node:url";

// Paths as the scheduled agent's shell reads them (~ is the owner's home folder).
export const LOOP_HOME = "~/.local/share/tooldrawer-loop";
export const CHECKOUT = "~/pocketgpu"; // the main checkout; its node_modules are shared
export const RUNNER = LOOP_HOME + "/runner"; // a detached worktree at origin/dev, owned by the schedule
export const STATUS_HTML = LOOP_HOME + "/status.html";
export const TIMEZONE = "America/Chicago"; // the Mac's local zone; fixed_time runs in local time

// Per-fixer cap (loop:auto's default too) and picks per week. Two real claude -p fixer runs cost $1.04
// (11 turns) and $0.58 (23 turns), so $5 is about five times the observed cost.
export const FIXER_BUDGET_USD = 5;
export const MAX_FIXES = 3;
export const AUTO_MAX_MINUTES = 240;

const setup = [
  `1. Use the runner worktree ${RUNNER}. If it does not exist, create it: \`git -C ${CHECKOUT} worktree add --detach ${RUNNER} origin/dev\`, then \`ln -s ${CHECKOUT}/node_modules ${RUNNER}/node_modules\`.`,
  `2. In ${RUNNER}: \`git fetch origin dev\`, then \`git checkout --detach origin/dev\`. If \`git status --porcelain\` prints anything, stop and report "runner worktree is dirty". Never edit files in it.`,
];
const rules = (extra = []) => [
  "",
  "Rules:",
  "- Run only the commands above, in order, from the runner worktree. If a command is missing from package.json, say \"step unavailable\" and continue with the next one.",
  "- Report labels, ids, counts, exit codes, pull request links and times only. Never paste event rows, logs or brief text into the reply.",
  "- Never merge, approve, push to dev or main, tag, release, deploy, publish, post anywhere, open issues, change secrets or send traffic to production.",
  ...extra,
];

export const TASKS = [
  {
    name: "daily-triage",
    title: "ToolDrawer loop: daily triage",
    where: "local",
    schedule: { type: "fixed_time", timeOfDay: "06:15" }, // every day
    cron: "15 6 * * *",
    timezone: TIMEZONE,
    cwd: RUNNER,
    freshSession: true,
    prompt: [
      "You run the ToolDrawer daily loop triage on this Mac, unattended. Do exactly these steps and nothing else.",
      "",
      ...setup,
      "3. `npm run loop:triage` (exit 0: nothing new; 1: new briefs written; 2: a step broke). Note the exit code, the findings count and the new brief ids it prints.",
      "4. `npm run loop:ledger -- sync` (moves merged, released and verified fixes along; it only reads GitHub and Git).",
      `5. \`npm run loop:status -- --html ${STATUS_HTML}\`.`,
      "6. Reply in at most 12 lines: the triage exit code, findings and new briefs (ids only), the \"Waiting on you\" lines from loop:status, any health issues it lists, and the page path. If nothing waits on the owner, say so in one line.",
      ...rules(["- Never run `npm run loop:fix` or `npm run loop:auto`: fixing is the weekly task's job."]),
    ].join("\n"),
    reads: ["PostHog personal API key (query read scope): Keychain item `posthog-personal-api-key`, read inline by `telemetry:pull`",
      "GitHub CLI login, read-only: `gh pr list` in loop:status, `gh pr view` in loop:ledger sync", "Git over HTTPS to the private dev repo: `git fetch` only"],
    writes: [`${RUNNER}/dist/telemetry/*.json, dist/loop/findings.json and dist/loop/briefs/*.md (ignored by Git)`,
      `${RUNNER}/src/worker/html.generated.js and dist/ assets: loop:triage runs npm run build:ui first when the checkout has no UI build (ignored by Git)`,
      `${LOOP_HOME}/ledger.jsonl and runs.jsonl (append-only)`, STATUS_HTML],
    never: ["start a fixer agent or spend model credits beyond the scheduled session itself", "push, open pull requests or issues, merge, release or deploy",
      "write production data: the telemetry pull runs read-only queries"],
    slots: "none: no heavy jobs",
    cost: "No fixer agents. The scheduled session itself is a short agent run (about 6 tool calls).",
    minutes: "about 2 to 5",
  },
  {
    name: "weekly-auto-fix",
    title: "ToolDrawer loop: weekly auto-fix",
    where: "local",
    schedule: { type: "fixed_time", timeOfDay: "02:30", weekdays: [0] }, // Sunday
    cron: "30 2 * * 0",
    timezone: TIMEZONE,
    cwd: RUNNER,
    freshSession: true,
    prompt: [
      "You run the ToolDrawer weekly hill-climb on this Mac, unattended. Do exactly these steps and nothing else.",
      "",
      ...setup,
      `3. \`npm run loop:auto -- --max ${MAX_FIXES}\`. It prints the plan and starts nothing. If it picks nothing, skip to step 5.`,
      `4. \`npm run loop:auto -- --run --max ${MAX_FIXES} --max-budget-usd ${FIXER_BUDGET_USD} --max-minutes ${AUTO_MAX_MINUTES}\`. It takes a heavy-job slot for each fixer and waits when all three are taken. Do not run it twice, and do not raise the limits.`,
      `5. \`npm run loop:status -- --html ${STATUS_HTML}\`.`,
      "6. Reply in at most 15 lines: each pick with its verdict (KEEP with the pull request link, REVERT with its reason, BROKEN with its step), the total fixer cost in dollars from the run summary, the \"Waiting on you\" lines from loop:status, any health issues, and the page path.",
      ...rules([`- loop:auto pushes only \`loop/fix-*\` branches and opens pull requests against dev labelled \`needs-owner-approval\`. Leave every pull request for the owner.`,
        "- Start no other agents and run no other heavy jobs."]),
    ].join("\n"),
    reads: ["Claude CLI login (`claude -p` fixer runs, each capped by --max-budget-usd)",
      "GitHub CLI login: push `loop/fix-*` branches, create the `needs-owner-approval` label, open pull requests against dev",
      "Git over HTTPS to the private dev repo", "No PostHog key: it reads stored scores and the ledger, not production telemetry"],
    writes: [`${LOOP_HOME}/fix-runs/, worktrees/ (kept only for REVERT or BROKEN runs), scores/, ledger.jsonl`,
      "Branches `loop/fix-<id>` on origin and pull requests against dev, labelled `needs-owner-approval`", STATUS_HTML],
    never: ["merge or approve a pull request", "push to dev or main, release, deploy or publish", `spend more than $${FIXER_BUDGET_USD} per fixer or run more than ${MAX_FIXES} fixers`],
    slots: "one heavy-job slot per fixer run (agent and gates), one at a time; waits when all three are taken",
    cost: `At most ${MAX_FIXES} fixers × $${FIXER_BUDGET_USD} = $${MAX_FIXES * FIXER_BUDGET_USD} per week in fixer runs (about $${Math.round(MAX_FIXES * FIXER_BUDGET_USD * 52 / 12)} per month). Observed: $0.58 and $1.04 per fixer, so a typical week is $2 to $3. Plus the scheduled session itself.`,
    minutes: `up to ${AUTO_MAX_MINUTES}`,
  },
];

// The exact arguments for T3 Code's schedule_task, so the coordinator can create a task verbatim once
// the owner approves. projectId is the ToolDrawer project in T3 Code.
export const scheduleTaskArgs = t => ({ title: t.title, prompt: t.prompt, schedule: t.schedule, freshSession: t.freshSession, enabled: true });

export function packetMarkdown(tasks = TASKS) {
  const out = ["# Owner packet: schedule the loop", "",
    "Nothing is scheduled yet. Approving creates two T3 Code scheduled tasks on this Mac, with the definitions below (`node scripts/loop/schedule-packet.mjs --json`).", "",
    "**Where:** a local `schedule_task` on this Mac, not a cloud task. The ledger, score store, fixer worktrees and run logs live in `~/.local/share/tooldrawer-loop`, the PostHog key is in the macOS Keychain, and the shared `node_modules` and the `gh` and `claude` logins are here. A cloud task would start without any of them and would need the key copied into another environment.", "",
    "**When:** before the working day and on a quiet night, so they do not compete with daytime threads for the three heavy-job slots.", ""];
  for (const t of tasks) {
    out.push(`## ${t.title}`, "",
      `| | |`, `| --- | --- |`,
      `| Name | \`${t.name}\` |`,
      `| When | ${t.schedule.weekdays ? "Sundays" : "Every day"} at ${t.schedule.timeOfDay} ${t.timezone} (cron \`${t.cron}\`) |`,
      `| Working directory | \`${t.cwd}\` (detached worktree at \`origin/dev\`, refreshed each run) |`,
      `| Runs for | ${t.minutes} minutes |`, `| Slots | ${t.slots} |`, `| Cost | ${t.cost} |`,
      `| Reads | ${t.reads.join("; ")} |`, `| Writes | ${t.writes.join("; ")} |`, `| Never | ${t.never.join("; ")} |`, "",
      "Prompt:", "", "```text", t.prompt, "```", "");
  }
  out.push("## After approval", "", "1. Create each task with `schedule_task` using `scheduleTaskArgs(task)` from `scripts/loop/schedule-packet.mjs` in the ToolDrawer project.",
    "2. Record it: `node scripts/loop/schedule-packet.mjs --mark-scheduled daily-triage,weekly-auto-fix`.",
    "3. To stop: pause or delete the task in T3 Code (Settings, Scheduled tasks), or `schedule_task` with `enabled: false`.", "");
  return out.join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args[0] === "--json") console.log(JSON.stringify(TASKS.map(t => ({ ...t, schedule_task: scheduleTaskArgs(t) })), null, 2));
  else if (args[0] === "--mark-scheduled") {
    const names = String(args[1] || "").split(",").filter(Boolean);
    const unknown = names.filter(n => !TASKS.some(t => t.name === n));
    if (!names.length || unknown.length) { console.error("Name the created tasks: " + TASKS.map(t => t.name).join(",")); process.exit(2); }
    const home = process.env.TOOLDRAWER_LOOP_HOME || join(os.homedir(), ".local", "share", "tooldrawer-loop");
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "schedule.json"), JSON.stringify({ v: 1, tasks: names, at: new Date().toISOString() }) + "\n");
    console.log("Recorded " + names.join(", ") + " in " + join(home, "schedule.json"));
  } else if (!args.length) console.log(packetMarkdown());
  else { console.error("Usage: node scripts/loop/schedule-packet.mjs [--json | --mark-scheduled <names>]"); process.exit(2); }
}
