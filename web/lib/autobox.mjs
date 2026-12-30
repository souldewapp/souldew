// Auto-box (shared/live/autobox.mjs): a Pokémon died – the player's own, or a partner's this one is linked to – so it goes
// into the PC. Here: who has to go, and when it is tried. Whether it happens is a rule of the run (`autoBox`, shared/rules.mjs: the host's, on by
// default); each app does it in its own player's game only.
import { boxMon, canAutoBox, onField } from '/shared/live/autobox.mjs';
import { encounter, slotsOf, isTogether, logLine, msg, rules } from './run.mjs';

/**
 * The player's Pokémon in the team (`keys`) whose group is dead: [{ area, key, species, nickname, by }] – `by`: whose
 * Pokémon fell, the player's own or a partner's.
 */
export function boxDue(doc, manifest, me, keys) {
  if (!doc || !manifest || isTogether(manifest) || slotsOf(manifest).length < 2 || doc.get('run:status', null)) return [];
  const team = new Set(keys);
  const out = [];
  for (const [area, p] of Object.entries(doc.scan('pair:'))) {
    if (p?.state !== 'dead' || !p.by || !slotsOf(manifest).includes(p.by)) continue;
    const e = encounter(doc, area, me);
    if (e?.outcome === 'caught' && e.key && team.has(e.key)) out.push({ area, key: e.key, species: e.species, nickname: e.nickname || null, by: p.by });
  }
  return out;
}

const RETRY_MS = 1500;
const SETTLE_MS = 1500; // the field has to be free this long: a battle's last screen, a map change that isn't over

/** One per game session: tick() after every live read. */
export class AutoBoxer {
  constructor() {
    this.busy = false;
    this.next = 0;
    this.freeSince = 0;
    this.told = new Set(); // what the player was told once ("last:<key>", "full:<key>")
  }

  /**
   * o: { doc, manifest, me, keys (the team's), entry, state, io (boxMon's), linked, paused, now }
   * → null, { boxed: due, box, slot } or { why: 'last' | 'full', due } – the last two once per Pokémon.
   */
  async tick(o) {
    const now = o.now ?? Date.now();
    if (this.busy || o.linked || o.paused || !canAutoBox(o.entry) || !o.doc || !o.manifest || rules(o.doc, o.manifest).autoBox === false) return null;
    const [due] = boxDue(o.doc, o.manifest, o.me, o.keys);
    if (!due) return null;
    if (!onField(o.entry, o.io.read)) {
      this.freeSince = 0;
      return null;
    }
    this.freeSince ||= now;
    if (now - this.freeSince < SETTLE_MS || now < this.next) return null;
    this.busy = true;
    try {
      const r = await boxMon(o.entry, o.io, o.state, due.key);
      if (r.ok) {
        delete o.state.box5; // (the reader keeps the PC for a moment: the Pokémon would look gone until then)
        logLine(o.doc, o.manifest, { type: 'box', slot: o.me, area: due.area, species: due.species,
          msg: due.by === o.me
            ? msg('feed.autoBoxOwn', '{area}: {name} died and went into the PC', { area: { area: due.area }, name: due.nickname || { species: due.species } })
            : msg('feed.autoBox', '{area}: {name} went into the PC – its partner died', { area: { area: due.area }, name: due.nickname || { species: due.species } }) });
        return { boxed: due, box: r.box, slot: r.slot };
      }
      const id = `${r.why}:${due.key}`;
      if ((r.why === 'last' || r.why === 'full') && !this.told.has(id)) {
        this.told.add(id);
        return { why: r.why, due };
      }
      return r.why === 'busy' || r.why === 'last' || r.why === 'full' ? null : { failed: r.why, due };
    } finally {
      this.busy = false;
      this.next = Date.now() + RETRY_MS;
    }
  }
}
