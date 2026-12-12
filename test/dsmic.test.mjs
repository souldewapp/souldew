// The DS microphone (Discord: stuck in Platinum's Underground trap, which wants the player to blow into the microphone –
// souldew sent no microphone input at all): Settings › Controls "Blow into the microphone" (web/lib/controls.mjs 'mic',
// DS only, B by default), sent by the fast player's page as L3 (web/lib/nativeplayer.mjs) – melonDS DS's microphone
// button, with its microphone input set to 'blow' while the button is held (server/lib/native.mjs); the souldew engine
// takes the same bit (native/link-host LINK_MIC) and feeds white noise. When the native part is built, a tiny DS program
// made here reads the touch screen controller's microphone channel the way games do and shows what the console hears.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';

const DATA = mkdtempSync(join(tmpdir(), 'sls-dsmic-'));
process.env.SLS_DATA_DIR = DATA;
const { BUTTONS, isJoypad, resolve, keyButtons, presetMap, padMap, assignPad, tableLayout } = await import('../web/lib/controls.mjs');
const { hostArgs, engineArgs, nativeTools, linkTool, NCMD } = await import('../server/lib/native.mjs');
const { PAD_MAP_IDS } = await import('../server/app.mjs');
const { command, splitMessages } = await import('../server/lib/ctr.mjs');
test.after(() => rmSync(DATA, { recursive: true, force: true }));

const QWERTY = tableLayout('qwerty');
const MIC_BIT = 1 << 14; // RETRO_DEVICE_ID_JOYPAD_L3

test('the microphone is a DS control of its own: B by default, no joypad button, no controller button unless picked', () => {
  const mic = BUTTONS.find((b) => b.id === 'mic');
  assert.deepEqual(mic.systems, ['nds']);
  assert.ok(!isJoypad(mic), 'not one of the 12 game buttons (EmulatorJS has no microphone)');
  for (const lay of ['qwerty', 'qwertz', 'azerty'].map(tableLayout)) {
    assert.equal(resolve(null, lay).mic.keyCode, 66, 'B on every layout');
    assert.equal(presetMap('wasd', lay).mic.code, 'KeyB');
    assert.ok(!Object.values(keyButtons(null, lay)).includes('mic'), 'the page reads its key itself');
  }
  // a player who put a game button on B keeps it – the microphone then has no key
  assert.equal(resolve({ ...presetMap('arrows', QWERTY), select: { keyCode: 66, key: 'b', code: 'KeyB' } }, QWERTY).mic, null);
  assert.equal(padMap(null).mic, '');
  const r = assignPad(null, 'mic', 'LEFT_STICK');
  assert.equal(padMap(r.next).mic, 'LEFT_STICK');
  assert.ok(PAD_MAP_IDS.has('mic'), 'the server keeps the controller button');
  // every id a controller map can hold fits through the server's check
  assert.ok(Object.keys(r.next.map).length <= PAD_MAP_IDS.size);
});

test('melonDS DS blows into the microphone while its microphone button (L3) is held – silence otherwise', () => {
  const args = hostArgs({ system: 'nds', core: 'c', rom: 'r', saveDir: 's', systemDir: 'y' });
  const opts = args.filter((x, i) => args[i - 1] === '--option');
  assert.ok(opts.includes('melonds_mic_input=blow'));
  assert.ok(opts.includes('melonds_mic_input_active=hold'));
  const page = readFileSync(new URL('../web/lib/nativeplayer.mjs', import.meta.url), 'utf8');
  assert.match(page, /const MIC_BIT = 1 << 14;/);
  assert.match(page, /SYSTEM === 'nds' && \(inp\.micKey \|\| inp\.micPad \|\| inp\.micTest\) \? MIC_BIT : 0/);
  const session = readFileSync(new URL('../native/link-host/session.c', import.meta.url), 'utf8');
  assert.match(session, /if \(r >> 14 & 1\) k \|= LINK_MIC;/);
});

// ---- the real hosts -----------------------------------------------------------------------------------------------------
// A DS program of its own (no game data): the ARM9 waits forever; the ARM7 asks the touch screen controller for its AUX
// channel (the microphone) over SPI again and again – SPICNT 0x8A00 (touch screen, chip select held), control byte 0xE4
// (channel 6, 12 bits), two more bytes for the result – and keeps the last 2048 samples at 0x02200000 (u16), the number
// of reads at 0x02201000. ARM code, assembled once (clang --target=armv4t-none-eabi):
//   ldr r0,=0x040001C0; mov r1,#0x02200000; ldr r7,=0x02201000; mov r4,#0; mov r8,#0
//   loop: mov r2,#0x8A00; strh r2,[r0]; mov r3,#0xE4; strb r3,[r0,#2]; (wait while SPICNT bit 7)
//         mov r3,#0; strb r3,[r0,#2]; (wait); ldrb r5,[r0,#2]; mov r2,#0x8200; strh r2,[r0]; strb r3,[r0,#2]; (wait)
//         ldrb r6,[r0,#2]; r5 = r5 << 5 | r6 >> 3; strh r5,[r1,r4]; r4 = (r4 + 2) & 0xFFF; str ++r8,[r7]; (64 loops); b loop
const ARM7 = [0xe59f0090, 0xe3a01622, 0xe59f708c, 0xe3a04000, 0xe3a08000, 0xe3a02c8a, 0xe1c020b0, 0xe3a030e4, 0xe5c03002, 0xe1d020b0,
  0xe3120080, 0x1afffffc, 0xe3a03000, 0xe5c03002, 0xe1d020b0, 0xe3120080, 0x1afffffc, 0xe5d05002, 0xe3a02c82, 0xe1c020b0, 0xe3a03000,
  0xe5c03002, 0xe1d020b0, 0xe3120080, 0x1afffffc, 0xe5d06002, 0xe1a05285, 0xe18551a6, 0xe18150b4, 0xe2844002, 0xe59f2020, 0xe0044002,
  0xe2888001, 0xe5878000, 0xe3a09040, 0xe2599001, 0x1afffffd, 0xeaffffde, 0x040001c0, 0x02201000, 0x00000fff];
function micProbeRom() {
  const rom = Buffer.alloc(0x2000);
  rom.write('MICPROBE', 0, 'latin1');
  rom.write('####', 0x0c, 'latin1'); // (homebrew)
  const put = (o, v) => rom.writeUInt32LE(v >>> 0, o);
  put(0x20, 0x200), put(0x24, 0x02000000), put(0x28, 0x02000000), put(0x2c, 4); // ARM9: b .
  put(0x30, 0x400), put(0x34, 0x037f8000), put(0x38, 0x037f8000), put(0x3c, ARM7.length * 4);
  put(0x80, rom.length), put(0x84, 0x4000);
  put(0x200, 0xeafffffe);
  ARM7.forEach((w, i) => put(0x400 + i * 4, w));
  rom[0x15c] = 0x56, rom[0x15d] = 0xcf; // (the logo's CRC – what the engine looks for in a DS cartridge)
  let crc = 0xffff;
  for (let i = 0; i < 0x15e; i++) {
    crc ^= rom[i];
    for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
  }
  rom.writeUInt16LE(crc, 0x15e);
  return rom;
}

const hosts = [];
test.afterEach(() => hosts.splice(0).forEach((p) => p.exitCode === null && p.signalCode === null && p.kill('SIGKILL')));

function start(exe, args) {
  const p = spawn(exe, args, { stdio: ['pipe', 'pipe', 'pipe'] });
  hosts.push(p);
  const h = { p, events: [], logs: [], linput: [], wire: [], mem: Buffer.alloc(0x400000), waiters: [], exit: new Promise((res) => p.on('close', res)) };
  let buf = Buffer.alloc(0);
  p.stderr.on('data', () => {});
  p.stdout.on('data', (c) => {
    buf = Buffer.concat([buf, c]);
    const { messages, rest } = splitMessages(buf);
    buf = Buffer.from(rest);
    for (const m of messages) {
      if (m.type === 7) h.events.push(JSON.parse(m.payload.toString()));
      if (m.type === 6) h.logs.push(m.payload.toString());
      if (m.type === 12) h.linput.push(Buffer.from(m.payload)); // (LINPUT: this seat's buttons for the peers)
      if (m.type === 8) {
        let o = 4;
        for (let i = 0, n = m.payload.readUInt32LE(0); i < n; i++) {
          const addr = m.payload.readUInt32LE(o);
          const len = m.payload.readUInt32LE(o + 4);
          m.payload.copy(h.mem, addr - 0x02000000, o + 8, o + 8 + len);
          o += 8 + len;
        }
      }
    }
    for (const w of h.waiters.splice(0)) if (!w()) h.waiters.push(w);
  });
  h.until = (cond, ms = 15000) => new Promise((res, rej) => {
    if (cond()) return res();
    const t = setTimeout(() => rej(new Error(`timeout: ${cond}`)), ms);
    h.waiters.push(() => (cond() ? (clearTimeout(t), res(), true) : false));
  });
  h.input = (bits) => {
    const b = Buffer.alloc(17);
    b.writeUInt32LE(bits >>> 0, 0);
    p.stdin.write(command(NCMD.INPUT, b));
  };
  h.reads = () => h.mem.readUInt32LE(0x201000);
  // what the console heard lately: the samples written since `from` reads (the ring holds the last 2048)
  h.heard = () => new Set(Array.from({ length: 2048 }, (_, i) => h.mem.readUInt16LE(0x200000 + i * 2)));
  return h;
}

/** Silence, then the microphone key held, then let go: what the console's microphone gave each time. */
async function blowAndListen(h) {
  await h.until(() => h.events.some((e) => e.event === 'loaded'));
  h.input(0);
  const phase = async () => {
    const from = h.reads();
    await h.until(() => h.reads() > from + 4096); // (the whole ring written anew)
    return h.heard();
  };
  const quiet = await phase();
  h.input(MIC_BIT);
  await phase(); // (the microphone's buffer still holds what came before)
  const blowing = await phase();
  h.input(0);
  await phase();
  const after = await phase();
  h.p.stdin.write(command(NCMD.QUIT, Buffer.alloc(0)));
  await h.exit;
  return { quiet, blowing, after };
}

const tools = nativeTools();
test('the fast player (retrohost + melonDS DS): the console hears blowing while L3 is held', { skip: !tools.cores?.nds && 'the fast player\'s DS core isn\'t built (npm run native)' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sls-dsmic-host-'));
  try {
    const rom = join(dir, 'micprobe.nds');
    writeFileSync(rom, micProbeRom());
    const h = start(tools.host, hostArgs({ system: 'nds', core: tools.cores.nds, rom, saveDir: dir, systemDir: dir }));
    const { quiet, blowing, after } = await blowAndListen(h);
    assert.deepEqual([...quiet], [0x800], 'silence: the middle of the 12-bit range');
    assert.ok(blowing.size > 3 && Math.min(...blowing) < 0x400 && Math.max(...blowing) > 0xc00, `blowing: ${[...blowing].slice(0, 12)}`);
    assert.deepEqual([...after], [0x800], 'let go: silence again');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const engine = linkTool();
const engineMic = engine && readFileSync(engine).includes('blows into the microphone');
test('the souldew engine: the same – white noise while the microphone bit is held', { skip: !engineMic && 'an engine without the microphone (npm run native)' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sls-dsmic-engine-'));
  try {
    const rom = join(dir, 'micprobe.nds');
    writeFileSync(rom, micProbeRom());
    const h = start(engine, engineArgs({ system: 'nds', rom }));
    const { quiet, blowing, after } = await blowAndListen(h);
    assert.deepEqual([...quiet], [0x800]);
    assert.ok(blowing.size > 100 && Math.min(...blowing) < 0x400 && Math.max(...blowing) > 0xc00, `noise: ${blowing.size} values`);
    assert.deepEqual([...after], [0x800]);
    assert.ok(h.logs.some((l) => /seat 0 blows into the microphone/.test(l)), 'logged once the game heard it');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A link session (the souldew engine as every peer's link host: input-delay lockstep, each computer runs every seat's
// console, only the buttons travel – LINPUT out, RINPUT in). An engine before 3.3.3 ignores bit 13: a blow it never
// sees would make the consoles on its computer differ. So in a net session the bit only goes out with --mic (the pages
// give it only when every seat has DS_MIC_CAP – test/link.test.mjs); without it the blow is dropped before the wire.
const LINK_MIC = 1 << 13;
const engineGate = engine && readFileSync(engine).includes('[--mic]');
test('the souldew engine, linked: without --mic a held microphone key never reaches the wire or any console – the session is the one an engine without the microphone plays; with --mic it goes through, the same on both peers', { skip: !engineGate && 'an engine without the microphone gate (npm run native)' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sls-dsmic-link-'));
  try {
    const rom = join(dir, 'micprobe.nds');
    writeFileSync(rom, micProbeRom());
    const seats = ['--rom', rom, '--sram', '-', '--state', '-', '--rom', rom, '--sram', '-', '--state', '-'];
    /** Two peers, seat 0 holding L3 (or nothing) from the start; their hashes at frame 360, seat 0's buttons on the wire. */
    const session = async ({ mic, blow }) => {
      const args = (local) => [...seats, '--local', String(local), '--net', '--delay', '4', '--rtc', '1763200000000', '--ram', '0x2000000:0x400000', ...(mic ? ['--mic'] : [])];
      const A = start(engine, args(0));
      const B = start(engine, args(1));
      // the peers relay each other's buttons, as the pages do (LINPUT → RINPUT)
      const relay = (from, to) => from.p.stdout.on('data', () => {
        for (const b of from.linput.splice(0)) {
          from.wire.push(b);
          to.p.stdin.write(command(21, b));
        }
      });
      relay(A, B), relay(B, A);
      await A.until(() => A.events.some((e) => e.event === 'loaded'));
      await B.until(() => B.events.some((e) => e.event === 'loaded'));
      if (blow) A.input(MIC_BIT);
      const hashAt = (h, f) => h.events.find((e) => e.event === 'hash' && e.frame === f)?.hash;
      await A.until(() => hashAt(A, 360) && hashAt(B, 360), 30000);
      const sent = A.wire.flatMap((b) => Array.from({ length: (b.length - 8) / 4 }, (_, i) => b.readUInt32LE(8 + i * 4)));
      const heard = A.heard();
      for (const h of [A, B]) h.p.stdin.write(command(NCMD.QUIT, Buffer.alloc(0)));
      await Promise.all([A.exit, B.exit]);
      return { a: hashAt(A, 360), b: hashAt(B, 360), sent, heard };
    };
    const quiet = await session({ mic: false, blow: false });
    const off = await session({ mic: false, blow: true });
    const on = await session({ mic: true, blow: true });
    for (const r of [quiet, off, on]) assert.equal(r.a, r.b, 'both peers: the same consoles');
    // without --mic: not on the wire – the peers get exactly what an engine without the microphone sends – and no
    // console heard anything: the same session as nobody pressing anything
    assert.ok(off.sent.length > 300 && off.sent.every((k) => !(k & LINK_MIC)), 'no microphone bit on the wire');
    assert.equal(off.a, quiet.a, 'the same consoles as without the key');
    assert.deepEqual([...off.heard], [0x800]);
    // with --mic: on the wire, seat 0's console hears it on both peers (their hashes above), and the session differs
    assert.ok(on.sent.some((k) => k & LINK_MIC), 'the microphone bit on the wire');
    assert.ok(on.heard.size > 100, `seat 0 hears noise (${on.heard.size} values)`);
    assert.notEqual(on.a, quiet.a);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
