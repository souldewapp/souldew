// Boundless Black 2 (a Gen 5 hack with Gen 6–9 Pokémon in its own order): the species table read from the ROM.
// Runs on the user's ROM only when it's there (the file isn't part of the repo).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { dsSpecies } from '../shared/live/romspecies.mjs';
import { findEntry } from '../shared/live/parse.mjs';

const ADDR = JSON.parse(fs.readFileSync(new URL('../shared/data/addresses.json', import.meta.url), 'utf8'));
const API = JSON.parse(fs.readFileSync(new URL('../shared/data/pokeapi.json', import.meta.url), 'utf8'));
const ROM = process.env.BOUNDLESS_B2_ROM || 'C:/Games/Emulateur/!Roms/DS/boundless-black-2-v1.0.8.nds';

test('Boundless Black 2 has its own memory table entry, Black 2 keeps its own', () => {
  assert.equal(findEntry(ADDR, { platform: 'nds', title: 'POKEMON B2', code: 'IMWE' })?.id, 'black2_boundless_us');
  assert.equal(findEntry(ADDR, { platform: 'nds', title: 'POKEMON B2', code: 'IREO' })?.id, 'black2_us');
});

test('Boundless Black 2: species numbers past 649 are mapped by name', { skip: !fs.existsSync(ROM) }, () => {
  const buf = fs.readFileSync(ROM);
  const r = dsSpecies(new Uint8Array(buf.buffer, buf.byteOffset, buf.length), { dexNames: API.names.en, dexNamesOther: ['de', 'fr', 'es', 'it'].map((l) => API.names[l]).filter(Boolean) });
  assert.equal(r.engine, 'ds');
  assert.equal(r.map[29], 29); // Nidoran♀ (circled digit in the ROM) keeps its number
  assert.equal(r.map[721], 742); // Cutiefly
  assert.equal(r.map[905], 1000); // Gholdengo
  assert.equal(r.map[650], 0); // a leftover "Egg" entry is no Pokémon
});

const ROM_FR = process.env.BOUNDLESS_B2_ROM_FR || 'C:/Games/Emulateur/!Roms/DS/Pokemon Boundless Black 2 FR.nds';
test('Boundless Black 2 FR: the translated names (shortened to 9–10 letters, one spelled its own way) map to the same Pokémon', { skip: !fs.existsSync(ROM_FR) || !fs.existsSync(ROM) }, () => {
  const load = (f) => { const b = fs.readFileSync(f); return new Uint8Array(b.buffer, b.byteOffset, b.length); };
  const o = { dexNames: API.names.en, dexNamesOther: ['de', 'fr', 'es', 'it'].map((l) => API.names[l]).filter(Boolean) };
  const en = dsSpecies(load(ROM), o);
  const fr = dsSpecies(load(ROM_FR), o);
  assert.equal(fr.map[721], 742); // Bombydou = Cutiefly
  assert.equal(fr.map[783], 685); // "Cupcanail" = Slurpuff
  assert.equal(fr.map[811], 652); // "Blindépik" = Chesnaught
  assert.equal(fr.map[1038], 797); // "Bamboisel" = Celesteela
  // every real Pokémon (past the props of 650–709) is the same in both languages
  for (let i = 710; i < en.map.length; i++) assert.equal(fr.map[i], en.map[i], `species ${i}`);
});

test('Boundless Black 2: the places after the Unova ones (Johto, Kanto – ids past 255) are read from the zone headers', { skip: !fs.existsSync(ROM) }, async () => {
  const { romLocations, gen5ZoneLocations } = await import('../shared/live/romloc.mjs');
  const buf = fs.readFileSync(ROM);
  const r = romLocations(new Uint8Array(buf.buffer, buf.byteOffset, buf.length), {});
  assert.equal(r.names[256], 'Olivine City');
  assert.equal(r.names[r.mapLoc[1024]], 'Olivine City'); // (the low byte alone is 0: no place)
  assert.ok(r.mapLoc.filter((v) => v >= 256).length > 200);
  assert.equal(r.names[117], 'Aspertia City');
  assert.ok(r.mapLoc.includes(117), 'a zone of Aspertia City');
  // the retail games' place index stays the low byte
  const z = new Uint8Array(48 * 60);
  z[0x1a] = 5; z[0x1b] = 0x04;
  assert.equal(gen5ZoneLocations(z)[0], 5);
  assert.equal(gen5ZoneLocations(z, true)[0], 5, 'flag bits above the 9th are not part of the place');
  z[0x1b] = 0x01;
  assert.equal(gen5ZoneLocations(z, true)[0], 0x105);
});
