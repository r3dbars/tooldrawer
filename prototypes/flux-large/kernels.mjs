// Serialized into the private classic worker. Keep both functions self-contained.
export function largePlan({ width, height, size = 512 }, limits) {
  if (width === undefined && height === undefined) width = height = size;
  const short = Math.min(width, height),
    long = Math.max(width, height);
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    !(
      (short === long && [512, 1024, 1536, 2048].includes(short)) ||
      (long === 1024 && [576, 768].includes(short))
    )
  )
    throw RangeError("Unsupported experimental geometry");
  const limit = 768 * 1024 ** 2;
  if (
    !(
      limits.maxStorageBufferBindingSize >= limit &&
      limits.maxBufferSize >= limit &&
      limits.maxComputeWorkgroupsPerDimension >= 32768
    )
  )
    throw RangeError("Insufficient experimental GPU limits");
  return {
    width,
    height,
    gridWidth: width / 16,
    gridHeight: height / 16,
    limit,
  };
}

export function largeKernels({
  buf,
  copy,
  dispatch,
  W,
  bf,
  op,
  mm,
  cut,
  flush,
  swiglu,
  join,
  add,
  meta,
}) {
  // Only output columns are split. Every dot product still covers every input.
  const D = 3072;
  function qkv(input, name, rows, index) {
    return mm(input, name, rows, 0, index * D, D);
  }

  // Stream the remaining 6D expansion through SwiGLU and the output matrix.
  // In a single-stream block, attention precedes the 3D hidden columns.
  async function project(input, name, output, attention, keep) {
    const rows = input.size / (4 * D);
    if (
      !Number.isInteger(rows) ||
      rows < 1 ||
      (attention && attention.size !== input.size)
    )
      throw RangeError("Projection shape");
    const result = buf(input.size);
    for (let at = 0; at < rows; at += 2048) {
      const n = Math.min(rows - at, 2048);
      const chunk = cut(input, at * D, n * D);
      const hidden = swiglu(
        mm(chunk, name, n, 0, attention ? 3 * D : 0, 6 * D),
        3 * D,
      );
      const features = attention
        ? join(cut(attention, at * D, n * D), hidden, n)
        : hidden;
      copy(mm(features, output, n), 0, result, at * D * 4, n * D * 4);
      await flush(...keep, input, result, ...(attention ? [attention] : []));
    }
    return result;
  }

  // A stripe starts on a 128-lane boundary within each group. Continue each
  // lane's FP32 sum in raster order, then do the original tree reduction once.
  function moments(parts, c) {
    const span = c / 32,
      samples = parts[0].size / (4 * 32);
    if (
      !Number.isInteger(span) ||
      samples % 128 ||
      parts.some((x) => x.size !== parts[0].size)
    )
      throw RangeError("Group normalization alignment");
    const sums = buf(32 * 128 * 2 * 4);
    for (const x of parts) {
      dispatch(
        [x, sums],
        `
@compute @workgroup_size(128) fn main(@builtin(local_invocation_index) lane:u32,@builtin(workgroup_id) g:vec3u){
  let index=(128u*g.x+lane)*2u;
  var s=vec2f(b[index],b[index+1u]);
  for(var j=lane;j<${samples}u;j+=128u){
    let v=a[(j/${span}u)*${c}u+g.x*${span}u+j%${span}u];
    s+=vec2f(v,v*v);
  }
  b[index]=s.x;b[index+1u]=s.y;
}`,
        32,
      );
    }
    const result = buf(32 * 2 * 4);
    dispatch(
      [sums, result],
      `
var<workgroup> tm:array<vec2f,128>;
@compute @workgroup_size(128) fn main(@builtin(local_invocation_index) lane:u32,@builtin(workgroup_id) g:vec3u){
  let index=(128u*g.x+lane)*2u;
  tm[lane]=vec2f(a[index],a[index+1u]);
  workgroupBarrier();
  for(var k=64u;k>0u;k/=2u){if(lane<k){tm[lane]+=tm[lane+k];}workgroupBarrier();}
  if(lane==0u){
    let mean=tm[0].x/${samples * parts.length}.;
    b[g.x*2u]=mean;
    b[g.x*2u+1u]=inverseSqrt(max(0.,tm[0].y/${samples * parts.length}.-mean*mean)+0.000001);
  }
}`,
      32,
    );
    return result;
  }

  // Gather a full-width strip with one neighbor row on each side. Missing
  // rows at the image boundary stay zero, including AFTER affine + SiLU.
  function gather(parts, width, rows, c, at, count, stats, name) {
    const pitch = width * c,
      end = rows * parts.length;
    const padded = buf((count + 2) * pitch * 4);
    for (let y = Math.max(0, at - 1); y < Math.min(end, at + count + 1); ) {
      const n = Math.min(rows - (y % rows), end - y, at + count + 1 - y);
      copy(
        parts[Math.floor(y / rows)],
        (y % rows) * pitch * 4,
        padded,
        (y - at + 1) * pitch * 4,
        n * pitch * 4,
      );
      y += n;
    }
    if (!stats) return padded;
    const start = at === 0 ? pitch : 0;
    const stop = (count + (at + count === end ? 1 : 2)) * pitch;
    return op(
      padded.size / 4,
      [padded, stats, W(name + ".weight"), W(name + ".bias")],
      `select(0.,silu((a[i]-b[g])*b[g+1u]*${bf("c", "j")}+${bf("d", "j")}),i>=${start}u && i<${stop}u)`,
      `let j=i%${c}u;let g=(j/${c / 32}u)*2u;`,
    );
  }

  // Start after the global mid-block attention and its second residual.
  async function upBlocks(input, width, height) {
    let c = 512,
      rows = Math.min(64, height);
    while (rows > 0 && (rows % 2 || height % rows)) rows--;
    if (!rows || input.size !== width * height * c * 4)
      throw RangeError("Decoder input shape");
    const length = width * rows * c;
    let x = Array.from({ length: height / rows }, (_, i) =>
      cut(input, i * length, length),
    );
    await flush(...x);

    async function layer(
      parts,
      channels,
      name,
      norm,
      residual,
      scale = 1,
      keep = [],
    ) {
      const [out, cin, k] = meta[name + ".weight"][0];
      if (cin !== channels || k !== 3) throw RangeError("Decoder kernel shape");
      const stats = norm && moments(parts, channels);
      const result = [],
        w = width * scale;
      for (let i = 0; i < parts.length * scale; i++) {
        let a = gather(
          parts,
          width,
          rows,
          channels,
          (i * rows) / scale,
          rows / scale,
          stats,
          norm,
        );
        if (scale === 2) {
          // Nearest-neighbor expansion inside the VAE. The two extra rows
          // map to the preceding and following source rows respectively.
          a = op(
            (rows + 2) * w * channels,
            [a],
            `a[((y+1u)/2u*${width}u+col/2u)*${channels}u+i%${channels}u]`,
            `let px=i/${channels}u;let y=px/${w}u;let col=px%${w}u;`,
          );
        }
        const stripe = mm(a, name, (rows + 2) * w, w);
        let y = cut(stripe, w * out, rows * w * out);
        if (residual) {
          const skip =
            out === c
              ? residual[i]
              : mm(
                  residual[i],
                  name.slice(0, -"conv2".length) + "conv_shortcut",
                  rows * w,
                  w,
                );
          y = add(skip, y);
        }
        result.push(y);
        await flush(
          ...parts,
          ...keep,
          ...(residual || []),
          ...result,
          ...(stats ? [stats] : []),
        );
      }
      await flush(...keep, ...result);
      return result;
    }

    for (let i = 0; i < 4; i++) {
      const prefix = "decoder.up_blocks." + i + ".";
      for (let j = 0; j < 3; j++) {
        const p = prefix + "resnets." + j + ".";
        const next = meta[p + "conv1.weight"][0][0];
        const y = await layer(x, c, p + "conv1", p + "norm1", null, 1, x);
        x = await layer(y, next, p + "conv2", p + "norm2", x);
        c = next;
      }
      if (i < 3) {
        x = await layer(x, c, prefix + "upsamplers.0.conv", null, null, 2);
        width *= 2;
      }
    }
    const rgb = await layer(x, c, "decoder.conv_out", "decoder.conv_norm_out");
    const output = buf(rgb.length * rgb[0].size);
    rgb.forEach((part, i) => copy(part, 0, output, i * part.size, part.size));
    await flush(output);
    return output;
  }
  return { qkv, project, upBlocks, gather, moments };
}
