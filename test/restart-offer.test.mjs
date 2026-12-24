// The partner's "new attempt" offer and the "run is over" notice stay mounted in the app shell for the whole session.
// Whatever a dialog remembers (busy, an error, "New attempt …" opened) must belong to that one offer or ending: a join
// that went through left "busy" behind, and the next attempt's offer ("Join “… #8”") opened with both buttons dead
// until souldew was restarted (#124).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const ROOT = new URL('../', import.meta.url).href;
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '/vendor/htm-preact.mjs') return next(ROOT + 'node_modules/htm/preact/standalone.module.js', ctx);
    return spec.startsWith('/shared/') ? next(ROOT + spec.slice(1), ctx) : next(spec, ctx);
  },
});
const { RestartOffer, RunOverNotice } = await import('../web/views/restart.mjs');

test('the restart offer keeps no state of its own: each offer is a dialog of its own (#124)', () => {
  const onClose = () => {};
  // (called outside a render: a component with hooks – the old one kept `busy` there – throws here)
  const a = RestartOffer({ offer: { id: 'aaaa1111', name: 'Run #7', by: 'p2', pack: {} }, onClose });
  const b = RestartOffer({ offer: { id: 'bbbb2222', name: 'Run #8', by: 'p2', pack: {} }, onClose });
  assert.equal(RestartOffer({ offer: null, onClose }), null);
  assert.ok(a && b);
  assert.equal(a.type, b.type);
  assert.equal(a.key, 'aaaa1111');
  assert.equal(b.key, 'bbbb2222', 'the next attempt\'s offer starts fresh – its buttons work');
  assert.equal(b.props.offer.name, 'Run #8');
  assert.equal(b.props.onClose, onClose);
});

test('the "run is over" notice: one per ending – a "New attempt …" left open doesn\'t carry over to the next run (#124)', () => {
  const onClose = () => {};
  assert.equal(RunOverNotice({ status: null, onClose }), null);
  const first = RunOverNotice({ status: { state: 'failed', at: 1000, by: 'p1', auto: true }, onClose });
  const next = RunOverNotice({ status: { state: 'failed', at: 2000, by: 'p1', auto: true }, onClose });
  assert.notEqual(first.key, next.key);
  assert.equal(next.props.status.at, 2000);
});
