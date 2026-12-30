// The area map: the maps of a Black 2 / White 2 game as the player's own ROM has them – pictures drawn from its 3D
// models (shared/nsbmd.mjs), where items lie, where wild Pokémon live, and how far the player gets right now. Nothing is
// shipped and no list is kept: a randomized game or a hack shows its own.
//
// Never a spoiler: this module knows *that* an item lies somewhere, not which one – the item's number is never read.
// Which Pokémon live in an area is only used for how many there are; the names come from the player's own encounters
// (web/lib/areamap.mjs).
//
// What the files hold (checked in White 2, US):
//   a/0/1/2  zone headers, 48 bytes: +0x02 area, +0x04 matrix, +0x14 encounters (13 bits, 0x1FFF none), +0x16 objects,
//            +0x18 parent zone, +0x1A place name
//   a/0/0/9  matrices: u32 zones?, u16 w, u16 h, w×h map numbers, then w×h zones
//   a/0/0/8  maps of 32×32 tiles: u16 magic, u16 sections, offsets – the model, the tiles (8 bytes each: +4 behaviour,
//            +6 flags: bit 0 blocked, bit 2 wild Pokémon), the buildings (16 bytes: x, y, −z, turn, number big-endian)
//   a/0/1/3  areas, 10 bytes: buildings, textures, …, +6 outdoors
//   a/0/1/4  the areas' textures; a/2/2/5 + a/1/7/4 buildings and their textures outdoors, a/2/2/6 + a/1/7/5 indoors
//   a/1/2/6  objects per zone: signs (20 bytes), people and item balls (36), doors (20), story triggers (22)
//   a/0/5/6  scripts: 1241 the hidden items (each names its flag)
//   a/1/2/7  wild Pokémon: 8 rates, then the slots (232 bytes, or four times that – a set per season)
// The save data in RAM: event variables at +0x1FF00 (u16 from 0x4000 on), event flags at +0x35E behind them.
//
// This module has no browser in it (tests: test/areamap.test.mjs); the server runs it in a worker (server/lib/areamap.mjs).
import { listNdsFiles, ndsFile, ndsHeader, parseNarc } from './nds.mjs';
import { gen5Messages } from './live/romloc.mjs';
import { readModel, textureSet, canvas3d, drawModel, TILT } from './nsbmd.mjs';

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const s32 = (b, o) => u32(b, o) | 0;

/** Tiles along a map's edge, and world units (= pixels at scale 1) per tile. */
export const CHUNK = 32;
export const TILE = 16;
const UNIT = CHUNK * TILE;
/** Tiles along the edge of a cloud's cell. */
export const FOG = 4;
/** World units above a map's own top edge that its picture keeps (what stands high there leans over it). */
export const TOP = 64;

/** The save data's event block (PKHeX EventWork5B2W2) and the bag's key/TM pocket, from the start of the save data. */
export const EVENT = { work: 0x1ff00, vars: 0x1af, flags: 0x1ff00 + 0x35e, flagBytes: 0xbf8 >> 3 };
const VAR0 = 0x4000;
const VAR_STORY = 0x4020; // (below: scratch variables the game clears on every map – a trigger on one is no story)
const ITEM_BALL = [7000, 7999];
const HIDDEN = [8000, 8999];
const HIDDEN_SCRIPTS = 1241;
const SCRIPT_STRENGTH = 10000;
const SCRIPT_CUT = 10004;
const LEDGE = { 0x72: [1, 0], 0x73: [-1, 0], 0x74: [0, -1], 0x75: [0, 1] };
const isWater = (b) => b === 0x3f || b === 0x3d;
const isShore = (b) => b === 0x41 || b === 0x44; // the bank: blocked for walking, crossed when surfing starts or ends
const WATERFALL = 0x40;
const WALKS = new Set([2, 4]); // movements of people who walk about: they get out of the way
const STEPS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

/** The Hidden Machines the map asks about – item numbers in the bag (Gen 5: HM01 = 420). */
export const HMS = { cut: 420, surf: 422, strength: 423, waterfall: 424 };
/** How far the player gets: now, past a story event (or somebody in the way), only with a move the bag doesn't have. */
export const LEVEL = { none: 0, open: 1, story: 2, blocked: 3 };

export const areaMapGame = (code) => /^IR[ED]/.test(String(code || ''));

/** The tables of a Black 2 / White 2 ROM, or null for any other game (or one whose tables don't read). */
export function openAreaMap(rom) {
  const h = ndsHeader(rom);
  if (!areaMapGame(h.code)) return null;
  const files = listNdsFiles(rom);
  const narc = (p) => {
    const f = ndsFile(rom, p, files);
    if (!f) throw new Error(`${p} is missing`);
    return parseNarc(f.slice()); // (a copy: the tables must not keep the whole ROM in memory)
  };
  const heads = narc('a/0/1/2')[0];
  const t = {
    code: h.code, heads, matrices: narc('a/0/0/9'), chunks: narc('a/0/0/8'), areas: ndsFile(rom, 'a/0/1/3', files)?.slice(), textures: narc('a/0/1/4'),
    outside: { models: narc('a/2/2/5'), textures: narc('a/1/7/4') }, inside: { models: narc('a/2/2/6'), textures: narc('a/1/7/5') },
    objects: narc('a/1/2/6'), scripts: narc('a/0/5/6'), wild: narc('a/1/2/7'), names: gen5Messages(narc('a/0/0/2')[109]),
  };
  if (!heads || heads.length % 48 || heads.length < 48 * 50 || !t.areas) return null;
  t.zones = Array.from({ length: heads.length / 48 }, (_, id) => readZone(t, id));
  t.spaces = new Map();
  t.byMatrix = new Map();
  return t;
}

/** The hidden item `n`'s flag: the script sets 0x8000 = item, 0x8001 = how many, 0x8002 = the flag. The item isn't kept. */
function hiddenFlag(t, n) {
  const s = t.scripts[HIDDEN_SCRIPTS];
  if (!s || (n + 1) * 4 > s.length) return 0;
  const o = s32(s, n * 4) + n * 4 + 4;
  for (let p = o; p < o + 24 && p + 6 <= s.length; p += 2) if (u16(s, p) === 0x2a && u16(s, p + 2) === 0x8002) return u16(s, p + 4);
  return 0;
}

function readZone(t, id) {
  const h = t.heads.subarray(id * 48, id * 48 + 48);
  const enc = u16(h, 0x14) & 0x1fff;
  const z = { id, area: u16(h, 2), matrix: u16(h, 4), wild: enc < t.wild.length ? enc : -1, parent: u16(h, 0x18), name: h[0x1b] & 3 ? 0 : h[0x1a], items: [], people: [], warps: [], triggers: [] };
  const o = t.objects[u16(h, 0x16)];
  if (!o || o.length < 8) return z;
  const [signs, people, warps, triggers] = o.subarray(4, 8);
  if (8 + signs * 20 + people * 36 + warps * 20 + triggers * 22 > o.length) return z;
  let p = 8;
  for (let i = 0; i < signs; i++, p += 20) {
    const s = u16(o, p);
    const flag = s >= HIDDEN[0] && s <= HIDDEN[1] ? hiddenFlag(t, s - HIDDEN[0]) : 0;
    if (flag) z.items.push({ x: s32(o, p + 8), z: s32(o, p + 12), y: s32(o, p + 16) / 4096, flag, hidden: true });
  }
  for (let i = 0; i < people; i++, p += 36) {
    const n = { x: u16(o, p + 28), z: u16(o, p + 30), y: s32(o, p + 32) / 4096, flag: u16(o, p + 8), move: u16(o, p + 4), script: u16(o, p + 10) };
    if (n.script >= ITEM_BALL[0] && n.script <= ITEM_BALL[1] && n.flag) z.items.push({ x: n.x, z: n.z, y: n.y, flag: n.flag, hidden: false });
    z.people.push(n);
  }
  for (let i = 0; i < warps; i++, p += 20) {
    z.warps.push({ to: u16(o, p), at: u16(o, p + 2), x: u16(o, p + 8) >> 4, z: u16(o, p + 12) >> 4, w: Math.max(1, u16(o, p + 14)), h: Math.max(1, u16(o, p + 16)) });
  }
  for (let i = 0; i < triggers; i++, p += 22) {
    z.triggers.push({ value: u16(o, p + 2), v: u16(o, p + 4), x: u16(o, p + 10), z: u16(o, p + 12), w: Math.max(1, u16(o, p + 14)), h: Math.max(1, u16(o, p + 16)) });
  }
  return z;
}

// ---- where a zone lies -------------------------------------------------------------------------------------------------

function matrixOf(t, n) {
  if (!t.byMatrix.has(n)) {
    const m = t.matrices[n];
    const w = m ? u16(m, 4) : 0;
    const h = m ? u16(m, 6) : 0;
    const own = !!m && u32(m, 0) === 1 && m.length >= 8 + w * h * 8;
    const cells = [];
    for (let i = 0; i < w * h; i++) {
      const map = u32(m, 8 + i * 4);
      if (map < t.chunks.length) cells.push({ x: i % w, z: Math.floor(i / w), map, zone: own ? u32(m, 8 + (w * h + i) * 4) : null });
    }
    t.byMatrix.set(n, { w, h, own, cells });
  }
  return t.byMatrix.get(n);
}

/** The cells (32×32 tiles) of a zone, and the box around them. */
export function zoneCells(t, id) {
  const m = matrixOf(t, t.zones[id].matrix);
  const cells = m.own ? m.cells.filter((c) => c.zone === id) : m.cells;
  if (!cells.length) return null;
  const x = Math.min(...cells.map((c) => c.x));
  const z = Math.min(...cells.map((c) => c.z));
  return { cells, x, z, w: Math.max(...cells.map((c) => c.x)) - x + 1, h: Math.max(...cells.map((c) => c.z)) - z + 1 };
}

const sections = (f) => {
  const n = u16(f, 2);
  return Array.from({ length: n + 1 }, (_, i) => u32(f, 4 + i * 4));
};

/** A map's tiles: behaviour and flags of 32×32 – of the two layers some maps have, the one that can be walked. */
function tilesOf(t, map) {
  const f = t.chunks[map];
  const at = sections(f);
  const kind = new Uint16Array(CHUNK * CHUNK);
  const flags = new Uint8Array(CHUNK * CHUNK).fill(1);
  for (let s = 1; s < at.length - 2; s++) {
    if (u16(f, at[s]) !== CHUNK || at[s] + 4 + CHUNK * CHUNK * 8 > f.length) continue;
    for (let i = 0; i < CHUNK * CHUNK; i++) {
      const p = at[s] + 4 + i * 8;
      if (s > 1 && (!(flags[i] & 1) || f[p + 6] & 1)) continue;
      kind[i] = u16(f, p + 4);
      flags[i] = f[p + 6];
    }
  }
  return { kind, flags };
}

/** The ground a zone is walked on: the whole matrix where zones share one, the zone's own copy where they reuse it. */
function spaceOf(t, id) {
  const n = t.zones[id]?.matrix;
  const m = matrixOf(t, n);
  const key = m.own ? `m${n}` : `z${id}`;
  if (!t.spaces.has(key)) {
    const w = m.w * CHUNK;
    const s = { key, w, h: m.h * CHUNK, zone: m.own ? null : id, kind: new Uint16Array(w * m.h * CHUNK), flags: new Uint8Array(w * m.h * CHUNK).fill(1), zones: new Int16Array(m.w * m.h).fill(-1), cw: m.w };
    for (const c of m.cells) {
      const k = tilesOf(t, c.map);
      for (let z = 0; z < CHUNK; z++) {
        const to = (c.z * CHUNK + z) * w + c.x * CHUNK;
        s.kind.set(k.kind.subarray(z * CHUNK, (z + 1) * CHUNK), to);
        s.flags.set(k.flags.subarray(z * CHUNK, (z + 1) * CHUNK), to);
      }
      s.zones[c.z * m.w + c.x] = c.zone ?? id;
    }
    t.spaces.set(key, s);
  }
  return t.spaces.get(key);
}
const zoneAt = (s, x, z) => s.zones[Math.floor(z / CHUNK) * s.cw + Math.floor(x / CHUNK)];

// ---- what a map has ----------------------------------------------------------------------------------------------------

function wildSets(t, id) {
  const f = t.zones[id].wild >= 0 ? t.wild[t.zones[id].wild] : null;
  if (!f || f.length < 232) return null;
  const all = new Set();
  const kinds = { grass: new Set(), surf: new Set(), fish: new Set() };
  for (let set = 0; set + 232 <= f.length; set += 232) {
    let p = set + 8;
    for (const [rate, slots, kind] of [[0, 12, 'grass'], [1, 12, 'grass'], [2, 12, 'grass'], [3, 5, 'surf'], [4, 5, 'surf'], [5, 5, 'fish'], [6, 5, 'fish']]) {
      for (let i = 0; i < slots; i++, p += 4) {
        const sp = u16(f, p) & 0x7ff;
        if (f[set + rate] && sp) kinds[kind].add(sp) && all.add(sp);
      }
    }
  }
  return all.size ? { all, ...kinds } : null;
}
/** How wild Pokémon are met in a zone: { species, grass, surf, fish } – how many each, never which. */
export function wildOf(t, id) {
  const w = wildSets(t, id);
  return w && { species: w.all.size, grass: w.grass.size, surf: w.surf.size, fish: w.fish.size };
}
/** How many different wild Pokémon a place has over all its maps: { place name's index: number }. */
export function speciesCounts(t) {
  const by = {};
  for (const m of mapList(t)) if (m.wild) for (const sp of wildSets(t, m.id).all) (by[m.name] ||= new Set()).add(sp);
  return Object.fromEntries(Object.entries(by).map(([k, v]) => [k, v.size]));
}

/**
 * Every map with a place name: [{ id (zone), name (place), items, wild, w, h (in cells), x, z (its corner, in tiles),
 * region (part of the whole region's ground), outside (under the sky), part (only: shown on another map, partOf) }].
 */
export function mapList(t) {
  const out = [];
  for (const z of t.zones) {
    const c = z.name && t.names[z.name] ? zoneCells(t, z.id) : null;
    if (!c) continue;
    out.push({ id: z.id, name: z.name, parent: z.parent, items: z.items.length, wild: wildOf(t, z.id), w: c.w, h: c.h, x: c.x * CHUNK, z: c.z * CHUNK, region: z.matrix === 0, outside: isOutside(t, z) });
    if (!out.at(-1).outside) out.at(-1).kind = kindOf(t, c);
    const part = partOf(t, z, c);
    if (part) out.at(-1).part = part;
  }
  return out;
}

// What stands behind a door: the game itself only knows the place's name, but its models are called after what they are
// (m_pc01 the Pokémon Center, m_gym0201 a gym …). First match wins; 'area' is no house but a part of a cave, a ship, a tower.
const KINDS = [
  ['room', /^m_dun25/], // (the Strange House)
  ['area', /^(m_(dun|olddun|mugen|ruin|h04hole)|white)/],
  ['past', /^m_old/], // (a house as it once was, for the story's look back: not to be counted with the one of today)
  ['center', /^m_pc/], ['gate', /^m_gate/], ['gym', /^m_(bw)?gym/], ['hotel', /^m_hotel/], ['preschool', /^m_nschool/],
  ['school', /^m_school/], ['cafe', /^m_cafe/], ['restaurant', /^m_dining/], ['bar', /^m_bar/], ['lab', /^m_w?labo/],
  ['museum', /^m_museum/], ['theater', /^m_theater/], ['mall', /^m_mall/], ['market', /^m_market/], ['airport', /^m_airport/],
  ['stadium', /^m_stadium/], ['field', /^m_(football|baseball|soccer|tennis|basket)/], ['stands', /^m_seat/], ['daycare', /^m_grow/],
  ['shop', /^m_(furniture|bcmall)/], ['warehouse', /^m_whouse/], ['studio', /^m_atelier/], ['dojo', /^m_adc/], ['club', /^m_daisuki/],
  ['building', /^m_([byz]|bc)?buill|^m_live/],
  ['house', /^m_(h\d|hh|fh|thouse|swan|seahouse|d12h|tryhouse|ph|church|remainder)/],
  ['room', /^m_/],
];
/** A model file's first model by its name ('' when there is none to read). */
function modelName(b) {
  const at = b.length > 20 ? u32(b, 16) : 0;
  const n = b[at + 9];
  const names = at + 8 + u16(b, at + 10) - n * 16;
  if (!at || !n || !(names > at) || names + 16 > b.length) return '';
  return String.fromCharCode(...b.subarray(names, names + 16)).replace(/\0[^]*$/, '');
}
function kindOf(t, c) {
  const f = t.chunks[c.cells[0].map];
  const at = sections(f);
  const name = modelName(f.subarray(at[0], at[1]));
  return KINDS.find(([, like]) => like.test(name))?.[0] || 'area';
}

const isOutside = (t, z) => !!t.areas[z.area * 10 + 6];

/**
 * A map that only repeats another one of its place: { id, x, z } – that map, and what to add to a spot (in tiles) to find
 * it there –, else null. The game has two kinds: the few steps in front of a place that is a map of its own, with that
 * place's landscape built once more behind them as a backdrop (Floccesy Ranch), and the same ground used twice, one of
 * them empty (the Pokémon League). Both hold nothing and nobody – a map with an item or a person on it always stays.
 */
function partOf(t, z, c) {
  if (!isOutside(t, z) || z.items.length || z.people.length || z.triggers.length) return null;
  const same = (o) => o && o.id !== z.id && o.name === z.name && isOutside(t, o);
  const twin = t.zones.find((o) => same(o) && o.matrix === z.matrix && !matrixOf(t, z.matrix).own && o.people.length);
  if (twin) return { id: twin.id, x: 0, z: 0 };
  const [first] = z.warps;
  const main = first && z.warps.every((w) => w.to === first.to) ? t.zones[first.to] : null;
  const there = main?.warps[first.at];
  if (!same(main) || !there || (zoneCells(t, main.id)?.cells.length || 0) <= c.cells.length) return null;
  return { id: main.id, x: there.x - first.x, z: there.z - first.z };
}

// ---- how far the player gets ---------------------------------------------------------------------------------------------

/** The event flags and variables, as the page read them from the save data in RAM. */
export function eventReader({ flags = null, work = null } = {}) {
  return {
    flag: (n) => !!flags && n > 0 && n >> 3 < flags.length && !!((flags[n >> 3] >> (n & 7)) & 1),
    value: (v) => (work && v >= VAR0 && (v - VAR0) * 2 + 1 < work.length ? u16(work, (v - VAR0) * 2) : null),
  };
}

/**
 * Walks the maps from the player's places: `seeds` [{ zone, x, z }] – now and earlier –, through doors, over ledges the
 * right way, with the moves in `hms` ({ cut, surf, strength, waterfall }). First everything open right now; from there
 * past the story's triggers and people in the way; then past what a missing move holds back.
 * → { at(zone, x, z), near(zone, x, z): LEVEL }
 */
export function walk(t, { seeds = [], hms = {}, events = eventReader() } = {}) {
  const seen = new Map(); // space key → a level per tile
  const holds = new Map(); // space key → what stands on a tile: 1 the story / somebody, 2 cut, 3 strength
  const doors = new Map(); // space key → tile → [warps]
  const known = new Set();
  const prepare = (zone) => {
    if (known.has(zone)) return;
    known.add(zone);
    const s = spaceOf(t, zone);
    if (!holds.has(s.key)) holds.set(s.key, new Map());
    if (!doors.has(s.key)) doors.set(s.key, new Map());
    const hold = holds.get(s.key);
    const door = doors.get(s.key);
    const z = t.zones[zone];
    const each = (o, fn) => {
      for (let dz = 0; dz < o.h; dz++) for (let dx = 0; dx < o.w; dx++) if (o.x + dx < s.w && o.z + dz < s.h) fn((o.z + dz) * s.w + o.x + dx);
    };
    for (const n of z.people) {
      if (events.flag(n.flag) || WALKS.has(n.move) || (n.script >= ITEM_BALL[0] && n.script <= ITEM_BALL[1])) continue; // (an item ball is picked up on the way)
      hold.set(n.z * s.w + n.x, n.script === SCRIPT_CUT ? 2 : n.script === SCRIPT_STRENGTH ? 3 : 1);
    }
    for (const g of z.triggers) if (g.v >= VAR_STORY && events.value(g.v) === g.value) each(g, (i) => hold.has(i) || hold.set(i, 1));
    for (const w of z.warps) each(w, (i) => door.set(i, [...(door.get(i) || []), w]));
  };
  const queues = [[], [], [], []];
  const visit = (s, x, z, level) => {
    if (x < 0 || z < 0 || x >= s.w || z >= s.h) return;
    if (!seen.has(s.key)) seen.set(s.key, new Uint8Array(s.w * s.h));
    const i = z * s.w + x;
    const now = seen.get(s.key)[i];
    if (now && now <= level) return;
    seen.get(s.key)[i] = level;
    queues[level].push([s, x, z]);
  };
  const throughDoor = (warp, level) => {
    const to = t.zones[warp.to];
    const w = to?.warps[warp.at];
    if (!w || !zoneCells(t, warp.to)) return;
    const s = spaceOf(t, warp.to);
    for (let dx = 0; dx < w.w; dx++) for (let dz = 0; dz < w.h; dz++) {
      visit(s, w.x + dx, w.z + dz, level);
      for (const [ax, az] of STEPS) {
        const i = (w.z + dz + az) * s.w + w.x + dx + ax;
        if (i >= 0 && i < s.flags.length && !(s.flags[i] & 1)) visit(s, w.x + dx + ax, w.z + dz + az, level);
      }
    }
  };
  for (const p of seeds) if (t.zones[p.zone] && zoneCells(t, p.zone)) visit(spaceOf(t, p.zone), p.x, p.z, LEVEL.open);
  for (let level = 1; level <= 3; level++) {
    const q = queues[level];
    for (let k = 0; k < q.length; k++) {
      const [s, x, z] = q[k];
      if (seen.get(s.key)[z * s.w + x] < level) continue;
      const here = zoneAt(s, x, z);
      if (here < 0) continue;
      prepare(here);
      const from = s.kind[z * s.w + x];
      for (const w of doors.get(s.key).get(z * s.w + x) || []) throughDoor(w, level);
      for (const [dx, dz] of STEPS) {
        const nx = x + dx;
        const nz = z + dz;
        if (nx < 0 || nz < 0 || nx >= s.w || nz >= s.h) continue;
        const zone = zoneAt(s, nx, nz);
        if (zone < 0 || zone >= t.zones.length) continue;
        prepare(zone);
        const i = nz * s.w + nx;
        const kind = s.kind[i];
        // (a door may stand in a wall: it is walked into)
        const door = doors.get(s.key).has(i);
        const jump = LEDGE[kind] || LEDGE[from];
        if (jump && (jump[0] !== dx || jump[1] !== dz)) continue;
        if (isShore(kind)) {
          const [fx, fz] = [nx + dx, nz + dz];
          const over = fx >= 0 && fz >= 0 && fx < s.w && fz < s.h ? fz * s.w + fx : -1;
          if (over >= 0 && !(s.flags[over] & 1) && isWater(from) !== isWater(s.kind[over])) visit(s, fx, fz, hms.surf ? level : LEVEL.blocked);
        }
        if (!jump && s.flags[i] & 1 && !door) continue;
        const hold = holds.get(s.key).get(i);
        const move = kind === WATERFALL && !hms.waterfall ? 1 : isWater(kind) && !hms.surf ? 1 : hold === 2 && !hms.cut ? 1 : hold === 3 && !hms.strength ? 1 : 0;
        visit(s, nx, nz, Math.max(level, move ? LEVEL.blocked : hold === 1 ? LEVEL.story : LEVEL.open));
      }
    }
  }
  const at = (zone, x, z) => {
    const s = spaceOf(t, zone);
    return x >= 0 && z >= 0 && x < s.w && z < s.h ? seen.get(s.key)?.[z * s.w + x] || 0 : 0;
  };
  // (an item ball is picked up from the tile next to it)
  const near = (zone, x, z) => [[0, 0], ...STEPS].map(([dx, dz]) => at(zone, x + dx, z + dz)).filter(Boolean).sort((a, b) => a - b)[0] || 0;
  return { at, near };
}

/** The tiles one stands on to reach something at x, z: the tile itself, else the free ones around it. */
function standNear(t, zone, x, z) {
  if (!zoneCells(t, zone)) return [];
  const s = spaceOf(t, zone);
  const free = (a, b) => a >= 0 && b >= 0 && a < s.w && b < s.h && !(s.flags[b * s.w + a] & 1);
  return (free(x, z) ? [[x, z]] : STEPS.map(([dx, dz]) => [x + dx, z + dz]).filter(([a, b]) => free(a, b))).map(([a, b]) => ({ zone, x: a, z: b }));
}

/** The entrances of a zone – where the player must have come in when only the zone is known. */
export const entrances = (t, zone) => (t.zones[zone]?.warps || []).flatMap((w) => standNear(t, zone, w.x, w.z));

const better = (a, b) => (!a ? b : !b ? a : Math.min(a, b));

/**
 * The state of every map for the page: { maps: { zone: { level, items: [{ n, x, z, y, hidden, level }] (only those still
 * there), got, wild: { grass, surf, fish: LEVEL }, spots: [{ kind, x, z }], fog } } }. `fog`: a character per 4×4
 * tiles, row by row – '1' where clouds lie (fogOf).
 */
export function mapState(t, input) {
  const events = input.events || eventReader(input);
  // (where the player picked something up, they have been – also before souldew followed the game)
  const seeds = [...(input.seeds || [])];
  for (const z of t.zones) for (const it of z.items) if (events.flag(it.flag)) seeds.push(...standNear(t, z.id, it.x, it.z));
  const w = walk(t, { ...input, seeds, events });
  const maps = {};
  for (const { id } of mapList(t)) {
    const z = t.zones[id];
    const c = zoneCells(t, id);
    const s = spaceOf(t, id);
    const own = new Set(c.cells.map((k) => k.z * s.cw + k.x));
    const [cols, rows] = [(c.w * CHUNK) / FOG, (c.h * CHUNK) / FOG];
    const open = new Uint8Array(cols * rows); // the player gets there
    const shut = new Uint8Array(cols * rows); // walkable tiles they don't get to (yet), counted
    const wild = { grass: 0, surf: 0, fish: 0 };
    const spots = new Map(); // kind → the tiles of its best level: the pin goes to the one nearest their middle
    let level = 0;
    const has = wildOf(t, id);
    for (const k of c.cells) {
      for (let i = 0; i < CHUNK * CHUNK; i++) {
        const x = k.x * CHUNK + (i % CHUNK);
        const y = k.z * CHUNK + Math.floor(i / CHUNK);
        const l = w.at(id, x, y);
        const kind = s.kind[y * s.w + x];
        level = better(level, l);
        const cell = Math.floor((y - c.z * CHUNK) / FOG) * cols + Math.floor((x - c.x * CHUNK) / FOG);
        if (l === LEVEL.open) open[cell] = 1;
        else if (l || !(s.flags[y * s.w + x] & 1)) shut[cell] += l ? FOG * FOG : 1;
        if (!has || !(s.flags[y * s.w + x] & 4)) continue;
        const how = isWater(kind) || kind === WATERFALL ? 'surf' : 'grass';
        if (!has[how]) continue;
        const best = better(wild[how], l);
        if (best !== wild[how] || !spots.has(how)) spots.set(how, []);
        wild[how] = best;
        if (l === best) spots.get(how).push([x, y]);
      }
    }
    const left = z.items.map((it, n) => ({ n, x: it.x, z: it.z, y: it.y, hidden: it.hidden, flag: it.flag })).filter((it) => own.has(Math.floor(it.z / CHUNK) * s.cw + Math.floor(it.x / CHUNK)));
    const fog = fogOf({ open, shut, cols, rows, inside: (q, r) => own.has((c.z + Math.floor((r * FOG) / CHUNK)) * s.cw + c.x + Math.floor((q * FOG) / CHUNK)) });
    maps[id] = {
      level, fog, got: left.filter((it) => events.flag(it.flag)).length,
      items: left.filter((it) => !events.flag(it.flag)).map((it) => ({ n: it.n, x: it.x, z: it.z, y: it.y, hidden: it.hidden, level: w.near(id, it.x, it.z) })),
      wild, spots: [...spots].map(([kind, list]) => ({ kind, ...middle(list) })),
    };
  }
  return { maps };
}

/**
 * Where clouds lie: over what the player can't get to yet. Woods, roofs and rock nobody ever walks on go with whatever
 * is nearest to them – else every map would keep its clouds at the edges for good.
 */
function fogOf({ open, shut, cols, rows, inside }) {
  const side = new Uint8Array(cols * rows); // 1 clear, 2 clouds
  const queue = [];
  for (let i = 0; i < side.length; i++) {
    side[i] = open[i] ? 1 : shut[i] >= (FOG * FOG) / 2 ? 2 : 0;
    if (side[i]) queue.push(i);
  }
  const around = (i, fn) => {
    const q = i % cols;
    const r = (i - q) / cols;
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) if ((a || b) && r + a >= 0 && r + a < rows && q + b >= 0 && q + b < cols) fn((r + a) * cols + q + b);
  };
  for (let n = 0; n < queue.length; n++) around(queue[n], (j) => {
    if (side[j]) return;
    side[j] = side[queue[n]];
    queue.push(j);
  });
  let fog = '';
  for (let i = 0; i < side.length; i++) {
    let clear = side[i] === 1 || !inside(i % cols, Math.floor(i / cols));
    if (!clear) around(i, (j) => (clear ||= !!open[j])); // (what stands right next to the player is in plain sight)
    fog += clear ? '0' : '1';
  }
  return fog;
}

function middle(list) {
  const mx = list.reduce((a, p) => a + p[0], 0) / list.length;
  const mz = list.reduce((a, p) => a + p[1], 0) / list.length;
  let best = list[0];
  for (const p of list) if ((p[0] - mx) ** 2 + (p[1] - mz) ** 2 < (best[0] - mx) ** 2 + (best[1] - mz) ** 2) best = p;
  return { x: best[0], z: best[1] };
}

// ---- pictures ------------------------------------------------------------------------------------------------------------

function buildingsOf(t, area) {
  t.kits ||= new Map();
  if (!t.kits.has(area)) {
    const a = t.areas.subarray(area * 10, area * 10 + 10);
    const from = a[6] ? t.outside : t.inside;
    const pack = from.models[u16(a, 0)];
    const models = new Map();
    const n = pack ? u16(pack, 2) : 0;
    const at = (i) => u32(pack, 4 + i * 4);
    for (let i = 0; i < n / 2; i++) models.set(u16(pack, at(i)), { b: pack.subarray(at(n / 2 + i), at(n / 2 + i + 1)), meshes: undefined });
    t.kits.set(area, { ground: textureSet(t.textures[u16(a, 2)]), houses: textureSet(from.textures[u16(a, 0)]), models });
  }
  return t.kits.get(area);
}

/** The buildings standing on a cell: [[model, { x, y, z, turn }]]. */
function placedOn(t, cell, area) {
  const kit = buildingsOf(t, area);
  const f = t.chunks[cell.map];
  const at = sections(f);
  const x = cell.x * UNIT + UNIT / 2;
  const z = cell.z * UNIT + UNIT / 2;
  const list = f.subarray(at[at.length - 2], at[at.length - 1]);
  const houses = [];
  for (let i = 0, n = Math.min(u32(list, 0), Math.floor((list.length - 4) / 16)); i < n; i++) {
    const p = 4 + i * 16;
    const m = kit.models.get((list[p + 14] << 8) | list[p + 15]);
    if (!m) continue;
    if (m.meshes === undefined) {
      m.meshes = readModel(m.b);
      m.own = textureSet(m.b);
    }
    if (m.meshes) houses.push([m, { x: x + s32(list, p) / 4096, y: s32(list, p + 4) / 4096, z: z - s32(list, p + 8) / 4096, turn: u16(list, p + 12) / 65536 }]);
  }
  return houses;
}

/** The room a building takes in a map's picture, in world units: { x0, x1, y0, y1 (as drawn), back, foot (its northern and southern edge on the ground) }. */
function boxOf(m, where) {
  if (!m.box) {
    const b = { lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity] };
    for (const mesh of m.meshes) for (const c of mesh.tris) for (let i = 0; i < 3; i++) {
      b.lo[i] = Math.min(b.lo[i], c[i]);
      b.hi[i] = Math.max(b.hi[i], c[i]);
    }
    m.box = b;
  }
  const [cos, sin] = [Math.cos(where.turn * 2 * Math.PI), Math.sin(where.turn * 2 * Math.PI)];
  const { lo, hi } = m.box;
  const at = [[lo[0], lo[2]], [hi[0], lo[2]], [lo[0], hi[2]], [hi[0], hi[2]]].map(([a, b]) => [a * cos + b * sin + where.x, -a * sin + b * cos + where.z]);
  const zs = at.map((p) => p[1]);
  return {
    x0: Math.min(...at.map((p) => p[0])), x1: Math.max(...at.map((p) => p[0])),
    y0: Math.min(...zs) - (hi[1] + where.y) * TILT, y1: Math.max(...zs) - (lo[1] + where.y) * TILT, back: Math.min(...zs), foot: Math.max(...zs),
  };
}

const HOUSE = { min: 2.5 * TILE, max: 22 * TILE }; // (a door or a bin isn't the house, a whole street front isn't either)

/**
 * The ways from a map to other ones: [{ to (zone), x, z (tiles), y (world units), box?: [x, y, w, h] }] – `box`: the
 * building the door belongs to, in the pixels of the map's picture (drawMap).
 */
export function doorsOf(t, id) {
  const c = zoneCells(t, id);
  const { warps, area } = t.zones[id];
  const inside = (w) => c.cells.some((k) => k.x === Math.floor(w.x / CHUNK) && k.z === Math.floor(w.z / CHUNK));
  // (Castelia's bent streets count along a curve instead of in tiles: where their doors are isn't known)
  if (!warps.length || warps.some((w) => w.z >= 4095 || w.x >= 4095)) return [];
  const houses = isOutside(t, t.zones[id]) ? c.cells.flatMap((k) => placedOn(t, k, area)).map(([m, where]) => ({ ...boxOf(m, where), y: where.y })) : [];
  return warps.filter((w) => w.to !== id && inside(w)).map((w) => {
    const [x, z] = [(w.x + w.w / 2) * TILE, (w.z + 0.5) * TILE];
    // (the door is in its wall or right in front of it – or up some stairs at its side)
    const off = (b) => Math.max(b.x0 - x, x - b.x1, 0) + Math.max(b.back - z, z - b.foot, 0);
    const size = (b) => (b.x1 - b.x0) * (b.y1 - b.y0);
    const b = houses.filter((h) => off(h) <= 1.5 * TILE && h.x1 - h.x0 >= HOUSE.min && h.x1 - h.x0 <= HOUSE.max && h.y1 - h.y0 >= HOUSE.min).sort((p, q) => off(p) - off(q) || size(p) - size(q))[0];
    const box = b && [b.x0 - c.x * UNIT, b.y0 - c.z * UNIT + TOP, b.x1 - b.x0, b.y1 - b.y0].map(Math.round);
    return { to: w.to, x: w.x + (w.w - 1) / 2, z: w.z + (w.h - 1) / 2, y: b?.y || 0, ...(box ? { box } : {}) };
  }).sort((p, q) => (p.box ? p.box[1] + p.box[3] : Infinity) - (q.box ? q.box[1] + q.box[3] : Infinity)); // (the house in front comes last: it covers the one behind)
}

function drawCell(t, pic, cell, area) {
  const kit = buildingsOf(t, area);
  const f = t.chunks[cell.map];
  const at = sections(f);
  const x = cell.x * UNIT + UNIT / 2;
  const z = cell.z * UNIT + UNIT / 2;
  const ground = readModel(f.subarray(at[0], at[1])) || [];
  const houses = placedOn(t, cell, area);
  for (const clear of [false, true]) {
    drawModel(pic, ground, [kit.ground], { x, z }, clear);
    for (const [m, where] of houses) drawModel(pic, m.meshes, [m.own, kit.houses, kit.ground], where, clear);
  }
}

/** Takes the black away that lies around a house: from the picture's edges inwards, up to its walls. */
export function cutOut({ w, h, rgba }) {
  const empty = (i) => !rgba[i * 4 + 3] || rgba[i * 4] + rgba[i * 4 + 1] + rgba[i * 4 + 2] < 12;
  const seen = new Uint8Array(w * h);
  const todo = [];
  const see = (i) => {
    if (seen[i] || !empty(i)) return;
    seen[i] = 1;
    todo.push(i);
  };
  for (let x = 0; x < w; x++) [x, (h - 1) * w + x].forEach(see);
  for (let y = 0; y < h; y++) [y * w, y * w + w - 1].forEach(see);
  while (todo.length) {
    const i = todo.pop();
    rgba[i * 4 + 3] = 0;
    const x = i % w;
    if (x) see(i - 1);
    if (x < w - 1) see(i + 1);
    if (i >= w) see(i - w);
    if (i < w * (h - 1)) see(i + w);
  }
}

/** The picture of a map, a pixel per world unit (16 a tile): { w, h, rgba }. Its top edge lies TOP above the map's. */
export function drawMap(t, id) {
  const c = zoneCells(t, id);
  if (!c) return null;
  const pic = canvas3d(c.w * UNIT, c.h * UNIT + TOP, { x: c.x * UNIT, z: c.z * UNIT - TOP });
  for (const cell of c.cells) drawCell(t, pic, cell, t.zones[id].area);
  if (!isOutside(t, t.zones[id]) && kindOf(t, c) !== 'area') cutOut(pic);
  return pic;
}

/** Pixels per cell of the whole region's picture. */
export const REGION_CELL = 64;
/** The whole region in one picture (REGION_CELL pixels per 32×32 tiles) and the zone of every cell. */
export function regionMap(t) {
  const m = matrixOf(t, 0);
  return { w: m.w, h: m.h, cells: m.cells.filter((c) => t.zones[c.zone]).map((c) => ({ x: c.x, z: c.z, zone: c.zone })) };
}
export function drawRegion(t) {
  const m = matrixOf(t, 0);
  const out = { w: m.w * REGION_CELL, h: m.h * REGION_CELL, rgba: new Uint8ClampedArray(m.w * m.h * REGION_CELL * REGION_CELL * 4) };
  const k = 4; // (drawn four times as big, then averaged: a texture's pixels don't flicker into dots)
  for (const cell of m.cells) {
    if (!t.zones[cell.zone]) continue;
    const pic = canvas3d(REGION_CELL * k, REGION_CELL * k, { x: cell.x * UNIT, z: cell.z * UNIT, scale: (REGION_CELL * k) / UNIT });
    // (what stands high leans over the map above it: the neighbours up and down are drawn as well)
    for (const c of m.cells) if (c.x === cell.x && Math.abs(c.z - cell.z) <= 1 && t.zones[c.zone]) drawCell(t, pic, c, t.zones[c.zone].area);
    for (let y = 0; y < REGION_CELL; y++) for (let x = 0; x < REGION_CELL; x++) {
      const sum = [0, 0, 0, 0];
      for (let b = 0; b < k; b++) for (let a = 0; a < k; a++) {
        const p = ((y * k + b) * pic.w + x * k + a) * 4;
        if (pic.rgba[p + 3]) for (let q = 0; q < 3; q++) sum[q] += pic.rgba[p + q];
        if (pic.rgba[p + 3]) sum[3]++;
      }
      const o = ((cell.z * REGION_CELL + y) * out.w + cell.x * REGION_CELL + x) * 4;
      if (sum[3]) for (let q = 0; q < 3; q++) out.rgba[o + q] = sum[q] / sum[3];
      out.rgba[o + 3] = sum[3] ? 255 : 0;
    }
  }
  return out;
}
