// The MCP Apps client asks zod never to generate code, but it does so in the
// App constructor, after the SDK has already built its schemas. Set the same
// option first, so zod skips its eval probe (a reported CSP violation in
// strict hosts) and validates each host message without compiling a parser.
import { config } from "zod/v4/core";

config({ jitless: true });
