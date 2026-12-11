// A randomized Play together (3.4 – shared/playtogether.mjs › save model): the host's settings, each seat's own seed,
// and a save of its own instead of the library game's. What's checked: the host's build (no library save, no shiny, no
// intro save – the seeds and settings kept), a friend joining with another game of the same generation (the host's
// very world with the host's release and one seed for everyone, else a world of its own) and with a game of another
// generation (the options it lacks left out for its build only), a partner's seat built for a link session (any game,
// the run's own game untouched), the run pack older apps refuse, and the join rules (a game that can't be randomized
// can't join – never built unrandomized).
// The randomizer is a stand-in here (deterministic: the base ROM plus its seed), as in test/pair-rando.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DATA = mkdtempSync(join(tmpdir(), 'sls-together-rando-'));
process.env.SLS_DATA_DIR = DATA;
process.env.SLS_ACCOUNTS_URL = 'http://127.0.0.1:9';
const { buildRun, runPack, writeManifest, readManifest, checkPack } = await import('../server/lib/build.mjs');
const { partnerBuildRequest, cleanSeatBase, ownSeat } = await import('../server/lib/linkroms.mjs');
const { defaultSavePath, librarySavePath } = await import('../server/app.mjs');
const { applyIntroSave } = await import('../server/lib/introsave.mjs');
const { crc32Hex } = await import('../shared/checksum.mjs');
const { packFormatOf, packFormatState, packMinVersion, PACK_FORMATS, PACK_FORMAT_TOGETHER, PACK_FORMAT_TOGETHER_RANDO } = await import('../shared/runpack.mjs');
const { PACK_FORMATS: CODE_FORMATS } = await import('../web/lib/invitecode.mjs');
const { togetherWorld, joinRandoBlock } = await import('../shared/playtogether.mjs');
const { DEFAULT_VALUES } = await import('../shared/randomizer-options.mjs');
test.after(() => rmSync(DATA, { recursive: true, force: true }));

/** A minimal GBA ROM: header title + game code, the rest filler (distinct per title). */
function fakeGba(title, code, fill) {
  const b = Buffer.alloc(0x10000, fill);
  b.fill(0, 0xa0, 0xc0);
  b.write(title, 0xa0, 'ascii');
  b.write(code, 0xac, 'ascii');
  b.write('01', 0xb0, 'ascii');
  b[0xb2] = 0x96;
  return b;
}
/** A minimal Game Boy ROM with the Nintendo logo's start and a title. */
function fakeGb(title) {
  const b = Buffer.alloc(0x8000, 0);
  Buffer.from([0xce, 0xed, 0x66, 0x66, 0xcc, 0x0d, 0x00, 0x0b]).copy(b, 0x104);
  b.write(title, 0x134, 'ascii');
  for (let i = 0x150; i < b.length; i++) b[i] = (i * 13) & 0xff;
  return b;
}
const LIB = join(DATA, 'Library');
mkdirSync(LIB, { recursive: true });
const EMERALD = join(LIB, 'Emerald.gba');
const SAPPHIRE = join(LIB, 'Sapphire.gba');
const RED = join(LIB, 'Red.gb');
writeFileSync(EMERALD, fakeGba('POKEMON EMER', 'BPEE', 0x31));
writeFileSync(SAPPHIRE, fakeGba('POKEMON SAPP', 'AXPE', 0x42));
writeFileSync(RED, fakeGb('POKEMON RED'));
const EMERALD_CRC = crc32Hex(new Uint8Array(readFileSync(EMERALD)));
const SAPPHIRE_CRC = crc32Hex(new Uint8Array(readFileSync(SAPPHIRE)));

/** The randomizer stand-in: the game as it is, its seed written at the end; a spoiler log and data file per player. */
const fakeBridge = (calls = []) => async (args) => {
  const [, rom, out, props, seed, log, data] = args;
  calls.push({ rom, seed, props: readFileSync(props, 'utf8') });
  const bytes = Buffer.from(readFileSync(rom));
  bytes.write(`SEED${seed}`.padEnd(24, '.'), bytes.length - 24, 'ascii');
  writeFileSync(out, bytes);
  writeFileSync(log, `spoiler for seed ${seed}`);
  writeFileSync(data, JSON.stringify({ seed, pokemon: [], starters: [] }));
  return { warnings: [], settingsString: 'SETTINGS' };
};
const PLAYERS = { p1: { name: 'Sam' }, p2: { name: 'Tim' } };
const SEEDS = { p1: '1111', p2: '2222' };
// a Gen 3+ option (extra Pokémon for bosses) – a Gen 1 game doesn't have it
const VALUES = { wildPokemonMod: 'RANDOM', additionalBossTrainerPokemon: 2 };
const rootOf = (id) => id;
const runFile = (id, name) => join(DATA, 'runs', id, name);

/** What the join view sends (views/playtogether.mjs TogetherJoinStep), on "the friend's computer" (its own run id). */
async function joinWith(host, id, romId, gameId, slot = 'p2', calls = []) {
  const pack = runPack(host);
  writeManifest({ ...host, ...checkPack(pack), id, imported: true, outputs: {}, expectedOutputs: pack.outputs, game: pack.game, base: pack.base, randomizer: pack.randomizer });
  const imported = readManifest(id);
  return buildRun({ identity: { id, room: imported.room, secret: imported.secret }, mode: 'together', romId, randomize: true, values: pack.randomizer.values,
    seeds: pack.randomizer.seeds, sharedSeed: pack.randomizer.sharedSeed, players: imported.players, name: imported.name, buildFor: [slot], gameId, config: {} },
  () => {}, () => {}, { bridge: fakeBridge(calls) });
}

test('the host: a randomized Play together keeps its settings and seeds, and plays a save of its own', async () => {
  const calls = [];
  const m = await buildRun({ mode: 'together', romId: EMERALD, randomize: true, values: VALUES, seeds: SEEDS, sharedSeed: false, players: PLAYERS, buildFor: ['p1'], host: 'p1',
    gameId: 'pokemon-emerald', gameTitle: 'Emerald', shiny: { rate: 100 }, introSave: true, introSlot: 'p1', config: {} }, () => {}, () => {}, { bridge: fakeBridge(calls) });
  assert.deepEqual(calls.map((c) => c.seed), ['1111'], 'only this computer’s seat, with its seed');
  assert.match(calls[0].props, /additionalBossTrainerPokemon=2/, 'a Gen 3 game takes the option');
  assert.equal(m.randomizer.enabled, true);
  assert.deepEqual(m.randomizer.seeds, SEEDS, 'every seat’s seed goes into the invite');
  assert.deepEqual(m.randomizer.values, VALUES);
  assert.equal(m.shiny, null, 'still never shiny-patched');
  assert.equal(m.outputs.p1.library, undefined, 'not tied to the library game');
  assert.match(m.outputs.p1.rom, /Randomized/);
  assert.notEqual(readFileSync(runFile(m.id, m.outputs.p1.rom)).equals(readFileSync(EMERALD)), true, 'another game than the library’s');
  // its save is the run's own, next to its ROM – never the library game's
  const sav = defaultSavePath(m, 'p1');
  assert.equal(sav, runFile(m.id, m.outputs.p1.rom.replace(/\.gba$/, '.sav')));
  assert.notEqual(sav, librarySavePath(EMERALD));
  assert.equal(applyIntroSave(m.id, 'p1', { savePath: defaultSavePath }), null, 'still no intro save');
  // older apps (3.0–3.3) would build it unrandomized: a format they refuse, naming the version that can
  const pack = runPack(m);
  assert.deepEqual([pack.format, pack.minVersion], [PACK_FORMAT_TOGETHER_RANDO, '3.4.0']);
  assert.equal(packFormatState(pack), 'ok');
  const OLD = PACK_FORMATS.filter((f) => f !== PACK_FORMAT_TOGETHER_RANDO);
  assert.ok(!OLD.includes(pack.format) && /@7$/.test(pack.format), 'a 3.3 app answers "newer"');
  assert.equal(packMinVersion(pack), '3.4.0');
  assert.deepEqual(CODE_FORMATS, PACK_FORMATS, 'the code invite reads it too');
  // an unrandomized Play together keeps the format 3.0 reads
  assert.equal(packFormatOf({ ...m, randomizer: { enabled: false } }).format, PACK_FORMAT_TOGETHER);
});

test('an older page that sends nothing about the randomizer builds the game as it is, on the library save', async () => {
  const m = await buildRun({ mode: 'together', romId: EMERALD, players: PLAYERS, buildFor: ['p1'], host: 'p1', gameId: 'pokemon-emerald', values: VALUES, seeds: SEEDS, config: {} },
    () => {}, () => {}, { bridge: () => { throw new Error('the randomizer must not run'); } });
  assert.equal(m.randomizer.enabled, false);
  assert.deepEqual([m.randomizer.values, m.randomizer.seeds], [{}, {}]);
  assert.equal(m.outputs.p1.library, EMERALD);
  assert.equal(defaultSavePath(m, 'p1'), librarySavePath(EMERALD));
});

test('joining: the same game and one seed gives the host’s very world; another game a world of its own', async () => {
  const hostCalls = [];
  const host = await buildRun({ mode: 'together', romId: EMERALD, randomize: true, values: VALUES, seeds: { p1: '7777', p2: '7777' }, sharedSeed: true, players: PLAYERS,
    buildFor: ['p1'], host: 'p1', gameId: 'pokemon-emerald', config: {} }, () => {}, () => {}, { bridge: fakeBridge(hostCalls) });
  assert.equal(togetherWorld(host, EMERALD_CRC), 'same');
  assert.equal(togetherWorld(host, SAPPHIRE_CRC), 'own');
  assert.equal(togetherWorld({ ...host, randomizer: { enabled: false } }, EMERALD_CRC), null);

  const same = await joinWith(host, 'c0ffee01', EMERALD, 'pokemon-emerald');
  assert.deepEqual(Object.keys(same.outputs), ['p2'], 'only the friend’s own seat');
  assert.equal(same.outputs.p2.sha1, host.outputs.p1.sha1, 'the host’s release and seed: the very same game');
  assert.equal(same.outputs.p2.library, undefined);
  assert.equal(same.hostBase, undefined, 'no host base in Play together – everybody plays their own game');

  const own = await joinWith(host, 'c0ffee02', SAPPHIRE, 'pokemon-sapphire');
  assert.equal(own.game.id, 'pokemon-sapphire', 'the run is the friend’s own game (live tracking, Shared World)');
  assert.notEqual(own.outputs.p2.sha1, host.outputs.p1.sha1, 'another game: a world of its own');
  assert.equal(own.outputs.p2.expectedSha1, null, 'another game than the host’s is no mismatch');
  assert.equal(defaultSavePath(own, 'p2'), runFile(own.id, own.outputs.p2.rom.replace(/\.gba$/, '.sav')), 'a save of its own');
});

test('joining with a game of another generation: the options it lacks are left out for its build only', async () => {
  const host = await buildRun({ mode: 'together', romId: EMERALD, randomize: true, values: VALUES, seeds: SEEDS, sharedSeed: false, players: PLAYERS,
    buildFor: ['p1'], host: 'p1', gameId: 'pokemon-emerald', config: {} }, () => {}, () => {}, { bridge: fakeBridge() });
  const calls = [];
  const red = await joinWith(host, 'c0ffee03', RED, 'pokemon-red', 'p2', calls);
  assert.equal(calls[0].seed, '2222', 'the friend’s seat seed');
  assert.match(calls[0].props, new RegExp(`additionalBossTrainerPokemon=${DEFAULT_VALUES.additionalBossTrainerPokemon ?? 0}\\n`), 'Gen 1 has no extra boss Pokémon');
  assert.match(calls[0].props, /wildPokemonMod=RANDOM/, 'the rest is the host’s');
  assert.deepEqual(red.randomizer.values, VALUES, 'the run keeps the host’s settings – every computer works the seat out the same way');
});

test('a link session: a partner’s randomized seat is built here from their own game; the run stays this one’s', async () => {
  const host = await buildRun({ mode: 'together', romId: EMERALD, randomize: true, values: VALUES, seeds: SEEDS, sharedSeed: false, players: PLAYERS,
    buildFor: ['p1'], host: 'p1', gameId: 'pokemon-emerald', config: {} }, () => {}, () => {}, { bridge: fakeBridge() });
  const friend = await joinWith(host, 'c0ffee04', SAPPHIRE, 'pokemon-sapphire');
  // the friend's computer announces what its seat is built from: any game of a Play together is taken
  const seat = ownSeat(friend, 'p2', runFile);
  assert.deepEqual(seat.base, { game: 'pokemon-sapphire', crc: SAPPHIRE_CRC });
  assert.equal(seat.crc, null, 'a randomized game isn’t in anybody’s library');
  const base = cleanSeatBase(host, seat.base, rootOf);
  assert.deepEqual(base, { game: 'pokemon-sapphire', crc: SAPPHIRE_CRC });
  assert.equal(cleanSeatBase({ ...host, mode: 'soullink' }, seat.base, rootOf), null, 'a SoulLink still takes only its game or the pair’s other title');
  // the host builds Tim's seat from their own copy of Sapphire
  const lib = [{ id: EMERALD, crc: EMERALD_CRC, gameId: 'pokemon-emerald', system: 'gba' }, { id: SAPPHIRE, crc: SAPPHIRE_CRC, gameId: 'pokemon-sapphire', system: 'gba' }];
  const body = partnerBuildRequest(host, 'p2', { roms: lib, patches: [] }, { seatBase: base, rootOf, titleOf: () => 'Sapphire' });
  assert.equal(body.romId, SAPPHIRE);
  assert.equal(body.randomize, true);
  const after = await buildRun({ ...body, identity: { id: host.id, room: host.room, secret: host.secret }, config: {} }, () => {}, () => {}, { bridge: fakeBridge() });
  assert.equal(after.outputs.p2.sha1, friend.outputs.p2.sha1, 'Tim’s game here is byte for byte his');
  assert.equal(after.outputs.p1.sha1, host.outputs.p1.sha1, 'the host’s own game untouched');
  assert.equal(after.game.id, 'pokemon-emerald', 'the run here is still Emerald');
  assert.equal(after.outputs.p2.library, undefined, 'a partner’s seat never takes a library save');
  assert.ok(existsSync(runFile(after.id, after.outputs.p1.rom)));
});

test('who can join a randomized Play together: a game the randomizer takes – the reason otherwise', () => {
  const run = { mode: 'together', randomizer: { enabled: true, values: { startersMod: 'COMPLETELY_RANDOM' } } };
  assert.equal(joinRandoBlock({ mode: 'together', randomizer: { enabled: false } }, null), null, 'not randomized: anything linkable');
  assert.equal(joinRandoBlock(run, null), 'checking');
  assert.equal(joinRandoBlock(run, { info: { pokemonCount: 386 } }), null);
  assert.equal(joinRandoBlock(run, { info: { unsupported: true, missingTool: 'java' } }), 'unsupported');
  assert.equal(joinRandoBlock(run, { failed: true, info: { unsupported: true } }), 'unsupported');
  assert.equal(joinRandoBlock(run, { info: { pokemonCount: 386 } }, { hackNoUpr: true }), 'unsupported', 'a hack the randomizer doesn’t know');
  // a hack with its own intro: the host's random starters would be written into it (#43)
  assert.equal(joinRandoBlock(run, { info: { pokemonCount: 386, startersSupported: false } }), 'locked');
  assert.equal(joinRandoBlock({ ...run, randomizer: { enabled: true, values: {} } }, { info: { pokemonCount: 386, startersSupported: false } }), null, 'starters left as they are: fine');
});
