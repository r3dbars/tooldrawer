// 0 when a call may go on, 429 when its sender is over the limit. A limiter that fails is our
// fault and not the sender's, so that is a 503, which worker.fetch reports once.
export async function limited(limiter, key) {
  if (!limiter) return 0;
  try {
    return (await limiter.limit({ key })).success ? 0 : 429;
  } catch {
    return 503;
  }
}
