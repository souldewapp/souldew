// The fast player (web/lib/nativeplayer.mjs) and a game that crashed inside the emulated console (ticket #112): the host
// keeps running – frames, a steady 60 fps – while melonDS has logged "ARM9: prefetch abort" and the picture stands
// still. The page tells the play view once ('emu-crashed'), keeps it for "Save diagnostics" (perf().game) and says
// crashed() – the play view then doesn't save that console as "where you left off". A save state loaded clears it.
//
// The page runs here for real (as test/nativeplayer-fresh.test.mjs does), with a stand-in host behind its stream.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { registerHooks } from 'node:module';

const ROOT = new URL('../', import.meta.url).href;
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('/shared/')) return next(ROOT + spec.slice(1), ctx);
    if (spec.startsWith('/lib/')) return next(`${ROOT}web${spec}`, ctx);
    return next(spec, ctx);
  },
});

const LIB = new URL('../web/lib/', import.meta.url);
const TMP = mkdtempSync(join(tmpdir(), 'sls-native-crash-'));
const timers = new Set();
const { setInterval: realInterval, setTimeout: realTimeout } = globalThis;
test.after(() => {
  for (const t of timers) clearInterval(t), clearTimeout(t);
  rmSync(TMP, { recursive: true, force: true });
});

const any = () => new Proxy(function () {}, {
  get: (t, k) => (k === Symbol.toPrimitive ? () => 0 : k === 'then' ? undefined : any()),
  apply: () => any(),
  construct: () => any(),
  set: () => true,
});

const msg = (type, payload) => {
  const b = new Uint8Array(8 + payload.length);
  const v = new DataView(b.buffer);
  v.setUint32(0, type, true);
  v.setUint32(4, payload.length, true);
  b.set(payload, 8);
  return b;
};
const event = (o) => msg(7, new TextEncoder().encode(JSON.stringify(o)));
const logLine = (s) => msg(6, new TextEncoder().encode(s));
/** A 16×16 picture of one colour. */
const picture = (c) => {
  const b = new Uint8Array(8 + 16 * 16 * 4).fill(c);
  const v = new DataView(b.buffer);
  v.setUint16(0, 16, true);
  v.setUint16(2, 16, true);
  v.setUint32(4, 0, true);
  return msg(2, b);
};
const host = { stream: null, frame: 0 };
const send = (m) => host.stream?.enqueue(m);
const posted = [];

const json = (x) => new Response(JSON.stringify(x), { headers: { 'content-type': 'application/json' } });
const page = new EventTarget();
Object.assign(globalThis, {
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  devicePixelRatio: 1,
  location: { search: '?system=nds&rom=%2From&key=k&name=Black2', origin: 'http://127.0.0.1' },
  document: Object.assign(any(), { visibilityState: 'visible', getElementById: () => any(), body: any(), documentElement: any() }),
  window: globalThis,
  parent: { postMessage(m) { posted.push(m); }, __souldewPad: { mute: false } },
  addEventListener: page.addEventListener.bind(page),
  removeEventListener: page.removeEventListener.bind(page),
  dispatchEvent: page.dispatchEvent.bind(page),
  requestAnimationFrame: () => 0,
  ResizeObserver: class { observe() {} },
  setInterval: (...a) => { const t = realInterval(...a); timers.add(t); return t; },
  setTimeout: (...a) => { const t = realTimeout(...a); timers.add(t); return t; },
  fetch: async (url, opts = {}) => {
    const u = String(url);
    if (u.startsWith('/api/status')) return json({ config: { lang: 'en', controls: null, pads: null } });
    if (u.startsWith('/api/native/start')) return json({ id: 's1', core: 'melonds' });
    if (u.startsWith('/api/native/stream')) {
      return new Response(new ReadableStream({
        start: (c) => {
          host.stream = c;
          c.enqueue(event({ event: 'loaded', ram: [{ addr: 0x02000000, len: 0x100, ok: true }] }));
          c.enqueue(picture(1));
        },
        pull: () => new Promise(() => {}),
      }));
    }
    if (u.startsWith('/api/native/cmd')) {
      const b = new Uint8Array(await new Response(opts.body).arrayBuffer());
      const v = new DataView(b.buffer, b.byteOffset, b.length);
      for (let o = 0; o + 8 <= b.length; o += 8 + v.getUint32(o + 4, true)) {
        if (v.getUint32(o, true) === 4) send(event({ event: 'stateLoaded', ok: true })); // LOAD
      }
      return new Response(new Uint8Array(0));
    }
    return json({});
  },
});
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'en', getGamepads: () => [null, null, null, null] } });

const src = readFileSync(new URL('nativeplayer.mjs', LIB), 'utf8').replace(/from '\/lib\/([\w-]+\.mjs)'/g, (m, f) => `from '${new URL(f, LIB).href}'`);
const file = join(TMP, 'nativeplayer.mjs');
writeFileSync(file, src);
await import(pathToFileURL(file).href);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, ms = 3000) {
  const t0 = Date.now();
  while (!what()) {
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await sleep(10);
  }
}
/** `ms` of the host running at 60 fps: a picture each frame (colour `c(frame)`), the frame count four times a second. */
async function run(ms, c) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    for (let i = 0; i < 15; i++) send(picture(c(++host.frame)));
    send(event({ event: 'stats', fps: 59.8, speed: 1, shown: host.frame, frame: host.frame, ffk: 1, ffHoles: 0 }));
    await sleep(250);
  }
}

test('fast player: a game that crashed in the console – told once, in the diagnostics, not "where you left off"', async () => {
  const emu = globalThis.__emu;
  await until(() => emu?.ready);
  // a still picture alone (a menu that waits) is nothing
  await run(1500, (f) => f % 7);
  await run(5500, () => 3);
  assert.equal(posted.filter((m) => m.type === 'emu-crashed').length, 0);
  assert.equal(emu.crashed(), false);
  assert.equal(emu.perf().game.fault, null);
  // the player's diagnostics: the core logs the fault, the picture stands still while frames run
  await run(500, (f) => f % 5);
  send(logLine('[core] [melonDS] ARM9: prefetch abort (CF71021C)'));
  await run(6000, () => 4);
  const told = posted.filter((m) => m.type === 'emu-crashed');
  assert.equal(told.length, 1, 'told once');
  assert.equal(told[0].addr, 'CF71021C');
  assert.equal(told[0].kind, 'prefetch');
  assert.ok(told[0].stillMs >= 4000);
  assert.equal(emu.crashed(), true);
  const g = emu.perf().game;
  assert.equal(g.crashed, true);
  assert.equal(g.fault.addr, 'CF71021C');
  assert.ok(g.still.ms >= 4000 && g.still.frames >= 240, JSON.stringify(g.still));
  await run(1500, () => 4);
  assert.equal(posted.filter((m) => m.type === 'emu-crashed').length, 1, '(not again)');
  // the player loads a save state from before: that console never crashed
  assert.equal(await emu.loadState(new Uint8Array(16)), true);
  assert.equal(emu.crashed(), false);
  assert.equal(emu.perf().game.fault, null);
});

test('the play view: a crashed game is never saved as "where you left off", and the crash is said and kept', () => {
  const play = readFileSync(new URL('../web/views/play.mjs', import.meta.url), 'utf8');
  const save = play.slice(play.indexOf('const saveAuto = (st) => {'), play.indexOf('const autoWhenQuiet'));
  // checked before the state is queued for upload – every way it is saved (the timer, a new save, closing) goes through here
  const check = save.indexOf('if (emu()?.crashed?.()) {');
  assert.ok(check > 0 && check < save.indexOf('chain = chain.then'), 'checked before anything is queued');
  assert.match(save.slice(check, save.indexOf('chain = chain.then')), /return;/);
  const on = play.slice(play.indexOf("if (e.data?.type === 'emu-crashed')"));
  assert.match(on.slice(0, 1500), /diag\('perf', \{ type: 'gameCrashed'/);
  assert.match(on.slice(0, 1500), /toast\(\{ kind: 'warn'.*play\.gameCrashedTitle/s);
  for (const lang of ['en', 'de', 'fr', 'es', 'it']) {
    const s = JSON.parse(readFileSync(new URL(`../web/i18n/${lang}.json`, import.meta.url), 'utf8'));
    assert.ok(s['play.gameCrashedTitle'] && s['play.gameCrashedText'], lang);
  }
});
