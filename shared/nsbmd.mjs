// The DS games' 3D models (NitroSystem's NSBMD: 'BMD0' › 'MDL0') and their textures ('TEX0'), read from the player's own
// ROM and drawn from above into a picture – the area map (shared/areamap.mjs, web/views/areamap.mjs). Nothing is
// shipped: the field's ground and buildings are the ROM's own models. Only what the field's models use is read: the
// drawing commands (SBC), node matrices, materials with one texture, display lists. No lighting, no animations.
//
// This module has no browser in it (tests: test/areamap.test.mjs).

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const s16 = (b, o) => (u16(b, o) << 16) >> 16;
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const s32 = (b, o) => u32(b, o) | 0;
const fx32 = (b, o) => s32(b, o) / 4096;
const fx16 = (b, o) => s16(b, o) / 4096;
const TAG = { BMD0: 0x30444d42, MDL0: 0x304c444d, TEX0: 0x30584554, BTX0: 0x30585442 };

/** A NitroSystem dictionary at `o`: [{ name, at }] – `at`: the entry's data. */
function dict(b, o) {
  if (o + 8 > b.length) return [];
  const n = b[o + 1];
  const e = o + u16(b, o + 6);
  if (e + 4 > b.length) return [];
  const unit = u16(b, e);
  const names = e + u16(b, e + 2);
  if (names + n * 16 > b.length) return [];
  const out = [];
  for (let i = 0; i < n; i++) {
    let name = '';
    for (let k = 0; k < 16 && b[names + i * 16 + k]; k++) name += String.fromCharCode(b[names + i * 16 + k]);
    out.push({ name, at: e + 4 + i * unit });
  }
  return out;
}

/** The block `tag` of a BMD0/BTX0 file: its offset, or -1. */
function block(b, tag) {
  if (!b || b.length < 0x14 || (u32(b, 0) !== TAG.BMD0 && u32(b, 0) !== TAG.BTX0)) return -1;
  const n = u16(b, 0x0e);
  for (let i = 0; i < n && 0x14 + i * 4 <= b.length; i++) {
    const o = u32(b, 0x10 + i * 4);
    if (o + 8 <= b.length && u32(b, o) === tag) return o;
  }
  return -1;
}

// ---- textures --------------------------------------------------------------------------------------------------------

const rgb = (c) => [((c & 31) * 255) / 31, (((c >> 5) & 31) * 255) / 31, (((c >> 10) & 31) * 255) / 31];

/** The textures of a BTX0, or of a BMD0 that brings its own: { get(texture, palette) → { w, h, rgba } | null }, or null. */
export function textureSet(b) {
  const T = block(b, TAG.TEX0);
  if (T < 0) return null;
  const tex = new Map(dict(b, T + u16(b, T + 0x0e)).map((d) => [d.name, u32(b, d.at)]));
  const pal = new Map(dict(b, T + u32(b, T + 0x34)).map((d) => [d.name, u16(b, d.at) << 3]));
  const at = { tex: T + u32(b, T + 0x14), t4: T + u32(b, T + 0x24), i4: T + u32(b, T + 0x28), pal: T + u32(b, T + 0x38) };
  const cache = new Map();
  return {
    names: [...tex.keys()],
    get(name, palName) {
      const key = `${name}|${palName}`;
      if (!cache.has(key)) cache.set(key, tex.has(name) ? decode(b, at, tex.get(name), pal.get(palName) ?? null) : null);
      return cache.get(key);
    },
  };
}

function decode(b, at, param, pal) {
  const fmt = (param >>> 26) & 7;
  const w = 8 << ((param >>> 20) & 7);
  const h = 8 << ((param >>> 23) & 7);
  const c0 = (param >>> 29) & 1;
  const off = (param & 0xffff) << 3;
  const n = w * h;
  const rgba = new Uint8ClampedArray(n * 4);
  const color = (i) => {
    const o = at.pal + pal + i * 2;
    return o + 1 < b.length ? rgb(u16(b, o)) : [0, 0, 0];
  };
  const put = (i, c, a = 255) => {
    rgba[i * 4] = c[0];
    rgba[i * 4 + 1] = c[1];
    rgba[i * 4 + 2] = c[2];
    rgba[i * 4 + 3] = a;
  };
  if (!fmt || (fmt !== 7 && pal === null)) return null;
  const size = { 1: n, 2: n / 4, 3: n / 2, 4: n, 5: n / 4, 6: n, 7: n * 2 }[fmt];
  const base = (fmt === 5 ? at.t4 : at.tex) + off;
  if (base + size > b.length) return null;
  if (fmt === 7) {
    for (let i = 0; i < n; i++) {
      const c = u16(b, base + i * 2);
      if (c & 0x8000) put(i, rgb(c));
    }
  } else if (fmt === 1 || fmt === 6) {
    // A3I5 / A5I3: the index with an alpha of its own
    for (let i = 0; i < n; i++) {
      const v = b[base + i];
      put(i, color(fmt === 1 ? v & 31 : v & 7), fmt === 1 ? ((v >> 5) * 255) / 7 : ((v >> 3) * 255) / 31);
    }
  } else if (fmt === 5) {
    // 4×4 texel blocks: 2 bits a pixel, and a palette offset and mode per block
    for (let k = 0; k < n / 16; k++) {
      const bits = u32(b, base + k * 4);
      const e = u16(b, at.i4 + off / 2 + k * 2);
      const p = (e & 0x3fff) * 2;
      const mode = e >> 14;
      const c = [color(p), color(p + 1)];
      const mix = (x, y) => c[0].map((v, j) => (v * x + c[1][j] * y) / (x + y));
      if (mode & 1) c.push(mix(1, 1).slice(), null);
      else c.push(color(p + 2), color(p + 3));
      if (mode === 1) c[2] = mix(1, 1);
      if (mode === 3) {
        c[2] = mix(5, 3);
        c[3] = mix(3, 5);
      }
      if (mode === 0) c[3] = null;
      const bx = (k % (w / 4)) * 4;
      const by = Math.floor(k / (w / 4)) * 4;
      for (let i = 0; i < 16; i++) {
        const v = c[(bits >>> (i * 2)) & 3];
        if (v) put((by + (i >> 2)) * w + bx + (i & 3), v);
      }
    }
  } else {
    const bpp = { 2: 2, 3: 4, 4: 8 }[fmt];
    const lut = Array.from({ length: 1 << bpp }, (_, i) => color(i));
    for (let i = 0; i < n; i++) {
      const bit = i * bpp;
      const ci = (b[base + (bit >> 3)] >> (bit & 7)) & ((1 << bpp) - 1);
      if (ci || !c0) put(i, lut[ci]);
    }
  }
  return { w, h, rgba };
}

// ---- models ----------------------------------------------------------------------------------------------------------

// matrices: 12 numbers, row vectors – [x y z 1] × M: x' = x·m0 + y·m3 + z·m6 + m9 …
const IDENT = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
function mul(a, m) {
  const o = new Array(12);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3] * m[c] + a[r * 3 + 1] * m[3 + c] + a[r * 3 + 2] * m[6 + c] + (r === 3 ? m[9 + c] : 0);
  return o;
}

/** A node's own matrix (NNSG3dResNodeData): translation, rotation (whole, or packed around one axis), scale. */
function nodeMatrix(b, o) {
  const f = u16(b, o);
  let p = o + 4;
  const m = [...IDENT];
  if (!(f & 1)) {
    m[9] = fx32(b, p);
    m[10] = fx32(b, p + 4);
    m[11] = fx32(b, p + 8);
    p += 12;
  }
  if (!(f & 2)) {
    if (f & 8) {
      const axis = (f >> 4) & 15;
      const one = f & 0x100 ? -1 : 1;
      const A = fx16(b, p);
      const B = fx16(b, p + 2);
      p += 4;
      const row = Math.floor(axis / 3);
      const col = axis % 3;
      const rows = [0, 1, 2].filter((x) => x !== row);
      const cols = [0, 1, 2].filter((x) => x !== col);
      for (let i = 0; i < 9; i++) m[i] = 0;
      m[row * 3 + col] = one;
      m[rows[0] * 3 + cols[0]] = A;
      m[rows[0] * 3 + cols[1]] = B;
      m[rows[1] * 3 + cols[0]] = f & 0x200 ? -B : B;
      m[rows[1] * 3 + cols[1]] = f & 0x400 ? -A : A;
    } else {
      m[0] = fx16(b, o + 2);
      for (let i = 1; i < 9; i++) m[i] = fx16(b, p + (i - 1) * 2);
      p += 16;
    }
  }
  if (!(f & 4)) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) m[r * 3 + c] *= fx32(b, p + r * 4);
  return m;
}

/** Parameter words per geometry command (GBATEK › DS 3D Geometry Commands). */
const PARAMS = { 0x10: 1, 0x11: 0, 0x12: 1, 0x13: 1, 0x14: 1, 0x15: 0, 0x16: 16, 0x17: 12, 0x18: 16, 0x19: 12, 0x1a: 9, 0x1b: 3, 0x1c: 3,
  0x20: 1, 0x21: 1, 0x22: 1, 0x23: 2, 0x24: 1, 0x25: 1, 0x26: 1, 0x27: 1, 0x28: 1, 0x29: 1, 0x2a: 1, 0x2b: 1,
  0x30: 1, 0x31: 1, 0x32: 1, 0x33: 1, 0x34: 32, 0x40: 1, 0x41: 0, 0x50: 1, 0x60: 1, 0x70: 3, 0x71: 2, 0x72: 1 };

/**
 * One display list: triangles into `out` – per corner x, y, z, u, v (texels), r, g, b (0…1). `stack`: the matrix stack
 * (a list may restore node matrices), `scale`: the model's vertex scale.
 */
function displayList(b, from, size, mtx, stack, scale, out) {
  const end = Math.min(from + size, b.length);
  let p = from;
  let m = mtx;
  let [x, y, z] = [0, 0, 0];
  let uv = [0, 0];
  let col = [1, 1, 1];
  let kind = -1;
  let v = [];
  const vertex = () => {
    const X = x * scale;
    const Y = y * scale;
    const Z = z * scale;
    v.push([X * m[0] + Y * m[3] + Z * m[6] + m[9], X * m[1] + Y * m[4] + Z * m[7] + m[10], X * m[2] + Y * m[5] + Z * m[8] + m[11], uv[0], uv[1], ...col]);
    const n = v.length;
    const tri = (i, j, k) => out.push(v[i], v[j], v[k]);
    if (kind === 0 && n === 3) {
      tri(0, 1, 2);
      v = [];
    } else if (kind === 1 && n === 4) {
      tri(0, 1, 2);
      tri(0, 2, 3);
      v = [];
    } else if (kind === 2 && n >= 3) {
      if (n & 1) tri(n - 3, n - 2, n - 1);
      else tri(n - 2, n - 3, n - 1);
    } else if (kind === 3 && n >= 4 && !(n & 1)) {
      tri(n - 4, n - 3, n - 1);
      tri(n - 4, n - 1, n - 2);
    }
  };
  while (p + 4 <= end) {
    const cmds = [b[p], b[p + 1], b[p + 2], b[p + 3]];
    p += 4;
    for (const c of cmds) {
      if (!c) continue;
      const n = PARAMS[c];
      if (n === undefined || p + n * 4 > end) return;
      if (c === 0x14) m = stack[u32(b, p) & 31] || m;
      else if (c === 0x1b) {
        const s = [fx32(b, p), fx32(b, p + 4), fx32(b, p + 8)];
        m = m.map((q, i) => (i < 9 ? q * s[Math.floor(i / 3)] : q));
      } else if (c === 0x20) {
        const k = u32(b, p);
        col = [(k & 31) / 31, ((k >> 5) & 31) / 31, ((k >> 10) & 31) / 31];
      } else if (c === 0x21) col = [1, 1, 1]; // (a normal: from here on the light makes the colour, not the last one set)
      else if (c === 0x22) uv = [s16(b, p) / 16, s16(b, p + 2) / 16];
      else if (c === 0x23) {
        [x, y, z] = [fx16(b, p), fx16(b, p + 2), fx16(b, p + 4)];
        vertex();
      } else if (c === 0x24) {
        const k = u32(b, p);
        [x, y, z] = [k, k >> 10, k >> 20].map((q) => ((q & 0x3ff) << 22 >> 22) / 64);
        vertex();
      } else if (c === 0x25 || c === 0x26 || c === 0x27) {
        const a = fx16(b, p);
        const d = fx16(b, p + 2);
        if (c === 0x25) [x, y] = [a, d];
        else if (c === 0x26) [x, z] = [a, d];
        else [y, z] = [a, d];
        vertex();
      } else if (c === 0x28) {
        const k = u32(b, p);
        const d = [k, k >> 10, k >> 20].map((q) => ((q & 0x3ff) << 22 >> 22) / 4096);
        x += d[0];
        y += d[1];
        z += d[2];
        vertex();
      } else if (c === 0x40) {
        kind = u32(b, p) & 3;
        v = [];
      } else if (c === 0x41) v = [];
      p += n * 4;
    }
  }
}

/**
 * The first model of a BMD0 file: [{ tex, pal, repeat: [s, t], flip: [s, t], alpha, tris: [corner × 3 …] }] – a mesh per
 * material and shape, in model units – or null for anything else.
 */
export function readModel(b) {
  const M = block(b, TAG.MDL0);
  if (M < 0) return null;
  const first = dict(b, M + 8)[0];
  if (!first) return null;
  const o = M + u32(b, first.at);
  if (o + 0x40 > b.length) return null;
  const [sbc, mats, shapes] = [o + u32(b, o + 4), o + u32(b, o + 8), o + u32(b, o + 12)];
  const scale = fx32(b, o + 0x1c) || 1;
  const nodes = dict(b, o + 0x40).map((d) => o + 0x40 + u32(b, d.at));
  const mat = dict(b, mats + 4).map((d) => {
    const m = mats + u32(b, d.at);
    const tp = u32(b, m + 0x14);
    const flag = u16(b, m + 0x1e);
    let p = m + 0x2c;
    let s = [1, 1];
    let t = [0, 0];
    if (flag & 1) {
      if (!(flag & 2)) {
        s = [fx32(b, p), fx32(b, p + 4)];
        p += 8;
      }
      if (!(flag & 4)) p += 4;
      if (!(flag & 8)) t = [fx32(b, p), fx32(b, p + 4)];
    }
    return { tex: null, pal: null, repeat: [(tp >> 16) & 1, (tp >> 17) & 1], flip: [(tp >> 18) & 1, (tp >> 19) & 1], alpha: (u32(b, m + 0x0c) >>> 16) & 31, s, t, diffuse: rgb(u16(b, m + 4)).map((q) => q / 255) };
  });
  for (const [key, at] of [['tex', u16(b, mats)], ['pal', u16(b, mats + 2)]]) {
    for (const d of dict(b, mats + at)) {
      const list = mats + u16(b, d.at);
      for (let i = 0; i < b[d.at + 2]; i++) if (mat[b[list + i]]) mat[b[list + i]][key] = d.name;
    }
  }
  const shape = dict(b, shapes).map((d) => {
    const s = shapes + u32(b, d.at);
    return { dl: s + u32(b, s + 8), size: u32(b, s + 12) };
  });
  // the drawing commands
  const out = [];
  const stack = [];
  let m = IDENT;
  let vs = 1;
  let cur = null;
  let visible = true;
  for (let p = sbc; p < b.length; ) {
    const op = b[p] & 0x1f;
    const f = b[p] >> 5;
    if (op === 1) break;
    if (op === 0) p += 1;
    else if (op === 2) {
      visible = !!(b[p + 2] & 1);
      p += 3;
    } else if (op === 3) {
      m = stack[b[p + 1]] || m;
      p += 2;
    } else if (op === 4) {
      cur = mat[b[p + 1]] || null;
      p += 2;
    } else if (op === 5) {
      const s = shape[b[p + 1]];
      if (s && visible) {
        const tris = [];
        displayList(b, s.dl, s.size, m, stack, vs, tris);
        if (tris.length) out.push({ ...(cur || { tex: null, pal: null, repeat: [0, 0], flip: [0, 0], alpha: 31, s: [1, 1], t: [0, 0], diffuse: [1, 1, 1] }), tris });
      }
      p += 2;
    } else if (op === 6) {
      const store = f & 1 ? b[p + 4] : -1;
      const restore = f & 2 ? b[p + 4 + (f & 1)] : -1;
      if (restore >= 0) m = stack[restore] || m;
      if (nodes[b[p + 1]]) m = mul(nodeMatrix(b, nodes[b[p + 1]]), m);
      if (store >= 0) stack[store] = m;
      p += 4 + (f & 1) + (f & 2 ? 1 : 0);
    } else if (op === 7 || op === 8) p += 2 + (f & 1) + (f & 2 ? 1 : 0);
    else if (op === 9) p += 3 + b[p + 2] * 3;
    else if (op === 10) p += 9;
    else if (op === 11) {
      vs = f & 1 ? 1 : scale;
      p += 1;
    } else if (op === 12 || op === 13) p += 3;
    else break;
  }
  return out;
}

// ---- the picture -----------------------------------------------------------------------------------------------------

/**
 * How the area map looks at the field: from above, leaning to the south, so the fronts of houses and cliffs show like
 * in the game. A point (x, y, z) lands on (x, z − y · TILT); what is higher (and further south) covers the rest.
 */
export const TILT = 0.5;

/** A picture to draw meshes into: `x`, `z` the world point of its top left corner, `scale` pixels per world unit. */
export function canvas3d(w, h, { x = 0, z = 0, scale = 1 } = {}) {
  return { w, h, x, z, scale, rgba: new Uint8ClampedArray(w * h * 4), depth: new Float32Array(w * h).fill(-Infinity) };
}

const wrap = (v, n, repeat, flip) => {
  let i = Math.floor(v);
  if (!repeat) return i < 0 ? 0 : i >= n ? n - 1 : i;
  const turn = Math.floor(i / n);
  i -= turn * n;
  return flip && turn & 1 ? n - 1 - i : i;
};

/**
 * Draws a model (readModel) at `at` { x, y, z, turn (0…1 around the vertical axis) }. `textures`: the sets to look for
 * its textures in, in order. See-through meshes (water, shadows) go after the solid ones and leave the depth alone.
 */
export function drawModel(pic, meshes, textures, { x = 0, y = 0, z = 0, turn = 0 } = {}, pass = null) {
  const cos = Math.cos(turn * 2 * Math.PI);
  const sin = Math.sin(turn * 2 * Math.PI);
  for (const mesh of meshes) {
    let tex = null;
    for (const set of textures) if (mesh.tex && !tex) tex = set?.get(mesh.tex, mesh.pal) || null;
    if (mesh.tex && !tex) continue; // (its texture isn't there: left out rather than drawn white)
    const see = (mesh.alpha > 0 && mesh.alpha < 31) || !!tex?.blend;
    if (tex && tex.blend === undefined) {
      tex.blend = false;
      for (let i = 3; i < tex.rgba.length; i += 4) if (tex.rgba[i] > 0 && tex.rgba[i] < 255) tex.blend = true;
    }
    if (pass !== null && pass !== (see || !!tex?.blend)) continue;
    const alpha = mesh.alpha ? mesh.alpha / 31 : 1;
    const corner = (c) => {
      const wx = c[0] * cos + c[2] * sin + x;
      const wz = -c[0] * sin + c[2] * cos + z;
      const wy = c[1] + y;
      return [(wx - pic.x) * pic.scale, (wz - wy * TILT - pic.z) * pic.scale, wy + wz * TILT, c[3] * mesh.s[0] + mesh.t[0], c[4] * mesh.s[1] + mesh.t[1], c[5], c[6], c[7]];
    };
    for (let i = 0; i + 2 < mesh.tris.length; i += 3) triangle(pic, corner(mesh.tris[i]), corner(mesh.tris[i + 1]), corner(mesh.tris[i + 2]), tex, mesh, alpha);
  }
}

function triangle(pic, a, b, c, tex, mesh, alpha) {
  const area = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
  if (!area) return;
  const x0 = Math.max(0, Math.ceil(Math.min(a[0], b[0], c[0]) - 0.5));
  const x1 = Math.min(pic.w - 1, Math.floor(Math.max(a[0], b[0], c[0]) - 0.5));
  const y0 = Math.max(0, Math.ceil(Math.min(a[1], b[1], c[1]) - 0.5));
  const y1 = Math.min(pic.h - 1, Math.floor(Math.max(a[1], b[1], c[1]) - 0.5));
  for (let py = y0; py <= y1; py++) {
    for (let px = x0; px <= x1; px++) {
      const X = px + 0.5;
      const Y = py + 0.5;
      const wb = ((X - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (Y - a[1])) / area;
      const wc = ((b[0] - a[0]) * (Y - a[1]) - (X - a[0]) * (b[1] - a[1])) / area;
      const wa = 1 - wb - wc;
      if (wa < -1e-6 || wb < -1e-6 || wc < -1e-6) continue;
      const d = a[2] * wa + b[2] * wb + c[2] * wc;
      const i = py * pic.w + px;
      if (d < pic.depth[i] - 0.01) continue;
      let r = a[5] * wa + b[5] * wb + c[5] * wc;
      let g = a[6] * wa + b[6] * wb + c[6] * wc;
      let bl = a[7] * wa + b[7] * wb + c[7] * wc;
      let al = alpha;
      if (tex) {
        const u = wrap(a[3] * wa + b[3] * wb + c[3] * wc, tex.w, mesh.repeat[0], mesh.flip[0]);
        const v = wrap(a[4] * wa + b[4] * wb + c[4] * wc, tex.h, mesh.repeat[1], mesh.flip[1]);
        const t = (v * tex.w + u) * 4;
        al *= tex.rgba[t + 3] / 255;
        if (al < 0.04) continue;
        r *= tex.rgba[t];
        g *= tex.rgba[t + 1];
        bl *= tex.rgba[t + 2];
      } else {
        r *= mesh.diffuse[0] * 255;
        g *= mesh.diffuse[1] * 255;
        bl *= mesh.diffuse[2] * 255;
      }
      const o = i * 4;
      const back = pic.rgba[o + 3] ? 1 - al : 0;
      pic.rgba[o] = r * (1 - back) + pic.rgba[o] * back;
      pic.rgba[o + 1] = g * (1 - back) + pic.rgba[o + 1] * back;
      pic.rgba[o + 2] = bl * (1 - back) + pic.rgba[o + 2] * back;
      pic.rgba[o + 3] = 255;
      if (al > 0.95) pic.depth[i] = d;
    }
  }
}
