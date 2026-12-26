// A short-lived permission to submit bounded panel diagnostics. This proves
// issuance only. Neither a client name nor a ticket authenticates a person.
import { CLIENTS } from "../telemetry/client.js";
import { validQaRun } from "../telemetry/qa-run.js";
import { TICKET_LIFETIME_MS, TICKET_RE } from "../telemetry/ticket-shape.js";

const utf8 = new TextEncoder();
// Allow brief clock skew across edge isolates/PoPs (e.g. tools/call issued on
// one PoP and panel-events verified milliseconds later on another or after deploy).
const clockSkew = 60 * 1000;
const HMAC_BYTES = 32;
const KEY_CACHE_MAX = 8;
const importedKeys = new Map();

async function keyFor(secret) {
  const hit = importedKeys.get(secret);
  if (hit) return hit;
  const key = await crypto.subtle.importKey("raw", utf8.encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  if (importedKeys.size >= KEY_CACHE_MAX && !importedKeys.has(secret)) {
    importedKeys.delete(importedKeys.keys().next().value);
  }
  importedKeys.set(secret, key);
  return key;
}

function bytesToB64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function decodeSignature(signature) {
  try {
    const bytes = Uint8Array.from(atob(signature), c => c.charCodeAt(0));
    return bytes.byteLength === HMAC_BYTES ? bytes : null;
  } catch {
    return null;
  }
}

const message = value => utf8.encode("tooldrawer:panel-events:v1:" + value);

// The optional family describes the MCP caller. It can differ from the app
// displaying the card. Older tickets carry no family and expire normally.
// An audit ticket may also carry the QA run that asked for it (src/telemetry/qa-run.js),
// signed with the rest, so card reports join that run even without request headers.
export async function issueTicket(secret, now = Date.now(), family, {audit = false, parts = false, early = false, run} = {}) {
  if (!secret) return;
  const caller = CLIENTS.includes(family) ? family : audit ? "other" : "";
  const probe = audit ? (early ? ".audit.early" : parts ? ".audit.parts" : ".audit") + (validQaRun(run) ? ".qa-" + run : "") : "";
  const value = now + "." + crypto.randomUUID() + (caller ? "." + caller : "") + probe;
  const sig = await crypto.subtle.sign("HMAC", await keyFor(secret), message(value));
  return value + "." + bytesToB64(new Uint8Array(sig));
}

export async function verifyTicket(secret, ticket, now = Date.now()) {
  if (!secret || typeof ticket !== "string" || !TICKET_RE.test(ticket)) return false;
  const fields = ticket.split(".");
  const signature = fields.pop();
  const payload = fields.join(".");
  const [time, , family] = fields;
  const issued = Number(time);
  if (!Number.isSafeInteger(issued)) return false;
  if (issued > now + clockSkew || now - issued >= TICKET_LIFETIME_MS) return false;
  const sigBytes = decodeSignature(signature);
  if (!sigBytes) return false;
  let verified = false;
  try {
    verified = await crypto.subtle.verify("HMAC", await keyFor(secret), sigBytes, message(payload));
  } catch {
    return false;
  }
  if (!verified) return false;
  if (family && !CLIENTS.includes(family)) return false;
  if (fields[3] !== "audit") return {family};
  const run = fields.at(-1).startsWith("qa-") ? fields.at(-1).slice(3) : undefined;
  return validQaRun(run) ? {family, audit:true, qa_run:run} : {family, audit:true};
}
