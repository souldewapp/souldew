// Boundless Black 2 (Gen 5 ROM hack without a catalog game id) in a SoulLink: both players file their catches under the
// same Gen 5 area, the pair links up, a Gen 6–9 Pokémon (species past 649) is kept, and one death ends the pair.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const ROOT = new URL('../', import.meta.url).href;
registerHooks({ resolve(spec, ctx, next) { return spec.startsWith('/shared/') ? next(ROOT + spec.slice(1), ctx) : next(spec, ctx); } });
const { RunDoc } = await import('../web/lib/doc.mjs');
const R = await import('../web/lib/run.mjs');
const { genFromSystem } = await import('../web/lib/data.mjs');

const GAME = { id: null, system: 'nds', code: 'IMWE', title: 'POKEMON B2', hackId: 'boundless-black-2' };
const SL = { id: 'sl', mode: 'soullink', players: { p1: { name: 'Lou' }, p2: { name: 'Kim' } }, game: GAME };

const mon = (o) => ({ key: o.key, species: o.species, nickname: '', level: 3, hp: 20, maxHp: 20, status: null, shiny: false, gender: 'M', metLocation: 124, metLevel: 3, isEgg: false, inParty: true, ...o });
const newDoc = () => {
  const d = new RunDoc('t');
  d._persistSoon = () => {};
  d.set('enc:starter:p1', { outcome: 'caught', species: 495, key: 's1', level: 5 });
  d.set('enc:starter:p2', { outcome: 'caught', species: 498, key: 's2', level: 5 });
  return d;
};

test('a hack with no catalog game id is Gen 5 by its game code', () => {
  assert.equal(genFromSystem(GAME), 5);
  assert.equal(R.genOfRun(SL), 5);
  assert.equal(R.genOfRun({ game: { system: 'nds', code: 'IPKE' } }), 4, 'HeartGold stays Gen 4');
});

test('SoulLink: both players catch on Route 19 → one shared Gen 5 area, a linked pair', () => {
  const d = newDoc();
  const gen = R.genOfRun(SL);
  R.applySnapshot(d, SL, gen, 'p1', { source: 'live', party: [mon({ key: 's1', species: 495, metLocation: 117, metLevel: 5 }), mon({ key: 'a', species: 504 })] });
  R.applySnapshot(d, SL, gen, 'p2', { source: 'live', party: [mon({ key: 's2', species: 498, metLocation: 117, metLevel: 5 }), mon({ key: 'b', species: 20905 })] });
  const areas = Object.keys(d.scan('area:'));
  assert.ok(areas.includes('area:m5-124') || areas.includes('m5-124'), `area m5-124 expected, got ${areas}`);
  assert.ok(!areas.some((k) => /m4-/.test(k)), 'no Gen 4 area');
  assert.equal(R.pairState(d, 'm5-124').state, 'linked');
  assert.equal(d.get('enc:m5-124:p1')?.species, 504);
  assert.equal(d.get('enc:m5-124:p2')?.species, 20905, 'a Pokémon only the ROM names (a fakemon) is kept');
});

test('SoulLink: a Gen 6–9 species is kept, and its death ends the pair', () => {
  const d = newDoc();
  const gen = R.genOfRun(SL);
  const p1 = (hp) => R.applySnapshot(d, SL, gen, 'p1', { source: 'live', party: [mon({ key: 's1', species: 495, metLocation: 117 }), mon({ key: 'c', species: 819, hp })] });
  const p2 = () => R.applySnapshot(d, SL, gen, 'p2', { source: 'live', party: [mon({ key: 's2', species: 498, metLocation: 117 }), mon({ key: 'd', species: 504 })] });
  p1(20); p2();
  assert.equal(d.get('enc:m5-124:p1')?.species, 819); // Skwovet (Gen 8) in the shared doc
  assert.equal(R.pairState(d, 'm5-124').state, 'linked');
  p1(0); p1(0);
  assert.equal(R.pairState(d, 'm5-124').state, 'dead', 'one death kills the link');
});
