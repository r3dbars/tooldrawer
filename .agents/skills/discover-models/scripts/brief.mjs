// Render ready-to-use new-tool briefs and discovery summary reports from evaluated candidates.

const MIB = 1024 * 1024;

export function formatBytes(bytes) {
  if (!Number.isSafeInteger(bytes) || bytes < 0) return "unknown";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < MIB) return `${(bytes / 1024).toFixed(1)} KiB (${bytes.toLocaleString("en-US")} B)`;
  return `${(bytes / MIB).toFixed(2)} MiB (${bytes.toLocaleString("en-US")} B)`;
}

export function slugForCandidate(cand) {
  const base = cand.jobCategory || cand.id.split("/").pop() || "candidate";
  return base.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 42) || "candidate";
}

function sourceLinkList(links) {
  const rows = [];
  if (links.huggingface) rows.push(`- Hugging Face: ${links.huggingface}`);
  if (links.github) rows.push(`- GitHub: ${links.github}`);
  if (links.paper) rows.push(`- Paper (arXiv): ${links.paper}`);
  if (links.hfPaper) rows.push(`- HF Daily Paper: ${links.hfPaper}`);
  return rows.length ? rows.join("\n") : "- None";
}

function sourceLinksInline(links) {
  const parts = [];
  if (links.huggingface) parts.push(`[HF](${links.huggingface})`);
  if (links.github) parts.push(`[GitHub](${links.github})`);
  if (links.paper) parts.push(`[Paper](${links.paper})`);
  return parts.join(" · ") || "none";
}

function decisionLines(c) {
  const d = c.decision;
  const rights = c.license.rights;
  return [
    `- **Proposed result** — ${c.job} Check by ${c.jobSpec.check}.`,
    `- **Input evidence** — pipeline \`${d.pipeline ?? "unknown"}\`, matched “${d.matchedTerms}”. Card languages: ${d.declaredLanguages.join(", ") || "unspecified"}. Proposed ${d.proposedInput} → ${d.proposedOutput}. Supported formats and limits remain ${d.supportedInputs}.`,
    `- **Rights** — weight label ${c.license.label}, code label ${c.license.codeLabel ?? "unknown"}, redistribution ${rights.redistribution}. Full terms and training permissions need review.`,
    `- **Provenance** — base models ${rights.baseModels.join(", ") || "unspecified"}, declared datasets ${rights.datasets.join(", ") || "unspecified"}. See the pinned file listing for notices.`,
    `- **Portability** — browser ${d.browser}, CPU ${d.cpu}, operators ${d.operators}, peak memory unmeasured. ${d.next}`,
    `- **Fallback to prove** — ${d.fallback}`,
  ];
}

export function renderNewToolBrief(cand, { rank = null } = {}) {
  if (cand.verdict !== "candidate") throw new Error("Only screened candidates can have a trial brief.");
  const spec = cand.jobSpec;
  const slug = slugForCandidate(cand);
  const title = spec ? spec.id.split("-").map(w => w[0].toUpperCase() + w.slice(1)).join(" ") : cand.id;
  const outcome = spec?.job ?? `Run ${cand.id} locally on a single input file and save a verified result.`;
  const hfUrl = cand.links.huggingface;
  const escapedOutcome = outcome.replaceAll('"', '\\"');

  const handoffCommand = [
    "```sh",
    "helper=.agents/skills/new-tool/scripts",
    'trial=$(mktemp -d "$HOME/td-trial.XXXXXX")',
    `node "$helper/trial.mjs" start "$trial" "${hfUrl}" "${escapedOutcome}"`,
    "```",
  ].join("\n");

  const filesSection = cand.bytes.selectedFiles.length
    ? cand.bytes.selectedFiles.map(f => `- \`${f.file}\` — ${formatBytes(f.bytes)}${f.sha256 ? ` (sha256: \`${f.sha256.slice(0, 16)}...\`)` : ""}`).join("\n")
    : "- No measurable weight files in public API metadata.";

  return `# New-Tool Brief${rank ? ` #${rank}` : ""}: ${title}

- **Candidate:** \`${cand.id}\` (${cand.sources.join(" + ")})
- **Proposed Tool ID (draft):** \`${slug}\`
- **Discovery Score:** ${cand.score}/100 (feasibility ${cand.breakdown.feasibility}/32, license ${cand.breakdown.license}/20, job fit ${cand.breakdown.jobFit}/24, obscurity ${cand.breakdown.obscurity}/14, evidence/overlap ${cand.breakdown.evidenceAndOverlap})
- **Verdict:** \`${cand.verdict}\` — feasibility \`${cand.feasibility.tier}\`
${decisionLines(cand).join("\n")}
## Job and Person Sentence

- **Job in one sentence:** ${outcome}
- **Person sentence:** I have ${spec?.input ?? "an input file"}. I want ${spec?.want ?? "a concrete local result"}. I can check it by ${spec?.check ?? "inspecting the result directly beside the input"}. I leave with ${spec?.leave ?? "a saved file another tool can open"}.

## Seven Agent-First Product Rules (proposed, untested)

1. **One-sentence job:** ${outcome}
2. **Usable without knowing the model:** One-click sample + file picker inside the shared \`mountDrawer\` shell; preview check beside the original; model and CPU/GPU choice stay hidden.
3. **Agent execution without GUI:** CLI command \`tooldrawer ${slug} <input> -o <output> --json\` and local stdio MCP tool \`${slug.replaceAll("-", "_")}\` returning compact receipts (path, status, counts) with clear error codes on invalid input.
4. **Direct file handoff:** Accepts \`${spec?.fileIn ?? "standard local media"}\` and saves \`${spec?.fileOut ?? "standard output file"}\` that downstream tools can open unchanged; default reply stays small unless content is explicitly requested.
5. **Hundreds of files under one plan:** Supports \`tooldrawer batch <dir> --steps ${slug} -o <out>\` with shared settings, resumable manifest, skip-completed behavior and isolated single-item retry.
6. **Free local execution:** Runs on-device CPU first (no account, no API key, no per-file fee). Measured metadata footprint: **${formatBytes(cand.bytes.totalBytes)}** (${cand.bytes.format}). ${cand.feasibility.reason}
7. **Natural two-tool combination:** "${spec?.pairPrompt ?? `Process this file with ${slug} and pass it into an existing ToolDrawer tool.`}" Verify the order of steps with \`${spec?.pairTool ?? "transcribe"}\` and confirm a shared file format within both tools’ limits.

## Source Links and Pinned Identity

${sourceLinkList(cand.links)}
- **Pinned HF Revision:** ${cand.revision ? `\`${cand.revision}\`` : "not pinned (non-HF source)"}
- **Discovery Signals:** HF likes=${cand.signals.hfLikes ?? "n/a"}, HF downloads=${cand.signals.hfDownloads ?? "n/a"}, GitHub stars=${cand.signals.ghStars ?? "n/a"}, paper upvotes=${cand.signals.paperUpvotes ?? "n/a"}

## License and Rights Pre-Screen

- **Detected License:** \`${cand.license.label}\` (status: \`${cand.license.status}\`)
- **Notices Found:** ${cand.license.notices.length ? cand.license.notices.map(n => `\`${n}\``).join(", ") : "none detected in API listing"}
- Verify full pinned terms and upstream dependencies before downloading weights.

## Exact Byte Inventory (Metadata Only — No Weights Downloaded)

- **Format:** \`${cand.bytes.format}\`
- **Model Weights (selected smallest portable set):** ${formatBytes(cand.bytes.modelBytes)}
- **Support / Tokenizer / Config Files:** ${formatBytes(cand.bytes.supportBytes)}
- **Total Uncompressed Bundle:** ${formatBytes(cand.bytes.totalBytes)}
- **Selected Files:**
${filesSection}
- **Byte Notes:** ${cand.bytes.notes.join(" ") || "none"}

## Existing and Retired Tool Overlap

- **Overlap Status:** \`${cand.overlap.status}\`
- **Detail:** ${cand.overlap.note}

## Conditional \`new-tool\` handoff after review

${handoffCommand}

## Unverified Limits (Must Prove in \`new-tool\`)

- Metadata screening did **not** download or execute weights, verify ONNX operator support in \`onnxruntime-web\` / \`onnxruntime-node\`, measure real gzip/compact transfer bytes, or measure peak RSS on iPhone Safari (~600–800 MiB Jetsam ceiling).
- License text, upstream base-model weights, tokenizer licenses and dataset obligations must be verified from pinned files before downloading weights.
- Real output quality on realistic synthetic inputs and hard negatives remains unmeasured until Stage 1 CPU qualification in \`new-tool\`.
`;
}

export function renderDiscoveryReport(result, { briefFiles = [], queue = null } = {}) {
  const lines = [];
  lines.push("# ToolDrawer On-Demand Model Discovery Report");
  lines.push("");
  lines.push(`- **Captured at:** ${result.capturedAt}`);
  lines.push(`- **Focus:** \`${result.focus}\`${result.customQuery ? ` (custom query: \`${result.customQuery}\`)` : ""}`);
  const s = result.stats;
  if (s.hfQueries != null) {
    lines.push(`- **Sample counts** — HF ${s.hfQueries} queries, ${s.hfHits} hits, ${s.hfExcluded ?? 0} excluded before details, ${s.hfInspected} inspected. GitHub ${s.ghQueries} queries, ${s.ghHits} hits, ${s.ghInspected} release checks. Papers ${s.papersDaily} daily and ${s.papersArxiv} arXiv, ${s.papersSelected ?? "unknown"} selected.`);
  }
  lines.push(`- **Evaluated unified candidates:** ${result.stats.unifiedCount} total → **Candidates ${result.stats.acceptedCount}**, **Held ${result.stats.reviewCount}**, **Rejected ${result.stats.rejectedCount}**, **Top picks ${result.stats.topCount}**`);
  if (result.warnings.length) {
    lines.push(`- **Harvest warnings:** ${result.warnings.join(" | ")}`);
  }
  if (result.daily) {
    const d = result.daily;
    lines.push("", "## Daily review", "");
    lines.push(`**${d.jobs} jobs in queue.json** · ${d.new} new records · ${d.updated} updated · ${d.unchanged} unchanged · ${d.duplicate} same graph sets · ${d.excluded} excluded`);
    lines.push("Each job has one lead. Check alternatives and holds before any trial. Sizes come from metadata. Device support and redistribution remain unverified.", "");
    for (const item of queue?.items ?? []) {
      const n = item.alternatives.length;
      lines.push(`- **${item.jobCategory}** · \`${item.id}\` (${sourceLinksInline(item.sources)}) · ${item.change} · ${item.verdict} · ${n} alternative${n === 1 ? "" : "s"} · ${formatBytes(item.selectedBytes)} · ${item.weightLabel} · ${item.feasibility}`);
    }
    for (const c of [...result.shortlist, ...result.rejected]) {
      if (c.discovery.change === "updated") {
        const copy = c.discovery.duplicateOf ? " Matches " + c.discovery.duplicateOf + "." : "";
        lines.push(`- Updated \`${c.id}\` since ${c.discovery.previousDay} — ${c.verdict}.${copy} ${c.decision.reasons.join(" ")}`);
      }
    }
    lines.push("", "The sections below cover new and updated records. See candidates.json for all evidence, including repeats and exclusions.");
  }
  lines.push("");
  lines.push("## Top Candidates");
  lines.push("");

  if (!result.top.length) {
    lines.push(result.daily ? "No new or updated jobs qualified for a brief." : "No candidates cleared the metadata screen.");
  } else {
    lines.push("| Rank | Candidate | Obscure Job | Sources | License | Uncompressed Bytes | Feasibility | Overlap | Score |");
    lines.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
    result.top.forEach((c, idx) => {
      lines.push(`| ${idx + 1} | \`${c.id}\` | ${c.jobCategory ?? "n/a"} | ${sourceLinksInline(c.links)} | \`${c.license.label}\` (${c.license.status}) | ${formatBytes(c.bytes.totalBytes)} | \`${c.feasibility.tier}\` | \`${c.overlap.status}\` | **${c.score}/100** |`);
    });
    lines.push("");
    result.top.forEach((c, idx) => {
      const briefPath = briefFiles[idx];
      lines.push(`### #${idx + 1}: \`${c.id}\` — ${c.jobCategory ?? "candidate"} (${c.score}/100)`);
      lines.push("");
      lines.push(...decisionLines(c));
      lines.push(`- **Sources:** ${sourceLinksInline(c.links)} (discovered via: ${c.discoveredBy.join(", ") || "unspecified"})`);
      if (c.revision) lines.push(`- **Pinned HF SHA:** \`${c.revision}\``);
      lines.push(`- **License:** \`${c.license.label}\` (${c.license.status})${c.license.review.length ? ` — flags: ${c.license.review.join("; ")}` : ""}`);
      lines.push(`- **Bytes:** ${formatBytes(c.bytes.totalBytes)} (\`${c.bytes.format}\`; ${c.bytes.notes.join(" ") || "exact metadata sum"})`);
      lines.push(`- **Local feasibility:** \`${c.feasibility.tier}\` — ${c.feasibility.reason}`);
      lines.push(`- **Overlap:** \`${c.overlap.status}\` — ${c.overlap.note}`);
      lines.push(`- **Signals:** HF likes=${c.signals.hfLikes ?? "n/a"}, HF downloads=${c.signals.hfDownloads ?? "n/a"}, GitHub stars=${c.signals.ghStars ?? "n/a"}, paper upvotes=${c.signals.paperUpvotes ?? "n/a"}`);
      if (briefPath) lines.push(`- **Standalone new-tool brief:** \`${briefPath}\``);
      lines.push("");
    });
  }

  const changed = c => !result.daily || ["new", "updated"].includes(c.discovery.change);
  const held = result.shortlist.filter(c => c.verdict === "review" && changed(c));
  const rejected = result.rejected.filter(changed);
  lines.push("", "## Held for review", "");
  for (const c of held) {
    lines.push(`- \`${c.id}\` (${sourceLinksInline(c.links)}) — ${c.jobCategory}, ${formatBytes(c.bytes.totalBytes)} selected, ${c.feasibility.tier}. Weight label ${c.license.label}, code label ${c.license.codeLabel ?? "unknown"}, redistribution ${c.license.rights.redistribution}. ${c.decision.reasons.join(" ")}`);
  }
  if (!held.length) lines.push("None.");
  lines.push("", "## Rejected Candidates (With Reasons)");
  lines.push("");
  if (!rejected.length) {
    lines.push("None.");
  } else {
    lines.push("| Candidate | Source(s) | License | Bytes | Overlap | Rejection Reason(s) |");
    lines.push("| --- | --- | --- | --- | --- | --- |");
    for (const r of rejected) {
      const reasons = r.rejectReasons.join(" ").replaceAll("|", "\\|");
      lines.push(`| \`${r.id}\` | ${sourceLinksInline(r.links)} | \`${r.license.label}\` (${r.license.status}) | ${formatBytes(r.bytes.totalBytes)} | \`${r.overlap.status}\` | ${reasons} |`);
    }
  }
  lines.push("");
  if (result.top.length) lines.push("## Draft `new-tool` briefs after screening");
  lines.push("");
  result.top.forEach((c, idx) => {
    lines.push("---");
    lines.push("");
    lines.push(renderNewToolBrief(c, { rank: idx + 1 }).trim());
    lines.push("");
  });
  return lines.join("\n") + "\n";
}
