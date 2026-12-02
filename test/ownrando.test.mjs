// The own randomizer for Boundless Black 2's starters (server/lib/ownrando.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ownRandomizerOf, findStarterOffsets, pickStarters, randomizeOwn, inspectOwn, ownLog } from '../server/lib/ownrando.mjs';

const ROM_EN = process.env.BOUNDLESS_B2_ROM || 'C:/Games/Emulateur/!Roms/DS/boundless-black-2-v1.0.8.nds';
const ROM_FR = process.env.BOUNDLESS_B2_ROM_FR || 'C:/Games/Emulateur/!Roms/DS/Pokemon Boundless Black 2 FR.nds';

// a script like the hack's: filler, then each starter's three species with the commands between them
function script(pad = 12) {
  const out = [...new Array(pad).fill(0xaa)];
  for (const sp of [495, 498, 501]) out.push(0x28, 0x00, 0x25, 0x80, sp & 0xff, sp >> 8, 0x57, 0x00, 0x01, sp & 0xff, sp >> 8, 0x57, 0x00, 0x02, sp & 0xff, sp >> 8, 0x1e, 0x00, 0x51, 0x00);
  // (the same species in a battle: one `57 00 02` only – not a starter)
  out.push(0x57, 0x00, 0x02, 495 & 0xff, 495 >> 8, 0x1e, 0x00);
  return Uint8Array.from(out);
}

test('only Boundless Black 2 (English and French header) has an own randomizer', () => {
  assert.equal(ownRandomizerOf({ code: 'IMWE', title: 'POKEMON B2' }), 'starters');
  assert.equal(ownRandomizerOf({ code: 'IMWF', title: 'POKEMON B2' }), 'starters');
  assert.equal(ownRandomizerOf({ code: 'IREO', title: 'POKEMON B2' }), null, 'Black 2 itself is UPR\'s');
  assert.equal(ownRandomizerOf({ code: 'IMWE', title: 'POKEMON W2' }), null);
  assert.equal(ownRandomizerOf(null), null);
});

test('the starters are found by their bytes – wherever the script put them', () => {
  for (const pad of [0, 12, 300]) {
    const at = findStarterOffsets([new Uint8Array(4), script(pad), new Uint8Array(9)]);
    assert.equal(at.file, 1);
    assert.deepEqual(at.offsets.map((o) => o[1] - o[0]), [5, 5, 5]);
    assert.equal(at.offsets[0][0], pad + 4, `pad ${pad}`);
  }
});

test('a script that isn\'t the expected one is refused, not guessed at', () => {
  assert.throws(() => findStarterOffsets([new Uint8Array(100)]));
  const s = script();
  assert.throws(() => findStarterOffsets([s, s]), /places|scripts/, 'the same starters in two scripts');
});

test('three different Pokémon, the same for the same seed', () => {
  const choices = Array.from({ length: 50 }, (_, i) => ({ id: i + 1, dex: i + 1, name: `P${i + 1}` }));
  const a = pickStarters(choices, '12345');
  assert.equal(new Set(a.map((s) => s.id)).size, 3);
  assert.deepEqual(pickStarters(choices, '12345'), a);
  assert.notDeepEqual(pickStarters(choices, '12346'), a);
  assert.throws(() => pickStarters(choices.slice(0, 2), '1'));
  // every Pokémon can come up: over many seeds all 50 are picked at least once
  const seen = new Set();
  for (let s = 0; s < 400; s++) for (const p of pickStarters(choices, String(s))) seen.add(p.id);
  assert.equal(seen.size, 50);
});

test('the spoiler log names the three picks', () => {
  const log = ownLog('Lou', '7', { choices: 1025, starters: [{ name: 'Wugtrio' }, { name: 'Hydrapple' }, { name: 'Muk' }] });
  assert.match(log, /Ball 1 \(was Snivy\): Wugtrio/);
  assert.match(log, /1025 Pokémon/);
});

for (const [tag, rom] of [['English', ROM_EN], ['French', ROM_FR]]) {
  test(`Boundless Black 2 (${tag}): the starters are replaced – 18 bytes change, from all 1,025 Pokémon, deterministic`, { skip: !fs.existsSync(rom) }, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ownrando-'));
    try {
      assert.equal(inspectOwn(rom, { code: 'IMWE', title: 'POKEMON B2' })?.pokemonCount, 1025);
      const out = path.join(dir, 'out.nds');
      const res = randomizeOwn(rom, out, '123456789');
      assert.equal(res.starters.length, 3);
      assert.equal(res.choices, 1025);
      const a = fs.readFileSync(rom);
      const b = fs.readFileSync(out);
      assert.equal(a.length, b.length);
      let diff = 0;
      for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff++;
      assert.ok(diff > 0 && diff <= 18, `${diff} bytes changed`);
      const again = randomizeOwn(rom, path.join(dir, 'again.nds'), '123456789');
      assert.deepEqual(again.starters, res.starters);
      assert.equal(fs.readFileSync(path.join(dir, 'again.nds')).equals(b), true, 'the same file for the same seed');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('a game that isn\'t the hack is no business of the own randomizer', () => {
  assert.equal(inspectOwn(ROM_EN, { code: 'IREO', title: 'POKEMON B2' }), null);
});
