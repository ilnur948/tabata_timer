import { APP_VERSION } from './version.js';
import {
  loadSettings, saveSettings, loadPresets, addPreset, updatePreset,
  deletePreset, getPreset, setActivePresetId, getActivePresetId,
  DEFAULT_SETTINGS, normalizeSettings,
} from './storage.js';
import { TabataTimer, formatMs, PHASE } from './timer.js';
import { registerSW, applyUpdate } from './sw-register.js';

// ---------- DOM ----------
const $ = (id) => document.getElementById(id);

const screens = {
  timer: $('screen-timer'),
  settings: $('screen-settings'),
  presets: $('screen-presets'),
};

const els = {
  phaseLabel: $('phase-label'),
  phaseTime: $('phase-time'),
  progressFill: $('progress-fill'),
  metaRound: $('meta-round'),
  metaSet: $('meta-set'),
  metaTotal: $('meta-total'),
  btnStart: $('btn-start'),
  btnPause: $('btn-pause'),
  btnSkip: $('btn-skip'),
  btnStop: $('btn-stop'),
  presetName: $('current-preset-name'),
  settingsForm: $('settings-form'),
  presetsList: $('presets-list'),
  updateBanner: $('update-banner'),
  updateBtn: $('update-btn'),
  updateDismiss: $('update-dismiss'),
  offlineBadge: $('offline-badge'),
};

// ---------- State ----------
let settings = loadSettings();
let activePresetId = getActivePresetId();
let timer = null;
let wakeLock = null;

// ---------- Audio ----------
let audioCtx = null;
function ensureAudio() {
  if (!audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (Ctx) audioCtx = new Ctx();
  }
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function beep(freq = 880, durationMs = 120, volume = 0.25) {
  const ctx = ensureAudio();
  if (!ctx) return;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.value = freq;
  const now = ctx.currentTime;
  const dur = durationMs / 1000;
  gain.gain.setValueAtTime(0, now);
  gain.gain.linearRampToValueAtTime(volume, now + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
  osc.connect(gain).connect(ctx.destination);
  osc.start(now);
  osc.stop(now + dur + 0.02);
}

function signalPhase(phase) {
  if (!settings.sound) return;
  switch (phase) {
    case PHASE.PREPARE: beep(660, 150); break;
    case PHASE.WORK:    beep(990, 220); break;
    case PHASE.REST:    beep(550, 180); break;
    case PHASE.SET_REST:beep(440, 260); break;
    case PHASE.FINISH:  beep(1320, 300); setTimeout(() => beep(1320, 300), 350); break;
    default: break;
  }
}

function signalCountdown(sec) {
  if (!settings.sound) return;
  beep(sec === 1 ? 1200 : 800, 90, 0.18);
}

function vibrate(pattern) {
  if (!settings.vibration) return;
  if (navigator.vibrate) navigator.vibrate(pattern);
}

// ---------- Wake Lock ----------
async function requestWakeLock() {
  if (!('wakeLock' in navigator)) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch {
    wakeLock = null;
  }
}

async function releaseWakeLock() {
  if (wakeLock) {
    try { await wakeLock.release(); } catch {}
    wakeLock = null;
  }
}

// ---------- Screens ----------
function showScreen(name) {
  for (const key of Object.keys(screens)) {
    screens[key].classList.toggle('active', key === name);
  }
}

// ---------- Rendering ----------
function phaseClass(phase) {
  return `phase-${phase}`;
}

function renderSnapshot(s) {
  if (!s) return;
  const { phase, remainingMs, round, rounds, set, sets, phaseLabel } = s;

  // Подпись фазы
  if (phase === PHASE.IDLE) {
    els.phaseLabel.textContent = 'Готовность';
    els.phaseTime.textContent = formatMs(settings.prepare * 1000 || settings.work * 1000);
  } else {
    els.phaseLabel.textContent = phaseLabel || '';
    els.phaseTime.textContent = formatMs(remainingMs);
  }

  els.phaseLabel.className = 'phase-label ' + phaseClass(phase);
  els.progressFill.className = 'progress-fill ' + phaseClass(phase);
  els.progressFill.style.width = `${(s.totalProgress * 100).toFixed(2)}%`;

  els.metaRound.textContent = `${round}/${rounds}`;
  els.metaSet.textContent = `${set}/${sets}`;
  els.metaTotal.textContent = formatMs(s.totalRemainingMs);
}

function renderControls() {
  const s = timer ? timer._snapshot() : null;
  const idle = !timer || timer.isIdle || timer.isFinished;
  const running = timer && timer.isRunning;
  const paused = timer && timer.isPaused;

  els.btnStart.classList.toggle('hidden', !idle);
  els.btnPause.classList.toggle('hidden', idle || running);
  els.btnSkip.classList.toggle('hidden', idle);
  els.btnStop.classList.toggle('hidden', idle);
  els.btnPause.textContent = paused ? 'Продолжить' : 'Пауза';
}

// ---------- Timer lifecycle ----------
function createTimer() {
  if (timer) timer.destroy();
  timer = new TabataTimer(settings, {
    onTick: (s) => { renderSnapshot(s); },
    onPhaseChange: (s) => {
      signalPhase(s.phase);
      vibrate(s.phase === PHASE.WORK ? [40] : s.phase === PHASE.FINISH ? [60, 60, 60] : [20]);
      els.phaseTime.classList.remove('flash');
      void els.phaseTime.offsetWidth;
      els.phaseTime.classList.add('flash');
      renderControls();
    },
    onCountdown: (sec) => { signalCountdown(sec); vibrate(20); },
    onFinish: () => {
      releaseWakeLock();
      renderControls();
    },
    onStart: () => {
      ensureAudio();
      requestWakeLock();
      renderControls();
    },
    onPause: () => { renderControls(); },
    onResume: () => { renderControls(); },
    onStop: () => { releaseWakeLock(); renderControls(); },
  });
  renderSnapshot(timer._snapshot ? timer._snapshot() : null);
  renderControls();
}

// ---------- Settings form ----------
function fillSettingsForm() {
  const f = els.settingsForm;
  for (const key of ['prepare', 'work', 'rest', 'rounds', 'sets', 'setRest']) {
    f.elements[key].value = settings[key];
  }
  f.elements.sound.checked = !!settings.sound;
  f.elements.vibration.checked = !!settings.vibration;
  f.elements.autoUpdate.checked = !!settings.autoUpdate;
}

function readSettingsForm() {
  const f = els.settingsForm;
  const num = (el) => parseInt(el.value, 10);
  return normalizeSettings({
    prepare: num(f.elements.prepare),
    work: num(f.elements.work),
    rest: num(f.elements.rest),
    rounds: num(f.elements.rounds),
    sets: num(f.elements.sets),
    setRest: num(f.elements.setRest),
    sound: f.elements.sound.checked,
    vibration: f.elements.vibration.checked,
    autoUpdate: f.elements.autoUpdate.checked,
  });
}

function applySettings(next) {
  settings = normalizeSettings(next);
  saveSettings(settings);
  createTimer();
  updatePresetLabel();
}

function updatePresetLabel() {
  const p = activePresetId ? getPreset(activePresetId) : null;
  els.presetName.textContent = p ? p.name : 'Свои настройки';
}

// ---------- Presets UI ----------
function presetDetail(p) {
  const s = p.settings;
  return `${s.rounds}×${s.work}/${s.rest} · сетов ${s.sets} · отдых сета ${s.setRest}с`;
}

function renderPresets() {
  const presets = loadPresets();
  els.presetsList.innerHTML = '';
  for (const p of presets) {
    const li = document.createElement('li');
    li.className = 'preset-item' + (p.id === activePresetId ? ' active' : '');

    const info = document.createElement('div');
    info.className = 'preset-info';
    const title = document.createElement('div');
    title.className = 'preset-title';
    title.textContent = p.name;
    const detail = document.createElement('div');
    detail.className = 'preset-detail';
    detail.textContent = presetDetail(p);
    info.append(title, detail);
    info.addEventListener('click', () => {
      activePresetId = p.id;
      setActivePresetId(p.id);
      applySettings(p.settings);
      renderPresets();
      showScreen('timer');
    });

    const actions = document.createElement('div');
    actions.className = 'preset-actions';

    if (!p.builtin) {
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'icon-btn';
      del.textContent = '🗑';
      del.setAttribute('aria-label', 'Удалить');
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!confirm(`Удалить пресет «${p.name}»?`)) return;
        deletePreset(p.id);
        if (activePresetId === p.id) {
          activePresetId = null;
          setActivePresetId(null);
        }
        renderPresets();
        updatePresetLabel();
      });
      actions.appendChild(del);
    }

    li.append(info, actions);
    els.presetsList.appendChild(li);
  }
}

// ---------- Offline badge ----------
function updateOnlineStatus() {
  els.offlineBadge.classList.toggle('hidden', navigator.onLine);
}
window.addEventListener('online', updateOnlineStatus);
window.addEventListener('offline', updateOnlineStatus);

// ---------- Service worker update banner ----------
let swRegistration = null;
let bannerDismissed = false;

function showUpdateBanner() {
  if (settings.autoUpdate) {
    applyUpdate(swRegistration);
    return;
  }
  if (bannerDismissed) return;
  els.updateBanner.classList.remove('hidden');
}

function initSW() {
  registerSW({
    onUpdateAvailable: (registration) => {
      swRegistration = registration;
      showUpdateBanner();
    },
  });

  els.updateBtn.addEventListener('click', () => {
    if (swRegistration) applyUpdate(swRegistration);
    else window.location.reload();
  });
  els.updateDismiss.addEventListener('click', () => {
    bannerDismissed = true;
    els.updateBanner.classList.add('hidden');
  });
}

// ---------- Wiring ----------
function init() {
  fillSettingsForm();
  createTimer();
  updatePresetLabel();
  renderPresets();
  updateOnlineStatus();

  // Старт
  els.btnStart.addEventListener('click', () => {
    ensureAudio();
    createTimer();
    timer.start();
    renderControls();
  });
  els.btnPause.addEventListener('click', () => {
    if (!timer) return;
    if (timer.isPaused) timer.start();
    else timer.pause();
  });
  els.btnSkip.addEventListener('click', () => {
    timer?.skip();
  });
  els.btnStop.addEventListener('click', () => {
    timer?.stop();
  });

  // Навигация
  $('btn-settings').addEventListener('click', () => {
    fillSettingsForm();
    showScreen('settings');
  });
  $('btn-back-from-settings').addEventListener('click', () => {
    showScreen('timer');
  });
  $('btn-presets').addEventListener('click', () => {
    renderPresets();
    showScreen('presets');
  });
  $('btn-back-from-presets').addEventListener('click', () => {
    showScreen('timer');
  });

  // Сохранение настроек
  els.settingsForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const next = readSettingsForm();
    activePresetId = null;
    setActivePresetId(null);
    applySettings(next);
    showScreen('timer');
  });

  // Сохранить как пресет
  $('btn-save-as-preset').addEventListener('click', () => {
    const name = prompt('Название пресета:', 'Мой пресет');
    if (!name) return;
    const next = readSettingsForm();
    const preset = addPreset(name.trim() || 'Без названия', next);
    activePresetId = preset.id;
    setActivePresetId(preset.id);
    applySettings(preset.settings);
    renderPresets();
    showScreen('timer');
  });

  // При возврате из фона — обновляем online-статус и Wake Lock
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      updateOnlineStatus();
      if (timer && timer.isRunning) requestWakeLock();
    }
  });

  initSW();
}

// Сброс «стрелочных» значений при загрузке (на случай автозаполнения)
window.addEventListener('load', () => {
  document.querySelectorAll('input[type="number"]').forEach((el) => {
    el.addEventListener('blur', () => {
      const n = parseInt(el.value, 10);
      const min = parseInt(el.min, 10);
      const max = parseInt(el.max, 10);
      if (Number.isNaN(n)) el.value = el.min || 0;
      else el.value = Math.min(max, Math.max(min, n));
    });
  });
});

init();
