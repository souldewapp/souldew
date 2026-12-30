// Auto-box (shared/live/autobox.mjs, web/lib/autobox.mjs): a partner's Pokémon died → the player's linked one goes into
// the PC, only while the game stands still on the field, never the last one that can battle.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { boxMon, onField, canAutoBox } from '../shared/live/autobox.mjs';
import { encryptPK4, decryptPK4 } from '../shared/gen4save.mjs';

const ROOT = new URL('../', import.meta.url).href;
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('/shared/')) return next(ROOT + spec.slice(1), ctx);
    if (spec === '/vendor/htm-preact.mjs') return next(`${ROOT}node_modules/htm/preact/standalone.module.js`, ctx);
    return next(spec, ctx);
  },
});
const { boxDue, AutoBoxer } = await import('../web/lib/autobox.mjs');
const { RunDoc } = await import('../web/lib/doc.mjs');
const { rules } = await import('../web/lib/run.mjs');

const ENTRY = { id: 'white2_us', gen: 5 };
const CORE = 0x0221e424;
const BASE = CORE - 0x18e00;
const BUSY = 0x0223b2d8;
const key = (pid) => `${pid.toString(16).padStart(8, '0')}-1234-5678`;

function mon(pid, { hp = 20, egg = false } = {}) {
  const d = new Uint8Array(220);
  const v = new DataView(d.buffer);
  v.setUint32(0, pid, true);
  v.setUint16(0x08, 504, true);
  v.setUint16(0x0c, 1234, true);
  v.setUint16(0x0e, 5678, true);
  if (egg) v.setUint32(0x38, 0x40000000, true);
  v.setUint16(0x8e, hp, true);
  v.setUint16(0x90, 20, true);
  return encryptPK4(d);
}

/** A game's memory with this team on the field, and the player's way in and out of it. */
function game(team, { boxes = 0 } = {}) {
  const ram = new Uint8Array(0x400000);
  const v = new DataView(ram.buffer);
  const o = (a) => a - 0x02000000;
  v.setUint32(o(CORE), 6, true);
  v.setUint32(o(CORE) + 4, team.length, true);
  team.forEach((m, i) => ram.set(m, o(CORE) + 8 + i * 220));
  v.setUint16(o(BASE) + 0x19414, 1234, true);
  v.setUint16(o(BASE) + 0x19416, 5678, true);
  for (let i = 0; i < boxes; i++) ram.set(mon(0x9000 + i).subarray(0, 136), o(BASE) + 0x400 + Math.floor(i / 30) * 0x1000 + (i % 30) * 136);
  const g = {
    ram, writes: 0, onFresh: null,
    busy: (x) => v.setUint32(o(BUSY), x, true),
    io: {
      read: (a, n) => ram.slice(o(a), o(a) + n),
      write: async (a, b) => { g.writes++; ram.set(b, o(a)); return true; },
      fresh: async () => { g.onFresh?.(); return true; },
    },
    team: () => Array.from({ length: v.getUint32(o(CORE) + 4, true) }, (_, i) => {
      const { data, checksumOk } = decryptPK4(ram.slice(o(CORE) + 8 + i * 220, o(CORE) + 8 + (i + 1) * 220));
      assert.ok(checksumOk);
      return key(new DataView(data.buffer, data.byteOffset).getUint32(0, true));
    }),
    box: (box, slot) => ram.slice(o(BASE) + 0x400 + box * 0x1000 + slot * 136, o(BASE) + 0x400 + box * 0x1000 + (slot + 1) * 136),
  };
  return g;
}
const go = (g, k) => boxMon(ENTRY, g.io, { partyAddr: CORE }, k, { settle: 0 });

test('only games it was checked in', async () => {
  assert.equal(canAutoBox(ENTRY), true);
  assert.equal(canAutoBox({ id: 'black2_us' }), false);
  assert.deepEqual(await boxMon({ id: 'black2_us' }, game([mon(1)]).io, { partyAddr: CORE }, key(1)), { why: 'unsupported' });
});

test('the Pokémon goes into the first empty slot as it is, the team moves up', async () => {
  const g = game([mon(1), mon(2), mon(3)], { boxes: 31 });
  assert.deepEqual(await go(g, key(2)), { ok: true, box: 1, slot: 1 });
  assert.deepEqual(g.team(), [key(1), key(3)]);
  assert.deepEqual(g.box(1, 1), mon(2).slice(0, 136));
});

test('nothing is written in a battle, a menu, or when one opens in between', async () => {
  const g = game([mon(1), mon(2)]);
  g.busy(0x02260000);
  assert.equal(onField(ENTRY, g.io.read), false);
  assert.deepEqual(await go(g, key(2)), { why: 'busy' });
  g.busy(0);
  let n = 0;
  g.onFresh = () => ++n === 2 && g.busy(1);
  assert.deepEqual(await go(g, key(2)), { why: 'busy' });
  assert.equal(g.writes, 0);
  assert.deepEqual(g.team(), [key(1), key(2)]);
});

test('a menu opened after the first write: the box slot is emptied again, the team stays', async () => {
  const g = game([mon(1), mon(2)]);
  let n = 0;
  g.onFresh = () => ++n === 3 && g.busy(1);
  assert.deepEqual(await go(g, key(2)), { why: 'busy' });
  assert.deepEqual(g.team(), [key(1), key(2)]);
  assert.ok(g.box(0, 0).every((x) => x === 0));
});

test('never the last one that can battle; not in the team; no room', async () => {
  assert.deepEqual(await go(game([mon(1)]), key(1)), { why: 'last' });
  assert.deepEqual(await go(game([mon(1), mon(2, { hp: 0 }), mon(3, { egg: true })]), key(1)), { why: 'last' });
  assert.deepEqual(await go(game([mon(1), mon(2)]), key(9)), { why: 'gone' });
  assert.deepEqual(await go(game([mon(1), mon(2)], { boxes: 720 }), key(1)), { why: 'full' });
});

test('memory that isn’t the save data is left alone', async () => {
  const g = game([mon(1), mon(2)]);
  g.ram[CORE - 0x02000000 + 8 + 20] ^= 0xff;
  assert.deepEqual(await go(g, key(1)), { why: 'read' });
  assert.equal(g.writes, 0);
});

const manifest = { id: 'abcd1234', mode: 'soullink', game: { id: 'white2-us', system: 'nds' }, players: { p1: { name: 'A' }, p2: { name: 'B' }, p3: { name: 'C' } } };
function run() {
  const doc = new RunDoc('abcd1234');
  doc._persistSoon = () => {};
  doc.set('enc:m5-124:p1', { outcome: 'caught', key: key(2), species: 504 });
  doc.set('pair:m5-124', { state: 'dead', by: 'p2' });
  return doc;
}

test('who has to go: linked to a partner’s dead Pokémon and in the team', () => {
  const doc = run();
  assert.deepEqual(boxDue(doc, manifest, 'p1', [key(1), key(2)]).map((d) => [d.area, d.key, d.by]), [['m5-124', key(2), 'p2']]);
  assert.deepEqual(boxDue(doc, manifest, 'p1', [key(1)]), [], 'in the PC already');
  doc.set('pair:m5-124', { state: 'dead', by: 'p1' });
  assert.deepEqual(boxDue(doc, manifest, 'p1', [key(1), key(2)]).map((d) => [d.key, d.by]), [[key(2), 'p1']], 'the player’s own death');
  doc.set('pair:m5-124', { state: 'dead', by: 'p2' });
  doc.set('run:status', { state: 'failed' });
  assert.deepEqual(boxDue(doc, manifest, 'p1', [key(2)]), [], 'the run is over');
  assert.deepEqual(boxDue(null, manifest, 'p1', [key(2)]), []);
});

test('the rule of the run: on by default, and off means nothing is touched', async () => {
  const g = game([mon(1), mon(2)]);
  const doc = run();
  assert.equal(rules(doc, manifest).autoBox, true, 'also in a run from before it');
  doc.set('rules', { ...(doc.get('rules') || {}), autoBox: false });
  const o = (now) => ({ doc, manifest, me: 'p1', keys: g.team(), entry: ENTRY, state: { partyAddr: CORE }, io: g.io, now });
  const b = new AutoBoxer();
  assert.equal(await b.tick(o(1000)), null);
  assert.equal(await b.tick(o(9000)), null);
  assert.equal(g.writes, 0);
  doc.set('rules', { ...doc.get('rules'), autoBox: true });
  await b.tick(o(10000));
  assert.ok((await b.tick(o(20000))).boxed);
});

test('in the live loop: waits for the field to stay free, then boxes and writes the log', async () => {
  const g = game([mon(1), mon(2)]);
  const doc = run();
  const b = new AutoBoxer();
  const state = { partyAddr: CORE, box5: [], box5At: 1 };
  const at = (now, more = {}) => b.tick({ doc, manifest, me: 'p1', keys: g.team(), entry: ENTRY, state, io: g.io, now, ...more });
  g.busy(1);
  assert.equal(await at(1000), null, 'in a battle');
  g.busy(0);
  assert.equal(await at(5000), null, 'the battle is just over');
  assert.equal(await at(9000, { linked: true }), null, 'a link session');
  assert.equal(await at(9000, { paused: true }), null, 'paused');
  const r = await at(9000);
  assert.deepEqual([r.boxed.key, r.box, r.slot], [key(2), 0, 0]);
  assert.deepEqual(g.team(), [key(1)]);
  assert.equal(state.box5, undefined);
  const log = Object.values(doc.scan('feed:'));
  assert.deepEqual([log.length, log[0].type, log[0].slot, log[0].msg.key], [1, 'box', 'p1', 'feed.autoBox']);
  assert.equal(await at(20000), null, 'done');
});

test('the player’s own Pokémon fell: after the battle it goes into the PC, and the log says so', async () => {
  const g = game([mon(1), mon(2, { hp: 0 })]);
  const doc = run();
  doc.set('pair:m5-124', { state: 'dead', by: 'p1' });
  const b = new AutoBoxer();
  const at = (now) => b.tick({ doc, manifest, me: 'p1', keys: g.team(), entry: ENTRY, state: { partyAddr: CORE }, io: g.io, now });
  g.busy(1);
  assert.equal(await at(1000), null, 'still in the battle');
  g.busy(0);
  await at(5000);
  assert.equal((await at(9000)).boxed.by, 'p1');
  assert.deepEqual(g.team(), [key(1)]);
  assert.equal(Object.values(doc.scan('feed:'))[0].msg.key, 'feed.autoBoxOwn');
});

test('the last Pokémon that can battle: said once, tried again, done when another one is there', async () => {
  const g = game([mon(2)]);
  const doc = run();
  const b = new AutoBoxer();
  const at = async (now) => { b.next = 0; return b.tick({ doc, manifest, me: 'p1', keys: g.team(), entry: ENTRY, state: { partyAddr: CORE }, io: g.io, now }); };
  await at(1000);
  assert.equal((await at(5000)).why, 'last');
  assert.equal(await at(8000), null);
  const two = game([mon(2), mon(3)]);
  g.ram.set(two.ram);
  assert.equal((await at(12000)).boxed.key, key(2));
});
