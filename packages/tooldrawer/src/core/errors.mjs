export const EXIT_CODES = Object.freeze({
  OK: 0,
  ERROR: 1,
  INPUT: 2,
  NETWORK: 3,
  UNSUPPORTED: 4,
});

export class ToolError extends Error {
  constructor(
    message,
    {
      code = "error",
      exitCode = EXIT_CODES.ERROR,
      hint = null,
      details = undefined,
      cause = undefined,
    } = {},
  ) {
    super(String(message ?? "Unknown error"), cause !== undefined ? { cause } : undefined);
    this.name = "ToolError";
    this.code = code;
    this.exitCode = Number.isInteger(exitCode) ? exitCode : EXIT_CODES.ERROR;
    this.hint = hint ?? null;
    this.details = details;
  }
}

export const inputError = (message, hint, details) =>
  new ToolError(message, {
    code: "invalid_input",
    exitCode: EXIT_CODES.INPUT,
    hint,
    details,
  });

export const networkError = (message, hint, details) =>
  new ToolError(message, {
    code: "network_error",
    exitCode: EXIT_CODES.NETWORK,
    hint,
    details,
  });

export const unsupportedError = (message, hint, details) =>
  new ToolError(message, {
    code: "unsupported",
    exitCode: EXIT_CODES.UNSUPPORTED,
    hint,
    details,
  });

export function serializeError(err) {
  if (err instanceof ToolError) {
    const error = {
      code: err.code || "error",
      message: err.message || "Unknown error",
      hint: err.hint ?? null,
      exitCode: Number.isInteger(err.exitCode) ? err.exitCode : EXIT_CODES.ERROR,
    };
    if (err.details !== undefined) error.details = err.details;
    return { ok: false, error };
  }

  if (err && typeof err === "object") {
    const isAbort = err.name === "AbortError" || err.code === "ABORT_ERR";
    const code = isAbort
      ? "aborted"
      : typeof err.code === "string" && err.code
        ? err.code
        : "error";
    const message = err.message ? String(err.message) : String(err);
    const hint = typeof err.hint === "string" ? err.hint : null;
    const exitCode = Number.isInteger(err.exitCode) ? err.exitCode : EXIT_CODES.ERROR;
    return {
      ok: false,
      error: { code, message, hint, exitCode },
    };
  }

  return {
    ok: false,
    error: {
      code: "error",
      message: typeof err === "string" && err ? err : String(err ?? "Unknown error"),
      hint: null,
      exitCode: EXIT_CODES.ERROR,
    },
  };
}
