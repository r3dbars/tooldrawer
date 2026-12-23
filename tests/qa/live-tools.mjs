import { expect } from "@playwright/test";
import { TOOL_REGISTRY } from "../../src/tools/registry.js";
import { TOOLS_CATALOG } from "../../src/worker/catalog.js";

export const liveTools = TOOLS_CATALOG.filter(tool => tool.status === "live");

export function expectLiveRoutes() {
  const routes = tools => tools.map(({ id, path }) => [id, path]).sort(([a], [b]) => a.localeCompare(b));
  expect(liveTools.map(tool => tool.id).sort()).toEqual(["add-captions", "clean-audio", "cutout", "edit-video", "find-moments", "identify-speakers", "reframe-video", "remove-music", "transcribe", "upscale", "voice"]);
  expect(routes(liveTools)).toEqual(routes(TOOL_REGISTRY));
  expect(new Set(liveTools.map(tool => tool.path)).size).toBe(liveTools.length);
}
