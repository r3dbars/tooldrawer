// A synthesized fixture built once per bench:models run (scripts/bench/fixture-cache.mjs):
// Float32 samples and a JSON reference in one file under dist/, never in Git.
export async function cached(key, build) {
  const url = "/fixture-cache/" + key + ".bin";
  const res = await fetch(url);
  if (res.ok) {
    const buf = await res.arrayBuffer(), n = new Uint32Array(buf, 0, 1)[0];
    const reference = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n)));
    return { reference, pcm: new Float32Array(buf.slice(4 + n + ((4 - (n % 4)) % 4))) };
  }
  const { pcm, reference } = await build();
  const json = new TextEncoder().encode(JSON.stringify(reference)), pad = (4 - (json.length % 4)) % 4;
  const body = new Uint8Array(4 + json.length + pad + pcm.byteLength);
  new DataView(body.buffer).setUint32(0, json.length, true);
  body.set(json, 4);
  body.set(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), 4 + json.length + pad);
  await fetch(url, { method: "POST", body });
  return { pcm, reference };
}
