// Bind the kernels to this job only. Never retain a prompt or a command encoder.
self.fluxKernels = function ({meta, weights, buf, dispatch, W, bf, op, valid}) {
  function mm(A, name, M, convWidth = 0, stride = 1) {
    const [O, C, K = 1] = meta[name + ".weight"][0],
      R = C * K * K,
      Y = buf(M * O * 4),
      inputs = [A, W(name + ".weight"), Y];
    // Use new Worker(url, { name: "mm-baseline" }) for 32x32 A/B runs.
    if (
      !convWidth &&
      K === 1 &&
      M % 64 === 0 &&
      O % 64 === 0 &&
      R % 16 === 0 &&
      self.name !== "mm-baseline"
    ) {
      // Only R and O enter the tiled shader. Reuse the source per job,
      // leaving the grid, buffers and optional bias specific to each call.
      const key = R + ":" + O;
      let body = tiledBodies.get(key);
      if (!body) {
        // One 64x64 output tile per workgroup. Transpose both inputs into
        // K-major vec4s, padding each shared row by one vector. Each lane
        // accumulates eight rows by four columns in the original K order.
        const rows = [0, 1, 2, 3, 32, 33, 34, 35];
        body = `
const R=${R}u; const O=${O}u;
var<workgroup> ta:array<vec4f,272>;
var<workgroup> tb:array<vec4f,272>;
fn loadRows(i:u32)->vec4f {
  return vec4f(a[i],a[i+R],a[i+2u*R],a[i+3u*R]);
}
@compute @workgroup_size(16,8) fn main(@builtin(local_invocation_id) l:vec3u,
    @builtin(workgroup_id) g:vec3u, @builtin(local_invocation_index) id:u32) {
  let m=g.y*64u+l.y*4u;
  let n=g.x*64u+l.x*4u;
  let col=g.x*64u+(id/8u)*4u;
  let pair=id%8u;
  ${rows.map((_, i) => `var r${i}=vec4f(0.);`).join("\n  ")}
  for(var t=0u;t<R;t+=16u) {
    let ai=m*R+t+l.x;
    ta[l.x*17u+l.y]=loadRows(ai);
    ta[l.x*17u+l.y+8u]=loadRows(ai+32u*R);
    let bi=(col*R+t)/2u+pair;
    let bits=vec4u(b[bi],b[bi+R/2u],b[bi+R],b[bi+3u*R/2u]);
    let dest=pair*34u+id/8u;
    tb[dest]=bitcast<vec4f>(bits<<vec4u(16u));
    tb[dest+17u]=bitcast<vec4f>(bits&vec4u(0xffff0000u));
    workgroupBarrier();
    for(var j=0u;j<16u;j++) {
      let lo=ta[j*17u+l.y];
      let hi=ta[j*17u+l.y+8u];
      let v=tb[j*17u+l.x];
      r0+=lo.x*v; r1+=lo.y*v; r2+=lo.z*v; r3+=lo.w*v;
      r4+=hi.x*v; r5+=hi.y*v; r6+=hi.z*v; r7+=hi.w*v;
    }
    workgroupBarrier();
  }
  ${rows.map((offset, i) => `{
    let outIndex=(m+${offset}u)*O+n;
    c[outIndex]=r${i}.x; c[outIndex+1u]=r${i}.y;
    c[outIndex+2u]=r${i}.z; c[outIndex+3u]=r${i}.w;
  }`).join("\n  ")}
}`;
        tiledBodies.set(key, body);
      }
      dispatch(inputs, body, O / 64, M / 64);
    } else {
      // Convolutions use output dimensions. Stride two samples from the
      // top left of a 2x input with a single padded row and column at the end.
      const direct = K === 1 && stride === 1;
      const read = direct ? "a[row*R+k]" : "readA(row,k)";
      const pad = stride === 2 ? 0 : Math.floor(K / 2);
      // Keep the original loads for complete tiles. select() evaluates
      // both inputs, so a partial tile needs actual bounds checks.
      const stage = M % 32 === 0 && O % 32 === 0 && R % 16 === 0
        ? `ta[j]=select(0.,${read},row<M);let ix=col*R+k;tb[j]=select(0.,bf(b[ix/2u],ix),col<O);`
        : `ta[j]=0.; tb[j]=0.;
if(row<M && k<R){ta[j]=${read};}
if(col<O && k<R){let ix=col*R+k;tb[j]=bf(b[ix/2u],ix);}`;
      dispatch(
        inputs,
        `
const M=${M}u; const R=${R}u; const O=${O}u;
${direct ? "" : `fn readA(row:u32,k:u32)->f32 {
  let x=(row%${convWidth}u)*${stride}u+k%${K}u-${pad}u;
  let y=(row/${convWidth}u)*${stride}u+(k/${K}u)%${K}u-${pad}u;
  if(x>=${convWidth * stride}u || y>=${(M / convWidth) * stride}u){return 0.;}
  return a[(y*${convWidth * stride}u+x)*${C}u+k/${K * K}u];
}`}
var<workgroup> ta:array<f32,512>; var<workgroup> tb:array<f32,512>;
@compute @workgroup_size(8,8) fn main(@builtin(local_invocation_id) l:vec3u,@builtin(workgroup_id) g:vec3u){
let id=l.y*8u+l.x;let m=g.y*32u;let n=g.x*32u;
var r0=vec4f(0.);var r1=r0;var r2=r0;var r3=r0;
for(var t=0u;t<R;t+=16u){
for(var j=id;j<512u;j+=64u){let row=m+j/16u;let col=n+j/16u;let k=t+j%16u;
${stage}}
workgroupBarrier();
for(var j=0u;j<16u;j++){let q=l.x*16u+j;let v=vec4f(tb[q],tb[q+128u],tb[q+256u],tb[q+384u]);let u=l.y*16u+j;
r0+=ta[u]*v;r1+=ta[u+128u]*v;r2+=ta[u+256u]*v;r3+=ta[u+384u]*v;}
workgroupBarrier();}
${[0, 1, 2, 3].map((i) => `{let row=m+l.y+${i * 8}u;if(row<M){for(var j=0u;j<4u;j++){let col=n+l.x+j*8u;if(col<O){c[row*O+col]=r${i}[j];}}}}`).join("")}
}`,
        Math.ceil(O / 32),
        Math.ceil(M / 32),
      );
    }
    if (weights.has(name + ".bias"))
      return op(
        M * O,
        [Y, W(name + ".bias")],
        `a[i]+${bf("b", "i%" + O + "u")}`,
      );
    return Y;
  }
  const tiledBodies = new Map();
  function att(q, k, v, n, h, dim = 128, causal = false) {
    const hk = causal ? 8 : h,
      sz = causal ? valid : n;
    // The preview uses a blob worker. For A/B runs, prepend
    // self.FLUX_ATTENTION = "original"; to the worker source.
    const variant = self.FLUX_ATTENTION ?? "tiled";
    if (
      ![n, h, dim, sz].every(Number.isSafeInteger) ||
      n < 1 || h < 1 || dim < 1 || sz < 1 || sz > n ||
      (causal && h !== 32) || n * h * dim > 0xffffffff ||
      q.size !== n * h * dim * 4 ||
      k.size !== n * hk * dim * 4 || v.size !== k.size
    )
      throw Error("Invalid attention shape");
    if (variant === "tiled" && (dim === 128 || dim === 512)) {
      if (Math.ceil(n / 16) > 65535 || h > 65535)
        throw Error("Attention dispatch too large");
      const out = buf(q.size);
      // Each 16x16 group owns one head and 16 queries. Each lane computes
      // one score, then accumulates every 16th vec4 of its query's output.
      // Stage Q/K in 64-channel chunks so even the decoder fits in 16 KiB.
      dispatch(
        [q, k, v, out],
        `
const width = ${dim}u;
const packs = ${dim / 64}u;
var<workgroup> queries: array<vec4f, 272>;
var<workgroup> keys: array<vec4f, 272>;
var<workgroup> scores: array<f32, 256>;
var<workgroup> weights: array<f32, 256>;

@compute @workgroup_size(16, 16)
fn main(@builtin(local_invocation_id) l: vec3u, @builtin(workgroup_id) g: vec3u) {
  let row = g.x * 16u + l.y;
  let query = min(row, ${n - 1}u);
  let qoff = (query * ${h}u + g.y) * width;
  let kvHead = g.y / ${h / hk}u;
  let end = ${causal ? `min(query + 1u, ${sz}u)` : `${sz}u`};
  let tileEnd = ${causal ? `min(g.x * 16u + 16u, ${sz}u)` : `${sz}u`};
  let start = l.y * 16u;
  let slot = start + l.x;
  // Pad each shared row by one vector so adjacent keys use distinct banks.
  let pos = l.y * 17u + l.x;
  var acc: array<vec4f, packs>;
  var mass = 0.0;
  var peak = 0.0;
  for (var base = 0u; base < tileEnd; base += 16u) {
    let key = min(base + l.y, ${sz - 1}u);
    let koff = (key * ${hk}u + kvHead) * width;
    var score = 0.0;
    for (var part = 0u; part < packs; part++) {
      let off = part * 64u + l.x * 4u;
      let qi = qoff + off;
      let ki = koff + off;
      queries[pos] = vec4f(a[qi], a[qi+1u], a[qi+2u], a[qi+3u]);
      keys[pos] = vec4f(b[ki], b[ki+1u], b[ki+2u], b[ki+3u]);
      workgroupBarrier();
      for (var j = 0u; j < 16u; j++) {
        score += dot(queries[l.y * 17u + j], keys[l.x * 17u + j]);
      }
      workgroupBarrier();
    }
    scores[slot] = score * ${1 / Math.sqrt(dim)};
    workgroupBarrier();

    // Causal tiles stop at the group's diagonal. Each row has at least
    // one visible key in each visited tile, including padded text queries.
    let count = min(16u, end - base);
    var next = scores[start];
    for (var j = 1u; j < count; j++) {
      next = max(next, scores[start + j]);
    }
    var scale = 0.0;
    if (base != 0u) {
      next = max(peak, next);
      scale = exp(peak - next);
    }
    peak = next;
    mass *= scale;
    for (var p = 0u; p < packs; p++) { acc[p] *= scale; }
    if (l.x < count) { weights[slot] = exp(scores[slot] - peak); }
    workgroupBarrier();

    for (var j = 0u; j < count; j++) {
      let w = weights[start + j];
      mass += w;
      let voff = ((base + j) * ${hk}u + kvHead) * width + l.x * 4u;
      for (var p = 0u; p < packs; p++) {
        let i = voff + p * 64u;
        acc[p] += w * vec4f(c[i], c[i+1u], c[i+2u], c[i+3u]);
      }
    }
  }
  if (row < ${n}u) {
    for (var p = 0u; p < packs; p++) {
      let i = qoff + p * 64u + l.x * 4u;
      let value = acc[p] / mass;
      d[i] = value.x;
      d[i+1u] = value.y;
      d[i+2u] = value.z;
      d[i+3u] = value.w;
    }
  }
}`,
        Math.ceil(n / 16),
        h,
      );
      return out;
    }
    if (n * h * sz > 0xffffffff || Math.ceil(n * h / 64) > 65535)
      throw Error("Attention dispatch too large");
    let sc = op(
      h * n * sz,
      [q, k],
      `dotSum*${1 / Math.sqrt(dim)}`,
      `let j=i%${sz}u;let r=i/${sz}u;let idx=r%${h}u;let key=(j*${hk}u+idx/${h / hk}u)*${dim}u;var dotSum=0.;for(var o=0u;o<${dim}u;o+=1u){dotSum+=a[r*${dim}u+o]*b[key+o];}${causal ? `if(j>r/32u){dotSum=-1e20;}` : ""}`,
    );
    let prob = buf(sc.size);
    dispatch(
      [sc, prob],
      `@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) gid:vec3u){
if(gid.x>=${n * h}u){return;}let off=gid.x*${sz}u;var mx=-1e30;for(var j=0u;j<${sz}u;j++){mx=max(mx,a[off+j]);}var sum=0.;for(var j=0u;j<${sz}u;j++){sum+=exp(a[off+j]-mx);}for(var j=0u;j<${sz}u;j++){b[off+j]=exp(a[off+j]-mx)/sum;}}`,
      Math.ceil((n * h) / 64),
    );
    return op(
      q.size / 4,
      [prob, v],
      "s",
      `let r=i/${dim}u;let j=i%${dim}u;let offset=(r%${h}u/${h / hk}u)*${dim}u+j;var s=0.;for(var t=0u;t<${sz}u;t++){s+=a[r*${sz}u+t]*b[t*${hk * dim}u+offset];}`,
    );
  }
  return {mm, att};
};
