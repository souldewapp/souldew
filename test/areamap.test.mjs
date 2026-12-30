// The area map (shared/areamap.mjs, server/lib/areamap.mjs, web/lib/areamap.mjs, shared/live/mapstate.mjs): how far the
// player gets, where items lie – never which –, where clouds lie, and which wild Pokémon were met.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerHooks } from 'node:module';
import { openAreaMap, mapList, doorsOf, cutOut, mapState, regionMap, speciesCounts, drawMap, entrances, EVENT, HMS, LEVEL, TOP } from '../shared/areamap.mjs';
import { packState } from '../shared/world.mjs';
import { PICTURES } from '../shared/mappictures.mjs';
import { readModel } from '../shared/nsbmd.mjs';
import { readMapState, readMapSpot, canFollowMap } from '../shared/live/mapstate.mjs';
import { b2w2Rom, FLAG, STORY_VAR, SECRET_ITEMS, SECRET_SPECIES } from './fixtures/b2w2map.mjs';

const ROOT = new URL('../', import.meta.url).href;
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('/shared/')) return next(ROOT + spec.slice(1), ctx);
    if (spec === '/vendor/htm-preact.mjs') return next(`${ROOT}node_modules/htm/preact/standalone.module.js`, ctx);
    return next(spec, ctx);
  },
});
const { areaMapFor, stateInput } = await import('../server/lib/areamap.mjs');
const { withMet, metAt, encounterAt, shownSpot, followView, pictureUrl, mateMessage, doorTo, structuresOf, matesGone, matesNow, attachMates } = await import('../web/lib/areamap.mjs');
const { RunDoc } = await import('../web/lib/doc.mjs');

const rom = b2w2Rom();
const T = openAreaMap(rom);
const dir = mkdtempSync(join(tmpdir(), 'souldew-map-'));
after(() => rmSync(dir, { recursive: true, force: true }));

/** Event flags and variables as in the save data. */
function events({ flags = [], vars = {} } = {}) {
  const f = new Uint8Array(EVENT.flagBytes);
  for (const n of flags) f[n >> 3] |= 1 << (n & 7);
  const w = new Uint8Array(EVENT.vars * 2);
  for (const [v, x] of Object.entries(vars)) new DataView(w.buffer).setUint16((v - 0x4000) * 2, x, true);
  return { flags: f, work: w };
}
const START = [{ zone: 1, x: 0, z: 1 }];
const closed = { vars: { [STORY_VAR]: 1 } };
const item = (r, zone, x, z) => r.maps[zone].items.find((i) => i.x === x && i.z === z);

test('only Black 2 and White 2 have an area map', () => {
  assert.equal(openAreaMap(b2w2Rom({ code: 'IRBO' })), null);
  assert.ok(openAreaMap(b2w2Rom({ code: 'IRDO' })));
  assert.equal(canFollowMap({ id: 'white2_us' }), true);
  assert.equal(canFollowMap({ id: 'platinum_us' }), false);
});

test('the maps: places by name, how many items and wild Pokémon – never which', () => {
  const list = mapList(T);
  assert.deepEqual(list.map((m) => [m.id, T.names[m.name], m.items, m.region]), [[1, 'Route A', 3, true], [2, 'Route B', 1, true], [3, 'Route A', 1, false]]);
  assert.deepEqual(list[0].wild, { species: 2, grass: 2, surf: 2, fish: 0 });
  assert.deepEqual(speciesCounts(T), { 1: 2, 2: 1 });
  assert.deepEqual(regionMap(T), { w: 2, h: 1, cells: [{ x: 0, z: 0, zone: 1 }, { x: 1, z: 0, zone: 2 }] });
  const all = JSON.stringify([list, speciesCounts(T), regionMap(T), mapState(T, { seeds: START, ...events(closed) }), T.zones]);
  for (const n of [...SECRET_ITEMS, ...SECRET_SPECIES]) assert.ok(!new RegExp(`\\b${n}\\b`).test(all), `${n} got out`);
});

test('a map that only repeats another one of its place is shown as that one', () => {
  const t = openAreaMap(b2w2Rom());
  t.areas = Uint8Array.from(t.areas, (v, i) => (i === 6 ? 1 : v)); // (everything under the sky)
  t.zones[1].warps[0] = { ...t.zones[1].warps[0], x: 3, z: 1 };
  assert.ok(mapList(t).every((m) => !m.part), 'an item or a person on it: a map of its own');
  Object.assign(t.zones[3], { items: [], people: [] });
  assert.ok(mapList(t).every((m) => !m.part), 'as big as the other one: no way in');
  t.zones[1].matrix = 9;
  t.byMatrix.set(9, { w: 2, h: 1, own: false, cells: [{ x: 0, z: 0, map: 0, zone: null }, { x: 1, z: 0, map: 1, zone: null }] });
  const maps = mapList(t);
  assert.deepEqual(maps.find((m) => m.id === 3).part, { id: 1, x: 1, z: -2 });
  assert.equal(maps.filter((m) => m.part).length, 1);
  assert.deepEqual(shownSpot({ zone: 3, x: 5, z: 1, flags: 'f' }, maps), { zone: 1, x: 6, z: 0, flags: 'f' }, 'kept on the map');
  assert.deepEqual(shownSpot({ zone: 3, x: null, z: null }, maps), { zone: 1, x: null, z: null });
  const at = { zone: 1, x: 5, z: 1 };
  assert.equal(shownSpot(at, maps), at);
  assert.equal(shownSpot(null, maps), null);
});

test('a story trigger closes the way until its variable moved on', () => {
  const shut = mapState(T, { seeds: START, ...events(closed) }).maps;
  assert.equal(shut[1].level, LEVEL.open);
  assert.equal(shut[2].level, LEVEL.story);
  assert.equal(shut[2].items[0].level, LEVEL.story);
  const open = mapState(T, { seeds: START, ...events({ vars: { [STORY_VAR]: 2 } }) }).maps;
  assert.equal(open[2].level, LEVEL.open);
  assert.equal(open[2].items[0].level, LEVEL.open);
});

test('doors lead into houses, and a zone alone is entered through them', () => {
  assert.equal(mapState(T, { seeds: START, ...events(closed) }).maps[3].items[0].level, LEVEL.open);
  assert.ok(entrances(T, 3).length > 0);
  assert.equal(mapState(T, { seeds: entrances(T, 3), ...events(closed) }).maps[1].level, LEVEL.open);
});

test('moves: a tree needs Cut, water needs Surf; a ledge is jumped down, not climbed', () => {
  const at = (hms, seeds = START) => mapState(T, { seeds, hms, ...events(closed) });
  assert.equal(item(at({}), 1, 4, 10).level, LEVEL.blocked);
  assert.equal(item(at({ cut: true }), 1, 4, 10).level, LEVEL.open);
  assert.equal(item(at({}), 1, 8, 14).level, LEVEL.blocked);
  assert.equal(item(at({ surf: true }), 1, 8, 14).level, LEVEL.open);
  assert.equal(at({}).maps[1].wild.surf, LEVEL.blocked);
  assert.equal(at({}).maps[1].wild.grass, LEVEL.open);
  assert.equal(item(at({}), 1, 6, 5).level, LEVEL.open, 'down the ledge');
  assert.equal(at({}, [{ zone: 1, x: 6, z: 5 }]).maps[2].level, LEVEL.none, 'not up again');
});

test('an item picked up is gone from the map, and counts as a place the player has been', () => {
  const r = mapState(T, { seeds: START, ...events({ ...closed, flags: [FLAG.ball] }) }).maps[1];
  assert.equal(r.got, 1);
  assert.equal(r.items.length, 2);
  assert.ok(!r.items.some((i) => i.x === 4 && i.z === 10));
  assert.equal(mapState(T, { seeds: [], ...events({ flags: [0x121] }) }).maps[1].level, LEVEL.open, 'known from the house’s item alone');
});

test('clouds lie over what is closed, not over the woods around the open part', () => {
  const m = mapState(T, { seeds: START, ...events(closed) }).maps;
  assert.equal(m[1].fog.length, 64);
  assert.equal(m[1].fog[0], '0');
  assert.equal(m[1].fog[7], '1', 'behind the trigger');
  assert.ok(!m[2].fog.includes('0'), 'nobody has been on Route B');
  const all = mapState(T, { seeds: START, hms: { cut: true, surf: true }, ...events({ vars: { [STORY_VAR]: 2 } }) }).maps;
  assert.ok(!all[1].fog.includes('1'), 'everything open: no cloud left');
});

test('a map’s picture has a pixel per world unit and room above', () => {
  const p = drawMap(T, 1);
  assert.deepEqual([p.w, p.h], [512, 512 + TOP]);
});

/** The test game with one building on Route A: number 7, `west` units west and `north` north of the map's middle. */
function withBuilding(west, north, mesh) {
  const t = openAreaMap(b2w2Rom());
  const old = t.chunks[0];
  const f = new Uint8Array(old.length + 20);
  f.set(old);
  const d = new DataView(f.buffer);
  d.setUint32(old.length, 1, true);
  d.setInt32(old.length + 4, -west * 4096, true);
  d.setInt32(old.length + 12, north * 4096, true);
  f[old.length + 19] = 7;
  const n = d.getUint16(2, true);
  d.setUint32(4 + (n - 1) * 4, old.length, true);
  d.setUint32(4 + n * 4, f.length, true);
  t.chunks[0] = f;
  t.kits = new Map([[t.zones[1].area, { ground: null, houses: null, models: new Map([[7, { meshes: [mesh] }]]) }]]);
  return t;
}
const corner = (x, z, y = 0) => [x, y, z, 0, 0, 1, 1, 1];

test('a building stands where the game puts it: its list counts north as up', () => {
  const roof = { tex: null, pal: null, repeat: [0, 0], flip: [0, 0], alpha: 31, s: [1, 1], t: [0, 0], diffuse: [1, 0, 0], tris: [corner(-8, -8), corner(8, -8), corner(8, 8), corner(-8, -8), corner(8, 8), corner(-8, 8)] };
  const p = drawMap(withBuilding(100, 60, roof), 1);
  const red = [];
  for (let i = 0; i < p.w * p.h; i++) if (p.rgba[i * 4 + 3]) red.push([i % p.w, Math.floor(i / p.w)]);
  assert.equal(red.length, 16 * 16);
  assert.deepEqual([red[0], red.at(-1)], [[148, TOP + 188], [163, TOP + 203]]);
});

test('the doors of a map: where they lead, and the house around them', () => {
  assert.deepEqual(doorsOf(T, 1), [{ to: 3, x: 3, z: 1, y: 0 }], 'nothing stands there');
  assert.deepEqual(doorsOf(T, 3).map((d) => d.to), [1], 'and out again');
  // 4 × 2 tiles and 32 high, its front right behind the door at 3,1 (the middle of the map is 256,256)
  const house = { tris: [corner(-32, -16), corner(32, 16), corner(32, -16, 32)] };
  const t = withBuilding(256 - 56, 256 - 8, house);
  t.areas = Uint8Array.from(t.areas, (v, i) => (i === 6 ? 1 : v)); // (under the sky)
  assert.deepEqual(doorsOf(t, 1), [{ to: 3, x: 3, z: 1, y: 0, box: [24, TOP - 24, 64, 48] }]);
  t.kits.get(t.zones[1].area).models.get(7).box = undefined;
  t.kits.get(t.zones[1].area).models.get(7).meshes = [{ tris: [corner(-8, -8), corner(8, 8), corner(8, -8, 32)] }];
  assert.equal(doorsOf(t, 1)[0].box, undefined, 'a lamp next to the door is not the house');
  t.zones[1].warps.push({ to: 2, at: 0, x: 0, z: 4095, w: 1, h: 1 });
  assert.deepEqual(doorsOf(t, 1), [], 'a street that counts along a curve');
});

test('somebody in a house is found behind its door, through more rooms, but not across the open', () => {
  const door = (to) => ({ to, x: to, z: 0 });
  const maps = [
    { id: 1, outside: true, doors: [door(10), door(20)] }, { id: 2, outside: true, doors: [door(20), door(30)] },
    { id: 10, doors: [door(1), door(11)] }, { id: 11, doors: [door(10)] }, { id: 20, doors: [door(1), door(2)] }, { id: 30, doors: [door(2)] },
  ];
  assert.equal(doorTo(maps, maps[0], 10).to, 10);
  assert.equal(doorTo(maps, maps[0], 11).to, 10, 'upstairs');
  assert.equal(doorTo(maps, maps[2], 11).to, 11, 'seen from downstairs: the stairs');
  assert.equal(doorTo(maps, maps[0], 20).to, 20, 'a gate, from either side');
  assert.equal(doorTo(maps, maps[1], 20).to, 20);
  assert.equal(doorTo(maps, maps[0], 30), null, 'a house in the next town');
  assert.equal(doorTo(maps, maps[0], 2), null);
});

test('maps indoors are called after what they are, floors after their house', () => {
  const room = (id, kind, ...to) => ({ id, name: 5, kind, doors: to.map((x) => ({ to: x })) });
  const maps = [{ id: 1, name: 5, outside: true, doors: [] }, room(2, 'house', 3), room(3, 'house', 1, 2), room(4, 'center', 1), room(6, 'house', 1), room(7, 'area', 1, 8), room(8, 'area', 7), { ...room(9, 'gym', 1), name: 6 }];
  assert.deepEqual(Object.fromEntries(structuresOf(maps, 5)), {
    2: { kind: 'house', n: 1, room: 2 }, 3: { kind: 'house', n: 1, room: 1 }, // (the one with the front door comes first)
    4: { kind: 'center' }, 6: { kind: 'house', n: 2 }, 7: { kind: 'area', n: 1 }, 8: { kind: 'area', n: 2 },
  });
  assert.deepEqual([...structuresOf(maps, 6).values()], [{ kind: 'gym' }]);
});

test('a map indoors is recognized by its model, and nothing is left around a house', () => {
  const t = openAreaMap(b2w2Rom());
  assert.equal(mapList(t).find((m) => m.id === 3).kind, 'area', 'an unknown one stays as it is');
  assert.equal(mapList(t).find((m) => m.id === 1).kind, 'area', 'indoors in the test game');
  // a black sheet with a room on it that has a black spot of its own
  const paint = (rgba, w, x0, y0, x1, y1, v) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) rgba.set([v, v, v, 255], (y * w + x) * 4); };
  const pic = { w: 10, h: 8, rgba: new Uint8ClampedArray(320) };
  paint(pic.rgba, 10, 1, 0, 10, 8, 0);
  paint(pic.rgba, 10, 3, 2, 8, 7, 200);
  paint(pic.rgba, 10, 5, 4, 6, 5, 0);
  cutOut(pic);
  assert.equal(pic.rgba.filter((v, i) => i % 4 === 3 && v).length, 25, 'only the room, with its spot');
});

/** A model file (BMD0) with one shape: the words of its display list, commands packed one a word. */
function modelFile(commands) {
  const b = new Uint8Array(0x400);
  const d = new DataView(b.buffer);
  const w16 = (o, v) => d.setUint16(o, v, true);
  const w32 = (o, v) => d.setUint32(o, v, true);
  const dict = (o, value) => { // (one entry, its value a word)
    b[o + 1] = 1;
    w16(o + 6, 8);
    w16(o + 8, 4);
    w16(o + 10, 8);
    w32(o + 12, value);
    b[o + 16] = 0x61;
  };
  w32(0, 0x30444d42);
  w16(0x0e, 1);
  w32(0x10, 0x14);
  const M = 0x14;
  w32(M, 0x304c444d);
  dict(M + 8, 0x40);
  const o = M + 0x40;
  w32(o + 4, 0x80); // the drawing commands: shape 0, the end
  b.set([5, 0, 1], o + 0x80);
  w32(o + 8, 0x90); // no materials
  w32(o + 12, 0xc0);
  w32(o + 0x1c, 4096);
  dict(o + 0xc0, 0x40);
  w32(o + 0x100 + 8, 0x10);
  let p = o + 0x110;
  for (const [c, ...words] of commands) {
    w32(p, c);
    words.forEach((v, i) => w32(p + 4 + i * 4, v));
    p += 4 + words.length * 4;
  }
  w32(o + 0x100 + 12, p - (o + 0x110));
  return b;
}

test('a corner after a normal takes its colour from the light, not the black set before it', () => {
  const vertex = [0x24, 0];
  const black = [0x20, 0];
  const normal = [0x21, 0];
  const colours = (cmds) => readModel(modelFile([[0x40, 0], ...cmds]))[0].tris.map((v) => v[5]);
  assert.deepEqual(colours([black, normal, vertex, vertex, vertex]), [1, 1, 1]);
  assert.deepEqual(colours([black, vertex, normal, vertex, black, vertex]), [0, 1, 0], 'a colour set after it counts again');
});

test('the server: worker, pictures kept, no maps for other games, a file that is gone', async () => {
  const file = join(dir, 'b2.nds');
  writeFileSync(file, rom);
  const cacheDir = join(dir, 'cache');
  const index = await areaMapFor({ file }, { what: 'index' }, { cacheDir });
  assert.equal(index.maps.length, 3);
  const png = await areaMapFor({ file }, { what: 'picture', zone: 1 }, { cacheDir });
  assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG');
  const [folder] = readdirSync(join(cacheDir, 'areamap'));
  assert.deepEqual(readdirSync(join(cacheDir, 'areamap', folder)), ['1.png']);
  assert.deepEqual(await areaMapFor({ file }, { what: 'picture', zone: 1 }, { cacheDir }), png);
  await assert.rejects(areaMapFor({ file }, { what: 'picture', zone: 55 }, { cacheDir }), (e) => e.status === 404);
  const state = await areaMapFor({ file }, { what: 'state', input: stateInput({ seeds: [{ zone: 3 }] }) }, { cacheDir });
  assert.equal(state.maps[1].level, LEVEL.open, 'only the zone is known: in through its door');
  const other = join(dir, 'w1.nds');
  writeFileSync(other, b2w2Rom({ code: 'IRAO' }));
  assert.equal(await areaMapFor({ file: other }, { what: 'index' }, { cacheDir }), null);
  await assert.rejects(areaMapFor({ file: join(dir, 'none.nds') }, { what: 'index' }, { cacheDir }), (e) => e.status === 404);
});

test('the map keeps the player in the middle and stops at its own edges', () => {
  const v = (x, y, more) => followView({ at: [x, y], w: 1000, h: 864, top: 64, k: 1, bw: 200, bh: 100, ...more });
  assert.deepEqual(v(500, 400), [-400, -350], 'in the middle');
  assert.deepEqual(v(500, 400, { k: 2 }), [-900, -750]);
  assert.deepEqual(v(20, 80), [-0, -64], 'the left and upper edge: not the empty rows above the map');
  assert.deepEqual(v(990, 860), [-800, -764], 'the right and lower edge');
  assert.deepEqual(v(20, 400), [-0, -350], 'one edge holds only its own direction');
  assert.deepEqual(v(500, 40), [-400, -24], 'up on a cliff at the edge: still in sight');
  assert.deepEqual(v(20, 400, { bw: 1200 }), [100, -350], 'narrower than the frame: in the middle of it');
});

test('a picture’s address changes with how pictures are drawn: the browser keeps no old ones', () => {
  const q = new URL(pictureUrl('/api/rom?x=1&y=2', 445), 'http://x').searchParams;
  assert.deepEqual([q.get('v'), q.get('zone'), q.get('src')], [String(PICTURES), '445', '/api/rom?x=1&y=2']);
});

test('partners on the map: from their Shared World messages, kept in a battle, gone when they go quiet', () => {
  const walk = (x, y, more = {}) => ({ t: 'p', from: 'p2', w: packState({ fam: 23, map: 445, x, y, h: 32, facing: 1, kind: 'walk', gender: 0, ...more }, 1, 0) });
  const spots = () => matesNow().map(({ slot, zone, x, z, y }) => [slot, zone, x, z, y]);
  assert.equal(mateMessage(walk(328, 360), 0), true);
  assert.deepEqual(spots(), [['p2', 445, 20, 22, 32]], 'world units → tiles');
  assert.equal(mateMessage(walk(332, 360), 100), false, 'still on the same tile: nothing to draw');
  assert.equal(mateMessage(walk(0, 0, { hidden: true }), 7000), false);
  assert.equal(matesGone(12000), false, 'in a battle: heard of, so still there');
  assert.equal(spots().length, 1);
  assert.equal(matesGone(16000), true);
  assert.deepEqual(spots(), []);
  assert.equal(mateMessage(walk(328, 360, { fam: 21 }), 0), false, 'Platinum’s places are not on this map');
  for (const bad of [null, { t: 'p', from: 'p2', w: ['x'] }, { t: 'p', from: 7, w: walk(1, 1).w }, { t: 'wave', from: 'p2' }]) assert.equal(mateMessage(bad, 0), false);
  let hear;
  attachMates({ onWorld: (fn) => ((hear = fn), () => (hear = null)) });
  hear(walk(328, 360));
  hear({ t: 'p', from: 'p3', w: walk(16, 32).w });
  assert.deepEqual(spots().map((s) => s[0]), ['p2', 'p3']);
  hear({ t: 'bye', from: 'p3' });
  assert.deepEqual(spots().map((s) => s[0]), ['p2']);
  attachMates(null);
  assert.deepEqual([spots(), hear], [[], null], 'the run was closed');
});

test('what the page sends is taken only as far as it makes sense', () => {
  assert.deepEqual(stateInput(null), { seeds: [], hms: { cut: false, surf: false, strength: false, waterfall: false }, flags: null, work: null });
  const r = stateInput({ seeds: [{ zone: 1, x: 2, z: 3 }, { zone: -1 }, 'x', { zone: 4, x: 1e9, z: 0 }], hms: { surf: true, cut: 'yes' }, flags: 'AQI=', work: 'A'.repeat(99999) });
  assert.deepEqual(r.seeds, [{ zone: 1, x: 2, z: 3 }, { zone: 4 }]);
  assert.deepEqual(r.hms, { cut: false, surf: true, strength: false, waterfall: false });
  assert.deepEqual([...r.flags], [1, 2]);
  assert.equal(r.work, null);
});

test('read from the running game: place, flags, HMs – and nothing from a copy of the party', () => {
  const core = 0x0221e424;
  const base = core - 0x18e00;
  const ram = new Uint8Array(0x400000);
  const dv = new DataView(ram.buffer);
  const o = (a) => a - 0x02000000;
  dv.setUint16(o(base) + 0x19414, 1234, true);
  dv.setUint16(o(base) + 0x19416, 5678, true);
  dv.setUint16(o(base) + 0x18400 + 0x624, HMS.surf, true);
  dv.setUint16(o(base) + 0x18400 + 0x626, 1, true);
  ram[o(base) + EVENT.flags + 3] = 7;
  dv.setUint32(0x23b484, 445, true);
  dv.setUint32(0x23b488, 43.5 * 65536, true);
  dv.setUint32(0x23b48c, 32 * 4096, true);
  dv.setUint32(0x23b490, 45.5 * 65536, true);
  const read = (a, n) => ram.slice(o(a), o(a) + n);
  const state = { partyAddr: core, b2w2Last: [445, 130] };
  const r = readMapState({ id: 'white2_us' }, read, state, ['abcd-1234-5678']);
  assert.deepEqual([r.zone, r.x, r.z, r.y, r.hms.surf, r.hms.cut, r.flags[3]], [445, 43, 45, 32, true, false, 7]);
  assert.deepEqual(readMapSpot({ id: 'white2_us' }, read), { zone: 445, x: 43, z: 45, y: 32, at: [43, 45] });
  dv.setUint32(0x23b488, 43.75 * 65536, true);
  assert.deepEqual(readMapSpot({ id: 'white2_us' }, read).at, [43.25, 45], 'on the way to the next tile');
  assert.equal(readMapSpot({ id: 'black2_us' }, read), null);
  assert.equal(readMapState({ id: 'black2_us' }, read, state, ['abcd-1234-5678']).x, null, 'the spot is only known in White 2');
  assert.equal(readMapState({ id: 'white2_us' }, read, { ...state, b2w2Last: [446, 1] }, ['abcd-1234-5678']).x, null, 'in the middle of a door');
  assert.equal(readMapState({ id: 'white2_us' }, read, state, ['abcd-1-2']), null, 'somebody else’s save data');
  assert.equal(readMapState({ id: 'white2_us' }, read, {}, []), null);
});

test('wild Pokémon met: remembered with their levels, the area’s encounter counts, nothing else shows', () => {
  let met = withMet({}, 504, 4);
  assert.deepEqual(met, { 504: [4, 4] });
  assert.equal(withMet(met, 504, 4), met, 'nothing new: the same object, so nothing is written');
  met = withMet(withMet(met, 504, 7), 506, null);
  assert.deepEqual(met, { 504: [4, 7], 506: [0, 0] });
  assert.deepEqual(withMet(met, 506, 3)[506], [3, 3]);

  const manifest = { id: 'abcd1234', mode: 'soullink', game: { id: 'white2-us', system: 'nds', code: 'IRDO' }, players: { p1: { name: 'A' }, p2: { name: 'B' } } };
  const doc = new RunDoc('abcd1234');
  doc._persistSoon = () => {};
  const at = { doc, manifest, me: 'p1', place: 124, name: 'Route 19' };
  assert.deepEqual(metAt(at), []);
  assert.equal(encounterAt(at), null);
  doc.set('wild:p1:124', met);
  doc.set('wild:p2:124', { 509: [2, 2] });
  doc.set('area:m5-124', { name: 'Route 19', met: [124], auto: true, order: 1 });
  doc.set('enc:m5-124:p1', { outcome: 'caught', species: 531, key: 'k' });
  assert.deepEqual(metAt(at).map((m) => m.species), [504, 506, 531], 'a partner’s stay theirs');
  assert.equal(encounterAt(at).species, 531);
  assert.deepEqual(metAt({ state: { seen: { 7: { 25: [5, 5] } } }, place: 7 }), [{ species: 25, from: 5, to: 5 }]);
});
