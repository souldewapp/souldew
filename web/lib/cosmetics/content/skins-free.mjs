// Free themes that ship with the app (not from the souldew+ pack, not in the generated catalog.mjs): their stylesheet
// is a plain file linked by index.html and inert until html[data-skin] names it. `seasonal`: listed in Settings only
// while web/lib/festive.mjs says it is the season (or while it is the player's theme). `nameKey`: unlike the souldew+
// names, "Christmas" is a word, so it is translated.
export default [
  { id: 'christmas', name: 'Christmas', nameKey: 'skin.christmas', hint: 'Pine, cranberry and candlelight', plus: false, builtin: true, seasonal: true,
    group: 'dark', tone: 'dark', css: '/festive.css', sw: ['#17291f', '#17251e', '#f4ecdc', '#86d1a4', '#f07a7c', '#e9c35f', '#e2b866'] },
];
