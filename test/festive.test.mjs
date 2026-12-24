// The festive season (web/lib/festive.mjs): when it is (local time, to the end of 6 January 2027), the snow setting's
// default and how it is kept (config.snow, on unless switched off), where the snow never falls (a running game, the
// start-up, the welcome tour), the snow layer's frame loop (paused in the background, gone on stop), and the free
// Christmas theme (web/festive.css): in the Theme list only in its season, never put on by itself, a skin like the others.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerHooks } from 'node:module';

// web/ modules import browser paths (/vendor/…, /shared/…, /lib/…): map them onto the project folder
const ROOT = new URL('../', import.meta.url).href;
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('/shared/')) return next(`${ROOT}${spec.slice(1)}`, ctx);
    if (spec === '/vendor/htm-preact.mjs') return next(`${ROOT}node_modules/htm/preact/standalone.module.js`, ctx);
    if (spec.startsWith('/lib/')) return next(`${ROOT}web${spec}`, ctx);
    return next(spec, ctx);
  },
});
const src = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

// ---- a tiny page: <html data-*>, <head>, a window with listeners, a frame loop the test drives by hand
const styles = [];
const listeners = { win: new Map(), doc: new Map() };
const on = (m) => (type, fn) => { if (!m.has(type)) m.set(type, new Set()); m.get(type).add(fn); };
const off = (m) => (type, fn) => m.get(type)?.delete(fn);
const fire = (m, type) => { for (const fn of [...(m.get(type) || [])]) fn({ type }); };
let focused = false;
globalThis.document = {
  documentElement: { dataset: {} }, hidden: false, hasFocus: () => focused,
  head: { appendChild: (s) => styles.push(s) },
  createElement: (tag) => (tag === 'canvas' ? fakeCanvas() : { tagName: tag, dataset: {}, remove() {} }),
  querySelector: () => null, querySelectorAll: () => [...styles],
  addEventListener: on(listeners.doc), removeEventListener: off(listeners.doc),
};
globalThis.addEventListener = on(listeners.win);
globalThis.removeEventListener = off(listeners.win);
globalThis.innerWidth = 1440;
globalThis.innerHeight = 900;
const frames = new Map();
let nextFrame = 1;
globalThis.requestAnimationFrame = (fn) => { frames.set(nextFrame, fn); return nextFrame++; };
globalThis.cancelAnimationFrame = (id) => frames.delete(id);
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
function fakeCanvas() {
  const ctx = { draws: 0, clears: 0, clearRect() { this.clears++; }, drawImage() { this.draws++; }, fillRect() {}, createRadialGradient: () => ({ addColorStop() {} }), globalAlpha: 1, fillStyle: '' };
  return { width: 0, height: 0, clientWidth: 1440, clientHeight: 900, ctx, getContext: () => ctx };
}

const F = await import('../web/lib/festive.mjs');
const S = await import('../web/lib/cosmetics/state.mjs');
const K = await import('../web/lib/cosmetics/skins.mjs');
const C = await import('../web/lib/cosmetics/index.mjs');
const { startSnow } = await import('../web/views/snow.mjs');

const local = (y, m, d, h = 0, min = 0, s = 0, ms = 0) => new Date(y, m - 1, d, h, min, s, ms);
const XMAS = local(2026, 12, 24, 18);
const AFTER = local(2027, 1, 7, 0, 0, 0, 0);

test('the season: from 1 December 2026 to the end of 6 January 2027, local time', () => {
  assert.equal(F.inSeason(XMAS), true, 'Christmas Eve');
  assert.equal(F.inSeason(XMAS.getTime()), true, 'a time in ms works too');
  assert.equal(F.inSeason(local(2026, 12, 31, 23, 59)), true, 'New Year’s Eve');
  assert.equal(F.inSeason(local(2027, 1, 6, 23, 59, 59, 999)), true, 'the last moment of 6 January');
  assert.equal(F.inSeason(AFTER), false, '7 January, midnight: over');
  assert.equal(F.inSeason(local(2027, 3, 1)), false);
  assert.equal(F.inSeason(local(2027, 12, 24)), false, 'not next Christmas by itself – a new season is a new release');
  assert.equal(F.inSeason(local(2026, 12, 1)), true, 'the first day from 00:00');
  assert.equal(F.inSeason(local(2026, 11, 30, 23, 59, 59, 999)), false);
  assert.equal(F.inSeason(Number.NaN), false, 'a broken clock: no season');
  assert.deepEqual(F.SEASON, { from: [2026, 12, 1], until: [2027, 1, 6] });
});

test('the snow: on by default in season, only `false` switches it off, never before the config is known', () => {
  assert.equal(F.snowOn({}, XMAS), true, 'a config without the key (every player on the first start)');
  assert.equal(F.snowOn({ snow: true }, XMAS), true);
  assert.equal(F.snowOn({ snow: false }, XMAS), false, 'switched off');
  assert.equal(F.snowOn(undefined, XMAS), false, 'still starting: no flash of snow for someone who switched it off');
  assert.equal(F.snowOn(null, XMAS), false);
  assert.equal(F.snowOn({}, AFTER), false, 'after the season it never shows');
  assert.equal(F.snowOn({ snow: true }, AFTER), false);
});

test('the snow never falls over a running game, the start-up animation or the welcome tour', () => {
  const base = { config: {}, now: XMAS };
  assert.equal(F.snowShows(base), true);
  assert.equal(F.snowShows({ ...base, playing: true }), false, 'a game is running (Play view or its corner)');
  assert.equal(F.snowShows({ ...base, boot: true }), false);
  assert.equal(F.snowShows({ ...base, onboarding: true }), false);
  assert.equal(F.snowShows({ ...base, config: { snow: false } }), false);
  assert.equal(F.snowShows({ ...base, now: AFTER }), false);
  assert.equal(F.snowShows(), false, 'nothing known: nothing shown');
  // the app passes exactly these: whether a game session exists, the boot screen, the welcome tour
  assert.match(src('web/app.mjs'), /<\$\{Snow\} on=\$\{snowShows\(\{ config: status\?\.config, playing, boot, onboarding: showOnboarding \}\)\} \/>/);
  assert.match(src('web/app.mjs'), /const playing = !!session;/);
});

test('how many flakes: about one per 15 000 px², at most 110', () => {
  assert.equal(F.flakeCount(1440, 900), 86);
  assert.equal(F.flakeCount(1024, 640), 44);
  assert.equal(F.flakeCount(3840, 2160), F.MAX_FLAKES, 'a 4K window gets no busier');
  assert.equal(F.MAX_FLAKES, 110);
  assert.equal(F.flakeCount(0, 900), 0);
  assert.equal(F.flakeCount(-5, 900), 0);
  assert.equal(F.flakeCount(Number.NaN, 900), 0);
});

test('the snow layer: one still frame at once, a loop only while the window has the focus and is visible, nothing left after stop', () => {
  const cv = fakeCanvas();
  frames.clear();
  focused = false;
  const stop = startSnow(cv);
  assert.deepEqual([cv.width, cv.height], [1440, 900], 'the canvas at CSS-pixel size (no Retina multiple)');
  assert.equal(cv.ctx.draws, 86, 'one still frame: every flake once');
  assert.equal(frames.size, 0, 'no focus: no frame loop');
  focused = true;
  fire(listeners.win, 'focus');
  assert.equal(frames.size, 1, 'focused: the loop runs');
  // 30 frames a second: a frame 10 ms after the last draws nothing, one 40 ms later draws every flake
  const [id, tick] = [...frames][0];
  frames.delete(id);
  const t0 = performance.now();
  tick(t0 + 10);
  assert.equal(cv.ctx.draws, 86, 'skipped (30 fps)');
  const [id2, tick2] = [...frames][0];
  frames.delete(id2);
  tick2(t0 + 45);
  assert.equal(cv.ctx.draws, 172, 'drawn');
  focused = false;
  fire(listeners.win, 'blur');
  assert.equal(frames.size, 0, 'in the background: stopped (the flakes stand still)');
  focused = true;
  fire(listeners.win, 'focus');
  assert.equal(frames.size, 1);
  document.hidden = true;
  fire(listeners.doc, 'visibilitychange');
  assert.equal(frames.size, 0, 'minimised / hidden: stopped');
  fire(listeners.win, 'focus');
  assert.equal(frames.size, 0, 'focus while hidden starts nothing');
  document.hidden = false;
  fire(listeners.doc, 'visibilitychange');
  assert.equal(frames.size, 1, 'visible and focused again: runs');
  stop();
  assert.equal(frames.size, 0);
  for (const m of [listeners.win, listeners.doc]) for (const set of m.values()) assert.equal(set.size, 0, 'every listener removed');
  focused = false;
});

test('the snow layer: no sound, no clicks, nothing with reduced motion, hidden from screen readers', () => {
  const snow = src('web/views/snow.mjs');
  assert.doesNotMatch(snow.replace(/^\s*\/\/.*$/gm, ''), /Audio|play\(|sound/i, 'never a sound');
  assert.match(snow, /prefers-reduced-motion: reduce/);
  assert.match(snow, /const show = !!on && !reduced;/, 'reduced motion: no snow at all');
  assert.match(snow, /aria-hidden="true"/);
  const css = src('web/festive.css');
  assert.match(css, /\.snow \{ position: fixed; inset: 0; width: 100vw; height: 100vh; z-index: 35; pointer-events: none; \}/);
  // under the game's corner window (z-index 40) and the full-screen game (45) – never over a game
  assert.match(src('web/styles.css'), /\.session\.mini \{[^}]*z-index: 40;/);
  assert.match(src('web/styles.css'), /\.session\.is-fs \{[^}]*z-index: 45;/);
  assert.match(src('web/index.html'), /<link rel="stylesheet" href="\/festive\.css" \/>\n<\/head>/, 'linked last: its rules weigh like classic’s and win by order, as an injected skin does');
});

test('Settings › General › Appearance: one switch, in season only, saved as config.snow', async () => {
  const general = src('web/views/settings/general.mjs');
  assert.match(general, /<\$\{Item\} id="snow" when=\$\{inSeason\(\)\}><\$\{Check\} checked=\$\{cfg\.snow !== false\} onChange=\$\{\(v\) => save\(\{ snow: v \}\)\}/);
  const { settingById, searchSettings } = await import('../web/lib/settingsindex.mjs');
  assert.deepEqual([settingById('snow').section, settingById('snow').keys], ['general', ['set.snow', 'set.snowHint']]);
  // the search finds it in season (rendered) – and doesn't once it isn't (the view searches what is rendered)
  assert.deepEqual(searchSettings('weihnachten', {}, { available: () => true }), [{ section: 'general', ids: ['snow'] }]);
  assert.deepEqual(searchSettings('snow', {}, { available: (id) => id !== 'snow' }), []);
});

test('the setting is kept: on by default, false stays false, anything else is on', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sls-festive-'));
  process.env.SLS_DATA_DIR = dir;
  const { startServer } = await import('../server/app.mjs');
  const { url, server } = await startServer({ port: 0, background: false });
  try {
    const H = { 'x-soullink': '1', 'content-type': 'application/json' };
    const post = (body) => fetch(`${url}/api/config`, { method: 'POST', headers: H, body: JSON.stringify(body) }).then((r) => r.json());
    const status = () => fetch(`${url}/api/status`, { headers: H }).then((r) => r.json());
    assert.equal((await status()).config.snow, true, 'on by default');
    await post({ snow: false });
    assert.equal((await status()).config.snow, false, 'switched off – kept');
    assert.equal(JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')).snow, false, 'in the config file');
    await post({ playerName: 'Robin' });
    assert.equal((await status()).config.snow, false, 'another setting leaves it alone');
    await post({ snow: 'yes' });
    assert.equal((await status()).config.snow, true, 'junk is not "off"');
    await post({ snow: false });
    await post({ snow: true });
    assert.equal((await status()).config.snow, true, 'on again');
  } finally {
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the Christmas theme: free, right after souldew’s own look, listed in its season only, never put on by itself', () => {
  S.setContent(null);
  S.update({ entitled: false, preview: false });
  K.applySkin(null);
  const inSeason = K.listSkins(XMAS);
  assert.deepEqual(inSeason.slice(0, 2).map((s) => s.id), ['classic', 'christmas']);
  const x = inSeason.find((s) => s.id === 'christmas');
  assert.deepEqual([x.name, x.hint, x.group, x.plus, x.builtin, x.owned, x.available], ['Christmas', 'Pine, cranberry and candlelight', 'dark', false, true, true, true]);
  assert.equal(K.listSkins(AFTER).some((s) => s.id === 'christmas'), false, 'after the season: not offered');
  assert.equal(K.skinState().committed, 'classic', 'nothing applied it');
  assert.equal(document.documentElement.dataset.skin, undefined);
  // picked: the plain skin mechanism – no pack, no <style> to inject (index.html links web/festive.css)
  assert.equal(K.applySkin('christmas'), true, 'owned by everyone, without souldew+');
  assert.equal(document.documentElement.dataset.skin, 'christmas');
  assert.equal(styles.length, 0);
  assert.equal(store.get('sl-skin'), 'christmas');
  assert.equal(K.listSkins(AFTER).some((s) => s.id === 'christmas'), true, 'worn after the season: still in the list (it is yours)');
  // a pack loading or going away leaves it on
  S.setContent({ skinCss: [['moss', "html[data-skin='moss'] { --shell: #123; }"]] });
  S.update({ entitled: true });
  assert.equal(document.documentElement.dataset.skin, 'christmas');
  S.setContent(null);
  S.update({ entitled: false });
  assert.equal(document.documentElement.dataset.skin, 'christmas');
  // tried on and back
  K.applySkin(null);
  assert.equal(K.previewSkin('christmas'), true);
  assert.equal(document.documentElement.dataset.skin, 'christmas');
  K.endPreview();
  assert.equal(document.documentElement.dataset.skin, undefined);
  assert.equal(C.catalog().skins.find((s) => s.id === 'christmas').name, 'Christmas');
  // souldew+'s own lists don't count it
  assert.equal(C.catalog().skins.filter((s) => s.plus).some((s) => s.id === 'christmas'), false);
});

test('the Christmas theme is colour only and complete: tokens, the colour-blind schemes, high contrast', () => {
  const css = src('web/festive.css');
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => /^\S.*\{/.test(l));
  for (const r of rules) assert.match(r, /^(html\[data-skin='christmas'\]|:where\(html\[data-skin='christmas'\]\)|\.snow)[ [{]/, `scoped: ${r}`);
  for (const scheme of ['deutan', 'tritan', 'contrast']) assert.match(css, new RegExp(`html\\[data-skin='christmas'\\]\\[data-theme='${scheme}'\\]`), scheme);
  for (const token of ['--bg-top', '--shell', '--shell-2', '--ink', '--ink-2', '--ink-3', '--tri', '--cir', '--warn', '--focus', '--sk-go']) assert.match(css, new RegExp(`${token}: #`), token);
  // no box, font or text: none of the properties that move things
  assert.doesNotMatch(css.replace(/\.snow \{[^}]*\}/, ''), /\b(width|height|margin|padding|font-family|font-size|content|display|position|letter-spacing|line-height|text-transform):/);
});

test('every new text is in English and in every app language', () => {
  for (const lang of ['en', 'de', 'fr', 'es', 'it']) {
    const d = JSON.parse(src(`web/i18n/${lang}.json`));
    for (const k of ['set.snow', 'set.snowHint', 'skin.christmas', 'plus.hint.christmas']) assert.ok(d[k], `${lang}: ${k}`);
  }
  const en = JSON.parse(src('web/i18n/en.json'));
  assert.equal(en['set.snowHint'], src('web/views/settings/general.mjs').match(/t\('set\.snowHint', '([^']*)'\)/)[1], 'en.json = the source text');
});
