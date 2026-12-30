export const EXIT_CODES = Object.freeze({
  OK: 0,
  ERROR: 1,
  INPUT: 2,
  NETWORK: 3,
  UNSUPPORTED: 4,
  PARTIAL: 5,
});

// Every error code and its exit code. The table in docs/agent-cli.md says what to do
// about each one. A failed system call keeps its own code, such as ENOSPC, and exits 1.
export const CODES = Object.freeze({
  invalid_input: EXIT_CODES.INPUT,
  network_error: EXIT_CODES.NETWORK,
  unsupported: EXIT_CODES.UNSUPPORTED,
  batch_incomplete: EXIT_CODES.PARTIAL,
  batch_failed: EXIT_CODES.ERROR,
  aborted: EXIT_CODES.ERROR,
  cache_error: EXIT_CODES.ERROR,
  runtime_missing: EXIT_CODES.ERROR,
  server_error: EXIT_CODES.ERROR,
  model_error: EXIT_CODES.ERROR,
  inference_failed: EXIT_CODES.ERROR,
  output_changed: EXIT_CODES.ERROR,
  error: EXIT_CODES.ERROR,
});

export class ToolError extends Error {
  constructor(
    message,
    {
      code = "error",
      exitCode = CODES[code] ?? EXIT_CODES.ERROR,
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
  new ToolError(message, { code: "invalid_input", hint, details });

// Batch receipts use this label even if the wording of the fix changes.
export const corruptInput = (message, hint) => inputError(message, hint, { reason: "corrupt_input" });

export const networkError = (message, hint, details) =>
  new ToolError(message, { code: "network_error", hint, details });

export const unsupportedError = (message, hint, details) =>
  new ToolError(message, { code: "unsupported", hint, details });

export function batchStorageHint(code) {
  if (code === "ENOSPC" || code === "EDQUOT") return "Free up space on the output drive, then run the same batch again.";
  if (["EACCES", "EPERM", "EROFS"].includes(code)) return "Check file and folder permissions, then run the same batch again.";
  if (code === "EIO") return "Check that the drive is working, then run the same batch again.";
}

// Some files of a batch are left. The CLI and MCP replies carry it beside the counts.
// Partial success (at least one file done) exits 5. Nothing done exits 1.
export const batchError = ({ total, failed, succeeded = 0, manifestPath, firstFailure }) => {
  const noneDone = failed > 0 && succeeded === 0;
  const correction = batchStorageHint(firstFailure?.code) ?? "Fix the failed inputs or output conflicts, then run the same batch again.";
  return new ToolError(failed > 0 ? `${failed} of ${total} files failed.` : "The batch did not finish.", {
    code: noneDone ? "batch_failed" : "batch_incomplete",
    hint: `Check ${manifestPath} for details. ${correction}`,
  });
};

export function batchExitCode({ failed = 0, succeeded = 0, pending = 0 } = {}) {
  if (failed === 0 && pending === 0) return EXIT_CODES.OK;
  return batchError({ total: succeeded + failed + pending, failed, succeeded }).exitCode;
}

// The video tools run built files inside Chrome. npm ships them, and a checkout builds its own.
export const IN_CHECKOUT = !import.meta.url.includes("/node_modules/");
export const missingRuntime = (name, file) =>
  Object.assign(new ToolError(`The ${name} is missing a file: ${file}`, {
    code: "runtime_missing",
    hint: IN_CHECKOUT ? "Run `npm run build:video-cli`." : "Reinstall the tooldrawer package.",
  }), { errCode: "module_load_failed" });

const DISK_FULL = new Set(["ENOSPC", "EDQUOT"]);
const SPACE_HINT = "Free up space or choose another drive, then try again.";

export function serializeError(err) {
  if (err instanceof ToolError) {
    const error = {
      code: err.code || "error",
      message: err.message || "Unknown error",
      hint: err.hint ?? (DISK_FULL.has(err.code) ? SPACE_HINT : null),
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
    // The system's own words for a full drive help nobody. The code stays for agents.
    const full = DISK_FULL.has(code);
    const message = full ? "There is not enough space to save this file." : err.message ? String(err.message) : String(err);
    const hint = typeof err.hint === "string" ? err.hint : full ? SPACE_HINT : null;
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
