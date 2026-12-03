import { createProbeSampler, wrapPhase } from './model.js';

const TAU = 2 * Math.PI;
const QUARTER = Math.PI / 2;
const VISIBLE_CYCLES = 3;

export class ObservationClock {
  constructor() { this.reset(0); }

  reset(phaseRad) {
    this.origin = wrapPhase(phaseRad);
    this.timeS = 0;
    this.latestS = 0;
  }

  phaseAt(timeS, periodS) {
    return wrapPhase(this.origin + timeS % periodS / periodS * TAU);
  }

  advance(seconds) {
    this.timeS += seconds;
    this.latestS = Math.max(this.latestS, this.timeS);
  }

  seek(timeS, periodS) {
    this.timeS = Math.min(this.latestS, Math.max(this.range(periodS).start, timeS));
  }

  range(periodS) {
    return { start: Math.max(0, this.latestS - periodS * VISIBLE_CYCLES), end: this.latestS || periodS };
  }

  samples(config, probeRatio, periodS, start, count) {
    let sampleProbe;
    return Array.from({ length: count }, (_, i) => {
      const t = start + (this.latestS - start) * i / (count - 1);
      const phase = this.phaseAt(t, periodS);
      sampleProbe ??= createProbeSampler(config, probeRatio);
      return [t, sampleProbe(phase)];
    });
  }

  events(periodS) {
    const { start } = this.range(periodS);
    const first = Math.ceil((this.origin + start / periodS * TAU) / QUARTER - 1e-9);
    const last = Math.floor((this.origin + this.latestS / periodS * TAU) / QUARTER + 1e-9);
    return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => {
      const quarter = first + i;
      const timeS = Math.min(this.latestS, Math.max(start, (quarter * QUARTER - this.origin) / TAU * periodS));
      return { timeS, quadrature: quarter % 2 !== 0 };
    });
  }
}
