import { largePlan, largeKernels } from "./kernels.mjs";

// Offline composition only. Accept trusted local source for a synchronous
// function att(q,k,v,n,h,dim=128,causal=false) in generate's lexical scope.
// Refuse a changed baseline instead of silently applying a partial patch.
export function buildLargeWorker(engine, tiledAttention) {
  if (
    !/^function att\s*\(/.test(tiledAttention) ||
    engine.includes(tiledAttention)
  )
    throw Error("Supply a separate tiled attention function");
  function replace(from, to) {
    const i = engine.indexOf(from);
    if (i < 0 || i !== engine.lastIndexOf(from))
      throw Error("Unexpected worker: " + from);
    engine = engine.slice(0, i) + to + engine.slice(i + from.length);
  }
  function span(start, end, to) {
    const i = engine.indexOf(start),
      j = engine.indexOf(end, i);
    if (i < 0 || j < 0) throw Error("Unexpected worker: " + start);
    replace(engine.slice(i, j), to);
  }
  replace(
    "prepare({ action, prompt, size })",
    "prepare({ action, prompt, size, width, height })",
  );
  span(
    "  // Largest FP32",
    "  const { quota",
    `  const plan = largePlan({width, height, size}, a.limits);
`,
  );
  replace(
    "generate(prompt, files, a, side, limit)",
    "generate(prompt, files, a, plan)",
  );
  span(
    "async function generate(input",
    "    T = 512,",
    `async function generate(input, files, a, {width, height, gridWidth, gridHeight, limit}) {
  const G = gridWidth,
    N = gridWidth * gridHeight,
`,
  );
  replace("new OffscreenCanvas(S, S)", "new OffscreenCanvas(width, height)");
  replace("createImageData(S, S)", "createImageData(width, height)");
  replace("i < S * S", "i < width * height");
  replace(
    "blob, size:S",
    "blob, width, height, size:width === height ? width : undefined",
  );

  // The limit covers individual bindings. Separately cap the sum of live
  // engine buffers, including resident weights. No browser exposes free VRAM.
  replace(
    "  function buf(n, arr) {",
    `  function checkAllocation(n) {
    if (!Number.isSafeInteger(n) || n <= 0 || n > limit)
      throw RangeError("Experimental storage binding limit");
    let bytes = Math.ceil(n / 4) * 4;
    for (const item of temps) bytes += item.size;
    for (const item of weights.values()) bytes += item.size;
    if (bytes > 12 * 1024 ** 3) throw RangeError("Experimental live buffer limit");
  }
  function buf(n, arr) {
    checkAllocation(n);`,
  );
  replace(
    "    let o = d.createBuffer",
    "    checkAllocation(b.size);\n    let o = d.createBuffer",
  );
  replace(
    "    let code =",
    `    if (fail) throw fail;
    if (![x,y,z].every(k => Number.isInteger(k) && k > 0 && k <= d.limits.maxComputeWorkgroupsPerDimension))
      throw RangeError("Experimental workgroup limit");
    let code =`,
  );
  replace(
    "  function cut(",
    `  const large = largeKernels({
    buf, copy: (...args) => enc.copyBufferToBuffer(...args),
    dispatch, W, bf, op, mm, cut, flush, swiglu, join, add: (a,b) => add(a,b), meta,
  });
  function cut(`,
  );

  // Slice BF16 output rows by shifting only the weight index. Keep the local
  // output stride and guard padded rows/columns before any storage access.
  span(
    "  function mm(A,",
    "      R = C * K * K,",
    `  function mm(A, name, M, convWidth = 0, first = 0, count) {
    const [total, C, K = 1] = meta[name + ".weight"][0],
      O = count ?? total,
`,
  );
  replace(
    "    const read = K == 1",
    `    if (first < 0 || O <= 0 || first + O > total || R % 16 ||
        (K !== 1 && (K !== 3 || !convWidth || M % convWidth)) ||
        (first && weights.has(name + ".bias")) || A.size !== M * C * 4)
      throw RangeError("Experimental matrix dimensions");
    const read = K == 1`,
  );
  replace(
    "let x=row%${conv}u+k%3u-1u;let y=row/${conv}u+(k/3u)%3u-1u;if(x>=${conv}u||y>=${conv}u){return 0.;}return a[(y*${conv}u+x)",
    "let x=row%${convWidth}u+k%3u-1u;let y=row/${convWidth}u+(k/3u)%3u-1u;if(x>=${convWidth}u||y>=${M / convWidth}u){return 0.;}return a[(y*${convWidth}u+x)",
  );
  replace(
    "ta[j]=select(0.,${read},row<M);let ix=col*R+k;tb[j]=select(0.,bf(b[ix/2u],ix),col<O);",
    "ta[j]=0.;tb[j]=0.;if(row<M){ta[j]=${read};}if(col<O){let ix=(col+${first}u)*R+k;tb[j]=bf(b[ix/2u],ix);}",
  );
  span("  function att(", "  function columns(", tiledAttention + "\n");
  span("  function columns(", "  function join(", "");
  replace("select(b[r*${v}u+j-${u}u],a[r*${u}u+j],j<${u}u)", "value");
  replace(
    "let r=i/${u + v}u;let j=i%${u + v}u;",
    "let r=i/${u + v}u;let j=i%${u + v}u;var value=0.;if(j<${u}u){value=a[r*${u}u+j];}else{value=b[r*${v}u+j-${u}u];}",
  );

  span(
    '      let y = att(both("q")',
    "      await flush(z, prompt, mi",
    `      const common = [z, prompt, mi, mt, ms, fin];
      const q = both("q"), k = both("k"), v = both("v");
      await flush(...common, img, txt, q, k, v);
      const y = att(q, k, v, L, 24);
      await flush(...common, img, txt, y);
      async function FF(x, m, o, n, h, f, keep) {
        x = gated(x, mm(cut(y, o, n * D), r + h, n), m, D * 2);
        const out = await large.project(norm(x, D, null, m, D * 3),
          p + f + ".linear_in", p + f + ".linear_out", null, [...common, x, ...keep]);
        return gated(x, out, m, D * 5);
      }
      txt = await FF(txt, mt, 0, T, "to_add_out", "ff_context", [img, y]);
      img = await FF(img, mi, T * D, N, "to_out.0", "ff", [txt]);
`,
  );
  span(
    "        v = mm(norm(x, D, null, ms)",
    "      await flush(z, prompt, ms",
    `        input = norm(x, D, null, ms),
        name = p + "to_qkv_mlp_proj";
      const Q = (j, k) => rope(norm(large.qkv(input, name, L, j), 128, p + "norm_" + k), 24);
      const q = Q(0, "q"), k = Q(1, "k"), v = large.qkv(input, name, L, 2);
      const keep = [z, prompt, ms, fin, x];
      await flush(...keep, input, q, k, v);
      const y = att(q, k, v, L, 24);
      await flush(...keep, input, y);
      x = gated(x, await large.project(input, name, p + "to_out", y, keep), ms, D * 2);
`,
  );
  replace("mm(x, name, size * size, size)", "mm(x, name, 4 * N, size)");
  replace("          size * size,", "          4 * N,");
  span(
    "    for (let i = 0; i < 4; i++) {\n      let u",
    "  async function draw(",
    `    return large.upBlocks(x, size, 2 * gridHeight);
  }
`,
  );
  return [largePlan, largeKernels, engine].join("\n");
}
