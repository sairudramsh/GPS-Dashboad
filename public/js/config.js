export const HARDWARE_SPEC = {
  projectTitle: 'GPS-Controlled Environmental Monitoring Robotic System Based on IoT and ESP32',
  productName: 'IGRIS — Robotic Environmental Monitoring System',
  mcu: 'ESP32 DevKit V1 (ESP32-WROOM-32)',
  camera: 'ESP32-CAM (Independent Wi-Fi Module)',
  obstacleThresholdCm: 25,
  maxWaypoints: 20,
  manualTimeoutMs: 2000,
  holdRefreshMs: 400
};

export const DEFAULT_THRESHOLDS = {
  tempHigh: 40,
  humHigh: 85,
  gasHigh: 65,
  soilLow: 20,
  obstacleWarnCm: 45,
  staleSec: 15
};

export const DEFAULT_SETTINGS = {
  mode: 'cloud', // 'cloud' | 'local'
  localUrl: 'http://192.168.1.50',
  deviceId: 'igris-esp32-01',
  camStreamUrl: '',
  theme: 'gold',
  toasts: true,
  audioAlert: true,
  thresholds: { ...DEFAULT_THRESHOLDS }
};

const STORAGE_KEY = 'igris_dashboard_settings_v3';
const LEGACY_STORAGE_KEY = 'igris_dashboard_settings_v2';

export function loadSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        ...DEFAULT_SETTINGS,
        ...parsed,
        thresholds: { ...DEFAULT_THRESHOLDS, ...(parsed.thresholds || {}) }
      };
    }
    // Migrate previous v2 settings while upgrading default audioAlert -> true
    const legacyRaw = localStorage.getItem(LEGACY_STORAGE_KEY);
    if (legacyRaw) {
      const legacy = JSON.parse(legacyRaw);
      const migrated = {
        ...DEFAULT_SETTINGS,
        ...legacy,
        audioAlert: true,
        thresholds: { ...DEFAULT_THRESHOLDS, ...(legacy.thresholds || {}) }
      };
      saveSettings(migrated);
      return migrated;
    }
    return structuredClone(DEFAULT_SETTINGS);
  } catch {
    return structuredClone(DEFAULT_SETTINGS);
  }
}

export function saveSettings(settings) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors
  }
}
