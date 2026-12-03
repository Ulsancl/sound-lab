import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { powershellPath, powershellArgs } from '../desktop/windows-powershell.cjs';

const [version, executable] = process.argv.slice(2);
const output = path.resolve('output/upgrade-proof');
const projectFile = path.join(output, 'legacy-observation.sound.json');
const key = 'sound-lab-project-v1';
const fileCase = { length: .83, boundary: 'closed-open', mode: 3, probe: 37.5, phase: 90 };
const autosaveCase = { length: 1.07, boundary: 'open-open', mode: 2, probe: 68.4, phase: 270 };
const run = promisify(execFile);
const record = (name, data) => fs.writeFile(path.join(output, name + '.json'), JSON.stringify(data, null, 2));
const hash = data => createHash('sha256').update(data).digest('hex');
const details = { version, executable };
assert.ok(['1.1.1', '1.2.0'].includes(version) && path.isAbsolute(executable));
assert.equal(process.env.SOUND_LAB_DATA_DIR, undefined);

async function withInstalledApp(label, check) {
  const child = spawn(executable, ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0'], {
    cwd: path.dirname(executable), stdio: ['ignore', 'ignore', 'pipe'],
  });
  const lines = createInterface({ input: child.stderr });
  const exited = new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
  let browser, page;
  try {
    const endpoint = await Promise.race([
      new Promise(resolve => lines.on('line', line => {
        const m = /^DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/\S+)$/.exec(line);
        if (m) resolve(m[1]);
      })),
      exited.then(code => { throw Error('Exited during startup: ' + code); }),
      delay(50000, null, { ref: false }).then(() => { throw Error('Renderer startup timed out'); }),
    ]);
    browser = await chromium.connectOverCDP(endpoint, { timeout: 15000 });
    const context = browser.contexts()[0];
    page = context.pages()[0] ?? await context.waitForEvent('page', { timeout: 30000 });
    page.setDefaultTimeout(45000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForURL('app://sound/', { waitUntil: 'commit' });
    await page.locator(version === '1.1.1' ? '#scene canvas' : '#scene[data-model="AcousticBench"] canvas').waitFor();
    assert.equal(await page.evaluate(() => window.soundDesktop?.isDesktop), true);
    await check(page, context, child.pid);
    assert.deepEqual(errors, []);
    await run(powershellPath(), powershellArgs(`$p=Get-Process -Id ${child.pid} -ErrorAction Stop; if (!$p.CloseMainWindow()) { exit 1 }`), { windowsHide: true, timeout: 15000 });
    assert.equal(await Promise.race([exited, delay(20000, 'timeout', { ref: false })]), 0);
    console.log('PASS ' + label);
  } catch (error) {
    await page?.screenshot({ path: path.join(output, label + '-failure.png'), timeout: 3000 }).catch(() => {});
    throw error;
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited.catch(() => {});
    lines.close();
    await browser?.close().catch(() => {});
  }
}

async function setExperiment(page, values) {
  await page.locator('#length-number').fill(String(values.length));
  await page.locator('#length-number').press('Tab');
  await page.locator('#boundary').selectOption(values.boundary);
  await page.locator('#mode').selectOption(String(values.mode));
  await page.locator('#probe').fill(String(values.probe));
  await page.locator(`[data-phase="${values.phase}"]`).click();
}

async function readControls(page) {
  return page.evaluate(() => {
    const input = id => document.getElementById(id);
    return { length: input('length-number').valueAsNumber, boundary: input('boundary').value,
      mode: Number(input('mode').value), probe: input('probe').valueAsNumber, phase: input('phase').valueAsNumber,
      temperature: input('air-temperature')?.valueAsNumber ?? null, period: input('display-period')?.valueAsNumber ?? null };
  });
}

async function expectControls(page, expected, temperature = null) {
  const actual = await readControls(page);
  assert.deepEqual(actual, { ...expected, temperature, period: temperature === null ? null : 2 });
  return actual;
}

async function waitAutosave(page, values, temperature) {
  await page.waitForFunction(({ key, values, temperature }) => {
    const experiment = JSON.parse(localStorage.getItem(key))?.experiment;
    if (!experiment) return false;
    const config = experiment.config;
    return config.lengthM === values.length && config.boundary === values.boundary && config.mode === values.mode
      && Math.abs(experiment.probeRatio * 100 - values.probe) < 1e-8
      && Math.abs(experiment.phaseRad * 180 / Math.PI - values.phase) < 1e-8
      && (temperature == null || (config.temperatureC ?? 20) === temperature);
  }, { key, values, temperature });
  return page.evaluate(key => JSON.parse(localStorage.getItem(key)), key);
}

async function fileDialog(page, pid, action, documentPath) {
  await Promise.all([
    run(powershellPath(), ['-NoProfile', '-NonInteractive', '-STA', '-File', path.resolve('tests/upgrade-file-dialog.ps1'),
      '-AppPid', String(pid), '-DocumentPath', documentPath, '-Action', action,
      '-DialogTitle', action === 'save' ? '소리 실험 저장' : '소리 실험 열기'], { windowsHide: true, timeout: 65000 }),
    page.locator('#' + action + '-project').click(),
  ]);
  await page.waitForFunction(() => !document.querySelector('#save-project').disabled);
}

try {
  if (version === '1.1.1') {
    await withInstalledApp('old-session', async (page, context, pid) => {
      await setExperiment(page, fileCase);
      await page.locator('#pin-comparison').click();
      details.fileControls = await expectControls(page, fileCase);
      await page.waitForFunction(key => Boolean(JSON.parse(localStorage.getItem(key))?.comparison), key);
      const saved = await waitAutosave(page, fileCase);
      const documents = (await run(powershellPath(), powershellArgs("[Environment]::GetFolderPath('MyDocuments')"), { windowsHide: true })).stdout.trim();
      const before = await fs.readdir(documents);
      await fileDialog(page, pid, 'save', documents);
      await page.waitForFunction(() => document.querySelector('#toast')?.textContent.includes('저장했습니다'));
      const created = (await fs.readdir(documents)).filter(name => !before.includes(name) && name.endsWith('.sound.json'));
      assert.equal(created.length, 1, 'The old app must write one new project in its default Documents folder: ' + created);
      details.documentPath = path.join(documents, created[0]);
      const bytes = await fs.readFile(details.documentPath);
      await fs.writeFile(projectFile, bytes, { flag: 'wx' });
      const project = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
      assert.deepEqual(project.experiment, saved.experiment);
      assert.deepEqual(project.comparison, saved.comparison);
      assert.ok(project.comparison);
      assert.equal(Object.hasOwn(project.experiment.config, 'temperatureC'), false);
      details.fileHash = hash(bytes);
      await setExperiment(page, autosaveCase);
      details.autosaveControls = await expectControls(page, autosaveCase);
      details.autosave = await waitAutosave(page, autosaveCase);
      assert.deepEqual(details.autosave.comparison, project.comparison);
      assert.notDeepEqual(details.autosave.experiment, project.experiment);
    });
  } else {
    const previous = JSON.parse(await fs.readFile(path.join(output, '1.1.1.json'), 'utf8'));
    const projectBytes = await fs.readFile(previous.documentPath);
    assert.equal(hash(projectBytes), previous.fileHash);
    const original = JSON.parse(projectBytes.toString('utf8').replace(/^\uFEFF/, ''));
    await withInstalledApp('first-upgraded-session', async (page, context, pid) => {
      // Capture the cold-start state before touching any experiment control or opening a file.
      details.restoredAutosave = await expectControls(page, autosaveCase, 20);
      const restored = await waitAutosave(page, autosaveCase, 20);
      assert.deepEqual(restored.experiment, previous.autosave.experiment);
      assert.deepEqual(restored.comparison, previous.autosave.comparison);
      assert.equal(await page.locator('#timeline-time').textContent(), '0.00 s');
      assert.equal(await page.locator('#timeline-play').textContent(), '재생');
      await fileDialog(page, pid, 'open', previous.documentPath);
      const opened = await waitAutosave(page, fileCase, 20);
      details.reopenedFile = await expectControls(page, fileCase, 20);
      assert.deepEqual(opened.experiment, original.experiment);
      assert.deepEqual(opened.comparison, original.comparison);
      const remote = [];
      context.on('request', req => { if (/^https?:/.test(req.url())) remote.push(req.url()); });
      await context.setOffline(true);
      assert.equal(await page.evaluate(() => navigator.onLine), false);
      await page.locator('#timeline-speed').selectOption('2');
      const play = page.locator('#timeline-play'), seek = page.locator('#timeline-seek');
      await play.click();
      await page.waitForFunction(() => document.querySelector('#timeline-seek').valueAsNumber >= 1);
      await play.click();
      const end = Number(await seek.getAttribute('max')), start = Number(await seek.getAttribute('min'));
      assert.ok(end - start >= 1);
      const at = Math.round((end + start) * 50) / 100;
      await seek.fill(String(at));
      assert.equal(await page.locator('#timeline-time').textContent(), at.toFixed(2) + ' s');
      await page.locator('#timeline').screenshot({ path: path.join(output, 'upgraded-offline-seek.png') });
      await play.click();
      await page.waitForFunction(at => document.querySelector('#timeline-seek').valueAsNumber > at + .25, at);
      await play.click();
      details.offline = { online: await page.evaluate(() => navigator.onLine), rate: 2, end, at, resumed: Number(await seek.inputValue()), remote };
      assert.deepEqual(remote, []);
      await page.locator('#air-temperature').fill('31');
      await page.locator('#air-temperature').press('Tab');
      await page.locator('[data-phase="90"]').click();
      await waitAutosave(page, fileCase, 31);
    });
    await withInstalledApp('upgraded-restart', async page => {
      details.candidateTemperatureRestart = await expectControls(page, fileCase, 31);
      await waitAutosave(page, fileCase, 31);
    });
    details.fileHashAfter = hash(await fs.readFile(previous.documentPath));
    assert.equal(details.fileHashAfter, previous.fileHash);
  }
  details.status = 'PASSED';
} catch (error) {
  details.status = 'FAILED';
  details.error = error.stack ?? String(error);
  throw error;
} finally {
  await record(version, details);
}
