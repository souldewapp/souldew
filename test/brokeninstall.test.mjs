// Ticket #111 (Windows): after an update souldew didn't start – Electron's own error box with "Cannot find module
// '…\resources\app\shared\update.mjs' imported from …\resources\app\electron\updater.mjs" and a stack. A file of the
// app was missing (the update didn't finish). Now the app's entry (electron/start.mjs) catches exactly that and says it
// in plain words – download the installer again from souldew.app, your runs and saves are safe – with a button to the
// page (electron/brokeninstall.mjs). Every other start error stays as it was.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path, { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { missingModule, brokenInstall, brokenInstallTexts, reportBrokenInstall, DOWNLOAD_URL } from '../electron/brokeninstall.mjs';
import { textsFor } from '../electron/texts.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => readFileSync(join(root, f), 'utf8');
const en = (k, s) => s;

// the error from the ticket, as Node writes it on Windows
const INSTALL = 'C:\\Users\\Ash\\AppData\\Local\\Programs\\souldew';
const APP = `${INSTALL}\\resources\\app`;
const ticketError = () => Object.assign(new Error(`Cannot find module '${APP}\\shared\\update.mjs' imported from ${APP}\\electron\\updater.mjs`), {
  code: 'ERR_MODULE_NOT_FOUND',
  url: 'file:///C:/Users/Ash/AppData/Local/Programs/souldew/resources/app/shared/update.mjs',
});

test('the ticket’s error is an incomplete install – the missing file named from the install folder on', () => {
  const m = missingModule(ticketError());
  assert.equal(m.file, `${APP}\\shared\\update.mjs`);
  assert.equal(m.from, `${APP}\\electron\\updater.mjs`);
  assert.deepEqual(brokenInstall(ticketError(), { appDir: APP, path: path.win32 }), { file: 'resources\\app\\shared\\update.mjs' });
  // (the app folder's case or a trailing separator don't matter on Windows)
  assert.ok(brokenInstall(ticketError(), { appDir: `${APP.toLowerCase()}\\`, path: path.win32 }));
});

test('a real module-not-found from Node: a file of the app → the message; anything else → the old behaviour', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'souldew-broken-'));
  try {
    const app = join(dir, 'resources', 'app');
    mkdirSync(join(app, 'electron'), { recursive: true });
    mkdirSync(join(dir, 'elsewhere'), { recursive: true });
    writeFileSync(join(app, 'electron', 'updater.mjs'), "import '../shared/update.mjs';\n");
    writeFileSync(join(app, 'electron', 'usespkg.mjs'), "import 'souldew-no-such-package';\n");
    writeFileSync(join(app, 'electron', 'broken.mjs'), 'export const = 1;\n');
    writeFileSync(join(dir, 'elsewhere', 'x.mjs'), "import './gone.mjs';\n");
    const err = async (f) => {
      try {
        await import(pathToFileURL(f).href);
      } catch (e) {
        return e;
      }
      return null;
    };
    const missing = await err(join(app, 'electron', 'updater.mjs'));
    assert.equal(missing.code, 'ERR_MODULE_NOT_FOUND');
    assert.deepEqual(brokenInstall(missing, { appDir: app }), { file: join('resources', 'app', 'shared', 'update.mjs') });
    // a package of the app that is gone: named by the file that wanted it
    assert.deepEqual(brokenInstall(await err(join(app, 'electron', 'usespkg.mjs')), { appDir: app }), { file: join('resources', 'app', 'electron', 'usespkg.mjs') });
    // development: a missing module is a mistake to see with its stack
    assert.equal(brokenInstall(missing, { appDir: app, packaged: false }), null);
    // not the app's own files, not a missing file at all
    assert.equal(brokenInstall(await err(join(dir, 'elsewhere', 'x.mjs')), { appDir: app }), null);
    assert.equal(brokenInstall(await err(join(app, 'electron', 'broken.mjs')), { appDir: app }), null);
    assert.equal(brokenInstall(new Error('EADDRINUSE'), { appDir: app }), null);
    assert.equal(brokenInstall(null, { appDir: app }), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the message: plain words, the way out, the data is safe – in every app language', () => {
  const x = brokenInstallTexts(en, 'resources\\app\\shared\\update.mjs');
  assert.equal(x.message, 'souldew’s files are incomplete');
  assert.match(x.detail, /Download the installer again from souldew\.app/);
  assert.match(x.detail, /Your runs and saves are safe/);
  assert.match(x.detail, /Missing: resources\\app\\shared\\update\.mjs$/);
  assert.doesNotMatch(`${x.message} ${x.detail}`, /Cannot find module|ERR_|stack| at /);
  assert.equal(brokenInstallTexts(en, null).detail.includes('Missing'), false);
  const dir = join(root, 'web', 'i18n');
  for (const lang of ['de', 'fr', 'es', 'it']) {
    const t = textsFor(lang, dir);
    const y = brokenInstallTexts(t, 'x.mjs');
    const english = brokenInstallTexts(en, 'x.mjs');
    for (const k of ['message', 'detail', 'download', 'close']) assert.notEqual(y[k], english[k], `${lang} ${k} translated`);
    assert.match(y.detail, /souldew\.app/, lang);
    assert.match(y.detail, /x\.mjs$/, lang);
  }
});

test('the dialog: "Open souldew.app" opens the download page, then the app ends either way', async () => {
  for (const response of [0, 1]) {
    const calls = [];
    const electron = {
      app: { exit: (code) => calls.push(['exit', code]) },
      dialog: { showMessageBox: async (o) => (calls.push(['dialog', o]), { response }) },
      shell: { openExternal: async (u) => calls.push(['open', u]) },
    };
    const logged = console.error;
    console.error = () => {};
    try {
      await reportBrokenInstall({ file: 'resources\\app\\shared\\update.mjs' }, electron);
    } finally {
      console.error = logged;
    }
    const box = calls[0][1];
    assert.equal(box.type, 'error');
    assert.deepEqual(box.buttons, ['Open souldew.app', 'Close']);
    assert.equal(box.cancelId, 1);
    assert.deepEqual(calls.slice(1), response === 0 ? [['open', DOWNLOAD_URL], ['exit', 1]] : [['exit', 1]]);
  }
  assert.equal(DOWNLOAD_URL, 'https://souldew.app');
});

test('the app starts through the guard; the guard needs nothing but Electron and Node', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.main, 'electron/start.mjs');
  assert.ok(pkg.build.files.some((f) => f.startsWith('electron/')), 'electron/ is packaged');
  const start = read('electron/start.mjs');
  assert.match(start, /await import\('\.\/main\.mjs'\)/, 'main.mjs (and everything it imports) loads inside the try');
  assert.match(start, /if \(!broken\) throw e;/, 'any other start error stays Electron’s own');
  assert.doesNotMatch(start, /^import .*(\.\.\/|'\.\/(?!brokeninstall))/m, 'statically only the guard itself');
  const guard = read('electron/brokeninstall.mjs');
  for (const [, spec] of guard.matchAll(/^import .* from '([^']+)';$/gm)) assert.match(spec, /^node:/, spec);
  // the server's import at boot – the same message
  const main = read('electron/main.mjs');
  assert.match(main, /const broken = brokenInstall\(e, \{ appDir: app\.getAppPath\(\), packaged: app\.isPackaged \}\);\n\s+if \(broken\) return reportBrokenInstall\(/);
});
