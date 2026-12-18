// An install with files missing (ticket #111: after an update on Windows souldew didn't start – Electron's own error
// "Cannot find module '…\resources\app\shared\update.mjs' imported from …\electron\updater.mjs" with a stack). The
// in-app update runs electron-builder's installer silently: it removes the old version first, then copies the new files,
// and when a file in the install folder can't be written (still in use, a virus scanner, a full disk) it gives up after
// a few tries, unpacks the rest ignoring errors and starts souldew anyway. What is missing then can only be put back by
// running the installer again – this says so in plain words, with the way to it, and that the player's data is safe
// (it lives in its own folder, %APPDATA%\SoulLink Studio). Only Node's built-in modules here: it must load when the
// app's own files don't.
import { fileURLToPath } from 'node:url';
import nodePath from 'node:path';
import { realpathSync } from 'node:fs';

/** Where the installer comes from. */
export const DOWNLOAD_URL = 'https://souldew.app';

const inside = (P, file, dir) => {
  const rel = P.relative(P.resolve(dir), P.resolve(file));
  return !!rel && !rel.startsWith('..') && !P.isAbsolute(rel);
};

/** The file a module-not-found error names: { file (the missing module, or null), from (the importer, or null) }. */
export function missingModule(err) {
  if (err?.code !== 'ERR_MODULE_NOT_FOUND') return null;
  const msg = String(err.message || '');
  // (the message names both in the system's own spelling – "C:\…\resources\app\…" on Windows; a missing package
  // says "Cannot find package 'x'" and names only the importer)
  let file = /Cannot find module '([^']+)'/.exec(msg)?.[1] || null;
  if (!file && typeof err.url === 'string' && err.url.startsWith('file:')) {
    try {
      file = fileURLToPath(err.url);
    } catch {
      file = null;
    }
  }
  const from = / imported from (.+?)\s*$/m.exec(msg)?.[1] || null;
  return { file, from };
}

/**
 * Is this error a file of the app itself that isn't there (an incomplete install)? Only for the installed app
 * (`packaged`): in development a missing module is a mistake to see with its stack. `appDir`: app.getAppPath().
 * → null, or { file: the missing file as the player can find it (from the install folder on, "resources\app\…") }.
 */
export function brokenInstall(err, { appDir, installDir = null, packaged = true, path: P = nodePath } = {}) {
  if (!packaged || !appDir) return null;
  const m = missingModule(err);
  if (!m) return null;
  // (Node names modules by their real path: the app folder as Electron gives it and as it really is)
  let real = appDir;
  try {
    real = realpathSync(appDir);
  } catch {
    // a folder that isn't there as such (or not on this system) – as given
  }
  const dir = [appDir, real].find((d) => [m.file, m.from].some((p) => !!p && P.isAbsolute(p) && inside(P, p, d)));
  if (!dir) return null;
  const ours = (p) => !!p && P.isAbsolute(p) && inside(P, p, dir);
  const base = installDir || P.resolve(dir, '..', '..');
  const shown = ours(m.file) ? m.file : m.from;
  return { file: inside(P, shown, base) ? P.relative(base, shown) : shown };
}

/** The message's texts (`t`: electron/texts.mjs textsFor, or English when even that is missing). */
export function brokenInstallTexts(t, file) {
  const missing = file ? t('app.brokenMissing', 'Missing: {file}').replace('{file}', file) : '';
  return {
    title: t('app.startFailed', 'souldew couldn’t start'),
    message: t('app.brokenTitle', 'souldew’s files are incomplete'),
    detail: `${t('app.brokenText', 'Part of souldew is missing on this computer – most likely an update didn’t finish. Download the installer again from souldew.app and run it. Your runs and saves are safe: they are kept in their own folder, and the installer leaves them alone.')}${missing ? `\n\n${missing}` : ''}`,
    download: t('app.brokenDownload', 'Open souldew.app'),
    close: t('app.brokenClose', 'Close'),
  };
}

/**
 * Says it (after `ready` – never awaited from the entry module: Electron fires `ready` only once that has loaded) and
 * ends the app; "Open souldew.app" opens the download page first. `electron`: { app, dialog, shell }.
 */
export async function reportBrokenInstall(info, { app, dialog, shell }, t = (k, en) => en) {
  const x = brokenInstallTexts(t, info?.file);
  console.error(`souldew's files are incomplete${info?.file ? ` – missing ${info.file}` : ''}`);
  try {
    const { response } = await dialog.showMessageBox({ type: 'error', title: x.title, message: x.message, detail: x.detail, buttons: [x.download, x.close], defaultId: 0, cancelId: 1, noLink: true });
    if (response === 0) await shell.openExternal(DOWNLOAD_URL);
  } catch {
    // (no dialog possible: nothing more to say)
  }
  app.exit(1);
}
