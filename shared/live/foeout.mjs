/**
 * Which of a trainer's Pokémon is out where the battle's own data doesn't say it (a 3DS battle in Sun/Moon and Ultra
 * Sun/Ultra Moon, a Gen 6 battle whose "turn sent out" doesn't single one out, a DS battle whose BattleMon isn't found).
 *
 * Not "the first one still standing": a trainer doesn't send its Pokémon in party order – the AI picks the next one
 * (Ultra Moon, Hau after the first trial: Pikachu came after Popplio, the panel showed Noibat – reported on Discord). So:
 * the lead at the start (trainers send their first Pokémon first), then the one that shows it is out – it took a hit
 * (its HP dropped) or used a move (its PP dropped, where known). Once the one out is down, the one sent after it also
 * shows by `sig` – something of its own that changes as it comes in (a 3DS battler's block gets its "turn sent out"
 * written; a Pokémon on the bench doesn't change): one standing Pokémon of the bench whose `sig` changed, its HP the
 * same. (Only then: a bench block that changed while the one out still stands is no switch for sure.) The one out stays
 * on the panel (at 0 HP) until the next one shows – unless only one is left standing: that one is next for sure. The
 * same as the DS readers do with the battle's own data (shared/live/parse.mjs foeOutDS, gen5Foe).
 *
 * `foes`: [{ id, hp, pp?, sig? }] in party order – `id` stays the same for a Pokémon through the battle (a PID, a
 * battle slot); `battle`: what tells this battle from the next (a new one starts anew); `state`: kept across polls –
 * `prop` names where. → the index into `foes`.
 */
export function foeOut(foes, battle, state, prop = 'foeOut') {
  if (!foes.length) return -1;
  const standing = (f) => f.hp > 0;
  let st = state[prop];
  if (!st || st.battle !== battle) {
    const lead = foes.find(standing) || foes[0];
    st = state[prop] = { battle, out: lead.id, hp: {}, pp: {}, sig: {} };
  }
  const hit = [];
  const sent = [];
  for (const f of foes) {
    const id = f.id;
    if (st.hp[id] !== undefined && f.hp < st.hp[id]) hit.push(f);
    else if (f.pp != null && st.pp[id] != null && f.pp < st.pp[id]) hit.push(f);
    else if (f.sig !== undefined && st.sig[id] !== undefined && f.sig !== st.sig[id] && standing(f) && f.hp === st.hp[id]) sent.push(f);
    st.hp[id] = f.hp;
    if (f.pp != null) st.pp[id] = f.pp;
    if (f.sig !== undefined) st.sig[id] = f.sig;
  }
  const others = (list) => list.filter((f) => f.id !== st.out);
  const now = foes.find((f) => f.id === st.out);
  // took a hit or used a move: out (two at once – a double battle – keep the one followed if it is one of them)
  const acted = others(hit);
  if (acted.length && !hit.some((f) => f.id === st.out)) st.out = acted[0].id;
  else if (!acted.length && now && !standing(now)) {
    // the one out is down: sent in after it – one Pokémon of the bench changed (more than one at once says nothing)
    const fresh = others(sent);
    if (fresh.length === 1) st.out = fresh[0].id;
  }
  let i = foes.findIndex((f) => f.id === st.out);
  if (i < 0) i = Math.max(0, foes.findIndex(standing));
  if (!standing(foes[i])) {
    const up = foes.map((f, k) => k).filter((k) => standing(foes[k]));
    if (up.length === 1) i = up[0];
  }
  st.out = foes[i].id;
  return i;
}

/** A quick fingerprint of some bytes (FNV-1a) – whether a battler's block changed since the last poll. */
export function bytesSig(b, from = 0, to = b.length) {
  let h = 0x811c9dc5;
  for (let i = from; i < to; i++) h = Math.imul(h ^ b[i], 0x01000193);
  return h >>> 0;
}
