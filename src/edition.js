// Public directory builds use the same list at the protocol and UI boundaries.
// Selection depends on the endpoint, never on a client-supplied User-Agent.
// Anthropic's directory policy (§4B) excludes software that uses AI models to
// generate audio, video or images, and image-editing models, so this list is
// shorter than hosted /mcp. See docs/connector-submission.md#claude before adding an id.
export const directoryIds = ["transcribe"];
export const directoryBuild = typeof __DIRECTORY_BUILD__ === "boolean"
  ? __DIRECTORY_BUILD__
  : typeof __SITE_BUILD__ === "undefined" && !!globalThis.__TD_DIR__;
export const inEdition = id => !directoryBuild || directoryIds.includes(id);
// Each hosted server lists at most this many tools by name. find_tool and open_tool reach the rest.
export const MAX_DIRECT_LIST_TOOLS = 11;
