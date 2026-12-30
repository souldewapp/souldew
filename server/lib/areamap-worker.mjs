// Worker thread for server/lib/areamap.mjs: keeps the map tables of the game that is open (shared/areamap.mjs) and draws
// its maps. Message in: { id, key, source, what, zone, input } – `key` names the file (path, size, time), `source` as for
// the ROM data worker (romdata-worker.mjs); out: { id, result } or { id, error }. A picture comes back as a PNG.
import { parentPort } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { openAreaMap, mapList, doorsOf, mapState, regionMap, speciesCounts, drawMap, drawRegion, entrances, TOP } from '../../shared/areamap.mjs';
import { crc32 } from '../../shared/checksum.mjs';
import { loadFile } from './library.mjs';
import { preparePatchedRom } from './roms.mjs';

const u8 = (b) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
let open = { key: null, tables: null };

function tablesOf(key, source) {
  if (open.key === key) return open.tables;
  open = { key: null, tables: null };
  const rom = source.lib ? u8(loadFile(source.lib.id, source.lib.config))
    : u8(readFileSync(source.patched ? preparePatchedRom(source.patched.romId, source.patched.patchId, () => {}, source.patched.config).path : source.file));
  open = { key, tables: openAreaMap(rom) };
  return open.tables;
}

/** RGBA pixels as a PNG. */
export function png({ w, h, rgba }) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  const src = Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength);
  for (let y = 0; y < h; y++) src.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  const chunk = (type, data) => {
    const b = Buffer.alloc(12 + data.length);
    b.writeUInt32BE(data.length, 0);
    b.write(type, 4, 'latin1');
    data.copy(b, 8);
    b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)) >>> 0, 8 + data.length);
    return b;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}

/** The answer to one question about the game `t` (null: no maps for this game). */
export function answer(t, { what, zone, input }) {
  if (!t) return null;
  if (what === 'index') return { names: t.names, maps: mapList(t).map((m) => ({ ...m, doors: doorsOf(t, m.id) })), species: speciesCounts(t), region: regionMap(t), top: TOP };
  if (what === 'state') {
    const seeds = (input.seeds || []).flatMap((s) => (Number.isInteger(s.x) ? [s] : entrances(t, s.zone)));
    return mapState(t, { ...input, seeds });
  }
  if (what === 'region') return png(drawRegion(t));
  if (what === 'picture') {
    const p = drawMap(t, zone);
    return p && png(p);
  }
  return null;
}

parentPort?.on('message', ({ id, key, source, ...ask }) => {
  try {
    parentPort.postMessage({ id, result: answer(tablesOf(key, source), ask) });
  } catch (e) {
    parentPort.postMessage({ id, error: String(e?.message || e) });
  }
});
