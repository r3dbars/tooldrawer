import test from "node:test";
import assert from "node:assert/strict";

function makeBuf(len, seed) {
  const a = new Uint8Array(len);
  let s = seed | 0;
  for (let i = 0; i < len; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) | 0;
    a[i] = (s >>> 24) & 255;
  }
  return a;
}

function cpuMatmul(rows, colsPadded, rowZero, colZero, m, k, n) {
  const width = Math.ceil(n / 4) * 4;
  const out = new Float32Array(m * n);
  for (let i = 0; i < m; i++) {
    const oRow = i * n;
    const rRow = i * k;
    for (let p = 0; p < k; p++) {
      const v = rows[rRow + p] - rowZero;
      if (v === 0) continue;
      const cRow = p * width;
      for (let j = 0; j < n; j++) out[oRow + j] += v * (colsPadded[cRow + j] - colZero);
    }
  }
  return out;
}

function createMockWebGL2(opts = {}) {
  const maxTexSize = opts.maxTexSize ?? 16384;
  const enablePbo = opts.enablePbo ?? true;
  const stats = {
    getUniformLocation: 0,
    uniform1i: 0,
    checkFramebufferStatus: 0,
    texImage2D: 0,
    texSubImage2D: 0,
    createTexture: 0,
    deleteTexture: 0,
    bindTexture: 0,
    bufferData: 0,
    bufferSubData: 0,
    getBufferSubData: 0,
    drawArrays: 0,
    readPixels: 0,
    getError: 0,
    isContextLost: 0,
    viewport: 0,
  };

  let contextLost = false;
  let errorCode = 0;
  let fbStatus = 0x8cd5;
  const failLink = Boolean(opts.failLink);
  let activeUnit = 0;
  let activeProgram = null;
  let boundFbo = null;
  let boundPackPbo = null;
  let boundUnpackPbo = null;
  let vp = { x: 0, y: 0, w: 0, h: 0 };
  const boundTex = new Map();
  let nextId = 1;

  function detectKind(src) {
    if (src.includes("isampler2D")) return "pack";
    return "mm4x4";
  }

  const gl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    LINK_STATUS: 0x8b82,
    MAX_TEXTURE_SIZE: 0x0d33,
    TEXTURE0: 0x84c0,
    TEXTURE_2D: 0x0de1,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    CLAMP_TO_EDGE: 0x812f,
    NEAREST: 0x2600,
    FRAMEBUFFER: 0x8d40,
    COLOR_ATTACHMENT0: 0x8ce0,
    RGBA8UI: 0x8d7c,
    RGBA32I: 0x8d82,
    RGBA_INTEGER: 0x8d99,
    UNSIGNED_BYTE: 0x1401,
    INT: 0x1404,
    FRAMEBUFFER_COMPLETE: 0x8cd5,
    FRAMEBUFFER_INCOMPLETE_ATTACHMENT: 0x8cd6,
    TRIANGLES: 0x0004,
    NO_ERROR: 0,
    INVALID_OPERATION: 0x0502,
    OUT_OF_MEMORY: 0x0505,

    createProgram: () => ({ id: nextId++, kind: null, uniforms: {}, locs: new Map() }),
    createShader: (type) => ({ type, src: "" }),
    shaderSource: (s, src) => {
      s.src = src;
    },
    compileShader: () => {},
    attachShader: (prog, s) => {
      if (s.type === gl.FRAGMENT_SHADER) prog.kind = detectKind(s.src);
    },
    deleteShader: () => {},
    linkProgram: () => {},
    getProgramParameter: (_p, pname) => (pname === 0x8b82 ? !failLink : 1),
    useProgram: (p) => {
      activeProgram = p;
    },
    getUniformLocation: (p, name) => {
      stats.getUniformLocation++;
      if (!p.locs.has(name)) p.locs.set(name, { prog: p, name });
      return p.locs.get(name);
    },
    uniform1i: (loc, val) => {
      stats.uniform1i++;
      if (loc && loc.prog) loc.prog.uniforms[loc.name] = val;
    },
    getParameter: (pname) => (pname === 0x0d33 ? maxTexSize : 0),
    createTexture: () => {
      stats.createTexture++;
      return { id: nextId++, w: 0, h: 0, internalFormat: 0, data: null, deleted: false };
    },
    deleteTexture: (tex) => {
      stats.deleteTexture++;
      if (tex) tex.deleted = true;
    },
    activeTexture: (unit) => {
      activeUnit = unit - 0x84c0;
    },
    bindTexture: (_target, tex) => {
      stats.bindTexture++;
      boundTex.set(activeUnit, tex);
    },
    texParameteri: () => {},
    createFramebuffer: () => ({ id: nextId++, attachments: new Map(), readBuf: 0x8ce0 }),
    bindFramebuffer: (_target, fbo) => {
      boundFbo = fbo;
    },
    framebufferTexture2D: (_target, att, _texTarget, tex) => {
      boundFbo.attachments.set(att, tex);
    },
    drawBuffers: () => {},
    texImage2D: (_target, _level, internalFormat, w, h, _border, _format, _type, data) => {
      stats.texImage2D++;
      const tex = boundTex.get(activeUnit);
      if (!tex) throw new Error("No texture bound on unit " + activeUnit);
      tex.w = w;
      tex.h = h;
      tex.internalFormat = internalFormat;
      if (internalFormat === gl.RGBA8UI) {
        tex.data = new Uint8Array(w * h * 4);
        if (data) tex.data.set(data.subarray(0, w * h * 4));
      } else if (internalFormat === gl.RGBA32I) {
        tex.data = new Int32Array(w * h * 4);
      } else {
        throw new Error("Unsupported internalFormat: " + internalFormat);
      }
    },
    texSubImage2D: (_target, _level, xoff, yoff, w, h, _format, _type, dataOrOffset, srcOffset = 0) => {
      stats.texSubImage2D++;
      const tex = boundTex.get(activeUnit);
      if (!tex || !tex.data) throw new Error("texSubImage2D on unallocated texture");
      if (xoff < 0 || yoff < 0 || xoff + w > tex.w || yoff + h > tex.h) {
        errorCode = gl.INVALID_OPERATION;
        throw new Error(`texSubImage2D OOB (${xoff},${yoff},${w},${h}) vs (${tex.w},${tex.h})`);
      }
      const len = w * h * 4;
      const srcBytes =
        typeof dataOrOffset === "number"
          ? boundUnpackPbo.data.subarray(dataOrOffset, dataOrOffset + len)
          : dataOrOffset.subarray(srcOffset, srcOffset + len);
      if (xoff === 0 && w === tex.w) {
        tex.data.set(srcBytes, yoff * tex.w * 4);
      } else {
        for (let row = 0; row < h; row++) {
          const s = row * w * 4;
          const d = ((yoff + row) * tex.w + xoff) * 4;
          tex.data.set(srcBytes.subarray(s, s + w * 4), d);
        }
      }
    },
    checkFramebufferStatus: () => {
      stats.checkFramebufferStatus++;
      return fbStatus;
    },
    viewport: (x, y, w, h) => {
      stats.viewport++;
      vp = { x, y, w, h };
    },
    drawArrays: () => {
      stats.drawArrays++;
      if (opts.skipCompute) return;
      const u = activeProgram.uniforms;
      if (activeProgram.kind === "pack") {
        const ts = [0, 1, 2, 3].map((i) => boundTex.get(u["t" + i]));
        const dst = boundFbo.attachments.get(gl.COLOR_ATTACHMENT0);
        const oW = dst.w;
        for (let py = 0; py < vp.h; py++) {
          const t = ts[py & 3];
          const qy = py >> 2;
          const sW = t.w;
          for (let px = 0; px < vp.w; px++) {
            const si = (qy * sW + px) * 4;
            const di = (py * oW + px) * 4;
            dst.data[di] = t.data[si];
            dst.data[di + 1] = t.data[si + 1];
            dst.data[di + 2] = t.data[si + 2];
            dst.data[di + 3] = t.data[si + 3];
          }
        }
        return;
      }
      const rowsTex = boundTex.get(u.rows);
      const colsTex = boundTex.get(u.cols);
      const inner = u.inner;
      const rz = u.rowZero;
      const cz = u.colZero;
      const rData = rowsTex.data;
      const rW = rowsTex.w;
      const cData = colsTex.data;
      const cW = colsTex.w;
      const k4 = inner >> 2;
      const rem = inner & 3;
      const outs = [0, 1, 2, 3].map((i) => boundFbo.attachments.get(gl.COLOR_ATTACHMENT0 + i));
      const oW = outs[0].w;
      for (let py = 0; py < vp.h; py++) {
        const r0 = py << 2;
        if (r0 + 3 >= rowsTex.h) {
          throw new Error(`Rows texelFetch OOB: row ${r0 + 3} >= height ${rowsTex.h}`);
        }
        for (let px = 0; px < vp.w; px++) {
          const acc = new Int32Array(16);
          for (let kt = 0; kt < k4; kt++) {
            const k0 = kt << 2;
            for (let s = 0; s < 4; s++) {
              const ci = ((k0 + s) * cW + px) * 4;
              const vx = cData[ci] - cz;
              const vy = cData[ci + 1] - cz;
              const vz = cData[ci + 2] - cz;
              const vw = cData[ci + 3] - cz;
              for (let r = 0; r < 4; r++) {
                const uv = rData[((r0 + r) * rW + kt) * 4 + s] - rz;
                const b = r * 4;
                acc[b] = (acc[b] + uv * vx) | 0;
                acc[b + 1] = (acc[b + 1] + uv * vy) | 0;
                acc[b + 2] = (acc[b + 2] + uv * vz) | 0;
                acc[b + 3] = (acc[b + 3] + uv * vw) | 0;
              }
            }
          }
          if (rem > 0) {
            const k0 = k4 << 2;
            for (let s = 0; s < rem; s++) {
              const ci = ((k0 + s) * cW + px) * 4;
              const vx = cData[ci] - cz;
              const vy = cData[ci + 1] - cz;
              const vz = cData[ci + 2] - cz;
              const vw = cData[ci + 3] - cz;
              for (let r = 0; r < 4; r++) {
                const uv = rData[((r0 + r) * rW + k4) * 4 + s] - rz;
                const b = r * 4;
                acc[b] = (acc[b] + uv * vx) | 0;
                acc[b + 1] = (acc[b + 1] + uv * vy) | 0;
                acc[b + 2] = (acc[b + 2] + uv * vz) | 0;
                acc[b + 3] = (acc[b + 3] + uv * vw) | 0;
              }
            }
          }
          const oi = (py * oW + px) * 4;
          for (let r = 0; r < 4; r++) {
            const d = outs[r].data;
            d[oi] = acc[r * 4];
            d[oi + 1] = acc[r * 4 + 1];
            d[oi + 2] = acc[r * 4 + 2];
            d[oi + 3] = acc[r * 4 + 3];
          }
        }
      }
    },
    readBuffer: (buf) => {
      boundFbo.readBuf = buf;
    },
    readPixels: (x, y, w, h, _format, _type, dstOrOffset) => {
      stats.readPixels++;
      const tex = boundFbo.attachments.get(boundFbo.readBuf);
      if (!tex || !tex.data) throw new Error("readPixels on unallocated attachment");
      const dstInts =
        typeof dstOrOffset === "number"
          ? new Int32Array(boundPackPbo.data.buffer, boundPackPbo.data.byteOffset + dstOrOffset, w * h * 4)
          : dstOrOffset;
      if (x === 0 && w === tex.w) {
        dstInts.set(tex.data.subarray(y * tex.w * 4, (y + h) * tex.w * 4), 0);
      } else {
        for (let row = 0; row < h; row++) {
          const src = ((y + row) * tex.w + x) * 4;
          dstInts.set(tex.data.subarray(src, src + w * 4), row * w * 4);
        }
      }
    },
    isContextLost: () => {
      stats.isContextLost++;
      return contextLost;
    },
    getError: () => {
      stats.getError++;
      const e = errorCode;
      errorCode = 0;
      return e;
    },
  };

  if (enablePbo) {
    gl.PIXEL_PACK_BUFFER = 0x88eb;
    gl.PIXEL_UNPACK_BUFFER = 0x88ec;
    gl.STREAM_DRAW = 0x88e0;
    gl.STREAM_READ = 0x88e1;
    gl.createBuffer = () => ({ id: nextId++, data: new Uint8Array(0) });
    gl.bindBuffer = (target, buf) => {
      if (target === gl.PIXEL_PACK_BUFFER) boundPackPbo = buf;
      else if (target === gl.PIXEL_UNPACK_BUFFER) boundUnpackPbo = buf;
    };
    gl.bufferData = (target, sizeOrData) => {
      stats.bufferData++;
      const buf = target === gl.PIXEL_PACK_BUFFER ? boundPackPbo : boundUnpackPbo;
      buf.data =
        typeof sizeOrData === "number"
          ? new Uint8Array(sizeOrData)
          : new Uint8Array(sizeOrData.buffer, sizeOrData.byteOffset, sizeOrData.byteLength).slice();
    };
    gl.bufferSubData = (target, dstByteOffset, srcData, srcOffset = 0, length = 0) => {
      stats.bufferSubData++;
      const buf = target === gl.PIXEL_PACK_BUFFER ? boundPackPbo : boundUnpackPbo;
      const elemBytes = srcData.BYTES_PER_ELEMENT || 1;
      const byteStart = srcData.byteOffset + srcOffset * elemBytes;
      const byteLen = length > 0 ? length * elemBytes : srcData.byteLength - srcOffset * elemBytes;
      buf.data.set(new Uint8Array(srcData.buffer, byteStart, byteLen), dstByteOffset);
    };
    gl.getBufferSubData = (target, srcByteOffset, dstData, dstOffset = 0, length = 0) => {
      stats.getBufferSubData++;
      const buf = target === gl.PIXEL_PACK_BUFFER ? boundPackPbo : boundUnpackPbo;
      const elemBytes = dstData.BYTES_PER_ELEMENT || 1;
      const count = length > 0 ? length : dstData.length - dstOffset;
      const byteLen = count * elemBytes;
      const dstBytes = new Uint8Array(dstData.buffer, dstData.byteOffset + dstOffset * elemBytes, byteLen);
      dstBytes.set(buf.data.subarray(srcByteOffset, srcByteOffset + byteLen));
    };
  }

  return {
    gl,
    stats,
    resetStats() {
      for (const k of Object.keys(stats)) stats[k] = 0;
    },
    setContextLost(v) {
      contextLost = v;
    },
    setError(e) {
      errorCode = e;
    },
    setFbStatus(s) {
      fbStatus = s;
    },
  };
}

let caseCounter = 0;
async function loadFreshAccelerator(mock) {
  const prev = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = mock
    ? class {
        getContext(type) {
          return type === "webgl2" ? mock.gl : null;
        }
      }
    : undefined;
  const mod = await import(`../src/tools/kokoro-js/accelerator.js?test=${++caseCounter}`);
  return {
    accelerated: mod.accelerated,
    restore() {
      if (prev === undefined) delete globalThis.OffscreenCanvas;
      else globalThis.OffscreenCanvas = prev;
    },
  };
}

test("Kokoro accelerator produces bit-exact integer products across all mod-4 remainders, subarrays, and cache reuse", async () => {
  const mock = createMockWebGL2();
  const { accelerated, restore } = await loadFreshAccelerator(mock);
  try {
    const cases = [
      // Covers m%4 in {0,1,2,3}, k%4 in {0,1,2,3}, n%4 in {0,1,2,3}, and extreme zero-points
      { m: 128, k: 160, n: 200, rz: 128, cz: 128 }, // 0, 0, 0
      { m: 129, k: 161, n: 201, rz: 127, cz: 131 }, // 1, 1, 1
      { m: 130, k: 162, n: 202, rz: 0, cz: 255 },   // 2, 2, 2
      { m: 131, k: 163, n: 203, rz: 255, cz: 0 },   // 3, 3, 3
      { m: 209, k: 79, n: 313, rz: 73, cz: 199 },   // larger odd dims
    ];

    for (const c of cases) {
      const width = Math.ceil(c.n / 4) * 4;
      // Place buffers at non-zero byteOffsets just like parseModel subarrays
      const rowsBacking = makeBuf(c.m * c.k + 31, 17 + c.m);
      const colsBacking = makeBuf(c.k * width + 29, 31 + c.n);
      const rows = rowsBacking.subarray(17, 17 + c.m * c.k);
      const cols = colsBacking.subarray(13, 13 + c.k * width);
      const y = new Float32Array(c.m * c.n);
      const ok = accelerated(rows, () => cols, c.rz, c.cz, y, c.m, c.k, c.n);
      assert.equal(ok, true, `expected true for ${c.m}x${c.k}x${c.n}`);
      const expected = cpuMatmul(rows, cols, c.rz, c.cz, c.m, c.k, c.n);
      assert.deepEqual(y, expected, `bit-exact mismatch for ${c.m}x${c.k}x${c.n}`);
    }

    // Same Uint8Array reference used for BOTH rows and cols (symmetric A * A)
    const sqM = 160;
    const sqBuf = makeBuf(sqM * sqM, 999);
    const ySq1 = new Float32Array(sqM * sqM);
    const ySq2 = new Float32Array(sqM * sqM);
    const ySq3 = new Float32Array(sqM * sqM);
    const refSq = cpuMatmul(sqBuf, sqBuf, 128, 128, sqM, sqM, sqM);
    assert.equal(accelerated(sqBuf, () => sqBuf, 128, 128, ySq1, sqM, sqM, sqM), true);
    assert.equal(accelerated(sqBuf, () => sqBuf, 128, 128, ySq2, sqM, sqM, sqM), true);
    assert.equal(accelerated(sqBuf, () => sqBuf, 128, 128, ySq3, sqM, sqM, sqM), true);
    assert.deepEqual(ySq1, refSq);
    assert.deepEqual(ySq2, refSq);
    assert.deepEqual(ySq3, refSq);

    // Same rows object passed later with DIFFERENT (m, k) must invalidate cached texture cleanly
    const sharedRows = makeBuf(160 * 160, 777);
    const colsA = makeBuf(160 * 160, 111);
    const colsB = makeBuf(80 * 160, 222);
    const yA = new Float32Array(160 * 160);
    const yB = new Float32Array(320 * 160);
    // Call 3 times with (160, 160) so sharedRows enters rows cache
    for (let r = 0; r < 3; r++) {
      assert.equal(accelerated(sharedRows, () => colsA, 120, 130, yA, 160, 160, 160), true);
    }
    assert.deepEqual(yA, cpuMatmul(sharedRows, colsA, 120, 130, 160, 160, 160));
    // Now pass the exact same buffer reshaped as (320, 80)
    assert.equal(accelerated(sharedRows, () => colsB, 120, 130, yB, 320, 80, 160), true);
    assert.deepEqual(yB, cpuMatmul(sharedRows, colsB, 120, 130, 320, 80, 160));
  } finally {
    restore();
  }
});

test("Kokoro accelerator works cleanly without PBO support (direct texSubImage2D + readPixels fallback)", async () => {
  const mock = createMockWebGL2({ enablePbo: false });
  const { accelerated, restore } = await loadFreshAccelerator(mock);
  try {
    const m = 209, k = 79, n = 313;
    const rows = makeBuf(m * k, 41);
    const cols = makeBuf(k * Math.ceil(n / 4) * 4, 42);
    const y = new Float32Array(m * n);
    assert.equal(accelerated(rows, () => cols, 110, 140, y, m, k, n), true);
    assert.deepEqual(y, cpuMatmul(rows, cols, 110, 140, m, k, n));
    assert.equal(mock.stats.readPixels, 1);
  } finally {
    restore();
  }
});

test("Kokoro accelerator eliminates per-call uniform lookups, FBO checks, reallocations, and caches static weights", async () => {
  const mock = createMockWebGL2({ skipCompute: true });
  const { accelerated: run, restore } = await loadFreshAccelerator(mock);
  // Callers opt in per operand; this test treats both operands as fixed weights.
  const accelerated = (...args) => run(...args, 3);
  try {
    const shapes = [
      { m: 512, k: 1536, n: 400 },
      { m: 512, k: 2560, n: 400 },
      { m: 256, k: 1792, n: 1200 },
      { m: 128, k: 1408, n: 4000 },
      { m: 1024, k: 3270, n: 200 },
      { m: 150, k: 768, n: 2048 },
    ];
    const fixtures = shapes.map((s, i) => ({
      ...s,
      rows: makeBuf(s.m * s.k, 10 + i),
      cols: makeBuf(s.k * Math.ceil(s.n / 4) * 4, 20 + i),
      y: new Float32Array(s.m * s.n),
    }));

    // Warmup 2 passes (pass 1 marks seen, pass 2 promotes static rows to GPU texture cache)
    for (let w = 0; w < 2; w++) {
      for (const f of fixtures) {
        assert.equal(accelerated(f.rows, () => f.cols.subarray(0), 128, 128, f.y, f.m, f.k, f.n), true);
      }
    }

    // Interleave 20 one-shot activation rows (like ALBERT MatMulInteger) and ensure they do NOT
    // create cached textures or evict the static conv weights!
    for (let i = 0; i < 20; i++) {
      const oneshotRows = new Uint8Array(55 * 768);
      const cols = new Uint8Array(768 * 768);
      const y = new Float32Array(55 * 768);
      assert.equal(accelerated(oneshotRows, () => cols, 128, 128, y, 55, 768, 768), true);
    }

    mock.resetStats();

    // Steady-state measurement: 5 full passes across all 6 alternating shapes (30 matmuls)
    for (let pass = 0; pass < 5; pass++) {
      for (const f of fixtures) {
        assert.equal(accelerated(f.rows, () => f.cols.subarray(0), 128, 128, f.y, f.m, f.k, f.n), true);
      }
    }

    assert.equal(mock.stats.getUniformLocation, 0, "uniform locations must be cached once in setup()");
    assert.equal(mock.stats.checkFramebufferStatus, 0, "FBO status must not be checked in steady state");
    assert.equal(mock.stats.texImage2D, 0, "textures must not be reallocated in steady state");
    assert.equal(mock.stats.createTexture, 0, "no new textures created in steady state");
    assert.equal(mock.stats.getError, 0, "no per-call gl.getError() sync stalls in steady state");
    assert.equal(mock.stats.readPixels, 30, "exactly 1 readPixels per matmul");
    assert.equal(mock.stats.getBufferSubData, 30, "exactly 1 PBO getBufferSubData per matmul");
    // Only cols uploaded (30 times); static rows hit GPU cache 100% (0 rows uploads!)
    assert.equal(mock.stats.texSubImage2D, 30, "static rows must hit texture cache with zero re-uploads");

    // Static cols caching: when caller returns the same cols reference, uploads drop to 0 after 2nd sight
    const staticCols = makeBuf(768 * 768, 55);
    const staticRows = makeBuf(55 * 768, 66);
    const yStatic = new Float32Array(55 * 768);
    assert.equal(accelerated(staticRows, () => staticCols, 128, 128, yStatic, 55, 768, 768), true);
    assert.equal(accelerated(staticRows, () => staticCols, 128, 128, yStatic, 55, 768, 768), true);
    mock.resetStats();
    assert.equal(accelerated(staticRows, () => staticCols, 128, 128, yStatic, 55, 768, 768), true);
    assert.equal(mock.stats.texSubImage2D, 0, "both static rows and static cols hit GPU cache");

    // Bounded LRU eviction: inserting >128 distinct static weights deletes oldest GPU textures
    const beforeDeletes = mock.stats.deleteTexture;
    const colsReuse = new Uint8Array(200 * 200);
    const yEvict = new Float32Array(200 * 200);
    for (let i = 0; i < 140; i++) {
      const w = new Uint8Array(200 * 200);
      assert.equal(accelerated(w, () => colsReuse, 128, 128, yEvict, 200, 200, 200), true);
      assert.equal(accelerated(w, () => colsReuse, 128, 128, yEvict, 200, 200, 200), true);
    }
    assert.ok(mock.stats.deleteTexture > beforeDeletes, "LRU cache must evict and delete excess GPU textures");
  } finally {
    restore();
  }
});

test("Kokoro accelerator handles threshold, max texture size, FBO failure, context loss, and exceptions safely", async () => {
  // 1. Below threshold skips cols() and returns false without mutating y
  {
    const mock = createMockWebGL2({ skipCompute: true });
    const { accelerated, restore } = await loadFreshAccelerator(mock);
    try {
      let colsCalled = false;
      const y = new Float32Array([1, 2, 3, 4]);
      const ok = accelerated(
        new Uint8Array(4),
        () => {
          colsCalled = true;
          return new Uint8Array(4);
        },
        0,
        0,
        y,
        2,
        2,
        2,
      );
      assert.equal(ok, false);
      assert.equal(colsCalled, false);
      assert.deepEqual([...y], [1, 2, 3, 4]);
    } finally {
      restore();
    }
  }

  // 2. Exceeding MAX_TEXTURE_SIZE resets y cleanly, skips cols(), and preserves healthy context
  {
    const mock = createMockWebGL2({ maxTexSize: 256, skipCompute: true });
    const { accelerated, restore } = await loadFreshAccelerator(mock);
    try {
      let colsCalled = false;
      const yBig = new Float32Array(300 * 300).fill(7);
      assert.equal(
        accelerated(
          new Uint8Array(300 * 300),
          () => {
            colsCalled = true;
            return new Uint8Array(300 * 300);
          },
          0,
          0,
          yBig,
          300,
          300,
          300,
        ),
        false,
      );
      assert.equal(colsCalled, false);
      assert.ok(yBig.every((v) => v === 0));

      // Subsequent in-bounds call still succeeds on the preserved WebGL2 context
      const yOk = new Float32Array(200 * 200);
      assert.equal(
        accelerated(new Uint8Array(200 * 200), () => new Uint8Array(200 * 200), 0, 0, yOk, 200, 200, 200),
        true,
      );
    } finally {
      restore();
    }
  }

  // 3. Context loss resets y to zeros and disables GPU cleanly
  {
    const mock = createMockWebGL2({ skipCompute: true });
    const { accelerated, restore } = await loadFreshAccelerator(mock);
    try {
      const y = new Float32Array(200 * 200).fill(9);
      assert.equal(
        accelerated(new Uint8Array(200 * 200), () => new Uint8Array(200 * 200), 0, 0, y, 200, 200, 200),
        true,
      );
      mock.setContextLost(true);
      y.fill(5);
      assert.equal(
        accelerated(new Uint8Array(200 * 200), () => new Uint8Array(200 * 200), 0, 0, y, 200, 200, 200),
        false,
      );
      assert.ok(y.every((v) => v === 0), "y must be cleanly reset to 0 on context loss");
    } finally {
      restore();
    }
  }

  // 4. Incomplete framebuffer resets y to zeros and returns false
  {
    const mock = createMockWebGL2({ skipCompute: true });
    mock.setFbStatus(mock.gl.FRAMEBUFFER_INCOMPLETE_ATTACHMENT);
    const { accelerated, restore } = await loadFreshAccelerator(mock);
    try {
      const y = new Float32Array(200 * 200).fill(3);
      assert.equal(
        accelerated(new Uint8Array(200 * 200), () => new Uint8Array(200 * 200), 0, 0, y, 200, 200, 200),
        false,
      );
      assert.ok(y.every((v) => v === 0));
    } finally {
      restore();
    }
  }

  // 5. GL allocation error (e.g. OUT_OF_MEMORY) resets y to zeros and returns false
  {
    const mock = createMockWebGL2({ skipCompute: true });
    mock.setError(mock.gl.OUT_OF_MEMORY);
    const { accelerated, restore } = await loadFreshAccelerator(mock);
    try {
      const y = new Float32Array(200 * 200).fill(4);
      assert.equal(
        accelerated(new Uint8Array(200 * 200), () => new Uint8Array(200 * 200), 0, 0, y, 200, 200, 200),
        false,
      );
      assert.ok(y.every((v) => v === 0));
    } finally {
      restore();
    }
  }

  // 6. Exception thrown by cols() resets y cleanly and returns false
  {
    const mock = createMockWebGL2({ skipCompute: true });
    const { accelerated, restore } = await loadFreshAccelerator(mock);
    try {
      const y = new Float32Array(200 * 200).fill(6);
      assert.equal(
        accelerated(
          new Uint8Array(200 * 200),
          () => {
            throw new Error("boom");
          },
          0,
          0,
          y,
          200,
          200,
          200,
        ),
        false,
      );
      assert.ok(y.every((v) => v === 0));
    } finally {
      restore();
    }
  }

  // 7. Missing OffscreenCanvas or link failure returns false safely
  {
    const { accelerated, restore } = await loadFreshAccelerator(null);
    try {
      const y = new Float32Array(200 * 200);
      assert.equal(accelerated(new Uint8Array(200 * 200), () => new Uint8Array(200 * 200), 0, 0, y, 200, 200, 200), false);
    } finally {
      restore();
    }
  }
  {
    const mock = createMockWebGL2({ failLink: true });
    const { accelerated, restore } = await loadFreshAccelerator(mock);
    try {
      const y = new Float32Array(200 * 200);
      assert.equal(accelerated(new Uint8Array(200 * 200), () => new Uint8Array(200 * 200), 0, 0, y, 200, 200, 200), false);
    } finally {
      restore();
    }
  }
});

test("Kokoro accelerator never reuses a texture for activation buffers the graph refills", async () => {
  // The graph pool hands the same Uint8Array back to DynamicQuantizeLinear with new
  // contents. MatMulInteger and ConvInteger must still match the CPU result every time.
  const mock = createMockWebGL2();
  const prev = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class {
    getContext(type) {
      return type === "webgl2" ? mock.gl : null;
    }
  };
  try {
    const { multiply, conv } = await import("../src/tools/kokoro-js/kernels.js?refilled-activations");
    const m = 16, k = 512, n = 512;
    const x = new Uint8Array(m * k);
    const w = new Int8Array(makeBuf(k * n, 5).buffer);
    const a = { s: [1, m, k], d: x };
    const b = { s: [k, n], d: w };
    for (let run = 0; run < 4; run++) {
      x.set(makeBuf(m * k, 100 + run));
      const zero = 120 + run;
      const y = multiply(a, b, false, zero).d;
      const expected = new Float32Array(m * n);
      for (let i = 0; i < m; i++)
        for (let j = 0; j < n; j++) {
          let s = 0;
          for (let p = 0; p < k; p++) s += (x[i * k + p] - zero) * w[p * n + j];
          expected[i * n + j] = s;
        }
      assert.deepEqual(y, expected, `MatMulInteger run ${run} used stale activations`);
    }
    const drawsBefore = mock.stats.drawArrays;

    const channels = 96, time = 256, filters = 64, kernel = 3;
    const xc = new Uint8Array(channels * time);
    const wc = makeBuf(filters * channels * kernel, 9);
    const attr = { strides: [1], dilations: [1], pads: [1, 1] };
    for (let run = 0; run < 4; run++) {
      xc.set(makeBuf(channels * time, 300 + run));
      const az = 100 + run, wz = 128;
      const y = conv(
        [{ s: [1, channels, time], d: xc }, { s: [filters, channels, kernel], d: wc }, { d: [az] }, { d: [wz] }],
        attr,
      ).d;
      const expected = new Float32Array(filters * time);
      for (let f = 0; f < filters; f++)
        for (let t = 0; t < time; t++) {
          let s = 0;
          for (let ch = 0; ch < channels; ch++)
            for (let ki = 0; ki < kernel; ki++) {
              const u = t + ki - 1;
              const v = u < 0 || u >= time ? 0 : xc[ch * time + u] - az;
              s += v * (wc[(f * channels + ch) * kernel + ki] - wz);
            }
          expected[f * time + t] = s;
        }
      assert.deepEqual(y, expected, `ConvInteger run ${run} used stale activations`);
    }
    assert.ok(mock.stats.drawArrays > drawsBefore, "conv must run on the accelerator");
  } finally {
    if (prev === undefined) delete globalThis.OffscreenCanvas;
    else globalThis.OffscreenCanvas = prev;
  }
});
