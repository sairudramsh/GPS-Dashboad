import { HARDWARE_SPEC } from './config.js';
import { APP_STATE, addLocalEvent } from './state.js';
import { dispatchRobotCommand } from './api.js';

let map = null;
let robotMarker = null;
let targetMarker = null;
let trailLayer = null;
let routeLayer = null;
let wpLayer = null;

const waypoints = [];
const trailCoords = [];
let pickMode = false;
let notifyFn = () => {};

function makePin(color, label) {
  return L.divIcon({
    className: '',
    html: `<div style="width:24px;height:24px;border-radius:50% 50% 50% 0;transform:rotate(-45deg);background:${color};border:2px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,0.55);display:grid;place-items:center;"><span style="transform:rotate(45deg);color:#fff;font:700 11px sans-serif;">${label}</span></div>`,
    iconSize: [24, 24],
    iconAnchor: [12, 24]
  });
}

function renderWaypoints() {
  const list = document.getElementById('wpList');
  const countEl = document.getElementById('wpCountLabel');
  if (countEl) countEl.textContent = String(waypoints.length);

  if (wpLayer) {
    wpLayer.clearLayers();
    waypoints.forEach((wp, idx) => {
      L.marker([wp.lat, wp.lng], { icon: makePin('#d4af37', String(idx + 1)) }).addTo(wpLayer);
    });
  }
  if (routeLayer) {
    routeLayer.setLatLngs(waypoints.map((w) => [w.lat, w.lng]));
  }

  if (!list) return;
  list.innerHTML = '';
  if (waypoints.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'muted-label';
    empty.textContent = 'No waypoints added (click map or enter coordinates).';
    list.appendChild(empty);
    return;
  }

  waypoints.forEach((wp, idx) => {
    const li = document.createElement('li');
    const span = document.createElement('span');
    span.className = 'mono';
    span.textContent = `#${idx + 1}  ${wp.lat.toFixed(6)}, ${wp.lng.toFixed(6)}`;
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'btn btn-ghost btn-xs';
    rm.textContent = 'Remove';
    rm.onclick = () => {
      waypoints.splice(idx, 1);
      renderWaypoints();
    };
    li.append(span, rm);
    list.appendChild(li);
  });
}

function addWaypoint(lat, lng) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180 || (lat === 0 && lng === 0)) {
    notifyFn('Invalid coordinates', 'Enter valid non-zero latitude (-90..90) and longitude (-180..180).', 'warn');
    return;
  }
  if (waypoints.length >= HARDWARE_SPEC.maxWaypoints) {
    notifyFn('Waypoint limit reached', `Firmware supports a maximum of ${HARDWARE_SPEC.maxWaypoints} waypoints.`, 'warn');
    return;
  }
  waypoints.push({ lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) });
  renderWaypoints();
}

export function initGpsMap(onNotify) {
  if (typeof onNotify === 'function') notifyFn = onNotify;
  const host = document.getElementById('gpsMap');
  if (!host || !window.L) return;

  map = L.map(host).setView([17.4412, 78.3910], 16);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '© OpenStreetMap contributors'
  }).addTo(map);

  trailLayer = L.polyline([], { color: '#22d3ee', weight: 4, opacity: 0.85 }).addTo(map);
  routeLayer = L.polyline([], { color: '#d4af37', weight: 3, dashArray: '6 6' }).addTo(map);
  wpLayer = L.layerGroup().addTo(map);

  const pickBtn = document.getElementById('mapPickBtn');
  const togglePick = (val) => {
    pickMode = val;
    if (pickBtn) {
      pickBtn.textContent = pickMode ? 'Picking Enabled (Click Map)' : 'Click Map: Add Waypoint';
      pickBtn.className = pickMode ? 'btn btn-gold btn-sm' : 'btn btn-ghost btn-sm';
    }
    host.style.cursor = pickMode ? 'crosshair' : '';
  };

  if (pickBtn) pickBtn.onclick = () => togglePick(!pickMode);
  map.on('click', (e) => {
    if (!pickMode) return;
    addWaypoint(e.latlng.lat, e.latlng.lng);
  });

  document.getElementById('addCoordBtn')?.addEventListener('click', () => {
    const lat = Number(document.getElementById('manualLat')?.value);
    const lng = Number(document.getElementById('manualLng')?.value);
    addWaypoint(lat, lng);
  });

  document.getElementById('clearWpsBtn')?.addEventListener('click', () => {
    waypoints.length = 0;
    renderWaypoints();
  });

  document.getElementById('mapCenterRobotBtn')?.addEventListener('click', () => {
    const t = APP_STATE.lastTelemetry;
    if (t?.gps?.valid) {
      map.setView([t.gps.lat, t.gps.lng], Math.max(map.getZoom(), 17));
    } else {
      notifyFn('No valid GPS fix', 'Robot position cannot be centered while GPS validity is false.', 'warn');
    }
  });

  document.getElementById('startGotoBtn')?.addEventListener('click', async () => {
    if (waypoints.length === 0) {
      notifyFn('Destination missing', 'Add at least 1 waypoint first.', 'warn');
      return;
    }
    const home = Boolean(document.getElementById('mapReturnHome')?.checked);
    const dest = waypoints[0];
    try {
      const res = await dispatchRobotCommand('goto', { lat: dest.lat, lng: dest.lng, home });
      if (!res.ok) throw new Error(res.data?.error || `HTTP ${res.status}`);
      addLocalEvent('info', 'navigation', 'Goto command sent', `Target ${dest.lat}, ${dest.lng} (home=${home ? 1 : 0})`);
      notifyFn('Goto mission sent', `Target: ${dest.lat}, ${dest.lng}`, 'ok');
    } catch (err) {
      notifyFn('Goto failed', err.message, 'danger');
    }
  });

  document.getElementById('startRouteBtn')?.addEventListener('click', async () => {
    if (waypoints.length === 0) {
      notifyFn('Route empty', 'Add 1 to 20 waypoints before starting a route.', 'warn');
      return;
    }
    const home = Boolean(document.getElementById('mapReturnHome')?.checked);
    try {
      const res = await dispatchRobotCommand('route', { pts: waypoints, home });
      if (!res.ok) throw new Error(res.data?.error || `HTTP ${res.status}`);
      addLocalEvent('info', 'navigation', 'Route mission sent', `${waypoints.length} waypoints (home=${home ? 1 : 0})`);
      notifyFn('Route mission sent', `${waypoints.length} waypoints queued.`, 'ok');
    } catch (err) {
      notifyFn('Route failed', err.message, 'danger');
    }
  });

  document.getElementById('cancelMissionBtn')?.addEventListener('click', async () => {
    try {
      const res = await dispatchRobotCommand('cancel', {});
      if (!res.ok) throw new Error(res.data?.error || `HTTP ${res.status}`);
      addLocalEvent('warn', 'navigation', 'Mission cancelled', 'Operator sent /cancel');
      notifyFn('Mission cancelled', 'Navigation stopped.', 'warn');
    } catch (err) {
      notifyFn('Cancel failed', err.message, 'danger');
    }
  });

  renderWaypoints();
}

export function invalidateGpsMap() {
  if (map) setTimeout(() => map.invalidateSize(), 60);
}

export function getGpsStatusState(telemetry, online) {
  if (!online || !telemetry || !telemetry.gps) {
    return { label: 'GPS SIGNAL LOST', tone: 'danger' };
  }
  if (telemetry.gps.valid) {
    return { label: 'FIX ACQUIRED', tone: 'ok' };
  }
  return { label: 'SEARCHING FOR SATELLITES', tone: 'warn' };
}

export function updateGpsView(telemetry, online) {
  const status = getGpsStatusState(telemetry, online);
  const badge = document.getElementById('gpsStateBadge');
  if (badge) {
    badge.textContent = status.label;
    badge.className = `state-pill ${status.tone}`;
  }

  const gps = telemetry?.gps;
  const nav = telemetry?.nav;
  const valid = Boolean(online && gps?.valid);

  document.getElementById('gpsValidTxt').textContent = online ? String(Boolean(gps?.valid)) : 'false (offline)';
  document.getElementById('gpsLatTxt').textContent = valid ? gps.lat.toFixed(6) : 'UNAVAILABLE (no fix)';
  document.getElementById('gpsLngTxt').textContent = valid ? gps.lng.toFixed(6) : 'UNAVAILABLE (no fix)';
  document.getElementById('gpsSatTxt').textContent = online ? String(gps?.satellites ?? 0) : '—';
  document.getElementById('gpsSpeedTxt').textContent = online ? `${Number(gps?.speed_kmph ?? 0).toFixed(1)} km/h` : '—';
  document.getElementById('gpsAltTxt').textContent = online ? `${Number(gps?.altitude_m ?? 0).toFixed(1)} m` : '—';
  document.getElementById('gpsHeadingTxt').textContent =
    online && nav?.heading !== null && nav?.heading !== undefined ? `${nav.heading}° (GPS course)` : 'Unavailable (moving course needed)';
  document.getElementById('gpsNavStateTxt').textContent = online && nav?.state ? nav.state : 'offline';

  if (online && nav?.active && Number.isFinite(nav.target_lat) && Number.isFinite(nav.target_lng)) {
    document.getElementById('gpsTargetTxt').textContent = `${nav.target_lat.toFixed(6)}, ${nav.target_lng.toFixed(6)}`;
    document.getElementById('gpsDistBearTxt').textContent = `${nav.distance_m ?? '—'} m · ${nav.bearing ?? '—'}°`;
  } else {
    document.getElementById('gpsTargetTxt').textContent = '—';
    document.getElementById('gpsDistBearTxt').textContent = '—';
  }

  document.getElementById('gpsProgressTxt').textContent = online && nav
    ? `${nav.wp_reached ?? 0} reached / ${nav.wp_total ?? 0} total (idx ${nav.wp_index ?? 0})`
    : '0 reached / 0 total';

  if (!map) return;

  if (valid) {
    const pos = [gps.lat, gps.lng];
    if (!robotMarker) {
      robotMarker = L.marker(pos, { icon: makePin('#22d3ee', 'R'), zIndexOffset: 1000 }).addTo(map);
    } else {
      robotMarker.setLatLng(pos);
    }
    const prev = trailCoords[trailCoords.length - 1];
    if (!prev || prev[0] !== pos[0] || prev[1] !== pos[1]) {
      trailCoords.push(pos);
      if (trailCoords.length > 500) trailCoords.shift();
      trailLayer?.setLatLngs(trailCoords);
    }
    if (document.getElementById('mapFollowRobot')?.checked) {
      map.panTo(pos);
    }
  } else if (robotMarker) {
    // Do not display a stale/invalid robot coordinate when gps.valid is false
    map.removeLayer(robotMarker);
    robotMarker = null;
  }

  if (online && nav?.active && Number.isFinite(nav.target_lat) && Number.isFinite(nav.target_lng)) {
    const tPos = [nav.target_lat, nav.target_lng];
    if (!targetMarker) {
      targetMarker = L.marker(tPos, { icon: makePin('#ef4444', 'T') }).addTo(map);
    } else {
      targetMarker.setLatLng(tPos);
    }
  } else if (targetMarker) {
    map.removeLayer(targetMarker);
    targetMarker = null;
  }
}
