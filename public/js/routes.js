import { HARDWARE_SPEC } from './config.js';
import { APP_STATE, addLocalEvent } from './state.js';
import {
  fetchCloudRoutes, saveCloudRoute, updateCloudRoute, deleteCloudRoute, dispatchRobotCommand
} from './api.js';

const LOCAL_ROUTES_KEY = 'igris_saved_routes_v1';

let notifyFn = () => {};
let mapRef = null;
let routeLineLayer = null;
let wpLayer = null;
let pickMode = false;

const LIFECYCLE_META = {
  idle: { label: 'IDLE', tone: '' },
  route_saved: { label: 'ROUTE SAVED', tone: 'gold' },
  route_sent: { label: 'ROUTE SENT (AWAITING ACK)', tone: 'warn' },
  route_accepted: { label: 'ROUTE ACCEPTED', tone: 'cyan' },
  navigation_active: { label: 'NAVIGATION ACTIVE', tone: 'cyan' },
  waypoint_reached: { label: 'WAYPOINT REACHED', tone: 'ok' },
  route_completed: { label: 'ROUTE COMPLETED', tone: 'ok' },
  paused: { label: 'NAVIGATION PAUSED', tone: 'warn' },
  navigation_failed: { label: 'NAVIGATION FAILED', tone: 'danger' }
};

function loadLocalRoutes() {
  try {
    const raw = localStorage.getItem(LOCAL_ROUTES_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveLocalRoutes(list) {
  try {
    localStorage.setItem(LOCAL_ROUTES_KEY, JSON.stringify(list));
  } catch {
    // Ignore quota errors
  }
}

function makePin(color, label) {
  return L.divIcon({
    className: '',
    html: `<div style="width:24px;height:24px;border-radius:50% 50% 50% 0;transform:rotate(-45deg);background:${color};border:2px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,0.55);display:grid;place-items:center;"><span style="transform:rotate(45deg);color:#fff;font:700 10px sans-serif;">${label}</span></div>`,
    iconSize: [24, 24],
    iconAnchor: [12, 24]
  });
}

function isValidCoord(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) &&
    lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180 && !(lat === 0 && lng === 0);
}

export function addRouteWaypoint(lat, lng, label = '', locationId = null) {
  const numLat = Number(lat);
  const numLng = Number(lng);
  if (!isValidCoord(numLat, numLng)) {
    notifyFn('Invalid coordinates', 'Enter valid non-zero latitude (-90..90) and longitude (-180..180).', 'warn');
    return;
  }
  if (APP_STATE.activeRoute.waypoints.length >= HARDWARE_SPEC.maxWaypoints) {
    notifyFn('Waypoint limit reached', `Firmware supports at most ${HARDWARE_SPEC.maxWaypoints} waypoints per route.`, 'warn');
    return;
  }
  APP_STATE.activeRoute.waypoints.push({
    lat: Number(numLat.toFixed(6)),
    lng: Number(numLng.toFixed(6)),
    label: (label || '').trim() || `Waypoint ${APP_STATE.activeRoute.waypoints.length + 1}`,
    location_id: locationId || null
  });
  renderRouteEditor();
}

export function renderRouteEditor() {
  const draft = APP_STATE.activeRoute;
  const wps = draft.waypoints;
  const list = document.getElementById('wpList');
  const countEl = document.getElementById('wpCountLabel');
  if (countEl) countEl.textContent = String(wps.length);

  // Render preview on map (Start S, numbered waypoints, Final destination F badge, connecting line)
  if (wpLayer && routeLineLayer) {
    wpLayer.clearLayers();
    wps.forEach((wp, idx) => {
      const isStart = idx === 0;
      const isEnd = idx === wps.length - 1 && wps.length > 1;
      const tag = isStart ? 'S' : isEnd ? 'D' : String(idx + 1);
      const color = isStart ? '#0ea5e9' : isEnd ? '#ef4444' : '#d4af37';
      const marker = L.marker([wp.lat, wp.lng], { icon: makePin(color, tag) }).addTo(wpLayer);
      const role = isStart ? 'Start Point' : isEnd ? 'Final Destination' : `Waypoint #${idx + 1}`;
      marker.bindTooltip(`${idx + 1}. ${wp.label} (${role})`);
    });
    routeLineLayer.setLatLngs(wps.map((w) => [w.lat, w.lng]));
  }

  if (!list) return;
  list.innerHTML = '';
  if (!wps.length) {
    const empty = document.createElement('li');
    empty.className = 'muted-label';
    empty.textContent = 'No waypoints yet (add from Saved Locations, coordinates, or click map).';
    list.appendChild(empty);
    return;
  }

  wps.forEach((wp, idx) => {
    const li = document.createElement('li');
    const txt = document.createElement('span');
    txt.textContent = `#${idx + 1} ${wp.label} (${wp.lat.toFixed(5)}, ${wp.lng.toFixed(5)})`;

    const actions = document.createElement('div');
    actions.className = 'wp-actions';

    const up = document.createElement('button');
    up.type = 'button';
    up.className = 'btn btn-ghost btn-xs';
    up.textContent = '↑';
    up.title = 'Move up';
    up.disabled = idx === 0;
    up.onclick = () => {
      [wps[idx - 1], wps[idx]] = [wps[idx], wps[idx - 1]];
      renderRouteEditor();
    };

    const down = document.createElement('button');
    down.type = 'button';
    down.className = 'btn btn-ghost btn-xs';
    down.textContent = '↓';
    down.title = 'Move down';
    down.disabled = idx === wps.length - 1;
    down.onclick = () => {
      [wps[idx + 1], wps[idx]] = [wps[idx], wps[idx + 1]];
      renderRouteEditor();
    };

    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'btn btn-ghost btn-xs';
    rm.textContent = '×';
    rm.title = 'Remove waypoint';
    rm.onclick = () => {
      wps.splice(idx, 1);
      renderRouteEditor();
    };

    actions.append(up, down, rm);
    li.append(txt, actions);
    list.appendChild(li);
  });
}

function renderSavedRoutesSelect() {
  const sel = document.getElementById('savedRouteSelect');
  const badge = document.getElementById('savedRouteCountBadge');
  const routes = APP_STATE.savedRoutes || [];
  if (badge) badge.textContent = String(routes.length);
  if (!sel) return;

  sel.innerHTML = '<option value="">-- New Unsaved Route Draft --</option>';
  for (const r of routes) {
    const opt = document.createElement('option');
    opt.value = r.id;
    opt.textContent = `${r.name} (${Array.isArray(r.waypoints) ? r.waypoints.length : 0} pts)`;
    sel.appendChild(opt);
  }
  sel.value = APP_STATE.activeRoute.id || '';
}

function loadRouteIntoDraft(route) {
  if (!route) {
    APP_STATE.activeRoute = {
      id: null,
      name: '',
      waypoints: [],
      returnHome: false,
      lifecycle: 'idle',
      lastCommandId: null
    };
    document.getElementById('routeNameInput').value = '';
    document.getElementById('mapReturnHome').checked = false;
    document.getElementById('routeMetaInfo').textContent = 'New unsaved route draft.';
  } else {
    APP_STATE.activeRoute = {
      id: route.id,
      name: route.name,
      waypoints: (route.waypoints || []).map((w) => ({ ...w })),
      returnHome: Boolean(route.return_home),
      lifecycle: route.route_status || 'route_saved',
      lastCommandId: null
    };
    document.getElementById('routeNameInput').value = route.name;
    document.getElementById('mapReturnHome').checked = Boolean(route.return_home);
    document.getElementById('routeMetaInfo').textContent = `Status: ${(route.route_status || 'route_saved').toUpperCase().replace(/_/g, ' ')} · Updated ${new Date(route.updated_at || route.created_at).toLocaleString()}`;
  }
  renderRouteEditor();
  renderSavedRoutesSelect();
  previewActiveRouteOnMap();
}

function previewActiveRouteOnMap() {
  if (!mapRef || !APP_STATE.activeRoute.waypoints.length) return;
  const bounds = L.latLngBounds(APP_STATE.activeRoute.waypoints.map((w) => [w.lat, w.lng]));
  const gps = APP_STATE.lastTelemetry?.gps;
  if (APP_STATE.online && gps?.valid && isValidCoord(gps.lat, gps.lng)) {
    bounds.extend([gps.lat, gps.lng]);
  }
  mapRef.fitBounds(bounds.pad(0.22));
}

export function setGeneratedRouteDraft(name, waypoints) {
  APP_STATE.activeRoute = {
    id: null,
    name: String(name || 'Field Coverage Route').slice(0, 80),
    waypoints: (waypoints || []).slice(0, HARDWARE_SPEC.maxWaypoints).map((w, idx) => ({
      lat: Number(w.lat),
      lng: Number(w.lng),
      label: w.label || `Sweep ${idx + 1}`,
      location_id: w.location_id || null
    })),
    returnHome: Boolean(document.getElementById('mapReturnHome')?.checked),
    lifecycle: 'idle',
    lastCommandId: null
  };
  const nameInp = document.getElementById('routeNameInput');
  const metaEl = document.getElementById('routeMetaInfo');
  const sel = document.getElementById('savedRouteSelect');
  if (nameInp) nameInp.value = APP_STATE.activeRoute.name;
  if (sel) sel.value = '';
  if (metaEl) metaEl.textContent = `Generated field coverage draft (${APP_STATE.activeRoute.waypoints.length} waypoints).`;
  renderRouteEditor();
  updateRouteProgressUi(APP_STATE.lastTelemetry, APP_STATE.online, APP_STATE.commands);
}

export function triggerSaveCurrentRoute() {
  return saveCurrentRoute({ asDuplicate: false });
}

export function triggerSendAndStartRoute() {
  document.getElementById('startRouteBtn')?.click();
}

export async function refreshSavedRoutes() {
  const local = loadLocalRoutes();
  if (APP_STATE.settings.mode === 'cloud' && APP_STATE.cloudConfigured && APP_STATE.auth.authenticated) {
    try {
      const res = await fetchCloudRoutes(APP_STATE.settings.deviceId);
      if (res.ok && Array.isArray(res.data?.items)) {
        APP_STATE.savedRoutes = res.data.items;
        saveLocalRoutes(APP_STATE.savedRoutes);
        renderSavedRoutesSelect();
        return;
      }
    } catch {
      // Fallback below
    }
  }
  APP_STATE.savedRoutes = local;
  renderSavedRoutesSelect();
}

async function saveCurrentRoute({ asDuplicate = false } = {}) {
  const nameRaw = (document.getElementById('routeNameInput')?.value || '').trim();
  const name = asDuplicate ? `${nameRaw || 'Route'} (Copy)` : nameRaw;
  const wps = APP_STATE.activeRoute.waypoints;
  const returnHome = Boolean(document.getElementById('mapReturnHome')?.checked);

  if (!name) {
    notifyFn('Route name required', 'Enter a route name before saving.', 'warn');
    return;
  }
  if (!wps.length) {
    notifyFn('Route empty', 'Add 1 to 20 waypoints before saving a route.', 'warn');
    return;
  }

  const payload = {
    name,
    waypoints: wps.map((w, idx) => ({ ...w, order: idx + 1 })),
    return_home: returnHome,
    route_status: 'route_saved'
  };

  try {
    const isUpdate = Boolean(APP_STATE.activeRoute.id && !asDuplicate);
    if (isUpdate) {
      let updated = null;
      if (APP_STATE.settings.mode === 'cloud' && APP_STATE.cloudConfigured && APP_STATE.auth.authenticated) {
        const res = await updateCloudRoute(APP_STATE.settings.deviceId, APP_STATE.activeRoute.id, payload);
        if (!res.ok) throw new Error(res.data?.error || `HTTP ${res.status}`);
        updated = res.data.item;
      }
      const idx = APP_STATE.savedRoutes.findIndex((r) => r.id === APP_STATE.activeRoute.id);
      if (idx !== -1) {
        APP_STATE.savedRoutes[idx] = updated || { ...APP_STATE.savedRoutes[idx], ...payload, updated_at: new Date().toISOString() };
      }
      saveLocalRoutes(APP_STATE.savedRoutes);
      loadRouteIntoDraft(APP_STATE.savedRoutes[idx]);
      notifyFn('Route updated', `"${name}" saved.`, 'ok');
    } else {
      const localId = (crypto?.randomUUID ? crypto.randomUUID() : `route-${Date.now()}`);
      let created = {
        id: localId,
        device_id: APP_STATE.settings.deviceId,
        ...payload,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      };
      if (APP_STATE.settings.mode === 'cloud' && APP_STATE.cloudConfigured && APP_STATE.auth.authenticated) {
        const res = await saveCloudRoute(APP_STATE.settings.deviceId, { ...payload, id: localId });
        if (!res.ok) throw new Error(res.data?.error || `HTTP ${res.status}`);
        created = res.data.item || created;
      }
      APP_STATE.savedRoutes.unshift(created);
      saveLocalRoutes(APP_STATE.savedRoutes);
      loadRouteIntoDraft(created);
      notifyFn('Route saved', `"${name}" created persistently.`, 'ok');
    }
  } catch (err) {
    notifyFn('Save route failed', err.message, 'danger');
  }
}

export function updateRouteProgressUi(telemetry, online, commands = []) {
  const active = APP_STATE.activeRoute;
  const nav = telemetry?.nav;

  // Determine honest lifecycle state from command acknowledgement + live ESP32 telemetry
  let lifecycle = active.lifecycle || 'idle';
  if (active.lastCommandId && Array.isArray(commands)) {
    const cmd = commands.find((c) => c.id === active.lastCommandId);
    if (cmd) {
      if (cmd.status === 'rejected' || cmd.status === 'expired') lifecycle = 'navigation_failed';
      else if ((cmd.status === 'accepted' || cmd.status === 'completed') && lifecycle === 'route_sent') {
        lifecycle = 'route_accepted';
      }
    }
  }

  if (online && nav) {
    if (nav.state === 'recovery_failed' || nav.state === 'operator_required') {
      lifecycle = 'navigation_failed';
    } else if (nav.mission_done || nav.state === 'done') {
      lifecycle = 'route_completed';
    } else if (nav.state === 'paused') {
      lifecycle = 'paused';
    } else if (nav.active) {
      lifecycle = (nav.wp_reached > 0 && nav.wp_reached < nav.wp_total) ? 'waypoint_reached' : 'navigation_active';
    }
  }
  active.lifecycle = lifecycle;

  const meta = LIFECYCLE_META[lifecycle] || LIFECYCLE_META.idle;
  const badge = document.getElementById('navLifecycleBadge');
  if (badge) {
    badge.textContent = meta.label;
    badge.className = `state-pill ${meta.tone}`;
  }

  const nameEl = document.getElementById('navActiveRouteName');
  const curEl = document.getElementById('navCurWpTxt');
  const nextEl = document.getElementById('navNextWpTxt');
  const countsEl = document.getElementById('navWpCountsTxt');
  const distEl = document.getElementById('navActiveDistTxt');
  const pctEl = document.getElementById('navCompletionPctTxt');
  const barEl = document.getElementById('navProgressBar');

  if (nameEl) nameEl.textContent = active.name || (active.waypoints.length ? 'Unsaved Route Draft' : 'None selected');

  const total = online && nav?.wp_total ? nav.wp_total : active.waypoints.length;
  const reached = online && nav ? (nav.wp_reached ?? 0) : 0;
  const idx = online && nav ? (nav.wp_index ?? 0) : 0;
  const remaining = Math.max(0, total - reached);
  const pct = total > 0 ? Math.min(100, Math.round((reached / total) * 100)) : 0;

  if (curEl) {
    if (online && nav?.active && Number.isFinite(nav.target_lat) && Number.isFinite(nav.target_lng)) {
      const label = active.waypoints[idx]?.label;
      curEl.textContent = label ? `#${idx + 1} ${label}` : `#${idx + 1} (${nav.target_lat.toFixed(5)}, ${nav.target_lng.toFixed(5)})`;
    } else if (lifecycle === 'route_completed') {
      curEl.textContent = 'All waypoints reached';
    } else if (active.waypoints[0]) {
      curEl.textContent = `#1 ${active.waypoints[0].label} (awaiting start)`;
    } else {
      curEl.textContent = '—';
    }
  }

  if (nextEl) {
    const nextWp = active.waypoints[idx + 1];
    nextEl.textContent = nextWp ? `#${idx + 2} ${nextWp.label}` : (total > 0 && idx + 1 >= total ? 'Final / Home' : '—');
  }

  if (countsEl) countsEl.textContent = `${reached} completed · ${remaining} remaining (of ${total})`;
  if (distEl) distEl.textContent = (online && nav?.active && nav.distance_m != null) ? `${nav.distance_m} m` : '—';
  if (pctEl) pctEl.textContent = `${pct}%`;
  if (barEl) barEl.style.width = `${pct}%`;
}

export function initRoutePlanner({ map, lineLayer, markerLayer, onNotify }) {
  mapRef = map;
  routeLineLayer = lineLayer;
  wpLayer = markerLayer;
  if (typeof onNotify === 'function') notifyFn = onNotify;

  APP_STATE.savedRoutes = loadLocalRoutes();

  const pickBtn = document.getElementById('mapPickBtn');
  const mapHost = document.getElementById('gpsMap');
  const togglePick = (val) => {
    pickMode = val;
    if (pickBtn) {
      pickBtn.textContent = pickMode ? 'Picking Enabled (Click Map)' : 'Click Map: Add Waypoint';
      pickBtn.className = pickMode ? 'btn btn-gold btn-sm' : 'btn btn-ghost btn-sm';
    }
    if (mapHost) mapHost.style.cursor = pickMode ? 'crosshair' : '';
  };

  if (pickBtn) pickBtn.onclick = () => togglePick(!pickMode);
  map.on('click', (e) => {
    if (!pickMode) return;
    addRouteWaypoint(e.latlng.lat, e.latlng.lng, `Map Pin #${APP_STATE.activeRoute.waypoints.length + 1}`);
  });

  document.getElementById('routeAddSavedBtn')?.addEventListener('click', () => {
    const id = document.getElementById('routeAddSavedSelect')?.value;
    const loc = (APP_STATE.savedLocations || []).find((l) => l.id === id);
    if (!loc) {
      notifyFn('Select a location', 'Choose a saved location from the dropdown first.', 'warn');
      return;
    }
    addRouteWaypoint(loc.lat, loc.lng, loc.name, loc.id);
  });

  document.getElementById('addCoordBtn')?.addEventListener('click', () => {
    const lat = Number(document.getElementById('manualLat')?.value);
    const lng = Number(document.getElementById('manualLng')?.value);
    addRouteWaypoint(lat, lng);
  });

  document.getElementById('clearWpsBtn')?.addEventListener('click', () => {
    APP_STATE.activeRoute.waypoints = [];
    renderRouteEditor();
  });

  document.getElementById('previewRouteBtn')?.addEventListener('click', () => {
    if (!APP_STATE.activeRoute.waypoints.length) {
      notifyFn('Nothing to preview', 'Add waypoints to preview the route on the map.', 'warn');
      return;
    }
    renderRouteEditor();
    previewActiveRouteOnMap();
  });

  document.getElementById('savedRouteSelect')?.addEventListener('change', (e) => {
    const r = APP_STATE.savedRoutes.find((x) => x.id === e.target.value);
    loadRouteIntoDraft(r || null);
  });

  document.getElementById('routeSaveBtn')?.addEventListener('click', () => saveCurrentRoute({ asDuplicate: false }));
  document.getElementById('routeNewBtn')?.addEventListener('click', () => loadRouteIntoDraft(null));
  document.getElementById('routeDupBtn')?.addEventListener('click', () => saveCurrentRoute({ asDuplicate: true }));

  document.getElementById('routeDelBtn')?.addEventListener('click', async () => {
    const id = APP_STATE.activeRoute.id;
    if (!id) {
      notifyFn('No saved route loaded', 'Select a saved route first to delete it.', 'warn');
      return;
    }
    const route = APP_STATE.savedRoutes.find((r) => r.id === id);
    if (!window.confirm(`Delete saved route "${route?.name || id}"?`)) return;
    try {
      if (APP_STATE.settings.mode === 'cloud' && APP_STATE.cloudConfigured && APP_STATE.auth.authenticated) {
        const res = await deleteCloudRoute(APP_STATE.settings.deviceId, id);
        if (!res.ok && res.status !== 404) throw new Error(res.data?.error || `HTTP ${res.status}`);
      }
      APP_STATE.savedRoutes = APP_STATE.savedRoutes.filter((r) => r.id !== id);
      saveLocalRoutes(APP_STATE.savedRoutes);
      loadRouteIntoDraft(null);
      notifyFn('Route deleted', `"${route?.name || 'Route'}" removed.`, 'info');
    } catch (err) {
      notifyFn('Delete route failed', err.message, 'danger');
    }
  });

  // 1. Send Route to Robot (staged, awaiting acknowledgement)
  document.getElementById('navSendRouteBtn')?.addEventListener('click', async () => {
    const pts = APP_STATE.activeRoute.waypoints;
    if (!pts.length) {
      notifyFn('Route empty', 'Add 1 to 20 waypoints before sending to the robot.', 'warn');
      return;
    }
    const home = Boolean(document.getElementById('mapReturnHome')?.checked);
    APP_STATE.activeRoute.lifecycle = 'route_sent';
    updateRouteProgressUi(APP_STATE.lastTelemetry, APP_STATE.online, APP_STATE.commands);
    try {
      const res = await dispatchRobotCommand('route', { pts, home, auto_start: false });
      if (!res.ok) throw new Error(res.data?.error || `HTTP ${res.status}`);
      if (res.data?.command?.id) APP_STATE.activeRoute.lastCommandId = res.data.command.id;
      if (APP_STATE.settings.mode === 'local' || APP_STATE.demoPreview) {
        APP_STATE.activeRoute.lifecycle = 'route_accepted';
      }
      addLocalEvent('info', 'navigation', 'Route sent to robot', `${pts.length} waypoints staged (home=${home ? 1 : 0}).`);
      notifyFn('Route sent', 'Route transmitted to ESP32. Click Start Navigation once accepted.', 'ok');
    } catch (err) {
      APP_STATE.activeRoute.lifecycle = 'navigation_failed';
      notifyFn('Send route failed', err.message, 'danger');
    }
    updateRouteProgressUi(APP_STATE.lastTelemetry, APP_STATE.online, APP_STATE.commands);
  });

  // 2. Start Navigation
  document.getElementById('navStartBtn')?.addEventListener('click', async () => {
    try {
      const res = await dispatchRobotCommand('start', {});
      if (!res.ok) throw new Error(res.data?.error || `HTTP ${res.status}`);
      if (res.data?.command?.id) APP_STATE.activeRoute.lastCommandId = res.data.command.id;
      addLocalEvent('info', 'navigation', 'Start navigation requested', 'Operator sent Start command.');
      notifyFn('Start command sent', 'Awaiting ESP32 navigation start confirmation.', 'ok');
    } catch (err) {
      notifyFn('Start failed', err.message, 'danger');
    }
  });

  // Legacy immediate Send & Start button (preserved!)
  document.getElementById('startRouteBtn')?.addEventListener('click', async () => {
    const pts = APP_STATE.activeRoute.waypoints;
    if (!pts.length) {
      notifyFn('Route empty', 'Add 1 to 20 waypoints before starting a route.', 'warn');
      return;
    }
    const home = Boolean(document.getElementById('mapReturnHome')?.checked);
    APP_STATE.activeRoute.lifecycle = 'route_sent';
    try {
      const res = await dispatchRobotCommand('route', { pts, home, auto_start: true });
      if (!res.ok) throw new Error(res.data?.error || `HTTP ${res.status}`);
      if (res.data?.command?.id) APP_STATE.activeRoute.lastCommandId = res.data.command.id;
      addLocalEvent('info', 'navigation', 'Route mission sent', `${pts.length} waypoints (home=${home ? 1 : 0})`);
      notifyFn('Route mission sent', `${pts.length} waypoints queued.`, 'ok');
    } catch (err) {
      APP_STATE.activeRoute.lifecycle = 'navigation_failed';
      notifyFn('Route failed', err.message, 'danger');
    }
    updateRouteProgressUi(APP_STATE.lastTelemetry, APP_STATE.online, APP_STATE.commands);
  });

  document.getElementById('startGotoBtn')?.addEventListener('click', async () => {
    const pts = APP_STATE.activeRoute.waypoints;
    if (!pts.length) {
      notifyFn('Destination missing', 'Add at least 1 waypoint first.', 'warn');
      return;
    }
    const home = Boolean(document.getElementById('mapReturnHome')?.checked);
    const dest = pts[0];
    try {
      const res = await dispatchRobotCommand('goto', { lat: dest.lat, lng: dest.lng, home });
      if (!res.ok) throw new Error(res.data?.error || `HTTP ${res.status}`);
      addLocalEvent('info', 'navigation', 'Goto command sent', `Target ${dest.lat}, ${dest.lng} (home=${home ? 1 : 0})`);
      notifyFn('Goto mission sent', `Target: ${dest.lat}, ${dest.lng}`, 'ok');
    } catch (err) {
      notifyFn('Goto failed', err.message, 'danger');
    }
  });

  document.getElementById('navPauseBtn')?.addEventListener('click', async () => {
    try {
      const res = await dispatchRobotCommand('pause', {});
      if (!res.ok) throw new Error(res.data?.error || `HTTP ${res.status}`);
      addLocalEvent('warn', 'navigation', 'Pause navigation requested', 'Operator requested navigation pause.');
      notifyFn('Pause requested', 'Sent pause command to ESP32.', 'warn');
    } catch (err) {
      notifyFn('Pause failed', err.message, 'danger');
    }
  });

  document.getElementById('navResumeBtn')?.addEventListener('click', async () => {
    try {
      const res = await dispatchRobotCommand('resume', {});
      if (!res.ok) throw new Error(res.data?.error || `HTTP ${res.status}`);
      addLocalEvent('info', 'navigation', 'Resume navigation requested', 'Operator requested navigation resume.');
      notifyFn('Resume requested', 'Sent resume command to ESP32.', 'ok');
    } catch (err) {
      notifyFn('Resume failed', err.message, 'danger');
    }
  });

  const handleStopNav = async () => {
    try {
      const res = await dispatchRobotCommand('cancel', {});
      if (!res.ok) throw new Error(res.data?.error || `HTTP ${res.status}`);
      APP_STATE.activeRoute.lifecycle = 'idle';
      addLocalEvent('warn', 'navigation', 'Mission stopped', 'Operator sent /cancel');
      notifyFn('Navigation stopped', 'Cancel command sent to ESP32.', 'warn');
      updateRouteProgressUi(APP_STATE.lastTelemetry, APP_STATE.online, APP_STATE.commands);
    } catch (err) {
      notifyFn('Stop failed', err.message, 'danger');
    }
  };
  document.getElementById('navStopBtn')?.addEventListener('click', handleStopNav);
  document.getElementById('cancelMissionBtn')?.addEventListener('click', handleStopNav);

  renderRouteEditor();
  renderSavedRoutesSelect();
}
