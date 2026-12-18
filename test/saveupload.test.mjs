// Ticket #114: importing a "save" into White 2 answered only "Request too large". A file far bigger than any save now
// gets an answer that says what it probably is (the game, a save state, a zip with more in it) – in the page before it
// is sent, and from the server – and a zip of a game's folder (the game next to its save) gives its save.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DATA = mkdtempSync(join(tmpdir(), 'sls-saveupload-'));
process.env.SLS_DATA_DIR = DATA;
process.env.NO_OPEN = '1';
const S = await import('../shared/savefile.mjs');
const I = await import('../server/lib/saveimport.mjs');
const { writeZip } = await import('../server/lib/zip.mjs');
const { serverErrorText } = await import('../web/lib/errors.mjs');
const { startServer } = await import('../server/app.mjs');
test.after(() => rmSync(DATA, { recursive: true, force: true }));

const MB = 1024 * 1024;
/** A Black 2 / White 2 save that isn't blank (the size is all the import checks for a game it doesn't know). */
const b2w2Save = () => {
  const u8 = new Uint8Array(512 * 1024).fill(0xff);
  for (let i = 0; i < 0x1000; i++) u8[i] = (i * 13) & 0xff;
  return u8;
};

test('a file far too big for a save: what it probably is, by its name', () => {
  const p = (size, name, system = 'nds') => S.saveUploadProblem({ size, name, system });
  // the game itself (White 2 is 512 MB)
  const game = p(512 * MB, 'Pokemon - White Version 2 (USA, Europe).nds');
  assert.equal(game.code, 'saveImportTooBig');
  assert.deepEqual({ size: game.vars.size, max: game.vars.max, what: game.vars.what }, { size: '512 MB', max: '1 MB', what: 'game' });
  // save states of DeSmuME, melonDS, RetroArch …
  for (const name of ['White 2.ds1', 'White 2.mln', 'White 2.ml1', 'White 2.state', 'White 2.state3', 'White2.sav-state', 'game.dst']) {
    assert.equal(p(26 * MB, name).vars.what, 'state', name);
  }
  assert.equal(p(26 * MB, 'old.7z').vars.what, 'archive');
  assert.equal(p(3 * MB, 'White 2.sav').vars.what, 'other'); // (a .sav that big isn't one)
  assert.equal(p(3 * MB, 'White 2.sav').vars.size, '3 MB');
  assert.equal(S.roughSize(24.46 * MB), '24.5 MB');
  assert.equal(S.roughSize(146.6 * MB), '147 MB');
  // what fits goes on: a 1 MB save, DeSmuME's .dsv (1 MB + its footer), a Game Boy save with its clock
  assert.equal(p(MB, 'White 2.sav'), null);
  assert.equal(p(MB + 122, 'White 2.dsv'), null);
  assert.equal(p(32 * 1024 + 48, 'Crystal.sav', 'gbc'), null);
  assert.equal(p(200 * 1024, 'Emerald.sav', 'gba').vars.max, '128 KB');
  // a zip may hold the game next to its save – only its save is read (up to the size of the biggest DS game, zipped)
  assert.equal(p(150 * MB, 'White 2 with save.zip'), null);
  assert.equal(p(700 * MB, 'White 2 with save.zip').vars.what, 'archive');
  // a 3DS backup
  assert.equal(p(30 * MB, 'backup.zip', '3ds').vars.max, '16 MB');
  assert.equal(p(2 * MB, 'backup.zip', '3ds'), null);
});

test('the player reads what happened and what to pick – never "Request too large"', () => {
  const text = (size, name, system = 'nds') => { const e = S.saveUploadProblem({ size, name, system }); return serverErrorText({ code: e.code, vars: e.vars }); };
  assert.equal(text(512 * MB, 'White 2.nds'), 'This file is 512 MB – that’s the game itself, not its save. A save of this game is at most 1 MB: pick the save file instead – it usually ends in .sav.');
  assert.match(text(26 * MB, 'White 2.ds1'), /^This file is 26 MB – it’s a save state, not the game’s save\. A save of this game is at most 1 MB: pick the \.sav file/);
  assert.match(text(30 * MB, 'stuff.bin'), /^This file is 30 MB – far too big for a save: a save of this game is at most 1 MB\. It’s probably the game file, a save state \(\.ds1, \.mln, \.state …\) or a zip with more in it\. Pick the \.sav file\.$/);
  assert.match(text(30 * MB, 'main', '3ds'), /far too big for a 3DS save backup \(at most 16 MB\)\. Pick the folder Checkpoint or JKSM made/);
  for (const s of [text(512 * MB, 'a.nds'), text(26 * MB, 'a.mln'), text(30 * MB, 'a'), text(700 * MB, 'a.zip')]) assert.doesNotMatch(s, /Request too large/);
});

test('a zip of the game’s folder: its save is taken out, the game in it is never read', () => {
  const dir = mkdtempSync(join(DATA, 'zip-'));
  const save = b2w2Save();
  const rom = new Uint8Array(3 * MB).fill(7); // (stands in for the 512 MB game – more than a save can be)
  const zip = join(dir, 'game.zip');
  writeFileSync(zip, writeZip([{ path: 'White 2/Pokemon White 2.nds', bytes: rom }, { path: 'White 2/Pokemon White 2.sav', bytes: save },
    { path: '__MACOSX/White 2/._Pokemon White 2.sav', bytes: new Uint8Array(4096) }]));
  const got = I.saveFromZipFile(zip, { system: 'nds' });
  assert.equal(got.name, 'Pokemon White 2.sav');
  assert.deepEqual(got.bytes, save);
  // (in memory as well – before, the game's entry made the whole zip "too large for a save")
  assert.deepEqual(I.unzipSingleSave(writeZip([{ path: 'g.nds', bytes: rom }, { path: 'g.sav', bytes: save }]), join(DATA, 'tmp'), { system: 'nds' }).bytes, save);
  // only the game in it: said so
  writeFileSync(zip, writeZip([{ path: 'Pokemon White 2.nds', bytes: rom }]));
  assert.throws(() => I.saveFromZipFile(zip, { system: 'nds' }), (e) => e.status === 413 && e.code === 'saveImportTooBig' && e.vars.what === 'game');
  // two saves: which one? (as before)
  writeFileSync(zip, writeZip([{ path: 'a.sav', bytes: save }, { path: 'b.sav', bytes: save }]));
  assert.throws(() => I.saveFromZipFile(zip, { system: 'nds' }), (e) => e.code === 'saveImportZip');
});

test('the import routes: the game file is turned away with what it is; a zip with the game and its save works', async () => {
  const lib = join(DATA, 'Library');
  mkdirSync(lib, { recursive: true });
  const romPath = join(lib, 'White 2.nds');
  writeFileSync(romPath, new Uint8Array(4096).fill(1));
  const { server, url } = await startServer({ port: 0, background: false });
  try {
    const post = (path, body) => fetch(`${url}${path}`, { method: 'POST', headers: { 'x-soullink': '1', 'content-type': 'application/octet-stream' }, body });
    const q = `id=${encodeURIComponent(romPath)}`;
    // the game itself (here 30 MB – over the 24 MB that answered "Request too large" before)
    const big = await post(`/api/saves/import/check?${q}&name=${encodeURIComponent('Pokemon White 2.nds')}`, new Uint8Array(30 * MB));
    assert.equal(big.status, 413);
    const e1 = await big.json();
    assert.equal(e1.code, 'saveImportTooBig');
    assert.deepEqual([e1.vars.what, e1.vars.size, e1.vars.max], ['game', '30 MB', '1 MB']);
    // a file just over what a save can be, no name: still that answer, not "Request too large"
    const e2 = await (await post(`/api/saves/import/check?${q}`, new Uint8Array(2 * MB))).json();
    assert.equal(e2.code, 'saveImportTooBig');
    // a zip with the game (bigger than the old 24 MB limit) next to its save: the save is checked …
    const save = b2w2Save();
    const zip = writeZip([{ path: 'Pokemon White 2.nds', bytes: new Uint8Array(26 * MB).map((_, i) => (i * 2654435761) >>> 24) }, { path: 'Pokemon White 2.sav', bytes: save }]);
    assert.ok(zip.length > 24 * MB);
    const ok = await post(`/api/saves/import/check?${q}&name=${encodeURIComponent('White 2.zip')}`, zip);
    assert.equal(ok.status, 200, await ok.clone().text());
    assert.equal((await ok.json()).size, 512 * 1024);
    // … and imported
    const done = await post(`/api/saves/import?${q}&confirm=1&name=${encodeURIComponent('White 2.zip')}`, zip);
    assert.equal(done.status, 200, await done.clone().text());
    const last = await (await fetch(`${url}/api/saves/import/last?${q}`, { headers: { 'x-soullink': '1' } })).json();
    assert.equal(last.hasSave, true);
    assert.equal(last.undo?.name, 'Pokemon White 2.sav');
  } finally {
    server.close();
  }
});

test('the dialog checks the size before it sends the file, and sends the file itself (no copy in memory)', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../web/views/saveimport.mjs', import.meta.url), 'utf8');
  assert.match(src, /saveUploadProblem\(\{ size: f\.size, name: f\.name, system: target\.system \}\)/);
  assert.match(src, /const body = kind === 'files' \? await folderPayload\(list\) : f;/);
  assert.match(src, /import\/check\?\$\{q\}\$\{k \? `&kind=\$\{k\}` : ''\}&name=\$\{encodeURIComponent\(name \|\| ''\)\}/);
});
