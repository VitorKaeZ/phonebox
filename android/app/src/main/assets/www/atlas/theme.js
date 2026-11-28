// AtlasOS / GVI OS 3C preferences (localStorage stores ONLY user preferences, never conversation content).
const KEYS = {
  palette: 'pb-atlas-palette',
  mascot: 'pb-atlas-mascot',
  sound: 'pb-atlas-sound',
  volume: 'pb-atlas-volume',
};

export const MASCOTS = [
  { id: 'atlas', name: 'Srta. Atlas', desc: 'Guia holográfica clássica do AtlasOS' },
  { id: 'selo', name: 'Selo GVI', desc: 'Emblema geométrico em nuvem de pontos' },
  { id: 'rosa', name: 'Dona Rosa', desc: 'Rosa dos ventos 3D com bússola ativa' },
];

export const PALETTES = [
  { id: 'gvi', name: 'GVI OS', desc: 'Grafite técnico com esmeralda e âmbar' },
  { id: 'atlas', name: 'AtlasOS', desc: 'Obsidiana com cobre Atlas e ciano' },
];

function readStr(key, allowed, fallback) {
  try {
    const v = localStorage.getItem(key);
    return allowed.includes(v) ? v : fallback;
  } catch (_) {
    return fallback;
  }
}

function readBool(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    if (v === '1' || v === 'true') return true;
    if (v === '0' || v === 'false') return false;
    return fallback;
  } catch (_) {
    return fallback;
  }
}

function readVol(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null || raw === '') return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(0, Math.min(100, Math.round(n / 5) * 5));
  } catch (_) {
    return fallback;
  }
}

const state = {
  palette: readStr(KEYS.palette, ['gvi', 'atlas'], 'gvi'),
  mascot: readStr(KEYS.mascot, ['atlas', 'selo', 'rosa'], 'atlas'),
  soundEnabled: readBool(KEYS.sound, false), // Spec 1 Phase 8: default OFF
  volume: readVol(KEYS.volume, 60),          // Spec 1 Phase 8: default 60, step 5
};

const listeners = new Set();
const notify = () => {
  document.documentElement.dataset.atlasPalette = state.palette;
  for (const fn of listeners) {
    try { fn({ ...state }); } catch (e) { console.error(e); }
  }
};

document.documentElement.dataset.atlasPalette = state.palette;

export const atlasPrefs = {
  get() { return { ...state }; },
  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  setPalette(palette) {
    if (palette !== 'gvi' && palette !== 'atlas') return;
    if (state.palette === palette) return;
    state.palette = palette;
    try { localStorage.setItem(KEYS.palette, palette); } catch (_) {}
    notify();
  },
  setMascot(mascot) {
    if (!['atlas', 'selo', 'rosa'].includes(mascot)) return;
    if (state.mascot === mascot) return;
    state.mascot = mascot;
    try { localStorage.setItem(KEYS.mascot, mascot); } catch (_) {}
    notify();
  },
  setSoundEnabled(on) {
    const next = Boolean(on);
    if (state.soundEnabled === next) return;
    state.soundEnabled = next;
    try { localStorage.setItem(KEYS.sound, next ? '1' : '0'); } catch (_) {}
    notify();
  },
  setVolume(vol) {
    const clamped = Math.max(0, Math.min(100, Math.round(Number(vol) / 5) * 5));
    if (state.volume === clamped) return;
    state.volume = clamped;
    try { localStorage.setItem(KEYS.volume, String(clamped)); } catch (_) {}
    notify();
  },
};

// VisualFrame theme tokens (aligned 1:1 with visual-theme.ts in gvi_painel-atlas-chat).
const VISUAL_PLACEHOLDER = '<style id="atlas-theme"></style>';
const PANEL_TOKEN_FOR = {
  '--bg': '--at-stock',
  '--surface': '--at-plate',
  '--surface-2': '--at-sunk',
  '--ink': '--at-ink',
  '--muted': '--at-ink-2',
  '--line': '--at-rule',
  '--primary': '--at-stage',
  '--accent': '--at-ember',
  '--danger': '--at-exceed',
  '--success': '--at-stage',
  '--warning': '--at-attention',
  '--chart-1': '--at-stage',
  '--chart-2': '--at-attention',
  '--chart-3': '--at-exceed',
  '--chart-4': '--at-ink-2',
  '--chart-5': '--at-ember',
  '--chart-6': '--at-ink-3',
  '--radius-md': '--at-radius-md',
};

export function readVisualThemeTokens() {
  const style = getComputedStyle(document.documentElement);
  const tokens = {};
  for (const [visual, panel] of Object.entries(PANEL_TOKEN_FOR)) {
    const val = style.getPropertyValue(panel).trim();
    if (val) tokens[visual] = val;
  }
  return tokens;
}

export function themedVisualHtml(html) {
  if (!html || !html.includes(VISUAL_PLACEHOLDER)) return html || '';
  const tokens = readVisualThemeTokens();
  const vars = Object.entries(tokens)
    .map(([name, value]) => `${name}:${String(value).replace(/[<>]/g, '')};`)
    .join('');
  return html.replace(VISUAL_PLACEHOLDER, () => `<style id="atlas-theme">:root{${vars}}</style>`);
}

export function readVisualMessage(data) {
  if (!data || typeof data !== 'object') return null;
  if (data.source !== 'atlas-visual') return null;
  if (data.type === 'ready') return { type: 'ready' };
  if (data.type === 'height' && typeof data.value === 'number' && Number.isFinite(data.value)) {
    return { type: 'height', value: data.value };
  }
  if (data.type === 'error' && typeof data.message === 'string') {
    return { type: 'error', message: data.message.slice(0, 300) };
  }
  return null;
}
