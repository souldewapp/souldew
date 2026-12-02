// Editing a Gen 5 DS game's message files and the NARC archives they live in – what a randomizer needs to change a
// text: decode the strings, put new ones in, build the file again (the same bytes where nothing changed), pack the
// archive again and put it in the ROM where there is room (an archive that grew doesn't fit its old place).

import { ndsHeader, listNdsFiles } from '../../shared/nds.mjs';

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const rotl3 = (k) => ((k << 3) | (k >> 13)) & 0xffff;
const rotr3 = (k) => ((k >> 3) | (k << 13)) & 0xffff;
const align4 = (n) => (n + 3) & ~3;

/** The key of string `i`'s first character (the game's own: 0x7C89, then 0x2983 more for every string). */
const keyOf = (i) => (0x7c89 + 0x2983 * i) & 0xffff;

/** A message file → its strings as arrays of 16-bit characters (control codes included: 0xF000 tags, 0xFFFE line break, 0xFFFF end). */
export function decodeMessages(buf) {
  if (u16(buf, 0) !== 1) throw new Error('not a one-section message file');
  const n = u16(buf, 2);
  const sec = u32(buf, 12);
  const out = [];
  for (let i = 0; i < n; i++) {
    const e = sec + 4 + i * 8;
    const off = sec + u32(buf, e);
    const len = u16(buf, e + 4);
    if (off + len * 2 > buf.length) throw new Error('a string outside the file');
    const cs = new Array(len);
    let key = u16(buf, off + (len - 1) * 2) ^ 0xffff;
    for (let j = len - 1; j >= 0; j--) {
      cs[j] = u16(buf, off + j * 2) ^ key;
      key = rotr3(key);
    }
    out.push(cs);
  }
  return out;
}

/** Strings (arrays of characters, each ending in 0xFFFF) → a message file. */
export function encodeMessages(strings) {
  const n = strings.length;
  let strBytes = 0;
  for (const s of strings) strBytes += s.length * 2;
  const secSize = align4(4 + n * 8 + strBytes);
  const out = new Uint8Array(0x10 + secSize);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, 1, true);
  dv.setUint16(2, n, true);
  dv.setUint32(4, secSize, true);
  dv.setUint32(12, 0x10, true);
  const sec = 0x10;
  dv.setUint32(sec, secSize, true);
  let pos = 4 + n * 8;
  strings.forEach((s, i) => {
    const e = sec + 4 + i * 8;
    dv.setUint32(e, pos, true);
    dv.setUint16(e + 4, s.length, true);
    let key = keyOf(i);
    for (let j = 0; j < s.length; j++) {
      dv.setUint16(sec + pos + j * 2, (s[j] ^ key) & 0xffff, true);
      key = rotl3(key);
    }
    pos += s.length * 2;
  });
  return out;
}

/** The text of a string's characters, for building one: a JS string → characters (no terminator). */
export const charsOf = (text) => Array.from(text, (c) => c.charCodeAt(0));

/**
 * An NARC archive of `files` (the BTNF block – names – is the template's: the game's archives have none of their own
 * worth keeping, only the "no names" stub). Files start on 4-byte boundaries, like the games' own.
 */
export function buildNarc(files, template) {
  let p = u16(template, 0x0c);
  let btnf = null;
  while (p + 8 <= template.length) {
    if (u32(template, p) === 0x464e5442) btnf = template.subarray(p, p + u32(template, p + 4)); // 'BTNF'
    const size = u32(template, p + 4);
    if (size < 8) break;
    p += size;
  }
  if (!btnf) throw new Error('no BTNF block');
  const count = files.length;
  const btafSize = 12 + count * 8;
  let dataSize = 0;
  const starts = [];
  for (const f of files) {
    dataSize = align4(dataSize);
    starts.push(dataSize);
    dataSize += f.length;
  }
  const gmifSize = 8 + align4(dataSize);
  const total = 0x10 + btafSize + btnf.length + gmifSize;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  out.set(template.subarray(0, 0x10));
  dv.setUint32(8, total, true);
  let o = 0x10;
  dv.setUint32(o, 0x46415442, true); // 'BTAF'
  dv.setUint32(o + 4, btafSize, true);
  dv.setUint32(o + 8, count, true);
  files.forEach((f, i) => {
    dv.setUint32(o + 12 + i * 8, starts[i], true);
    dv.setUint32(o + 16 + i * 8, starts[i] + f.length, true);
  });
  o += btafSize;
  out.set(btnf, o);
  o += btnf.length;
  dv.setUint32(o, 0x46494d47, true); // 'GMIF'
  dv.setUint32(o + 4, gmifSize, true);
  files.forEach((f, i) => out.set(f, o + 8 + starts[i]));
  return out;
}

/**
 * Puts a new copy of file `path` into the ROM image (in memory), in the free space at its end – the file allocation
 * table points at it from then on; the old copy stays where it was, unused. Throws when there's no room.
 */
export function relocateFile(rom, path, bytes) {
  const files = listNdsFiles(rom);
  const f = files.find((x) => x.path === path);
  if (!f) throw new Error(`no file ${path}`);
  let end = rom.length;
  while (end > 0 && rom[end - 1] === 0xff) end--;
  const start = (end + 0x1ff) & ~0x1ff;
  if (start + bytes.length > rom.length) throw new Error('no room in the game file for the changed text');
  rom.set(bytes, start);
  const fat = ndsHeader(rom).fat.offset + f.id * 8;
  const dv = new DataView(rom.buffer, rom.byteOffset, rom.length);
  dv.setUint32(fat, start, true);
  dv.setUint32(fat + 4, start + bytes.length, true);
  return { start, end: start + bytes.length };
}
