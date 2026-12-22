import { HARDWARE_SPEC } from './config.js';
import {
  APP_STATE, persistSettings, persistThresholds, resetDefaultThresholds,
  resetSandboxState, addLocalEvent, formatTime, exportCsv,
  playWarningTone, unlockAudioContext
} from './state.js';
import {
  checkHealth, getSession, login, logout, setupAdmin,
  fetchCloudState, fetchCloudHistory, fetchCloudDevice,
  fetchLocalData, isMixedContentBlocked
} from './api.js';
import { initRover3D, updateRover3DTelemetry } from './rover3d.js';
import { initCharts, updateLiveCharts, updateAnalyticsCharts } from './charts.js';
import { initGpsMap, invalidateGpsMap, getGpsStatusState, updateGpsView, refreshSavedGpsData } from './map.js';
import { initRobotControl, updateControlAndSafetyView } from './control.js';
import { initDiagnostics } from './diagnostics.js';

const VIEW_TITLES = {
  overview: 'Overview Command Centre',
  monitoring: 'Live Environmental Monitoring',
  gps: 'GPS Navigation & Route Planning',
  control: 'Robot Movement & Safety Control',
  camera: 'ESP32-CAM Live Monitoring',
  analytics: 'Environmental Analytics',
  history: 'Mission History & Event Audit',
  diagnostics: 'System Diagnostics & Self-Test',
  device: 'Device Configuration & Pinout',
  settings: 'System Settings & Profile'
};

let pollTimer = null;
let demoStep = 0;
let lastWarnSignature = '';
let wasEverOnline = false;

function showToast(title, message, kind = 'info', ttlMs = 5500) {
  if (kind === 'warn' || kind === 'danger') {
    playWarningTone(kind);
  }
  if (!APP_STATE.settings.toasts) return;
  const host = document.getElementById('toastRegion');
  if (!host) return;
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  const copy = document.createElement('div');
  copy.innerHTML = `<strong></strong><div class="muted-label"></div>`;
  copy.querySelector('strong').textContent = title;
  copy.querySelector('div').textContent = message;
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'icon-btn';
  close.textContent = '×';
  close.onclick = () => el.remove();
  el.append(copy, close);
  host.appendChild(el);
  if (ttlMs > 0) setTimeout(() => el.remove(), ttlMs);
}

function switchView(viewName) {
  document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.nav === viewName));
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.dataset.view === viewName));
  document.getElementById('pageTitle').textContent = VIEW_TITLES[viewName] || 'IGRIS';
  if (viewName === 'gps') invalidateGpsMap();
  if (viewName === 'analytics') refreshCloudAnalytics();
  // Close mobile sidebar
  document.getElementById('sidebar')?.classList.remove('open');
  document.getElementById('sidebarBackdrop').hidden = true;
}

function renderNotifications() {
  const list = document.getElementById('notifList');
  const count = document.getElementById('notifCount');
  if (count) count.textContent = String(APP_STATE.notifications.length);
  if (!list) return;
  list.innerHTML = '';
  if (!APP_STATE.notifications.length) {
    list.innerHTML = '<div class="muted-label">No active notifications.</div>';
    return;
  }
  for (const n of APP_STATE.notifications.slice(0, 20)) {
    const div = document.createElement('div');
    div.className = `event-item ${n.severity || 'info'}`;
    div.innerHTML = `<div class="event-item-head"><strong></strong><span class="mono">${formatTime(n.created_at)}</span></div><div></div>`;
    div.querySelector('strong').textContent = n.title;
    div.children[1].textContent = n.message;
    list.appendChild(div);
  }
}

function renderEventFeed(containerId, items, emptyText) {
  const host = document.getElementById(containerId);
  if (!host) return;
  if (!items.length) {
    host.className = 'event-feed empty-state';
    host.textContent = emptyText;
    return;
  }
  host.className = 'event-feed';
  host.innerHTML = '';
  for (const ev of items.slice(0, 25)) {
    const div = document.createElement('div');
    div.className = `event-item ${ev.severity || 'info'}`;
    div.innerHTML = `<div class="event-item-head"><strong></strong><span class="mono">${formatTime(ev.created_at)}</span></div><div></div>`;
    div.querySelector('strong').textContent = ev.title;
    div.children[1].textContent = ev.message;
    host.appendChild(div);
  }
}

function updateTopbarAndBanner() {
  const mode = APP_STATE.settings.mode;
  const modeText = APP_STATE.demoPreview ? 'TEST SANDBOX' : mode === 'local' ? 'LOCAL LAN' : 'REMOTE CLOUD';
  document.getElementById('hdrModeText').textContent = modeText;
  document.getElementById('hdrModePill').className = `status-pill ${APP_STATE.demoPreview ? 'warn' : 'cyan'}`;
  document.getElementById('sidebarModeLabel').textContent = modeText;
  document.getElementById('ovMode').textContent = modeText;

  const espPill = document.getElementById('hdrEspPill');
  const espText = document.getElementById('hdrEspText');
  if (mode === 'cloud' && APP_STATE.cloudConfigured === false && !APP_STATE.demoPreview) {
    espText.textContent = 'CLOUD BACKEND NOT CONFIGURED';
    espPill.className = 'status-pill warn';
  } else if (APP_STATE.online) {
    espText.textContent = APP_STATE.demoPreview ? 'TEST SANDBOX' : 'ESP32 ONLINE';
    espPill.className = `status-pill ${APP_STATE.demoPreview ? 'warn' : 'ok'}`;
  } else {
    espText.textContent = 'ROBOT OFFLINE';
    espPill.className = 'status-pill danger';
  }

  const gpsState = getGpsStatusState(APP_STATE.lastTelemetry, APP_STATE.online);
  document.getElementById('hdrGpsText').textContent = gpsState.label;
  document.getElementById('hdrGpsPill').className = `status-pill ${gpsState.tone}`;

  const navState = APP_STATE.online ? (APP_STATE.lastTelemetry?.nav?.state || 'idle').toUpperCase() : 'OFFLINE';
  document.getElementById('hdrMissionText').textContent = `MISSION: ${navState}`;
  document.getElementById('hdrMissionPill').className = `status-pill ${APP_STATE.lastTelemetry?.nav?.active ? 'cyan' : ''}`;

  // Mode Notice Bar
  const bar = document.getElementById('modeNoticeBar');
  const txt = document.getElementById('modeNoticeText');
  const signInBtn = document.getElementById('noticeSignIn');
  if (APP_STATE.demoPreview) {
    bar.hidden = false;
    txt.textContent = 'TEST SANDBOX ACTIVE — Displaying synthetic scenario data & virtual command loopback for testing. Disable in Device Configuration for real hardware.';
    signInBtn.hidden = true;
  } else if (mode === 'cloud' && APP_STATE.cloudConfigured === false) {
    bar.hidden = false;
    txt.textContent = 'CLOUD BACKEND NOT CONFIGURED — Add your Supabase project URL/keys and device credentials in Vercel Project Settings (see .env.example), or switch to Mode A (Local LAN) in Device Configuration.';
    signInBtn.hidden = true;
  } else if (mode === 'cloud' && !APP_STATE.auth.authenticated) {
    bar.hidden = false;
    txt.textContent = 'Sign in with an approved operator account to view cloud telemetry and send remote commands.';
    signInBtn.hidden = false;
  } else {
    bar.hidden = true;
  }
}

function formatSoilCondition(pct) {
  if (pct == null) return 'UNAVAILABLE';
  if (pct < 30) return 'DRY';
  if (pct < 70) return 'MODERATE';
  return 'WET';
}

function updateOverviewAndSensors(t, online) {
  const th = APP_STATE.settings.thresholds;

  document.getElementById('kpiLink').textContent = online ? (APP_STATE.demoPreview ? 'PREVIEW' : 'ONLINE') : 'ROBOT OFFLINE';
  document.getElementById('kpiLinkSub').textContent = APP_STATE.lastSeenAt ? `Seen ${formatTime(APP_STATE.lastSeenAt)}` : 'No telemetry';

  const tempOk = online && t?.temperature != null;
  const humOk = online && t?.humidity != null;
  const gasOk = online && t?.gas_percent != null;
  const soilOk = online && t?.soil_percent != null;

  document.getElementById('kpiTemp').textContent = tempOk ? `${t.temperature} °C` : 'UNAVAILABLE';
  document.getElementById('kpiHum').textContent = humOk ? `${t.humidity} %` : 'UNAVAILABLE';
  document.getElementById('kpiGas').textContent = gasOk ? `${t.gas_percent} %` : 'UNAVAILABLE';
  document.getElementById('kpiSoil').textContent = soilOk ? `${t.soil_percent} %` : 'UNAVAILABLE';
  document.getElementById('kpiSat').textContent = online && t?.gps ? `${t.gps.satellites} (${t.gps.valid ? 'FIX' : 'NO FIX'})` : 'OFFLINE';
  document.getElementById('kpiFront').textContent = !online ? 'OFFLINE' : (t?.front_cm >= 0 ? `${t.front_cm} cm` : 'NO ECHO');
  document.getElementById('kpiRear').textContent = !online ? 'OFFLINE' : (t?.rear_cm >= 0 ? `${t.rear_cm} cm` : 'NO ECHO');
  document.getElementById('kpiRssi').textContent = online && t?.robot?.wifi_rssi != null ? `${t.robot.wifi_rssi} dBm` : 'OFFLINE';
  document.getElementById('kpiNav').textContent = online && t?.nav?.state ? t.nav.state.toUpperCase() : 'OFFLINE';

  document.getElementById('ovLastSeen').textContent = APP_STATE.lastSeenAt ? formatTime(APP_STATE.lastSeenAt) : 'Never';
  document.getElementById('ovUptime').textContent = online && t?.robot?.uptime_s != null ? `${t.robot.uptime_s} s` : '—';
  document.getElementById('ovMissionState').textContent = online && t?.nav?.state ? t.nav.state : 'offline';
  document.getElementById('ovWaypoints').textContent = online && t?.nav ? `${t.nav.wp_reached ?? 0} / ${t.nav.wp_total ?? 0}` : '0 / 0';
  document.getElementById('ovMotion').textContent = online && t?.robot?.motion ? t.robot.motion : 'S';

  // Live Monitoring Detail Cards (never replace null/offline with zero!)
  const temps = APP_STATE.history.map((r) => r.temperature).filter((v) => typeof v === 'number');
  const hums = APP_STATE.history.map((r) => r.humidity).filter((v) => typeof v === 'number');

  const monTempStatus = document.getElementById('monTempStatus');
  if (tempOk) {
    const high = t.temperature >= th.tempHigh;
    monTempStatus.textContent = high ? 'HIGH TEMP' : 'NORMAL';
    monTempStatus.className = `state-pill ${high ? 'danger' : 'ok'}`;
    document.getElementById('monTempVal').textContent = `${t.temperature.toFixed(1)} °C`;
    document.getElementById('monTempTime').textContent = formatTime(APP_STATE.lastSeenAt);
    document.getElementById('monTempLastValid').textContent = '';
  } else {
    monTempStatus.textContent = online ? 'SENSOR OFFLINE' : 'UNAVAILABLE';
    monTempStatus.className = 'state-pill warn';
    document.getElementById('monTempVal').textContent = 'SENSOR OFFLINE';
    document.getElementById('monTempLastValid').textContent = APP_STATE.lastValid.temperature
      ? `Last valid: ${APP_STATE.lastValid.temperature.val} °C at ${formatTime(APP_STATE.lastValid.temperature.at)}`
      : 'No valid reading recorded yet.';
  }
  document.getElementById('monTempMin').textContent = temps.length ? `${Math.min(...temps).toFixed(1)} °C` : '—';
  document.getElementById('monTempMax').textContent = temps.length ? `${Math.max(...temps).toFixed(1)} °C` : '—';

  const monHumStatus = document.getElementById('monHumStatus');
  if (humOk) {
    const high = t.humidity >= th.humHigh;
    monHumStatus.textContent = high ? 'HIGH HUMIDITY' : 'NORMAL';
    monHumStatus.className = `state-pill ${high ? 'warn' : 'ok'}`;
    document.getElementById('monHumVal').textContent = `${t.humidity.toFixed(1)} %`;
    document.getElementById('monHumTime').textContent = formatTime(APP_STATE.lastSeenAt);
    document.getElementById('monHumLastValid').textContent = '';
  } else {
    monHumStatus.textContent = online ? 'SENSOR OFFLINE' : 'UNAVAILABLE';
    monHumStatus.className = 'state-pill warn';
    document.getElementById('monHumVal').textContent = 'SENSOR OFFLINE';
    document.getElementById('monHumLastValid').textContent = APP_STATE.lastValid.humidity
      ? `Last valid: ${APP_STATE.lastValid.humidity.val} % at ${formatTime(APP_STATE.lastValid.humidity.at)}`
      : 'No valid reading recorded yet.';
  }
  const humTrend = hums.length >= 2
    ? (hums[hums.length - 1] - hums[hums.length - 2] > 0.5 ? 'Rising' : hums[hums.length - 1] - hums[hums.length - 2] < -0.5 ? 'Falling' : 'Stable')
    : '—';
  document.getElementById('monHumTrend').textContent = humTrend;
  document.getElementById('monHumRange').textContent = hums.length ? `${Math.min(...hums).toFixed(0)}–${Math.max(...hums).toFixed(0)} %` : '—';

  const monGasStatus = document.getElementById('monGasStatus');
  if (gasOk) {
    const high = t.gas_percent >= th.gasHigh;
    monGasStatus.textContent = high ? 'ELEVATED' : 'NORMAL';
    monGasStatus.className = `state-pill ${high ? 'danger' : 'ok'}`;
    document.getElementById('monGasVal').textContent = `${t.gas_percent} %`;
    document.getElementById('monGasRaw').textContent = String(t.gas_raw ?? '—');
    document.getElementById('monGasVolt').textContent = t.gas_voltage != null ? `${Number(t.gas_voltage).toFixed(2)} V` : '—';
    document.getElementById('monGasPct').textContent = `${t.gas_percent} %`;
  } else {
    monGasStatus.textContent = 'UNAVAILABLE';
    monGasStatus.className = 'state-pill';
    document.getElementById('monGasVal').textContent = 'UNAVAILABLE';
    document.getElementById('monGasRaw').textContent = '—';
    document.getElementById('monGasVolt').textContent = '—';
    document.getElementById('monGasPct').textContent = '—';
  }

  const monSoilStatus = document.getElementById('monSoilStatus');
  if (soilOk) {
    const dry = t.soil_percent < th.soilLow;
    monSoilStatus.textContent = dry ? 'DRY ALERT' : formatSoilCondition(t.soil_percent);
    monSoilStatus.className = `state-pill ${dry ? 'warn' : 'ok'}`;
    document.getElementById('monSoilVal').textContent = `${t.soil_percent} %`;
    document.getElementById('monSoilRaw').textContent = String(t.soil_raw ?? '—');
    document.getElementById('monSoilCond').textContent = formatSoilCondition(t.soil_percent);
    document.getElementById('monSoilTime').textContent = formatTime(APP_STATE.lastSeenAt);
  } else {
    monSoilStatus.textContent = 'UNAVAILABLE';
    monSoilStatus.className = 'state-pill';
    document.getElementById('monSoilVal').textContent = 'UNAVAILABLE';
    document.getElementById('monSoilRaw').textContent = '—';
    document.getElementById('monSoilCond').textContent = 'UNAVAILABLE';
    document.getElementById('monSoilTime').textContent = '—';
  }

  // Persistent Safety Alert Banner & Audible Warning evaluation
  const dangerReasons = [];
  const warnReasons = [];
  if (online && t) {
    if (t.front_cm > 0 && t.front_cm < HARDWARE_SPEC.obstacleThresholdCm) dangerReasons.push(`Front obstacle ${t.front_cm} cm`);
    if (t.rear_cm > 0 && t.rear_cm < HARDWARE_SPEC.obstacleThresholdCm) dangerReasons.push(`Rear obstacle ${t.rear_cm} cm`);
    if (t.temperature != null && t.temperature >= th.tempHigh) dangerReasons.push(`High Temp ${t.temperature} °C`);
    if (t.gas_percent != null && t.gas_percent >= th.gasHigh) dangerReasons.push(`Elevated MQ-135 Gas ${t.gas_percent}%`);
    if (t.humidity != null && t.humidity >= th.humHigh) warnReasons.push(`High Humidity ${t.humidity}%`);
    if (t.soil_percent != null && t.soil_percent < th.soilLow) warnReasons.push(`Dry Soil ${t.soil_percent}%`);
    if (t.temperature == null || t.humidity == null) warnReasons.push('DHT11 Sensor Offline');
  } else if (!online && wasEverOnline) {
    warnReasons.push('Robot link lost / Offline');
  }
  if (online) wasEverOnline = true;

  const allWarnings = [...dangerReasons, ...warnReasons];
  const warnSig = allWarnings.join('|');
  if (warnSig && warnSig !== lastWarnSignature) {
    const severity = dangerReasons.length > 0 ? 'danger' : 'warn';
    addLocalEvent(severity, 'alert', dangerReasons.length > 0 ? 'Safety / Threshold Alert' : 'System / Sensor Warning', allWarnings.join(' · '));
    playWarningTone(severity);
  }
  lastWarnSignature = warnSig;

  const banner = document.getElementById('alertBanner');
  if (allWarnings.length > 0) {
    banner.hidden = false;
    document.getElementById('alertTitle').textContent = dangerReasons.length > 0 ? 'SAFETY / ENVIRONMENTAL ALERT' : 'SYSTEM WARNING';
    document.getElementById('alertMessage').textContent = allWarnings.join(' · ');
  } else if (!APP_STATE.estop.active) {
    banner.hidden = true;
  }

  document.getElementById('rover3dStatus').textContent = online
    ? `MOTION: ${t?.robot?.motion || 'S'} · GPS: ${t?.gps?.valid ? 'FIX' : 'NO FIX'}`
    : 'STATUS: OFFLINE';

  document.getElementById('rawPacketPre').textContent = t ? JSON.stringify(t, null, 2) : 'No packet received.';
}

function renderTelemetryHistoryTable() {
  const body = document.getElementById('monHistBody');
  const count = document.getElementById('monHistCount');
  if (count) count.textContent = `${APP_STATE.history.length} readings captured in session`;
  if (!body) return;
  body.innerHTML = '';
  for (const r of [...APP_STATE.history].reverse().slice(0, 80)) {
    const tr = document.createElement('tr');
    const cells = [
      formatTime(r.received_at),
      r.temperature ?? 'OFFLINE',
      r.humidity ?? 'OFFLINE',
      r.gas_raw ?? '—',
      r.gas_voltage != null ? Number(r.gas_voltage).toFixed(2) : '—',
      r.gas_percent ?? '—',
      r.soil_raw ?? '—',
      r.soil_percent ?? '—',
      r.front_cm >= 0 ? r.front_cm : 'NO ECHO',
      r.rear_cm >= 0 ? r.rear_cm : 'NO ECHO'
    ];
    cells.forEach((c) => {
      const td = document.createElement('td');
      td.textContent = String(c);
      tr.appendChild(td);
    });
    body.appendChild(tr);
  }
}

function renderMissionAndEventsTables() {
  const q = (document.getElementById('historySearch')?.value || '').trim().toLowerCase();

  const cmdBody = document.getElementById('cmdHistBody');
  if (cmdBody) {
    cmdBody.innerHTML = '';
    const cmds = APP_STATE.commands.filter((c) => !q || JSON.stringify(c).toLowerCase().includes(q));
    for (const c of cmds.slice(0, 60)) {
      const tr = document.createElement('tr');
      [formatTime(c.created_at), c.command_type, JSON.stringify(c.payload || {}), c.status, c.issued_by_email || '—'].forEach((v) => {
        const td = document.createElement('td');
        td.textContent = String(v);
        tr.appendChild(td);
      });
      cmdBody.appendChild(tr);
    }
  }

  const evBody = document.getElementById('eventHistBody');
  if (evBody) {
    evBody.innerHTML = '';
    const evs = APP_STATE.events.filter((e) => !q || `${e.title} ${e.message} ${e.category}`.toLowerCase().includes(q));
    for (const e of evs.slice(0, 80)) {
      const tr = document.createElement('tr');
      [formatTime(e.created_at), (e.severity || 'info').toUpperCase(), e.category || 'system', `${e.title}: ${e.message}`].forEach((v) => {
        const td = document.createElement('td');
        td.textContent = String(v);
        tr.appendChild(td);
      });
      evBody.appendChild(tr);
    }
  }

  renderEventFeed('ovEventFeed', APP_STATE.events, 'No events recorded yet.');
  renderEventFeed('safetyEventLog', APP_STATE.events.filter((e) => e.category === 'obstacle' || e.category === 'safety'), 'No obstacle events logged yet.');
  renderEventFeed('anTimeline', APP_STATE.events, 'No environmental events recorded yet.');
  renderNotifications();
}

function updateAnalyticsSummary(rows) {
  const avg = (arr) => arr.length ? (arr.reduce((a, b) => a + b, 0) / arr.length) : null;
  const temps = rows.map((r) => r.temperature).filter((v) => typeof v === 'number');
  const hums = rows.map((r) => r.humidity).filter((v) => typeof v === 'number');
  const gases = rows.map((r) => r.gas_percent).filter((v) => typeof v === 'number');
  const soils = rows.map((r) => r.soil_percent).filter((v) => typeof v === 'number');

  const tAvg = avg(temps), hAvg = avg(hums), gAvg = avg(gases), sAvg = avg(soils);
  document.getElementById('anTempAvg').textContent = tAvg != null ? `${tAvg.toFixed(1)} °C` : '—';
  document.getElementById('anTempMeta').textContent = `${temps.length} valid samples`;
  document.getElementById('anHumAvg').textContent = hAvg != null ? `${hAvg.toFixed(1)} %` : '—';
  document.getElementById('anHumMeta').textContent = `${hums.length} valid samples`;
  document.getElementById('anGasAvg').textContent = gAvg != null ? `${gAvg.toFixed(0)} %` : '—';
  document.getElementById('anGasMeta').textContent = `${gases.length} valid samples (relative)`;
  document.getElementById('anSoilAvg').textContent = sAvg != null ? `${sAvg.toFixed(0)} %` : '—';
  document.getElementById('anSoilMeta').textContent = `${soils.length} valid samples`;

  const gpsBody = document.getElementById('anGpsBody');
  if (gpsBody) {
    gpsBody.innerHTML = '';
    for (const r of rows.filter((x) => x.gps_valid).slice(0, 60)) {
      const tr = document.createElement('tr');
      [formatTime(r.received_at), r.gps_lat?.toFixed(6), r.gps_lng?.toFixed(6), r.temperature ?? '—', r.humidity ?? '—', r.gas_percent ?? '—', r.soil_percent ?? '—']
        .forEach((v) => { const td = document.createElement('td'); td.textContent = String(v); tr.appendChild(td); });
      gpsBody.appendChild(tr);
    }
  }
  updateAnalyticsCharts(rows);
}

async function refreshCloudAnalytics() {
  if (APP_STATE.settings.mode === 'cloud' && APP_STATE.cloudConfigured && APP_STATE.auth.authenticated) {
    const hours = Number(document.getElementById('analyticsRangeSelect')?.value || 24);
    try {
      const res = await fetchCloudHistory(APP_STATE.settings.deviceId, hours, 250);
      if (res.ok && Array.isArray(res.data?.telemetry)) {
        APP_STATE.cloudHistory = res.data.telemetry;
        if (Array.isArray(res.data.events)) APP_STATE.events = res.data.events;
        if (Array.isArray(res.data.commands)) APP_STATE.commands = res.data.commands;
        updateAnalyticsSummary(APP_STATE.cloudHistory);
        renderMissionAndEventsTables();
        return;
      }
    } catch {
      // Fallback to local session rows below
    }
  }
  const sessionRows = [...APP_STATE.history].reverse().map((r) => ({
    received_at: r.received_at,
    temperature: r.temperature,
    humidity: r.humidity,
    gas_percent: r.gas_percent,
    soil_percent: r.soil_percent,
    gps_valid: Boolean(r.gps?.valid),
    gps_lat: r.gps?.lat ?? 0,
    gps_lng: r.gps?.lng ?? 0
  }));
  updateAnalyticsSummary(sessionRows);
}

function ingestTelemetry(raw, receivedAtIso, online) {
  APP_STATE.online = online;
  if (receivedAtIso) APP_STATE.lastSeenAt = receivedAtIso;
  if (raw) {
    APP_STATE.lastTelemetry = raw;
    if (raw.temperature != null) APP_STATE.lastValid.temperature = { val: raw.temperature, at: receivedAtIso };
    if (raw.humidity != null) APP_STATE.lastValid.humidity = { val: raw.humidity, at: receivedAtIso };
    if (raw.gas_percent != null) APP_STATE.lastValid.gas_percent = { val: raw.gas_percent, at: receivedAtIso };
    if (raw.soil_percent != null) APP_STATE.lastValid.soil_percent = { val: raw.soil_percent, at: receivedAtIso };

    const last = APP_STATE.history[APP_STATE.history.length - 1];
    if (!last || last.received_at !== receivedAtIso) {
      APP_STATE.history.push({ ...raw, received_at: receivedAtIso });
      if (APP_STATE.history.length > 500) APP_STATE.history.shift();
    }
  }

  updateTopbarAndBanner();
  updateOverviewAndSensors(APP_STATE.lastTelemetry, APP_STATE.online);
  updateLiveCharts(APP_STATE.history);
  updateGpsView(APP_STATE.lastTelemetry, APP_STATE.online, APP_STATE.commands);
  updateControlAndSafetyView(APP_STATE.lastTelemetry, APP_STATE.online);
  updateRover3DTelemetry(APP_STATE.lastTelemetry, APP_STATE.online);
  renderTelemetryHistoryTable();
  renderMissionAndEventsTables();
}

function generatePreviewPacket() {
  demoStep += 1;
  const s = APP_STATE.simState;
  const scenario = APP_STATE.demoScenario || 'patrol';

  if (scenario === 'patrol' && s.motion === 'F') {
    s.lat = +(s.lat + Math.sin(demoStep * 0.25) * 0.00003).toFixed(6);
    s.lng = +(s.lng + Math.cos(demoStep * 0.25) * 0.00003).toFixed(6);
  }

  if (scenario === 'offline') {
    return {
      temperature: null,
      humidity: null,
      gas_raw: null,
      gas_voltage: null,
      gas_percent: null,
      soil_raw: null,
      soil_percent: null,
      front_cm: -1,
      rear_cm: -1,
      gps: { valid: false, lat: 0, lng: 0, satellites: 1, speed_kmph: 0, altitude_m: 0 },
      robot: { motion: 'S', obstacle_front: false, obstacle_rear: false, uptime_s: demoStep * 2, wifi_rssi: -86 },
      nav: { state: 'waiting_gps', active: false, mission_done: false, wp_total: 0, wp_index: 0, wp_reached: 0, heading: null, start_lat: 0, start_lng: 0 }
    };
  }

  if (scenario === 'obstacle') {
    const phases = [
      { motion: 'S', obs: 'OBSTACLE DETECTED', nav: 'stopping', act: 'Obstacle detected < 25 cm', res: 'Stopping motors' },
      { motion: 'S', obs: 'STOPPING', nav: 'stopping', act: 'Motors stopped', res: 'Preparing rear check' },
      { motion: 'S', obs: 'CHECKING REAR', nav: 'checking_rear', act: 'Checking rear ultrasonic clearance', res: 'Rear 88 cm (clear)' },
      { motion: 'B', obs: 'REVERSING', nav: 'avoiding_back', act: 'Reversing briefly', res: 'Clearing front obstacle' },
      { motion: 'R', obs: 'TURNING', nav: 'avoiding_turn', act: 'Controlled right turn', res: 'Turning away' },
      { motion: 'S', obs: 'RECHECKING', nav: 'rechecking', act: 'Rechecking front sensor', res: 'Checking path' },
      { motion: 'S', obs: 'OPERATOR REQUIRED', nav: 'operator_required', act: 'Recovery halted in test scenario', res: 'Operator intervention required' }
    ];
    const p = phases[(demoStep - 1) % phases.length];
    s.motion = p.motion;
    return {
      temperature: 29.1,
      humidity: 60.2,
      gas_raw: 840,
      gas_voltage: 1.02,
      gas_percent: 21,
      soil_raw: 2100,
      soil_percent: 53,
      front_cm: 14,
      rear_cm: 88,
      gps: { valid: true, lat: s.lat, lng: s.lng, satellites: 7, speed_kmph: 0, altitude_m: 542.1 },
      robot: {
        motion: p.motion,
        obstacle_front: true,
        obstacle_rear: false,
        obstacle_state: p.obs,
        recovery_action: p.act,
        recovery_result: p.res,
        uptime_s: demoStep * 2,
        wifi_rssi: -59
      },
      nav: { state: p.nav, active: p.nav !== 'operator_required' && s.navActive, mission_done: false, wp_total: s.wpTotal, wp_index: s.wpIndex, wp_reached: s.wpReached, heading: 84, target_lat: s.targetLat, target_lng: s.targetLng, distance_m: 18.2, bearing: 82, start_lat: 17.4412, start_lng: 78.3910 }
    };
  }

  if (scenario === 'env_alert') {
    return {
      temperature: 43.2,
      humidity: 88.0,
      gas_raw: 3120,
      gas_voltage: 2.51,
      gas_percent: 78,
      soil_raw: 2810,
      soil_percent: 12,
      front_cm: 64,
      rear_cm: 91,
      gps: { valid: true, lat: s.lat, lng: s.lng, satellites: 8, speed_kmph: s.motion === 'F' ? 1.2 : 0, altitude_m: 542.1 },
      robot: { motion: s.motion, obstacle_front: false, obstacle_rear: false, uptime_s: demoStep * 2, wifi_rssi: -61 },
      nav: { state: s.navState, active: s.navActive, mission_done: false, wp_total: s.wpTotal, wp_index: s.wpIndex, wp_reached: s.wpReached, heading: 84, target_lat: s.targetLat, target_lng: s.targetLng, distance_m: 22.0, bearing: 82, start_lat: 17.4412, start_lng: 78.3910 }
    };
  }

  const frontCm = 68 + Math.round(Math.sin(demoStep * 0.3) * 16);
  return {
    temperature: +(28.4 + Math.sin(demoStep * 0.2) * 1.3).toFixed(1),
    humidity: +(61.5 + Math.cos(demoStep * 0.25) * 4.5).toFixed(1),
    gas_raw: 780 + Math.round(Math.sin(demoStep * 0.35) * 90),
    gas_voltage: +(0.94 + Math.sin(demoStep * 0.35) * 0.11).toFixed(2),
    gas_percent: 19 + Math.round(Math.sin(demoStep * 0.35) * 3),
    soil_raw: 2140,
    soil_percent: 51,
    front_cm: frontCm,
    rear_cm: 94,
    gps: { valid: true, lat: s.lat, lng: s.lng, satellites: 8, speed_kmph: s.motion === 'F' ? 1.4 : 0, altitude_m: 542.1 },
    robot: {
      motion: s.motion,
      obstacle_front: frontCm < 25,
      obstacle_rear: false,
      obstacle_state: frontCm < 25 ? 'OBSTACLE DETECTED' : 'CLEAR',
      recovery_action: 'None',
      recovery_result: 'Path clear',
      uptime_s: demoStep * 2,
      wifi_rssi: -57
    },
    nav: { state: s.navState, active: s.navActive, mission_done: Boolean(s.missionDone), wp_total: s.wpTotal, wp_index: s.wpIndex, wp_reached: s.wpReached, heading: 84, target_lat: s.targetLat, target_lng: s.targetLng, distance_m: 24.5, bearing: 82, start_lat: 17.4412, start_lng: 78.3910 }
  };
}

async function pollOnce() {
  if (APP_STATE.demoPreview) {
    ingestTelemetry(generatePreviewPacket(), new Date().toISOString(), true);
    return;
  }

  if (APP_STATE.settings.mode === 'local') {
    try {
      const res = await fetchLocalData(APP_STATE.settings.localUrl);
      if (res.ok && res.data) {
        ingestTelemetry(res.data, new Date().toISOString(), true);
      } else {
        ingestTelemetry(null, APP_STATE.lastSeenAt, false);
      }
    } catch {
      ingestTelemetry(null, APP_STATE.lastSeenAt, false);
    }
    return;
  }

  // Mode B: Remote Cloud
  if (APP_STATE.cloudConfigured === false || !APP_STATE.auth.authenticated) {
    ingestTelemetry(null, APP_STATE.lastSeenAt, false);
    return;
  }

  try {
    const res = await fetchCloudState(APP_STATE.settings.deviceId);
    if (res.ok && res.data) {
      if (Array.isArray(res.data.commands)) APP_STATE.commands = res.data.commands;
      if (Array.isArray(res.data.events)) APP_STATE.events = res.data.events;
      const online = Boolean(res.data.device?.online);
      const tel = res.data.telemetry || null;
      const seenAt = res.data.received_at || res.data.device?.last_seen_at || null;
      ingestTelemetry(tel, seenAt, online);
      document.getElementById('cfgDeviceHealth').textContent = online ? 'ONLINE' : 'ROBOT OFFLINE';
      document.getElementById('cfgDeviceLastSeen').textContent = seenAt ? formatTime(seenAt) : 'Never';
    } else {
      ingestTelemetry(null, APP_STATE.lastSeenAt, false);
    }
  } catch {
    ingestTelemetry(null, APP_STATE.lastSeenAt, false);
  }
}

function updateAuthUi() {
  const authBtn = document.getElementById('authBtn');
  const profEmail = document.getElementById('profEmail');
  const profRole = document.getElementById('profRole');
  const logoutBtn = document.getElementById('settingsLogoutBtn');

  if (APP_STATE.auth.authenticated && APP_STATE.auth.user) {
    const u = APP_STATE.auth.user;
    authBtn.textContent = `${u.displayName || u.email} (${u.role})`;
    if (profEmail) profEmail.textContent = u.email;
    if (profRole) profRole.textContent = u.role.toUpperCase();
    if (logoutBtn) logoutBtn.hidden = false;
  } else {
    authBtn.textContent = 'Sign In';
    if (profEmail) profEmail.textContent = 'Not signed in';
    if (profRole) profRole.textContent = '—';
    if (logoutBtn) logoutBtn.hidden = true;
  }
  updateTopbarAndBanner();
}

async function refreshSessionAndHealth() {
  try {
    const [h, s] = await Promise.all([checkHealth(), getSession()]);
    APP_STATE.cloudConfigured = Boolean(h.data?.cloudConfigured);
    APP_STATE.auth.authenticated = Boolean(s.data?.authenticated);
    APP_STATE.auth.user = s.data?.user || null;
    document.getElementById('cfgCloudStatus').textContent = APP_STATE.cloudConfigured
      ? 'CONNECTED (Supabase + Vercel)'
      : 'CLOUD BACKEND NOT CONFIGURED';
  } catch {
    APP_STATE.cloudConfigured = false;
    document.getElementById('cfgCloudStatus').textContent = 'API UNREACHABLE';
  }
  updateAuthUi();
  if (APP_STATE.auth.authenticated) {
    await refreshSavedGpsData();
  }
}

function initCamera() {
  const urlInput = document.getElementById('camUrlInput');
  const img = document.getElementById('camImg');
  const placeholder = document.getElementById('camPlaceholder');
  const statusPill = document.getElementById('camStatusPill');
  const secNotice = document.getElementById('camSecurityNotice');
  const connBtn = document.getElementById('camConnectBtn');
  const discBtn = document.getElementById('camDisconnectBtn');

  if (urlInput) urlInput.value = APP_STATE.settings.camStreamUrl || '';

  function updateSecurityNotice(url) {
    if (url && isMixedContentBlocked(url)) {
      secNotice.hidden = false;
      secNotice.textContent = 'Security notice: This dashboard is loaded over HTTPS, so browsers block insecure http:// local ESP32-CAM streams. Configure an HTTPS tunnel/relay URL (e.g. Cloudflare Tunnel) or open the dashboard over local HTTP on the rover Wi-Fi.';
    } else if (url && url.toLowerCase().startsWith('http://')) {
      secNotice.hidden = false;
      secNotice.textContent = 'Local-network-only HTTP stream configured.';
    } else {
      secNotice.hidden = true;
    }
  }

  connBtn?.addEventListener('click', () => {
    const url = (urlInput?.value || '').trim();
    persistSettings({ camStreamUrl: url });
    updateSecurityNotice(url);
    if (!url) {
      showToast('Stream URL missing', 'Enter the ESP32-CAM stream URL first.', 'warn');
      return;
    }
    statusPill.textContent = 'CONNECTING...';
    statusPill.className = 'state-pill warn';
    img.onload = () => {
      img.hidden = false;
      placeholder.hidden = true;
      statusPill.textContent = 'STREAM CONNECTED';
      statusPill.className = 'state-pill ok';
      discBtn.disabled = false;
    };
    img.onerror = () => {
      img.hidden = true;
      placeholder.hidden = false;
      statusPill.textContent = 'CAMERA OFFLINE';
      statusPill.className = 'state-pill danger';
      discBtn.disabled = true;
      showToast('Camera stream failed', 'Unable to load ESP32-CAM stream URL.', 'warn');
    };
    img.src = url;
  });

  discBtn?.addEventListener('click', () => {
    img.src = '';
    img.hidden = true;
    placeholder.hidden = false;
    statusPill.textContent = 'CAMERA OFFLINE';
    statusPill.className = 'state-pill';
    discBtn.disabled = true;
  });

  document.getElementById('camFullscreenBtn')?.addEventListener('click', () => {
    const stage = document.getElementById('camStage');
    if (!document.fullscreenElement) stage?.requestFullscreen?.().catch(() => {});
    else document.exitFullscreen?.();
  });

  updateSecurityNotice(APP_STATE.settings.camStreamUrl);
}

function initFormsAndModals() {
  // Navigation
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.nav));
  });
  document.querySelectorAll('[data-goto-view]').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.gotoView));
  });
  document.getElementById('noticeGoConfig')?.addEventListener('click', () => switchView('device'));

  // Mobile sidebar
  const sidebar = document.getElementById('sidebar');
  const backdrop = document.getElementById('sidebarBackdrop');
  document.getElementById('openSidebar')?.addEventListener('click', () => { sidebar.classList.add('open'); backdrop.hidden = false; });
  document.getElementById('closeSidebar')?.addEventListener('click', () => { sidebar.classList.remove('open'); backdrop.hidden = true; });
  backdrop?.addEventListener('click', () => { sidebar.classList.remove('open'); backdrop.hidden = true; });

  // Notifications & Fullscreen
  const notifPanel = document.getElementById('notifPanel');
  document.getElementById('notifBtn')?.addEventListener('click', () => { notifPanel.hidden = !notifPanel.hidden; });
  document.getElementById('clearNotifBtn')?.addEventListener('click', () => { APP_STATE.notifications.length = 0; renderNotifications(); });
  document.getElementById('dismissAlert')?.addEventListener('click', () => { document.getElementById('alertBanner').hidden = true; });
  document.getElementById('fullscreenBtn')?.addEventListener('click', () => {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
    else document.exitFullscreen?.();
  });

  // Auth & About modals
  const authModal = document.getElementById('authModal');
  const openAuth = () => {
    authModal.hidden = false;
    const notice = document.getElementById('authCloudNotice');
    if (APP_STATE.cloudConfigured === false) {
      notice.hidden = false;
      notice.textContent = 'CLOUD BACKEND NOT CONFIGURED — Configure Supabase and Vercel environment variables first before signing in.';
    } else {
      notice.hidden = true;
    }
  };
  document.getElementById('authBtn')?.addEventListener('click', openAuth);
  document.getElementById('noticeSignIn')?.addEventListener('click', openAuth);
  document.getElementById('settingsAuthBtn')?.addEventListener('click', openAuth);
  document.getElementById('closeAuthModal')?.addEventListener('click', () => { authModal.hidden = true; });

  const aboutModal = document.getElementById('aboutModal');
  document.getElementById('openAboutBtn')?.addEventListener('click', () => { aboutModal.hidden = false; });
  document.getElementById('closeAboutModal')?.addEventListener('click', () => { aboutModal.hidden = true; });

  document.getElementById('loginForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('authErrorMsg');
    errEl.hidden = true;
    const email = document.getElementById('loginEmail').value;
    const password = document.getElementById('loginPassword').value;
    try {
      const res = await login(email, password);
      if (!res.ok) throw new Error(res.data?.error || 'Sign-in failed');
      authModal.hidden = true;
      await refreshSessionAndHealth();
      pollOnce();
      showToast('Signed in', `Welcome, ${res.data.user.email}`, 'ok');
    } catch (err) {
      errEl.hidden = false;
      errEl.textContent = err.message;
    }
  });

  document.getElementById('setupAdminForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('authErrorMsg');
    errEl.hidden = true;
    try {
      const res = await setupAdmin({
        displayName: document.getElementById('setupName').value,
        email: document.getElementById('setupEmail').value,
        password: document.getElementById('setupPassword').value,
        setupKey: document.getElementById('setupKey').value
      });
      if (!res.ok) throw new Error(res.data?.error || 'Bootstrap failed');
      showToast('Admin Created', res.data.message, 'ok');
    } catch (err) {
      errEl.hidden = false;
      errEl.textContent = err.message;
    }
  });

  document.getElementById('settingsLogoutBtn')?.addEventListener('click', async () => {
    await logout();
    await refreshSessionAndHealth();
    showToast('Signed out', 'Cloud session cleared.', 'info');
  });

  // Device Configuration
  const modeSel = document.getElementById('cfgModeSelect');
  const localBox = document.getElementById('cfgLocalBox');
  const cloudBox = document.getElementById('cfgCloudBox');
  const localUrlInp = document.getElementById('cfgLocalUrl');
  const devIdInp = document.getElementById('cfgDeviceIdInput');

  function syncModeBoxes() {
    const isLocal = APP_STATE.settings.mode === 'local';
    if (modeSel) modeSel.value = APP_STATE.settings.mode;
    if (localBox) localBox.hidden = !isLocal;
    if (cloudBox) cloudBox.hidden = isLocal;
    if (localUrlInp) localUrlInp.value = APP_STATE.settings.localUrl;
    if (devIdInp) devIdInp.value = APP_STATE.settings.deviceId;
    document.getElementById('cfgDeviceIdDisplay').textContent = APP_STATE.settings.deviceId;
  }

  modeSel?.addEventListener('change', () => {
    persistSettings({ mode: modeSel.value });
    syncModeBoxes();
    updateTopbarAndBanner();
    pollOnce();
  });

  document.getElementById('cfgSaveLocalBtn')?.addEventListener('click', async () => {
    const url = localUrlInp.value.trim();
    persistSettings({ localUrl: url });
    const resEl = document.getElementById('cfgLocalTestResult');
    resEl.textContent = 'Testing /data...';
    try {
      const r = await fetchLocalData(url);
      if (r.ok) {
        resEl.textContent = 'Connected (/data HTTP 200)';
        pollOnce();
      } else {
        resEl.textContent = `HTTP ${r.status}`;
      }
    } catch (err) {
      resEl.textContent = err.message;
    }
  });

  document.getElementById('cfgSaveCloudBtn')?.addEventListener('click', async () => {
    const id = devIdInp.value.trim() || 'igris-esp32-01';
    persistSettings({ deviceId: id });
    syncModeBoxes();
    try {
      const r = await fetchCloudDevice(id);
      if (r.ok && r.data?.device) {
        document.getElementById('cfgDeviceHealth').textContent = r.data.device.health;
      }
    } catch { /* ignore */ }
    await refreshSavedGpsData();
    pollOnce();
  });

  // Interactive Test Sandbox controls
  const demoBtn = document.getElementById('toggleDemoPreviewBtn');
  const demoBadge = document.getElementById('demoPreviewBadge');
  const scenarioSel = document.getElementById('demoScenarioSelect');

  function syncSandboxUi() {
    if (scenarioSel) scenarioSel.value = APP_STATE.demoScenario;
    if (demoBtn) demoBtn.textContent = APP_STATE.demoPreview ? 'Disable Test Sandbox' : 'Enable Test Sandbox';
    if (demoBadge) {
      demoBadge.textContent = APP_STATE.demoPreview ? 'TEST SANDBOX' : 'REAL DATA ONLY';
      demoBadge.className = `state-pill ${APP_STATE.demoPreview ? 'warn' : ''}`;
    }
  }

  scenarioSel?.addEventListener('change', () => {
    APP_STATE.demoScenario = scenarioSel.value;
    lastWarnSignature = '';
    if (APP_STATE.demoPreview) pollOnce();
  });

  demoBtn?.addEventListener('click', () => {
    APP_STATE.demoPreview = !APP_STATE.demoPreview;
    if (!APP_STATE.demoPreview) {
      APP_STATE.online = false;
      APP_STATE.lastTelemetry = null;
      wasEverOnline = false;
      lastWarnSignature = '';
    }
    syncSandboxUi();
    pollOnce();
  });

  document.getElementById('injectTestTickBtn')?.addEventListener('click', async () => {
    await unlockAudioContext();
    if (!APP_STATE.demoPreview) {
      APP_STATE.demoPreview = true;
      syncSandboxUi();
    }
    APP_STATE.demoScenario = scenarioSel?.value || 'patrol';
    lastWarnSignature = '';
    pollOnce();
    showToast('Test packet injected', `Scenario: ${APP_STATE.demoScenario}`, 'info');
  });

  document.getElementById('resetSandboxBtn')?.addEventListener('click', () => {
    resetSandboxState();
    syncSandboxUi();
    if (APP_STATE.demoPreview) pollOnce();
    showToast('Sandbox reset', 'Virtual rover state reset to Normal Patrol.', 'info');
  });

  window.addEventListener('igris:sandbox-tick', () => {
    if (APP_STATE.demoPreview) pollOnce();
  });

  syncSandboxUi();

  syncModeBoxes();

  // Settings: Thresholds & Theme
  function populateThresholds() {
    const t = APP_STATE.settings.thresholds;
    document.getElementById('thTempHigh').value = t.tempHigh;
    document.getElementById('thHumHigh').value = t.humHigh;
    document.getElementById('thGasHigh').value = t.gasHigh;
    document.getElementById('thSoilLow').value = t.soilLow;
    document.getElementById('thObsWarn').value = t.obstacleWarnCm;
    document.getElementById('thStaleSec').value = t.staleSec;
  }
  populateThresholds();

  document.getElementById('saveThresholdsBtn')?.addEventListener('click', () => {
    persistThresholds({
      tempHigh: Number(document.getElementById('thTempHigh').value),
      humHigh: Number(document.getElementById('thHumHigh').value),
      gasHigh: Number(document.getElementById('thGasHigh').value),
      soilLow: Number(document.getElementById('thSoilLow').value),
      obstacleWarnCm: Number(document.getElementById('thObsWarn').value),
      staleSec: Number(document.getElementById('thStaleSec').value)
    });
    showToast('Thresholds saved', 'Warning limits updated locally.', 'ok');
  });

  document.getElementById('resetThresholdsBtn')?.addEventListener('click', () => {
    resetDefaultThresholds();
    populateThresholds();
    showToast('Thresholds reset', 'Default thresholds restored.', 'info');
  });

  const themeSel = document.getElementById('prefThemeSelect');
  const applyTheme = (theme) => {
    document.documentElement.dataset.theme = theme === 'slate' ? 'slate' : '';
  };
  if (themeSel) {
    themeSel.value = APP_STATE.settings.theme;
    applyTheme(APP_STATE.settings.theme);
    themeSel.onchange = () => {
      persistSettings({ theme: themeSel.value });
      applyTheme(themeSel.value);
    };
  }

  const prefToasts = document.getElementById('prefToasts');
  if (prefToasts) {
    prefToasts.checked = APP_STATE.settings.toasts;
    prefToasts.onchange = () => persistSettings({ toasts: prefToasts.checked });
  }
  const prefAudio = document.getElementById('prefAudio');
  const hdrAudioBtn = document.getElementById('hdrAudioBtn');

  function syncAudioUi() {
    const enabled = Boolean(APP_STATE.settings.audioAlert);
    if (prefAudio) prefAudio.checked = enabled;
    const ctrlAudio = document.getElementById('audioAlertToggle');
    if (ctrlAudio) ctrlAudio.checked = enabled;
    if (hdrAudioBtn) {
      hdrAudioBtn.textContent = enabled ? 'Sound: ON' : 'Sound: OFF';
      hdrAudioBtn.setAttribute('aria-pressed', String(enabled));
      hdrAudioBtn.className = `btn btn-sm ${enabled ? 'btn-cyan' : 'btn-ghost'}`;
    }
  }

  function setAudioEnabled(enabled) {
    persistSettings({ audioAlert: Boolean(enabled) });
    syncAudioUi();
    if (enabled) {
      playWarningTone('ok', { force: true }).then((played) => {
        showToast(
          'Warning sounds enabled',
          played ? 'Audible alerts are active for safety, threshold, and sensor warnings.' : 'Click anywhere once on the page if your browser muted audio.',
          'ok'
        );
      });
    } else {
      showToast('Warning sounds muted', 'Visual alerts remain active.', 'info');
    }
  }

  document.getElementById('testAudioBtn')?.addEventListener('click', async () => {
    if (!APP_STATE.settings.audioAlert) {
      persistSettings({ audioAlert: true });
      syncAudioUi();
    }
    const played = await playWarningTone('danger', { force: true });
    showToast(
      played ? 'Warning sound played' : 'Browser blocked audio',
      played ? 'Danger alarm tone played via WebAudio.' : 'Check your tab mute / OS speaker volume and try clicking again.',
      played ? 'ok' : 'warn'
    );
  });

  hdrAudioBtn?.addEventListener('click', () => setAudioEnabled(!APP_STATE.settings.audioAlert));
  if (prefAudio) {
    prefAudio.onchange = () => setAudioEnabled(prefAudio.checked);
  }
  window.addEventListener('igris:audio-changed', syncAudioUi);
  document.addEventListener('pointerdown', () => { unlockAudioContext(); });
  document.addEventListener('keydown', () => { unlockAudioContext(); });
  syncAudioUi();

  // Exports & Filters
  document.getElementById('monExportCsvBtn')?.addEventListener('click', () => {
    const cols = ['received_at', 'temperature', 'humidity', 'gas_raw', 'gas_voltage', 'gas_percent', 'soil_raw', 'soil_percent', 'front_cm', 'rear_cm'];
    const rows = APP_STATE.history.map((r) => cols.map((c) => r[c] ?? ''));
    exportCsv('igris-environmental-telemetry.csv', cols, rows);
  });
  document.getElementById('monClearHistBtn')?.addEventListener('click', () => {
    APP_STATE.history.length = 0;
    renderTelemetryHistoryTable();
    updateLiveCharts(APP_STATE.history);
  });
  document.getElementById('analyticsRefreshBtn')?.addEventListener('click', refreshCloudAnalytics);
  document.getElementById('analyticsRangeSelect')?.addEventListener('change', refreshCloudAnalytics);
  document.getElementById('analyticsCsvBtn')?.addEventListener('click', () => {
    const src = APP_STATE.cloudHistory.length ? APP_STATE.cloudHistory : APP_STATE.history;
    const cols = ['received_at', 'temperature', 'humidity', 'gas_percent', 'soil_percent', 'front_cm', 'rear_cm'];
    const rows = src.map((r) => cols.map((c) => r[c] ?? ''));
    exportCsv('igris-analytics-report.csv', cols, rows);
  });
  document.getElementById('historySearch')?.addEventListener('input', renderMissionAndEventsTables);
  document.getElementById('historyExportBtn')?.addEventListener('click', () => {
    const rows = APP_STATE.events.map((e) => [e.created_at, e.severity, e.category, e.title, e.message]);
    exportCsv('igris-event-audit-log.csv', ['created_at', 'severity', 'category', 'title', 'message'], rows);
  });
}

async function boot() {
  initCharts();
  initRover3D();
  initGpsMap(showToast);
  initRobotControl(showToast);
  initDiagnostics(showToast);
  initCamera();
  initFormsAndModals();

  setInterval(() => {
    document.getElementById('hdrClock').textContent = new Date().toLocaleTimeString();
  }, 1000);
  document.getElementById('hdrClock').textContent = new Date().toLocaleTimeString();

  await refreshSessionAndHealth();
  await pollOnce();
  pollTimer = setInterval(pollOnce, 2500);
}

boot();
