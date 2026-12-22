import { APP_STATE } from './state.js';
import {
  createMeterRectangle,
  computePolygonMetrics,
  generateCoveragePath,
  isValidCoord
} from './coverage.js';

let mapRef = null;
let fieldLayer = null;
let cornerLayer = null;
let notifyFn = () => {};
let onLoadRouteFn = () => {};
let onSendStartFn = () => {};
let onSaveRouteFn = () => {};

let interactionMode = null; // null | 'box' | 'polygon'
let fieldVertices = [];
let lastPlan = null;

function makeCornerIcon(label) {
  return L.divIcon({
    className: '',
    html: `<div style="width:16px;height:16px;border-radius:50%;background:#10b981;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,0.6);display:grid;place-items:center;"><span style="color:#fff;font:700 8px sans-serif;">${label}</span></div>`,
    iconSize: [16, 16],
    iconAnchor: [8, 8]
  });
}

function updatePickButtonsUi() {
  const boxBtn = document.getElementById('covBoxPickBtn');
  const polyBtn = document.getElementById('covPolyPickBtn');
  const finishBtn = document.getElementById('covPolyFinishBtn');
  const undoBtn = document.getElementById('covPolyUndoBtn');
  const mapHost = document.getElementById('gpsMap');

  if (boxBtn) {
    boxBtn.textContent = interactionMode === 'box' ? 'Click Map Now to Place Box...' : 'Click Map: Mark 100–500 m Box';
    boxBtn.className = interactionMode === 'box' ? 'btn btn-gold btn-sm' : 'btn btn-cyan btn-sm';
  }
  if (polyBtn) {
    polyBtn.textContent = interactionMode === 'polygon' ? 'Drawing Polygon (Click Map)...' : 'Draw Custom Polygon';
    polyBtn.className = interactionMode === 'polygon' ? 'btn btn-gold btn-sm' : 'btn btn-ghost btn-sm';
  }
  if (finishBtn) finishBtn.hidden = !(interactionMode === 'polygon' && fieldVertices.length >= 3);
  if (undoBtn) undoBtn.hidden = !(interactionMode === 'polygon' && fieldVertices.length >= 1);
  if (mapHost && interactionMode) mapHost.style.cursor = 'crosshair';
}

function renderFieldOverlay() {
  if (!fieldLayer || !cornerLayer) return;
  fieldLayer.clearLayers();
  cornerLayer.clearLayers();

  if (fieldVertices.length >= 3) {
    L.polygon(
      fieldVertices.map((v) => [v.lat, v.lng]),
      { color: '#10b981', weight: 2.5, fillColor: '#10b981', fillOpacity: 0.16 }
    ).addTo(fieldLayer);
  } else if (fieldVertices.length === 2) {
    L.polyline(
      fieldVertices.map((v) => [v.lat, v.lng]),
      { color: '#10b981', weight: 2, dashArray: '4 4' }
    ).addTo(fieldLayer);
  }

  fieldVertices.forEach((v, idx) => {
    L.marker([v.lat, v.lng], { icon: makeCornerIcon(String(idx + 1)) })
      .bindTooltip(`Field Corner #${idx + 1} (${v.lat.toFixed(5)}, ${v.lng.toFixed(5)})`)
      .addTo(cornerLayer);
  });
}

function updateSummaryUi(plan, sectorIdx = 0) {
  const areaEl = document.getElementById('covAreaTxt');
  const dimsEl = document.getElementById('covDimsTxt');
  const passesEl = document.getElementById('covPassesTxt');
  const distEl = document.getElementById('covDistTxt');
  const sectorRow = document.getElementById('covSectorRow');
  const sectorSel = document.getElementById('covSectorSelect');

  if (fieldVertices.length < 3) {
    if (areaEl) areaEl.textContent = 'No field area selected';
    if (dimsEl) dimsEl.textContent = '—';
    if (passesEl) passesEl.textContent = '—';
    if (distEl) distEl.textContent = '—';
    if (sectorRow) sectorRow.hidden = true;
    return;
  }

  const m = plan ? plan.metrics : computePolygonMetrics(fieldVertices);
  const ha = (m.areaSqM / 10000).toFixed(2);
  const acres = (m.areaSqM / 4046.856).toFixed(2);
  if (areaEl) areaEl.textContent = `${m.areaSqM.toLocaleString()} m² (${ha} ha · ${acres} ac)`;
  if (dimsEl) dimsEl.textContent = `${m.widthM} m × ${m.lengthM} m (${fieldVertices.length} corners)`;

  if (!plan) {
    if (passesEl) passesEl.textContent = 'Click Generate Path';
    if (distEl) distEl.textContent = '—';
    if (sectorRow) sectorRow.hidden = true;
    return;
  }

  const activeSector = plan.sectors[sectorIdx] || plan.sectors[0] || [];
  const fitNote = plan.autoFitted ? 'auto-fit ≤20 pts' : `${plan.sectors.length} mission sector(s)`;
  if (passesEl) passesEl.textContent = `${plan.laneCount} rows · ${plan.effectiveSpacingM} m (${fitNote})`;
  if (distEl) distEl.textContent = `~${plan.totalPathMeters.toLocaleString()} m · ${activeSector.length}/20 pts active`;

  if (sectorRow && sectorSel) {
    if (plan.sectors.length > 1) {
      sectorRow.hidden = false;
      sectorSel.innerHTML = '';
      plan.sectors.forEach((sec, idx) => {
        const opt = document.createElement('option');
        opt.value = String(idx);
        opt.textContent = `Sector ${idx + 1} of ${plan.sectors.length} (${sec.length} waypoints)`;
        sectorSel.appendChild(opt);
      });
      sectorSel.value = String(sectorIdx);
    } else {
      sectorRow.hidden = true;
    }
  }
}

function loadSectorIntoPlanner(sectorIdx = 0) {
  if (!lastPlan || !lastPlan.sectors.length) return;
  const idx = Math.max(0, Math.min(sectorIdx, lastPlan.sectors.length - 1));
  const sectorPts = lastPlan.sectors[idx];
  const m = lastPlan.metrics;
  const suffix = lastPlan.sectors.length > 1 ? ` [S${idx + 1}/${lastPlan.sectors.length}]` : '';
  const routeName = `Field Survey ${m.widthM}x${m.lengthM}m${suffix}`;
  onLoadRouteFn(routeName, sectorPts);
  updateSummaryUi(lastPlan, idx);
}

export function generateAndLoadCoverage() {
  if (fieldVertices.length < 3) {
    notifyFn('No field area marked', 'Click the map to mark a 100–500 m field box or draw a polygon first.', 'warn');
    return false;
  }
  const orientation = document.getElementById('covOrientationSelect')?.value || 'ew';
  const spacingM = Number(document.getElementById('covSpacingInput')?.value) || 25;
  const autoFit = document.getElementById('covAutoFitCheck')?.checked !== false;

  try {
    lastPlan = generateCoveragePath(fieldVertices, {
      orientation,
      spacingM,
      autoFitMaxWaypoints: autoFit,
      maxWaypointsPerMission: 20
    });
    loadSectorIntoPlanner(0);
    if (mapRef && fieldVertices.length >= 3) {
      const bounds = L.latLngBounds(fieldVertices.map((v) => [v.lat, v.lng]));
      mapRef.fitBounds(bounds.pad(0.2));
    }
    notifyFn(
      'Coverage path generated',
      `${lastPlan.laneCount} sweep rows (${lastPlan.sectors[0].length} waypoints loaded into Route Planner).`,
      'ok'
    );
    return true;
  } catch (err) {
    notifyFn('Coverage generation failed', err.message, 'danger');
    return false;
  }
}

function placeFieldBoxAt(lat, lng) {
  const w = Math.max(10, Math.min(1000, Number(document.getElementById('covWidthInput')?.value) || 200));
  const l = Math.max(10, Math.min(1000, Number(document.getElementById('covLengthInput')?.value) || 200));
  fieldVertices = createMeterRectangle(lat, lng, w, l);
  renderFieldOverlay();
  generateAndLoadCoverage();
}

export function clearFieldSelection() {
  interactionMode = null;
  fieldVertices = [];
  lastPlan = null;
  renderFieldOverlay();
  updatePickButtonsUi();
  updateSummaryUi(null, 0);
}

export function initFieldCoverage({ map, onNotify, onLoadRoute, onSaveRoute, onSendAndStart }) {
  mapRef = map;
  fieldLayer = L.layerGroup().addTo(map);
  cornerLayer = L.layerGroup().addTo(map);
  if (typeof onNotify === 'function') notifyFn = onNotify;
  if (typeof onLoadRoute === 'function') onLoadRouteFn = onLoadRoute;
  if (typeof onSaveRoute === 'function') onSaveRouteFn = onSaveRoute;
  if (typeof onSendAndStart === 'function') onSendStartFn = onSendAndStart;

  document.querySelectorAll('[data-cov-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const meters = Number(btn.dataset.covPreset) || 200;
      const wEl = document.getElementById('covWidthInput');
      const lEl = document.getElementById('covLengthInput');
      if (wEl) wEl.value = String(meters);
      if (lEl) lEl.value = String(meters);
      if (fieldVertices.length === 4) {
        const lat0 = fieldVertices.reduce((s, v) => s + v.lat, 0) / 4;
        const lng0 = fieldVertices.reduce((s, v) => s + v.lng, 0) / 4;
        placeFieldBoxAt(lat0, lng0);
      }
    });
  });

  document.getElementById('covBoxPickBtn')?.addEventListener('click', () => {
    interactionMode = interactionMode === 'box' ? null : 'box';
    updatePickButtonsUi();
    if (interactionMode === 'box') {
      notifyFn('Mark field box', 'Click any spot on the map to place your 100–500 m field coverage box.', 'info');
    }
  });

  document.getElementById('covBoxRobotBtn')?.addEventListener('click', () => {
    const gps = APP_STATE.lastTelemetry?.gps;
    if (!APP_STATE.online || !gps?.valid || !isValidCoord(gps.lat, gps.lng)) {
      notifyFn('No valid robot GPS fix', 'Cannot center box on robot while GPS validity is false. Click the map instead.', 'warn');
      return;
    }
    interactionMode = null;
    updatePickButtonsUi();
    placeFieldBoxAt(gps.lat, gps.lng);
  });

  document.getElementById('covPolyPickBtn')?.addEventListener('click', () => {
    if (interactionMode === 'polygon') {
      interactionMode = null;
    } else {
      interactionMode = 'polygon';
      fieldVertices = [];
      lastPlan = null;
      renderFieldOverlay();
      updateSummaryUi(null, 0);
      notifyFn('Draw field polygon', 'Click 3 or more field corners on the map, then click Finish Polygon.', 'info');
    }
    updatePickButtonsUi();
  });

  document.getElementById('covPolyUndoBtn')?.addEventListener('click', () => {
    if (fieldVertices.length) {
      fieldVertices.pop();
      renderFieldOverlay();
      updatePickButtonsUi();
      updateSummaryUi(null, 0);
    }
  });

  document.getElementById('covPolyFinishBtn')?.addEventListener('click', () => {
    if (fieldVertices.length < 3) {
      notifyFn('More corners needed', 'Add at least 3 corners on the map before finishing the polygon.', 'warn');
      return;
    }
    interactionMode = null;
    updatePickButtonsUi();
    generateAndLoadCoverage();
  });

  document.getElementById('covClearBtn')?.addEventListener('click', () => {
    clearFieldSelection();
    notifyFn('Field cleared', 'Selected agricultural field area cleared.', 'info');
  });

  map.on('click', (e) => {
    if (!interactionMode) return;
    const { lat, lng } = e.latlng;
    if (interactionMode === 'box') {
      interactionMode = null;
      updatePickButtonsUi();
      placeFieldBoxAt(lat, lng);
    } else if (interactionMode === 'polygon') {
      fieldVertices.push({ lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) });
      renderFieldOverlay();
      updatePickButtonsUi();
      updateSummaryUi(null, 0);
    }
  });

  document.getElementById('covGenerateBtn')?.addEventListener('click', generateAndLoadCoverage);
  document.getElementById('covSectorSelect')?.addEventListener('change', (e) => {
    loadSectorIntoPlanner(Number(e.target.value) || 0);
  });

  document.getElementById('covSaveRouteBtn')?.addEventListener('click', () => {
    if (!APP_STATE.activeRoute.waypoints.length && !generateAndLoadCoverage()) return;
    onSaveRouteFn();
  });

  document.getElementById('covSendStartBtn')?.addEventListener('click', () => {
    if (!APP_STATE.activeRoute.waypoints.length && !generateAndLoadCoverage()) return;
    onSendStartFn();
  });

  updatePickButtonsUi();
  updateSummaryUi(null, 0);
}
