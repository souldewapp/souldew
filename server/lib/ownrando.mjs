// A randomizer of our own for the ROM hacks Universal Pokémon Randomizer ZX refuses to load (it names the games it
// knows by their header: Boundless Black 2's game code IMWE is none of them, so nothing can be randomized there).
//
// Boundless Black 2: the starters – three Pokémon picked from all the Pokémon the hack has (Gen 1–9, in the hack's own
// numbering past #649: shared/live/romspecies.mjs dsSpecies). Black 2's new game gives them from one script (a/0/5/6,
// file 854 in the retail game): each of the three choices sets the species three times in a row
//   EF 01 | 57 00 01 | EF 01 | 57 00 02 | EF 01      (Snivy 495 = 0x01EF; the bytes between are script commands)
// where UPR writes its starters (StarterOffsets1–3). The hack moved them 12 bytes on, so they're found by that pattern
// and not by UPR's fixed offsets – which is also why UPR itself can't do it.
//
// The text of the choice – "The Grass-type Pokémon" and the name under it (story text a/0/0/3 file 169, entries 37, 36
// and 35 for the first, second and third ball, as UPR has it) – is written new, in the game's language: its type and its
// name. The text grew, so its archive is put at the end of the game file (server/lib/gen5edit.mjs).
//
// The three Poké Balls' pictures and the starters' cries (UPR patches those too, from files whose layout the hack
// changed) stay the original ones.

import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listNdsFiles, parseNarc, ndsFile } from '../../shared/nds.mjs';
import { dsSpecies } from '../../shared/live/romspecies.mjs';
import { decodeMessages, encodeMessages, buildNarc, relocateFile } from './gen5edit.mjs';

export const OWN_STARTERS = 'starters';

const SHARED = fileURLToPath(new URL('../../shared/', import.meta.url));
const SCRIPTS = 'a/0/5/6';
const ORIGINAL = [495, 498, 501]; // Snivy, Tepig, Oshawott – what the retail game and the hack give

/** The own randomizer a game's header calls for: 'starters' for Boundless Black 2 (English and French), else null. */
export function ownRandomizerOf(header) {
  const code = String(header?.code || '').toUpperCase();
  const title = String(header?.title || '').trim().toUpperCase();
  return /^IMW[A-Z]$/.test(code) && title === 'POKEMON B2' ? OWN_STARTERS : null;
}

let TABLES = null;
function tables(sharedDir = SHARED) {
  if (!TABLES) {
    const api = JSON.parse(readFileSync(join(sharedDir, 'data', 'pokeapi.json'), 'utf8'));
    TABLES = { dexNames: api.names?.en || [], dexNamesOther: ['de', 'fr', 'es', 'it'].map((l) => api.names?.[l]).filter(Boolean) };
  }
  return TABLES;
}

const u16 = (d, o) => d[o] | (d[o + 1] << 8);

/**
 * Where each of the three starters' species are in the scripts: [file, [offsets × 3]] per starter, all in one script.
 * Throws when the script isn't the one expected (another version of the hack, a ROM already randomized).
 */
export function findStarterOffsets(scripts) {
  const found = [];
  for (const sp of ORIGINAL) {
    const lo = sp & 0xff;
    const hi = sp >> 8;
    const hits = [];
    scripts.forEach((d, file) => {
      for (let o = 0; o + 12 <= d.length; o++) {
        if (d[o] === lo && d[o + 1] === hi && d[o + 2] === 0x57 && d[o + 3] === 0 && d[o + 4] === 1
          && u16(d, o + 5) === sp && d[o + 7] === 0x57 && d[o + 8] === 0 && d[o + 9] === 2 && u16(d, o + 10) === sp) hits.push({ file, o });
      }
    });
    if (hits.length !== 1) throw new Error(`starter ${sp}: ${hits.length} places in the scripts`);
    found.push(hits[0]);
  }
  if (new Set(found.map((h) => h.file)).size !== 1) throw new Error('the starters are in different scripts');
  return { file: found[0].file, offsets: found.map((h) => [h.o, h.o + 5, h.o + 10]) };
}

/** The Pokémon the starters are picked from: each one once, as the hack's own species number → its National Dex number. */
export function starterChoices(rom, t = tables()) {
  const sp = dsSpecies(rom, t);
  if (!sp?.map) throw new Error('the hack’s species table couldn’t be read');
  const seen = new Set();
  const out = [];
  for (let i = 1; i < sp.map.length; i++) {
    const dex = sp.map[i];
    if (dex > 0 && !seen.has(dex)) {
      seen.add(dex);
      out.push({ id: i, dex, name: t.dexNames[dex] || `#${dex}` });
    }
  }
  return out;
}

/** mulberry32 over a hash of the seed – the same seed always picks the same Pokémon. */
function rng(seed) {
  let a = createHash('sha256').update(`starters:${seed}`).digest().readUInt32LE(0);
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Three different Pokémon of `choices` for this seed. */
export function pickStarters(choices, seed) {
  if (choices.length < 3) throw new Error('fewer than three Pokémon to pick from');
  const next = rng(seed);
  const pool = choices.slice();
  const out = [];
  for (let k = 0; k < 3; k++) out.push(pool.splice(Math.floor(next() * pool.length), 1)[0]);
  return out;
}

const TEXT_FILE = 169; // story text (a/0/0/3): the starters' choice
const TYPE_NAMES = 398; // a/0/0/2: "Normal", "Fighting" … by type number
const SPECIES_NAMES = 90; // a/0/0/2
const ORIGINAL_TYPES = [11, 9, 10]; // Grass, Fire, Water – the types the three texts name now
const plain = (cs) => cs.slice(0, cs.indexOf(0xffff) < 0 ? cs.length : cs.indexOf(0xffff));
const find = (hay, needle) => {
  for (let i = 0; i + needle.length <= hay.length; i++) if (needle.every((c, k) => hay[i + k] === c)) return i;
  return -1;
};

/**
 * Writes the three starters' type and name into the choice's text. `starters`: [{ id }] by ball. → true when the text was
 * changed, false when it isn't built the way it is expected to be (nothing is touched then: the species are what counts).
 */
function writeStarterText(rom, starters) {
  const files = listNdsFiles(rom);
  const text = parseNarc(ndsFile(rom, 'a/0/0/3', files));
  const sys = parseNarc(ndsFile(rom, 'a/0/0/2', files));
  const personal = parseNarc(ndsFile(rom, 'a/0/1/6', files));
  const msgs = decodeMessages(text[TEXT_FILE]);
  const typeNames = decodeMessages(sys[TYPE_NAMES]).map(plain);
  const speciesNames = decodeMessages(sys[SPECIES_NAMES]).map(plain);
  const TAG = [0xf000, 0xbd02, 0x0000];
  const NAME = [0xf000, 0x0101, 1, 1]; // the species name the script buffered (the original one)
  const next = msgs.slice();
  for (let k = 0; k < 3; k++) {
    const at = 37 - k;
    const old = msgs[at];
    const oldType = typeNames[ORIGINAL_TYPES[k]];
    const t = personal[starters[k].id]?.[6];
    const newType = typeNames[t];
    const name = speciesNames[starters[k].id];
    const nameAt = find(old, NAME);
    const typeAt = oldType ? find(old, oldType) : -1;
    if (old.slice(0, 3).join() !== TAG.join() || nameAt < 0 || typeAt < 0 || !newType?.length || !name?.length) return false;
    next[at] = [...old.slice(0, typeAt), ...newType, ...old.slice(typeAt + oldType.length, nameAt), ...name, ...old.slice(nameAt + NAME.length)];
  }
  const narc = ndsFile(rom, 'a/0/0/3', files);
  const out = text.map((f, i) => (i === TEXT_FILE ? encodeMessages(next) : f));
  relocateFile(rom, 'a/0/0/3', buildNarc(out, narc));
  return true;
}

function open(path) {
  const buf = readFileSync(path);
  const rom = new Uint8Array(buf.buffer, buf.byteOffset, buf.length);
  const files = listNdsFiles(rom);
  const narc = ndsFile(rom, SCRIPTS, files);
  if (!narc) throw new Error('no script archive');
  return { buf, rom, scripts: parseNarc(narc) };
}

/**
 * What the new-run wizard shows for a game with an own randomizer: { own, generation, pokemonCount } – or null when the
 * game's data isn't what the randomizer needs (it then says "can't be randomized" as for any other game). Never throws.
 */
export function inspectOwn(path, header) {
  try {
    const kind = ownRandomizerOf(header);
    if (!kind) return null;
    const { rom, scripts } = open(path);
    findStarterOffsets(scripts);
    return { own: kind, generation: 5, pokemonCount: starterChoices(rom).length };
  } catch {
    return null;
  }
}

/**
 * Writes `outPath`: the game at `inPath` with the three starters picked from `seed`. → { starters: [{ id, dex, name }],
 * choices } – the picks and how many Pokémon they were picked from. Throws when the script isn't the expected one.
 */
export function randomizeOwn(inPath, outPath, seed, { kind = OWN_STARTERS } = {}) {
  if (kind !== OWN_STARTERS) throw new Error(`unknown randomizer ${kind}`);
  const { buf, rom, scripts } = open(inPath);
  const at = findStarterOffsets(scripts);
  const choices = starterChoices(rom);
  const starters = pickStarters(choices, seed);
  const file = scripts[at.file];
  starters.forEach((s, k) => {
    for (const o of at.offsets[k]) {
      file[o] = s.id & 0xff;
      file[o + 1] = s.id >> 8;
    }
  });
  // (the text last: its archive moves, the scripts above are read from where they were)
  let text = false;
  try {
    text = writeStarterText(rom, starters);
  } catch {
    text = false;
  }
  writeFileSync(outPath, buf);
  return { starters, choices: choices.length, text };
}

/** The spoiler log of a run's game (written next to it like UPR's). */
export function ownLog(name, seed, res) {
  const lines = [`souldew randomizer – ${name} (seed ${seed})`, '', `Starters (picked from ${res.choices} Pokémon):`];
  res.starters.forEach((s, k) => lines.push(`  Ball ${k + 1} (was ${['Snivy', 'Tepig', 'Oshawott'][k]}): ${s.name}`));
  lines.push('', res.text
    ? 'Only the starters are randomized in this game. The choice’s text names the new Pokémon; the Poké Balls’ pictures and the cries stay the original ones.'
    : 'Only the starters are randomized in this game. The choice’s text, the Poké Balls’ pictures and the cries stay the original ones.', '');
  return lines.join('\n');
}
