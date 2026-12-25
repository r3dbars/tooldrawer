// A hold stops the trial even if the marker is unreadable or the intake is opened through a link.
import { lstatSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export function rightsHoldPath(intakePath) {
  for (const path of new Set([resolve(intakePath), realpathSync(intakePath)])) {
    const marker = join(dirname(path), "rights-hold.json");
    if (lstatSync(marker, { throwIfNoEntry: false })) return marker;
  }
  return null;
}

export function assertNoRightsHold(intakePath) {
  if (rightsHoldPath(intakePath)) throw Error("Rights hold file present in trial directory");
}
