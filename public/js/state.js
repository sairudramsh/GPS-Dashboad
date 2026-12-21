import { loadSettings, saveSettings, DEFAULT_THRESHOLDS } from './config.js';

export const APP_STATE = {
  settings: loadSettings(),
  cloudConfigured: null, // null | true | false
  auth: {
    authenticated: false,
    user: null
  },
  demoPreview: false,
  demoScenario: 'patrol',
  simState: {
    motion: 'F',
    navState: 'driving',
    navActive: true,
    lat: 17.4412,
    lng: 78.3910,
    targetLat: 17.4415,
    targetLng: 78.3914,
    wpTotal: 3,
    wpIndex: 1,
    wpReached: 1
  },
  online: false,
  lastSeenAt: null,
  lastTelemetry: null,
  lastValid: {
    temperature: null,
    humidity: null,
    gas_percent: null,
    soil_percent: null
  },
  history: [],      // Recent telemetry samples for live charts & CSV
  cloudHistory: [], // Analytics history rows
  commands: [],
  events: [],
  notifications: [],
  diagResults: {},
  diagHistory: [],
  estop: {
    active: false,
    awaitingConfirm: false
  }
};

export function persistSettings(patch) {
  APP_STATE.settings = { ...APP_STATE.settings, ...patch };
  saveSettings(APP_STATE.settings);
}

export function persistThresholds(patch) {
  APP_STATE.settings.thresholds = { ...APP_STATE.settings.thresholds, ...patch };
  saveSettings(APP_STATE.settings);
}

export function resetDefaultThresholds() {
  APP_STATE.settings.thresholds = { ...DEFAULT_THRESHOLDS };
  saveSettings(APP_STATE.settings);
}

export function addLocalEvent(severity, category, title, message) {
  const item = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    created_at: new Date().toISOString(),
    severity,
    category,
    title,
    message
  };
  APP_STATE.events.unshift(item);
  if (APP_STATE.events.length > 200) APP_STATE.events.pop();
  APP_STATE.notifications.unshift(item);
  if (APP_STATE.notifications.length > 50) APP_STATE.notifications.pop();
  return item;
}

export function resetSandboxState() {
  APP_STATE.demoScenario = 'patrol';
  APP_STATE.simState = {
    motion: 'F',
    navState: 'driving',
    navActive: true,
    lat: 17.4412,
    lng: 78.3910,
    targetLat: 17.4415,
    targetLng: 78.3914,
    wpTotal: 3,
    wpIndex: 1,
    wpReached: 1
  };
}

export function applySandboxCommand(commandType, payload = {}) {
  const s = APP_STATE.simState;
  if (commandType === 'stop') {
    s.motion = 'S';
    s.navState = 'idle';
    s.navActive = false;
  } else if (commandType === 'cancel') {
    s.motion = 'S';
    s.navState = 'idle';
    s.navActive = false;
    s.wpTotal = 0;
    s.wpIndex = 0;
    s.wpReached = 0;
  } else if (commandType === 'move') {
    const dir = String(payload.dir || 'S').toUpperCase();
    s.motion = ['F', 'B', 'L', 'R', 'S'].includes(dir) ? dir : 'S';
    s.navState = 'idle';
    s.navActive = false;
  } else if (commandType === 'goto') {
    s.motion = 'F';
    s.navState = 'driving';
    s.navActive = true;
    s.targetLat = Number(payload.lat) || s.targetLat;
    s.targetLng = Number(payload.lng) || s.targetLng;
    s.wpTotal = payload.home ? 2 : 1;
    s.wpIndex = 0;
    s.wpReached = 0;
  } else if (commandType === 'route') {
    const pts = Array.isArray(payload.pts) ? payload.pts : [];
    s.motion = 'F';
    s.navState = 'driving';
    s.navActive = true;
    if (pts[0]) {
      s.targetLat = Number(pts[0].lat) || s.targetLat;
      s.targetLng = Number(pts[0].lng) || s.targetLng;
    }
    s.wpTotal = pts.length + (payload.home ? 1 : 0);
    s.wpIndex = 0;
    s.wpReached = 0;
  }

  APP_STATE.commands.unshift({
    created_at: new Date().toISOString(),
    command_type: commandType,
    payload,
    status: 'completed',
    issued_by_email: 'test-sandbox'
  });
  if (APP_STATE.commands.length > 60) APP_STATE.commands.pop();
}

export function formatTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function exportCsv(filename, columns, rows) {
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [columns.map(esc).join(',')];
  for (const row of rows) {
    lines.push(row.map(esc).join(','));
  }
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

let audioCtx = null;
export function playObstacleTone() {
  if (!APP_STATE.settings.audioAlert) return;
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    if (!audioCtx) audioCtx = new Ctx();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'triangle';
    osc.frequency.value = 680;
    gain.gain.value = 0.08;
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + 0.14);
  } catch {
    // Ignore autoplay restriction
  }
}
