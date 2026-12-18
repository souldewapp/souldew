// A game that crashed inside the emulated console (ticket #112): the fast player's melonDS logs it when the DS's
// processor jumps where there is no code ("ARM9: prefetch abort (CF71021C)") or touches memory it may not ("data
// abort"). The game's own error handler then waits forever: the emulator keeps running – frames, sound, a steady 60 fps
// – but the picture stands still and no button does anything. Without this the player only saw "it froze".
// GameWatch puts the core's word together with the picture: a fault, then a picture that hasn't changed for a while
// although frames ran, is a crashed game – said once (web/lib/nativeplayer.mjs → the play view), kept for "Save
// diagnostics", and never saved as "where you left off" (reopening would come back to the frozen game).
// Pure: no DOM, testable on its own (test/gamecrash.test.mjs).

const FAULT = /\b(ARM[79]): (prefetch|data) abort \(([0-9A-Fa-f]{1,8})\)/;
const BAD_VECTOR = /EXCEPTION REGION NOT EXECUTABLE/;

/** The fault a core log line reports: { cpu: 'ARM9' | 'ARM7', kind: 'prefetch' | 'data' | 'vector', addr } – or null. */
export function coreFault(line) {
  const s = String(line || '');
  const m = s.match(FAULT);
  if (m) return { cpu: m[1], kind: m[2], addr: m[3].toUpperCase().padStart(8, '0') };
  return BAD_VECTOR.test(s) ? { cpu: 'ARM9', kind: 'vector', addr: null } : null;
}

/** A cheap fingerprint of a picture's pixels (every 7th 32-bit word – enough to see anything move). */
export function pictureHash(px) {
  if (!px?.length) return 0;
  const words = px.byteOffset % 4 === 0 ? new Uint32Array(px.buffer, px.byteOffset, px.length >> 2) : null;
  let h = 2166136261;
  if (words) for (let i = 0; i < words.length; i += 7) h = Math.imul(h ^ words[i], 16777619);
  else for (let i = 0; i < px.length; i += 29) h = Math.imul(h ^ px[i], 16777619);
  return h >>> 0;
}

export class GameWatch {
  /** stillMs / stillFrames: how long the picture must stand still after a fault (real time and emulated frames). */
  constructor({ stillMs = 4000, stillFrames = 120 } = {}) {
    Object.assign(this, { stillMs, stillFrames });
    this.inputs = 0;
    this.inputAt = null;
    this.reset();
  }

  /** A save state loaded, a restart, a new game: what crashed before is gone. */
  reset() {
    this.fault = null;
    this.told = false;
    this.hash = null;
    this.changedAt = null;
    this.changedFrame = null;
  }

  /** A core log line; true when it reported a fault (the first one is kept, the count goes up). */
  log(line, frame, now) {
    const f = coreFault(line);
    if (!f) return false;
    if (this.fault) this.fault.n++;
    else this.fault = { ...f, frame, at: now, n: 1 };
    return true;
  }

  /** A picture arrived (its pictureHash, the host's frame then). */
  picture(hash, frame, now) {
    if (hash === this.hash) return;
    this.hash = hash;
    this.changedAt = now;
    this.changedFrame = frame;
  }

  /** The player pressed or let go of something (sent to the host). */
  input(now) {
    this.inputs++;
    this.inputAt = now;
  }

  /**
   * The crash to tell, once: a fault, and since then a picture that stood still for stillMs while at least stillFrames
   * frames ran (a paused game isn't judged) – { cpu, kind, addr, frame, n, stillMs, stillFrames }; else null.
   */
  check({ now, frame, paused = false }) {
    if (this.told || !this.fault || paused || this.changedAt == null) return null;
    const stillMs = now - this.changedAt;
    const stillFrames = frame - Math.max(this.changedFrame, this.fault.frame);
    if (stillMs < this.stillMs || stillFrames < this.stillFrames) return null;
    this.told = true;
    const { cpu, kind, addr, frame: at, n } = this.fault;
    return { cpu, kind, addr, frame: at, n, stillMs: Math.round(stillMs), stillFrames: frame - this.changedFrame };
  }

  /** The game crashed and the picture stood still (check told it): its state must not be "where you left off". */
  crashed() {
    return this.told;
  }

  /** For "Save diagnostics": the fault, how long the picture stands still, the last input. */
  info(now, frame) {
    return {
      fault: this.fault ? { ...this.fault, agoMs: Math.round(now - this.fault.at) } : null,
      crashed: this.told,
      still: this.changedAt == null ? null : { ms: Math.round(now - this.changedAt), frames: frame - this.changedFrame },
      inputs: this.inputs,
      inputAgoMs: this.inputAt == null ? null : Math.round(now - this.inputAt),
    };
  }
}
