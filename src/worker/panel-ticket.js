// A short-lived permission to submit bounded panel diagnostics. This proves
// issuance only. Neither a client name nor a ticket authenticates a person.
const utf8 = new TextEncoder();
const lifetime = 30 * 60 * 1000;
const keyFor = secret => crypto.subtle.importKey("raw", utf8.encode(secret),
  { name:"HMAC", hash:"SHA-256" }, false, ["sign", "verify"]);
const message = value => utf8.encode("tooldrawer:panel-events:v1:" + value);

export async function issueTicket(secret, now = Date.now()) {
  if (!secret) return;
  const value = now + "." + crypto.randomUUID();
  const sig = await crypto.subtle.sign("HMAC", await keyFor(secret), message(value));
  return value + "." + btoa(String.fromCharCode(...new Uint8Array(sig)));
}

export async function validTicket(secret, ticket, now = Date.now()) {
  if (!secret || typeof ticket !== "string" ||
      !/^\d{13}\.[a-f0-9-]{36}\.[A-Za-z0-9+/]{43}=$/.test(ticket)) return false;
  const [time, nonce, signature] = ticket.split(".");
  if (time > now || now - time >= lifetime) return false;
  return crypto.subtle.verify("HMAC", await keyFor(secret),
    Uint8Array.from(atob(signature), c => c.charCodeAt(0)), message(time + "." + nonce));
}
