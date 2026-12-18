// A game that crashed inside the emulated console (ticket #112, web/lib/gamecrash.mjs): Boundless Black 2 in the fast
// player stood still at a wild battle's "What will … do?" – frames ran at 60 fps (240 at 4×), the music went on, and
// melonDS had logged "ARM9: prefetch abort (CF71021C)". The player only saw a freeze. The core's word plus a picture
// that stands still while frames run is a crash: told once, in the diagnostics, never "where you left off".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coreFault, pictureHash, GameWatch } from '../web/lib/gamecrash.mjs';

test('the core\'s log lines that mean the game crashed – the player\'s own line among them', () => {
  // (as the diagnostics of ticket #112 have it: retrohost's "[core] " before melonDS's own tag)
  assert.deepEqual(coreFault('[core] [melonDS] ARM9: prefetch abort (CF71021C)'), { cpu: 'ARM9', kind: 'prefetch', addr: 'CF71021C' });
  assert.deepEqual(coreFault('[core] [melonDS] ARM9: data abort (0000ABCD)\n'), { cpu: 'ARM9', kind: 'data', addr: '0000ABCD' });
  assert.deepEqual(coreFault('[core] [melonDS] !!!!! EXCEPTION REGION NOT EXECUTABLE. THIS IS VERY BAD!!'), { cpu: 'ARM9', kind: 'vector', addr: null });
  // what the same log holds every day is no crash
  for (const ok of ['[core] [melonDS] !! bad ROM size 536870912 (expected 67108864) rounded to 536870912', 'battery save: 1048576 of 1048576 bytes',
    '[core] Failed to get value for melonds_jit_block_size; defaulting to 32', '[core message] Microphone enabled', '', null]) assert.equal(coreFault(ok), null, ok);
});

test('the picture\'s fingerprint changes with the picture, not without', () => {
  const a = new Uint8Array(256 * 384 * 4);
  const b = a.slice();
  assert.equal(pictureHash(a), pictureHash(b));
  b[4 * 7 * 100] = 9; // (a sampled word)
  assert.notEqual(pictureHash(a), pictureHash(b));
  assert.equal(typeof pictureHash(a.subarray(1, 101)), 'number'); // (an odd offset: bytes instead of words)
  assert.equal(pictureHash(null), 0);
});

/** One picture a frame at `fps`, the same one from `freezeAt` (ms) on; a fault logged at `faultAt` – what check says when. */
function play(w, { until, fps = 60, speed = 1, freezeAt = Infinity, faultAt = Infinity, pausedFrom = Infinity, pausedTo = -1 }) {
  let frame = 0;
  let told = null;
  let faulted = false;
  for (let now = 0; now <= until; now += 1000 / 60) {
    const paused = now >= pausedFrom && now < pausedTo;
    if (!paused) frame += speed;
    w.picture(now < freezeAt ? Math.floor(now / (1000 / fps)) + 1 : 0xdead, frame, now);
    if (!faulted && now >= faultAt) faulted = w.log('[core] [melonDS] ARM9: prefetch abort (CF71021C)', frame, now);
    const c = w.check({ now, frame, paused });
    if (c) {
      assert.equal(told, null, 'told once');
      told = { ...c, now };
    }
  }
  return told;
}

test('a fault, then a picture that stands still while frames run: the crash, told once', () => {
  const w = new GameWatch({ stillMs: 4000, stillFrames: 120 });
  const c = play(w, { until: 20000, freezeAt: 10000, faultAt: 10000 });
  assert.ok(c, 'told');
  assert.ok(c.now >= 14000 && c.now < 15500, `after the picture stood 4 s (${c.now})`);
  assert.equal(c.cpu, 'ARM9');
  assert.equal(c.kind, 'prefetch');
  assert.equal(c.addr, 'CF71021C');
  assert.ok(c.stillMs >= 4000 && c.stillFrames >= 240);
  assert.equal(w.crashed(), true);
  const i = w.info(20000, 1200);
  assert.equal(i.crashed, true);
  assert.equal(i.fault.addr, 'CF71021C');
  assert.ok(i.still.ms >= 9900);
  // a save state loaded / a restart: the crash is gone with the console it was in
  w.reset();
  assert.equal(w.crashed(), false);
  assert.equal(w.info(0, 0).fault, null);
});

test('no crash without the core\'s word, and none while the picture goes on', () => {
  // a still picture alone (a menu, a text box that waits) is no crash
  assert.equal(play(new GameWatch(), { until: 30000, freezeAt: 2000 }), null);
  // a fault the game lived through (its picture goes on) is no crash either – it stays in the diagnostics
  const w = new GameWatch();
  assert.equal(play(w, { until: 30000, faultAt: 5000 }), null);
  assert.equal(w.crashed(), false);
  assert.equal(w.info(30000, 1800).fault.n, 1);
});

test('fast-forward and pauses: frames count, a paused game isn\'t judged', () => {
  // at 4× the frames come four times as fast – still 4 s of a still picture before it is told
  const c = play(new GameWatch(), { until: 20000, speed: 4, freezeAt: 3000, faultAt: 3000 });
  assert.ok(c && c.now >= 7000 && c.now < 8500, `at 4× (${c?.now})`);
  // paused right at the crash (the save-state menu): not while paused, only once frames run again
  const p = play(new GameWatch(), { until: 30000, freezeAt: 5000, faultAt: 5000, pausedFrom: 5100, pausedTo: 25000 });
  assert.ok(p && p.now >= 25000, `after the pause (${p?.now})`);
  // the host sends no frames at all after the crash: the frames still ran (the host's count) – told
  const w = new GameWatch();
  w.picture(1, 10, 0);
  w.log('[core] [melonDS] ARM9: prefetch abort (CF71021C)', 10, 0);
  assert.equal(w.check({ now: 5000, frame: 20, paused: false }), null, '(10 frames: too few to judge)');
  assert.ok(w.check({ now: 5000, frame: 400, paused: false }));
});

test('the last input and how many – for "Save diagnostics"', () => {
  const w = new GameWatch();
  assert.equal(w.info(0, 0).inputAgoMs, null);
  w.input(100);
  w.input(250);
  assert.deepEqual({ n: w.info(1250, 0).inputs, ago: w.info(1250, 0).inputAgoMs }, { n: 2, ago: 1000 });
});
