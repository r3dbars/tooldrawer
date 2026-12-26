// 0 when a call may go on, 429 when its sender is over the limit. A limiter that fails is our
// fault and not the sender's, so that is a 503, which worker.fetch reports once.
//
// Keys come from Cloudflare's CF-Connecting-IP, never X-Forwarded-For. A missing
// limiter is local/dev (fail-open). A thrown limiter is fail-closed (503).
export const RATE_LIMIT_RETRY_AFTER_SEC = 60;
const MAX_KEY_LENGTH = 256;

function isIpv4(ip) {
  const parts = ip.split(".");
  if (parts.length !== 4) return false;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return false;
    if (part.length > 1 && part.charCodeAt(0) === 48) return false;
    if (Number(part) > 255) return false;
  }
  return true;
}

function isIpv6(ip) {
  if ((ip.match(/::/g) || []).length > 1) return false;
  const v4 = ip.includes(".") ? ip.slice(ip.lastIndexOf(":") + 1) : "";
  const head = v4 ? ip.slice(0, ip.length - v4.length - 1) : ip;
  if (v4 && !isIpv4(v4)) return false;
  if (!head) return true;
  const groups = head.split(":");
  if (groups.length > 8) return false;
  for (const group of groups) {
    if (group && !/^[0-9A-Fa-f]{1,4}$/.test(group)) return false;
  }
  return head.includes(":") || head.includes("::") || Boolean(v4);
}

// One connecting address, or "local" when the header is missing or not an IP.
// Garbage and injected separators share that bucket instead of minting new keys.
export function connectingIp(request) {
  const ip = request.headers.get("CF-Connecting-IP");
  if (typeof ip !== "string" || ip.length < 2 || ip.length > 45) return "local";
  if (ip.includes(".") && !ip.includes(":")) return isIpv4(ip) ? ip : "local";
  if (!ip.includes(":")) return "local";
  return /^[0-9A-Fa-f:.]+$/.test(ip) && isIpv6(ip) ? ip : "local";
}

export function limitHeaders(status, headers = {}) {
  if (status !== 429) return headers;
  if (headers instanceof Headers) {
    headers.set("Retry-After", String(RATE_LIMIT_RETRY_AFTER_SEC));
    return headers;
  }
  return { ...headers, "Retry-After": String(RATE_LIMIT_RETRY_AFTER_SEC) };
}

export async function limited(limiter, key) {
  if (!limiter) return 0;
  const safe = typeof key === "string" && key && key.length <= MAX_KEY_LENGTH ? key : "invalid";
  try {
    return (await limiter.limit({ key: safe }))?.success === true ? 0 : 429;
  } catch {
    return 503;
  }
}
