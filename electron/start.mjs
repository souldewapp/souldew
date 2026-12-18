// The desktop app's entry (package.json "main"): loads electron/main.mjs – and when that can't load because a file of
// the app is missing (an update that didn't finish, ticket #111), says so in plain words instead of Electron's stack
// (electron/brokeninstall.mjs). Any other error goes on as before. Electron fires `ready` only once this module has
// finished, so main.mjs still sets its paths, switches and single-instance lock before the app is ready.
import { app, dialog, shell } from 'electron';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { brokenInstall, reportBrokenInstall } from './brokeninstall.mjs';

try {
  await import('./main.mjs');
} catch (e) {
  const broken = brokenInstall(e, { appDir: app.getAppPath(), packaged: app.isPackaged });
  if (!broken) throw e;
  app.whenReady().then(async () => reportBrokenInstall(broken, { app, dialog, shell }, await shellTexts()));
}

/** The message in the app language when its texts are still there (electron/texts.mjs, web/i18n), else in English. */
async function shellTexts() {
  try {
    const { appLang, textsFor } = await import('./texts.mjs');
    let lang = null;
    try {
      // (the standard data folder's settings – a moved data folder leaves the system language)
      lang = JSON.parse(readFileSync(join(app.getPath('appData'), 'SoulLink Studio', 'config.json'), 'utf8'))?.lang;
    } catch {
      lang = null;
    }
    return textsFor(appLang(lang, app.getLocale()), join(app.getAppPath(), 'web', 'i18n'));
  } catch {
    return undefined;
  }
}
