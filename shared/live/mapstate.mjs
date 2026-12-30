// What the area map (web/views/areamap.mjs, shared/areamap.mjs) reads from a running Black 2 / White 2: where the player
// stands, which event flags and variables are set (items picked up, story steps) and which Hidden Machines are in the bag.
// The save data in RAM is the .sav's image (parse.mjs readBadgesGen5); checked in White 2 (US/Europe) against nine saves.
import { EVENT, HMS } from '../areamap.mjs';

const PARTY = 0x18e00;
const TRAINER = 0x19400;
const TMS = 0x18400 + 0x624; // the bag's TM/HM pocket: 109 × { u16 item, u16 count }
// where the field keeps the player: u32 zone, then x, height and z in tiles (16.16) – White 2's US/Europe cart. Other carts
// have it elsewhere (Black 2: 0x40 lower as far as known, not tried): there the map knows the zone, not the spot in it.
const PLAYER = { white2_us: 0x0223b484 };

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

/** Can the area map follow this game? (entry: shared/data/addresses.json) */
export const canFollowMap = (entry) => /^(black2|white2)_/.test(entry?.id || '');

/**
 * Only where the player stands, cheap enough to ask many times a second: { zone, x, z (tiles), y (world units), at: [x, z]
 * with the way between two tiles } or null where this game's spot isn't known.
 */
export function readMapSpot(entry, read) {
  const p = PLAYER[entry?.id] ? read(PLAYER[entry.id], 16) : null;
  if (!p) return null;
  const [x, z] = [u32(p, 4) / 65536, u32(p, 12) / 65536];
  return { zone: u32(p, 0), x: Math.floor(x), z: Math.floor(z), y: (u32(p, 8) | 0) / 4096, at: [x - 0.5, z - 0.5] }; // (standing: the tile's middle)
}

/**
 * { zone, x, z, y (x/z in tiles, y in world units; null where only the zone is known), flags, work, hms } or null.
 * `state`: live tracking's (partyAddr, and the zone the place sign read last); `keys`: the team's Pokémon keys.
 */
export function readMapState(entry, read, state, keys = []) {
  const core = state?.partyAddr;
  const zone = state?.b2w2Last?.[0];
  if (!canFollowMap(entry) || !core || !Number.isInteger(zone)) return null;
  const base = core - PARTY;
  const tr = read(base + TRAINER + 0x14, 4);
  // (a copy of the party – a battle's – has no save data around it: the trainer has to be the team's)
  if (!tr || !keys.some((k) => String(k).endsWith(`-${u16(tr, 0)}-${u16(tr, 2)}`))) return null;
  const flags = read(base + EVENT.flags, EVENT.flagBytes);
  const work = read(base + EVENT.work, EVENT.vars * 2);
  const tms = read(base + TMS, 109 * 4);
  if (!flags || !work || !tms) return null;
  const have = new Set();
  for (let i = 0; i < 109; i++) if (u16(tms, i * 4 + 2)) have.add(u16(tms, i * 4));
  const hms = Object.fromEntries(Object.entries(HMS).map(([k, id]) => [k, have.has(id)]));
  const p = readMapSpot(entry, read);
  const at = p?.zone === zone ? { x: p.x, z: p.z, y: p.y } : { x: null, z: null, y: 0 };
  return { zone, ...at, flags, work, hms };
}
