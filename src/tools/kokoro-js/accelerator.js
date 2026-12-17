// Optional WebGL 2 integer matrix product. Rows are stored along k (4 uint8 per
// RGBA8UI texel) for zero-copy upload whenever k % 4 === 0, computed in 4x4
// int32 blocks, interleaved into a single attachment, and read back via PBO.
import { emitRecord, errInfo } from "./telemetry.js";

const MIN_OPS = 4000000;
const POOL_SLOTS = 8;
const MAX_POOL_BYTES = 96 * 1024 * 1024;
const MAX_CACHED_TEXTURES = 128;
const MAX_CACHED_BYTES = 96 * 1024 * 1024;
const MAX_SINGLE_CACHE_BYTES = 16 * 1024 * 1024;
const MAX_SCRATCH_BYTES = 16 * 1024 * 1024;
const MAX_OUT_INTS = 8 * 1024 * 1024;
const MAX_PBO_BYTES = 32 * 1024 * 1024;
// Textures are cached by array identity, so only pass a flag for an operand
// whose array is never refilled. Model weights qualify; graph activations do
// not, because the graph reuses their buffers within a synthesis.
export const CACHE_ROWS = 1;
export const CACHE_COLS = 2;

const vertex = `#version 300 es
void main() {
  vec2 v=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
  gl_Position=vec4(v*2.-1.,0.,1.);
}`;

const fragment4x4 = `#version 300 es
precision highp int;
uniform highp usampler2D rows;
uniform highp usampler2D cols;
uniform int inner, rowZero, colZero;
layout(location=0) out ivec4 a;
layout(location=1) out ivec4 b;
layout(location=2) out ivec4 c;
layout(location=3) out ivec4 d;
void main() {
  ivec2 p=ivec2(gl_FragCoord.xy);
  int r0=p.y<<2;
  a=b=c=d=ivec4(0);
  int k4=inner>>2;
  for(int kt=0;kt<k4;kt++) {
    int k=kt<<2;
    ivec4 u0=ivec4(texelFetch(rows,ivec2(kt,r0),0))-rowZero;
    ivec4 u1=ivec4(texelFetch(rows,ivec2(kt,r0+1),0))-rowZero;
    ivec4 u2=ivec4(texelFetch(rows,ivec2(kt,r0+2),0))-rowZero;
    ivec4 u3=ivec4(texelFetch(rows,ivec2(kt,r0+3),0))-rowZero;
    ivec4 v0=ivec4(texelFetch(cols,ivec2(p.x,k),0))-colZero;
    ivec4 v1=ivec4(texelFetch(cols,ivec2(p.x,k+1),0))-colZero;
    ivec4 v2=ivec4(texelFetch(cols,ivec2(p.x,k+2),0))-colZero;
    ivec4 v3=ivec4(texelFetch(cols,ivec2(p.x,k+3),0))-colZero;
    a+=u0.x*v0+u0.y*v1+u0.z*v2+u0.w*v3;
    b+=u1.x*v0+u1.y*v1+u1.z*v2+u1.w*v3;
    c+=u2.x*v0+u2.y*v1+u2.z*v2+u2.w*v3;
    d+=u3.x*v0+u3.y*v1+u3.z*v2+u3.w*v3;
  }
  int rem=inner&3;
  if(rem>0) {
    int k=k4<<2;
    ivec4 u0=ivec4(texelFetch(rows,ivec2(k4,r0),0))-rowZero;
    ivec4 u1=ivec4(texelFetch(rows,ivec2(k4,r0+1),0))-rowZero;
    ivec4 u2=ivec4(texelFetch(rows,ivec2(k4,r0+2),0))-rowZero;
    ivec4 u3=ivec4(texelFetch(rows,ivec2(k4,r0+3),0))-rowZero;
    ivec4 v0=ivec4(texelFetch(cols,ivec2(p.x,k),0))-colZero;
    ivec4 v1=rem>1?ivec4(texelFetch(cols,ivec2(p.x,k+1),0))-colZero:ivec4(0);
    ivec4 v2=rem>2?ivec4(texelFetch(cols,ivec2(p.x,k+2),0))-colZero:ivec4(0);
    a+=u0.x*v0+u0.y*v1+u0.z*v2;
    b+=u1.x*v0+u1.y*v1+u1.z*v2;
    c+=u2.x*v0+u2.y*v1+u2.z*v2;
    d+=u3.x*v0+u3.y*v1+u3.z*v2;
  }
}`;

const fragmentPack = `#version 300 es
precision highp int;
uniform highp isampler2D t0, t1, t2, t3;
layout(location=0) out ivec4 o;
void main() {
  ivec2 p=ivec2(gl_FragCoord.xy);
  int r=p.y&3;
  ivec2 q=ivec2(p.x,p.y>>2);
  if(r==0) o=texelFetch(t0,q,0);
  else if(r==1) o=texelFetch(t1,q,0);
  else if(r==2) o=texelFetch(t2,q,0);
  else o=texelFetch(t3,q,0);
}`;

function compile(gl, fsSource) {
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fsSource],
  ]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  return program;
}

function setup() {
  const gl = new OffscreenCanvas(1, 1).getContext("webgl2", {
    failIfMajorPerformanceCaveat: true,
    antialias: false,
  });
  if (!gl) return null;

  const prog4 = compile(gl, fragment4x4);
  const progPack = compile(gl, fragmentPack);
  if (!prog4 || !progPack) {
    failure = "shader_compile";
    return null;
  }

  gl.useProgram(prog4);
  gl.uniform1i(gl.getUniformLocation(prog4, "rows"), 0);
  gl.uniform1i(gl.getUniformLocation(prog4, "cols"), 1);
  const locInner = gl.getUniformLocation(prog4, "inner");
  const locRowZero = gl.getUniformLocation(prog4, "rowZero");
  const locColZero = gl.getUniformLocation(prog4, "colZero");
  let lastInner = -1;
  let lastRowZero = 1e9;
  let lastColZero = 1e9;

  gl.useProgram(progPack);
  for (let i = 0; i < 4; i++) gl.uniform1i(gl.getUniformLocation(progPack, "t" + i), 2 + i);

  const max = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  const buffers = [0, 1, 2, 3].map((i) => gl.COLOR_ATTACHMENT0 + i);
  const hasPbo =
    typeof gl.createBuffer === "function" &&
    typeof gl.bindBuffer === "function" &&
    typeof gl.bufferData === "function" &&
    typeof gl.bufferSubData === "function" &&
    typeof gl.getBufferSubData === "function" &&
    Boolean(gl.PIXEL_PACK_BUFFER) &&
    Boolean(gl.PIXEL_UNPACK_BUFFER);
  const uploadPbo = hasPbo ? gl.createBuffer() : null;
  const readPbo = hasPbo ? gl.createBuffer() : null;
  let uploadPboBytes = 0;
  let readPboBytes = 0;

  let boundTex0 = null;
  let boundTex1 = null;
  let boundPackDrawSlot = null;
  let scratchPacked = new Uint8Array(0);
  let scratchOut = new Int32Array(0);

  function initTex(unit, tex) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (unit === 0) boundTex0 = tex;
    else if (unit === 1) boundTex1 = tex;
  }

  function bindInputTex(unit, tex) {
    if (unit === 0) {
      if (boundTex0 === tex) return;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      boundTex0 = tex;
    } else {
      if (boundTex1 === tex) return;
      gl.activeTexture(gl.TEXTURE0 + 1);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      boundTex1 = tex;
    }
  }

  function makeTexPool() {
    const pool = [];
    let poolBytes = 0;
    let tick = 0;
    return (unit, w, h) => {
      let best = null;
      for (let i = 0; i < pool.length; i++) {
        const s = pool[i];
        if (s.w >= w && s.h >= h && (!best || s.bytes < best.bytes)) best = s;
      }
      if (best) {
        best.used = ++tick;
        bindInputTex(unit, best.tex);
        return false;
      }
      const needed = w * h * 4;
      let slot;
      if (pool.length < POOL_SLOTS && (pool.length === 0 || poolBytes + needed <= MAX_POOL_BYTES)) {
        const tex = gl.createTexture();
        initTex(unit, tex);
        slot = { tex, w: 0, h: 0, bytes: 0, used: ++tick };
        pool.push(slot);
      } else {
        slot = pool[0];
        for (let i = 1; i < pool.length; i++) if (pool[i].used < slot.used) slot = pool[i];
        slot.used = ++tick;
        bindInputTex(unit, slot.tex);
      }
      poolBytes += needed - slot.bytes;
      slot.w = w;
      slot.h = h;
      slot.bytes = needed;
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8UI, w, h, 0, gl.RGBA_INTEGER, gl.UNSIGNED_BYTE, null);
      return true;
    };
  }

  const rowsPool = makeTexPool();
  const colsPool = makeTexPool();

  // Bounded 2nd-sight WeakMap + LRU cache for static weight textures (rows & cols).
  const canWeakRef = typeof WeakRef === "function";
  const seenRows = new WeakSet();
  const seenCols = new WeakSet();
  const cachedRows = new WeakMap();
  const cachedCols = new WeakMap();
  const cacheLru = new Set();
  let cachedBytes = 0;

  function evictCache(neededBytes) {
    if (canWeakRef) {
      for (const entry of cacheLru) {
        if (entry.ref.deref() === undefined) {
          gl.deleteTexture(entry.tex);
          cacheLru.delete(entry);
          cachedBytes -= entry.bytes;
          if (boundTex0 === entry.tex) boundTex0 = null;
          if (boundTex1 === entry.tex) boundTex1 = null;
        }
      }
    }
    while (cacheLru.size >= MAX_CACHED_TEXTURES || (cacheLru.size > 0 && cachedBytes + neededBytes > MAX_CACHED_BYTES)) {
      const oldest = cacheLru.values().next().value;
      gl.deleteTexture(oldest.tex);
      cacheLru.delete(oldest);
      cachedBytes -= oldest.bytes;
      const owner = canWeakRef ? oldest.ref.deref() : oldest.ref;
      if (owner) (oldest.kind === 0 ? cachedRows : cachedCols).delete(owner);
      if (boundTex0 === oldest.tex) boundTex0 = null;
      if (boundTex1 === oldest.tex) boundTex1 = null;
    }
  }

  function removeCacheEntry(map, arr, entry) {
    gl.deleteTexture(entry.tex);
    cacheLru.delete(entry);
    cachedBytes -= entry.bytes;
    map.delete(arr);
    if (boundTex0 === entry.tex) boundTex0 = null;
    if (boundTex1 === entry.tex) boundTex1 = null;
  }

  function uploadBytes(unit, w, h, data, byteLen) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    if (uploadPbo && byteLen <= MAX_PBO_BYTES) {
      let alloc = false;
      gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, uploadPbo);
      if (byteLen > uploadPboBytes) {
        uploadPboBytes = byteLen;
        gl.bufferData(gl.PIXEL_UNPACK_BUFFER, uploadPboBytes, gl.STREAM_DRAW);
        alloc = true;
      }
      gl.bufferSubData(gl.PIXEL_UNPACK_BUFFER, 0, data, 0, byteLen);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA_INTEGER, gl.UNSIGNED_BYTE, 0);
      gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null);
      return alloc;
    }
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA_INTEGER, gl.UNSIGNED_BYTE, data, 0);
    return false;
  }

  function prepareRowsData(rows, m, k, kw) {
    if ((k & 3) === 0) return rows;
    const stride = kw << 2;
    const needed = m * stride;
    let buf;
    if (needed <= MAX_SCRATCH_BYTES) {
      if (scratchPacked.length < needed) scratchPacked = new Uint8Array(needed);
      buf = scratchPacked;
    } else {
      buf = new Uint8Array(needed);
    }
    for (let i = 0, src = 0, dst = 0; i < m; i++, src += k, dst += stride) {
      buf.set(rows.subarray(src, src + k), dst);
    }
    return buf;
  }

  // Bounded LRU FBO pool so alternating Kokoro decoder shapes never reallocate or stall.
  const fboPool = [];
  let fboPoolBytes = 0;
  let fboTick = 0;

  function acquireFbo(w, h, paddedM) {
    let best = null;
    for (let i = 0; i < fboPool.length; i++) {
      const s = fboPool[i];
      if (s.w >= w && s.h >= h && s.m >= paddedM && (!best || s.bytes < best.bytes)) best = s;
    }
    if (best) {
      best.used = ++fboTick;
      return { slot: best, allocated: false };
    }
    const needed = (w * h * 4 + w * paddedM) * 16;
    let slot;
    if (fboPool.length < POOL_SLOTS && (fboPool.length === 0 || fboPoolBytes + needed <= MAX_POOL_BYTES)) {
      const drawFbo = gl.createFramebuffer();
      const drawTexs = Array.from({ length: 4 }, (_, i) => {
        const tex = gl.createTexture();
        initTex(2 + i, tex);
        return tex;
      });
      gl.bindFramebuffer(gl.FRAMEBUFFER, drawFbo);
      drawTexs.forEach((tex, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, buffers[i], gl.TEXTURE_2D, tex, 0));
      gl.drawBuffers(buffers);
      const packTex = gl.createTexture();
      initTex(6, packTex);
      const packFbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, packFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, packTex, 0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
      slot = { drawFbo, drawTexs, packFbo, packTex, w: 0, h: 0, m: 0, bytes: 0, used: ++fboTick };
      fboPool.push(slot);
    } else {
      slot = fboPool[0];
      for (let i = 1; i < fboPool.length; i++) if (fboPool[i].used < slot.used) slot = fboPool[i];
      slot.used = ++fboTick;
      if (boundPackDrawSlot === slot) boundPackDrawSlot = null;
    }
    fboPoolBytes += needed - slot.bytes;
    slot.w = w;
    slot.h = h;
    slot.m = paddedM;
    slot.bytes = needed;
    for (let i = 0; i < 4; i++) {
      gl.activeTexture(gl.TEXTURE0 + 2 + i);
      gl.bindTexture(gl.TEXTURE_2D, slot.drawTexs[i]);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32I, w, h, 0, gl.RGBA_INTEGER, gl.INT, null);
    }
    boundPackDrawSlot = slot;
    gl.bindFramebuffer(gl.FRAMEBUFFER, slot.drawFbo);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return null;
    gl.activeTexture(gl.TEXTURE0 + 6);
    gl.bindTexture(gl.TEXTURE_2D, slot.packTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32I, w, paddedM, 0, gl.RGBA_INTEGER, gl.INT, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, slot.packFbo);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return null;
    return { slot, allocated: true };
  }

  return (rows, getCols, rowZero, colZero, y, m, k, n, cacheable) => {
    const width = (n + 3) >> 2;
    const height = (m + 3) >> 2;
    const kw = (k + 3) >> 2;
    const paddedM = height << 2;
    if (Math.max(paddedM, k, width) > max) return -1;
    if (gl.isContextLost()) {
      failure = "invalid_state";
      return 0;
    }

    const cols = getCols();
    let needErrorCheck = false;

    // 1. Rows texture (unit 0): reuse static cached weight texture or pooled scratch texture.
    const rowBytes = m * kw * 4;
    const cacheRows = (cacheable & CACHE_ROWS) !== 0;
    let cachedRow = cacheRows ? cachedRows.get(rows) : undefined;
    if (cachedRow && (cachedRow.d1 !== m || cachedRow.d2 !== k)) {
      removeCacheEntry(cachedRows, rows, cachedRow);
      cachedRow = undefined;
    }
    if (cachedRow) {
      cacheLru.delete(cachedRow);
      cacheLru.add(cachedRow);
      bindInputTex(0, cachedRow.tex);
    } else {
      const rSrc = prepareRowsData(rows, m, k, kw);
      if (cacheRows && rowBytes <= MAX_SINGLE_CACHE_BYTES && seenRows.has(rows)) {
        const texBytes = paddedM * kw * 4;
        evictCache(texBytes);
        const tex = gl.createTexture();
        initTex(0, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8UI, kw, paddedM, 0, gl.RGBA_INTEGER, gl.UNSIGNED_BYTE, null);
        uploadBytes(0, kw, m, rSrc, rowBytes);
        const entry = {
          ref: canWeakRef ? new WeakRef(rows) : rows,
          tex,
          kind: 0,
          d1: m,
          d2: k,
          bytes: texBytes,
        };
        cachedRows.set(rows, entry);
        cacheLru.add(entry);
        cachedBytes += texBytes;
        needErrorCheck = true;
      } else {
        if (cacheRows && rowBytes <= MAX_SINGLE_CACHE_BYTES) seenRows.add(rows);
        if (rowsPool(0, kw, paddedM)) needErrorCheck = true;
        if (uploadBytes(0, kw, m, rSrc, rowBytes)) needErrorCheck = true;
      }
    }

    // 2. Cols texture (unit 1): reuse cached static cols (e.g. if caller caches MatMul weights) or pool.
    const colBytes = width * k * 4;
    const cacheCols = (cacheable & CACHE_COLS) !== 0;
    let cachedCol = cacheCols ? cachedCols.get(cols) : undefined;
    if (cachedCol && (cachedCol.d1 !== width || cachedCol.d2 !== k)) {
      removeCacheEntry(cachedCols, cols, cachedCol);
      cachedCol = undefined;
    }
    if (cachedCol) {
      cacheLru.delete(cachedCol);
      cacheLru.add(cachedCol);
      bindInputTex(1, cachedCol.tex);
    } else if (cacheCols && colBytes <= MAX_SINGLE_CACHE_BYTES && seenCols.has(cols)) {
      evictCache(colBytes);
      const tex = gl.createTexture();
      initTex(1, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8UI, width, k, 0, gl.RGBA_INTEGER, gl.UNSIGNED_BYTE, null);
      uploadBytes(1, width, k, cols, colBytes);
      const entry = {
        ref: canWeakRef ? new WeakRef(cols) : cols,
        tex,
        kind: 1,
        d1: width,
        d2: k,
        bytes: colBytes,
      };
      cachedCols.set(cols, entry);
      cacheLru.add(entry);
      cachedBytes += colBytes;
      needErrorCheck = true;
    } else {
      if (cacheCols && colBytes <= MAX_SINGLE_CACHE_BYTES) seenCols.add(cols);
      if (colsPool(1, width, k)) needErrorCheck = true;
      if (uploadBytes(1, width, k, cols, colBytes)) needErrorCheck = true;
    }

    // 3. Acquire pooled FBO.
    const fboRes = acquireFbo(width, height, paddedM);
    if (!fboRes) {
      failure = "not_supported";
      return 0;
    }
    const { slot } = fboRes;
    if (fboRes.allocated) needErrorCheck = true;

    // 4. Compute 4x4 MRT pass, then interleave rows into a single RGBA32I target for 1x readback.
    gl.bindFramebuffer(gl.FRAMEBUFFER, slot.drawFbo);
    gl.useProgram(prog4);
    if (k !== lastInner) {
      gl.uniform1i(locInner, k);
      lastInner = k;
    }
    if (rowZero !== lastRowZero) {
      gl.uniform1i(locRowZero, rowZero);
      lastRowZero = rowZero;
    }
    if (colZero !== lastColZero) {
      gl.uniform1i(locColZero, colZero);
      lastColZero = colZero;
    }
    gl.viewport(0, 0, width, height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    if (boundPackDrawSlot !== slot) {
      for (let i = 0; i < 4; i++) {
        gl.activeTexture(gl.TEXTURE0 + 2 + i);
        gl.bindTexture(gl.TEXTURE_2D, slot.drawTexs[i]);
      }
      boundPackDrawSlot = slot;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, slot.packFbo);
    gl.useProgram(progPack);
    gl.viewport(0, 0, width, m);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 5. Single readback via PBO (or direct readPixels fallback).
    const outInts = width * m * 4;
    const outBytes = outInts * 4;
    let out;
    if (outInts <= MAX_OUT_INTS) {
      if (scratchOut.length < outInts) scratchOut = new Int32Array(outInts);
      out = scratchOut;
    } else {
      out = new Int32Array(outInts);
    }
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    if (readPbo && outBytes <= MAX_PBO_BYTES) {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, readPbo);
      if (outBytes > readPboBytes) {
        readPboBytes = outBytes;
        gl.bufferData(gl.PIXEL_PACK_BUFFER, readPboBytes, gl.STREAM_READ);
        needErrorCheck = true;
      }
      gl.readPixels(0, 0, width, m, gl.RGBA_INTEGER, gl.INT, 0);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, out, 0, outInts);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    } else {
      gl.readPixels(0, 0, width, m, gl.RGBA_INTEGER, gl.INT, out);
    }

    if (gl.isContextLost()) {
      failure = "invalid_state";
      return 0;
    }
    if (needErrorCheck && gl.getError() !== gl.NO_ERROR) {
      failure = "inference_failed";
      return 0;
    }

    // 6. Linear unpack to y.
    const stride = width * 4;
    if (n === stride) {
      y.set(out.subarray(0, m * n));
    } else {
      for (let j = 0, src = 0, dst = 0; j < m; j++, src += stride, dst += n) {
        y.set(out.subarray(src, src + n), dst);
      }
    }
    return 1;
  };
}

// Why the WebGL 2 path stopped, as an ERROR_CODES reason. Set only on a
// failure path, then reported once when the engine moves to the CPU.
let failure;

// One telemetry record each time the engine moves from WebGL 2 to the CPU.
// The math result is the same either way. WebGL exposes no GPU vendor
// without a debug extension, which this engine does not query.
function fellBack(code, error) {
  emitRecord({
    type: "td", kind: "model_load", model_id: "kokoro", stage: "fallback",
    fields: { backend: "javascript", fallback: true },
    err: { ...(error ? errInfo(error) : { name: "Error" }), code },
  });
}

let run;
export function accelerated(rows, cols, rowZero, colZero, y, m, k, n, cacheable = 0) {
  if (m * k * n < MIN_OPS) return false;
  let error;
  try {
    if (run === undefined) {
      failure = undefined;
      run = typeof OffscreenCanvas === "undefined" ? null : setup();
      // A browser without WebGL 2 is ordinary, so only a broken setup counts.
      if (!run && failure) fellBack(failure);
    }
    if (!run) return false;
    const status = run(rows, cols, rowZero, colZero, y, m, k, n, cacheable);
    if (status === 1) return true;
    if (status === -1) {
      y.fill(0);
      return false;
    }
  } catch (caught) {
    error = caught;
  }
  y.fill(0);
  // `run` is undefined here when setup itself threw.
  if (run !== null) fellBack(error ? (error.name === "RangeError" ? "out_of_memory" : "inference_failed") : failure || "inference_failed", error);
  run = null;
  return false;
}
