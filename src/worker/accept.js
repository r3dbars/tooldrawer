// Markdown requires an explicit preference. HTML wins ties.
export function prefersMarkdown(accept) {
  if (!accept) return false;

  const weights = new Map();
  for (const range of accept.toLowerCase().split(",")) {
    const [type, ...params] = range.split(";").map(part => part.trim());
    const weight = params.find(param => /^q\s*=/.test(param));
    const value = weight ? weight.split("=")[1].trim() : "1";
    const q = /^(?:0|0?\.\d{1,3}|1(?:\.0{0,3})?)$/.test(value) ? Number(value) : 0;
    weights.set(type, Math.max(weights.get(type) ?? 0, q));
  }

  // A more specific range overrides a wildcard even when its weight is zero.
  const html = weights.get("text/html") ?? weights.get("text/*") ?? weights.get("*/*") ?? 0;
  return (weights.get("text/markdown") ?? 0) > html;
}
