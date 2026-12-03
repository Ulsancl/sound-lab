import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG, getSnapshot, normalizeConfig, sampleAt, solveMode, soundSpeedMps } from '../src/model.js';
import { createProject, DISPLAY_PERIOD_S, parseProject, serializeProject, ProjectError } from '../src/project.js';
import { ObservationClock } from '../src/observation-clock.js';

const near = (actual, expected, tolerance = 1e-10) => {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);
};

test('observation clock preserves the newest recorded time while replaying a past position', () => {
  const clock = new ObservationClock();
  clock.advance(4.5);
  assert.equal(clock.phaseAt(clock.timeS, 2), Math.PI / 2);
  clock.seek(.5, 2);
  assert.equal(clock.timeS, .5);
  assert.equal(clock.latestS, 4.5);
  clock.advance(.5);
  assert.equal(clock.phaseAt(clock.timeS, 2), Math.PI);
  assert.equal(clock.latestS, 4.5);
  clock.advance(7.5);
  assert.deepEqual(clock.range(2), { start: 2.5, end: 8.5 });
  clock.seek(0, 2);
  assert.equal(clock.timeS, 2.5);
  assert.equal(clock.events(2).length, 13);
});

test('phase anchors, analytic event offsets and traces use the same acoustic model', () => {
  const clock = new ObservationClock();
  clock.reset(Math.PI / 2);
  clock.advance(.5);
  assert.equal(clock.phaseAt(0, 2), Math.PI / 2);
  assert.deepEqual(clock.events(2), [{ timeS: 0, quadrature: true }, { timeS: .5, quadrature: false }]);
  const samples = clock.samples(DEFAULT_CONFIG, .25, 2, 0, 3);
  assert.deepEqual(samples.map(([time]) => time), [0, .25, .5]);
  near(samples[0][1].pressureRelative, 0);
  near(samples[0][1].velocityRelative, -Math.SQRT1_2);
  near(samples[2][1].pressureRelative, -Math.SQRT1_2);
  near(samples[2][1].velocityRelative, 0);
});

test('probe history matches independent samples across a rolling display window after seeking', () => {
  const config = { lengthM: 1.2, boundary: 'closed-open', mode: 3, temperatureC: -20 };
  const clock = new ObservationClock();
  clock.reset(Math.PI / 2);
  clock.advance(5.375);
  const displayPeriod = .5;
  const { start } = clock.range(displayPeriod);
  clock.seek(start + .125, displayPeriod);
  for (const probe of [0, .2, .6, 1]) {
    const samples = clock.samples(config, probe, displayPeriod, start, 193);
    assert.equal(samples[0][0], start);
    assert.equal(samples.at(-1)[0], clock.latestS);
    for (const [time, sample] of samples) {
      assert.deepEqual(sample, sampleAt(config, probe, clock.phaseAt(time, displayPeriod)));
    }
  }
  assert.deepEqual(clock.samples(config, .5, displayPeriod, start, 0), []);
  assert.deepEqual(clock.samples(config, .5, displayPeriod, start, 1), [[start, sampleAt(config, .5, clock.phaseAt(start, displayPeriod))]]);
  assert.throws(() => clock.samples(config, 2, displayPeriod, start, 0), RangeError);
});

test('default spatial sampling tracks long and short tubes, phases and modes independently', () => {
  const short = { lengthM: .3, boundary: 'closed-open', mode: 3 };
  const long = { ...short, lengthM: 1.2, temperatureC: 40 };
  const open = { ...short, boundary: 'open-open' };
  for (const [config, phaseRad] of [
    [short, 0], [short, Math.PI / 2], [long, Math.PI], [open, Math.PI], [short, 3 * Math.PI / 2],
  ]) {
    const snapshot = getSnapshot(config, { phaseRad });
    assert.equal(snapshot.samples.length, 129);
    for (const [index, sample] of snapshot.samples.entries()) {
      assert.deepEqual(sample, sampleAt(config, index / 128, phaseRad));
    }
    snapshot.samples[0].pressureShape = 99;
  }
});

test('dry air temperature changes the acoustic clock and pitch while fixed geometry sets the mode shapes', () => {
  assert.equal(soundSpeedMps(), 343);
  near(soundSpeedMps(-20), 318.74, .01);
  near(soundSpeedMps(40), 354.51, .01);
  for (const [boundary, harmonics] of [['open-open', [1, 2, 3]], ['closed-open', [1, 3, 5]]]) {
    for (const temperatureC of [-20, 20, 40]) {
      const config = { ...DEFAULT_CONFIG, boundary, temperatureC };
      const fundamental = solveMode(config);
      for (const [index, harmonic] of harmonics.entries()) {
        const mode = index + 1;
        const options = { phaseRad: Math.PI / 2, probeRatio: 1 / 3 };
        const observed = getSnapshot({ ...config, mode }, options);
        const legacy = getSnapshot({ ...DEFAULT_CONFIG, boundary, mode }, options);
        const c = 343 * Math.sqrt((273.15 + temperatureC) / 293.15);
        near(observed.frequencyHz, c / legacy.wavelengthM);
        near(observed.frequencyHz / fundamental.frequencyHz, harmonic);
        near(observed.periodS, legacy.wavelengthM / c);
        assert.equal(observed.wavelengthM, legacy.wavelengthM);
        assert.equal(observed.waveNumberRadPerM, legacy.waveNumberRadPerM);
        assert.deepEqual(observed.nodes, legacy.nodes);
        assert.deepEqual(observed.probe, legacy.probe);
        assert.deepEqual(observed.samples, legacy.samples);
        assert.equal(observed.config.temperatureC, temperatureC);
      }
    }
  }
});

test('legacy projects stay readable and explicit settings round-trip with independent frozen conditions', () => {
  const legacy = createProject();
  const comparison = { label: '보관 실험', experiment: legacy.experiment };
  const legacyRaw = JSON.stringify({ ...legacy, comparison });
  const restoredLegacy = parseProject(legacyRaw);
  assert.equal(restoredLegacy.observation.displayPeriodS ?? DISPLAY_PERIOD_S.default, 2);
  assert.equal(getSnapshot(restoredLegacy.experiment.config).frequencyHz, 343 / 1.2);
  assert.deepEqual(restoredLegacy.comparison.experiment, legacy.experiment);

  const experiment = { config: { ...DEFAULT_CONFIG, temperatureC: 37.25 }, phaseRad: Math.PI, probeRatio: .73 };
  const coldComparison = { label: '보관 실험', experiment: { ...legacy.experiment, config: { ...DEFAULT_CONFIG, temperatureC: -9.5 } } };
  const extended = createProject({ experiment, comparison: coldComparison, displayPeriodS: 4.25 });
  const restored = parseProject(serializeProject(extended));
  assert.deepEqual(restored, extended);
  assert.deepEqual(restored.experiment, experiment);
  assert.deepEqual(restored.comparison, coldComparison);
  assert.equal(restored.observation.displayPeriodS, 4.25);
  assert.ok(getSnapshot(restored.experiment.config).frequencyHz > getSnapshot(restored.comparison.experiment.config).frequencyHz);
});

test('live edits clamp to supported bounds while malformed stored values protect the original', () => {
  assert.equal(normalizeConfig({ ...DEFAULT_CONFIG, temperatureC: -100 }).temperatureC, -20);
  assert.equal(normalizeConfig({ ...DEFAULT_CONFIG, temperatureC: 100 }).temperatureC, 40);
  assert.equal(createProject({ displayPeriodS: .1 }).observation.displayPeriodS, .5);
  assert.equal(createProject({ displayPeriodS: 99 }).observation.displayPeriodS, 8);
  const legacy = createProject();
  const comparison = { label: '보관 실험', experiment: legacy.experiment };
  for (const invalid of [-20.01, 40.01, '20', null]) {
    const project = structuredClone({ ...legacy, comparison });
    project.comparison.experiment.config = { ...legacy.experiment.config, temperatureC: invalid };
    assert.throws(() => parseProject(JSON.stringify(project)), error => error instanceof ProjectError && error.preserveOriginal);
  }
  for (const invalid of [.499, 8.001, '2', null]) {
    const project = structuredClone(legacy);
    project.observation.displayPeriodS = invalid;
    assert.throws(() => parseProject(JSON.stringify(project)), error => error instanceof ProjectError && error.preserveOriginal);
  }
  assert.throws(() => serializeProject({ ...legacy, observation: { ...legacy.observation, displayPeriodS: NaN } }), ProjectError);
});
