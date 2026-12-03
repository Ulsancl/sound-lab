import { sampleAt } from './model.js';
import './timeline.css';

const measures = [
  ['pressure', '압력', 'pressureRelative', 'pressureEnvelope'],
  ['displacement', '변위', 'displacementRelative', 'displacementEnvelope'],
  ['velocity', '속도', 'velocityRelative', 'displacementEnvelope'],
];
const seconds = value => value.toFixed(2);
const signed = value => Math.abs(value) < .0005 ? '0.000' : (value > 0 ? '+' : '') + value.toFixed(3);
const svgNS = 'http://www.w3.org/2000/svg';

function svg(name, attributes, parent) {
  const node = document.createElementNS(svgNS, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  parent.append(node);
  return node;
}

export class Timeline {
  constructor(panel, onSeek) {
    this.panel = panel;
    this.seek = panel.querySelector('#timeline-seek');
    this.seek.addEventListener('input', () => onSeek(this.seek.valueAsNumber));
    this.plot = panel.querySelector('svg');
    this.width = 700;
    this.events = svg('g', { class: 'timeline-events' }, this.plot);
    this.lines = measures.map(([id]) => svg('path', { class: `timeline-trace trace-${id}` }, this.plot));
    this.cursor = svg('line', { y1: 12, y2: 116, class: 'timeline-cursor' }, this.plot);
    this.dots = measures.map(([id]) => svg('circle', { r: 4, class: `timeline-dot trace-${id}` }, this.plot));
    this.metrics = measures.map(([id]) => panel.querySelector(`#time-${id}`));
  }

  render(clock, snapshot, periodS, running) {
    const { start, end } = clock.range(periodS);
    const { config, probeRatio, probe, periodS: acousticPeriod } = snapshot;
    const x = t => 35 + (this.width - 55) * (t - start) / (end - start);
    const y = value => 64 - 48 * value;
    const cursorX = x(clock.timeS);
    const reference = sampleAt(config, probeRatio, clock.phaseAt(start, periodS));
    const marks = clock.events(periodS);
    const graphKey = [clock.origin, start, end, clock.latestS, periodS, probe.pressureShape, probe.displacementShape].join('|');
    if (this.graphKey !== graphKey) {
      this.graphKey = graphKey;
      const samples = clock.samples(config, probeRatio, periodS, start, 193);
      for (const [i, [, , field]] of measures.entries()) {
        const path = samples.map(([t, sample]) => `${x(t).toFixed(2)},${y(sample[field]).toFixed(2)}`);
        this.lines[i].setAttribute('d', clock.latestS > start ? 'M' + path.join('L') : '');
      }
      this.events.replaceChildren();
      if (clock.latestS > start && measures.some(([, , , field]) => probe[field] !== 0)) {
        for (const mark of marks) svg('line', { x1: x(mark.timeS), x2: x(mark.timeS), y1: 16, y2: 112 }, this.events);
      }
    }
    this.cursor.setAttribute('x1', cursorX); this.cursor.setAttribute('x2', cursorX);
    for (const [i, [, label, field, envelope]] of measures.entries()) {
      this.dots[i].setAttribute('cx', cursorX); this.dots[i].setAttribute('cy', y(probe[field]));
      const delta = signed(probe[field] - reference[field]);
      this.metrics[i].textContent = `${label} ${signed(probe[field])} · Δ ${delta}${probe[envelope] === 0 ? ' · 마디' : ''}`;
    }
    const date = this.panel.querySelector('#timeline-time');
    date.textContent = `${seconds(clock.timeS)} s`;
    this.panel.querySelector('#timeline-physical').textContent = `실제 음향 환산 ${(clock.timeS * acousticPeriod / periodS * 1000).toFixed(3)} ms`;
    this.panel.querySelector('#timeline-start').textContent = `${seconds(start)} s`;
    this.panel.querySelector('#timeline-end').textContent = `${seconds(end)} s`;
    this.panel.querySelector('#timeline-play').textContent = running ? '일시정지' : '재생';
    const event = marks.findLast(mark => mark.timeS <= clock.timeS + 1e-9);
    let message = '재생하면 탐침의 시계열이 기록됩니다.';
    if (clock.latestS > 0) {
      if (event) {
        const nonzero = event.quadrature ? probe.displacementEnvelope : Math.max(probe.pressureEnvelope, probe.displacementEnvelope);
        const label = event.quadrature ? '속도 피크 · 압력과 변위 0' : '압력·변위 극값 위상 · 속도 0';
        message = `${seconds(event.timeS)} s · ${nonzero ? label : '탐침 마디에서 상대값 0'}`;
      } else {
        message = '표시 범위의 첫 극값 이전입니다.';
      }
    }
    this.panel.querySelector('#timeline-event').textContent = message;
    this.seek.min = start;
    this.seek.max = clock.latestS > start ? clock.latestS : end;
    this.seek.value = clock.timeS;
    this.seek.disabled = clock.latestS <= start;
    this.seek.setAttribute('aria-valuetext', `관찰 시간 ${seconds(clock.timeS)}초`);
  }
}
