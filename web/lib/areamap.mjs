// The area map's data in the page (web/views/areamap.mjs shows it): what the live loop reads from the running game
// (shared/live/mapstate.mjs) is kept here – and on this computer, so the map also opens while the game is closed –, and
// the server draws the maps and works out how far the player gets (GET/POST /api/rom/areamap, shared/areamap.mjs).
import { PICTURES } from '/shared/mappictures.mjs';
import { useState, useEffect } from '/vendor/htm-preact.mjs';
import { api } from './api.mjs';
import { readMapState, readMapSpot, canFollowMap } from '/shared/live/mapstate.mjs';
import { areaForPlace, encounter } from './run.mjs';
import { CHUNK, TILE } from '/shared/areamap.mjs';
import { unpackState } from '/shared/world.mjs';
import { DS_FAMILIES, DS_TILE } from '/shared/worldds.mjs';

const STORE = (key) => `sl-areamap-${key}`;
const SAVE_MS = 4000;
const listeners = new Set();
let live = null; // the game followed right now: { key, src, zone, x, z, y, flags, work, hms, seeds: { zone: [x, z] }, seen, on }
let saveTimer = null;
let steady = null; // the zone of the last read: a place counts once two reads in a row say so (a door in between has both)

const b64 = (u8) => {
  let s = '';
  for (const x of u8) s += String.fromCharCode(x);
  return btoa(s);
};

function load(key) {
  try {
    const v = JSON.parse(localStorage.getItem(STORE(key)) || 'null');
    return v && typeof v === 'object' && typeof v.src === 'string' ? { seeds: {}, seen: {}, hms: {}, ...v, key, on: false } : null;
  } catch {
    return null;
  }
}
function save() {
  if (!live) return;
  const { on: _on, key, ...v } = live; // eslint-disable-line no-unused-vars
  try {
    localStorage.setItem(STORE(key), JSON.stringify(v));
  } catch {
    // storage full or blocked: the map starts over with the next game session
  }
}
const tell = () => listeners.forEach((f) => f());

/** The key a game's map state is kept under: the run and the player's seat, or the library game. */
export const mapKeyOf = (target, me) => (target?.runId ? `run-${target.runId}-${me}` : target?.key || null);

/** What was last known of a game's map (live while it runs). */
export const mapStateOf = (key) => (key && live?.key === key ? live : key ? load(key) : null);

/**
 * After every live read of the running game. o: { target, me, entry, read, state, keys (the team's), fight (the battle
 * going on), here, doc (the run's, or null) }
 */
export function feedMap({ target, me, entry, read, state, keys, fight, here, doc }) {
  const key = mapKeyOf(target, me);
  if (!key || !canFollowMap(entry)) return;
  if (live?.key !== key) {
    save();
    live = { seeds: {}, seen: {}, ...(load(key) || {}), key, src: target.rom, on: true };
  }
  live.on = true;
  live.src = target.rom;
  noteWild({ fight, here, me, doc });
  const now = fight ? null : readMapState(entry, read, state, keys);
  if (!now) return;
  const flags = b64(now.flags);
  const work = b64(now.work);
  const moved = live.zone !== now.zone || live.x !== now.x || live.z !== now.z;
  const same = !moved && live.flags === flags && live.work === work && JSON.stringify(live.hms) === JSON.stringify(now.hms);
  if (steady === now.zone) live.seeds[now.zone] = now.x === null ? live.seeds[now.zone] || [] : [now.x, now.z];
  steady = now.zone;
  if (same) return;
  if (live.zone !== now.zone || now.x === null) live.at = null;
  Object.assign(live, { zone: now.zone, x: now.x, z: now.z, y: now.y, flags, work, hms: now.hms });
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, SAVE_MS);
  tell();
}

/** Between two of those reads, ten times a second: the steps on the map feedMap() found, so that it moves along smoothly. */
export function stepMap({ target, me, entry, read }) {
  if (!live?.flags || live.key !== mapKeyOf(target, me)) return;
  const now = readMapSpot(entry, read);
  if (!now || now.zone !== live.zone || (live.at?.[0] === now.at[0] && live.at[1] === now.at[1])) return;
  if (live.x !== now.x || live.z !== now.z) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, SAVE_MS);
  }
  Object.assign(live, { x: now.x, z: now.z, y: now.y, at: now.at });
  tell();
}

/** The game was closed: what is known of it stays. */
export function mapGameClosed() {
  if (!live) return;
  save();
  live = null;
  steady = null;
  tell();
}

// ---- the partners on the map ----------------------------------------------------------------------------------------
// Where they walk comes with Shared World's messages (web/lib/sharedworld.mjs) – listened to for as long as the run is
// open, whether a game runs here or not. In a battle or a menu a partner says "hidden": they stay where they stood.

const MATE_GONE_MS = 8000; // (a word comes every second, through the relay every two)
const mates = new Map(); // slot → { slot, zone, x, z (tiles), y (world units), at }
let offMates = null;

/** A partner's message: true when the map looks different now. `now`: ms, any clock. */
export function mateMessage(msg, now) {
  const slot = msg?.from;
  if (msg?.t === 'bye') return mates.delete(slot);
  const st = msg?.t === 'p' ? unpackState(msg.w) : null;
  const old = mates.get(slot);
  if (!st || typeof slot !== 'string') return false;
  if (st.fam !== DS_FAMILIES.b2w2) return mates.delete(slot); // (another game: its places are not on this map)
  if (st.hidden) {
    if (old) old.at = now;
    return false;
  }
  const next = { slot, zone: st.map, x: Math.floor(st.x / DS_TILE), z: Math.floor(st.y / DS_TILE), y: st.h ?? 0, at: now };
  mates.set(slot, next);
  return !old || old.zone !== next.zone || old.x !== next.x || old.z !== next.z;
}

/** Partners not heard of for a while leave the map: true when one did. */
export function matesGone(now) {
  let any = false;
  for (const [slot, m] of mates) if (now - m.at > MATE_GONE_MS) any = mates.delete(slot);
  return any;
}

/**
 * Where on the map `m` somebody in `zone` is: in a house or a cave behind one of its doors (rooms behind rooms as well)
 * → that door, else null.
 */
export function doorTo(maps, m, zone) {
  const by = new Map(maps.map((x) => [x.id, x]));
  const seen = new Set([m.id]);
  let rooms = (m.doors || []).map((door) => [door, door.to]);
  while (rooms.length) {
    const next = [];
    for (const [door, id] of rooms) {
      const room = by.get(id);
      if (seen.has(id) || !room || room.outside) continue;
      if (id === zone) return door;
      seen.add(id);
      for (const d of room.doors || []) next.push([door, d.to]);
    }
    rooms = next;
  }
  return null;
}

/**
 * What the maps indoors of a place are called: Map id → { kind, n?, room? } – `n` counts the buildings of a kind when the
 * place has several, `room` the maps behind the same front door (floors, back rooms) when there are more.
 */
export function structuresOf(maps, name) {
  const mine = maps.filter((m) => m.name === name && !m.outside).sort((a, b) => a.id - b.id);
  const by = new Map(mine.map((m) => [m.id, m]));
  const front = (m) => (m.doors || []).some((d) => !by.has(d.to));
  const seen = new Set();
  const houses = [];
  for (const m of [...mine.filter(front), ...mine]) {
    if (seen.has(m.id)) continue;
    const rooms = [m];
    seen.add(m.id);
    // (a cave's parts count on their own: "area 3", whatever leads there)
    if (m.kind !== 'area') for (const r of rooms) for (const d of r.doors || []) {
      const next = by.get(d.to);
      if (!next || next.kind === 'area' || seen.has(d.to)) continue;
      seen.add(d.to);
      rooms.push(next);
    }
    houses.push(rooms);
  }
  houses.sort((a, b) => a[0].id - b[0].id);
  const out = new Map();
  for (const rooms of houses) {
    const { kind } = rooms[0];
    const same = houses.filter((h) => h[0].kind === kind);
    rooms.forEach((r, i) => out.set(r.id, { kind, ...(same.length > 1 && { n: same.indexOf(rooms) + 1 }), ...(rooms.length > 1 && { room: i + 1 }) }));
  }
  return out;
}

export const matesNow = () => [...mates.values()].sort((a, b) => (a.slot < b.slot ? -1 : 1));

/** For the open run's link (app.mjs); null: no run open. */
export function attachMates(link) {
  offMates?.();
  offMates = null;
  if (mates.size) {
    mates.clear();
    tell();
  }
  if (!link?.onWorld) return;
  const off = link.onWorld((m) => mateMessage(m, performance.now()) && tell());
  const timer = setInterval(() => matesGone(performance.now()) && tell(), 2000);
  offMates = () => {
    off();
    clearInterval(timer);
  };
}

// ---- wild Pokémon met ------------------------------------------------------------------------------------------------
// Kept in the run (`wild:<seat>:<place>` → { species: [lowest, highest level] }) – with it on every computer the run is
// opened on –, for a library game with the rest of its map state. Only what the player has met: never the game's list.

function noteWild({ fight, here, me, doc }) {
  const foe = fight?.kind === 'wild' ? fight.enemy : null;
  if (!foe?.species || here?.gen !== 5 || !Number.isInteger(here.id) || here.link) return;
  const at = doc ? doc.get(`wild:${me}:${here.id}`, null) || {} : live.seen[here.id] || {};
  const next = withMet(at, foe.species, foe.level);
  if (next === at) return;
  if (doc) doc.set(`wild:${me}:${here.id}`, next);
  else {
    live.seen[here.id] = next;
    save();
  }
  tell();
}

/** `met` with a Pokémon of `level` added – the same object when nothing is new. */
export function withMet(met, species, level) {
  const l = Number.isInteger(level) && level > 0 && level <= 100 ? level : null;
  const old = met[species];
  if (old && (l === null || (l >= old[0] && l <= old[1]))) return met;
  return { ...met, [species]: !old ? (l === null ? [0, 0] : [l, l]) : old[0] ? [Math.min(old[0], l), Math.max(old[1], l)] : [l, l] };
}

/** The Pokémon met at a place: [{ species, from, to (levels, 0: unknown) }] – the run's encounter there included. */
export function metAt({ doc, manifest, me, place, name, state }) {
  let met = (doc ? doc.get(`wild:${me}:${place}`, null) : state?.seen?.[place]) || {};
  const e = doc ? encounterAt({ doc, manifest, me, place, name }) : null;
  if (e?.species && (e.outcome === 'missed' || (e.metLocation ?? place) === place) && !met[e.species]) met = { ...met, [e.species]: [0, 0] };
  return Object.entries(met).map(([species, r]) => ({ species: Number(species), from: r?.[0] || 0, to: r?.[1] || 0 })).filter((m) => m.species > 0).sort((a, b) => a.species - b.species);
}

/** This player's encounter at a place, or null while it is open. */
export function encounterAt({ doc, manifest, me, place, name }) {
  const area = areaForPlace(doc, manifest, 5, { gen: 5, id: place, name });
  return area ? encounter(doc, area, me) : null;
}

// ---- hooks -------------------------------------------------------------------------------------------------------------

/** What is known of the game `key`, again after every change. */
export function useMapState(key) {
  const [, force] = useState(0);
  useEffect(() => {
    const f = () => force((n) => n + 1);
    listeners.add(f);
    return () => listeners.delete(f);
  }, []);
  const [stored, setStored] = useState(null);
  useEffect(() => setStored(key ? load(key) : null), [key, live?.key === key]);
  return live?.key === key ? live : stored;
}

/** The partners of the open run on the map, again after every step of theirs. */
export function useMates() {
  const [, force] = useState(0);
  useEffect(() => {
    const f = () => force((n) => n + 1);
    listeners.add(f);
    return () => listeners.delete(f);
  }, []);
  return matesNow();
}

/** The maps of the game at `src`: undefined while loading, null when there are none, { error }. */
export function useMapIndex(src) {
  const [r, setR] = useState({ src: null });
  useEffect(() => {
    if (!src) return undefined;
    let off = false;
    setR({ src });
    api.get(`/api/rom/areamap?src=${encodeURIComponent(src)}`).then((j) => !off && setR({ src, data: j?.data || null }), (e) => !off && setR({ src, data: { error: e.message } }));
    return () => {
      off = true;
    };
  }, [src]);
  return r.src === src ? r.data : undefined;
}

/** How far the player gets on every map (shared/areamap.mjs mapState) – asked again when something that counts changed. */
export function useReach(src, state) {
  const [maps, setMaps] = useState(null);
  const seeds = state ? Object.entries(state.seeds || {}).map(([zone, at]) => ({ zone: Number(zone), ...(at?.length ? { x: at[0], z: at[1] } : {}) })) : [];
  if (state && Number.isInteger(state.zone) && !seeds.some((s) => s.zone === state.zone)) seeds.push({ zone: state.zone, ...(state.x === null ? {} : { x: state.x, z: state.z }) });
  // (a step inside a map changes nothing: the zones been to, the flags, the variables and the HMs do)
  const stamp = state?.flags ? JSON.stringify([src, state.flags, state.work, state.hms, seeds.map((s) => s.zone)]) : '';
  useEffect(() => {
    if (!stamp || !src) {
      setMaps(null);
      return undefined;
    }
    let off = false;
    const timer = setTimeout(() => api.post('/api/rom/areamap', { src, seeds, flags: state.flags, work: state.work, hms: state.hms })
      .then((j) => !off && setMaps(j?.data?.maps || null), () => {}), 250);
    return () => {
      off = true;
      clearTimeout(timer);
    };
  }, [stamp]);
  return maps;
}

/** Where the player is on the maps shown: a map that only repeats another one (`part`, shared/areamap.mjs) counts as that one. */
export function shownSpot(state, maps) {
  const part = state && maps?.find((m) => m.id === state.zone)?.part;
  if (!part) return state;
  const to = maps.find((m) => m.id === part.id);
  if (!to) return state;
  // (its few steps can reach past the other map's edge: the dot stays on the edge)
  const on = (v, from, size) => Math.max(from, Math.min(from + size * CHUNK - 1, v));
  const known = Number.isInteger(state.x) && Number.isInteger(state.z);
  const moved = (x, z) => [on(x + part.x, to.x, to.w), on(z + part.z, to.z, to.h)];
  const [x, z] = known ? moved(state.x, state.z) : [];
  return { ...state, zone: part.id, ...(known ? { x, z } : {}), ...(state.at ? { at: moved(...state.at) } : {}) };
}

/**
 * Where a map of w × h (its first `top` rows are only room for what is tall) lies in a frame of bw × bh at zoom `k` while
 * it follows `at`: that spot in the middle, but the map stops at its own edge – and one smaller than the frame stands in
 * the middle of it. → [x, y]
 */
export function followView({ at, w, h, top = 0, k, bw, bh }) {
  const line = (p, from, to, room) => ((to - from) * k <= room ? (room - (from + to) * k) / 2 : Math.min(-from * k, Math.max(room - to * k, room / 2 - p * k)));
  return [line(at[0], 0, w, bw), line(at[1], Math.max(0, Math.min(top, at[1] - TILE)), h, bh)]; // (up on a cliff at the edge: still in sight)
}

export const pictureUrl = (src, zone) => `/api/rom/areamap/picture?v=${PICTURES}&zone=${zone}&src=${encodeURIComponent(src)}`;
