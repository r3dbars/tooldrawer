// Synthesized fixtures kept for the rest of one bench:models run, so tasks that share a
// recording build it once. The benchmark page reads and writes them through the virtual origin.
// Cleared when a run starts; never committed (dist/ is ignored).
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";

export const clearFixtureCache = (dir) => rm(dir + "/fixture-cache", { recursive: true, force: true });

export async function fixtureCache(route, dir, path) {
  const file = dir + "/" + path;
  if (route.request().method() === "POST") {
    await mkdir(dir + "/fixture-cache", { recursive: true });
    await writeFile(file, route.request().postDataBuffer());
    return route.fulfill({ status: 204, body: "" });
  }
  return existsSync(file) ? route.fulfill({ path: file }) : route.fulfill({ status: 404, body: "" });
}
