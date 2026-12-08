// 3.3.1, 3DS: "auto" retries Vulkan after an update (#97, #98 – an NVIDIA card stuck on the slow Software renderer since
// 3.0.1's crash).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const TMP = mkdtempSync(join(tmpdir(), 'sls-ctr331-'));
test.after(() => rmSync(TMP, { recursive: true, force: true }));
process.env.SLS_DATA_DIR = join(TMP, 'data');
process.env.SLS_TOOLS_DIR = join(TMP, 'tools');
const { PLATFORM_DIR } = await import('../server/lib/ctr.mjs');
const { CONFIG_PATH } = await import('../server/lib/paths.mjs');
const { gpuKey, memoKey } = await import('../server/lib/ctrrenderer.mjs');
const { souldewVersion } = await import('../server/lib/liveruns.mjs');

// stand-in 3DS tools (empty files: no host really runs)
const tools = join(TMP, 'tools', 'ctr', PLATFORM_DIR);
mkdirSync(tools, { recursive: true });
for (const f of ['ctrhost', 'ctrhost.exe', 'azahar_libretro.dylib', 'azahar_libretro.dll', 'azahar_libretro.so', 'libMoltenVK.dylib', 'vulkan-1.dll', 'libvulkan.so.1']) writeFileSync(join(tools, f), '');

async function withServer(fn) {
  const { startServer } = await import('../server/app.mjs');
  const { server, url } = await startServer({ port: 0, background: false });
  const get = (path) => fetch(`${url}${path}`, { headers: { 'x-soullink': '1' } }).then((r) => r.json());
  try {
    await fn({ get });
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test('#97/#98: a step down remembered by an older souldew no longer counts – the next 3DS game tries Vulkan; one remembered for this build does', async () => {
  const card = gpuKey({ vendor: '10de', device: '2484', driver: '581.57' });
  // this build: the app version and the stand-in core (no stamp, 0 bytes)
  const build = `${souldewVersion()}/${createHash('sha1').update('|0').digest('hex').slice(0, 8)}`;
  mkdirSync(join(TMP, 'data'), { recursive: true });
  writeFileSync(CONFIG_PATH, JSON.stringify({ ctrLastGpu: card, ctrRendererMemo: { [card]: 'software' } }));
  await withServer(async ({ get }) => {
    assert.equal((await get('/api/status')).ctr.renderer, 'vulkan');
  });
  writeFileSync(CONFIG_PATH, JSON.stringify({ ctrLastGpu: card, ctrRendererMemo: { [card]: 'software', [memoKey(card, build)]: 'software' } }));
  await withServer(async ({ get }) => {
    assert.equal((await get('/api/status')).ctr.renderer, 'software');
  });
  writeFileSync(CONFIG_PATH, '{}');
});
