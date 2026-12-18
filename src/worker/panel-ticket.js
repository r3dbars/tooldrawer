// A short-lived permission to submit bounded panel diagnostics. This proves
// issuance only. Neither a client name nor a ticket authenticates a person.
const utf8 = new TextEncoder();
const lifetime = 30 * 60 * 1000;
// Allow brief clock skew across edge isolates/PoPs (e.g. tools/call issued on
// one PoP and panel-events verified milliseconds later on another or after deploy).
const clockSkew = 60 * 1000;
const keyFor = secret => crypto.subtle.importKey("raw", utf8.encode(secret),
  { name:"HMAC", hash:"SHA-256" }, false, ["sign", "verify"]);
const message = value => utf8.encode("tooldrawer:panel-events:v1:" + value);

// The optional family describes the MCP caller. It can differ from the app
// displaying the card. Older tickets carry no family and expire normally.
const familyName = /^(?:claude|openai|grok|cursor|codex|t3|other)$/;
export async function issueTicket(secret, now = Date.now(), family, {audit = false, parts = false} = {}) {
  if (!secret) return;
  const caller = familyName.test(family) ? family : audit ? "other" : "";
  const probe = audit ? (parts ? ".audit.parts" : ".audit") : "";
  const value = now + "." + crypto.randomUUID() + (caller ? "." + caller : "") + probe;
  const sig = await crypto.subtle.sign("HMAC", await keyFor(secret), message(value));
  return value + "." + btoa(String.fromCharCode(...new Uint8Array(sig)));
}

export async function verifyTicket(secret, ticket, now = Date.now()) {
  if (!secret || typeof ticket !== "string" ||
      !/^\d{13}\.[a-f0-9-]{36}\.(?:[a-z0-9]{2,6}\.(?:audit\.(?:parts\.)?)?)?[A-Za-z0-9+/]{43}=$/.test(ticket)) return false;
  const fields = ticket.split(".");
  const signature = fields.pop();
  const [time, , family] = fields;
  const issued = Number(time);
  if (family && !familyName.test(family)) return false;
  if (issued > now + clockSkew || now - issued >= lifetime) return false;
  const verified = await crypto.subtle.verify("HMAC", await keyFor(secret),
    Uint8Array.from(atob(signature), c => c.charCodeAt(0)), message(fields.join(".")));
  return verified && (fields[3] === "audit" ? {family, audit:true} : {family});
}
