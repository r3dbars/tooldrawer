// Public directory builds use the same list at the protocol and UI boundaries.
// Selection depends on the endpoint, never on a client-supplied User-Agent.
// Anthropic's directory policy (§4B) excludes software that uses AI models to
// generate audio or edit images, so this list is shorter than hosted /mcp.
// See docs/connector-submission.md#claude before adding an id.
export const directoryIds = ["transcribe"];
export const directoryBuild = typeof __DIRECTORY_BUILD__ !== "undefined" && __DIRECTORY_BUILD__;
export const inEdition = id => !directoryBuild || directoryIds.includes(id);

// Hosted /mcp serves the same five tools as the website.
export const hostedMcpOmits = [];
