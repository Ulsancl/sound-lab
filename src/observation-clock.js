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
    if (count <= 0) {
      createProbeSampler(config, probeRatio);
      return [];
    }
    const firstPhase = this.phaseAt(start, periodS);
    const sampleProbe = createProbeSampler(config, probeRatio);
    return Array.from({ length: count }, (_, i) => {
      if (i === 0) return [start, sampleProbe(firstPhase)];
      const t = start + (this.latestS - start) * i / (count - 1);
      return [t, sampleProbe(this.phaseAt(t, periodS))];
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
