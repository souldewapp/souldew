// 3DS catches sent to the PC (#89 – randomized Alpha Sapphire; a DexNav chain fills the team fast): with six Pokémon in
// the team a catch goes straight to the PC, and souldew read only the team – the catch counted once the player took it
// into the team, and its area stayed open meanwhile. Now the PC is read too (shared/live/gen67.mjs readCtrPc): the save
// data's 31 (Gen 7: 32) boxes of 232-byte PK6/PK7 slots, an empty one the game's encrypted blank. Synthetic memory built
// from the struct format; the blank and the addresses as measured in Y 1.0 and Omega Ruby 1.0 (US cartridges).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import {
  encryptPK6, BOX_SIZE, SLOT_STRIDE, STATS_OFFSET, PARTY_BYTES, readGen67, pcSlot, pcFromBytes, pcBytes, pcWindows, pcCandidates, readCtrPc,
  pcReadDue, pcCatches, PC_BOXES, PC_AFTER_BATTLE_MS, PC_IDLE_MS, PC_RETRY_MS, PC_AFTER_BATTLE_FOR,
} from '../shared/live/gen67.mjs';
import { findEntry } from '../shared/live/parse.mjs';

const ROOT = new URL('../', import.meta.url).href;
registerHooks({
  resolve(spec, ctx, next) {
    return spec.startsWith('/shared/') ? next(ROOT + spec.slice(1), ctx) : next(spec, ctx);
  },
});
const { RunDoc } = await import('../web/lib/doc.mjs');
const R = await import('../web/lib/run.mjs');

const TABLE = JSON.parse(readFileSync(new URL('../shared/data/addresses.json', import.meta.url), 'utf8'));
const XY = findEntry(TABLE, { platform: '3ds', titleId: '0004000000055E00' }); // Y
const ORAS = findEntry(TABLE, { platform: '3ds', titleId: '000400000011C400' }); // Omega Ruby
const SM = findEntry(TABLE, { platform: '3ds', titleId: '0004000000164800' }); // Sun
const USUM = findEntry(TABLE, { platform: '3ds', titleId: '00040000001B5000' }); // Ultra Sun

const w16 = (b, o, v) => {
  b[o] = v & 0xff;
  b[o + 1] = (v >> 8) & 0xff;
};
const w32 = (b, o, v) => {
  for (let i = 0; i < 4; i++) b[o + i] = (v >>> (8 * i)) & 0xff;
};
const hexOf = (b) => Buffer.from(b).toString('hex');

/**
 * The game's empty slot, decrypted (as read live, US cartridges): species 0, "Egg" as the nickname, and the console's
 * country, region, 3DS region and language at 0xE0–0xE3 (49 – the US, 2, 1 – the Americas, 2 – English).
 */
function blankPlain() {
  const d = new Uint8Array(BOX_SIZE);
  [...'Egg'].forEach((c, i) => w16(d, 0x40 + i * 2, c.charCodeAt(0)));
  d.set([0x31, 0x02, 0x01, 0x02], 0xe0);
  return d;
}
const BLANK = encryptPK6(blankPlain());

/** A decrypted PK6/PK7 (232 bytes, or 260 with party stats). */
function plain({ ec = 0x1234567, pid = 0xa1b2c3d4, species = 263, tid = 12345, sid = 54321, met = 206, metLevel = 3, egg = false, eggLoc = 0, nick = 'Zigzagoon', party = false } = {}) {
  const d = new Uint8Array(BOX_SIZE + (party ? 0x1c : 0));
  w32(d, 0, ec);
  w16(d, 0x08, species);
  w16(d, 0x0c, tid);
  w16(d, 0x0e, sid);
  w32(d, 0x18, pid);
  d[0x1d] = 2;
  [...nick].forEach((c, i) => w16(d, 0x40 + i * 2, c.charCodeAt(0)));
  w16(d, 0x5a, 33);
  w32(d, 0x74, egg ? 0x40000000 : 0);
  w16(d, 0xd8, eggLoc);
  w16(d, 0xda, met);
  d[0xdd] = metLevel;
  if (party) {
    d[0xec] = 20;
    w16(d, 0xf0, 40);
    w16(d, 0xf2, 50);
    for (let o = 0xf4; o < 0xfe; o += 2) w16(d, o, 30);
  }
  return d;
}
const boxMon = (o) => encryptPK6(plain(o)).subarray(0, BOX_SIZE);

/** A whole PC of generation `gen`: the blank everywhere, `mons` { index: encrypted 232 bytes } placed. */
function pcImage(gen, mons = {}) {
  const b = new Uint8Array(pcBytes(gen));
  for (let i = 0; i < b.length / BOX_SIZE; i++) b.set(mons[i] || BLANK, i * BOX_SIZE);
  return b;
}

/** Six RAM party slots (memory order). */
function ramParty(list) {
  const r = new Uint8Array(PARTY_BYTES);
  list.forEach((p, i) => {
    const e = encryptPK6(p);
    r.set(e.subarray(0, BOX_SIZE), i * SLOT_STRIDE);
    r.set(e.subarray(BOX_SIZE), i * SLOT_STRIDE + STATS_OFFSET);
  });
  return r;
}

/** A 3DS player's memory: `map` { addr: bytes }; watch() takes at most `room` regions of ≤ 64 KB (like ctrplayer.mjs). */
function player(map, { room = 16 } = {}) {
  const watched = new Map(); // key → regions
  const log = [];
  const read = (addr, len) => {
    const inWatch = [...watched.values()].flat().some((r) => addr >= r.addr && addr + len <= r.addr + r.len);
    for (const [a, b] of Object.entries(map)) {
      const at = addr - Number(a);
      if (at >= 0 && at + len <= b.length) return inWatch || len <= PARTY_BYTES + 0x100 ? b.subarray(at, at + len) : null;
    }
    return null;
  };
  return {
    log,
    watched,
    read,
    async watch(regions = [], key = 'extra') {
      log.push({ key, n: regions.length });
      if (regions.some((r) => r.len > 0x10000)) return false;
      if (regions.length) watched.set(key, regions);
      else watched.delete(key);
      return [...watched.values()].flat().length <= room;
    },
  };
}

test('the blank PC slot: byte for byte what Y 1.0 and Omega Ruby 1.0 hold in every empty slot – read as empty', () => {
  // (measured live: the first 24 bytes of each of the 930 slots from 0x08C861B8 / 0x08C9A144 in a new game)
  assert.equal(hexOf(BLANK.subarray(0, 24)), '000000000000450500007ee97152b031428ecce2c5afdb67');
  assert.equal(pcSlot(BLANK, 6), 'empty');
  assert.equal(pcSlot(BLANK, 7), 'empty');
  assert.equal(pcSlot(new Uint8Array(BOX_SIZE), 6), null, 'zeros are no slot of a PC');
  const m = pcSlot(boxMon({ species: 263, met: 206, metLevel: 3 }), 6);
  assert.deepEqual([m.species, m.nickname, m.metLocation, m.metLevel, m.key, m.isEgg], [263, 'Zigzagoon', 206, 3, 'a1b2c3d4-12345-54321', false]);
  assert.equal(pcSlot(boxMon({ species: 750 }), 6), null, 'Gen 6 has no #750');
  assert.equal(pcSlot(boxMon({ species: 750 }), 7).species, 750);
  const torn = Uint8Array.from(boxMon({}));
  torn[100] ^= 0xff;
  assert.equal(pcSlot(torn, 6), null, 'a slot failing its checksum');
});

test('pcFromBytes: the whole PC – its Pokémon with box and slot; another update\'s address, zeros or garbage are no PC', () => {
  assert.deepEqual(PC_BOXES, { 6: 31, 7: 32 });
  assert.equal(pcBytes(6), 31 * 30 * 232);
  assert.equal(pcBytes(7), 32 * 30 * 232);
  const z = boxMon({ pid: 1, ec: 11, species: 263 });
  const egg = boxMon({ pid: 2, ec: 22, species: 0x7c, egg: true, nick: 'Egg' });
  const img = pcImage(6, { 37: z, 929: egg });
  const pc = pcFromBytes(img, 6);
  assert.equal(pc.bad, 0);
  assert.deepEqual(pc.mons.map((m) => [m.species, m.box, m.slot, m.isEgg, m.level, m.hp, m.maxHp]), [[263, 1, 7, false, null, null, null], [0x7c, 30, 29, true, null, null, null]]);
  assert.deepEqual(pcFromBytes(pcImage(6), 6), { mons: [], bad: 0 }, 'a new game: an empty PC, read');
  // the 1.4 address read on a 1.0 cartridge: the same bytes 0x10 off – not a single slot checks out
  const shifted = new Uint8Array(img.length);
  shifted.set(img.subarray(0x10));
  assert.equal(pcFromBytes(shifted, 6), null);
  assert.equal(pcFromBytes(new Uint8Array(pcBytes(6)), 6), null, 'memory not set up yet');
  assert.equal(pcFromBytes(img.subarray(0, 1000), 6), null, 'too short');
  // a Bad Egg or a slot the game is writing: a few are let through, more are no PC
  const few = Uint8Array.from(img);
  for (let i = 0; i < 8; i++) few[(100 + i) * BOX_SIZE + 50] ^= 0xff;
  assert.equal(pcFromBytes(few, 6).bad, 8);
  few[300 * BOX_SIZE + 50] ^= 0xff;
  assert.equal(pcFromBytes(few, 6), null);
  // Gen 7: 32 boxes – a Gen 6 sized read isn't one
  const sun = pcImage(7, { 959: boxMon({ pid: 3, ec: 33, species: 731, met: 6 }) });
  assert.deepEqual(pcFromBytes(sun, 7).mons.map((m) => [m.species, m.box, m.slot]), [[731, 31, 29]]);
  assert.equal(pcFromBytes(img, 7), null);
});

test('the PC\'s addresses: every update of every 3DS game, read in four 64 KB windows; the team\'s update first', () => {
  assert.deepEqual(XY.partyAddrs.map((a) => [a.version, a.box]), [['1.5', '0x08C861C8'], ['1.0', '0x08C861B8']]);
  assert.deepEqual(ORAS.partyAddrs.map((a) => [a.version, a.box]), [['1.4', '0x08C9E134'], ['1.0', '0x08C9A144']]);
  assert.equal(SM.partyAddrs[0].box, '0x330D9838');
  assert.equal(USUM.partyAddrs[0].box, '0x33015AB0');
  // each update's PC lies as far from its party, badges and bag as the other update's (the save data moved as one)
  for (const e of [XY, ORAS]) {
    const [n, o] = e.partyAddrs.map((a) => ({ party: parseInt(a.addr, 16), box: parseInt(a.box, 16), bag: parseInt(a.bag, 16) }));
    assert.equal(n.box - o.box, n.party - o.party, e.id);
    assert.equal(n.box - o.box, n.bag - o.bag, e.id);
  }
  const wins = pcWindows(0x08c9a144, 6);
  assert.equal(wins.length, 4);
  assert.ok(wins.every((w) => w.len <= 0x10000 && w.name === 'pc'));
  assert.equal(wins.reduce((s, w) => s + w.len, 0), pcBytes(6));
  assert.equal(wins[3].addr + wins[3].len, 0x08c9a144 + pcBytes(6));
  assert.equal(pcWindows(0x330d9838, 7).reduce((s, w) => s + w.len, 0), pcBytes(7));
  // the order: the one read last, then the update whose address holds the team, the update the game runs, the rest
  const at = (st) => pcCandidates(ORAS, st).map((c) => c.version);
  assert.deepEqual(at({}), ['1.4', '1.0']);
  assert.deepEqual(at({ g67: 1 }), ['1.0', '1.4']);
  assert.deepEqual(at({ ctrVersion: '1.0' }), ['1.0', '1.4']);
  assert.deepEqual(at({ g67: 0, ctrVersion: '1.0' }), ['1.4', '1.0']);
  assert.deepEqual(at({ g67: 2, ctrVersion: '1.0' }), ['1.0', '1.4'], 'a party object the search found: the running update');
  assert.deepEqual(at({ g67: 1, ctrPcAt: 0x08c9e134 }), ['1.4', '1.0']);
  assert.deepEqual(pcCandidates({ gen: 6, partyAddrs: [{ addr: '0x1' }] }, {}), [], 'no PC known: nothing to read');
});

test('readCtrPc: Omega Ruby 1.0 – the PC read through the player\'s extra regions, kept, and the regions let go', async () => {
  const z = boxMon({ pid: 0x51, ec: 0x52, species: 263, met: 206 });
  const mem = player({ 0x08c9a144: pcImage(6, { 5: z }) });
  const state = { g67: 1 };
  const r = await readCtrPc(ORAS, mem, state);
  assert.deepEqual([r.found, r.version, r.mons, r.bad], ['0x8C9A144', '1.0', 1, 0]);
  assert.equal(state.ctrPc.mons[0].species, 263);
  assert.equal(state.ctrPcAt, 0x08c9a144);
  assert.equal(state.ctrPcRead, null);
  assert.equal(mem.watched.size, 0, 'the windows are let go');
  assert.deepEqual(mem.log.map((x) => [x.key, x.n]), [['pc', 4], ['pc', 0]]);

  // the update isn't known (a party object found in the heap): 1.4's address reads nothing that checks out, then 1.0's
  const s2 = { ctrVersion: null };
  const mem2 = player({ 0x08c9a144: pcImage(6, { 5: z }), 0x08c9e134: new Uint8Array(pcBytes(6)).fill(0x5a) });
  const r2 = await readCtrPc(ORAS, mem2, s2);
  assert.equal(r2.found, '0x8C9A144');
  assert.deepEqual(r2.tried, [{ at: '0x8C9E134', why: 'invalid' }]);
  // … and the next read starts where it was
  assert.equal(pcCandidates(ORAS, s2)[0].addr, 0x08c9a144);

  // nothing that is a PC: none kept, tried again later (PC_RETRY_MS, then only every PC_IDLE_MS)
  const s3 = {};
  const r3 = await readCtrPc(ORAS, player({}), s3);
  assert.deepEqual([r3.found, r3.why, s3.ctrPc, s3.ctrPcFails], [null, 'unread', null, 1]);

  // the regions are taken (a search of the heap holds them): the PC read before stays
  const s4 = { ctrPc: { mons: [], at: 1 } };
  const r4 = await readCtrPc(ORAS, player({ 0x08c9a144: pcImage(6) }, { room: 2 }), s4);
  assert.equal(r4.why, 'noMemory');
  assert.deepEqual(s4.ctrPc, { mons: [], at: 1 });
  assert.equal(s4.ctrPcFails, undefined);

  // never next to a search of the heap (they share the player's 16 regions); two calls share one read
  assert.equal(await readCtrPc(ORAS, mem, { g67Search: Promise.resolve() }), null);
  const s5 = {};
  const [a, b] = [readCtrPc(ORAS, mem, s5), readCtrPc(ORAS, mem, s5)];
  assert.equal(a, b);
  await a;
  assert.equal(await readCtrPc({ gen: 5 }, mem, {}), null);
});

test('readGen67 hands the PC on as `box`: the player\'s own Pokémon only – no trade, no team member twice; gone with the team', async () => {
  const own = { tid: 4321, sid: 8765 };
  const team = [1, 2, 3, 4, 5, 6].map((i) => plain({ ...own, ec: 0x100 + i, pid: 0x200 + i, species: 255 + i, met: 204, party: true, nick: `M${i}` }));
  const party = ramParty(team);
  // in the PC: a catch sent there (the team is full), an earlier one, a Wonder Trade (another trainer's), an egg, and
  // the copy of a team member the game shows in both for a moment
  const catchNow = boxMon({ ...own, ec: 0x301, pid: 0x401, species: 263, met: 206 });
  const older = boxMon({ ...own, ec: 0x302, pid: 0x402, species: 261, met: 204 });
  const traded = boxMon({ tid: 1, sid: 2, ec: 0x303, pid: 0x403, species: 133, met: 30 });
  const egg = boxMon({ ...own, ec: 0x304, pid: 0x404, species: 175, egg: true, eggLoc: 60002, nick: 'Egg' });
  const twin = encryptPK6(team[0]).subarray(0, BOX_SIZE);
  const map = { 0x08cf727c: party, 0x08c9a144: pcImage(6, { 0: older, 1: twin, 31: traded, 60: egg, 61: catchNow }) };
  const mem = player(map);
  const state = {};
  const first = readGen67(ORAS, mem.read, state);
  assert.equal(first.party.length, 6);
  assert.equal(first.box, undefined, 'no PC read yet');
  assert.equal(state.g67, 1);
  await readCtrPc(ORAS, mem, state);
  const res = readGen67(ORAS, mem.read, state);
  assert.deepEqual(res.box.map((m) => m.species).sort(), [175, 261, 263]);
  assert.ok(res.box.every((m) => m.level === null && m.hp === null && m.status === 0));
  // the team gone for a few polls (the title screen, a reset): the PC read before goes with it
  const none = { ...map, 0x08cf727c: new Uint8Array(PARTY_BYTES) };
  for (let i = 0; i < 4; i++) readGen67(ORAS, player(none).read, state);
  assert.ok(state.ctrPc);
  readGen67(ORAS, player(none).read, state);
  assert.equal(state.ctrPc, null);
  assert.equal(readGen67(ORAS, mem.read, state).box, undefined);
  // pcCatches: the trainer most of the team has is the player – a traded team member doesn't make its trainer one
  assert.equal(pcCatches({}, []), null);
  const mixed = [{ key: 'a-4321-8765' }, { key: 'b-4321-8765' }, { key: 'c-1-2' }];
  assert.deepEqual(pcCatches({ ctrPc: { mons: [{ key: 'd-1-2' }, { key: 'e-4321-8765' }, { key: 'a-4321-8765' }] } }, mixed).map((m) => m.key), ['e-4321-8765']);
});

test('pcReadDue: once the team is there, every few seconds after a wild battle that ended with a full team, else once a minute', () => {
  const t = 1_000_000;
  const six = new Array(6).fill({ key: 'x' });
  const five = six.slice(1);
  assert.equal(pcReadDue({ gen: 6, partyAddrs: [{ addr: '0x1' }] }, {}, t), false, 'no PC known');
  assert.equal(pcReadDue(ORAS, {}, t), true, 'never read: now');
  assert.equal(pcReadDue(ORAS, { ctrPcTried: t - PC_RETRY_MS + 1 }, t), false);
  assert.equal(pcReadDue(ORAS, { ctrPcTried: t - PC_RETRY_MS }, t), true);
  assert.equal(pcReadDue(ORAS, { ctrPcTried: t - PC_RETRY_MS, ctrPcFails: 3 }, t), false, 'no PC after a few tries: once a minute');
  assert.equal(pcReadDue(ORAS, { ctrPcTried: t - PC_IDLE_MS, ctrPcFails: 3 }, t), true);
  const read = { ctrPc: { mons: [] }, ctrPcTried: t - PC_AFTER_BATTLE_MS };
  assert.equal(pcReadDue(ORAS, read, t, { party: six, wildEnd: t - 5000 }), true);
  assert.equal(pcReadDue(ORAS, read, t, { party: five, wildEnd: t - 5000 }), false, 'room in the team: the catch goes there');
  assert.equal(pcReadDue(ORAS, read, t, { party: six, wildEnd: t - PC_AFTER_BATTLE_FOR }), false, 'long after the battle');
  assert.equal(pcReadDue(ORAS, { ...read, ctrPcTried: t - PC_IDLE_MS }, t, { party: five }), true);
  for (const busy of ['ctrPcRead', 'g67Search', 'ctrBagSearch']) assert.equal(pcReadDue(ORAS, { [busy]: Promise.resolve() }, t), false, busy);
  assert.equal(pcReadDue(SM, {}, t), true, 'Sun/Moon too');
});

// ---- the run: the catch in the PC is filed like one in the team -----------------------------------------------------

function mkDoc() {
  const d = new RunDoc('t');
  d.by = 'a';
  d._persistSoon = () => {};
  return d;
}
const AS = { id: 'r', game: { system: '3ds', code: 'ECLA' }, mode: 'nuzlocke', players: { p1: { name: 'A' } } };
const liveMon = (o) => {
  const m = pcSlot(boxMon(o), 6);
  return { ...m, level: null, hp: null, maxHp: null, status: 0 };
};

test('applySnapshot: a full team\'s catch in the 3DS PC is its area\'s encounter; a known Pokémon deposited is no new one', async () => {
  const d = mkDoc();
  const team = [1, 2, 3, 4, 5, 6].map((i) => ({ ...liveMon({ ec: 0x100 + i, pid: 0x200 + i, species: 255 + i, met: 170 + i }), level: 20, hp: 40, maxHp: 50 }));
  R.applySnapshot(d, AS, 6, 'p1', { source: 'live', party: team });
  const filed = Object.keys(d.scan('enc:')).length;
  assert.equal(filed, 6);
  // the PC read: nothing new in it yet (a team member deposited is the same Pokémon)
  const deposited = { ...team[5], inParty: false, level: null, hp: null, maxHp: null };
  const r0 = R.applySnapshot(d, AS, 6, 'p1', { source: 'live', party: team.slice(0, 5), box: [deposited] });
  assert.deepEqual([r0.newCatches, r0.inbox, r0.alerts], [[], [], []]);
  // a catch with six in the team: in the PC only – filed under the place it was met, like one in the team
  const caught = liveMon({ ec: 0x301, pid: 0x401, species: 263, met: 204, metLevel: 4 });
  const r1 = R.applySnapshot(d, AS, 6, 'p1', { source: 'live', party: team, box: [caught] });
  assert.deepEqual(r1.newCatches, ['m6-204']);
  const enc = R.encounter(d, 'm6-204', 'p1');
  assert.deepEqual([enc.outcome, enc.species, enc.key, enc.level], ['caught', 263, caught.key, 4]);
  // read again (the PC is handed on with every poll): nothing more
  const r2 = R.applySnapshot(d, AS, 6, 'p1', { source: 'live', party: team, box: [caught] });
  assert.deepEqual([r2.newCatches, r2.inbox], [[], []]);
  // a PC read made before the catch, then none (the title screen): nothing goes missing – the PC is no full picture
  const r3 = R.applySnapshot(d, AS, 6, 'p1', { source: 'live', party: team });
  assert.deepEqual(r3.alerts, []);
  // a hatched egg sent to the PC: not an encounter of the place it hatched
  const hatched = liveMon({ ec: 0x302, pid: 0x402, species: 175, met: 204, eggLoc: 60002 });
  const r4 = R.applySnapshot(d, AS, 6, 'p1', { source: 'live', party: team, box: [caught, hatched] });
  assert.deepEqual([r4.newCatches, r4.inbox.map((x) => x.reason)], [[], ['egg']]);
});

test('an imported save: the PC read with the first snapshots is set aside like the team (#89 with a save brought along)', () => {
  const d = mkDoc();
  R.markSaveImport(d, 'p1');
  const team = [{ ...liveMon({ ec: 0x101, pid: 0x201, species: 256, met: 171 }), level: 20, hp: 40, maxHp: 50 }];
  R.applySnapshot(d, AS, 6, 'p1', { source: 'live', party: team });
  assert.equal(d.get('simport:p1').done, undefined, 'the PC not read yet');
  const old = liveMon({ ec: 0x301, pid: 0x401, species: 263, met: 204 });
  const r = R.applySnapshot(d, AS, 6, 'p1', { source: 'live', party: team, box: [old] });
  assert.deepEqual(r.newCatches, []);
  assert.equal(d.get(`ign:p1:${old.key}`).reason, 'imported');
  assert.equal(d.get('simport:p1').done, true);
});

test('"not caught?" with a full team: asked only where the PC is read (before 3.3.3 never on the 3DS games)', () => {
  const d = mkDoc();
  const team = [1, 2, 3, 4, 5, 6].map((i) => ({ ...liveMon({ ec: 0x100 + i, pid: 0x200 + i, species: 255 + i, met: 170 + i }), level: 20, hp: 40, maxHp: 50 }));
  R.applySnapshot(d, AS, 6, 'p1', { source: 'live', party: team, box: [] });
  const q = { foe: { species: 263, level: 4 }, wild: true, from: 1000, here: { gen: 6, id: 204, name: 'Route 116' } };
  assert.equal(R.missedQuestion(d, AS, null, 'p1', { ...q, boxes: false, partySize: 6 }), false);
  assert.equal(R.missedQuestion(d, AS, null, 'p1', { ...q, boxes: true, partySize: 6 }), true);
  assert.equal(R.missedQuestion(d, AS, null, 'p1', { ...q, boxes: true, partySize: 6, newMonAt: 2000 }), false, 'its catch turned up in the PC');
});
