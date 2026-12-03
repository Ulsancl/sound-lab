import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { createServer, preview } from 'vite';
import { artifactDirectory } from '../scripts/safe-files.mjs';
import { pressureColor } from '../src/geometry.js';

const root = path.resolve(import.meta.dirname, '..');
const development = process.argv.includes('--dev');
const mode = development ? 'development' : 'production';
const address = { host: '127.0.0.1', port: 5247, strictPort: true };
const server = development
  ? await createServer({ root, server: { ...address, hmr: false } })
  : await preview({ root, preview: address });
if (development) await server.listen();
const output = artifactDirectory(root, path.join(root, 'output/timeline', mode));
let browser;

try {
  await mkdir(output, { recursive: true });
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1480, height: 1100 } });
  page.setDefaultTimeout(60_000);
  const errors = [];
  const remote = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (['http:', 'https:'].includes(url.protocol) && url.hostname !== address.host) remote.push(url.href);
  });
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const [asset] = await Promise.all([
    page.waitForResponse(response => response.request().resourceType() === 'fetch' && new URL(response.url()).pathname.endsWith('.glb')),
    page.goto('http://127.0.0.1:5247/', { waitUntil: 'commit' }),
  ]);
  assert.equal(asset.status(), 200);
  const body = await asset.body();
  assert.equal(body.toString('ascii', 0, 4), 'glTF');
  assert.equal(body.readUInt32LE(8), body.length);
  await page.locator('#scene[data-model="AcousticBench"] canvas').waitFor();
  await page.screenshot({ path: path.join(output, 'apparatus.png') });

  await page.locator('#boundary').selectOption('closed-open');
  await page.locator('[data-probe="50"]').click();
  await page.locator('#timeline-speed').selectOption('2');
  const { t, elapsed } = await page.evaluate(async () => {
    const button = document.querySelector('#timeline-play');
    const start = performance.now();
    button.click();
    await new Promise(resolve => setTimeout(resolve, 650));
    const elapsed = (performance.now() - start) / 1000;
    button.click();
    return { t: Number(document.querySelector('#timeline-seek').value), elapsed };
  });
  assert.ok(t >= 1.2 && Math.abs(t - elapsed * 2) < .20, `2× time ${t} vs wall ${elapsed}`);
  const seek = page.locator('#timeline-seek');
  const latest = await seek.getAttribute('max');
  const period = Number(await page.locator('#display-period').inputValue());
  // A slow render can advance past the first cycle before the pause takes effect.
  const cycleStart = Math.ceil(Number(await seek.getAttribute('min')) / period) * period;
  const quarterCycle = cycleStart + period / 4;
  const halfCycle = cycleStart + period / 2;
  assert.ok(halfCycle <= Number(latest));
  await seek.fill(String(quarterCycle));
  assert.equal(await page.locator('#timeline-time').textContent(), `${quarterCycle.toFixed(2)} s`);
  assert.match(await page.locator('#timeline-event').textContent(), /속도 피크/);
  assert.equal(await page.locator('#probe-pressure').textContent(), '0.000');
  assert.equal(await page.locator('#probe-velocity').textContent(), '0.707');
  assert.match(await page.locator('#time-velocity').textContent(), /\+0\.707/);
  const cursor = page.locator('.timeline-cursor');
  const dot = page.locator('.timeline-dot.trace-velocity');
  assert.equal(await dot.getAttribute('cx'), await cursor.getAttribute('x1'));
  assert.ok(Math.abs(Number(await dot.getAttribute('cy')) - (64 - 48 * Math.SQRT1_2)) < 1e-7);
  assert.equal(await seek.getAttribute('max'), latest);
  assert.equal(await page.locator('#timeline-play').textContent(), '재생');
  await seek.fill(String(halfCycle));
  assert.equal(await page.locator('#probe-pressure').textContent(), '-0.707');
  assert.match(await page.locator('#timeline-event').textContent(), /극값/);
  assert.match(await page.locator('.timeline-trace.trace-pressure').getAttribute('d'), /^M.+L/);
  if (development) {
    const debug = await page.evaluate(() => window.soundLab.sceneDebug());
    assert.equal(debug.apparatus, 'AcousticBench');
    assert.ok(Math.abs(debug.capFaceWorld[0] + .3) < 1e-6);
    assert.equal(debug.pressureSamples[64].color, pressureColor(-Math.SQRT1_2));
    assert.ok(Math.abs(debug.particlePositions.at(-1).world[0] - .306) < 1e-7);
    await seek.fill(String(quarterCycle));
    const later = await page.evaluate(() => window.soundLab.sceneDebug());
    assert.equal(later.pressureSamples[64].color, pressureColor(0));
    assert.ok(Math.abs(later.particlePositions.at(-1).world[0] - .3) < 1e-7);
    await page.locator('[data-probe="100"]').click();
    const moved = await page.evaluate(() => window.soundLab.sceneDebug());
    assert.ok(Math.abs(moved.probePostWorld[0] - .3) < 1e-6);
    assert.equal(await seek.isDisabled(), true);
    await page.locator('[data-probe="50"]').click();
    await page.evaluate(() => window.advanceTime(1500));
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#timeline').scrollIntoViewIfNeeded();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await page.screenshot({ path: path.join(output, 'timeline-mobile.png') });
  await page.locator('#timeline-reset').click();
  assert.equal(await seek.isDisabled(), true);
  assert.match(await page.locator('#timeline-time').textContent(), /^0\.00 s$/);
  assert.deepEqual(errors, []);
  assert.deepEqual(remote, []);
  console.log(`PASS ${mode}: Blender GLB, 2× time, timeline seek, peaks, reset, mobile and clean console`);
} finally {
  await browser?.close();
  if (development) await server.close();
  else await new Promise((resolve, reject) => server.httpServer.close(error => error ? reject(error) : resolve()));
}
