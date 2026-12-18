// Ticket #110: a ROM hack in the browser player ended in EmulatorJS' "Network Error" on a black screen. The ROM data
// worker (a hack's detail in the Library) and the player patching the same hack at once wrote into one temporary file
// (`<path>.<pid>.tmp` – worker threads share the process id), and the second rename failed (ENOENT) → HTTP 500 →
// "Network Error". Now every write has a temporary file of its own, and a game that can't be started says why.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

const DATA = mkdtempSync(join(tmpdir(), 'sls-romload-'));
process.env.SLS_DATA_DIR = DATA;
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { writeFileAtomic, tmpPathFor } = await import('../server/lib/fsutil.mjs');
const { startFailText, suggestFastPlayer } = await import('../web/lib/startfail.mjs');
test.after(() => rmSync(DATA, { recursive: true, force: true }));

test('every atomic write has a temporary file of its own – in this thread and in a worker', async () => {
  const p = join(DATA, 'game.nds');
  const a = tmpPathFor(p);
  const b = tmpPathFor(p);
  assert.notEqual(a, b);
  const fsutil = new URL('../server/lib/fsutil.mjs', import.meta.url).href;
  const w = new Worker(`import(${JSON.stringify(fsutil)}).then((m) => require('node:worker_threads').parentPort.postMessage(m.tmpPathFor(${JSON.stringify(p)})))`, { eval: true });
  const fromWorker = await new Promise((ok, fail) => w.once('message', ok).once('error', fail));
  await w.terminate();
  assert.ok(![a, b].includes(fromWorker), `worker ${fromWorker} vs main ${a}`);
  // (the souldew+ pack's tidying still knows a leftover of an interrupted write)
  const pattern = String.raw`/^[0-9a-f]{64}\.sdp(\.\d+(-\d+)*\.tmp)?$/`;
  assert.ok(readFileSync(join(root, 'server/lib/pluspack.mjs'), 'utf8').includes(pattern), 'pluspack prune pattern');
  assert.match(tmpPathFor(`${'a'.repeat(64)}.sdp`), /^[0-9a-f]{64}\.sdp(\.\d+(-\d+)*\.tmp)?$/);
});

test('a write in another thread to the same file no longer takes this one’s temporary file away (#110)', async () => {
  const p = join(DATA, 'patched.nds');
  const fsutil = new URL('../server/lib/fsutil.mjs', import.meta.url).href;
  // the worker (the ROM data scan patching the hack) has written its temporary file and is about to rename it …
  const w = new Worker(`
    const { parentPort } = require('node:worker_threads');
    const { writeFileSync, renameSync } = require('node:fs');
    import(${JSON.stringify(fsutil)}).then((m) => {
      const tmp = m.tmpPathFor(${JSON.stringify(p)});
      writeFileSync(tmp, 'from the worker');
      parentPort.postMessage('written');
      parentPort.once('message', () => {
        try { renameSync(tmp, ${JSON.stringify(p)}); parentPort.postMessage('ok'); } catch (e) { parentPort.postMessage(e.code); }
      });
    });`, { eval: true });
  await new Promise((ok, fail) => w.once('message', ok).once('error', fail));
  // … when the player's request writes the same patched game in this thread
  writeFileAtomic(p, 'from the player');
  assert.equal(readFileSync(p, 'utf8'), 'from the player');
  w.postMessage('go');
  const renamed = await new Promise((ok) => w.once('message', ok));
  await w.terminate();
  assert.equal(renamed, 'ok'); // (before: ENOENT – the player's write had renamed the worker's file away, or the other way round)
  assert.deepEqual(readdirSync(DATA).filter((n) => n.startsWith('patched.nds')), ['patched.nds']);
});

test('the old shared name really collided: two writers of one temporary file – the second rename fails', () => {
  // (what happened before: both threads used `<path>.<pid>.tmp`)
  const p = join(DATA, 'old.nds');
  const shared = `${p}.${process.pid}.tmp`;
  writeFileSync(shared, 'worker');
  writeFileSync(shared, 'player');
  renameSync(shared, p);
  assert.throws(() => renameSync(shared, p), { code: 'ENOENT' });
});

test('a game the browser player can’t start: what happened in plain words', () => {
  // the server said why: its code is translated (a patch that doesn't fit the copy of the game)
  assert.match(startFailText({ message: 'Network Error', rom: { status: 422, code: 'patchNoFit', error: 'The patch doesn\'t fit this ROM (xdelta: bad source)', vars: { detail: 'xdelta: bad source' } } }),
    /patch doesn’t fit this game file \(xdelta: bad source\)/);
  // a code the page doesn't know: the server's own text
  assert.equal(startFailText({ message: 'Network Error', rom: { status: 500, code: 'somethingNew', error: 'Disk full', vars: null } }), 'Disk full');
  // no answer at all (the connection broke) – never "Network Error"
  const lost = startFailText({ message: 'Network Error', rom: { status: 0, code: null, error: null, vars: null } });
  assert.match(lost, /couldn’t hand the game file to the browser player/);
  assert.doesNotMatch(lost, /Network Error/);
  assert.match(startFailText({ message: 'Network Error', rom: { status: 200, code: 'romNoMemory' } }), /too big for the browser player’s memory/);
  // the core or something else: EmulatorJS' words in brackets
  assert.match(startFailText({ message: 'Failed to start game', rom: null }), /stopped while starting the game \(Failed to start game\)/);
  assert.match(startFailText({ message: '', rom: null }), /stopped while starting the game\.$/);
});

test('the fast player is suggested only when it is there for the system and turned off', () => {
  const status = (nativeCore, cores = { nds: true }, ids = { nds: 'melonds' }) => ({ config: { nativeCore }, native: { cores, ids } });
  assert.equal(suggestFastPlayer(status(false), 'nds'), true);
  assert.equal(suggestFastPlayer(status(undefined), 'nds'), false); // on: the browser player ran because it couldn't start the game
  assert.equal(suggestFastPlayer(status(true), 'nds'), false);
  assert.equal(suggestFastPlayer(status(false, {}, {}), 'nds'), false); // not on this computer
  assert.equal(suggestFastPlayer(status(false), 'gba'), false);
  assert.equal(suggestFastPlayer(status(false, { '3ds': true }, { '3ds': 'x' }), '3ds'), false);
  assert.equal(suggestFastPlayer(null, 'nds'), false);
});

test('the player page reports a failed start to the play view, which shows it', () => {
  const player = readFileSync(join(root, 'web/player.html'), 'utf8');
  // the game file is fetched by the page itself so the server's answer isn't lost …
  assert.match(player, /path === window\.EJS_gameUrl && rest\[2\]\?\.method === 'GET'\) return downloadGame\(path, rest\[0\]\)/);
  assert.match(player, /romFailure = \{ status: xhr\.status, code: ok \? 'romNoMemory' : body\?\.code/);
  // … and every EmulatorJS start error goes to the play view
  assert.match(player, /cls\.prototype\.startGameError = function \(message\) \{\s*window\.parent\?\.postMessage\(\{ type: 'emu-failed', message: String\(message \|\| ''\), rom: romFailure \}/);
  const play = readFileSync(join(root, 'web/views/play.mjs'), 'utf8');
  assert.match(play, /e\.data\?\.type === 'emu-failed' && target\.system !== '3ds'/);
  assert.match(play, /startFail && !ctrFail && html`<\$\{StartFailed\}/);
});
