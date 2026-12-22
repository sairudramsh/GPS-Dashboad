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
  obstacleHistory: [],
  savedLocations: [],
  savedRoutes: [],
  activeRoute: {
    id: null,
    name: '',
    waypoints: [],
    returnHome: false,
    lifecycle: 'idle',
    lastCommandId: null
  },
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
    missionDone: false,
    staged: false,
    lat: 17.4412,
    lng: 78.3910,
    targetLat: 17.4415,
    targetLng: 78.3914,
    pts: [{ lat: 17.4415, lng: 78.3914 }],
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
    s.missionDone = false;
  } else if (commandType === 'cancel') {
    s.motion = 'S';
    s.navState = 'idle';
    s.navActive = false;
    s.missionDone = false;
    s.staged = false;
    s.wpTotal = 0;
    s.wpIndex = 0;
    s.wpReached = 0;
  } else if (commandType === 'pause') {
    s.motion = 'S';
    s.navState = 'paused';
    s.navActive = false;
  } else if (commandType === 'resume' || commandType === 'start') {
    s.motion = 'F';
    s.navState = 'driving';
    s.navActive = true;
    s.staged = false;
    s.missionDone = false;
    if (!s.wpTotal && Array.isArray(s.pts) && s.pts.length) {
      s.wpTotal = s.pts.length;
      s.wpIndex = 0;
      s.wpReached = 0;
    }
  } else if (commandType === 'move') {
    const dir = String(payload.dir || 'S').toUpperCase();
    s.motion = ['F', 'B', 'L', 'R', 'S'].includes(dir) ? dir : 'S';
    s.navState = 'idle';
    s.navActive = false;
  } else if (commandType === 'goto') {
    s.motion = 'F';
    s.navState = 'driving';
    s.navActive = true;
    s.missionDone = false;
    s.targetLat = Number(payload.lat) || s.targetLat;
    s.targetLng = Number(payload.lng) || s.targetLng;
    s.pts = [{ lat: s.targetLat, lng: s.targetLng }];
    s.wpTotal = payload.home ? 2 : 1;
    s.wpIndex = 0;
    s.wpReached = 0;
  } else if (commandType === 'route') {
    const pts = Array.isArray(payload.pts) ? payload.pts : [];
    s.pts = pts.map((p) => ({ lat: Number(p.lat), lng: Number(p.lng) }));
    s.wpTotal = pts.length + (payload.home ? 1 : 0);
    s.wpIndex = 0;
    s.wpReached = 0;
    s.missionDone = false;
    if (pts[0]) {
      s.targetLat = Number(pts[0].lat) || s.targetLat;
      s.targetLng = Number(pts[0].lng) || s.targetLng;
    }
    if (payload.auto_start === false) {
      s.motion = 'S';
      s.navState = 'idle';
      s.navActive = false;
      s.staged = true;
    } else {
      s.motion = 'F';
      s.navState = 'driving';
      s.navActive = true;
      s.staged = false;
    }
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
let lastToneAt = 0;

export async function unlockAudioContext() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    if (!audioCtx) audioCtx = new Ctx();
    if (audioCtx.state === 'suspended') {
      await audioCtx.resume();
    }
    return audioCtx;
  } catch {
    return null;
  }
}

export async function playWarningTone(severity = 'warn', { force = false } = {}) {
  if (!force && !APP_STATE.settings.audioAlert) return false;
  const nowMs = Date.now();
  if (!force && nowMs - lastToneAt < 900) return false;
  lastToneAt = nowMs;

  const ctx = await unlockAudioContext();
  if (!ctx || ctx.state !== 'running') return false;

  try {
    const base = ctx.currentTime + 0.02;
    const isDanger = severity === 'danger' || severity === 'critical';
    const notes = isDanger
      ? [{ f: 920, d: 0.16, gap: 0.2 }, { f: 680, d: 0.16, gap: 0.2 }, { f: 920, d: 0.22, gap: 0 }]
      : severity === 'ok'
        ? [{ f: 523, d: 0.1, gap: 0.12 }, { f: 659, d: 0.14, gap: 0 }]
        : [{ f: 620, d: 0.15, gap: 0.19 }, { f: 460, d: 0.18, gap: 0 }];

    let offset = 0;
    for (const n of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = isDanger ? 'square' : 'triangle';
      osc.frequency.value = n.f;
      gain.gain.setValueAtTime(0.001, base + offset);
      gain.gain.linearRampToValueAtTime(isDanger ? 0.28 : 0.24, base + offset + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, base + offset + n.d);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(base + offset);
      osc.stop(base + offset + n.d + 0.02);
      offset += n.gap || n.d;
    }
    return true;
  } catch {
    return false;
  }
}

export function playObstacleTone() {
  playWarningTone('danger');
}
