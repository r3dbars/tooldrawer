import { workflows } from "./tools/workflow-list.js";
// Guide copy for each workflow in src/tools/workflow-list.js, keyed by its id:
// [what the person does, what they keep, the limit]. The limit also ends the
// MCP description.
const instructions = {
  "find-source": [
    "Select passages to include in your answer.",
    "Quoted passages with source labels",
    "Related wording can disagree with your question. Read the entire passage.",
  ],
  "private-copy": [
    "Add missing names and review each substitution before sharing.",
    "Editable copy with aliases",
    "Names can be missed. The restore key disappears when you start over.",
  ],
  "clip-proof": [
    "Search the transcript and adjust the start and end.",
    "WAV and a timestamped quote",
    "English speech. Listen to the original before citing a quote.",
  ],
  "missing-receipts": [
    "Check suggested matches and review any ambiguous amounts.",
    "Exceptions CSV",
    "Use Date, Merchant and Amount headers. Use one currency or specify a Currency column.",
  ],
  "blur-faces": [
    "Tap a box to reveal a face or drag over a missed face.",
    "Flattened PNG copies",
    "Inspect every photo. Use solid blocks for sensitive material.",
  ],
  "support-ticket": [
    "Reorder steps and remove personal details from the report.",
    "Text report",
    "Only text is included. Check account details before sharing.",
  ],
  "compare-estimates": [
    "Enter one item per line and compare the supporting lines.",
    "Scope comparison with source lines",
    "Review two to four estimates. Unclear items may have a cost.",
  ],
  "speaker-turns": [
    "Correct speaker labels and choose which turns to keep.",
    "Speaker transcript",
    "Two speakers, short English clips. Speaker labels are estimates and can switch.",
  ],
  "product-photos": [
    "Review the edges and save the matching set.",
    "1200 × 1200 PNGs",
    "One product per photo. Check transparent items and fine edges.",
  ],
  "searchable-pdf": [
    "Reorder or rotate pages and build the document.",
    "PDF with a text layer",
    "English OCR may miss words. This preserves visible content and is unsuitable for redaction.",
  ],
  bleep: [
    "Select words, then listen to the masked recording.",
    "Edited WAV",
    "Review the full audio before sharing. Automatic timing may miss speech.",
  ],
  "clean-contacts": [
    "Choose fields to keep and approve each merge.",
    "Cleaned CSV and merge history",
    "Use a header row with a name or email column. Suggestions may refer to different people.",
  ],
  feedback: [
    "Rename or combine themes and pick representative quotes.",
    "Grouped quotes with counts",
    "Use 2 to 120 English responses. Choose a CSV column or paste one reply per line.",
  ],
  "translate-subtitles": [
    "Compare each translation with its Spanish cue and edit the English.",
    "Timed SRT or VTT",
    "Use Spanish SRT or WebVTT with up to 150 cues. Review any idioms.",
  ],
  "edit-audio": [
    "Cross out words and preview the new cut.",
    "Edited WAV",
    "English only. Check the joins around short or overlapping words.",
  ],
  "fill-forms": [
    "Check matching field names and select the answers to apply.",
    "Completed PDFs",
    "Standard text fields only. Signatures, scanned forms and submission are excluded.",
  ],
  "find-screenshot": [
    "Search visible wording and review the matching images.",
    "Selected text excerpts",
    "Search uses recognized English text. Colors and shapes alone are insufficient.",
  ],
  handwriting: [
    "Frame a single line at a time and check the reading.",
    "Editable text",
    "Use clear English handwriting. Crop one horizontal line at a time.",
  ],
  "listening-queue": [
    "Order the sections and remove anything you want to skip.",
    "Narrated WAV chapters",
    "English speech. Keep each section short for faster playback.",
  ],
  "find-sound": [
    "Filter suggested events and listen to the matching seconds.",
    "WAV clips",
    "Sound labels are predictions. Check by ear before using a clip.",
  ],
};
for (const id in instructions)
  if (!workflows.some((t) => t.id === id)) throw Error(`workflow-guides.js has copy for unknown workflow ${id}`);
const FIRST_STEP = "Choose your files or try the sample.";
const LAST_STEP = "Review the result and save a copy on your device.";
const CHECK_QUESTION = "What should I check?";

export const workflowGuides = {};
for (let i = 0; i < workflows.length; i++) {
  const t = workflows[i];
  if (!instructions[t.id]) throw Error(`workflow ${t.id} has no guide copy in src/workflow-guides.js`);
  const [step, output, limit] = instructions[t.id];
  workflowGuides[t.id] = {
    input: t.formats,
    output,
    limit,
    linkText: t.name,
    title: t.name + " | " + output,
    description: t.tagline + " " + step,
    heading: "How to use " + t.name,
    steps: [FIRST_STEP, step, LAST_STEP],
    question: CHECK_QUESTION,
    answer: limit,
    related: [t.relatedTool, t.relatedTool === "extract" ? "redact" : "extract"],
  };
}
