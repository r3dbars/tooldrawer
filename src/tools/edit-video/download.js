// Downloads one pinned model file and checks it against its hashes on the way in.
// Delegates to the shared block-verifying, Range-resuming downloader in origin-assets.js.
import { downloadVerifiedAsset, fault } from "../origin-assets.js";

export { fault };

// The largest file is over 400 MB, so a new try continues after the last block
// that passed its check. Each new block earns the full set of tries again.
export function download(urlOrTargets, file, signal, report, keep) {
  return downloadVerifiedAsset(urlOrTargets, file, signal, report, { allowDownload: true, stalledMs: 12_000, checkOffline: false, retryBusy: false, keep });
}
