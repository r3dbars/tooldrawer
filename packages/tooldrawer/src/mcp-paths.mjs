import { z } from "zod";

// Trimming a file or folder name can select a different sibling.
export const LOCAL_PATH = z.string().min(1).refine(value => /\S/.test(value), "Provide a nonblank path.");

// Reject ambiguous names before starting the worker. Pass the original
// spelling to the shared file writer, including any leading spaces.
export const OUTPUT_FILE = LOCAL_PATH
  .refine(value => !/\s$/.test(value), "Choose an output filename without trailing whitespace.");
