// A tiny Black 2 / White 2 game for the area map's tests: two routes side by side on the region's ground, a house, one
// story trigger, a tree to cut, a ledge, a pond, items and wild Pokémon – all made up here, in the files' own formats
// (shared/areamap.mjs says what they hold).
import { narc, gen5Text, ndsRom } from './nds.mjs';

const put16 = (b, o, v) => {
  b[o] = v & 0xff;
  b[o + 1] = (v >> 8) & 0xff;
};
const put32 = (b, o, v) => {
  for (let i = 0; i < 4; i++) b[o + i] = (v >>> (i * 8)) & 0xff;
};

/** Item numbers the game holds – none of them may ever come out of the area map. */
export const SECRET_ITEMS = [777, 4321];
/** Wild Pokémon it holds: names (numbers) that must stay in it, too. */
export const SECRET_SPECIES = [601, 602, 603];
export const FLAG = { ball: 0x100, pond: 0x101, hidden: 0x102, guard: 0x103 };
export const STORY_VAR = 0x4050;

/** 32×32 tiles from a drawing: '#' blocked, '.' free, 'g' grass, 'w' water, 's' the bank, 'v' a ledge down. */
function chunk(rows) {
  const tiles = new Uint8Array(4 + 32 * 32 * 8);
  put16(tiles, 0, 32);
  put16(tiles, 2, 32);
  for (let i = 0; i < 32 * 32; i++) {
    const c = rows[Math.floor(i / 32)]?.[i % 32] || '#';
    const p = 4 + i * 8;
    put16(tiles, p + 4, { w: 0x3f, s: 0x41, v: 0x75 }[c] || 0);
    tiles[p + 6] = { '#': 1, s: 1, g: 4, w: 4 }[c] || 0;
  }
  const at = [20, 24, 24 + tiles.length, 28 + tiles.length]; // (no model, the tiles, no buildings)
  const f = new Uint8Array(at[3]);
  put16(f, 2, 3);
  at.forEach((v, i) => put32(f, 4 + i * 4, v));
  f.set(tiles, at[1]);
  return f;
}
const fill = (rows) => Array.from({ length: 32 }, (_, i) => (rows[i] || '').padEnd(32, '#'));

function objects({ signs = [], people = [], warps = [], triggers = [] }) {
  const f = new Uint8Array(8 + signs.length * 20 + people.length * 36 + warps.length * 20 + triggers.length * 22);
  f.set([signs.length, people.length, warps.length, triggers.length], 4);
  let p = 8;
  for (const s of signs) {
    put16(f, p, s.script);
    put32(f, p + 8, s.x);
    put32(f, p + 12, s.z);
    p += 20;
  }
  for (const n of people) {
    put16(f, p + 4, n.move || 0);
    put16(f, p + 8, n.flag || 0);
    put16(f, p + 10, n.script);
    put16(f, p + 28, n.x);
    put16(f, p + 30, n.z);
    p += 36;
  }
  for (const w of warps) {
    put16(f, p, w.to);
    put16(f, p + 2, w.at);
    put16(f, p + 8, w.x << 4);
    put16(f, p + 12, w.z << 4);
    put16(f, p + 14, 1);
    put16(f, p + 16, 1);
    p += 20;
  }
  for (const g of triggers) {
    put16(f, p + 2, g.value);
    put16(f, p + 4, g.v);
    put16(f, p + 10, g.x);
    put16(f, p + 12, g.z);
    put16(f, p + 14, 1);
    put16(f, p + 16, g.h || 1);
    p += 22;
  }
  return f;
}

function matrix(w, h, maps, zones = null) {
  const f = new Uint8Array(8 + w * h * (zones ? 8 : 4));
  put32(f, 0, zones ? 1 : 0);
  put16(f, 4, w);
  put16(f, 6, h);
  maps.forEach((m, i) => put32(f, 8 + i * 4, m));
  zones?.forEach((z, i) => put32(f, 8 + (w * h + i) * 4, z));
  return f;
}

/** The ROM. Zone 1 = Route A (left), 2 = Route B (right), 3 = the house on Route A; everything else is empty. */
export function b2w2Rom({ code = 'IREO' } = {}) {
  // Route A: the start at the left, the way out to Route B at 31,2 behind the trigger at 20; a ledge into the pit at row 5,
  // a tree at 4,8 in front of the ball at 4,10; the pond in the lower half with a ball on its island
  const a = chunk(fill([
    '', '.....g..........................', '.....g..........................', '#####v###',
    '#####.###', '#####....#', '#########', '....#', '####.####', '####.####', '####.####', '',
    '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '',
  ]).map((r, i) => (i === 7 ? '.....###########################' : i === 6 ? '.###############################' : i >= 3 && i <= 5 ? `.${r.slice(1)}` : i === 14 ? '.....sww..######################' : i > 7 && i < 14 ? `.${r.slice(1)}` : r)));
  const b = chunk(fill(['', '........', '........', '........']));
  const house = chunk(fill(['', '#......#', '#......#', '#......#']));
  const heads = new Uint8Array(48 * 60);
  const zone = (id, { matrix: m, wild = 0x1fff, obj, parent, name }) => {
    const o = id * 48;
    put16(heads, o + 4, m);
    put16(heads, o + 0x14, wild);
    put16(heads, o + 0x16, obj);
    put16(heads, o + 0x18, parent);
    heads[o + 0x1a] = name;
  };
  for (let i = 0; i < 60; i++) zone(i, { matrix: 2, obj: 0, parent: 0, name: 0 });
  zone(1, { matrix: 0, wild: 0, obj: 1, parent: 1, name: 1 });
  zone(2, { matrix: 0, wild: 1, obj: 2, parent: 2, name: 2 });
  zone(3, { matrix: 1, obj: 3, parent: 1, name: 1 });
  const wild = (rates, species) => {
    const f = new Uint8Array(232);
    rates.forEach((r, i) => (f[i] = r));
    for (let i = 0; i < 56; i++) put16(f, 8 + i * 4, species[i % species.length]);
    return f;
  };
  // script 1241: hidden item 0 – { 0x8000 = item, 0x8002 = flag }
  const hidden = new Uint8Array(24);
  put32(hidden, 0, 0);
  [0x2a, 0x8000, SECRET_ITEMS[1], 0x2a, 0x8002, FLAG.hidden, 2].forEach((v, i) => put16(hidden, 4 + i * 2, v));
  const ball = new Uint8Array(8);
  put16(ball, 2, SECRET_ITEMS[0]);
  const scripts = Array.from({ length: 1242 }, (_, i) => (i === 1241 ? hidden : i === 1240 ? ball : new Uint8Array(4)));
  const names = Array.from({ length: 110 }, (_, i) => (i === 109 ? gen5Text(['', 'Route A', 'Route B']) : new Uint8Array(4)));
  const none = narc([new Uint8Array(4)]);
  return ndsRom({ code, files: {
    'a/0/0/2': narc(names), 'a/0/0/8': narc([a, b, house]), 'a/0/0/9': narc([matrix(2, 1, [0, 1], [1, 2]), matrix(1, 1, [2]), matrix(1, 1, [0xffffffff])]),
    'a/0/1/2': narc([heads]), 'a/0/1/3': new Uint8Array(10), 'a/0/1/4': none, 'a/1/7/4': none, 'a/1/7/5': none, 'a/2/2/5': none, 'a/2/2/6': none,
    'a/1/2/6': narc([
      objects({}),
      objects({
        signs: [{ script: 8000, x: 6, z: 5 }],
        people: [{ script: 7000, flag: FLAG.ball, x: 4, z: 10 }, { script: 10004, flag: 0x110, x: 4, z: 8 }, { script: 7001, flag: FLAG.pond, x: 8, z: 14 }],
        warps: [{ to: 3, at: 0, x: 3, z: 1 }],
        triggers: [{ v: STORY_VAR, value: 1, x: 20, z: 1, h: 2 }],
      }),
      objects({ people: [{ script: 7002, flag: 0x120, x: 35, z: 2 }] }),
      objects({ people: [{ script: 7003, flag: 0x121, x: 5, z: 2 }], warps: [{ to: 1, at: 0, x: 2, z: 3 }] }),
    ]),
    'a/0/5/6': narc(scripts),
    'a/1/2/7': narc([wild([20, 0, 0, 5, 0, 0, 0], [SECRET_SPECIES[0], SECRET_SPECIES[1]]), wild([20], [SECRET_SPECIES[2]])]),
  } });
}
