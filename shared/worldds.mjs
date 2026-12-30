// Shared World on the DS (docs/MULTIPLAYER.md › 9, "Gen 4"): the partners drawn into the 3D field of Platinum,
// Diamond/Pearl and HeartGold/SoulSilver. As on the GBA nothing is written into the game – souldew reads where the
// player stands and how the game's own 3D camera looks at the field, and draws the partners on top of the picture.
//
// The camera is not modelled per map: every map type (the perspective camera outdoors, the orthographic one in most
// houses, HGSS's per-map tilts, the camera easing after the player) ends up in the same two matrices the game hands
// to NitroSystem's 3D engine – NNS_G3dGlb's projection and camera (view) matrices. souldew reads those and projects a
// world point exactly the way the geometry engine does: row vector × camera (4×3) × projection (4×4), then the
// viewport of the top screen.
//
// Timing: the picture shows the geometry of the game's previous main-loop iteration (the field runs at 30 fps; the
// matrices in RAM already belong to the frame being built). `Displayed` keeps one snapshot per iteration – told apart by
// gSystem.frameCounter, which the VBlank interrupt counts up and the main loop clears – and hands out the one the
// picture was drawn with. Measured against the real picture (block matching over 300+ frames while walking, turning
// and with the camera easing): 0.15 px mean, 0.55 px worst in Platinum's interiors; under a pixel outdoors in HeartGold.
//
// Black 2 / White 2 (Gen 5) draw their field the same way and hand the same two matrices to the same engine. There is no
// symbol map for them, so their objects are found through the one that never moves: the game system (made once at boot),
// which names the running field, which names the player's position in their field actor. The field names the game system
// and the game data back – only then is it one (ds5Pointers).
//
// This module has no browser in it: the tables, the reads, the projection and the sprites' decoding live here (tests:
// test/worldds.test.mjs), the overlay in web/lib/worldds.mjs.
import { DIR } from './world.mjs';

const hex = (v) => (typeof v === 'string' ? parseInt(v, 16) : Number(v));
const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const s32 = (b, o) => u32(b, o) | 0;
const ok = (b, n) => !!b && b.length >= n;
const inRam = (p) => p >= 0x02000000 && p < 0x02400000;

/** One tile of the field in world units (fx32 / 4096): 16, a player stands on its centre (tile × 16 + 8). */
export const DS_TILE = 16;
export const DS_SCREEN = { w: 256, h: 192 };
/** Game families whose maps share ids and coordinates: Diamond, Pearl and Platinum (map headers 0–558 are the same). */
export const DS_FAMILIES = { dppt: 21, hgss: 22, b2w2: 23 };

// Gen 4 facing (DIR_NORTH 0, SOUTH 1, WEST 2, EAST 3) → the wire's (shared/world.mjs DIR)
const FACING = [DIR.N, DIR.S, DIR.W, DIR.E];
/** PlayerAvatar states → the wire's kinds (walking, cycling, surfing; the rest – fishing, saving … – show walking). */
const KIND = { 0: 'walk', 1: 'bike', 2: 'surf' };

/**
 * The Shared World table of a DS game (addresses.json › world), or null: { gen: 4, id, family, fam, fieldSystem
 * (the static FieldSystem pointer), glb (NNS_G3dGlb), system (gSystem), off: FieldSystem field offsets, avatar:
 * PlayerAvatar offsets, sprites: the overworld texture names in the ROM, mmodel: their NARC }.
 */
export function dsWorldTable(entry) {
  const w = entry?.world;
  if (entry?.gen === 5) return ds5WorldTable(entry, w);
  if (!w || entry.gen !== 4 || !w.fieldSystem || !w.g3dGlb || !w.system) return null;
  return {
    gen: 4,
    id: entry.id,
    family: w.family,
    fam: DS_FAMILIES[w.family] || 0,
    fieldSystem: hex(w.fieldSystem),
    glb: hex(w.g3dGlb),
    system: hex(w.system),
    off: { location: hex(w.off.location), mapMatrix: hex(w.off.mapMatrix), playerAvatar: hex(w.off.playerAvatar), task: hex(w.off.task), running: hex(w.off.runningFieldMap), followMon: w.off.followMon ? hex(w.off.followMon) : 0 },
    avatar: { mapObject: hex(w.avatar.mapObject), state: hex(w.avatar.state), gender: hex(w.avatar.gender) },
    mmodel: w.mmodel,
    sprites: w.sprites,
    followers: w.followers || 'icons',
    foot: w.billboardFoot ?? 4,
    // how far toward the camera the game draws its billboards (world units in view space – measured on the player's own
    // sprite in the depth buffer: Platinum 8, HeartGold 17): a partner is as deep as a game sprite on its tile
    toward: w.billboardDepth ?? 8,
    icons: w.icons || null,
    screen: DS_SCREEN,
  };
}

// ---- Black 2 / White 2 ----------------------------------------------------------------------------------------------
// The game system (static address: it is the first thing on the heap after boot)
const GS = { field: 0x20, event: 0x18, data: 0x1c };
// the field: the game system and the game data it belongs to, its zone, and the address of the position it follows with the
// camera – the player's, inside their field actor
const FIELD = { system: 4, data: 8, zone: 0xe0, position: 0x100, size: 0x104 };
// the player's actor, from that position (x, y, z as fx32): what it looks like (the code of the game's sprite table), the way it
// faces, and its tile (u16 x, height, z – moves on when a step begins)
const ACTOR = { look: 0x38, facing: 0x2c, tile: 8 };
// the game data's own copy of where the player is: u32 zone, then x, y, z – written by other code than the actor
const DATA_PLAYER = 0x114;
// looks of the player: on foot, on the bike, surfing (then the poses) – the boy's from 231, the girl's from 240
const LOOKS = { first: 231, girl: 240, end: 249 };

function ds5WorldTable(entry, w) {
  if (!w?.gameSystem || !w.g3dGlb) return null;
  return {
    gen: 5,
    id: entry.id,
    family: w.family,
    fam: DS_FAMILIES[w.family] || 0,
    gameSystem: hex(w.gameSystem),
    glb: hex(w.g3dGlb),
    warpEvent: w.warpEvent ? hex(w.warpEvent) : 0, // (the event of a door or a way to another map; 0: learned, WarpEvents)
    off: {},
    mmodel: w.mmodel,
    sprites: w.sprites,
    followers: 'icons',
    foot: w.billboardFoot,
    size: w.billboardSize || 1,
    toward: w.billboardDepth,
    icons: w.icons || null,
    screen: DS_SCREEN,
    zones: null, // (zone → [cells wide, high, matrix], from the ROM: ds5Zones)
  };
}

function ds5Pointers(t, read) {
  const g = read(t.gameSystem, 0x24);
  if (!ok(g, 0x24)) return null;
  const fs = u32(g, GS.field);
  const data = u32(g, GS.data);
  if (!inRam(fs) || !inRam(data)) return null;
  const f = read(fs, FIELD.size);
  if (!ok(f, FIELD.size) || u32(f, FIELD.system) !== t.gameSystem || u32(f, FIELD.data) !== data) return null;
  const pos = u32(f, FIELD.position);
  return inRam(pos) ? { fs, data, pos } : null;
}

function ds5WatchRanges(t, ptr) {
  const r = [[t.glb + 8, 0x74], [t.gameSystem, 0x24]];
  if (ptr) r.push([ptr.fs, 12], [ptr.fs + FIELD.zone, 4], [ptr.fs + FIELD.position, 4], [ptr.pos - ACTOR.look, ACTOR.look + 12]);
  return r;
}

/**
 * What kind of event holds the player: the address of its function. An event begins with its parent, then that; the game
 * names the innermost (a door opening, a step, a fade), what it all belongs to is the outermost.
 */
function eventOf(read, task) {
  let fn = 0;
  for (let at = task, n = 0; inRam(at) && n < 8; n++) {
    const e = read(at, 8);
    if (!ok(e, 8)) return 0;
    fn = u32(e, 4);
    at = u32(e, 0);
  }
  return fn;
}

/**
 * Which event is the way to another map, for the games whose table doesn't name it: the one that lasted while the map
 * changed. A script can do that too – the event of a message is none, so one that ever ended on the map it began on
 * never counts. `feed` with every reading → that event's function, or 0.
 */
export class WarpEvents {
  constructor(known = 0) {
    this.known = known;
    this.warp = known;
    this.plain = new Set();
    this.now = null; // the event under way: { map, seen: event → how many readings named it }
  }
  feed(r) {
    if (this.known || !r?.field) return this.warp;
    if (r.task) {
      this.now ??= { map: r.map, seen: new Map() };
      if (r.event) this.now.seen.set(r.event, (this.now.seen.get(r.event) || 0) + 1);
    } else if (this.now) {
      const { map, seen } = this.now;
      this.now = null;
      // (the one named most: read while the game changes its events, a reading can name any of them)
      const event = [...seen].sort((a, b) => b[1] - a[1])[0]?.[0];
      if (!event) return this.warp;
      if (map === r.map) {
        this.plain.add(event);
        if (this.warp === event) this.warp = 0;
      } else if (!this.plain.has(event)) this.warp = event;
    }
    return this.warp;
  }
}

/** How bright a picture's top screen is on the whole (0–255), from a few hundred of its pixels: it goes dark at some doors. */
export function pictureLight({ w, fmt, px }) {
  let sum = 0;
  let n = 0;
  for (let y = 4; y < DS_SCREEN.h; y += 8) {
    for (let x = 4; x < DS_SCREEN.w; x += 8, n++) {
      const o = (y * w + x) * (fmt === 2 ? 2 : 4);
      const v = px[o] | (px[o + 1] << 8);
      sum += fmt === 2 ? (((v >> 11) & 31) * 2 + ((v >> 5) & 63) * 2 + (v & 31) * 2) * 1.02 : (px[o] + px[o + 1] * 2 + px[o + 2]) / 4;
    }
  }
  return sum / n;
}

/** The darkest and the brightest of a picture's top screen, leaving out the last twentieth: what a fade moves, not a view. */
export function pictureSpan({ w, fmt, px }) {
  const v = [];
  for (let y = 4; y < DS_SCREEN.h; y += 8) {
    for (let x = 4; x < DS_SCREEN.w; x += 8) {
      const o = (y * w + x) * (fmt === 2 ? 2 : 4);
      const c = px[o] | (px[o + 1] << 8);
      v.push(fmt === 2 ? (((c >> 11) & 31) * 2 + ((c >> 5) & 63) * 2 + (c & 31) * 2) * 1.02 : (px[o] + px[o + 1] * 2 + px[o + 2]) / 4);
    }
  }
  v.sort((a, b) => a - b);
  return { dark: v[Math.floor(v.length * 0.05)], bright: v[Math.floor(v.length * 0.95)] };
}

/** How much of the scene is left in a picture that fades to black or white, against its span before: 1 all … 0 none. */
export function fadeLeft(before, now) {
  const left = Math.min(now.bright / Math.max(1, before.bright), (255 - now.dark) / Math.max(1, 255 - before.dark));
  return left >= 0.75 ? 1 : left <= 0.35 ? 0 : (left - 0.35) / 0.4;
}

/**
 * The game's text windows on a picture's top screen: they lie over the 3D scene, and nothing of the DS's depth tells of
 * them. A window is white, with many rows of the same long white edge; the point of a speech bubble hangs on it.
 * → { rects: [[x, y, w, h]…], mask (1 per covered pixel) } or null without one.
 */
export function pictureWindows({ w: pw, fmt, px }) {
  const { w, h } = DS_SCREEN;
  const white = new Uint8Array(w * h);
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      if (fmt === 2) {
        const o = (y * pw + x) * 2;
        const v = px[o] | (px[o + 1] << 8);
        white[i] = v >> 11 >= 30 && ((v >> 5) & 63) >= 59 && (v & 31) >= 30 ? 1 : 0;
      } else {
        const o = (y * pw + x) * 4;
        white[i] = px[o] >= 239 && px[o + 1] >= 239 && px[o + 2] >= 239 ? 1 : 0;
      }
    }
  }
  // the rows that are white over a long stretch, gathered by where the stretch begins and ends
  const found = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!white[y * w + x]) continue;
      const from = x;
      while (x < w && white[y * w + x]) x++;
      if (x - from < 48) continue;
      const g = found.find((f) => Math.abs(f.x0 - from) <= 3 && Math.abs(f.x1 - x) <= 3 && y - f.y1 <= 40);
      if (g) Object.assign(g, { y1: y, rows: g.rows + 1, x0: Math.min(g.x0, from), x1: Math.max(g.x1, x) });
      else found.push({ x0: from, x1: x, y0: y, y1: y, rows: 1 });
    }
  }
  const boxes = found.filter((f) => f.rows >= 5 && f.y1 - f.y0 >= 10);
  if (!boxes.length) return null;
  const mask = new Uint8Array(w * h);
  const cover = (x0, y0, x1, y1) => {
    for (let y = Math.max(0, y0); y < Math.min(h, y1); y++) mask.fill(1, y * w + Math.max(0, x0), y * w + Math.min(w, x1));
  };
  const seen = new Uint8Array(w * h);
  const todo = [];
  for (const b of boxes) {
    cover(b.x0 - 4, b.y0 - 4, b.x1 + 4, b.y1 + 5);
    for (let y = b.y0; y <= b.y1; y++) for (let x = b.x0; x < b.x1; x++) if (white[y * w + x] && !seen[y * w + x]) (seen[y * w + x] = 1), todo.push(y * w + x);
  }
  while (todo.length) {
    const i = todo.pop();
    const x = i % w;
    const y = (i - x) / w;
    if (!boxes.some((b) => x >= b.x0 && x < b.x1 && y >= b.y0 && y <= b.y1)) cover(x - 1, y - 1, x + 2, y + 2);
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < w * h && white[j] && !seen[j]) (seen[j] = 1), todo.push(j);
  }
  return { rects: boxes.map((b) => [b.x0 - 4, b.y0 - 4, b.x1 - b.x0 + 8, b.y1 - b.y0 + 9]), mask };
}

/** The brightness of a picture's top screen (256×192), from the host's RGB565 (fmt 2) or BGRA. */
function brightness(pic) {
  const { w, fmt, px } = pic;
  const out = new Uint8Array(DS_SCREEN.w * DS_SCREEN.h);
  for (let y = 0, i = 0; y < DS_SCREEN.h; y++) {
    for (let x = 0; x < DS_SCREEN.w; x++, i++) {
      if (fmt === 2) {
        const o = (y * w + x) * 2;
        const v = px[o] | (px[o + 1] << 8);
        out[i] = (((v >> 11) & 31) * 2 + ((v >> 5) & 63) * 2 + (v & 31) * 2) * 1.02;
      } else {
        const o = (y * w + x) * 4;
        out[i] = (px[o] + px[o + 1] * 2 + px[o + 2]) / 4;
      }
    }
  }
  return out;
}

/**
 * The picture of the place you leave, while the next map loads: Black 2 / White 2 keep showing the last one and move
 * slowly closer to it, then the new place fades in. `feed` says how much closer the picture is now than at `start`
 * ({ scale }), or null once it is another picture (the fade began, the screen went dark).
 */
export class HeldPicture {
  constructor(pic, { limit = 10 } = {}) {
    this.limit = limit;
    this.ref = brightness(pic);
    this.base = 1; // how much closer `ref` is than the first picture
    this.scale = 1; // … and the newest picture than `ref`
  }
  feed(pic) {
    const now = brightness(pic);
    let best = null;
    for (let k = -1; k <= 4; k++) {
      const s = this.scale + k * 0.005;
      if (s < 0.995) continue;
      const err = this.error(now, s);
      if (!best || err < best.err) best = { s, err };
    }
    if (best.err > this.limit) return null;
    this.scale = best.s;
    const scale = this.base * best.s;
    // (compared with a newer one from time to time: enlarged much, no picture matches itself any more)
    if (best.s >= 1.04) Object.assign(this, { ref: now, base: scale, scale: 1 });
    return { scale };
  }
  /** Is this picture still the very one of `start` – nothing fading, nothing moving on the whole? */
  still(pic) {
    return this.error(brightness(pic), 1) < 1.5;
  }
  error(now, s) {
    const { w, h } = DS_SCREEN;
    let sum = 0;
    let n = 0;
    for (let y = 6; y < h; y += 5) {
      const ry = Math.round((y - h / 2) / s + h / 2);
      for (let x = 6; x < w; x += 5) {
        const rx = Math.round((x - w / 2) / s + w / 2);
        if (rx < 0 || ry < 0 || rx >= w || ry >= h) continue;
        sum += Math.abs(now[y * w + x] - this.ref[ry * w + rx]);
        n++;
      }
    }
    return n ? sum / n : Infinity;
  }
}

function ds5ReadFrame(t, read, ptr) {
  const g = read(t.glb + 8, 0x74);
  const s = read(t.gameSystem, 0x24);
  if (!ok(g, 0x74) || !ok(s, 0x24)) return null;
  const out = { ...matrices(g), fc: 1, keys: 0, field: false };
  if (!ptr || u32(s, GS.field) !== ptr.fs || u32(s, GS.data) !== ptr.data) return out;
  const f = read(ptr.fs, 12);
  const z = read(ptr.fs + FIELD.zone, 4);
  const p = read(ptr.fs + FIELD.position, 4);
  const a = read(ptr.pos - ACTOR.look, ACTOR.look + 12);
  if (!ok(f, 12) || !ok(z, 4) || !ok(p, 4) || !ok(a, ACTOR.look + 12)) return out;
  if (u32(f, FIELD.system) !== t.gameSystem || u32(p, 0) !== ptr.pos) return out;
  const o = ACTOR.look;
  const look = u16(a, 0);
  const own = look >= LOOKS.first && look < LOOKS.end;
  const girl = own && look >= LOOKS.girl;
  const pose = own ? look - (girl ? LOOKS.girl : LOOKS.first) : 0;
  const map = u32(z, 0);
  return {
    ...out,
    follow: null,
    field: true,
    task: u32(s, GS.event),
    event: eventOf(read, u32(s, GS.event)),
    running: 1,
    parent: 1,
    child: 0,
    map,
    matrix: t.zones?.[map] || null,
    player: {
      facing: u16(a, o - ACTOR.facing),
      tx: u16(a, o - ACTOR.tile),
      ty: u16(a, o - ACTOR.tile + 2),
      tz: u16(a, o - ACTOR.tile + 4),
      x: fx(a, o),
      y: fx(a, o + 4),
      z: fx(a, o + 8),
      state: pose <= 2 ? pose : 0,
      gender: girl ? 1 : 0,
    },
  };
}

/** Where Black 2 / White 2's game data say the player is – { map, x, z } (the self-check's second opinion) or null. */
export function ds5DataLocation(t, read) {
  const g = read(t.gameSystem, 0x24);
  const data = ok(g, 0x24) ? u32(g, GS.data) : 0;
  const p = inRam(data) ? read(data + DATA_PLAYER, 16) : null;
  return ok(p, 16) ? { map: u32(p, 0), x: s32(p, 4) >> 16, z: s32(p, 12) >> 16 } : null;
}

/**
 * Which matrix each zone of a Black 2 / White 2 ROM lies in, as dsReadFrame's `matrix`: [cells wide, high, id]. Only a
 * matrix that names its zones itself (the overworld) is one map of many; every other one belongs to the zone that uses
 * it, however big – several houses share theirs. `heads`: the zone headers (a/0/1/2), `mats`: the matrices (a/0/0/9).
 */
export function ds5Zones(heads, mats) {
  const out = [];
  for (let o = 0; o + 48 <= (heads?.length || 0); o += 48) {
    const id = u16(heads, o + 4);
    const m = mats?.[id];
    out.push(m?.length >= 8 && u32(m, 0) === 1 ? [u16(m, 4), u16(m, 6), id] : [1, 1, id]);
  }
  return out;
}

/**
 * The heap objects of the field as the RAM mirror has them now: { fs, obj (the player's MapObject), pav, loc, mm, pm }
 * or null (no field: the title screen, a battle's own program in D/P). They move whenever a map is loaded – the
 * overlay asks again now and then and watches the new addresses.
 */
export function dsPointers(t, read) {
  if (t.gen === 5) return ds5Pointers(t, read);
  const p = read(t.fieldSystem, 4);
  if (!ok(p, 4)) return null;
  const fs = u32(p, 0);
  if (!inRam(fs)) return null;
  const f = read(fs, 0x80);
  if (!ok(f, 0x80)) return null;
  const pm = u32(f, 0);
  const pav = u32(f, t.off.playerAvatar);
  const loc = u32(f, t.off.location);
  const mm = u32(f, t.off.mapMatrix);
  if (!inRam(pm) || !inRam(pav) || !inRam(loc) || !inRam(mm)) return null;
  const a = read(pav, 0x34);
  if (!ok(a, 0x34)) return null;
  const obj = u32(a, t.avatar.mapObject);
  if (!inRam(obj)) return null;
  // HeartGold/SoulSilver: the Pokémon walking behind you (FieldSystem.followMon) and its MapObject
  let follow = 0;
  if (t.off.followMon) {
    const fm = read(fs + t.off.followMon, 4);
    const p = ok(fm, 4) ? u32(fm, 0) : 0;
    follow = inRam(p) ? p : 0;
  }
  return { fs, pm, pav, loc, mm, obj, follow };
}

/**
 * What the overlay needs with every picture (the native player's WATCH): the two matrices, gSystem's counters and
 * keys, the FieldSystem's fields, the player's MapObject, the avatar's state, the location and the map matrix –
 * 9 ranges, ~330 bytes.
 */
export function dsWatchRanges(t, ptr) {
  if (!t) return [];
  if (t.gen === 5) return ds5WatchRanges(t, ptr);
  const r = [
    [t.glb + 8, 0x74], // projMtx (4×4), mtxmode, cameraMtx (4×3)
    [t.system + 0x2c, 0x10], // vblankCounter, frameCounter, buttonMode, heldKeysRaw
    [t.fieldSystem, 4],
  ];
  if (ptr) {
    r.push([ptr.fs, 0x70], [ptr.pm, 8], [ptr.obj + 0x28, 0x54], [ptr.pav + t.avatar.state, 8], [ptr.loc, 4], [ptr.mm, 4]);
    // (HGSS: followMon's species … form, and its MapObject's facing and position)
    if (t.off.followMon) r.push([ptr.fs + t.off.followMon, 0x1c]);
    if (ptr.follow) r.push([ptr.follow + 0x28, 4], [ptr.follow + 0x70, 12]);
  }
  return r;
}

const fx = (b, o) => s32(b, o) / 4096;

/** The two matrices from NNS_G3dGlb's bytes at +8 (projMtx 4×4, the matrix mode, cameraMtx 4×3). */
function matrices(g) {
  const P = [];
  for (let i = 0; i < 16; i++) P.push(fx(g, i * 4));
  const C = [];
  for (let i = 0; i < 12; i++) C.push(fx(g, 0x44 + i * 4));
  return { P, C };
}

/**
 * One picture's reading: { fc, vb, keys, P, C (matrices), field, task, running, child, map, matrix: [w, h, id],
 * player: { tx, ty, tz, x, y, z, facing, state, gender } } – `ptr` the pointers it was watched with. Null while the
 * bytes aren't there; `field: false` when there is no field to draw on.
 */
export function dsReadFrame(t, read, ptr) {
  if (t.gen === 5) return ds5ReadFrame(t, read, ptr);
  const g = read(t.glb + 8, 0x74);
  const s = read(t.system + 0x2c, 0x10);
  if (!ok(g, 0x74) || !ok(s, 0x10)) return null;
  const out = { vb: u32(s, 0), fc: u32(s, 4), keys: u32(s, 0x0c), ...matrices(g), field: false };
  const fp = read(t.fieldSystem, 4);
  if (!ptr || !ok(fp, 4) || u32(fp, 0) !== ptr.fs) return out;
  const f = read(ptr.fs, 0x70);
  const pm = read(ptr.pm, 8);
  const o = read(ptr.obj + 0x28, 0x54);
  const a = read(ptr.pav + t.avatar.state, 8);
  const loc = read(ptr.loc, 4);
  const mm = read(ptr.mm, 4);
  if (!ok(f, 0x70) || !ok(pm, 8) || !ok(o, 0x54) || !ok(a, 8) || !ok(loc, 4) || !ok(mm, 4)) return out;
  // (the player's MapObject from 0x28: facing 0x28, … grid x/y/z 0x64–0x6c, pos 0x70–0x78)
  const at = (k) => k - 0x28;
  const st = s32(a, 0);
  // HGSS: FollowMon { mapObject, …, species +0x10, gender +0x14, active +0x16, shiny +0x17, form +0x18 }
  let follow = null;
  const fm = t.off.followMon ? read(ptr.fs + t.off.followMon, 0x1c) : null;
  if (ok(fm, 0x1c) && ptr.follow && u32(fm, 0) === ptr.follow) {
    const fo = read(ptr.follow + 0x28, 4);
    const fp = read(ptr.follow + 0x70, 12);
    if (ok(fo, 4) && ok(fp, 12)) follow = { species: u32(fm, 0x10), active: !!fm[0x16], shiny: !!fm[0x17], form: u16(fm, 0x18), facing: s32(fo, 0), x: fx(fp, 0), y: fx(fp, 4), z: fx(fp, 8) };
  }
  return {
    ...out,
    follow,
    field: true,
    task: u32(f, t.off.task),
    running: u32(f, t.off.running),
    parent: u32(pm, 0),
    child: u32(pm, 4),
    map: s32(loc, 0),
    matrix: [mm[0], mm[1], mm[2]],
    player: {
      facing: s32(o, at(0x28)),
      tx: s32(o, at(0x64)),
      ty: s32(o, at(0x68)),
      tz: s32(o, at(0x6c)),
      x: fx(o, at(0x70)),
      y: fx(o, at(0x74)),
      z: fx(o, at(0x78)),
      state: st,
      gender: u32(a, t.avatar.gender - t.avatar.state) & 1,
    },
  };
}

/**
 * The reading the picture on screen was drawn with. Feed every picture's reading in order; one snapshot is kept per
 * main-loop iteration (the first reading after the VBlank that follows the iteration's work – frameCounter ≥ 1 after
 * a 0 – updated by later readings of the same iteration when the game ran late), and the picture shows the one before
 * the newest (`lag` 1). In fast-forward most frames come without a picture, so without a reading: the counter can't tell
 * the iterations apart any more (read every 4th frame it is always 1). Then the frames' numbers do – that picture shows
 * where things were two to three frames before (`FAST_LAG`), between the two readings around it (betweenReadings).
 */
const FAST_LAG = 2.5;
export class Displayed {
  constructor({ lag = 1, keep = 4 } = {}) {
    this.lag = lag;
    this.keep = keep;
    this.reset();
  }
  feed(r, frameNo = null) {
    if (!r) return this.shown;
    if (r.fc) this.fast = null; // (an iteration still under way says nothing new)
    if (r.fc && frameNo !== null) {
      const was = this.read;
      const gap = was ? frameNo - was.no : 0;
      this.read = { r, no: frameNo };
      if (gap > EVERY_FRAME) {
        this.fast = betweenReadings(was.r, r, was.no, frameNo, frameNo - FAST_LAG);
        this.q = [r]; // (back at normal speed it goes on from here)
        this.lastFc = r.fc;
        return this.shown;
      }
    }
    if (r.fc) {
      if (this.lastFc === 0 || !this.q.length) {
        this.q.push(r);
        if (this.q.length > this.keep) this.q.shift();
      } else this.q[this.q.length - 1] = r;
    }
    this.lastFc = r.fc;
    return this.shown;
  }
  get shown() {
    return this.fast || (this.q.length ? this.q[Math.max(0, this.q.length - 1 - this.lag)] : null);
  }
  reset() {
    this.q = [];
    this.lastFc = null;
    this.read = null; // the last reading and its frame's number
    this.fast = null; // what a fast-forwarded picture shows
  }
}

// a turn of the field takes two frames: readings no further apart than that have every turn between them
const EVERY_FRAME = 2;
/**
 * Where the field was at frame `no`, between reading `a` (frame `from`) and reading `b` (frame `to`): in fast-forward
 * several steps lie between two readings, and a picture drawn with either of them had the camera up to a tile off – the
 * partners slid over the ground with it. The camera follows the player in a straight line, so both are taken at the same
 * share of the way. Another map, another field or a jump (a warp, Fly) has nothing in between: the one before counts.
 */
function betweenReadings(a, b, from, to, no) {
  const k = (no - from) / (to - from);
  if (!(k > 0)) return a;
  if (k >= 1) return b;
  const p = a.player;
  const q = b.player;
  if (!p || !q || a.field !== b.field || a.map !== b.map || Math.abs(q.x - p.x) + Math.abs(q.z - p.z) > STEP_MAX * (to - from)) return a;
  const mix = (v, w) => v + (w - v) * k;
  const pos = (v, w) => ({ x: mix(v.x, w.x), y: mix(v.y, w.y), z: mix(v.z, w.z) });
  const near = k < 0.5 ? a : b;
  const follow = a.follow && b.follow && Math.abs(b.follow.x - a.follow.x) + Math.abs(b.follow.z - a.follow.z) <= STEP_MAX * (to - from)
    ? { ...near.follow, ...pos(a.follow, b.follow) } : near.follow;
  return { ...near, C: a.C.map((v, i) => mix(v, b.C[i])), player: { ...near.player, ...pos(p, q) }, ...(follow === undefined ? {} : { follow }) };
}
const STEP_MAX = 8; // world units a frame – twice the fastest bike

/**
 * The same for Black 2 / White 2, by the numbers of the frames: their picture shows a turn's camera and positions three
 * frames after they appeared in RAM (measured while walking) – also on a slow computer, where only every other frame comes.
 * Two things pass through NNS_G3dGlb besides the field's matrices: another camera now and then – the field's has the
 * player near the middle of the picture –, and the projection its sprites are drawn with, the field's but for one number
 * (P[14]) that brings them nearer. The one furthest away of the two is the field's; whichever was read, it is used.
 * In fast-forward several turns lie between two readings: the picture's is worked out from the two around it.
 */
export class DisplayedByFrame {
  constructor({ lag = 3, keep = 6 } = {}) {
    this.lag = lag;
    this.keep = keep;
    this.field = new Map(); // (a projection without P[14] → the field's P[14])
    this.reset();
  }
  feed(r, frameNo = null) {
    if (!r) return this.shown;
    const no = frameNo ?? this.no + 1;
    if (no < this.no) this.q = []; // (a loaded state, a restart)
    this.no = no;
    if (r.field && !cameraOnPlayer(r)) {
      // (in fast-forward the reading left out would be missed: the field's camera, moved along with the player)
      const was = this.q.at(-1);
      if (!this.wanders(r, was)) {
        const C = was && no - was.till > EVERY_FRAME && cameraMoved(was.r, r, no - was.till);
        if (!C) return this.shown;
        r = { ...r, C, P: [...was.r.P] };
      }
    } else this.away = null;
    const lens = `${r.P[0]}:${r.P[5]}:${r.P[10]}`;
    const z = Math.max(this.field.get(lens) ?? -Infinity, r.P[14]);
    this.field.set(lens, z);
    r.P[14] = z;
    const last = this.q.at(-1);
    // (`at`: the frame a turn appeared in, `till`: the last one it was still there – standing it stays for long)
    if (!last || (!sameReading(last.r, r) && no - last.at > 1)) this.q.push({ r, at: no, till: no });
    else Object.assign(last, { r, till: no }); // (the same turn: standing, or its work was still under way the frame before)
    if (this.q.length > this.keep) this.q.shift();
    return this.shown;
  }
  /**
   * A scene of the game moves the camera off the player: that is the field's camera all the same, where it goes on from
   * the last one, or – after a cut – says the same three times in a row (another camera of the picture shows up once).
   */
  wanders(r, was) {
    const n = r.task && this.away && nearCamera(this.away.r, r) ? this.away.n + 1 : 1;
    this.away = r.task ? { r, n } : null;
    return !!r.task && ((!!was && was.r.field && nearCamera(was.r, r)) || n >= 3);
  }
  get shown() {
    const no = this.no - this.lag;
    for (let i = this.q.length - 1; i >= 0; i--) {
      const a = this.q[i];
      if (a.at > no) continue;
      const b = this.q[i + 1];
      return b && b.at - a.till > EVERY_FRAME ? betweenReadings(a.r, b.r, a.till, b.at, no) : a.r;
    }
    return this.q[0]?.r ?? null;
  }
  reset() {
    this.q = [];
    this.no = 0;
    this.away = null; // the newest reading with the camera off the player: { r, n in a row }
  }
}
/** Can the camera of `a` have become that of `b` a picture or two later: the same lens, turned and moved a little? */
const nearCamera = (a, b) => [0, 5, 10].every((i) => Math.abs(a.P[i] - b.P[i]) < 0.01) && a.C.every((v, i) => Math.abs(v - b.C[i]) < (i < 9 ? 0.05 : 24));
const sameReading = (a, b) => a.field === b.field && a.map === b.map && a.player?.x === b.player?.x && a.player?.y === b.player?.y && a.player?.z === b.player?.z
  && a.C.every((v, i) => v === b.C[i]) && a.P.every((v, i) => v === b.P[i]);
/** The field's camera of reading `a` at the player's place in `b`, `frames` later – null across a map change or a jump. */
function cameraMoved(a, b, frames) {
  const p = a.player;
  const q = b.player;
  if (!p || !q || a.field !== b.field || a.map !== b.map || Math.abs(q.x - p.x) + Math.abs(q.z - p.z) > STEP_MAX * frames) return null;
  const d = [q.x - p.x, q.y - p.y, q.z - p.z];
  return a.C.map((v, i) => (i < 9 ? v : v - d[0] * a.C[i - 9] - d[1] * a.C[i - 6] - d[2] * a.C[i - 3]));
}
function cameraOnPlayer(r) {
  const p = project(r, r.player.x, r.player.y, r.player.z);
  return !!p && Math.abs(p.x - DS_SCREEN.w / 2) < 32 && Math.abs(p.y - DS_SCREEN.h / 2) < 48;
}

/**
 * A world point on the top screen, as the geometry engine puts it there: { x, y (picture px), w (clip w), s (how
 * many pixels one world unit covers at that depth – a billboard's scale) } or null behind the camera.
 */
export function project(m, x, y, z) {
  if (!m) return null;
  const { P, C } = m;
  const vx = x * C[0] + y * C[3] + z * C[6] + C[9];
  const vy = x * C[1] + y * C[4] + z * C[7] + C[10];
  const vz = x * C[2] + y * C[5] + z * C[8] + C[11];
  const cx = vx * P[0] + vy * P[4] + vz * P[8] + P[12];
  const cy = vx * P[1] + vy * P[5] + vz * P[9] + P[13];
  const cw = vx * P[3] + vy * P[7] + vz * P[11] + P[15];
  if (!(cw > 1e-6)) return null;
  return { x: (cx / cw + 1) * (DS_SCREEN.w / 2), y: (1 - cy / cw) * (DS_SCREEN.h / 2), w: cw, s: (P[0] * DS_SCREEN.w) / 2 / cw };
}

/**
 * Where the game draws a 32×32 billboard standing at a world point (measured on the player: centred, its bottom `foot`
 * pixels below the projected point at scale 1 – Platinum 4, HeartGold 5): its top-left and size on the picture, or null.
 * `size`: world units per pixel of the sheet (1 in Gen 4).
 */
export function billboard(m, x, y, z, w = 32, h = 32, foot = 4, size = 1) {
  const p = project(m, x, y, z);
  if (!p) return null;
  const k = p.s * size;
  return { x: p.x - (w / 2) * k, y: p.y - (h - foot) * k, w: w * k, h: h * k, k, foot: p.y + foot * k, cx: p.x };
}

/**
 * The map a position belongs to for the partners: in a map matrix of several maps (the overworld, big caves) the
 * coordinates run across them all, so the matrix is the key (0x8000 | its id); a single-map matrix (a house) is keyed by
 * its map header.
 */
export const dsMapKey = (r) => (r?.matrix && r.matrix[0] * r.matrix[1] > 1 ? 0x8000 | r.matrix[2] : r?.map ?? 0) & 0xffff;

/**
 * The local player for the partners from a reading: { map, x, y (world units on the ground plane: x and z), h
 * (height), tx, ty (the tile, x and z), facing (wire), kind, gender } or null.
 */
export function dsPlayer(t, r) {
  const p = r?.field ? r.player : null;
  if (!p || p.facing < 0 || p.facing > 3) return null;
  return { map: dsMapKey(r), x: p.x, y: p.z, h: p.y, tx: p.tx, ty: p.tz, facing: FACING[p.facing], kind: KIND[p.state] || 'walk', gender: p.gender };
}

/**
 * Can partners be drawn now? The field map runs (its program is the field's, nothing on top of it – a menu screen,
 * the bag, a battle run as the field's child) and no event holds the player (a script, a message, a warp's fade).
 */
export const dsDrawable = (r) => !!r?.field && !!r.running && !!r.parent && !r.child && !r.task;

/** The tile in front of a player and the partner standing on it (same map key, about the same height) – or null. */
export function dsFacedPartner(local, partners) {
  if (!local) return null;
  const step = { [DIR.S]: [0, 1], [DIR.N]: [0, -1], [DIR.W]: [-1, 0], [DIR.E]: [1, 0] }[local.facing] || [0, 0];
  const fx0 = local.tx + step[0];
  const fz0 = local.ty + step[1];
  for (const { slot, state } of partners) {
    if (!state || state.hidden || state.map !== local.map) continue;
    if (Math.floor(state.x / DS_TILE) === fx0 && Math.floor(state.y / DS_TILE) === fz0 && Math.abs((state.h ?? local.h) - local.h) < DS_TILE) return slot;
  }
  return null;
}

// ---- the overworld sprites from the ROM (BTX0 textures) -----------------------------------------------------------
/**
 * The textures of a BTX0 file (NitroSystem's texture container): [{ name, w, h, fmt, off, c0 }], the palettes
 * [{ name, off }] and where their data lies – or null for anything else. Formats 2/3/4 (2, 4 and 8 bits per pixel,
 * palette) are what the field's sprites use.
 */
export function parseBtx(b) {
  if (!b || b.length < 0x40 || u32(b, 0) !== 0x30585442) return null; // 'BTX0'
  const T = u32(b, 0x10);
  if (T + 0x3c > b.length || u32(b, T) !== 0x30584554) return null; // 'TEX0'
  const dict = (off, parse) => {
    const o = T + off;
    if (o + 8 > b.length) return [];
    const n = b[o + 1];
    const e = o + u16(b, o + 6);
    const unit = u16(b, e);
    const names = e + u16(b, e + 2);
    if (names + n * 16 > b.length) return [];
    const out = [];
    for (let i = 0; i < n; i++) {
      let name = '';
      for (let k = 0; k < 16 && b[names + i * 16 + k]; k++) name += String.fromCharCode(b[names + i * 16 + k]);
      out.push({ name, ...parse(e + 4 + i * unit) });
    }
    return out;
  };
  const textures = dict(u16(b, T + 0x0e), (p) => {
    const v = u32(b, p);
    return { off: (v & 0xffff) << 3, w: 8 << ((v >> 20) & 7), h: 8 << ((v >> 23) & 7), fmt: (v >> 26) & 7, c0: (v >> 29) & 1 };
  });
  const palettes = dict(u32(b, T + 0x34), (p) => ({ off: u16(b, p) << 3 }));
  return { b, T, texData: T + u32(b, T + 0x14), palData: T + u32(b, T + 0x38), textures, palettes };
}

/** A BTX0 texture as RGBA (transparent colour 0 where the texture says so). */
export function btxTexture(btx, tex, pal = btx.palettes[0]) {
  const { b } = btx;
  const n = tex.w * tex.h;
  const rgba = new Uint8ClampedArray(n * 4);
  const bits = { 2: 2, 3: 4, 4: 8 }[tex.fmt];
  if (!bits || !pal) return null;
  const base = btx.texData + tex.off;
  if (base + (n * bits) / 8 > b.length) return null;
  const colors = 1 << bits;
  const lut = [];
  for (let i = 0; i < colors; i++) {
    const at = btx.palData + pal.off + i * 2;
    const c = at + 1 < b.length ? u16(b, at) : 0;
    lut.push([((c & 31) * 255) / 31, (((c >> 5) & 31) * 255) / 31, (((c >> 10) & 31) * 255) / 31]);
  }
  for (let i = 0; i < n; i++) {
    const bit = i * bits;
    const ci = (b[base + (bit >> 3)] >> (bit & 7)) & (colors - 1);
    if (ci === 0 && tex.c0) continue;
    const [r, g, bl] = lut[ci];
    rgba.set([r, g, bl, 255], i * 4);
  }
  return rgba;
}

/**
 * A sprite sheet from a BTX0: the frames in their order (texture names end in ".1", ".2" … – the dictionary keeps
 * them sorted as text), each { rgba, w, h }, plus the box of opaque pixels over all of them (the head line).
 */
export function btxSheet(b) {
  const btx = parseBtx(b);
  if (!btx || !btx.textures.length) return null;
  const order = [...btx.textures].sort((p, q) => (Number(p.name.split('.').pop()) || 0) - (Number(q.name.split('.').pop()) || 0));
  const frames = order.map((tex) => ({ rgba: btxTexture(btx, tex), w: tex.w, h: tex.h }));
  if (frames.some((f) => !f.rgba)) return null;
  const { w, h } = frames[0];
  let top = h;
  for (const f of frames.slice(0, 8)) {
    for (let i = 3; i < f.rgba.length; i += 4) {
      if (f.rgba[i]) {
        top = Math.min(top, Math.floor((i >> 2) / f.w));
        break;
      }
    }
  }
  return { name: order[0].name.replace(/\.\d+$/, ''), w, h, frames, top };
}

/** The index of the first BTX0 in a NARC whose first texture is called `name` (".1" etc. left out), or −1. */
export function findBtx(files, name) {
  for (let i = 0; i < files.length; i++) {
    const btx = parseBtx(files[i]);
    if (btx?.textures.some((x) => x.name.replace(/\.\d+$/, '') === name)) return i;
  }
  return -1;
}

/**
 * Which frame of a player's sheet shows (wire facing, walking/running, the distance walked in world units): the
 * walking sheets have four frames per direction (north, south, west, east: standing, step, standing, step), a
 * running half after them (frames 16–31) when the sheet has it; bikes 24 frames, surfing 4 (one per direction).
 * Black 2 / White 2's have three per direction (`sheet.per`: standing and the two steps), running from frame 12 on.
 */
export function dsAvatarFrame(sheet, facing, moving, dist, speed = 1, kind = 'walk') {
  const d = { [DIR.N]: 0, [DIR.S]: 1, [DIR.W]: 2, [DIR.E]: 3 }[facing] ?? 1;
  const n = sheet.frames.length;
  if (n <= 4 || kind === 'surf') return Math.min(n - 1, d);
  const step = moving ? Math.floor(dist / 8) % 4 : 0;
  if (sheet.per === 3) {
    const run = moving && kind === 'walk' && speed > 1.5 && n >= 24;
    return (run ? 12 : 0) + d * 3 + [0, 1, 0, 2][step];
  }
  const run = moving && kind === 'walk' && speed > 1.5 && n >= 32;
  const i = (run ? 16 : 0) + d * 4 + step;
  return i < n ? i : d * 4;
}

/**
 * A follower's frame (HeartGold/SoulSilver's own overworld Pokémon: eight frames, two per direction in the order
 * north, south, west, east).
 */
export function dsFollowerFrame(sheet, facing, moving, dist) {
  const d = { [DIR.N]: 0, [DIR.S]: 1, [DIR.W]: 2, [DIR.E]: 3 }[facing] ?? 1;
  const i = d * 2 + (moving ? Math.floor(dist / 8) & 1 : 0);
  return Math.min(sheet.frames.length - 1, i);
}

/**
 * HeartGold/SoulSilver's table from species to its overworld Pokémon (sModelIndexLUT: u16 per National Dex number,
 * 0 for none and Bulbasaur, then counting up with the female and form sprites in between) – found in the game's ARM9
 * by its shape, so any language or randomized copy works. Returns the table's start in `arm9`, or −1.
 */
export function findFollowerTable(arm9, count = 494) {
  if (!arm9) return -1;
  const need = count * 2;
  outer: for (let o = 0; o + need <= arm9.length; o += 2) {
    if (u16(arm9, o) !== 0 || u16(arm9, o + 2) !== 0 || u16(arm9, o + 4) !== 1 || u16(arm9, o + 6) !== 2) continue;
    let prev = 2;
    for (let i = 4; i < count; i++) {
      const v = u16(arm9, o + i * 2);
      if (v <= prev || v - prev > 28) continue outer;
      prev = v;
    }
    return o;
  }
  return -1;
}

// ---- followers in Diamond/Pearl/Platinum: the Pokémon's party icon --------------------------------------------------
/** The first 30 entries after "none" of the icons' palette table (Bulbasaur … Nidorino): how the table is found. */
const ICON_PAL_KEY = [1, 1, 1, 0, 0, 0, 0, 2, 2, 1, 1, 0, 1, 2, 2, 0, 0, 0, 2, 1, 0, 0, 2, 2, 2, 0, 2, 2, 2, 2];

/**
 * The icons' palette numbers (u8 per icon) in the game's ARM9, found by their first entries: the offset, or −1. `both`: Gen 5
 * keeps the number twice in the byte (0x11, 0x22: the female icon's with it).
 */
export function findIconPalettes(arm9, both = false) {
  if (!arm9) return -1;
  outer: for (let o = 1; o + ICON_PAL_KEY.length < arm9.length; o++) {
    for (let i = 0; i < ICON_PAL_KEY.length; i++) if (arm9[o + i] !== ICON_PAL_KEY[i] * (both ? 0x11 : 1)) continue outer;
    return o - 1;
  }
  return -1;
}

/**
 * A Pokémon's party icon from the icon NARC (an NCLR with the palettes first, then cells and animations, then one
 * NCGR per icon from "none" on): { w: 32, h: 32, frames: [rgba, rgba], top, bottom, left, right } – two frames, the
 * box of their opaque pixels – or null. `pals`: the palette numbers (findIconPalettes' table, indexed by species).
 * Gen 5: the National Dex up to `max` 649 and two files per species (`stride`: the second the female's, often empty).
 */
export function dsMonIcon(files, pals, species, { max = 493, stride = 1 } = {}) {
  if (!files?.length || !pals || !(species > 0 && species <= max)) return null;
  const first = files.findIndex((f) => f && u32(f, 0) === 0x4e434752); // 'RGCN'
  const g = first >= 0 ? files[first + species * stride] : null;
  const nclr = files[0];
  if (!g || u32(g, 0) !== 0x4e434752 || !nclr || u32(nclr, 0) !== 0x4e434c52) return null;
  const char = u16(g, 0x0c);
  const data = char + 0x20;
  const pal = u16(nclr, 0x0c) + 0x18 + (pals[species] & 7) * 32;
  if (data + 1024 > g.length || pal + 32 > nclr.length) return null;
  const lut = [];
  for (let i = 0; i < 16; i++) {
    const c = u16(nclr, pal + i * 2);
    lut.push([((c & 31) * 255) / 31, (((c >> 5) & 31) * 255) / 31, (((c >> 10) & 31) * 255) / 31]);
  }
  const frames = [new Uint8ClampedArray(32 * 32 * 4), new Uint8ClampedArray(32 * 32 * 4)];
  let top = 32, bottom = -1, left = 32, right = -1;
  // 32×32 per frame in 8×8 tiles, row by row (OBJ 1D): 16 tiles a frame
  for (let tile = 0; tile < 32; tile++) {
    for (let py = 0; py < 8; py++) {
      for (let px = 0; px < 8; px++) {
        const byte = g[data + tile * 32 + py * 4 + (px >> 1)];
        const ci = px & 1 ? byte >> 4 : byte & 15;
        if (!ci) continue;
        const f = tile >> 4;
        const t = tile & 15;
        const x = (t & 3) * 8 + px;
        const y = (t >> 2) * 8 + py;
        frames[f].set([...lut[ci], 255], (y * 32 + x) * 4);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
        left = Math.min(left, x);
        right = Math.max(right, x);
      }
    }
  }
  return bottom < 0 ? null : { w: 32, h: 32, frames, top, bottom, left, right };
}

/** Black 2 / White 2's player sheets: their textures have no names of their own, so by their place in the NARC (a/0/4/8). */
export function ds5AvatarSheets(files, places) {
  return Object.fromEntries(Object.entries(places || {}).map(([kind, pair]) => [kind, pair.map((i) => {
    const s = files[i] ? btxSheet(files[i]) : null;
    return s && Object.assign(s, { name: `${kind}${i}`, per: s.frames.length >= 12 ? 3 : 1 });
  })]));
}

/**
 * The overworld graphics a game draws its players with, from this computer's ROM: `files` the mmodel NARC's members,
 * `names` the table's texture names { walk: [male, female], bike: [...], surf: [...] }. Returns { walk: [sheet,
 * sheet], bike, surf } with null where a sheet isn't found (a hack that renamed it: that kind shows walking).
 */
export function dsAvatarSheets(files, names) {
  const out = {};
  for (const [kind, pair] of Object.entries(names || {})) {
    out[kind] = (pair || []).map((n) => {
      const i = findBtx(files, n);
      return i >= 0 ? btxSheet(files[i]) : null;
    });
  }
  return out;
}

// ---- the field's light -----------------------------------------------------------------------------------------------
/**
 * How the game lights its billboards right now, measured on the local player's own sprite: HeartGold/SoulSilver tint
 * the field by the time of day (a blue evening, a dark night), caves are darker – a partner drawn in full colour would
 * glow. `pic`: the picture { w, h, fmt (0 BGRA, 2 RGB565), px } (the top screen is its first 256×192, or the left half
 * side by side – `stride` its width); `frame`: the player's frame { rgba, w, h } drawn with its top-left at (x, y).
 * Returns [r, g, b] multipliers (least squares over the sprite's opaque pixels) with the fit's mean error, or null when
 * the sprite isn't there as expected (something covers it, it's another frame: the error is large). `keep(sx, sy)`:
 * only those pixels (where the depth says they are the player's own – not a follower in front of them).
 * `haze`: the game lays fog over its field too (Black 2 / White 2: winter's white air) – every colour drawn halfway to the
 * fog's, which no multiplier makes: the fit gives `lift` as well, what is added to [r, g, b] after it (0 without haze).
 */
export function measureTint(pic, frame, x, y, keep = null, { haze = false } = {}) {
  if (!pic || !frame) return null;
  const { w: pw, fmt, px } = pic;
  const sum = [[0, 0], [0, 0], [0, 0]];
  const pairs = [];
  for (let r = 0; r < frame.h; r++) {
    for (let c = 0; c < frame.w; c++) {
      const i = (r * frame.w + c) * 4;
      if (!frame.rgba[i + 3]) continue;
      const sx = x + c;
      const sy = y + r;
      if (sx < 0 || sy < 0 || sx >= DS_SCREEN.w || sy >= DS_SCREEN.h || (keep && !keep(sx, sy))) continue;
      let R, G, B;
      if (fmt === 2) {
        const v = px[(sy * pw + sx) * 2] | (px[(sy * pw + sx) * 2 + 1] << 8);
        R = (((v >> 11) & 31) * 255) / 31;
        G = (((v >> 5) & 63) * 255) / 63;
        B = ((v & 31) * 255) / 31;
      } else {
        const o = (sy * pw + sx) * 4;
        R = px[o + 2];
        G = px[o + 1];
        B = px[o];
      }
      const want = [frame.rgba[i], frame.rgba[i + 1], frame.rgba[i + 2]];
      const got = [R, G, B];
      for (let k = 0; k < 3; k++) {
        sum[k][0] += got[k] * want[k];
        sum[k][1] += want[k] * want[k];
      }
      pairs.push([got, want]);
    }
  }
  if (pairs.length < 32) return null;
  const tint = sum.map(([a, b]) => (b ? Math.min(1.2, a / b) : 1));
  const lift = [0, 0, 0];
  if (haze) {
    const n = pairs.length;
    for (let k = 0; k < 3; k++) {
      const w = pairs.reduce((s, p) => s + p[1][k], 0) / n;
      const g = pairs.reduce((s, p) => s + p[0][k], 0) / n;
      const spread = sum[k][1] / n - w * w;
      if (spread < 1) continue; // (one colour only: nothing tells the two apart)
      const slope = Math.min(1.2, (sum[k][0] / n - w * g) / spread);
      if (slope <= 0 || g - slope * w <= 0) continue; // (no haze in this channel)
      tint[k] = slope;
      lift[k] = g - slope * w;
    }
  }
  let err = 0;
  for (const [got, want] of pairs) for (let k = 0; k < 3; k++) err += Math.abs(got[k] - tint[k] * want[k] - lift[k]);
  err /= pairs.length * 3;
  return { tint, err, lift };
}

// ---- the map in front: the DS's own depth buffer ----------------------------------------------------------------------
/**
 * The depth value the DS keeps for a world point (24 bits, as the geometry engine computes it – melonDS GPU3D.cpp):
 * Z-buffered `((z/w)·0x4000 + 0x3FFF)·0x200`, W-buffered the clip w (fx 12-bit). `toward`: the point moved that many world
 * units toward the camera first (a margin). Null behind the camera.
 */
export function depthAt(m, x, y, z, { wbuffer = false, toward = 0 } = {}) {
  if (!m) return null;
  const { P, C } = m;
  const vx = x * C[0] + y * C[3] + z * C[6] + C[9];
  const vy = x * C[1] + y * C[4] + z * C[7] + C[10];
  const vz = x * C[2] + y * C[5] + z * C[8] + C[11] + toward; // (the camera looks down −z: nearer is more)
  const cz = vx * P[2] + vy * P[6] + vz * P[10] + P[14];
  const cw = vx * P[3] + vy * P[7] + vz * P[11] + P[15];
  if (!(cw > 1e-6)) return null;
  const d = wbuffer ? cw * 4096 : ((cz / cw) * 0x4000 + 0x3fff) * 0x200;
  return Math.max(0, Math.min(0xffffff, Math.round(d)));
}

/**
 * The host's DEPTH message: { frame, wbuffer, rects: [{ x, y, w, h, d: Uint32Array }] } or null (nothing kept: an
 * older core, a frame without 3D).
 */
export function parseDepth(bytes) {
  if (!bytes || bytes.length < 8) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const flags = v.getInt32(4, true);
  if (flags <= 0) return null;
  const rects = [];
  let o = 8;
  while (o + 8 <= bytes.length) {
    const x = v.getInt16(o, true);
    const y = v.getInt16(o + 2, true);
    const w = v.getUint16(o + 4, true);
    const h = v.getUint16(o + 6, true);
    o += 8;
    if (!w || !h || o + w * h * 4 > bytes.length) break;
    const d = new Uint32Array(w * h);
    for (let i = 0; i < w * h; i++) d[i] = v.getUint32(o + i * 4, true);
    o += w * h * 4;
    rects.push({ x, y, w, h, d });
  }
  return { frame: v.getUint32(0, true), wbuffer: !!(flags & 2), rects };
}

/** The depth at a pixel of the top screen from a parsed DEPTH (−1 where no rectangle has it). */
export function depthPixel(depth, sx, sy) {
  for (const r of depth?.rects || []) {
    const x = sx - r.x;
    const y = sy - r.y;
    if (x >= 0 && y >= 0 && x < r.w && y < r.h) return r.d[y * r.w + x];
  }
  return -1;
}

/**
 * What of a sprite the map hides: a mask (1 = hidden) over the screen box { x, y, w, h } (whole pixels) where the depth
 * is nearer than `limit` – the depth a game sprite standing there has (its billboard is drawn a few units toward the
 * camera), a little nearer still. `footY`: rows from there down are left alone (Infinity: none). `null`: no depth for
 * the box (nothing to hide by).
 */
export function depthMask(depth, box, footY, limit) {
  if (!depth || limit === null) return null;
  const mask = new Uint8Array(box.w * box.h);
  let known = false;
  for (let r = 0; r < box.h; r++) {
    const sy = box.y + r;
    if (sy >= footY) break;
    for (let c = 0; c < box.w; c++) {
      const d = depthPixel(depth, box.x + c, sy);
      if (d < 0) continue;
      known = true;
      if (d < limit) mask[r * box.w + c] = 1;
    }
  }
  return known ? mask : null;
}

/**
 * The rectangles to ask the host's depth for: the boxes things are drawn in, a margin around (they move before the
 * next answer), merged where they overlap, clipped to the screen – at most 8 and 16384 pixels (the host's limits).
 */
export function depthRects(boxes, margin = 10) {
  let rs = boxes.map((b) => {
    const x0 = Math.max(0, Math.floor((b.x - margin) / 8) * 8);
    const y0 = Math.max(0, Math.floor((b.y - margin) / 8) * 8);
    const x1 = Math.min(DS_SCREEN.w, Math.ceil((b.x + b.w + margin) / 8) * 8);
    const y1 = Math.min(DS_SCREEN.h, Math.ceil((b.y + b.h + margin) / 8) * 8);
    return [x0, y0, x1, y1];
  }).filter(([x0, y0, x1, y1]) => x1 > x0 && y1 > y0);
  for (let merged = true; merged;) {
    merged = false;
    outer: for (let i = 0; i < rs.length; i++) {
      for (let j = i + 1; j < rs.length; j++) {
        const a = rs[i];
        const b = rs[j];
        if (a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]) {
          rs[i] = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
          rs.splice(j, 1);
          merged = true;
          break outer;
        }
      }
    }
  }
  rs = rs.map(([x0, y0, x1, y1]) => [x0, y0, x1 - x0, y1 - y0]).sort((a, b) => a[2] * a[3] - b[2] * b[3]);
  const out = [];
  let px = 0;
  for (const r of rs) {
    if (out.length >= 8 || px + r[2] * r[3] > 16384) break;
    out.push(r);
    px += r[2] * r[3];
  }
  return out;
}
