// The app that called the MCP server or shows a card, as one of these labels.
// Every name is self-reported, so treat the label as a hint, not proof.
export const CLIENTS = Object.freeze(["claude", "openai", "grok", "cursor", "codex", "t3", "other"]);

/** The label for the name a client gives itself. */
export function clientFamily(name) {
  const n = typeof name === "string" ? name.toLowerCase() : "";
  if (/^t3([ -]?code)?$/.test(n)) return "t3";
  return ["claude", "openai", "grok", "cursor", "codex"].find(c => n.includes(c)) ?? (n.includes("chatgpt") ? "openai" : "other");
}
