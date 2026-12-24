// A panel ticket as the Worker signs it (src/worker/panel-ticket.js) and the card
// sends it back (src/ui/metrics.js):
//   <time>.<id>.[<client>.[audit.[parts.|early.][qa-<run>.]]]<signature>
// Chat apps can keep a card for weeks, so the shape allows any short client label
// and only the Worker compares it with the list in client.js.
import { QA_RUN_RE } from "./qa-run.js";

export const TICKET_LIFETIME_MS = 30 * 60 * 1000;
const run = QA_RUN_RE.source.slice(1, -1);
export const TICKET_RE = new RegExp(
  `^\\d{13}\\.[a-f0-9-]{36}\\.(?:[a-z0-9]{2,16}\\.(?:audit\\.(?:(?:parts|early)\\.)?(?:qa-${run}\\.)?)?)?[A-Za-z0-9+/]{43}=$`);
