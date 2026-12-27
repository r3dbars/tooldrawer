// Instrument an in-memory copy only. No page hooks, storage or network access.
export function profileWorker(source, { enabled = false } = {}) {
  if (enabled !== true) return source;
  if (source.includes("flux-profile-v1")) throw Error("Already profiled");
  function replace(anchor, code) {
    const index = source.indexOf(anchor);
    if (index < 0 || index !== source.lastIndexOf(anchor))
      throw Error("Unexpected FLUX worker structure");
    source = source.replace(anchor, () => code);
  }

  const tokens = "const [tokens, valid] = encode(input);";
  replace(tokens, `const profileStart = performance.now();
  const timings = { reused, stepsMs: [], checksMs: [] };
  ${tokens}`);
  replace("await flush(prompt);", `await flush(prompt);
    timings.textMs = performance.now() - profileStart;`);
  const seed = "let seed = crypto.getRandomValues";
  replace(seed, `const transformerStart = performance.now();
    ${seed}`);
  const step = "let v = await flux(z, prompt, sigmas[i]);";
  replace(step, `const stepStart = performance.now();
      ${step}`);
  replace("let ar = await read(z);", `const checkStart = performance.now();
      timings.stepsMs.push(checkStart - stepStart);
      let ar = await read(z);
      timings.checksMs.push(performance.now() - checkStart);`);
  replace("return draw(z);", `timings.transformerMs = performance.now() - transformerStart;
    return draw(z);`);

  // Normally read() submits the decoder tail together with the copy.
  replace("let x = await read(await decode(z));", `const decoderStart = performance.now();
    const rgb = await decode(z);
    await flush(rgb);
    const readStart = performance.now();
    timings.decoderMs = readStart - decoderStart;
    let x = await read(rgb);
    timings.readbackMs = performance.now() - readStart;`);
  const success = "const blob = await main();\n    if (session.error) throw session.error;";
  replace(success, `${success}
    timings.totalMs = performance.now() - profileStart;
    console.debug("flux-profile-v1 " + JSON.stringify(timings));`);
  return source;
}
