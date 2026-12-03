import { archiveOriginal } from './recovery.js';
import './style.css';
import { AIR_TEMPERATURE_C, DEFAULT_CONFIG, normalizeConfig, getSnapshot, soundSpeedMps, normalizeProbeRatio } from './model.js';
import { createProject, parseProject, serializeProject, normalizeView, normalizeDisplayPeriodS, DEFAULT_VIEW, DISPLAY_PERIOD_S, MAX_PROJECT_BYTES } from './project.js';
import { COMPONENTS } from './geometry.js';
import { SoundScene, loadApparatus } from './scene.js';
import { ObservationClock } from './observation-clock.js';
import { Timeline } from './timeline.js';
import { WaveChart } from './chart.js';
import { TonePlayer } from './audio.js';
import { soundDetail } from './detail-model.js';
import { SoundDetailPanel } from './detail-panel.js';
import './detail-panel.css';
import { LESSONS, createGuide, lessonReady, confirmObservation, guideText } from './lessons.js';

const $ = selector => document.querySelector(selector), $$ = selector => [...document.querySelectorAll(selector)];
const text = (selector, value) => { const element = $(selector); if (element.textContent !== value) element.textContent = value; };
const copy = value => structuredClone(value), fmt = (value, digits = 1) => (Math.abs(value) < .5 * 10 ** -digits ? 0 : value).toLocaleString('ko-KR', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const boundaryName = config => config.boundary === 'open-open' ? '양끝 열림' : '왼쪽 막힘';
const temperatureOf = config => config.temperatureC ?? AIR_TEMPERATURE_C.default;
const conditionName = exp => `${fmt(exp.config.lengthM, 2)} m · ${boundaryName(exp.config)} · ${exp.config.mode}모드 · ${temperatureOf(exp.config).toLocaleString('ko-KR')} °C · 위상 ${fmt(exp.phaseRad * 180 / Math.PI, 1)}°`;
const STORAGE_KEY = 'sound-lab-project-v1', desktop = window.soundDesktop;
const initialExperiment = config => ({ config: copy(config), phaseRad: 0, probeRatio: .5 });
let experiment = initialExperiment(DEFAULT_CONFIG), view = normalizeView(DEFAULT_VIEW), comparison = null, snapshot;
let displayPeriodS = DISPLAY_PERIOD_S.default;
let scene = null, initialCamera = null, guide = null, previous = null, busy = false, restoring = false, chartDisplay = 'both';
let running = false, frameId = null, lastTick = 0, lastPaint = 0, lastSave = 0;
let playbackRate = 1;
let saveTimer, toastTimer, recoveredRaw = null, lastStoredRaw = null, storageBlocked = false;
const chart = new WaveChart($('#wave-chart'), $('#frequency-chart'));
const clock = new ObservationClock();
const timeline = new Timeline($('#timeline'), seekTime);
const narrowLayout = window.matchMedia('(max-width: 760px)');
const partsDisclosure = $('#parts-disclosure'), lessonsDisclosure = $('#lessons-disclosure');
function syncDisclosures() {
  partsDisclosure.open = !narrowLayout.matches;
  lessonsDisclosure.open = !narrowLayout.matches || Boolean(guide);
}
syncDisclosures();
narrowLayout.addEventListener('change', syncDisclosures);
const inspectionParts = new Set(['rail','tube-wall','tube-collars','left-support','right-support','end-cap','probe-carriage']);
const detailPanel = new SoundDetailPanel($('#sound-details'), $('#part-facts'), $('#part-detail-note'), { onPhase: setPhase, onProbe: setProbe });
const tone = new TonePlayer({ onChange: state => {
  $('#listen').disabled = state.pending || busy; $('#stop-tone').hidden = !state.playing && !state.pending;
  text('#audio-status', state.error || (state.pending ? '소리 예시 준비 중…' : state.playing ? `${fmt(state.frequencyHz, 1)} Hz 순음 재생 중 · 2초 후 종료` : '계산한 Hz의 순음 예시 · 탐침 녹음이나 예측 음압이 아닙니다.'));
} });

function toast(message) {
  clearTimeout(toastTimer); const close = Object.assign(document.createElement('button'), { textContent: '닫기', type: 'button' });
  close.addEventListener('click', () => { $('#toast').hidden = true; });
  $('#toast').replaceChildren(Object.assign(document.createElement('span'), { textContent: message }), close); $('#toast').hidden = false;
  toastTimer = setTimeout(() => { $('#toast').hidden = true; }, 6500);
}
function updateSnapshot() { snapshot = getSnapshot(experiment.config, { phaseRad: experiment.phaseRad, probeRatio: experiment.probeRatio }); }
function capture() {
  return createProject({ experiment, comparison, view, camera: scene?.getProjectCameraState?.() ?? scene?.getCameraState() ?? initialCamera,
    displayPeriodS: displayPeriodS === DISPLAY_PERIOD_S.default ? undefined : displayPeriodS });
}
function selectPart(id) {
  if (!COMPONENTS.some(part => part.id === id)) throw new RangeError('Unknown sound component');
  view.selectedPart = id;
  if (scene?.getInspection?.()) { if (inspectionParts.has(id)) scene.beginInspection(id); else scene.endInspection(); }
  syncControls(); refresh(); scheduleSave();
}
function beginInspection(id = view.selectedPart) {
  if (busy || !inspectionParts.has(id) || !scene?.beginInspection?.(id)) return false;
  view.selectedPart = id; syncControls(); refresh(); $('#toast').hidden = true;
  requestAnimationFrame(() => $('#scene').scrollIntoView({ block: 'nearest' })); scheduleSave(); return true;
}
function endInspection() { scene?.endInspection?.(); refresh(); scheduleSave(); }
function saveLocal() {
  clearTimeout(saveTimer); if (storageBlocked || restoring) return;
  try {
    const raw = serializeProject(capture());
    const storedRaw = localStorage.getItem(STORAGE_KEY);
    const conflict = storedRaw !== lastStoredRaw;
    $('#storage-conflict').hidden = !conflict;
    if (conflict) { text('#save-status', '자동 저장 일시 중지 · 현재 실험은 파일로 보관하세요'); return; }
    if (raw !== storedRaw) localStorage.setItem(STORAGE_KEY, raw);
    lastStoredRaw = raw;
    text('#save-status', '이 기기에 자동 저장됨');
  } catch { text('#save-status', '자동 저장을 완료하지 못했습니다 · 파일로 보관하세요'); }
}
function scheduleSave() { if (!restoring && !storageBlocked) { clearTimeout(saveTimer); saveTimer = setTimeout(saveLocal, 230); } }
function protectOriginal(raw, future) {
  storageBlocked = true; recoveredRaw = raw;
  try { archiveOriginal(localStorage, STORAGE_KEY, raw); } catch { /* Original remains exportable in memory. */ }
  $('#storage-recovery').hidden = false;
  if (future) text('#storage-recovery strong', '더 새로운 버전의 실험입니다. 원문을 보존합니다.');
  text('#save-status', '자동 저장 원문 보호 중 · 현재 실험은 파일로 보관하세요');
}
try {
  const raw = localStorage.getItem(STORAGE_KEY);
  lastStoredRaw = raw;
  if (raw !== null) try {
    const saved = parseProject(raw); ({ experiment, comparison } = saved);
    ({ view, camera: initialCamera, displayPeriodS = DISPLAY_PERIOD_S.default } = saved.observation);
  }
  catch (error) { protectOriginal(raw, error.futureVersion); }
} catch { storageBlocked = true; text('#save-status', '자동 저장을 사용할 수 없습니다 · 파일로 보관하세요'); }
updateSnapshot();
clock.reset(experiment.phaseRad);

function readClock() {
  experiment.phaseRad = clock.phaseAt(clock.timeS, displayPeriodS);
  updateSnapshot();
}
function syncTime(now = performance.now()) {
  if (!running || now <= lastTick) return;
  clock.advance((now - lastTick) / 1000 * playbackRate);
  lastTick = now;
  readClock();
}
function frame(now) {
  frameId = null;
  if (now - lastPaint >= 40) { syncTime(now); refresh(); lastPaint = now; }
  if (now - lastSave >= 1000) { saveLocal(); lastSave = now; }
  if (running) frameId = requestAnimationFrame(frame);
}
function pause() {
  syncTime(); running = false; if (frameId !== null) cancelAnimationFrame(frameId); frameId = null;
  refresh(); saveLocal();
}
function togglePlay() {
  if (busy) return;
  if (running) { pause(); return; }
  running = true; lastTick = performance.now(); lastSave = lastTick; refresh(); frameId = requestAnimationFrame(frame);
}
function setPhase(degrees) {
  if (busy || !Number.isFinite(degrees)) return;
  pause(); applyPhase(degrees * Math.PI / 180);
}
function applyPhase(phaseRad) {
  clock.reset(phaseRad); readClock(); refresh(); scheduleSave();
}
function seekTime(timeS) {
  if (busy || !Number.isFinite(timeS)) return;
  if (running) pause();
  clock.seek(timeS, displayPeriodS); readClock(); refresh(); scheduleSave();
}
function resetClock() {
  clock.reset(experiment.phaseRad);
  playbackRate = 1;
}
function setProbe(ratio) {
  if (busy) return;
  syncTime();
  const position = normalizeProbeRatio(ratio);
  if (position !== experiment.probeRatio) clock.reset(experiment.phaseRad);
  experiment.probeRatio = position; updateSnapshot(); refresh(); scheduleSave();
}
function changeConfig(patch) {
  if (busy) return;
  const config = normalizeConfig({ ...experiment.config, ...patch });
  if (Object.keys(config).every(key => config[key] === experiment.config[key])) { syncControls(); return; }
  pause(); tone.stop(); if (config.lengthM !== experiment.config.lengthM || config.boundary !== experiment.config.boundary) scene?.endInspection?.();
  experiment.config = config; clock.reset(experiment.phaseRad); updateSnapshot(); syncControls(); refresh(); scheduleSave();
}
function changeDisplayPeriod(value) {
  if (busy || guide?.status === 'active' || !Number.isFinite(value)) { syncControls(); return; }
  const periodS = normalizeDisplayPeriodS(value);
  if (periodS !== displayPeriodS) {
    syncTime(); clock.reset(experiment.phaseRad); displayPeriodS = periodS; refresh(); scheduleSave();
  }
  syncControls();
}
function remember() { syncTime(); previous = { project: capture(), guide: copy(guide) }; $('#undo-new').hidden = false; }
function readProject(project, restoredGuide = null) {
  const saved = copy(project);
  pause(); tone.stop(); scene?.endInspection?.(); restoring = true;
  try {
    ({ experiment, comparison } = saved);
    ({ view, camera: initialCamera, displayPeriodS = DISPLAY_PERIOD_S.default } = saved.observation);
    guide = restoredGuide; chartDisplay = 'both'; resetClock(); updateSnapshot(); syncControls(); refresh();
    if (initialCamera) scene?.setCameraState(initialCamera); else scene?.resetCamera();
  }
  finally { restoring = false; }
  saveLocal();
}
function newExperiment() {
  if (busy) return; pause(); tone.stop(); remember(); scene?.endInspection?.(); initialCamera = null; experiment = initialExperiment(DEFAULT_CONFIG); comparison = null; guide = null;
  view = normalizeView(DEFAULT_VIEW); displayPeriodS = DISPLAY_PERIOD_S.default; chartDisplay = 'both'; resetClock(); updateSnapshot(); syncControls(); refresh(); scene?.resetCamera(); saveLocal(); toast('새 실험을 시작했습니다. 직전 실험은 되돌릴 수 있습니다.');
}
function setBusy(value) {
  if (value) { pause(); tone.stop(); }
  busy = value; $('#save-project').disabled = value; $('#open-project').disabled = value; $('#listen').disabled = value;
  if (desktop?.setBusy) Promise.resolve(desktop.setBusy(value)).catch(() => {});
}
function syncControls() {
  $('#length').value = experiment.config.lengthM; $('#length-number').value = experiment.config.lengthM;
  $('#boundary').value = experiment.config.boundary; $('#mode').value = experiment.config.mode;
  $('#air-temperature').value = temperatureOf(experiment.config); $('#display-period').value = displayPeriodS;
  $('#timeline-speed').value = playbackRate;
  $('#part-select').value = view.selectedPart;
  for (const input of $$('[data-view]')) input.checked = view[input.dataset.view];
  for (const button of $$('[data-lesson]')) button.setAttribute('aria-pressed', String(button.dataset.lesson === guide?.id));
}
function drawChart() {
  const saved = comparison ? getSnapshot(comparison.experiment.config, { phaseRad: comparison.experiment.phaseRad, probeRatio: comparison.experiment.probeRatio }) : null;
  chart.update(snapshot, saved, chartDisplay);
}
function renderGuide() {
  const observing = guide?.status === 'active';
  $('#air-temperature').disabled = observing; $('#display-period').disabled = observing;
  $('#lesson-temperature-hint').hidden = !observing; $('#lesson-clock-hint').hidden = !observing;
  text('#selected-lesson-name', guide ? LESSONS[guide.id].title : '');
  $('#lesson-guide').hidden = !guide; if (!guide) return;
  const info = guideText(guide); text('#guide-title', LESSONS[guide.id].title);
  text('#guide-progress', guide.status === 'completed' ? '관찰 완료' : `관찰 ${guide.stage + 1} / ${info.total}`);
  text('#guide-action', info.action); text('#guide-result', info.result);
  $('#guide-next').hidden = guide.status !== 'active'; $('#guide-next').disabled = !lessonReady(guide, experiment, running);
  text('#guide-next', lessonReady(guide, experiment, running) ? '관찰 확인 · 다음으로' : '조건을 맞춘 뒤 관찰 확인');
  $('#guide-evidence').replaceChildren(...guide.evidence.map((evidence, index) => Object.assign(document.createElement('li'), { textContent: `${index + 1}차 ${fmt(evidence.frequencyHz, 1)} Hz · 탐침 ${fmt(evidence.experiment.probeRatio * 100, 0)}%` })));
}
function refresh(paint = true) {
  const frequencyText = `${fmt(snapshot.frequencyHz, 1)} Hz`;
  const soundSpeedText = `음속 ${fmt(soundSpeedMps(snapshot.config.temperatureC), 1)} m/s`;
  const displayPeriodText = `한 주기 ${displayPeriodS.toLocaleString('ko-KR')}초`;
  const harmonicText = `${experiment.config.mode}번째 모드 · 기본음의 ${snapshot.harmonic}배${snapshot.harmonic > 1 ? ` (${snapshot.harmonic}차 고조파)` : ''}`;
  text('#frequency', frequencyText); text('#wavelength', `${fmt(snapshot.wavelengthM, 3)} m`); text('#period', `${fmt(snapshot.periodS * 1000, 3)} ms`);
  text('#harmonic', harmonicText);
  text('#condition-frequency', frequencyText); text('#condition-harmonic', harmonicText);
  text('#condition-boundary', `${boundaryName(experiment.config)} · ${fmt(experiment.config.lengthM, 2)} m`);
  text('#sound-speed', `${soundSpeedText} · 건조 공기`); text('#condition-sound-speed', soundSpeedText);
  text('#display-period-reading', `화면은 ${displayPeriodText}로 관찰`);
  text('#boundary-reading', boundaryName(experiment.config)); text('#length-reading', `관 길이 ${fmt(experiment.config.lengthM, 2)} m · 내경 40 mm`);
  text('#play', running ? '일시정지' : '재생'); text('#play-state', running ? displayPeriodText : '정지');
  text('#phase-reading', `${fmt(experiment.phaseRad * 180 / Math.PI, 1)}°`); $('#phase').value = experiment.phaseRad * 180 / Math.PI;
  $('#probe').value = experiment.probeRatio * 100; text('#probe-position', `${fmt(experiment.probeRatio * 100, 1)}%`); text('#probe-meters', `왼쪽에서 ${fmt(snapshot.probe.xM, 3)} m`);
  text('#probe-pressure', fmt(snapshot.probe.pressureRelative, 3)); text('#probe-displacement', fmt(snapshot.probe.displacementRelative, 3)); text('#probe-velocity', fmt(snapshot.probe.velocityRelative, 3));
  const detail = detailPanel.render(snapshot, view.selectedPart, { displayPeriodS });
  text('#node-reading', `${detail.probe.pressureIsNode ? '압력 마디' : detail.probe.pressureIsAntinode ? '압력 배' : '압력 마디 사이'} · ${detail.probe.motionIsNode ? '변위·속도 마디' : detail.probe.motionIsAntinode ? '변위·속도 배' : '변위 마디 사이'} (고정 포락선 기준)`);
  const inspection = scene?.getInspection?.();
  $('#inspection-strip').hidden = !inspection; text('#inspection-note', inspection?.note ?? '');
  $('#inspect-part').disabled = !inspectionParts.has(view.selectedPart) || !scene?.beginInspection;
  $('#inspect-part').setAttribute('aria-pressed', String(Boolean(inspection)));
  text('#inspect-part', inspection ? '내부 관찰 마치기' : '내부 구조 자세히');
  const part = COMPONENTS.find(item => item.id === view.selectedPart);
  text('#selected-part-name', part.name);
  text('#part-description', part.description); text('#part-material', part.material); $('#part-action').hidden = part.id !== 'end-cap'; text('#part-action', experiment.config.boundary === 'open-open' ? '왼쪽 끝마개 닫기' : '왼쪽 끝마개 열기');
  $('#comparison-panel').hidden = !comparison;
  if (comparison) text('#comparison-summary', `현재 ${conditionName(experiment)} / 보관 ${conditionName(comparison.experiment)}`);
  for (const button of $$('[data-chart-mode]')) button.setAttribute('aria-pressed', String(button.dataset.chartMode === chartDisplay));
  timeline.render(clock, snapshot, displayPeriodS, running);
  drawChart(); renderGuide(); if (paint) scene?.update(snapshot, view);
}
function startLesson(id) {
  if (busy || !LESSONS[id]) return; pause(); tone.stop(); remember(); scene?.endInspection?.();
  initialCamera = null; experiment = initialExperiment(LESSONS[id].config); if (id === 'nodes') experiment.probeRatio = 0;
  guide = createGuide(id); comparison = null; chartDisplay = 'both'; view = normalizeView(DEFAULT_VIEW); displayPeriodS = DISPLAY_PERIOD_S.default;
  lessonsDisclosure.open = true;
  resetClock(); updateSnapshot(); syncControls(); refresh(); scene?.resetCamera(); saveLocal();
  $('#lesson-guide').scrollIntoView({ block: 'nearest' });
}
function pinComparison() {
  if (busy) return; syncTime(); comparison = { label: conditionName(experiment), experiment: copy(experiment) }; chartDisplay = 'both'; refresh(false); scheduleSave();
}
function browserDownload(contents, name, mime = 'application/json;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([contents], { type: mime }));
  Object.assign(document.createElement('a'), { href: url, download: name }).click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
async function saveFile() {
  if (busy) return; setBusy(true);
  try { const contents = serializeProject(capture()), name = `sound-lab-${new Date().toISOString().slice(0,10)}.sound.json`;
    if (desktop) { const result = await desktop.saveProject({ contents, name }); if (result.canceled) { toast('저장을 취소했습니다. 현재 실험은 유지합니다.'); return; } }
    else browserDownload(contents, name);
    saveLocal(); toast('관 조건·위상·탐침·비교·관찰 시점을 저장했습니다.');
  } catch (error) { toast(`저장하지 못했습니다. ${error.message}`); } finally { setBusy(false); }
}
async function openFile() {
  if (busy) return; pause(); tone.stop();
  if (!desktop) { $('#project-file').click(); return; }
  setBusy(true);
  try { const result = await desktop.openProject(); if (result.canceled) { toast('열기를 취소했습니다. 현재 실험은 유지합니다.'); return; } remember(); readProject(result.project); toast('저장한 소리 실험을 복원했습니다.'); }
  catch (error) { toast(`열지 못했습니다. ${error.message}`); } finally { setBusy(false); }
}
function toggleFocus() { document.body.classList.toggle('focus-mode'); text('#focus', document.body.classList.contains('focus-mode') ? '실험 화면으로' : '3D 크게 보기'); $('#scene').scrollIntoView({ block: 'nearest' }); }
function help() { pause(); tone.stop(); $('#help-dialog').showModal(); }

$('#part-select').replaceChildren(...COMPONENTS.map(part => Object.assign(document.createElement('option'), { value: part.id, textContent: part.name })));
async function initializeScene() {
  try {
    const apparatus = await loadApparatus();
    scene = new SoundScene($('#scene'), apparatus, { onSelect: selectPart, onCameraChange: scheduleSave });
    if (initialCamera) scene.setCameraState(initialCamera);
    refresh();
    if (!initialCamera) scene.resetCamera();
    $('#scene').dataset.model = apparatus.name;
  } catch (error) {
    $('#scene-error').hidden = false;
    text('#scene-error', `3D 화면을 시작하지 못했습니다. ${error.message}`);
  } finally { $('#scene-loading').hidden = true; }
}
syncControls(); refresh(); initializeScene();
$('#length').addEventListener('input', event => changeConfig({ lengthM: Number(event.target.value) }));
$('#length-number').addEventListener('change', event => { const value = Number(event.target.value); if (event.target.value.trim() && Number.isFinite(value)) changeConfig({ lengthM: value }); else syncControls(); });
$('#boundary').addEventListener('change', event => changeConfig({ boundary: event.target.value }));
$('#mode').addEventListener('change', event => changeConfig({ mode: Number(event.target.value) }));
$('#air-temperature').addEventListener('change', event => {
  const { valueAsNumber } = event.target;
  if (busy || guide?.status === 'active' || !Number.isFinite(valueAsNumber)) { syncControls(); return; }
  changeConfig({ temperatureC: valueAsNumber });
});
$('#display-period').addEventListener('change', event => changeDisplayPeriod(event.target.valueAsNumber));
$('#play').addEventListener('click', togglePlay); $('#reset-phase').addEventListener('click', () => setPhase(0));
$('#timeline-play').addEventListener('click', togglePlay);
$('#timeline-reset').addEventListener('click', () => setPhase(0));
$('#timeline-speed').addEventListener('change', event => {
  if (busy) { syncControls(); return; }
  syncTime(); playbackRate = Number(event.target.value); refresh();
});
$('#phase').addEventListener('input', event => setPhase(Number(event.target.value)));
$('#probe').addEventListener('input', event => setProbe(Number(event.target.value) / 100));
for (const button of $$('[data-phase]')) button.addEventListener('click', () => setPhase(Number(button.dataset.phase)));
for (const button of $$('[data-probe]')) button.addEventListener('click', () => setProbe(Number(button.dataset.probe) / 100));
$('#listen').addEventListener('click', () => { if (!busy) tone.play(snapshot.frequencyHz); }); $('#stop-tone').addEventListener('click', () => tone.stop());
for (const input of $$('[data-view]')) input.addEventListener('change', () => { if (busy) { syncControls(); return; } view[input.dataset.view] = input.checked; refresh(); scheduleSave(); });
for (const button of $$('[data-camera]')) button.addEventListener('click', () => { scene?.endInspection?.(); scene?.resetCamera(button.dataset.camera); refresh(false); });
$('#part-select').addEventListener('change', event => selectPart(event.target.value));
$('#focus-part').addEventListener('click', () => { scene?.focusPart(view.selectedPart); refresh(false); $('#toast').hidden = true; $('#scene').scrollIntoView({ block: 'nearest' }); }); $('#focus').addEventListener('click', toggleFocus);
$('#inspect-part').addEventListener('click', () => { if (scene?.getInspection?.()) endInspection(); else beginInspection(); });
$('#end-inspection').addEventListener('click', endInspection);
$('#part-action').addEventListener('click', () => changeConfig({ boundary: experiment.config.boundary === 'open-open' ? 'closed-open' : 'open-open' }));
for (const button of $$('[data-lesson]')) button.addEventListener('click', () => startLesson(button.dataset.lesson));
$('#guide-next').addEventListener('click', () => { if (busy) return; syncTime(); if (confirmObservation(guide, experiment, running)) { pause(); refresh(false); } });
$('#guide-restart').addEventListener('click', () => { if (guide) startLesson(guide.id); }); $('#guide-exit').addEventListener('click', () => { guide = null; syncControls(); refresh(false); });
$('#pin-comparison').addEventListener('click', pinComparison); $('#clear-comparison').addEventListener('click', () => { comparison = null; chartDisplay = 'both'; refresh(false); scheduleSave(); });
for (const button of $$('[data-chart-mode]')) button.addEventListener('click', () => { chartDisplay = button.dataset.chartMode; refresh(false); });
$('#new-project').addEventListener('click', newExperiment);
$('#undo-new').addEventListener('click', () => { if (!previous || busy) return; const saved = previous; previous = null; readProject(saved.project, saved.guide); if (guide) lessonsDisclosure.open = true; $('#undo-new').hidden = true; toast('직전 실험을 복원했습니다.'); });
$('#save-project').addEventListener('click', saveFile); $('#open-project').addEventListener('click', openFile);
$('#project-file').addEventListener('change', async event => { const file = event.target.files?.[0]; if (!file || busy) return; setBusy(true);
  try { if (file.size > MAX_PROJECT_BYTES) throw new Error('실험 파일은 10 MiB 이하여야 합니다.'); const saved = parseProject(new Uint8Array(await file.slice(0, MAX_PROJECT_BYTES + 1).arrayBuffer())); remember(); readProject(saved); toast('저장한 소리 실험을 복원했습니다.'); }
  catch (error) { toast(`열지 못했습니다. ${error.message}`); } finally { event.target.value = ''; setBusy(false); }
});
$('#recover-original').addEventListener('click', () => { if (recoveredRaw !== null) { tone.stop(); browserDownload(recoveredRaw, 'sound-lab-original.txt', 'text/plain;charset=utf-8'); } });
$('#help').addEventListener('click', help); $('#close-help').addEventListener('click', () => $('#help-dialog').close());
desktop?.onCommand(command => { if (busy) return; const commands = { 'new-project': newExperiment, 'open-project': openFile, 'save-project': saveFile, 'toggle-play': togglePlay, focus: toggleFocus, help }; commands[command]?.(); });
window.addEventListener('beforeunload', () => { syncTime(); saveLocal(); tone.dispose(); });
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) return;
  if (running) pause();
  else saveLocal();
  tone.stop();
});
new ResizeObserver(drawChart).observe($('#wave-chart'));
if (__SOUND_LAB_DEBUG_TOOLS__) {
  window.soundLab = { getState: () => copy({ experiment, snapshot, view, comparison, running, displayPeriodS }), project: () => { syncTime(); return copy(capture()); },
    loadProject: raw => { const saved = parseProject(raw); remember(); readProject(saved); return copy(capture()); }, sceneDebug: () => scene?.getDebug() ?? null,
    guide: () => copy(guide), chartDebug: () => copy(chart.debug), audioState: () => tone.getState(), setPhase, setProbe, getDetail: () => soundDetail(snapshot, { displayPeriodS }),
    getInspection: () => scene?.getInspection?.() ?? null, beginInspection, endInspection };
  window.render_game_to_text = () => JSON.stringify({ mode: running ? 'running' : 'paused', coordinateSystem: `x along tube; positions in m, pressure/displacement/velocity independently normalized; visual cycle ${displayPeriodS} s`, displayPeriodS, snapshot, selectedPart: view.selectedPart, inspection: scene?.getInspection?.() ?? null, audio: tone.getState(), comparison: Boolean(comparison) });
  window.advanceTime = milliseconds => {
    if (!Number.isFinite(milliseconds) || milliseconds < 0) throw new RangeError('Expected nonnegative milliseconds');
    if (!busy) { pause(); clock.advance(milliseconds / 1000); readClock(); refresh(); scheduleSave(); }
    return copy(snapshot);
  };
}
