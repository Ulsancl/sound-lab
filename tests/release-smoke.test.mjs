import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { getCurrentFuseWire, FuseV1Options } from '@electron/fuses';
import { chromium } from 'playwright';
import { root } from '../scripts/build-web.mjs';
import { artifactDirectory, stagingDirectory } from '../scripts/safe-files.mjs';
import { verifySignatures } from '../scripts/verify-release.mjs';
import { powershellPath, powershellArgs } from '../desktop/windows-powershell.cjs';

const version = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')).version;
const release = path.join(root, 'release', 'windows');
const executable = process.argv[2] ?? path.join(release, 'win-unpacked', 'Sound Lab.exe');
const installer = path.join(release, `Sound-Lab-Setup-${version}.exe`);
assert.throws(() => verifySignatures([installer]), /valid timestamped Authenticode signature is required/);

const wire = await getCurrentFuseWire(executable);
// Fuse wire bytes are ASCII 0/1, reported as numeric values by getCurrentFuseWire.
for (const fuse of ['RunAsNode', 'EnableNodeOptionsEnvironmentVariable', 'EnableNodeCliInspectArguments', 'GrantFileProtocolExtraPrivileges']) {
  assert.equal(wire[FuseV1Options[fuse]], 48, fuse);
}
for (const fuse of ['EnableEmbeddedAsarIntegrityValidation', 'OnlyLoadAppFromAsar']) {
  assert.equal(wire[FuseV1Options[fuse]], 49, fuse);
}

const profile = stagingDirectory(root);
const output = artifactDirectory(root, path.join(root, 'output/release-smoke'));
const child = spawn(executable, ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0'], {
  cwd: path.dirname(executable), env: { ...process.env, SOUND_LAB_DATA_DIR: profile },
  stdio: ['ignore', 'ignore', 'pipe'],
});
const lines = createInterface({ input: child.stderr });
const exit = new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
let browser;
try {
  const endpoint = await Promise.race([
    new Promise(resolve => lines.on('line', line => {
      const match = /^DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/\S+)$/.exec(line);
      if (match) resolve(match[1]);
    })),
    exit.then(code => { throw new Error(`App exited during startup: ${code}`); }),
    delay(45000, null, { ref: false }).then(() => { throw new Error('Timed out waiting for the app renderer'); }),
  ]);
  browser = await chromium.connectOverCDP(endpoint, { timeout: 15000 });
  const context = browser.contexts()[0];
  const page = context.pages()[0] ?? await context.waitForEvent('page', { timeout: 30000 });
  const errors = [], externalRequests = [];
  page.on('pageerror', error => errors.push(error.message));
  context.on('request', request => {
    if (/^https?:/.test(request.url())) externalRequests.push(request.url());
  });
  page.setDefaultTimeout(45000);
  await page.waitForURL('app://sound/', { waitUntil: 'commit' });
  await page.locator('#scene[data-model="AcousticBench"] canvas').waitFor();
  assert.ok((await page.locator('footer').innerText()).includes(`Sound Lab ${version}`));
  assert.equal(await page.evaluate(() => window.soundDesktop?.isDesktop && !window.soundLab), true);
  assert.ok((await fs.readFile(path.join(profile, 'desktop.log'), 'utf8')).includes(`Loaded ${version}`));

  await context.setOffline(true);
  assert.equal(await page.evaluate(() => navigator.onLine), false);
  const play = page.locator('#timeline-play'), seek = page.locator('#timeline-seek');
  await page.locator('#timeline-reset').click();
  await page.locator('#timeline-speed').selectOption('2');
  await play.click();
  await page.waitForFunction(() => document.querySelector('#timeline-seek').valueAsNumber >= 1);
  await play.click();
  const start = Number(await seek.getAttribute('min')), end = Number(await seek.getAttribute('max'));
  assert.ok(end - start >= 1);
  const rewound = Math.round((start + end) * 50) / 100;
  await seek.fill(String(rewound));
  assert.equal(await page.locator('#timeline-time').textContent(), `${rewound.toFixed(2)} s`);
  assert.equal(await play.textContent(), '재생');
  await page.locator('#timeline').screenshot({ path: path.join(output, 'offline-timeline.png') });
  await play.click();
  await page.waitForFunction(previous => document.querySelector('#timeline-seek').valueAsNumber > previous + .25, rewound);
  await play.click();
  const resumed = Number(await seek.inputValue());
  assert.deepEqual(errors, []);
  assert.deepEqual(externalRequests, []);
  const close = spawnSync(powershellPath(), powershellArgs(`
    $ErrorActionPreference = 'Stop'
    $app = [Diagnostics.Process]::GetProcessById([int][Console]::In.ReadToEnd())
    for ($i = 0; $i -lt 40; $i++) {
        $app.Refresh()
        if ($app.CloseMainWindow()) { exit 0 }
        Start-Sleep -Milliseconds 100
    }
    throw 'Sound Lab main window did not open'
  `), { input: String(child.pid), encoding: 'utf8', windowsHide: true });
  assert.equal(close.status, 0, close.stderr);
  let exited;
  try { exited = await Promise.race([exit, delay(15000, 'timeout', { ref: false })]); }
  finally { if (exited === 'timeout') child.kill(); }
  assert.equal(exited, 0, 'Production executable must close normally');
  await fs.access(path.join(profile, 'window.json'));
  await fs.writeFile(path.join(output, 'result.json'), JSON.stringify({
    version, executable, model: 'AcousticBench', offline: true, playbackRate: 2,
    endSeconds: end, rewoundSeconds: rewound, resumedSeconds: resumed, errors, externalRequests, exitCode: exited,
  }, null, 2));
  console.log(`Sound Lab ${version}: production fuses, offline playback, seek, resume, native close and unsigned release gate passed.`);
} finally {
  if (child.exitCode === null && child.signalCode === null) child.kill();
  await exit.catch(() => {});
  lines.close();
  await browser?.close().catch(() => {});
  await fs.rm(profile, { recursive: true, force: true });
}
