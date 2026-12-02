// The own randomizer for Boundless Black 2's starters (server/lib/ownrando.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ownRandomizerOf, findStarterOffsets, pickStarters, randomizeOwn, inspectOwn, ownLog } from '../server/lib/ownrando.mjs';
import { decodeMessages, encodeMessages, buildNarc, relocateFile, charsOf } from '../server/lib/gen5edit.mjs';
import { listNdsFiles, parseNarc, ndsFile } from '../shared/nds.mjs';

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
  test(`Boundless Black 2 (${tag}): the starters and their text are replaced, from all 1,025 Pokémon, deterministic`, { skip: !fs.existsSync(rom) }, () => {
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
      // the game up to where the changed text archive was put at the end: the scripts' 18 bytes and its file's 8 in the table
      const edge = a.length - 1; let used = edge; while (used > 0 && a[used] === 0xff) used--;
      let diff = 0;
      for (let i = 0; i <= used; i++) if (a[i] !== b[i]) diff++;
      assert.ok(diff > 0 && diff <= 18 + 8, `${diff} bytes changed in the game`);
      // the text names the Pokémon the starters are, in the game's language
      const files = listNdsFiles(new Uint8Array(b.buffer, b.byteOffset, b.length));
      const msgs = decodeMessages(parseNarc(ndsFile(new Uint8Array(b.buffer, b.byteOffset, b.length), 'a/0/0/3', files))[169]);
      assert.equal(res.text, true);
      const plain = (cs) => String.fromCharCode(...cs.filter((c) => c >= 0x20 && c < 0xd800 && c !== 0xf000));
      for (let k = 0; k < 3; k++) assert.ok(plain(msgs[37 - k]).includes(plain(decodeMessages(parseNarc(ndsFile(new Uint8Array(b.buffer, b.byteOffset, b.length), 'a/0/0/2', files))[90])[res.starters[k].id])), `ball ${k + 1}`);
      assert.equal(msgs.length, 135);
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

test('message files and archives are built again as the game has them', () => {
  const strings = [charsOf('Hello'), charsOf('Wörld?'), [0xf000, 0x0101, 1, 1], []].map((x) => [...x, 0xffff]);
  const file = encodeMessages(strings);
  assert.equal(file.length % 4, 0);
  assert.deepEqual(decodeMessages(file), strings);
  // a string grown: the others stay
  const grown = strings.slice();
  grown[1] = [...charsOf('A much longer string than before'), 0xffff];
  assert.deepEqual(decodeMessages(encodeMessages(grown)), grown);
  // an archive: the same files out as in, whatever their sizes
  const tmpl = buildNarc([new Uint8Array(1)], buildNarc([new Uint8Array(1)], (() => {
    const t = new Uint8Array(0x10 + 12 + 8 + 16 + 8 + 4);
    const dv = new DataView(t.buffer);
    t.set([0x4e, 0x41, 0x52, 0x43, 0xfe, 0xff, 0, 1], 0);
    dv.setUint16(0x0c, 0x10, true);
    dv.setUint32(0x10, 0x46415442, true); dv.setUint32(0x14, 20, true); dv.setUint32(0x18, 1, true);
    dv.setUint32(0x24, 0x464e5442, true); dv.setUint32(0x28, 16, true); dv.setUint32(0x2c, 4, true); dv.setUint16(0x30, 0, true); dv.setUint16(0x32, 1, true);
    dv.setUint32(0x34, 0x46494d47, true); dv.setUint32(0x38, 12, true);
    return t;
  })()));
  const files = [Uint8Array.from([1, 2, 3]), new Uint8Array(0), Uint8Array.from([9, 9, 9, 9, 9])];
  assert.deepEqual(parseNarc(buildNarc(files, tmpl)).map((f) => [...f]), files.map((f) => [...f]));
});

test('relocateFile puts a bigger file at the end of the game and points the file table at it', () => {
  // a game with the file system of two files and free space (0xFF) after its data
  const rom = new Uint8Array(0x4000).fill(0xff);
  const dv = new DataView(rom.buffer);
  rom.set([0x41, 0x42], 0); // title "AB"
  dv.setUint32(0x40, 0x600, true); dv.setUint32(0x44, 0x20, true); // FNT
  dv.setUint32(0x48, 0x700, true); dv.setUint32(0x4c, 0x10, true); // FAT: two files
  // FNT: root dir → file id 0; entry "a.bin", "b.bin"
  dv.setUint32(0x600, 0x8, true); dv.setUint16(0x604, 0, true); dv.setUint16(0x606, 1, true);
  rom.set([5, ...Array.from('a.bin', (c) => c.charCodeAt(0)), 5, ...Array.from('b.bin', (c) => c.charCodeAt(0)), 0], 0x608);
  dv.setUint32(0x700, 0x1000, true); dv.setUint32(0x704, 0x1004, true);
  dv.setUint32(0x708, 0x1004, true); dv.setUint32(0x70c, 0x1008, true);
  rom.set([1, 2, 3, 4, 5, 6, 7, 8], 0x1000);
  const big = Uint8Array.from({ length: 100 }, (_, i) => i);
  const at = relocateFile(rom, 'a.bin', big);
  assert.ok(at.start >= 0x1008 && at.start % 0x200 === 0);
  assert.deepEqual([...ndsFile(rom, 'a.bin')], [...big]);
  assert.deepEqual([...ndsFile(rom, 'b.bin')], [5, 6, 7, 8], 'the other file is where it was');
  assert.throws(() => relocateFile(rom, 'a.bin', new Uint8Array(0x10000)), /no room/);
});
