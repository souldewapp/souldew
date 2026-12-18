// The browser player (web/player.html, EmulatorJS) couldn't start a game: what to tell the player instead of
// EmulatorJS' own "Network Error" over a black screen (ticket #110). `fail` is the page's emu-failed message:
// { message: EmulatorJS' text, rom: null | { status, code, error, vars } – how fetching the game file went wrong }.
import { t } from './i18n.mjs';
import { serverErrorText } from './errors.mjs';

/** What went wrong, in plain words (one or two sentences). */
export function startFailText(fail) {
  const rom = fail?.rom;
  if (rom) {
    if (rom.code === 'romNoMemory') return t('play.failMemory', 'The game file is too big for the browser player’s memory on this computer.');
    // the server said why (a patch that doesn't fit this copy of the game, a file that is gone …)
    const said = rom.code || rom.error ? serverErrorText(rom, rom.status) : '';
    if (said) return said;
    return t('play.failRom', 'souldew couldn’t hand the game file to the browser player.');
  }
  const msg = String(fail?.message || '').trim();
  return msg
    ? t('play.failEngineSaid', 'The browser player stopped while starting the game ({message}).', { message: msg.slice(0, 200) })
    : t('play.failEngine', 'The browser player stopped while starting the game.');
}

/**
 * Whether to point at Settings › "Fast player for DS, GBA and Game Boy": it is there for this system on this computer
 * but turned off. (When it is on, the browser player only runs a game the fast player couldn't start – no point.)
 */
export function suggestFastPlayer(status, system) {
  return system !== '3ds' && status?.config?.nativeCore === false && !!status?.native?.cores?.[system] && !!status?.native?.ids?.[system];
}
