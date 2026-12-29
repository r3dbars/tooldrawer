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
