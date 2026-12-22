import { APP_STATE, applySandboxCommand } from './state.js';

async function fetchJson(url, options = {}, timeoutMs = 4500) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...options,
      signal: ctl.signal,
      credentials: 'same-origin'
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
    return { ok: res.ok, status: res.status, data };
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new Error(`Request timed out after ${timeoutMs} ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export function cleanLocalBase(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

export function isMixedContentBlocked(targetUrl) {
  return window.location.protocol === 'https:' && String(targetUrl).trim().toLowerCase().startsWith('http://');
}

// --- Cloud Same-Origin API ---
export async function checkHealth() {
  return fetchJson('/api/health');
}

export async function getSession() {
  return fetchJson('/api/auth/session');
}

export async function login(email, password) {
  return fetchJson('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password })
  });
}

export async function logout() {
  return fetchJson('/api/auth/logout', { method: 'POST' });
}

export async function setupAdmin({ displayName, email, password, setupKey }) {
  return fetchJson('/api/auth/setup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ displayName, email, password, setupKey })
  });
}

export async function fetchCloudState(deviceId) {
  return fetchJson(`/api/dashboard/state?device_id=${encodeURIComponent(deviceId)}`);
}

export async function fetchCloudHistory(deviceId, hours = 24, limit = 200) {
  return fetchJson(`/api/dashboard/history?device_id=${encodeURIComponent(deviceId)}&hours=${hours}&limit=${limit}`);
}

export async function fetchCloudDevice(deviceId) {
  return fetchJson(`/api/dashboard/device?device_id=${encodeURIComponent(deviceId)}`);
}

export async function sendCloudCommand(deviceId, commandType, payload = {}) {
  return fetchJson('/api/dashboard/commands', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      device_id: deviceId,
      command_type: commandType,
      payload
    })
  });
}

// --- Saved Locations & Saved Routes API ---
export async function fetchCloudLocations(deviceId) {
  return fetchJson(`/api/dashboard/locations?device_id=${encodeURIComponent(deviceId)}`);
}

export async function saveCloudLocation(deviceId, payload) {
  return fetchJson('/api/dashboard/locations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ device_id: deviceId, ...payload })
  });
}

export async function updateCloudLocation(deviceId, id, payload) {
  return fetchJson(`/api/dashboard/locations?id=${encodeURIComponent(id)}&device_id=${encodeURIComponent(deviceId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ device_id: deviceId, ...payload })
  });
}

export async function deleteCloudLocation(deviceId, id) {
  return fetchJson(`/api/dashboard/locations?id=${encodeURIComponent(id)}&device_id=${encodeURIComponent(deviceId)}`, {
    method: 'DELETE'
  });
}

export async function fetchCloudRoutes(deviceId) {
  return fetchJson(`/api/dashboard/routes?device_id=${encodeURIComponent(deviceId)}`);
}

export async function saveCloudRoute(deviceId, payload) {
  return fetchJson('/api/dashboard/routes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ device_id: deviceId, ...payload })
  });
}

export async function updateCloudRoute(deviceId, id, payload) {
  return fetchJson(`/api/dashboard/routes?id=${encodeURIComponent(id)}&device_id=${encodeURIComponent(deviceId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ device_id: deviceId, ...payload })
  });
}

export async function deleteCloudRoute(deviceId, id) {
  return fetchJson(`/api/dashboard/routes?id=${encodeURIComponent(id)}&device_id=${encodeURIComponent(deviceId)}`, {
    method: 'DELETE'
  });
}

export async function ackCloudObstacleEvent(deviceId, eventId) {
  return fetchJson('/api/dashboard/obstacle-ack', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ device_id: deviceId, event_id: eventId })
  });
}

// --- Local LAN ESP32 HTTP Mode ---
export async function fetchLocalData(baseUrl) {
  const base = cleanLocalBase(baseUrl);
  if (!base) throw new Error('Local ESP32 URL not configured');
  if (isMixedContentBlocked(base)) {
    throw new Error('Blocked by browser HTTPS mixed-content policy. Use Mode B (Remote Cloud) or open over HTTP on local LAN.');
  }
  return fetchJson(`${base}/data`, {}, 3000);
}

export async function sendLocalCommand(baseUrl, commandType, payload = {}) {
  const base = cleanLocalBase(baseUrl);
  if (!base) throw new Error('Local ESP32 URL not configured');
  if (isMixedContentBlocked(base)) {
    throw new Error('Blocked by browser HTTPS mixed-content policy.');
  }

  let path = '';
  if (commandType === 'move') {
    path = `/move?dir=${encodeURIComponent(payload.dir || 'S')}`;
  } else if (commandType === 'stop') {
    path = '/stop';
  } else if (commandType === 'cancel') {
    path = '/cancel';
  } else if (commandType === 'start') {
    path = '/start';
  } else if (commandType === 'pause') {
    path = '/pause';
  } else if (commandType === 'resume') {
    path = '/resume';
  } else if (commandType === 'goto') {
    const home = payload.home ? '&home=1' : '';
    path = `/goto?lat=${encodeURIComponent(payload.lat)}&lng=${encodeURIComponent(payload.lng)}${home}`;
  } else if (commandType === 'route') {
    const pts = (payload.pts || []).map((p) => `${p.lat},${p.lng}`).join(';');
    const home = payload.home ? '&home=1' : '';
    const stage = payload.auto_start === false ? '&stage=1' : '';
    path = `/route?pts=${encodeURIComponent(pts)}${home}${stage}`;
  } else {
    throw new Error(`Unsupported local command: ${commandType}`);
  }

  return fetchJson(`${base}${path}`, {}, 3500);
}

// --- Unified Dispatch (Explicitly follows APP_STATE.settings.mode, never silent fallback) ---
export async function dispatchRobotCommand(commandType, payload = {}) {
  if (APP_STATE.demoPreview) {
    applySandboxCommand(commandType, payload);
    window.dispatchEvent(new CustomEvent('igris:sandbox-tick'));
    return {
      ok: true,
      status: 200,
      data: {
        ok: true,
        preview: true,
        sandbox_loopback: true,
        command_type: commandType,
        payload,
        note: 'Test Sandbox loopback only — no physical robot command transmitted'
      }
    };
  }

  if (APP_STATE.settings.mode === 'local') {
    return sendLocalCommand(APP_STATE.settings.localUrl, commandType, payload);
  }
  return sendCloudCommand(APP_STATE.settings.deviceId, commandType, payload);
}
