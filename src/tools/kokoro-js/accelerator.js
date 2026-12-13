// Optional WebGL 2 integer matrix product. Each fragment accumulates a 4x4
// block. Four integer attachments keep every sum exact through readback.
const vertex = `#version 300 es
void main() {
  vec2 v=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
  gl_Position=vec4(v*2.-1.,0.,1.);
}`;
const fragment = `#version 300 es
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
  a=b=c=d=ivec4(0);
  for(int k=0;k<inner;k++) {
    ivec4 u=ivec4(texelFetch(rows,ivec2(k,p.y),0))-rowZero;
    ivec4 v=ivec4(texelFetch(cols,ivec2(p.x,k),0))-colZero;
    a+=u.x*v; b+=u.y*v; c+=u.z*v; d+=u.w*v;
  }
}`;

function setup() {
  const gl = new OffscreenCanvas(1, 1).getContext("webgl2", {
    failIfMajorPerformanceCaveat: true,
    antialias: false,
  });
  if (!gl) return null;
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  const uniform = (name, value) => gl.uniform1i(gl.getUniformLocation(program, name), value);
  uniform("rows", 0);
  uniform("cols", 1);
  const max = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  const textures = Array.from({ length: 6 }, (_, i) => {
    const tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + i);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    return tex;
  });
  gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
  const buffers = [0, 1, 2, 3].map((i) => gl.COLOR_ATTACHMENT0 + i);
  buffers.forEach((id, i) =>
    gl.framebufferTexture2D(gl.FRAMEBUFFER, id, gl.TEXTURE_2D, textures[i + 2], 0),
  );
  gl.drawBuffers(buffers);
  return (rows, cols, rowZero, colZero, y, m, k, n) => {
    const width = Math.ceil(n / 4),
      height = Math.ceil(m / 4);
    if (Math.max(k, width, height) > max || gl.isContextLost()) return false;
    function upload(i, w, h, data) {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        data ? gl.RGBA8UI : gl.RGBA32I,
        w,
        h,
        0,
        gl.RGBA_INTEGER,
        data ? gl.UNSIGNED_BYTE : gl.INT,
        data,
      );
    }
    const packed = new Uint8Array(height * k * 4);
    for (let i = 0; i < m; i++) {
      let dest = (i >> 2) * k * 4 + (i & 3);
      for (let j = 0; j < k; j++, dest += 4) packed[dest] = rows[i * k + j];
    }
    upload(0, k, height, packed);
    upload(1, width, k, cols);
    for (let i = 2; i < 6; i++) upload(i, width, height, null);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return false;
    uniform("inner", k);
    uniform("rowZero", rowZero);
    uniform("colZero", colZero);
    gl.viewport(0, 0, width, height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const out = new Int32Array(width * height * 4);
    for (let i = 0; i < 4; i++) {
      gl.readBuffer(buffers[i]);
      gl.readPixels(0, 0, width, height, gl.RGBA_INTEGER, gl.INT, out);
      for (let j = i; j < m; j += 4) {
        const src = (j >> 2) * width * 4;
        y.set(out.subarray(src, src + n), j * n);
      }
    }
    return !gl.isContextLost() && gl.getError() === gl.NO_ERROR;
  };
}

let run;
export function accelerated(rows, cols, rowZero, colZero, y, m, k, n) {
  if (m * k * n < 20000000) return false;
  try {
    if (run === undefined) run = typeof OffscreenCanvas === "undefined" ? null : setup();
    if (!run) return false;
    if (run(rows, cols(), rowZero, colZero, y, m, k, n)) return true;
  } catch {}
  y.fill(0);
  run = null;
  return false;
}
