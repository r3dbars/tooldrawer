import { EXIT_CODES, serializeError } from "./core/errors.mjs";

// The CLI's error object, and the same in words for clients that show only text.
export function failedCall(err, schemaHint = "Check this tool's inputSchema in tools/list.") {
  const { ok, error } = serializeError(err);
  if (error.exitCode === EXIT_CODES.INPUT) error.hint ??= schemaHint;
  return {
    isError: true,
    structuredContent: { ok, error },
    content: [{ type: "text", text: error.hint ? `${error.message} Hint: ${error.hint}` : error.message }],
  };
}

// Other names agents try for a field, by the field each one means.
const MEANT = {
  outputPath: /^(?:out|output|dest|destination|saveas|saveto|savepath|out_?(?:path|file)|output_?(?:path|file))$/i,
  outputDir: /^(?:out|output|dest|destination|(?:out|output)_?(?:dir|path|folder|directory))$/i,
  inputPath: /^(?:in|input|file|path|source|src|audio|video|image|(?:in|input|file|audio|video|image)_?(?:path|file))$/i,
  inputs: /^(?:in|input|inputpaths?|input_paths?|files?|paths?|folder)$/i,
};
const KINDS = { string: "text", number: "a number", int: "a whole number", integer: "a whole number", boolean: "true or false", array: "a list", object: "an object" };
const listed = (names) => names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];

/**
 * Refused arguments in plain words, from the checker's own list of issues.
 * `fields` is the tool's input schema by field name. Values are never repeated.
 */
export function refusedArguments(tool, issues, args, fields = {}) {
  const at = (path) => path.reduce((value, key) => value?.[key], args);
  const name = (path) => path.map((key) => typeof key === "number" ? `[${key}]` : `.${key}`).join("").replace(/^\./, "");
  const missing = [], lines = [], seen = new Set();
  for (const issue of issues) {
    const { code: problem, path = [] } = issue, field = name(path);
    // One reason per field is enough to fix it.
    if (field && problem !== "unrecognized_keys") {
      if (seen.has(field)) continue;
      seen.add(field);
    }
    if (problem === "unrecognized_keys") {
      for (const key of issue.keys) {
        // Anything can arrive as a name, even a path.
        if (!/^[a-z_][\w-]{0,39}$/i.test(key)) {
          lines.push(`${field || tool} does not have one of the fields given.`);
          continue;
        }
        const meant = !path.length && Object.keys(fields).find((known) => MEANT[known]?.test(key) ||
          known.toLowerCase() === key.replace(/[_-]/g, "").toLowerCase());
        lines.push(`${field || tool} has no field ${key}.${meant ? ` Use ${meant}.` : ""}`);
      }
    } else if (path.length && at(path) === undefined) {
      missing.push(field);
    } else if (problem === "invalid_type") {
      lines.push(`${field || "The arguments"} must be ${KINDS[issue.expected] ?? issue.expected}.`);
    } else if (problem === "invalid_value") {
      // A batch step also answers to its command name. List each once.
      const values = issue.values.filter((value) => !String(value).includes("-") || !issue.values.includes(value.replaceAll("-", "_")));
      lines.push(`${field} must be ${values.length > 1 ? "one of " : ""}${values.join(", ")}.`);
    } else if (problem === "too_small" || problem === "too_big") {
      lines.push(`${field} ${limit(issue, path.length === 1 ? fields[path[0]] : undefined)}.`);
    } else {
      lines.push(field ? `${field}: ${issue.message}` : issue.message);
    }
  }
  if (missing.length) lines.unshift(`${tool} needs ${listed(missing)}.`);
  return [...new Set(lines)].join(" ");
}

function limit({ code: problem, origin, minimum, maximum, inclusive }, { minimum: low, maximum: high } = {}) {
  const small = problem === "too_small", bound = small ? minimum : maximum;
  if (origin === "string" || origin === "array") {
    if (small && Number(bound) === 1) return "cannot be empty";
    return `must have ${small ? "at least" : "at most"} ${bound} ${origin === "array" ? "items" : "characters"}`;
  }
  if (low !== undefined && high !== undefined) return `must be ${low} to ${high}`;
  if (inclusive === false) return `must be ${small ? "more" : "less"} than ${bound}`;
  return `must be ${bound} or ${small ? "more" : "less"}`;
}
