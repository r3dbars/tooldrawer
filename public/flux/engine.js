// A dedicated worker owns at most one device. File handles stay local to prepare().
const block = 4 * 1024 ** 2;
const status = (message) => postMessage({ status: message });
async function digest(bytes) {
  return btoa(
    String.fromCharCode(
      ...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    ),
  );
}
// Generate accepts a pixel pair or the original square-only size field.
function imageGrid({ width, height, size }) {
  if (width === undefined && height === undefined)
    width = height = size === 1024 ? 1024 : 512;
  if (
    !(width === 512 && height === 512) &&
    !(width === 1024 && [576, 768, 1024].includes(height)) &&
    !(height === 1024 && [576, 768].includes(width))
  )
    throw Error("Choose a supported image size.");
  const gridWidth = width / 16,
    gridHeight = height / 16;
  return { width, height, gridWidth, gridHeight, N: gridWidth * gridHeight };
}
async function prepare(request) {
  const { action, prompt, reference, allowDownload, revision } = request;
  const grid =
    action === "inspect" || action === "remove" ? null : imageGrid(request);
  const root = await navigator.storage.getDirectory();
  function directory(version) {
    if (typeof version !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(version))
      throw Error("Invalid model revision. Reload and try again.");
    return "klein-" + version;
  }
  async function remove(dir, name, recursive = false) {
    try {
      await dir.removeEntry(name, { recursive });
    } catch (e) {
      if (e.name !== "NotFoundError") throw e;
    }
  }
  if (action === "remove") {
    // Use the revision the person inspected. Older callers have only this
    // private preview's fixed pin. Neither path needs a network request.
    const version = revision ?? "e7b7dc27f91deacad38e78976d1f2b499d76a294";
    await remove(root, directory(version), true);
    return postMessage({ stored: 0, ready: false });
  }
  const response = await fetch(self.location.origin + "/flux/manifest.json");
  if (response.ok === false) throw Error("Could not load the model manifest.");
  const manifest = await response.json();
  const key = directory(manifest.revision);
  const pins = Object.entries(manifest.files ?? {});
  if (!pins.length) throw Error("Incomplete model manifest. Reload and try again.");
  for (const [, pin] of pins) {
    // Exactly one base64-encoded SHA-256 per block, including a short tail.
    if (
      !Number.isSafeInteger(pin?.bytes) ||
      pin.bytes <= 0 ||
      !Array.isArray(pin.parts) ||
      pin.parts.length !== Math.ceil(pin.bytes / block) ||
      pin.parts.some(
        (part) => typeof part !== "string" ||
          !/^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/.test(part),
      )
    )
      throw Error("Incomplete model manifest. Reload and try again.");
  }
  const dir = await root.getDirectoryHandle(key, { create: true });
  const canRemember = typeof dir.removeEntry === "function";
  // One receipt per fully verified file, under the same Web Lock and in
  // the same removable OPFS directory as the bytes. Bind the block pins
  // too, even if a manifest changes without a new revision or filename.
  async function receipt(name, pin, file) {
    if (
      !canRemember ||
      file.size !== pin.bytes ||
      !Number.isSafeInteger(file.lastModified) ||
      file.lastModified <= 0 ||
      !/^[a-f0-9]{64}$/.test(pin.sha256)
    )
      return null;
    const fields = [
      "verified-v1", manifest.revision, name, pin.sha256, block,
      pin.bytes, pin.parts, file.lastModified,
    ];
    return digest(new TextEncoder().encode(JSON.stringify(fields)));
  }
  async function matches(marker, expected) {
    if (!expected) return false;
    try {
      const saved = await (await dir.getFileHandle(marker)).getFile();
      return saved.size === expected.length && (await saved.text()) === expected;
    } catch {
      return false;
    }
  }
  async function remember(marker, value) {
    if (!value) return;
    let writer;
    try {
      const handle = await dir.getFileHandle(marker, { create: true });
      writer = await handle.createWritable();
      await writer.write(value);
      await writer.close();
    } catch {
      // A missing or torn receipt only costs another full check next time.
      await writer?.abort().catch(() => {});
    }
  }
  // OPFS timestamps can be coarse. Also check pinned blocks on the exact
  // snapshot used for generation. Silent changes elsewhere that preserve
  // both size and timestamp are outside this fast path's trust model.
  async function spotCheck(file, pin) {
    const n = pin.parts.length;
    for (const i of new Set([0, Math.floor(n / 2), n - 1])) {
      const bytes = await file.slice(i * block, (i + 1) * block).arrayBuffer();
      if ((await digest(bytes)) !== pin.parts[i]) return false;
    }
    return true;
  }
  const entries = [];
  let stored = 0,
    transferTotal = 0,
    total = 0;
  for (const [name, pin] of pins) {
    const handle = await dir.getFileHandle(pin.sha256, { create: true });
    const file = await handle.getFile();
    const marker = "verified-" + pin.sha256;
    const verified = await matches(marker, await receipt(name, pin, file));
    stored += Math.min(file.size, pin.bytes);
    // Resume fetches the entire incomplete block, including its saved prefix.
    if (file.size < pin.bytes)
      transferTotal += pin.bytes - Math.floor(file.size / block) * block;
    total += pin.bytes;
    entries.push({ handle, name, pin, file, marker, verified });
  }
  if (action === "inspect")
    return postMessage({
      stored, total, revision: manifest.revision,
      ready: entries.every((entry) => entry.verified),
    });
  if (allowDownload && typeof importScripts === "function") {
    status("Checking graphics and storage…");
    importScripts(self.location.origin + "/flux/device.js");
    const probe = await probeFluxDevice({ ...grid, total, stored, handheld: request.handheld });
    if (!probe.ok) return postMessage({error: probe.message});
  }
  const a = await navigator.gpu?.requestAdapter({
    powerPreference: "high-performance",
  });
  if (
    !a ||
    a.info?.isFallbackAdapter ||
    Math.min(a.limits.maxStorageBufferBindingSize, a.limits.maxBufferSize) <
      805306368
  )
    throw Error(
      "This preview needs a WebGPU device with 768 MiB storage buffers. No model was downloaded.",
    );
  // FP32 transformer attention also covers the smaller VAE attention (4N)².
  const limit = Math.max(805306368, 4 * 24 * (512 + grid.N) ** 2);
  if (Math.min(a.limits.maxStorageBufferBindingSize, a.limits.maxBufferSize) < limit)
    throw Error("This image is too large for this GPU. Choose 512 × 512.");
  let picture;
  if (reference != null) {
    importScripts(self.location.origin + "/flux/edit.js");
    picture = await self.fluxEdit.prepare(reference);
  }
  const { quota, usage } = await navigator.storage.estimate();
  if (quota - usage < total - stored)
    throw Error("Free more disk space for this browser, then try again.");
  // A different tab may have removed the model since inspect. Permission
  // applies only to this request, including repair of same-size damage.
  function requireDownload() {
    if (allowDownload !== true)
      throw Object.assign(Error("Download or repair the model to continue."), {
        code: "needs_download",
      });
  }
  if (stored < total) requireDownload();
  const files = {};
  let checked = 0,
    received = 0,
    last = 0;
  status(stored ? "Verifying saved model…" : "Downloading to this browser…");
  for (const { handle, name, pin, file, marker, verified } of entries) {
    if (verified && (await spotCheck(file, pin))) {
      files[name] = file;
      checked += pin.bytes;
      continue;
    }
    // Invalidate before any truncation or repair, even if the worker is
    // terminated between writes and the timestamp does not advance.
    if (canRemember && pin.sha256) await remove(dir, marker);
    const stream = await handle.createSyncAccessHandle();
    try {
      if (stream.getSize() > pin.bytes) stream.truncate(pin.bytes);
      const chunk = new Uint8Array(block);
      for (let i = 0; i < pin.parts.length; i++) {
        const at = i * block,
          size = Math.min(block, pin.bytes - at);
        const view = chunk.subarray(0, size);
        const present = stream.getSize() >= at + size;
        if (present && stream.read(view, { at }) !== size)
          throw Error("Could not read the saved model. Retry to resume.");
        const download = !present || (await digest(view)) !== pin.parts[i];
        if (download) {
          requireDownload();
          if (present) {
            transferTotal += size;
            status("Repairing the saved model…");
          }
          const response = await fetch(
            self.location.origin + "/flux/files/" + name + "?part=" + i,
            {
              cache: "no-store",
            },
          );
          if (!response.ok)
            throw Error("Download interrupted. Retry to resume.");
          const bytes = new Uint8Array(await response.arrayBuffer());
          if (bytes.length !== size || (await digest(bytes)) !== pin.parts[i])
            throw Error(
              "The model download failed verification. Retry to resume.",
            );
          if (stream.write(bytes, { at }) !== size)
            throw Error("Could not save the model. Check free disk space.");
          received += size;
        }
        checked += size;
        if (performance.now() - last > 180 || (download && received === transferTotal)) {
          last = performance.now();
          if (download)
            postMessage({ transfer: { received, total: transferTotal } });
          else
            status(
              "Checking saved model · " +
                Math.floor((checked / total) * 100) +
                "%",
            );
        }
      }
      stream.flush();
    } finally {
      stream.close();
    }
    files[name] = await handle.getFile();
    if (files[name].size !== pin.bytes)
      throw Error("Could not save the model. Check free disk space.");
    await remember(marker, await receipt(name, pin, files[name]));
  }
  status("Reading your description…");
  await generate(prompt, files, a, grid, limit, picture);
}
// Keep only model state between jobs, never a generate() closure. Even shader
// source can depend on the prompt length, so the pipeline map is per job.
let resident, retain = false;
const idleMs = 60_000;
function release() {
  if (!resident) return;
  const { timer, weights, d } = resident;
  resident = null;
  clearTimeout(timer);
  for (const b of weights.values()) b.destroy();
  weights.clear();
  d.destroy();
}
function expire() {
  release();
  postMessage({ released: true });
}
function watchDevice(session) {
  function fail(error) {
    if (resident !== session) return;
    session.error ??= error;
    if (session.timer != null) expire();
  }
  session.d.onuncapturederror = (e) => fail(e.error);
  session.d.lost.then(() => fail(Error("GPU disconnected")));
}

async function run(data) {
  const { action, width = data.size, height = data.size } = data;

  retain = !data.reference && action === "generate" && data.retain === true;
  if (!retain || resident?.width !== width || resident?.height !== height) release();
  if (resident) {
    clearTimeout(resident.timer);
    resident.timer = null;
  }
  try {
    if (resident) {
      status("Reading your description…");
      await generate(data.prompt, null, null, resident.side);
    } else {
      await prepare(data);
    }
  } catch (error) {
    // Full residency raises peak memory. Retry once with the original
    // stage-by-stage loader, still under the same exclusive model lock.
    const cause = resident?.error ?? error;
    release();
    if (
      !retain ||
      typeof GPUOutOfMemoryError === "undefined" ||
      !(cause instanceof GPUOutOfMemoryError)
    ) throw cause;
    retain = false;
    await prepare({ ...data, allowDownload: false });
  }
  if (resident) {
    resident.width = width;
    resident.height = height;
    resident.timer = setTimeout(expire, idleMs);
  }
}
// Only fixed, actionable messages cross the worker boundary. Browser and GPU
// errors can contain a path, a URL, or shader text.
function failure(error) {
  if (error?.message === "GPU disconnected")
    return { error: "GPU disconnected. Close other apps and retry." };
  if (error?.code === "needs_download")
    return {
      code: error.code,
      error: "The saved model needs a download or repair. This can use up to 16 GB.",
    };
  if (error?.name === "QuotaExceededError")
    return { error: "Free disk space and retry to resume." };
  const known = [
    "Try a shorter description.",
    "This preview needs a WebGPU device with 768 MiB storage buffers. No model was downloaded.",
    "This GPU cannot allocate a 1024 image. Choose 512 × 512.",
    "Free more disk space for this browser, then try again.",
    "Invalid model revision. Reload and try again.",
    "Could not load the model manifest.",
    "Incomplete model manifest. Reload and try again.",
    "Choose a supported image size.",
    "This image is too large for this GPU. Choose 512 × 512.",
    "Could not read the saved model. Retry to resume.",
    "Download interrupted. Retry to resume.",
    "The model download failed verification. Retry to resume.",
    "Could not save the model. Check free disk space.",
  ];
  return {
    error: known.includes(error?.message)
      ? error.message
      : "The image engine stopped. Try again.",
  };
}

self.onmessage = async ({ data }) => {
  try {
    // An inspect immediately after Cancel can race the previous worker's
    // teardown. Give it half a second, never queue behind another generation.
    const attempts = data.action === "inspect" ? 6 : 1;
    for (let i = 0; i < attempts; i++) {
      if (i) await new Promise(resolve => setTimeout(resolve, 100));
      const done = await navigator.locks.request("td-klein", { ifAvailable: true }, async lock => {
        if (!lock) return false;
        try {
          await run(data);
          return true;
        } catch (error) {
          release();
          throw error;
        }
      });
      if (done) return;
      if (!i && attempts > 1) status("Another tab is using the model. Checking again…");
    }
    postMessage({ error: "Another tab is using the model. Wait for it to finish." });
  } catch (error) {
    postMessage(failure(error));
  }
};

async function openSession(files, a, side, limit) {
  const meta = await (
    await fetch(self.location.origin + "/flux/shapes.json")
  ).json();
  const { model, added_tokens } = JSON.parse(
    await files["tokenizer/tokenizer.json"].text(),
  );
  const special = Object.fromEntries(
    added_tokens.map((x) => [x.content, x.id]),
  );

  const d = await a.requestDevice({
    requiredLimits: {
      maxStorageBufferBindingSize: limit,
      maxBufferSize: limit,
    },
  });
  const session = { d, side, meta, model, special, weights: new Map() };
  watchDevice(session);
  return session;
}

async function generate(input, files, a, grid, limit, picture) {
  const { width, height, gridWidth, gridHeight, N } = grid;
  const T = 512,
    imageTokens = N + (picture ? picture.width * picture.height / 256 : 0),
    L = T + imageTokens,
    D = 3072;
  const reused = !!resident;
  const session = (resident ??= await openSession(files, a, grid, limit));
  const { d, meta, model, special, weights } = session;
  function encode(s) {
    let lookup = new Map(model.merges.map(([l, r], i) => [l + " " + r, i])),
      e = new TextEncoder(),
      c = 256;
    let table = Array.from({ length: 256 }, (_, k) =>
      String.fromCodePoint(
        (k >= 33 && k <= 126) || (k >= 161 && k <= 172) || k >= 174 ? k : c++,
      ),
    );
    function part(s) {
      let ans = [];
      for (let z of s
        .normalize("NFC")
        .matchAll(
          /'s|'t|'re|'ve|'m|'ll|'d|[^\r\n\p{L}\p{N}]?\p{L}+|\p{N}| ?[^\s\p{L}\p{N}]+[\r\n]*|\s*[\r\n]+|\s+(?!\S)|\s+/giu,
        )) {
        let a = Array.from(e.encode(z[0]), (x) => table[x]);
        while (a.length > 1) {
          let best = Infinity,
            j = -1;
          for (let i = 0; i < a.length - 1; i++) {
            let score = lookup.get(a[i] + " " + a[i + 1]);
            if (score < best) {
              best = score;
              j = i;
            }
          }
          if (j == -1) break;
          a.splice(j, 2, a[j] + a[j + 1]);
        }
        ans.push(...a.map((x) => model.vocab[x]));
      }
      return ans;
    }
    let ids = [
      151644,
      ...part("user\n" + s),
      151645,
      ...part("\n"),
      151644,
      ...part("assistant\n"),
      special["<think>"],
      ...part("\n\n"),
      special["</think>"],
      ...part("\n\n"),
    ];
    let valid = ids.length;
    if (valid > 512 || !ids.every(Number.isInteger))
      throw Error("Try a shorter description.");
    while (ids.length < 512) ids.push(151643);
    return [ids, valid];
  }
  const [tokens, valid] = encode(input);
  const cache = new Map(), temps = new Set();
  let enc = d.createCommandEncoder();
  function buf(n, arr) {
    const b = d.createBuffer({ size: Math.ceil(n / 4) * 4, usage: 140 });
    if (arr) d.queue.writeBuffer(b, 0, arr);
    temps.add(b);
    return b;
  }
  function put(x) {
    return buf(x.byteLength, x);
  }
  async function flush(...keep) {
    d.queue.submit([enc.finish()]);
    enc = d.createCommandEncoder();
    await d.queue.onSubmittedWorkDone();
    for (let b of temps)
      if (!keep.includes(b)) {
        b.destroy();
        temps.delete(b);
      }
    if (session.error) throw session.error;
  }
  function clear() {
    if (retain) return;
    for (let b of weights.values()) b.destroy();
    weights.clear();
  }
  async function load(prefix) {
    if (reused) return;
    let names = Object.keys(meta).filter(
      (n) =>
        prefix.some((q) => n.startsWith(q)) &&
        !weights.has(n) &&
        meta[n][1] == "BF16",
    );
    await Promise.all(
      Array.from({ length: 3 }, async () => {
        while (names.length) {
          let n = names.shift();
          const [, , name, off, size] = meta[n];
          let data = await files[name].slice(off, off + size).arrayBuffer();
          if (resident !== session || session.error) throw session.error || Error("Stopped");
          if (data.byteLength != meta[n][4]) throw Error(n);
          if (data.byteLength % 4) {
            let pad = new Uint8Array(data.byteLength + 2);
            pad.set(new Uint8Array(data));
            data = pad.buffer;
          }
          let b = put(data);
          temps.delete(b);
          weights.set(n, b);
        }
      }),
    );
  }
  function w(n) {
    if (!weights.has(n)) throw Error(n);
    return weights.get(n);
  }
  function dispatch(inputs, body, x, y = 1, z = 1) {
    let code =
      inputs
        .map(
          (b, i) =>
            `@group(0) @binding(${i}) var<storage,${i == inputs.length - 1 ? "read_write" : "read"}> ${"abcdefghij"[i]}:array<${b.w ? "u32" : "f32"}>;`,
        )
        .join("\n") +
      `
fn bf(v:u32,i:u32)->f32{return bitcast<f32>((v<<select(0u,16u,(i&1u)==0u))&0xffff0000u);}
fn silu(v:f32)->f32{return v/(1.+exp(-v));}
${body}`;
    let p = cache.get(code);
    if (!p) {
      p = d.createComputePipeline({
        layout: "auto",
        compute: { module: d.createShaderModule({ code }) },
      });
      cache.set(code, p);
    }
    let s = enc.beginComputePass();
    s.setPipeline(p);
    s.setBindGroup(
      0,
      d.createBindGroup({
        layout: p.getBindGroupLayout(0),
        entries: inputs.map((b, i) => ({
          binding: i,
          resource: { buffer: b.w || b },
        })),
      }),
    );
    s.dispatchWorkgroups(x, y, z);
    s.end();
  }
  const W = (n) => ({ w: w(n) }),
    bf = (b, i) => `bf(${b}[(${i})/2u],${i})`;
  function op(n, ins, expr, pre = "", o = buf(n * 4)) {
    dispatch(
      [...ins, o],
      `@compute @workgroup_size(128) fn main(@builtin(global_invocation_id) gID:vec3u){let i=gID.x+gID.y*4194304u;if(i>=${n}u){return;}${pre} ${"abcdefghij"[ins.length]}[i]=${expr};}`,
      Math.min(32768, Math.ceil(n / 128)),
      Math.ceil(n / 4194304),
    );
    return o;
  }
  function cut(b, i, n) {
    let o = buf(4 * n);
    enc.copyBufferToBuffer(b, i * 4, o, 0, 4 * n);
    return o;
  }
  function cat(...bs) {
    let o = buf(bs.reduce((s, b) => s + b.size, 0)),
      i = 0;
    for (let b of bs) {
      enc.copyBufferToBuffer(b, 0, o, i, b.size);
      i += b.size;
    }
    return o;
  }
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
      // One 64x64 output tile per workgroup. Transpose both inputs into
      // K-major vec4s, padding each shared row by one vector. Each lane
      // accumulates eight rows by four columns in the original K order.
      const rows = [0, 1, 2, 3, 32, 33, 34, 35];
      dispatch(
        inputs,
        `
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
}`,
        O / 64,
        M / 64,
      );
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
  const add = (x, y) => op(x.size / 4, [x, y], "a[i]+b[i]"),
    silu = (x) => op(x.size / 4, [x], "silu(a[i])");
  async function read(b) {
    let o = d.createBuffer({ size: b.size, usage: 9 });
    enc.copyBufferToBuffer(b, 0, o, 0, b.size);
    d.queue.submit([enc.finish()]);
    enc = d.createCommandEncoder();
    try {
      await o.mapAsync(1);
      if (session.error) throw session.error;
      return new Float32Array(o.getMappedRange()).slice();
    } finally {
      o.unmap();
      o.destroy();
    }
  }

  function norm(
    x,
    C,
    name = null,
    mod = null,
    base = 0,
    final = false,
    groups = 0,
    activate = false,
  ) {
    let size = x.size / 4,
      o = buf(x.size),
      n = groups || size / C,
      K = size / n,
      src = groups
        ? `(j/${C / 32}u*${C}u+row*${C / 32}u+j%${C / 32}u)`
        : `(row*${C}u+j)`;
    let ins = groups
      ? [x, W(name + ".weight"), W(name + ".bias")]
      : [x, name ? W(name + ".weight") : mod];
    let formula = groups
      ? `v*${bf("b", "ix%" + C + "u")}+${bf("c", "ix%" + C + "u")}`
      : name
        ? `v*${bf("b", "j")}`
        : `v*(1.+b[${base + (final ? 0 : C)}u+j])+b[${base + (final ? C : 0)}u+j]`;
    dispatch(
      [...ins, o],
      `var<workgroup> tm:array<vec2f,128>;
@compute @workgroup_size(128) fn main(@builtin(local_invocation_index) il:u32,@builtin(workgroup_id) gid:vec3u){
let row=gid.x+gid.y*32768u;if(row>=${n}u){return;}var s=vec2f(0.);
for(var j=il;j<${K}u;j+=128u){let val=a[${src}];s+=vec2f(val,val*val);}tm[il]=s;workgroupBarrier();
for(var k=64u;k>0u;k/=2u){if(il<k){tm[il]+=tm[il+k];}workgroupBarrier();}
let mean=${name && !groups ? "0." : "tm[0].x/" + K + "."};let r=inverseSqrt(max(0.,tm[0].y/${K}.-mean*mean)+0.000001);
for(var j=il;j<${K}u;j+=128u){let ix=${src};let v=(a[ix]-mean)*r;let res=${formula};${groups ? "d" : "c"}[ix]=${activate ? "silu(res)" : "res"};}
}`,
      Math.min(32768,n), Math.ceil(n/32768),
    );
    return o;
  }
  let positions, referenceTokens;
  function rope(x, heads, qwen = false) {
    const coords = positions
      ? "let coord=b[t*4u+h/32u];"
      : `let axis=h/32u;let p=t-512u;var coord=0u;if(t<512u && axis==3u){coord=t;}if(t>=512u){if(axis==1u){coord=p/${gridWidth}u;}if(axis==2u){coord=p%${gridWidth}u;}}`;
    return op(
      x.size / 4,
      !qwen && positions ? [x, positions] : [x],
      `a[i]*cos(theta)+signum*a[other]*sin(theta)`,
      `let h=i%128u;let t=i/${heads * 128}u;${
        qwen
          ? `let theta=f32(t)*pow(1000000.,-f32(h%64u)/64.);let other=i^64u;let signum=select(-1.,1.,h>=64u);`
          : `${coords}
let theta=f32(coord)*pow(2000.,-f32(h%32u/2u)/16.);let other=i^1u;let signum=select(-1.,1.,(h&1u)==1u);`
      }`,
    );
  }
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
  function columns(x, width, offset, num) {
    return op(
      (x.size / 4 / width) * num,
      [x],
      `a[i/${num}u*${width}u+${offset}u+i%${num}u]`,
    );
  }
  function join(x, y, n) {
    let u = x.size / 4 / n,
      v = y.size / 4 / n;
    return op(
      n * (u + v),
      [x, y],
      `select(b[r*${v}u+j-${u}u],a[r*${u}u+j],j<${u}u)`,
      `let r=i/${u + v}u;let j=i%${u + v}u;`,
    );
  }
  async function textEncoder() {
    await load(["model.embed_tokens."]);
    let ids = put(Float32Array.from(tokens));
    let x = op(
      T * 2560,
      [ids, W("model.embed_tokens.weight")],
      bf("b", "j"),
      "let j=u32(a[i/2560u])*2560u+i%2560u;",
    );
    await flush(x);
    clear();
    let states = [];
    for (let i = 0; i < 27; i++) {
      let p = "model.layers." + i + ".",
        u = p + "self_attn.",
        f = p + "mlp.";
      await load([p]);
      let y = norm(x, 2560, p + "input_layernorm");
      let q = rope(norm(mm(y, u + "q_proj", T), 128, u + "q_norm"), 32, true);
      let k = rope(norm(mm(y, u + "k_proj", T), 128, u + "k_norm"), 8, true);
      x = add(
        x,
        mm(
          att(q, k, mm(y, u + "v_proj", T), T, 32, 128, true),
          u + "o_proj",
          T,
        ),
      );
      y = norm(x, 2560, p + "post_attention_layernorm");
      x = add(
        x,
        mm(
          op(
            T * 9728,
            [mm(y, f + "gate_proj", T), mm(y, f + "up_proj", T)],
            "silu(a[i])*b[i]",
          ),
          f + "down_proj",
          T,
        ),
      );
      if ((i + 1) % 9 == 0) {
        states.push(x);
        status("Reading your description · " + (i + 1) + "/27");
      }
      await flush(x, ...states);
      clear();
    }
    return join(join(states[0], states[1], T), states[2], T);
  }
  function gated(x, y, m, offset) {
    return op(x.size / 4, [x, y, m], `a[i]+b[i]*c[${offset}u+i%3072u]`);
  }
  function swiglu(x, k) {
    return op(
      x.size / 8,
      [x],
      `silu(a[j])*a[j+${k}u]`,
      `let j=i/${k}u*${k * 2}u+i%${k}u;`,
    );
  }
  async function flux(z, prompt, sigma) {
    let t = put(
      Float32Array.from({ length: 256 }, (_, i) =>
        (i < 128 ? Math.cos : Math.sin)(
          1000 * sigma * 10000 ** (-(i % 128) / 128),
        ),
      ),
    );
    let te = "time_guidance_embed.timestep_embedder.",
      emb = silu(mm(silu(mm(t, te + "linear_1", 1)), te + "linear_2", 1));
    let mi = mm(emb, "double_stream_modulation_img.linear", 1),
      mt = mm(emb, "double_stream_modulation_txt.linear", 1),
      ms = mm(emb, "single_stream_modulation.linear", 1),
      fin = mm(emb, "norm_out.linear", 1);
    let img = mm(referenceTokens ? cat(z, referenceTokens) : z, "x_embedder", imageTokens),
      txt = mm(prompt, "context_embedder", T);
    for (let i = 0; i < 5; i++) {
      let p = "transformer_blocks." + i + ".",
        r = p + "attn.",
        a = norm(txt, D, null, mt),
        b = norm(img, D, null, mi);
      function both(k) {
        let u = mm(a, r + "add_" + k + "_proj", T),
          v = mm(b, r + "to_" + k, imageTokens);
        return k == "v"
          ? cat(u, v)
          : rope(
              cat(
                norm(u, 128, r + "norm_added_" + k),
                norm(v, 128, r + "norm_" + k),
              ),
              24,
            );
      }
      let y = att(both("q"), both("k"), both("v"), L, 24);
      function FF(x, m, o, n, h, f) {
        x = gated(x, mm(cut(y, o, n * D), r + h, n), m, D * 2);
        let z = swiglu(
          mm(norm(x, D, null, m, D * 3), p + f + ".linear_in", n),
          D * 3,
        );
        return gated(x, mm(z, p + f + ".linear_out", n), m, D * 5);
      }
      txt = FF(txt, mt, 0, T, "to_add_out", "ff_context");
      img = FF(img, mi, T * D, imageTokens, "to_out.0", "ff");
      await flush(z, prompt, mi, mt, ms, fin, img, txt, positions, referenceTokens);
    }
    let x = cat(txt, img);
    for (let i = 0; i < 20; i++) {
      let p = "single_transformer_blocks." + i + ".attn.",
        v = mm(norm(x, D, null, ms), p + "to_qkv_mlp_proj", L);
      const Q = (j, k) =>
        rope(norm(columns(v, D * 9, j * D, D), 128, p + "norm_" + k), 24);
      let y = att(Q(0, "q"), Q(1, "k"), columns(v, D * 9, D * 2, D), L, 24);
      let ff = swiglu(columns(v, D * 9, 3 * D, 6 * D), 3 * D);
      x = gated(x, mm(join(y, ff, L), p + "to_out", L), ms, D * 2);
      await flush(z, prompt, ms, fin, x, positions, referenceTokens);
    }
    return mm(norm(cut(x, T * D, N * D), D, null, fin, 0, true), "proj_out", N);
  }
  async function decode(z) {
    await load(["decoder.", "post_quant_conv.", "bn."]);
    let cols = gridWidth * 2,
      rows = gridHeight * 2,
      c = 512;
    let x = op(
      N * 128,
      [z, W("bn.running_mean"), W("bn.running_var")],
      `a[r*128u+j]*sqrt(${bf("c", "j")}+0.0001)+${bf("b", "j")}`,
      `let px=i/32u;let y=px/${cols}u;let col=px%${cols}u;let j=i%32u*4u+y%2u*2u+col%2u;let r=y/2u*${gridWidth}u+col/2u;`,
    );
    const conv = (x, name) => mm(x, name, cols * rows, cols);
    x = conv(conv(x, "post_quant_conv"), "decoder.conv_in");
    async function block(name) {
      let y = conv(
        norm(x, c, name + ".norm1", null, 0, false, 32, true),
        name + ".conv1",
      );
      let next = meta[name + ".conv1.weight"][0][0];
      y = conv(
        norm(y, next, name + ".norm2", null, 0, false, 32, true),
        name + ".conv2",
      );
      x = add(next != c ? conv(x, name + ".conv_shortcut") : x, y);
      c = next;
      await flush(x);
    }
    await block("decoder.mid_block.resnets.0");
    let p = "decoder.mid_block.attentions.0.",
      y = norm(x, c, p + "group_norm", null, 0, false, 32);
    x = add(
      x,
      conv(
        att(
          conv(y, p + "to_q"),
          conv(y, p + "to_k"),
          conv(y, p + "to_v"),
          cols * rows,
          1,
          512,
        ),
        p + "to_out.0",
      ),
    );
    await block("decoder.mid_block.resnets.1");
    for (let i = 0; i < 4; i++) {
      let u = "decoder.up_blocks." + i + ".";
      for (let j = 0; j < 3; j++) await block(u + "resnets." + j);
      if (i < 3) {
        cols *= 2;
        rows *= 2;
        x = conv(
          op(
            cols * rows * c,
            [x],
            `a[((i/${c * cols * 2}u)*${cols / 2}u+(i/${c * 2}u)%${cols / 2}u)*${c}u+i%${c}u]`,
          ),
          u + "upsamplers.0.conv",
        );
        await flush(x);
      }
    }
    return conv(
      norm(x, c, "decoder.conv_norm_out", null, 0, false, 32, true),
      "decoder.conv_out",
    );
  }
  async function draw(z) {
    let x = await read(await decode(z));
    if (x.length !== width * height * 3) throw Error("Unexpected image dimensions.");
    if (!x.every(Number.isFinite)) throw Error("non-finite RGB");
    let cn = new OffscreenCanvas(width, height);
    let ctx = cn.getContext("2d"),
      im = ctx.createImageData(width, height);
    for (let i = 0; i < width * height; i++) {
      for (let j = 0; j < 3; j++)
        im.data[i * 4 + j] = (1 + x[i * 3 + j]) * 127.5;
      im.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(im, 0, 0);
    return cn.convertToBlob({ type: "image/png" });
  }
  async function main() {
    let prompt = await textEncoder();
    await flush(prompt);
    clear();
    if (picture) {
      status("Reading your picture…");
      referenceTokens = await self.fluxEdit.encode(picture, {
        load, put, mm, norm, add, att, flush: (...keep) => flush(prompt, ...keep),
        read, op, bf, W, meta,
      });
      positions = put(self.fluxEdit.positions(T, gridWidth, gridHeight, picture));
      clear();
    }
    let seed = crypto.getRandomValues(new Uint32Array(1))[0],
      rand = () =>
        ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) + 1) /
        4294967297;
    let z = put(
      Float32Array.from(
        { length: N * 128 },
        () => Math.sqrt(-2 * Math.log(rand())) * Math.cos(2 * Math.PI * rand()),
      ),
    );
    status("Preparing image…");
    await load([
      "context_embedder.",
      "x_embedder.",
      "single_",
      "double_",
      "time_guidance_",
      "proj_out.",
      "norm_out.",
      "transformer_blocks.",
    ]);
    let a = 0.0000873809524 * N + 1.89833333,
      b = 0.00016927 * N + 0.45666666,
      mu = a + ((4 - 10) * (b - a)) / 190;
    let sigmas = [1, 0.75, 0.5, 0.25, 0].map((t) =>
      t ? Math.exp(mu) / (Math.exp(mu) + 1 / t - 1) : 0,
    );
    for (let i = 0; i < 4; i++) {
      status("Drawing · Step " + (i + 1) + " of 4");
      let v = await flux(z, prompt, sigmas[i]);
      z = op(N * 128, [z, v], `a[i]+b[i]*(${sigmas[i + 1] - sigmas[i]})`);
      await flush(z, prompt, positions, referenceTokens);
      let ar = await read(z);
      if (!ar.every(Number.isFinite)) throw Error("non-finite");
    }
    clear();
    status("Finishing image…");
    return draw(z);
  }
  try {
    const blob = await main();
    if (session.error) throw session.error;
    postMessage({ blob, width, height, ...(width === height && {size:width}), stored: true, ready: true, resident: retain, reused });
  } finally {
    for (const b of temps) b.destroy();
    if (!retain) release();
  }
}
