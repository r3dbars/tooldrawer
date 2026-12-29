// Resolves once a picture can be drawn. A browser that is busy decoding several pictures at once sometimes gives up on one of them,
// and the same call works a moment later, so it gets a second try.
export const decoded = img => img.decode().catch(() => img.decode());
