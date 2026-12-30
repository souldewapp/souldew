// "Wild … not caught?" offers the area of the battle: in Black/White and Black 2/White 2 the list of places was empty, so
// where nobody had caught anything yet the area had to be typed in by hand – by each player, as areas that never linked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const ROOT = new URL('../', import.meta.url).href;
registerHooks({
  resolve(spec, ctx, next) {
    return spec.startsWith('/shared/') ? next(ROOT + spec.slice(1), ctx) : next(spec, ctx);
  },
});
const { RunDoc } = await import('../web/lib/doc.mjs');
const R = await import('../web/lib/run.mjs');

const run = (system, code) => ({ id: 'm1', mode: 'soullink', game: { id: 'g', system, code }, players: { p1: { name: 'Ana' }, p2: { name: 'Ben' } } });
const W2 = run('nds', 'IRDO');
function mkDoc() {
  const d = new RunDoc('t');
  d.by = 'a';
  d._persistSoon = () => {};
  return d;
}
const names = [];
Object.assign(names, { 1: 'Mystery Zone', 2: 'Faraway Place', 124: 'Route 19', 125: 'Route 20', 126: 'Route 20', 130: 'Floccesy Ranch', 30001: 'Link Trade' });
const HERE = { gen: 5, id: 125, name: 'Route 20' };

test('Black 2/White 2: the battle\'s area is chosen, also where nobody caught anything yet', () => {
  R.setRomPlaces({ gen: 5, names });
  const d = mkDoc();
  const c = R.missedChoices(d, W2, 5, 'p1', HERE);
  assert.equal(c.pick, 'loc:125');
  assert.deepEqual(c.places.map((l) => l.name), ['Route 19', 'Route 20', 'Floccesy Ranch']);
  // both players' misses land in one area
  for (const slot of ['p1', 'p2']) R.markMissed(d, W2, R.areaForPlace(d, W2, 5, HERE, { create: true }), slot, { species: 53 });
  assert.deepEqual(Object.keys(d.scan('area:')), ['m5-125']);
  assert.ok(R.encounter(d, 'm5-125', 'p1') && R.encounter(d, 'm5-125', 'p2'));
  R.setRomPlaces(null);
});

test('the battle\'s area is offered in a game without a list of places, and an open area of the run is chosen as before', () => {
  R.setRomPlaces(null);
  const d = mkDoc();
  const c = R.missedChoices(d, W2, 5, 'p1', HERE);
  assert.deepEqual([c.pick, c.places], ['loc:125', [{ id: 125, name: 'Route 20' }]]);
  R.markMissed(d, W2, R.areaForPlace(d, W2, 5, HERE, { create: true }), 'p2', { species: 1 });
  assert.equal(R.missedChoices(d, W2, 5, 'p1', HERE).pick, 'm5-125');
  assert.equal(R.missedChoices(d, W2, 5, 'p2', HERE).pick, null, 'spent there already: nothing is chosen for them');
  assert.equal(R.missedChoices(d, W2, 5, 'p1', null).pick, 'm5-125', 'place unknown: the first open area');
});

test('a partner answers first: the choice follows the place that became an area', () => {
  R.setRomPlaces({ gen: 5, names });
  const d = mkDoc();
  const at = () => R.missedChoices(d, W2, 5, 'p1', HERE);
  assert.equal(R.stillChosen('loc:125', at(), 5), 'loc:125');
  R.markMissed(d, W2, R.areaForPlace(d, W2, 5, HERE, { create: true }), 'p2', { species: 53 });
  assert.equal(R.stillChosen('loc:125', at(), 5), 'm5-125');
  assert.equal(R.stillChosen('loc:130', at(), 5), 'loc:130', 'one chosen by hand stays');
  assert.equal(R.stillChosen('new', at(), 5), 'new');
  R.setRomPlaces(null);
});

test('a name typed by hand that the run already has is that area', () => {
  const d = mkDoc();
  d.set('area:custom-x', { name: 'Route 20', order: 1 });
  assert.equal(R.areaNamed(d, W2, ' route 20 '), 'custom-x');
  assert.equal(R.areaNamed(d, W2, 'Route 21'), null);
  assert.equal(R.areaNamed(d, W2, ''), null);
  assert.equal(R.missedChoices(d, W2, 5, 'p1', HERE).pick, 'custom-x');
});
