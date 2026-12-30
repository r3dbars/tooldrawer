// Transcript files dropped on a finished timeline.
// No default exports.
import { TRANSCRIPT_TYPES, isTranscriptFile } from "./player.js";

/** Keeps .json, .srt and .vtt drops from studio.js, which would replace the result. `take` gets the files. */
export function takeTranscriptDrops(root, take) {
  const isTranscriptDrag = (e) => {
    const files = e.dataTransfer?.files;
    if (files?.length) return Array.from(files).every(isTranscriptFile);
    const items = e.dataTransfer?.items;
    if (!items?.length) return false;
    const fileItems = Array.from(items).filter((item) => item.kind === "file");
    if (!fileItems.length) return false;
    return fileItems.every((item) => {
      const t = String(item.type || "").toLowerCase();
      return t === "" || TRANSCRIPT_TYPES.has(t);
    });
  };

  root.addEventListener("dragover", (e) => {
    if (!isTranscriptDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    root.classList.add("is-drop-transcript");
  });
  root.addEventListener("dragleave", (e) => {
    if (e.relatedTarget && root.contains(e.relatedTarget)) return;
    root.classList.remove("is-drop-transcript");
  });
  root.addEventListener("drop", (e) => {
    root.classList.remove("is-drop-transcript");
    const dropped = Array.from(e.dataTransfer?.files || []);
    if (!dropped.length || !dropped.every(isTranscriptFile)) return;
    e.preventDefault();
    e.stopPropagation();
    take(dropped);
  });
}
