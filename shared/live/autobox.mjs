// Auto-box: a dead Pokémon – fallen itself, or linked to a partner's that fell – goes into the PC by itself (the switch is
// in the run's rules, `autoBox`; who has to go: web/lib/autobox.mjs). This is the part that
// changes the game's memory, and it does what the PC does: the Pokémon's 136 stored bytes into the first empty box slot,
// the team moved up, the count one less.
//
// Only where all of it was checked in the running game – White 2 (US/Europe cart), 30 Dec 2026, in the fast player: the
// save data in RAM is the .sav's image, the team menu shows the smaller team, the game saves it with valid checksums and
// loads it again. A game gets into GAMES only after the same check.
//
// `busy`: a pointer the field sets while anything but walking goes on – 0 on foot and standing still; set from the moment
// a wild battle flashes up until the player stands on the field again, in the X menu, the team, the bag, a story scene
// and while walking through a door. The write is only made while it is 0, and it is read again right before each step.
import { decryptPK4, encryptPK4 } from '../gen4save.mjs';
import { inBattleFlag } from './parse.mjs';

const GAMES = {
  white2_us: { busy: 0x0223b2d8 },
};
const PARTY = 0x18e00; // the party block in the save data: u32 6, u32 count, six Pokémon of 220 bytes
const TRAINER = 0x19414; // TID, SID
const BOXES = 0x400;
const MON = 220;
const STORED = 136;

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const same = (a, b) => !!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]);

/** Can souldew put a Pokémon into this game's PC? (entry: shared/data/addresses.json) */
export const canAutoBox = (entry) => !!GAMES[entry?.id];

/** A Pokémon's key as live tracking writes it (parse.mjs), its HP and whether it is an egg – null when it isn't one. */
function monOf(raw) {
  const { data: d, checksumOk } = decryptPK4(raw);
  if (!checksumOk || !u16(d, 0x08)) return null;
  return { key: `${u32(d, 0).toString(16).padStart(8, '0')}-${u16(d, 0x0c)}-${u16(d, 0x0e)}`, hp: u16(d, 0x8e), egg: !!(u32(d, 0x38) & 0x40000000) };
}

/** An empty box slot: zeros, or a Pokémon of species 0 with a valid checksum (what the game leaves behind). */
function emptySlot(raw) {
  if (raw.every((x) => x === 0)) return true;
  const { data, checksumOk } = decryptPK4(raw);
  return checksumOk && !u16(data, 0x08);
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Does the player stand on the field with nothing going on? */
export function onField(entry, read) {
  const g = GAMES[entry?.id];
  const b = g && read(g.busy, 4);
  return !!b && u32(b, 0) === 0 && !inBattleFlag(entry, read);
}

/**
 * Puts the Pokémon `key` of the team into the first empty slot of the PC. io: { read(addr, len), write(addr, bytes) →
 * Promise<boolean>, fresh() → Promise<boolean> }; state: live tracking's (partyAddr – the party block it reads).
 * → { ok, box, slot } or { why }: 'unsupported', 'busy' (a battle, a menu, a scene – try again later), 'gone' (not in the
 * team), 'last' (nobody else could battle), 'full' (no empty slot), 'read' (the memory isn't what it should be), 'write'.
 */
export async function boxMon(entry, io, state, key, { settle = 60 } = {}) {
  if (!canAutoBox(entry)) return { why: 'unsupported' };
  const core = state?.partyAddr;
  if (!core) return { why: 'read' };
  const base = core - PARTY;
  const { read } = io;
  if (!onField(entry, read)) return { why: 'busy' };
  // (the page's copy of the memory is a few frames old: the whole of it once more, then a moment later the same again)
  if (!(await io.fresh()) || !onField(entry, read)) return { why: 'busy' };
  const size = 8 + 6 * MON;
  const team = read(core, size);
  const tr = read(base + TRAINER, 4);
  if (!team || !tr || u32(team, 0) !== 6) return { why: 'read' };
  const count = u32(team, 4);
  if (count < 1 || count > 6) return { why: 'read' };
  const mons = Array.from({ length: count }, (_, i) => monOf(team.subarray(8 + i * MON, 8 + (i + 1) * MON)));
  if (mons.some((m) => !m)) return { why: 'read' };
  // (the trainer behind the party is the one a Pokémon of the team belongs to: this is the save data, not a copy)
  if (!mons.some((m) => m.key.endsWith(`-${u16(tr, 0)}-${u16(tr, 2)}`))) return { why: 'read' };
  const at = mons.findIndex((m) => m.key === key);
  if (at < 0) return { why: 'gone' };
  if (mons.filter((m) => m.key === key).length > 1) return { why: 'read' }; // (a clone: which one is it?)
  if (!mons.some((m, i) => i !== at && !m.egg && m.hp > 0)) return { why: 'last' };
  let free = null;
  for (let box = 0; box < 24 && !free; box++) {
    const b = read(base + BOXES + box * 0x1000, 30 * STORED);
    if (!b) return { why: 'read' };
    for (let slot = 0; slot < 30 && !free; slot++) if (emptySlot(b.subarray(slot * STORED, (slot + 1) * STORED))) free = { box, slot, before: b.slice(slot * STORED, (slot + 1) * STORED) };
  }
  if (!free) return { why: 'full' };
  const addr = base + BOXES + free.box * 0x1000 + free.slot * STORED;
  const stored = team.slice(8 + at * MON, 8 + at * MON + STORED);
  // the team without it, the count in the same write: no frame sees one without the other
  const next = team.slice(4);
  next.copyWithin(4 + at * MON, 4 + (at + 1) * MON);
  next.set(encryptPK4(new Uint8Array(MON)), 4 + 5 * MON);
  next[0] = count - 1;
  await wait(settle);
  if (!(await io.fresh()) || !onField(entry, read) || !same(read(core, size), team)) return { why: 'busy' };
  // the PC first: should the second write fail, the Pokémon is there twice for a moment (and taken out again) – never gone
  if (!(await io.write(addr, stored))) return { why: 'write' };
  const undo = async (why) => {
    await io.write(addr, free.before);
    return { why };
  };
  if (!(await io.fresh()) || !same(read(addr, STORED), stored)) return undo('write');
  if (!onField(entry, read) || !same(read(core, size), team)) return undo('busy');
  if (!(await io.write(core + 4, next))) {
    // (refused – or done with its answer lost: what the memory holds decides)
    if (!(await io.fresh()) || !same(read(core + 4, next.length), next)) return undo('write');
  }
  return { ok: true, box: free.box, slot: free.slot };
}
