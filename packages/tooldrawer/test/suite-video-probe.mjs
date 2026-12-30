// These sequential stdio cases ask the same installed Chrome about the same
// encoders. Keep only a positive verdict for this suite, never a browser.
export function suiteVideoProbe(check) {
  let ready;
  return async () => {
    if (ready) return ready;
    const support = await check();
    if (support.chrome === "ready") ready = support;
    return support;
  };
}
