import { APP_STATE } from './state.js';
import { initSavedLocations, refreshSavedLocations } from './locations.js';
import {
  initRoutePlanner, addRouteWaypoint, updateRouteProgressUi, refreshSavedRoutes,
  setGeneratedRouteDraft, triggerSaveCurrentRoute, triggerSendAndStartRoute
} from './routes.js';
import { initFieldCoverage } from './field_coverage.js';

let map = null;
let robotMarker = null;
let targetMarker = null;
let trailLayer = null;
let routeLayer = null;
let wpLayer = null;
let savedLocLayer = null;

const trailCoords = [];
let notifyFn = () => {};

function makePin(color, label) {
  return L.divIcon({
    className: '',
    html: `<div style="width:24px;height:24px;border-radius:50% 50% 50% 0;transform:rotate(-45deg);background:${color};border:2px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,0.55);display:grid;place-items:center;"><span style="transform:rotate(45deg);color:#fff;font:700 11px sans-serif;">${label}</span></div>`,
    iconSize: [24, 24],
    iconAnchor: [12, 24]
  });
}

function selectGpsTab(tabName) {
  document.querySelectorAll('[data-gps-tab]').forEach((b) => {
    const active = b.dataset.gpsTab === tabName;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', String(active));
  });
  const planner = document.getElementById('gpsTabPlanner');
  const coverage = document.getElementById('gpsTabCoverage');
  const locs = document.getElementById('gpsTabLocations');
  if (planner) planner.hidden = tabName !== 'planner';
  if (coverage) coverage.hidden = tabName !== 'coverage';
  if (locs) locs.hidden = tabName !== 'locations';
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
  savedLocLayer = L.layerGroup().addTo(map);

  document.querySelectorAll('[data-gps-tab]').forEach((btn) => {
    btn.addEventListener('click', () => selectGpsTab(btn.dataset.gpsTab));
  });

  document.getElementById('mapCenterRobotBtn')?.addEventListener('click', () => {
    const t = APP_STATE.lastTelemetry;
    if (t?.gps?.valid) {
      map.setView([t.gps.lat, t.gps.lng], Math.max(map.getZoom(), 17));
    } else {
      notifyFn('No valid GPS fix', 'Robot position cannot be centered while GPS validity is false.', 'warn');
    }
  });

  initRoutePlanner({
    map,
    lineLayer: routeLayer,
    markerLayer: wpLayer,
    onNotify: notifyFn
  });

  initSavedLocations({
    map,
    layerGroup: savedLocLayer,
    onNotify: notifyFn,
    onAddWaypoint: (lat, lng, label, locId) => addRouteWaypoint(lat, lng, label, locId),
    onSelectPlannerTab: () => selectGpsTab('planner')
  });

  initFieldCoverage({
    map,
    onNotify: notifyFn,
    onLoadRoute: (name, pts) => setGeneratedRouteDraft(name, pts),
    onSaveRoute: () => triggerSaveCurrentRoute(),
    onSendAndStart: () => triggerSendAndStartRoute()
  });
}

export function refreshSavedGpsData() {
  return Promise.all([refreshSavedLocations(), refreshSavedRoutes()]);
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

export function updateGpsView(telemetry, online, commands = []) {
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

  updateRouteProgressUi(telemetry, online, commands);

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
