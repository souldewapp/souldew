// The randomizer step of a new run – a SoulLink or a Nuzlocke (views/soullink.mjs NewRun) and a Play together
// (views/playtogether.mjs NewTogether): the game's check for the randomizer and what it says when a game can't be
// randomized, the presets, "My presets", own world / same world, the advanced settings and the seeds.
import { html, useState, useEffect } from '/vendor/htm-preact.mjs';
import { useApp } from '../lib/ui.mjs';
import { Icon } from '../lib/icons.mjs';
import { t } from '../lib/i18n.mjs';
import { api } from '../lib/api.mjs';
import { javaCrashText } from '../lib/errors.mjs';
import { diag } from '../lib/diag.mjs';
import { patchDiag } from '../lib/data.mjs';
import { PRESETS, DEFAULT_VALUES, localizeRandomizer, randomSeed, sameSettings, withDefaults, fieldActive, fieldEnabled, forGen, lockedOptions, valuesForGame } from '/shared/randomizer-options.mjs';
import { ALL_SLOTS } from '/shared/slots.mjs';
import { sharedSeedOf } from '/shared/restart.mjs';

/** Why an option can't be had for this game (lockedOptions) – shown under it, greyed out. */
const lockedText = (why) => (why === 'starters' ? t('new.lockStarters', 'Not in this ROM hack: it has its own intro, so its starters stay as they are.')
  : why === 'tutors' ? t('new.lockTutors', 'Not in this ROM hack: its move tutors aren’t where the randomizer writes them, so they stay as they are.')
    : why === 'shops' ? t('new.lockShops', 'Not in this ROM hack: its shops aren’t where the randomizer writes them, so they stay as they are.') : '');

function Field({ f, value, onChange, disabled, values, gen, locked = null }) {
  if (f.type === 'head') return html`<div class="small muted" style="grid-column: 1 / -1; margin: 10px 0 2px; font-weight: 600">${f.label}</div>`;
  const dep = !fieldEnabled(f, values) || !!locked;
  if (locked) disabled = true;
  const help = locked ? lockedText(locked) : f.help;
  if (f.type === 'bool') {
    return html`<label class="check" style=${dep ? 'opacity:.45' : ''}><input type="checkbox" checked=${!!value} disabled=${disabled || dep} onChange=${(e) => onChange(e.target.checked)} />
      <span>${f.label}${help && html`<span class="hint">${help}</span>`}</span></label>`;
  }
  if (f.type === 'int') {
    return html`<label class="field" style=${dep ? 'opacity:.45' : ''}><span>${f.label}</span>
      <input type="number" min=${f.min} max=${f.max} value=${value ?? f.min} disabled=${disabled || dep} onChange=${(e) => onChange(Math.max(f.min, Math.min(f.max, Number(e.target.value) || 0)))} /></label>`;
  }
  // options of other generations stay hidden – unless an old run already uses one
  const options = f.options.filter(([v, , more]) => v === value || forGen(more, gen));
  return html`<label class="field" style=${`grid-column: 1 / -1${dep && !locked ? '; opacity:.45' : ''}`}><span style=${locked ? 'opacity:.45' : ''}>${f.label}</span>
    <select style=${locked ? 'opacity:.45' : ''} value=${value} disabled=${disabled || dep} onChange=${(e) => onChange(f.numeric ? Number(e.target.value) : e.target.value)}>${options.map(([v, l]) => html`<option value=${v}>${l}</option>`)}</select>
    ${help && html`<span class="faint small">${help}</span>`}</label>`;
}

/** One-line summary of a saved preset (wild · starters · trainers), from the localized option labels. */
export function presetSummary(values, groups) {
  const fields = groups.flatMap((g) => g.fields);
  const parts = ['wildPokemonMod', 'startersMod', 'trainersMod'].map((key) => {
    const f = fields.find((x) => x.key === key);
    const v = values[key];
    if (!f || !v || v === 'UNCHANGED') return null;
    return `${f.label}: ${f.options.find(([o]) => o === v)?.[1] || v}`;
  }).filter(Boolean);
  return parts.length ? parts.join(' · ') : t('new.presetVanilla', 'Wild Pokémon, starters and trainers unchanged');
}

/** "My presets": the user's saved randomizer settings – pick, rename, delete, save the current ones. */
function MyPresets({ presets, setPresets, presetId, basedOn, values, groups, onPick, gen }) {
  const { toast } = useApp();
  const [mode, setMode] = useState(null); // { kind: 'new' | 'rename' | 'delete', id?, name? }
  const [busy, setBusy] = useState(false);
  const current = presetId === 'custom' ? presets.find((p) => p.id === basedOn) : null; // a saved preset, edited since
  async function run(fn, done) {
    setBusy(true);
    try {
      const res = await fn();
      setPresets(res.presets);
      setMode(null);
      if (done) done(res);
    } catch (e) {
      toast({ kind: 'death', title: t('new.presetFailed', 'Could not change the preset'), text: e.message });
    }
    setBusy(false);
  }
  const save = () => run(() => api.post('/api/randomizer/presets', { name: mode.name, values }), (res) => {
    onPick(res.preset);
    toast({ kind: 'ok', title: t('new.presetSavedToast', 'Preset saved'), text: res.preset.name });
  });
  const rename = () => run(() => api.post('/api/randomizer/presets', { id: mode.id, name: mode.name }));
  const remove = () => run(() => api.del(`/api/randomizer/presets/${mode.id}`));
  const nameInput = (onEnter) => html`<input type="text" class="grow" maxLength="40" value=${mode.name} placeholder=${t('new.presetName', 'Preset name')}
    ref=${(el) => el && !el.dataset.focused && (el.dataset.focused = '1', el.focus())}
    onInput=${(e) => setMode({ ...mode, name: e.target.value })} onKeyDown=${(e) => { if (e.key === 'Enter' && mode.name.trim()) onEnter(); if (e.key === 'Escape') setMode(null); }} />`;

  return html`<div class="stack" style="gap:8px">
    ${presets.length > 0 && html`<div class="small muted">${t('new.myPresets', 'My presets')}</div>`}
    ${presets.map((p) => mode?.id === p.id && mode.kind === 'rename'
      ? html`<div class="row nowrap">${nameInput(rename)}
          <button class="btn small" disabled=${busy || !mode.name.trim()} onClick=${rename}>${t('common.save', 'Save')}</button>
          <button class="btn small ghost" onClick=${() => setMode(null)}>${t('common.cancel', 'Cancel')}</button></div>`
      : mode?.id === p.id && mode.kind === 'delete'
        ? html`<div class="row nowrap warning info"><span class="grow">${t('new.presetDeleteAsk', 'Delete the preset “{name}”?', { name: p.name })}</span>
            <button class="btn small danger" disabled=${busy} onClick=${remove}>${t('new.presetDelete', 'Delete')}</button>
            <button class="btn small ghost" onClick=${() => setMode(null)}>${t('common.cancel', 'Cancel')}</button></div>`
        : html`<div class="row nowrap" style="align-items:stretch">
            <button class=${`preset grow ${presetId === p.id ? 'on' : ''}`} role="radio" aria-checked=${presetId === p.id} onClick=${() => onPick(p)}>
              <span class="radio"></span><span><b>${p.name}</b></span><span class="desc">${presetSummary(p.values, groups)}</span></button>
            <div class="stack" style="gap:4px; justify-content:center">
              <button class="btn small ghost" onClick=${() => setMode({ kind: 'rename', id: p.id, name: p.name })}>${t('new.presetRename', 'Rename')}</button>
              <button class="btn small ghost" onClick=${() => setMode({ kind: 'delete', id: p.id })}>${t('new.presetDelete', 'Delete')}</button>
            </div></div>`)}
    ${mode?.kind === 'new'
      ? html`<div class="row nowrap">${nameInput(save)}
          <button class="btn small primary" disabled=${busy || !mode.name.trim()} onClick=${save}>${t('common.save', 'Save')}</button>
          <button class="btn small ghost" onClick=${() => setMode(null)}>${t('common.cancel', 'Cancel')}</button></div>`
      : html`<div class="row">
          <button class="btn small ghost" onClick=${() => setMode({ kind: 'new', name: '' })}><${Icon} name="save" size=${14} />${t('new.presetSave', 'Save current settings as preset')}</button>
          ${current && !sameSettings(current.values, values, gen) && html`<button class="btn small ghost" disabled=${busy}
            onClick=${() => run(() => api.post('/api/randomizer/presets', { id: current.id, name: current.name, values }), (res) => onPick(res.preset))}>${t('new.presetUpdate', 'Update “{name}”', { name: current.name })}</button>`}
        </div>`}
  </div>`;
}

/**
 * The game's check for the randomizer (POST /api/rom/inspect) for `rom` with patch `patchId` (`patch`: that patch, for
 * the diagnostics) – again whenever they change, or on `recheck()`. `onError(message | null)`: the check failed / a new
 * one starts. → [inspect | null (checking), recheck]
 */
export function useRomInspect(rom, patchId, patch, onError) {
  const [inspect, setInspect] = useState(null);
  const [recheck, setRecheck] = useState(0); // "Check again" (a check that ran out of time or memory – #78)
  useEffect(() => {
    if (!rom) return;
    let off = false;
    setInspect(null);
    onError(null); // an error of the previous pick (e.g. a patch that didn't fit) doesn't apply to this one
    api.post('/api/rom/inspect', { romId: rom.id, patchId }).then((r) => {
      // diagnostics: why this game can't be randomized (#78 – one message stood for several causes): the check ran out of
      // time or memory, the randomizer couldn't read the game, or its trial run stopped (on what, and where – a report
      // then names the data it choked on); and when the shiny check wasn't found. The patch by what it is (its hack, its
      // checksum), never by its id: a library id is the file's absolute path
      const i = r?.info;
      const shinyOff = r?.shiny?.ok === false && ['code', 'hack'].includes(r.shiny.reason);
      if (i?.unsupported || shinyOff) {
        diag('rando', { type: 'inspect', game: rom.gameId || null, code: rom.code || null, romCode: i?.romCode || null, hack: rom.hackId || null,
          patch: patchDiag(patch), reason: i?.unsupported ? i.reason || null : null, missingTool: i?.missingTool || null,
          what: i?.what || null, trace: i?.trace || null, shiny: shinyOff ? r.shiny.reason : null });
      }
      if (!off) setInspect(r);
    })
      .catch((e) => {
        diag('rando', { type: 'inspect', game: rom.gameId || null, code: rom.code || null, patch: patchDiag(patch), failed: String(e.code || e.message || e).slice(0, 200) });
        if (!off) { setInspect({ failed: true, info: { unsupported: true } }); onError(e.message); }
      });
    return () => { off = true; };
  }, [rom?.id, patchId, recheck]);
  return [inspect, () => setRecheck((n) => n + 1)];
}

/**
 * The randomizer's settings while a new run is set up: on or off, the preset (or 'custom'), the values, the saved
 * presets, own world / same world and a seed per player. `from`: a restart keeps the old run's settings and seed model
 * (`fromGen`: its generation – options of other generations don't decide which preset it was); `on`: switched on at
 * first.
 */
export function useRandomizer({ from = null, fromGen = null, on = true } = {}) {
  const [randomize, setRandomize] = useState(on);
  const oldValues = from?.randomizer?.values && Object.keys(from.randomizer.values).length ? from.randomizer.values : null;
  const [presetId, setPresetId] = useState(oldValues ? PRESETS.find((p) => sameSettings(p.values, oldValues, fromGen))?.id || 'custom' : 'soullink');
  const [values, setValues] = useState(oldValues || PRESETS[0].values);
  const [myPresets, setMyPresets] = useState([]);
  const [basedOn, setBasedOn] = useState(null); // saved preset the current values came from
  // (a restart keeps the old run's seed model – sharedSeedOf: a run from before the flag by its seeds)
  const [seedMode, setSeedMode] = useState(from && sharedSeedOf(from) ? 'shared' : 'separate');
  const [seeds, setSeeds] = useState(() => Object.fromEntries(ALL_SLOTS.map((s) => [s, randomSeed()])));
  useEffect(() => {
    let off = false;
    api.get('/api/randomizer/presets').then((r) => {
      if (off) return;
      setMyPresets(r.presets);
      // a restarted run whose settings came from a saved preset
      const mine = presetId === 'custom' && r.presets.find((p) => sameSettings(p.values, values, fromGen));
      if (mine) { setPresetId(mine.id); setBasedOn(mine.id); }
    }).catch(() => {});
    return () => { off = true; };
  }, []);
  const pickPreset = (p, saved) => {
    setPresetId(p.id);
    setValues(withDefaults(p.values));
    setBasedOn(saved ? p.id : null);
  };
  return { randomize, setRandomize, presetId, setPresetId, values, setValues, myPresets, setMyPresets, basedOn, seedMode, setSeedMode, seeds, setSeeds, pickPreset };
}

/**
 * What the game's check says, as one line: still checking, can't be randomized and why, or how many Pokémon it has.
 * `mode`: 'nuzlocke' and 'soullink' end a "can't" with what can still be played; 'together' (a new Play together) and
 * 'join' (joining a randomized one, which needs a game that can be randomized) say it their own way.
 */
export function inspectText(inspect, { hack = null, hackNoUpr = false, mode = 'soullink' } = {}) {
  if (!inspect) return t('new.checking', 'Checking the game …');
  if (inspect.failed) return t('new.checkFailed', 'This combination of game and ROM hack doesn’t work – see the message above.');
  const info = inspect.info || {};
  const extras = `${info.staticsSupported === false ? ` · ${t('new.noStatics', 'gifts & legendaries stay as in the hack')}` : ''}${info.startersSupported === false ? ` · ${t('new.noStarters', 'starters stay as in the hack')}` : ''}`;
  const ptMode = mode === 'together' || mode === 'join';
  if (ptMode) {
    // (Play together: the reason, then what the player can do – play without the randomizer, or join with another game)
    const then = mode === 'join' ? t('pt.rando.joinOther', 'This Play together is randomized – pick another game to join it.')
      : t('pt.rando.playPlain', 'You can still play together without the randomizer.');
    const why = hackNoUpr && hack?.ownRandomizer ? t('new.ownRandomizer', 'souldew can’t randomize {hack} – but the hack has a randomizer of its own: switch it on in the game’s options when you start a new game.', { hack: hack.name })
      : hackNoUpr ? t('pt.rando.hack', '{hack} can’t be randomized – souldew’s randomizer only knows the original games’ data.', { hack: hack.name })
        : info.missingTool === 'javaCrash' ? javaCrashText()
          : info.missingTool === 'java' ? t('pt.rando.noJava', 'Java wasn’t found, so the randomizer can’t run. Install Java (e.g. Temurin 21 from adoptium.net) and restart the app.')
            : info.missingTool === 'upr' ? t('pt.rando.noUpr', 'The randomizer (Universal Pokémon Randomizer ZX) is missing.')
              : info.reason === 'randoCrash' ? t('pt.rando.crash', 'The randomizer can’t build this game – its data isn’t where the randomizer expects it, as in some ROM hacks and releases.')
                : info.reason === 'timeout' ? t('new.checkTimeout', 'Checking the game for the randomizer took too long – this computer may just have been busy. Check again; closing other programs helps.')
                  : info.reason === 'memory' ? t('new.checkMemory', 'The randomizer ran out of memory while checking the game. Close other programs and check again.')
                    : info.reason === 'unreadable' ? t('pt.rando.unreadable', 'The randomizer can’t read this copy of the game – a release or language it doesn’t know, or a changed or damaged file.')
                      : info.unsupported ? t('pt.rando.unsupported', 'This game can’t be randomized.') : null;
    if (!why) return t('new.ok', '{n} Pokémon · randomizer supported', { n: info.pokemonCount }) + extras;
    // (a check that didn't finish may work the next time – "Check again" says what to do)
    return (info.reason === 'timeout' || info.reason === 'memory') && !hackNoUpr ? why : `${why} ${then}`;
  }
  const solo = mode === 'nuzlocke';
  return (
    // (a hack with a randomizer of its own – Pokémon Quetzal: its new-game options)
    hackNoUpr && hack?.ownRandomizer ? t('new.ownRandomizer', 'souldew can’t randomize {hack} – but the hack has a randomizer of its own: switch it on in the game’s options when you start a new game.', { hack: hack.name })
    // (a hack the randomizer doesn't know – Boundless Black 2, Unbound …: said by its name, before anything about Java)
    : hackNoUpr ? (solo ? t('new.hackNoRandoSolo', '{hack} can’t be randomized – souldew’s randomizer only knows the original games’ data. You can still play the Nuzlocke without it.', { hack: hack.name })
      : t('new.hackNoRando', '{hack} can’t be randomized – souldew’s randomizer only knows the original games’ data. You can still play a regular SoulLink.', { hack: hack.name }))
    : info.missingTool === 'javaCrash' ? javaCrashText(solo ? t('new.javaCrashSolo', 'You can still play the Nuzlocke without the randomizer.') : t('new.javaCrashLink', 'You can still play a regular SoulLink.'))
    : info.missingTool === 'java' ? (solo ? t('new.noJavaSolo', 'Java wasn’t found, so the randomizer can’t run. Install Java (e.g. Temurin 21 from adoptium.net) and restart the app – or play the Nuzlocke without the randomizer.')
      : t('new.noJava', 'Java wasn’t found, so the randomizer can’t run. Install Java (e.g. Temurin 21 from adoptium.net) and restart the app – or play a regular SoulLink.'))
    : info.missingTool === 'upr' ? (solo ? t('new.noUprSolo', 'The randomizer (Universal Pokémon Randomizer ZX) is missing – you can still play the Nuzlocke without it.')
      : t('new.noUpr', 'The randomizer (Universal Pokémon Randomizer ZX) is missing – or play a regular SoulLink.'))
    : info.reason === 'encrypted' ? t('new.ctrEncrypted', 'This 3DS game file is encrypted, so the randomizer can’t read it. It needs a decrypted copy of the game (.3ds, .cci or .cxi) – souldew doesn’t decrypt games.')
    : info.reason === 'compressed' ? t('new.ctrCompressed', 'Compressed 3DS files (.zcci, .zcxi) can’t be randomized – add the uncompressed game file (.3ds, .cci or .cxi).')
    : info.reason === 'randoCrash' ? (solo ? t('new.randoCrashSolo', 'The randomizer can’t build this game – its data isn’t where the randomizer expects it, as in some ROM hacks and releases. You can still play the Nuzlocke without the randomizer.')
      : t('new.randoCrash', 'The randomizer can’t build this game – its data isn’t where the randomizer expects it, as in some ROM hacks and releases. You can still play a regular SoulLink.'))
    // (the check itself didn't finish: it may work the next time – "Check again" right under it)
    : info.reason === 'timeout' && !hackNoUpr ? t('new.checkTimeout', 'Checking the game for the randomizer took too long – this computer may just have been busy. Check again; closing other programs helps.')
    : info.reason === 'memory' && !hackNoUpr ? t('new.checkMemory', 'The randomizer ran out of memory while checking the game. Close other programs and check again.')
    : info.reason === 'unreadable' && !hackNoUpr ? (solo ? t('new.unreadableSolo', 'The randomizer can’t read this copy of the game – a release or language it doesn’t know, or a changed or damaged file. You can still play the Nuzlocke without the randomizer.')
      : t('new.unreadable', 'The randomizer can’t read this copy of the game – a release or language it doesn’t know, or a changed or damaged file. You can still play a regular SoulLink.'))
    : info.unsupported || hackNoUpr ? (solo ? t('new.noRandomizerSolo', 'This game can’t be randomized – you can still play the Nuzlocke without the randomizer.')
      : t('new.noRandomizer', 'This game can’t be randomized – you can still play a regular SoulLink.'))
    : t('new.ok', '{n} Pokémon · randomizer supported', { n: info.pokemonCount })) + extras;
}

/** "Check again" under a check that ran out of time or memory (it may work the next time), else nothing. */
export function CheckAgain({ inspect, hackNoUpr = false, onRecheck }) {
  if (!((inspect?.info?.reason === 'timeout' || inspect?.info?.reason === 'memory') && !hackNoUpr)) return null;
  return html`<div class="row"><button class="btn small" onClick=${onRecheck}>
    <${Icon} name="reset" size=${14} />${t('new.checkAgain', 'Check again')}</button></div>`;
}

/**
 * The randomizer step: its heading with the On switch, then (`children` – what the page wants to say first) and, while
 * on, the presets, "My presets", own world / same world (not alone), the advanced settings and the seeds. `r`:
 * useRandomizer; `canRandomize`: the game's check says it can; `inspect`/`gen`: that check and the game's generation;
 * `mode`: 'soullink', 'nuzlocke' or 'together' (the hints of own world / same world); `slots`/`names`: the players;
 * `ctr`/`ctrGb`: a 3DS game and its size.
 */
export function RandomizerStep({ n, r, canRandomize, inspect, gen, mode = 'soullink', slots = ['p1'], names = {}, ctr = false, ctrGb = null, children = null }) {
  const solo = mode === 'nuzlocke';
  const together = mode === 'together';
  const count = slots.length;
  const { randomize, setRandomize, presetId, setPresetId, values, setValues, myPresets, setMyPresets, basedOn, seedMode, setSeedMode, seeds, setSeeds, pickPreset } = r;
  const rnd = localizeRandomizer(t);
  // what this game can't have (a ROM hack's own intro, tutors, shops – #43): greyed out at their default, built so
  const locked = lockedOptions(inspect?.info);
  const shown = valuesForGame(values, inspect?.info);
  const changedIn = (g) => g.fields.filter((f) => f.type !== 'head' && forGen(f, gen) && fieldActive(f, shown)
    && JSON.stringify(shown[f.key] ?? DEFAULT_VALUES[f.key]) !== JSON.stringify(DEFAULT_VALUES[f.key])).length;
  const seedSlots = solo || seedMode === 'shared' ? ['p1'] : slots;
  return html`<section class="panel stack">
    <div class="row"><h2>${t('new.stepRandomizer', '{n} · Randomizer', { n })}</h2><span class="spacer"></span>
      <label class="check"><input type="checkbox" checked=${randomize && canRandomize} disabled=${!canRandomize} onChange=${(e) => setRandomize(e.target.checked)} /><span>${t('common.on', 'On')}</span></label></div>
    ${children}
    ${randomize && canRandomize && html`<div class="stack">
      ${ctr && html`<p class="small muted">${ctrGb ? t('new.ctrNote', 'Nintendo 3DS: the randomizer rebuilds the whole game for each world – about {gb} GB and a few minutes per game.', { gb: ctrGb })
        : t('new.ctrNoteNoSize', 'Nintendo 3DS: the randomizer rebuilds the whole game for each world – a few GB and a few minutes per game.')}
        ${' '}${t('new.ctrUpdate', 'Playing in Azahar itself? Remove the game’s update there for this run – an installed update replaces parts of the randomized game.')}</p>`}
      <div class="preset-list" role="radiogroup">
        ${rnd.presets.map((p) => html`<button class=${`preset ${presetId === p.id ? 'on' : ''}`} role="radio" aria-checked=${presetId === p.id} onClick=${() => pickPreset(p, false)}>
          <span class="radio"></span><span><b>${p.name}</b>${p.id === 'soullink' ? html` <span class="faint small">${t('new.recommended', 'recommended')}</span>` : ''}</span><span class="desc">${p.description}</span></button>`)}
        <${MyPresets} presets=${myPresets} setPresets=${setMyPresets} presetId=${presetId} basedOn=${basedOn} values=${values} groups=${rnd.groups} gen=${gen}
          onPick=${(p) => pickPreset(p, true)} />
      </div>
      ${!solo && html`<div class="seg">
        <button class=${seedMode === 'separate' ? 'on' : ''} aria-pressed=${seedMode === 'separate'} onClick=${() => setSeedMode('separate')}>${t('new.ownWorld', 'Each player gets their own world')}</button>
        <button class=${seedMode === 'shared' ? 'on' : ''} aria-pressed=${seedMode === 'shared'} onClick=${() => setSeedMode('shared')}>${together ? t('pt.sameWorld', 'Same world for the same game')
          : count > 2 ? t('new.sameWorldAll', 'Same world for everyone') : t('new.sameWorld', 'Same world for both')}</button>
      </div>
      <p class="small muted">${together ? (seedMode === 'shared' ? t('pt.sameWorldHint', 'Everyone who plays the same game as you gets the very same randomized game. Another game gets your settings in a world of its own.')
        : t('pt.ownWorldHint', 'Your settings for everyone, but each player’s randomized game is their own – whichever game they play.'))
        : seedMode === 'shared' ? t('new.sameWorldHint', 'Everyone gets the very same randomized game – for fair races.')
          : t('new.ownWorldHint', 'Same settings for everyone, but each player’s randomized game is their own.')}</p>`}
      <details class="group"><summary>${t('new.advanced', 'Advanced settings')}</summary>
        <div class="stack" style="padding:4px 0 6px">
          ${rnd.groups.filter((g) => g.fields.some((f) => f.type !== 'head' && forGen(f, gen))).map((g) => html`<details class="group">
            <summary>${g.title}${changedIn(g) > 0 && html`<span class="faint small">${t('new.changedCount', '{n} changed', { n: changedIn(g) })}</span>`}</summary><div class="group-body">
            ${g.fields.filter((f) => forGen(f, gen)).map((f) => html`<${Field} f=${f} gen=${gen} values=${shown} value=${shown[f.key] ?? DEFAULT_VALUES[f.key]} disabled=${g.id === 'statics' && inspect?.info?.staticsSupported === false} locked=${locked.get(f.key) || null}
              onChange=${(v) => { setValues({ ...values, [f.key]: v }); setPresetId('custom'); }} />`)}
          </div></details>`)}
          <details class="group"><summary>${t('new.tweaks', 'Game tweaks')}</summary><div class="group-body">
            ${Object.entries(rnd.tweaks).filter(([k]) => !inspect?.info?.miscTweaks || inspect.info.miscTweaks.includes(k)).map(([k, label]) => html`<label class="check">
              <input type="checkbox" checked=${(values['@miscTweaks'] || []).includes(k)} onChange=${(e) => {
                const set = new Set(values['@miscTweaks'] || []);
                if (e.target.checked) set.add(k); else set.delete(k);
                setValues({ ...values, '@miscTweaks': [...set] });
                setPresetId('custom');
              }} /><span>${label}</span></label>`)}
          </div></details>
          <details class="group"><summary>${solo ? t('new.seed', 'Seed') : t('new.seeds', 'Seeds')}</summary><div class="stack" style="padding:4px 14px 12px">
            ${seedSlots.map((s) => html`<div class="row nowrap" key=${s}>
              <span class="small muted ellipsis" style="width:90px">${solo ? t('new.seed', 'Seed') : seedMode === 'shared' ? (count > 2 ? t('new.everyone', 'Everyone') : t('new.both', 'Both'))
                : names[s]?.trim() || s.toUpperCase()}</span>
              <input type="text" class="mono grow" value=${seeds[s]} onInput=${(e) => setSeeds({ ...seeds, [s]: e.target.value.replace(/[^\d-]/g, '') })} />
              <button class="btn small ghost" onClick=${() => setSeeds({ ...seeds, [s]: randomSeed() })}>${t('new.reroll', 'Reroll')}</button></div>`)}
          </div></details>
        </div>
      </details>
    </div>`}
  </section>`;
}
