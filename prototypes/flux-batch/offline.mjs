// Only pass trusted application assets from the same local build. Never accept
// scripts or model pins from queue items. No network fallback on cache misses.
export function offlineSource({ engine, kernels, manifest, shapes }) {
  for (const asset of [engine, kernels, manifest, shapes])
    if (typeof asset !== "string" || !asset.trim()) throw Error("Missing local engine asset");
  if (JSON.parse(manifest).revision !== revision || !JSON.parse(shapes))
    throw Error("Reload the matching local engine assets");
  return `
    (() => {
      const files = new Map([
        [self.location.origin + "/flux/manifest.json", ${JSON.stringify(manifest)}],
        [self.location.origin + "/flux/shapes.json", ${JSON.stringify(shapes)}]
      ]);
      self.fetch = async url => {
        if (!files.has(url)) throw Error("Offline");
        return new Response(files.get(url));
      };
      self.importScripts = () => { throw Error("Offline"); };
    })();
    ${kernels}
    ${engine}
  `;
}

export const revision = "e7b7dc27f91deacad38e78976d1f2b499d76a294";

export function offlineWorkers(assets) {
  const script = new Blob([offlineSource(assets)], { type: "text/javascript" });
  return () => {
    const url = URL.createObjectURL(script);
    try {
      return new Worker(url);
    } finally {
      URL.revokeObjectURL(url);
    }
  };
}
