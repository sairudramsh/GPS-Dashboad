import { APP_STATE, addLocalEvent } from './state.js';
import {
  fetchCloudLocations, saveCloudLocation, updateCloudLocation, deleteCloudLocation, dispatchRobotCommand
} from './api.js';

const LOCAL_LOCATIONS_KEY = 'igris_saved_locations_v1';

let editingLocationId = null;
let capturedEnvSnapshot = null;
let notifyFn = () => {};
let onAddWaypointFn = () => {};
let onSelectPlannerTabFn = () => {};
let mapRef = null;
let markerLayer = null;

function makeSavedPin() {
  return L.divIcon({
    className: '',
    html: '<div style="width:22px;height:22px;border-radius:50% 50% 50% 0;transform:rotate(-45deg);background:#10b981;border:2px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,0.55);display:grid;place-items:center;"><span style="transform:rotate(45deg);color:#fff;font:700 10px sans-serif;">★</span></div>',
    iconSize: [22, 22],
    iconAnchor: [11, 22]
  });
}

function loadLocalLocations() {
  try {
    const raw = localStorage.getItem(LOCAL_LOCATIONS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveLocalLocations(list) {
  try {
    localStorage.setItem(LOCAL_LOCATIONS_KEY, JSON.stringify(list));
  } catch {
    // Ignore storage quota errors
  }
}

function isValidCoord(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) &&
    lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180 && !(lat === 0 && lng === 0);
}

function formatEnvSummary(snap) {
  if (!snap || typeof snap !== 'object') return 'No environmental snapshot';
  const parts = [];
  if (snap.temperature != null) parts.push(`${snap.temperature}°C`);
  if (snap.humidity != null) parts.push(`${snap.humidity}% RH`);
  if (snap.gas_percent != null) parts.push(`Gas ${snap.gas_percent}%`);
  if (snap.soil_percent != null) parts.push(`Soil ${snap.soil_percent}%`);
  return parts.length ? parts.join(' · ') : 'No environmental snapshot';
}

function resetLocationForm() {
  editingLocationId = null;
  capturedEnvSnapshot = null;
  const nameEl = document.getElementById('locNameInput');
  const latEl = document.getElementById('locLatInput');
  const lngEl = document.getElementById('locLngInput');
  const descEl = document.getElementById('locDescInput');
  const saveBtn = document.getElementById('locSaveBtn');
  const cancelBtn = document.getElementById('locCancelEditBtn');
  if (nameEl) nameEl.value = '';
  if (latEl) latEl.value = '';
  if (lngEl) lngEl.value = '';
  if (descEl) descEl.value = '';
  if (saveBtn) saveBtn.textContent = 'Save Location';
  if (cancelBtn) cancelBtn.hidden = true;
}

export function startEditLocation(loc) {
  editingLocationId = loc.id;
  capturedEnvSnapshot = loc.env_snapshot || null;
  document.getElementById('locNameInput').value = loc.name || '';
  document.getElementById('locLatInput').value = Number(loc.lat).toFixed(6);
  document.getElementById('locLngInput').value = Number(loc.lng).toFixed(6);
  document.getElementById('locDescInput').value = loc.description || '';
  document.getElementById('locSaveBtn').textContent = 'Update Location';
  document.getElementById('locCancelEditBtn').hidden = false;
  document.querySelector('[data-gps-tab="locations"]')?.click();
}

export async function navigateToSavedLocation(loc) {
  const home = Boolean(document.getElementById('mapReturnHome')?.checked);
  try {
    const res = await dispatchRobotCommand('goto', { lat: loc.lat, lng: loc.lng, home });
    if (!res.ok) throw new Error(res.data?.error || `HTTP ${res.status}`);
    addLocalEvent('info', 'navigation', `Navigate to saved location: ${loc.name}`, `${loc.lat.toFixed(6)}, ${loc.lng.toFixed(6)} (home=${home ? 1 : 0})`);
    notifyFn('Destination sent', `Sent /goto for "${loc.name}". Awaiting ESP32 acknowledgement.`, 'ok');
  } catch (err) {
    notifyFn('Navigation failed', err.message, 'danger');
  }
}

export async function handleDeleteLocation(loc) {
  if (!window.confirm(`Delete saved location "${loc.name}" (${Number(loc.lat).toFixed(6)}, ${Number(loc.lng).toFixed(6)})?`)) {
    return;
  }
  try {
    if (APP_STATE.settings.mode === 'cloud' && APP_STATE.cloudConfigured && APP_STATE.auth.authenticated) {
      const res = await deleteCloudLocation(APP_STATE.settings.deviceId, loc.id);
      if (!res.ok && res.status !== 404) throw new Error(res.data?.error || `HTTP ${res.status}`);
    }
    APP_STATE.savedLocations = APP_STATE.savedLocations.filter((x) => x.id !== loc.id);
    saveLocalLocations(APP_STATE.savedLocations);
    if (editingLocationId === loc.id) resetLocationForm();
    renderSavedLocations();
    notifyFn('Location deleted', `"${loc.name}" removed.`, 'info');
  } catch (err) {
    notifyFn('Delete failed', err.message, 'danger');
  }
}

function buildPopupNode(loc) {
  const wrap = document.createElement('div');
  const title = document.createElement('strong');
  title.textContent = loc.name;
  const coords = document.createElement('div');
  coords.textContent = `${Number(loc.lat).toFixed(6)}, ${Number(loc.lng).toFixed(6)}`;
  const dateDiv = document.createElement('div');
  dateDiv.textContent = `Saved: ${new Date(loc.created_at).toLocaleString()}`;
  wrap.append(title, coords, dateDiv);

  if (loc.description) {
    const desc = document.createElement('div');
    desc.textContent = loc.description;
    wrap.appendChild(desc);
  }
  if (loc.env_snapshot) {
    const env = document.createElement('div');
    env.textContent = formatEnvSummary(loc.env_snapshot);
    wrap.appendChild(env);
  }

  const actions = document.createElement('div');
  actions.className = 'leaflet-popup-actions';

  const navBtn = document.createElement('button');
  navBtn.type = 'button';
  navBtn.className = 'primary';
  navBtn.textContent = 'Navigate';
  navBtn.onclick = () => navigateToSavedLocation(loc);

  const addBtn = document.createElement('button');
  addBtn.type = 'button';
  addBtn.textContent = 'Add to Route';
  addBtn.onclick = () => {
    onAddWaypointFn(loc.lat, loc.lng, loc.name, loc.id);
    onSelectPlannerTabFn();
  };

  const editBtn = document.createElement('button');
  editBtn.type = 'button';
  editBtn.textContent = 'Edit';
  editBtn.onclick = () => startEditLocation(loc);

  const delBtn = document.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'danger';
  delBtn.textContent = 'Delete';
  delBtn.onclick = () => handleDeleteLocation(loc);

  actions.append(navBtn, addBtn, editBtn, delBtn);
  wrap.appendChild(actions);
  return wrap;
}

export function renderSavedLocations() {
  const listEl = document.getElementById('savedLocList');
  const countBadge = document.getElementById('savedLocCountBadge');
  const routeDrop = document.getElementById('routeAddSavedSelect');
  const search = (document.getElementById('locSearchInput')?.value || '').trim().toLowerCase();
  const sortMode = document.getElementById('locSortSelect')?.value || 'recent';

  const all = [...APP_STATE.savedLocations];
  if (countBadge) countBadge.textContent = String(all.length);

  // Sync map markers
  if (markerLayer && mapRef) {
    markerLayer.clearLayers();
    const showMarkers = document.getElementById('mapShowSaved')?.checked !== false;
    if (showMarkers) {
      all.forEach((loc) => {
        const marker = L.marker([loc.lat, loc.lng], { icon: makeSavedPin() }).addTo(markerLayer);
        marker.bindPopup(() => buildPopupNode(loc));
      });
    }
  }

  // Sync Route Planner quick-add dropdown
  if (routeDrop) {
    const prev = routeDrop.value;
    routeDrop.innerHTML = '<option value="">Add from Saved Locations...</option>';
    for (const loc of all) {
      const opt = document.createElement('option');
      opt.value = loc.id;
      opt.textContent = `${loc.name} (${Number(loc.lat).toFixed(4)}, ${Number(loc.lng).toFixed(4)})`;
      routeDrop.appendChild(opt);
    }
    if (prev) routeDrop.value = prev;
  }

  if (!listEl) return;
  let filtered = all.filter((l) => !search || `${l.name} ${l.description || ''}`.toLowerCase().includes(search));
  if (sortMode === 'alpha') {
    filtered.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  } else {
    filtered.sort((a, b) => Date.parse(b.created_at || 0) - Date.parse(a.created_at || 0));
  }

  listEl.innerHTML = '';
  if (!filtered.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = all.length ? 'No saved locations match your search.' : 'No saved locations yet. Capture live GPS or enter coordinates above.';
    listEl.appendChild(empty);
    return;
  }

  for (const loc of filtered) {
    const card = document.createElement('div');
    card.className = 'saved-loc-card';

    const head = document.createElement('div');
    head.className = 'saved-loc-head';
    const title = document.createElement('strong');
    title.textContent = loc.name;
    const coord = document.createElement('span');
    coord.className = 'mono muted-label';
    coord.textContent = `${Number(loc.lat).toFixed(6)}, ${Number(loc.lng).toFixed(6)}`;
    head.append(title, coord);
    card.appendChild(head);

    if (loc.description) {
      const desc = document.createElement('div');
      desc.className = 'saved-loc-desc';
      desc.textContent = loc.description;
      card.appendChild(desc);
    }

    const meta = document.createElement('div');
    meta.className = 'muted-label';
    meta.textContent = `${new Date(loc.created_at).toLocaleString()}${loc.env_snapshot ? ` · ${formatEnvSummary(loc.env_snapshot)}` : ''}`;
    card.appendChild(meta);

    const row = document.createElement('div');
    row.className = 'btn-row';

    const focusBtn = document.createElement('button');
    focusBtn.type = 'button';
    focusBtn.className = 'btn btn-ghost btn-xs';
    focusBtn.textContent = 'Focus';
    focusBtn.onclick = () => mapRef?.setView([loc.lat, loc.lng], Math.max(mapRef.getZoom(), 17));

    const navBtn = document.createElement('button');
    navBtn.type = 'button';
    navBtn.className = 'btn btn-cyan btn-xs';
    navBtn.textContent = 'Navigate';
    navBtn.onclick = () => navigateToSavedLocation(loc);

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'btn btn-gold btn-xs';
    addBtn.textContent = '+ Route';
    addBtn.onclick = () => {
      onAddWaypointFn(loc.lat, loc.lng, loc.name, loc.id);
      notifyFn('Added to route', `"${loc.name}" appended to Route Planner.`, 'info');
    };

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'btn btn-ghost btn-xs';
    editBtn.textContent = 'Edit';
    editBtn.onclick = () => startEditLocation(loc);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-danger btn-xs';
    delBtn.textContent = 'Delete';
    delBtn.onclick = () => handleDeleteLocation(loc);

    row.append(focusBtn, navBtn, addBtn, editBtn, delBtn);
    card.appendChild(row);
    listEl.appendChild(card);
  }
}

export async function refreshSavedLocations() {
  const localItems = loadLocalLocations();
  if (APP_STATE.settings.mode === 'cloud' && APP_STATE.cloudConfigured && APP_STATE.auth.authenticated) {
    try {
      const res = await fetchCloudLocations(APP_STATE.settings.deviceId);
      if (res.ok && Array.isArray(res.data?.items)) {
        APP_STATE.savedLocations = res.data.items;
        saveLocalLocations(APP_STATE.savedLocations);
        renderSavedLocations();
        return;
      }
    } catch {
      // Fallback to cached local items below
    }
  }
  APP_STATE.savedLocations = localItems;
  renderSavedLocations();
}

export function initSavedLocations({ map, layerGroup, onNotify, onAddWaypoint, onSelectPlannerTab }) {
  mapRef = map;
  markerLayer = layerGroup;
  if (typeof onNotify === 'function') notifyFn = onNotify;
  if (typeof onAddWaypoint === 'function') onAddWaypointFn = onAddWaypoint;
  if (typeof onSelectPlannerTab === 'function') onSelectPlannerTabFn = onSelectPlannerTab;

  APP_STATE.savedLocations = loadLocalLocations();

  document.getElementById('locCaptureRobotBtn')?.addEventListener('click', () => {
    const t = APP_STATE.lastTelemetry;
    if (!APP_STATE.online || !t?.gps?.valid || !isValidCoord(t.gps.lat, t.gps.lng)) {
      notifyFn('No valid robot GPS fix', 'Cannot capture robot location while GPS validity is false or robot is offline.', 'warn');
      return;
    }
    document.getElementById('locLatInput').value = Number(t.gps.lat).toFixed(6);
    document.getElementById('locLngInput').value = Number(t.gps.lng).toFixed(6);
    capturedEnvSnapshot = {
      temperature: t.temperature ?? null,
      humidity: t.humidity ?? null,
      gas_percent: t.gas_percent ?? null,
      soil_percent: t.soil_percent ?? null,
      recorded_at: APP_STATE.lastSeenAt || new Date().toISOString()
    };
    const hint = document.getElementById('locGpsCaptureHint');
    if (hint) hint.textContent = `Captured live GPS + sensor snapshot (${formatEnvSummary(capturedEnvSnapshot)})`;
    notifyFn('GPS coordinates captured', 'Enter a custom location name and click Save Location.', 'ok');
  });

  document.getElementById('locCancelEditBtn')?.addEventListener('click', resetLocationForm);

  document.getElementById('locSaveBtn')?.addEventListener('click', async () => {
    const name = (document.getElementById('locNameInput')?.value || '').trim();
    const lat = Number(document.getElementById('locLatInput')?.value);
    const lng = Number(document.getElementById('locLngInput')?.value);
    const description = (document.getElementById('locDescInput')?.value || '').trim();

    if (!name) {
      notifyFn('Name required', 'Enter a custom location name before saving.', 'warn');
      return;
    }
    if (!isValidCoord(lat, lng)) {
      notifyFn('Invalid coordinates', 'Enter valid non-zero latitude (-90..90) and longitude (-180..180).', 'warn');
      return;
    }

    const payload = {
      name,
      lat: Number(lat.toFixed(6)),
      lng: Number(lng.toFixed(6)),
      description,
      env_snapshot: capturedEnvSnapshot
    };

    try {
      if (editingLocationId) {
        let updated = null;
        if (APP_STATE.settings.mode === 'cloud' && APP_STATE.cloudConfigured && APP_STATE.auth.authenticated) {
          const res = await updateCloudLocation(APP_STATE.settings.deviceId, editingLocationId, payload);
          if (!res.ok) throw new Error(res.data?.error || `HTTP ${res.status}`);
          updated = res.data.item;
        }
        const idx = APP_STATE.savedLocations.findIndex((x) => x.id === editingLocationId);
        if (idx !== -1) {
          APP_STATE.savedLocations[idx] = updated || {
            ...APP_STATE.savedLocations[idx],
            ...payload,
            updated_at: new Date().toISOString()
          };
        }
        saveLocalLocations(APP_STATE.savedLocations);
        resetLocationForm();
        renderSavedLocations();
        notifyFn('Location updated', `"${name}" updated.`, 'ok');
      } else {
        const localId = (crypto?.randomUUID ? crypto.randomUUID() : `loc-${Date.now()}`);
        let created = {
          id: localId,
          device_id: APP_STATE.settings.deviceId,
          ...payload,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        };
        if (APP_STATE.settings.mode === 'cloud' && APP_STATE.cloudConfigured && APP_STATE.auth.authenticated) {
          const res = await saveCloudLocation(APP_STATE.settings.deviceId, { ...payload, id: localId });
          if (!res.ok) throw new Error(res.data?.error || `HTTP ${res.status}`);
          created = res.data.item || created;
        }
        APP_STATE.savedLocations.unshift(created);
        saveLocalLocations(APP_STATE.savedLocations);
        resetLocationForm();
        renderSavedLocations();
        notifyFn('Location saved', `"${name}" saved persistently.`, 'ok');
      }
    } catch (err) {
      notifyFn('Save location failed', err.message, 'danger');
    }
  });

  document.getElementById('locSearchInput')?.addEventListener('input', renderSavedLocations);
  document.getElementById('locSortSelect')?.addEventListener('change', renderSavedLocations);
  document.getElementById('mapShowSaved')?.addEventListener('change', renderSavedLocations);

  renderSavedLocations();
}
