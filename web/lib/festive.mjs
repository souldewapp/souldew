// The festive season (Christmas 2026 to Twelfth Night 2027): snow falls over souldew – on unless switched off in
// Settings › General › Appearance ("Snow", config.snow) – and the free Christmas theme is in the Theme list
// (web/festive.css, web/lib/cosmetics/content/skins-free.mjs). Nothing is put on by itself but the snow: a player's own
// theme is never replaced. All in local time; from 7 January 2027 the snow never shows, the setting hides itself and
// the theme leaves the list (a player who still wears it keeps it until they pick another).
// Pure (no DOM): test/festive.test.mjs. The snow itself is web/views/snow.mjs.

/** First and last day of the season, [year, month (1–12), day], local time – the last day counts to its end. */
export const SEASON = { from: [2026, 12, 1], until: [2027, 1, 6] };

/** The free seasonal theme's skin id (html[data-skin="christmas"]). */
export const FESTIVE_SKIN = 'christmas';

const at = ([y, m, d]) => new Date(y, m - 1, d).getTime();

/** Is `now` (a Date or ms) inside the season? From the first day 00:00 to the last day 24:00, local time. */
export function inSeason(now = Date.now(), season = SEASON) {
  const ms = typeof now === 'number' ? now : now.getTime();
  const [y, m, d] = season.until;
  return ms >= at(season.from) && ms < at([y, m, d + 1]); // the next day's midnight (Date rolls the month and year over)
}

/**
 * Snow wanted: in season and not switched off (config.snow: missing = on – only `false` is off). No config yet (the
 * app is still starting) = no snow, so a player who switched it off never sees it flash up.
 */
export const snowOn = (config, now = Date.now()) => inSeason(now) && !!config && config.snow !== false;

/**
 * How many flakes for a window of w × h CSS pixels: about one per 15 000 px² (≈ 85 on 1440 × 900), never more than
 * 110 – a big 4K window gets no busier, and drawing stays cheap.
 */
export const MAX_FLAKES = 110;
export function flakeCount(w, h) {
  const n = Math.round((Math.max(0, w) * Math.max(0, h)) / 15000);
  return Math.max(0, Math.min(MAX_FLAKES, Number.isFinite(n) ? n : 0));
}

/**
 * Where the snow falls: never while a game is running (in the Play view or in its corner – the game keeps every
 * frame), never over the start-up animation or the welcome tour.
 */
export const snowShows = ({ config, playing = false, boot = false, onboarding = false, now = Date.now() } = {}) =>
  snowOn(config, now) && !playing && !boot && !onboarding;
