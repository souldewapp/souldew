// The area map's server half (web/views/areamap.mjs): the maps of the ROM being played, drawn from the ROM itself
// (shared/areamap.mjs). Reading and drawing run in a worker thread (areamap-worker.mjs) that ends after a few minutes
// without a question; pictures are kept in CACHE_DIR/areamap, a folder per ROM file (path, size, time) – made from the
// player's own game, on their computer, never shipped or sent anywhere.
import { statSync, existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { resolveId } from './library.mjs';
import { httpError } from './fsutil.mjs';
import { PICTURES } from '../../shared/mappictures.mjs';

const TIMEOUT_MS = 60000;
const IDLE_MS = 5 * 60000;
const KEEP_GAMES = 6; // folders of pictures kept (a few MB each); the least recently made go first

let worker = null;
let seq = 0;
let idle = null;
const jobs = new Map(); // id → { w, resolve, reject, timer }

function getWorker() {
  clearTimeout(idle);
  idle = setTimeout(() => {
    if (jobs.size) return;
    worker?.terminate().catch(() => {});
    worker = null;
  }, IDLE_MS);
  idle.unref?.();
  if (worker) return worker;
  const w = new Worker(new URL('./areamap-worker.mjs', import.meta.url), { resourceLimits: { maxOldGenerationSizeMb: 1024 } });
  const settle = (id, fn) => {
    const j = jobs.get(id);
    if (!j) return;
    clearTimeout(j.timer);
    jobs.delete(id);
    fn(j);
  };
  w.on('message', ({ id, result, error }) => settle(id, (j) => (error ? j.reject(new Error(error)) : j.resolve(result))));
  const gone = (err) => {
    if (worker === w) worker = null;
    for (const [id, j] of [...jobs]) if (j.w === w) settle(id, (x) => x.reject(err));
  };
  w.on('error', gone);
  w.on('exit', (code) => gone(new Error(`area map worker ended (${code})`)));
  w.unref();
  return (worker = w);
}

function run(msg) {
  return new Promise((resolve, reject) => {
    const w = getWorker();
    const id = ++seq;
    const timer = setTimeout(() => {
      jobs.delete(id);
      reject(new Error('area map took too long'));
      if (worker === w) worker = null;
      w.terminate().catch(() => {});
    }, TIMEOUT_MS);
    jobs.set(id, { w, resolve, reject, timer });
    w.postMessage({ ...msg, id });
  });
}

/** The file behind a source (server/app.mjs romSource) as one string: another one after every change of the file. */
function keyOf(source) {
  const one = (romId, config) => {
    const { abs, entry } = resolveId(romId, config);
    const st = statSync(abs);
    return `${abs}::${entry || ''}|${st.size}|${st.mtimeMs}`;
  };
  if (source.lib) return one(source.lib.id, source.lib.config);
  if (source.patched) return `patched|${one(source.patched.romId, source.patched.config)}|${one(source.patched.patchId, source.patched.config)}`;
  const st = statSync(source.file);
  return `${source.file}|${st.size}|${st.mtimeMs}`;
}

function sweep(dir, keep) {
  try {
    const old = readdirSync(dir).filter((n) => /^[a-f0-9]{40}$/.test(n) && n !== keep).map((n) => ({ n, at: statSync(join(dir, n)).mtimeMs })).sort((a, b) => b.at - a.at);
    for (const { n } of old.slice(KEEP_GAMES - 1)) rmSync(join(dir, n), { recursive: true, force: true });
  } catch {
    // a cache that can't be tidied up is only bigger
  }
}

/** Asks the worker: what 'index' | 'state' → an object (null: no maps for this game), 'region' | 'picture' → a PNG. */
export async function areaMapFor(source, ask, { cacheDir }) {
  let key;
  try {
    key = keyOf(source);
  } catch {
    throw httpError(404, 'Game file not found', 'romNotFound');
  }
  const picture = ask.what === 'region' || ask.what === 'picture';
  const hash = createHash('sha1').update(`${PICTURES}|${key}`).digest('hex');
  const file = picture && cacheDir ? join(cacheDir, 'areamap', hash, `${ask.what === 'region' ? 'region' : ask.zone}.png`) : null;
  if (file && existsSync(file)) return readFileSync(file);
  let result;
  try {
    result = await run({ key, source, ...ask });
  } catch (e) {
    console.error('[areamap]', e?.message || e);
    throw httpError(500, 'The map couldn’t be read from this game', 'areaMapFailed');
  }
  if (!picture) return result;
  if (!result) throw httpError(404, 'No such map', 'areaMapFailed');
  const buf = Buffer.from(result.buffer, result.byteOffset, result.byteLength);
  if (file) {
    try {
      if (!existsSync(join(cacheDir, 'areamap', hash))) {
        mkdirSync(join(cacheDir, 'areamap', hash), { recursive: true });
        sweep(join(cacheDir, 'areamap'), hash);
      }
      writeFileSync(file, buf);
    } catch {
      // a read-only cache folder: drawn again the next time
    }
  }
  return buf;
}

const bytes = (v, max) => {
  if (typeof v !== 'string' || v.length > max * 2) return null;
  const b = Buffer.from(v, 'base64');
  return b.length <= max ? new Uint8Array(b) : null;
};
const int = (v, max) => Number.isInteger(v) && v >= 0 && v < max;

/** What the page sent about the player's progress, as shared/areamap.mjs mapState takes it – anything odd is left out. */
export function stateInput(body) {
  const seeds = (Array.isArray(body?.seeds) ? body.seeds : []).slice(0, 700)
    .filter((s) => int(s?.zone, 4096)).map((s) => (int(s.x, 4096) && int(s.z, 4096) ? { zone: s.zone, x: s.x, z: s.z } : { zone: s.zone }));
  const hms = Object.fromEntries(['cut', 'surf', 'strength', 'waterfall'].map((k) => [k, body?.hms?.[k] === true]));
  return { seeds, hms, flags: bytes(body?.flags, 1024), work: bytes(body?.work, 2048) };
}
