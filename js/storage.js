// Работа с localStorage: настройки, пресеты, состояние.

const SETTINGS_KEY = 'tabata.settings.v1';
const PRESETS_KEY = 'tabata.presets.v1';
const ACTIVE_PRESET_KEY = 'tabata.activePreset.v1';

export const DEFAULT_SETTINGS = {
  prepare: 10,
  work: 20,
  rest: 10,
  rounds: 8,
  sets: 1,
  setRest: 60,
  sound: true,
  vibration: true,
  autoUpdate: false,
};

// Валидация и нормализация настроек — чтобы мусор в localStorage не ломал таймер.
export function normalizeSettings(raw) {
  const s = { ...DEFAULT_SETTINGS, ...(raw || {}) };
  const clampInt = (v, min, max, def) => {
    const n = parseInt(v, 10);
    if (Number.isNaN(n)) return def;
    return Math.min(max, Math.max(min, n));
  };
  return {
    prepare: clampInt(s.prepare, 0, 300, DEFAULT_SETTINGS.prepare),
    work: clampInt(s.work, 1, 3600, DEFAULT_SETTINGS.work),
    rest: clampInt(s.rest, 0, 3600, DEFAULT_SETTINGS.rest),
    rounds: clampInt(s.rounds, 1, 99, DEFAULT_SETTINGS.rounds),
    sets: clampInt(s.sets, 1, 99, DEFAULT_SETTINGS.sets),
    setRest: clampInt(s.setRest, 0, 3600, DEFAULT_SETTINGS.setRest),
    sound: !!s.sound,
    vibration: !!s.vibration,
    autoUpdate: !!s.autoUpdate,
  };
}

export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    return normalizeSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(normalizeSettings(settings)));
  } catch {
    // localStorage может быть недоступен (приватный режим и т.п.) — молча игнорим
  }
}

// ---------- Пресеты ----------

function genId() {
  return 'p_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

function loadPresetsRaw() {
  try {
    const raw = localStorage.getItem(PRESETS_KEY);
    if (!raw) return null;
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return null;
    return arr.filter(
      (p) => p && typeof p.id === 'string' && typeof p.name === 'string' && p.settings
    );
  } catch {
    return null;
  }
}

export function loadPresets() {
  const stored = loadPresetsRaw();
  if (stored && stored.length) {
    return stored.map((p) => ({ ...p, settings: normalizeSettings(p.settings) }));
  }
  // Первый запуск — создаём дефолтный пресет.
  const defaults = [
    {
      id: 'default-tabata',
      name: 'Табата 8×20/10',
      settings: { ...DEFAULT_SETTINGS },
      builtin: true,
    },
  ];
  savePresets(defaults);
  return defaults;
}

export function savePresets(presets) {
  try {
    localStorage.setItem(PRESETS_KEY, JSON.stringify(presets));
  } catch {
    /* ignore */
  }
}

export function addPreset(name, settings) {
  const presets = loadPresets();
  const preset = {
    id: genId(),
    name: String(name || 'Без названия').slice(0, 60),
    settings: normalizeSettings(settings),
    builtin: false,
  };
  presets.push(preset);
  savePresets(presets);
  return preset;
}

export function updatePreset(id, patch) {
  const presets = loadPresets();
  const idx = presets.findIndex((p) => p.id === id);
  if (idx === -1) return null;
  presets[idx] = {
    ...presets[idx],
    ...patch,
    settings: patch.settings
      ? normalizeSettings(patch.settings)
      : presets[idx].settings,
  };
  savePresets(presets);
  return presets[idx];
}

export function deletePreset(id) {
  const presets = loadPresets();
  const filtered = presets.filter((p) => p.id !== id || p.builtin);
  savePresets(filtered);
  return filtered;
}

export function getPreset(id) {
  return loadPresets().find((p) => p.id === id) || null;
}

export function setActivePresetId(id) {
  try {
    if (id) localStorage.setItem(ACTIVE_PRESET_KEY, id);
    else localStorage.removeItem(ACTIVE_PRESET_KEY);
  } catch {
    /* ignore */
  }
}

export function getActivePresetId() {
  try {
    return localStorage.getItem(ACTIVE_PRESET_KEY);
  } catch {
    return null;
  }
}
