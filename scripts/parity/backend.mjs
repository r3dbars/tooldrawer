// Which backend finished the package's Image Upscaler save. The GPU and the CPU round a few
// pixels differently, so each has its own exact reference. What a computer supports does not say
// what ran: a route can fail part way and hand the photo to the next one.
//
// runPackage preloads this file into the command and the local MCP server with NODE_OPTIONS. The
// server's job process inherits it. It only watches, and nothing is added to the tool's own result.
import { writeFileSync } from "node:fs";

export const recordBackend = (env, file) => ({ ...env, PARITY_BACKEND: file,
  NODE_OPTIONS: `${env.NODE_OPTIONS ?? ""} --import=${import.meta.url}`.trim() });

// Lists every session in the order it was asked for, and calls save after each change.
export function watchSessions(InferenceSession, save) {
  const create = InferenceSession.create, sessions = [];
  InferenceSession.create = async function (model, options) {
    const names = (options?.executionProviders ?? []).map(p => p?.name ?? p);
    const entry = { route: names.length === 1 ? names[0] : null, created: false, runs: 0, failed: false };
    const note = change => { Object.assign(entry, change); save(sessions); };
    sessions.push(entry);
    save(sessions);
    try {
      const session = await create.apply(this, arguments), run = session.run;
      session.run = async function (...args) {
        try {
          const answer = await run.apply(this, args);
          note({ runs: entry.runs + 1 });
          return answer;
        } catch (error) { note({ failed: true }); throw error; }
      };
      note({ created: true });
      return session;
    } catch (error) { note({ failed: true }); throw error; }
  };
  return () => { InferenceSession.create = create; };
}

// A record as watchSessions writes it, and nothing else.
const session = s => s !== null && typeof s === "object" && Object.keys(s).sort().join() === "created,failed,route,runs" &&
  typeof s.route === "string" && typeof s.created === "boolean" && typeof s.failed === "boolean" &&
  Number.isSafeInteger(s.runs) && s.runs >= 0 && (s.created || !s.runs);

// The package opens the next route only after giving up on the one before, so a saved picture came
// from the last session asked for. Anything unclear is undefined, which no reference matches.
export function finishedBackend(sessions) {
  if (!Array.isArray(sessions) || !sessions.every(session)) return;
  const last = sessions.at(-1);
  if (last?.runs && !last.failed) return last.route;
}

if (process.env.PARITY_BACKEND) {
  // The package's own import, so its native library still loads the way it needs to.
  const { default: ort } = await import("../../packages/tooldrawer/src/core/ort.mjs");
  watchSessions(ort.InferenceSession, sessions => writeFileSync(process.env.PARITY_BACKEND, JSON.stringify(sessions)));
}
