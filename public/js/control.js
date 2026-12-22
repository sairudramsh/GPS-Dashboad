import { HARDWARE_SPEC } from './config.js';
import { APP_STATE, persistSettings, addLocalEvent, playObstacleTone, playWarningTone, formatTime } from './state.js';
import { dispatchRobotCommand, ackCloudObstacleEvent } from './api.js';

let heldDir = null;
let holdTimer = null;
let notifyFn = () => {};
let lastObsSignature = '';
let obsSeq = 1;
const localAckSet = new Set();

const OBS_LOCAL_STORAGE_KEY = 'igris_obstacle_history_v1';

function loadLocalObstacleHistory() {
  try {
    const raw = localStorage.getItem(OBS_LOCAL_STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveLocalObstacleHistory() {
  try {
    localStorage.setItem(OBS_LOCAL_STORAGE_KEY, JSON.stringify(APP_STATE.obstacleHistory.slice(0, 80)));
  } catch {
    // Ignore storage errors
  }
}

const MOTOR_MAP = {
  F: ['FORWARD', 'FORWARD', 'FORWARD', 'FORWARD'],
  B: ['REVERSE', 'REVERSE', 'REVERSE', 'REVERSE'],
  L: ['REVERSE', 'FORWARD', 'REVERSE', 'FORWARD'],
  R: ['FORWARD', 'REVERSE', 'FORWARD', 'REVERSE'],
  S: ['STOPPED', 'STOPPED', 'STOPPED', 'STOPPED']
};

const STATE_TONE = {
  CLEAR: 'ok',
  RESUMING: 'ok',
  'CHECKING REAR': 'warn',
  REVERSING: 'warn',
  TURNING: 'warn',
  RECHECKING: 'warn',
  STOPPING: 'warn',
  'OBSTACLE DETECTED': 'danger',
  'RECOVERY FAILED': 'danger',
  'OPERATOR REQUIRED': 'danger',
  'SENSOR UNAVAILABLE': ''
};

const NAV_TO_OBS_STATE = {
  stopping: 'STOPPING',
  checking_rear: 'CHECKING REAR',
  avoiding_back: 'REVERSING',
  avoiding_turn: 'TURNING',
  rechecking: 'RECHECKING',
  resuming: 'RESUMING',
  recovery_failed: 'RECOVERY FAILED',
  operator_required: 'OPERATOR REQUIRED'
};

function setResponseText(txt) {
  const el = document.getElementById('ctrlCmdResponse');
  if (el) el.textContent = txt;
}

async function sendMove(dir) {
  if (APP_STATE.estop.active && dir !== 'S') {
    setResponseText('Blocked: Emergency stop is latched. Reset E-Stop before driving.');
    return;
  }
  try {
    const res = await dispatchRobotCommand('move', { dir });
    setResponseText(`${new Date().toLocaleTimeString()} · dir=${dir} -> ${JSON.stringify(res.data)}`);
    if (!res.ok) {
      notifyFn('Command rejected', res.data?.error || `HTTP ${res.status}`, 'warn');
    }
  } catch (err) {
    setResponseText(`${new Date().toLocaleTimeString()} · dir=${dir} -> ERROR: ${err.message}`);
  }
}

export function stopHoldDrive(sendStop = true) {
  if (holdTimer) {
    clearInterval(holdTimer);
    holdTimer = null;
  }
  document.querySelectorAll('.dpad-btn').forEach((b) => b.classList.remove('active'));
  const wasMoving = heldDir && heldDir !== 'S';
  heldDir = null;
  if (sendStop && wasMoving) {
    sendMove('S');
  }
}

function startHoldDrive(dir) {
  if (dir === 'S') {
    stopHoldDrive(false);
    sendMove('S');
    return;
  }
  if (APP_STATE.estop.active) {
    notifyFn('Emergency Stop Latched', 'Reset the emergency stop before sending movement commands.', 'danger');
    return;
  }
  if (heldDir === dir) return;
  stopHoldDrive(false);
  heldDir = dir;

  const btn = document.querySelector(`.dpad-btn[data-dir="${dir}"]`);
  if (btn) btn.classList.add('active');

  sendMove(dir);
  holdTimer = setInterval(() => {
    if (heldDir === dir) sendMove(dir);
  }, HARDWARE_SPEC.holdRefreshMs);
}

export async function triggerEmergencyStop() {
  stopHoldDrive(false);
  APP_STATE.estop.active = true;
  APP_STATE.estop.awaitingConfirm = true;
  updateEstopUi();

  addLocalEvent('critical', 'safety', 'Emergency stop requested', 'Operator triggered dashboard emergency stop.');
  notifyFn('STOP REQUESTED', 'Sent emergency stop to robot. Awaiting ESP32 confirmation.', 'danger');

  try {
    const res = await dispatchRobotCommand('stop', { emergency: true });
    setResponseText(`${new Date().toLocaleTimeString()} · ESTOP -> ${JSON.stringify(res.data)}`);
    if (!res.ok) {
      notifyFn('Stop delivery error', res.data?.error || `HTTP ${res.status}`, 'danger');
    }
  } catch (err) {
    setResponseText(`${new Date().toLocaleTimeString()} · ESTOP ERROR -> ${err.message}`);
    notifyFn('Stop delivery error', err.message, 'danger');
  }
}

export function resetEmergencyStop() {
  APP_STATE.estop.active = false;
  APP_STATE.estop.awaitingConfirm = false;
  updateEstopUi();
  addLocalEvent('info', 'safety', 'Emergency stop reset', 'Operator reset dashboard movement lock.');
  notifyFn('Emergency stop reset', 'Robot remains stopped until a movement command is issued.', 'ok');
}

function updateEstopUi() {
  const ovState = document.getElementById('overviewEstopState');
  const ovReset = document.getElementById('overviewEstopReset');
  const ctState = document.getElementById('ctrlEstopStatus');
  const ctReset = document.getElementById('ctrlEstopResetBtn');

  let text = 'NORMAL — READY';
  if (APP_STATE.estop.active) {
    text = APP_STATE.estop.awaitingConfirm
      ? 'STOP REQUESTED — AWAITING ROBOT CONFIRMATION'
      : 'STOP CONFIRMED — OPERATOR RESET REQUIRED';
  }

  if (ovState) ovState.textContent = text;
  if (ctState) ctState.textContent = text;
  if (ovReset) ovReset.hidden = !APP_STATE.estop.active;
  if (ctReset) ctReset.hidden = !APP_STATE.estop.active;
}

export function deriveObstacleState(telemetry, online) {
  if (!online || !telemetry) return 'SENSOR UNAVAILABLE';
  const staleMs = (APP_STATE.settings.thresholds.staleSec || 15) * 1000;
  if (APP_STATE.lastSeenAt && (Date.now() - Date.parse(APP_STATE.lastSeenAt)) > staleMs && !APP_STATE.demoPreview) {
    return 'SENSOR UNAVAILABLE';
  }

  const f = telemetry.front_cm;
  const r = telemetry.rear_cm;
  const fValid = typeof f === 'number' && f >= 0;
  const rValid = typeof r === 'number' && r >= 0;
  if (!fValid && !rValid) return 'SENSOR UNAVAILABLE';

  const raw = telemetry.robot?.obstacle_state;
  if (typeof raw === 'string' && raw.trim()) {
    return raw.trim().toUpperCase().replace(/_/g, ' ');
  }
  const navMapped = NAV_TO_OBS_STATE[telemetry.nav?.state];
  if (navMapped) return navMapped;
  if (telemetry.robot?.obstacle_front || telemetry.robot?.obstacle_rear ||
      (fValid && f < HARDWARE_SPEC.obstacleThresholdCm) ||
      (rValid && r < HARDWARE_SPEC.obstacleThresholdCm)) {
    return 'OBSTACLE DETECTED';
  }
  return 'CLEAR';
}

function coneColors(cm, online) {
  if (!online || cm === null || cm === undefined || cm < 0) {
    return { fill: 'rgba(148,163,184,0.18)', stroke: '#64748b', txt: '#94a3b8' };
  }
  const warnCm = APP_STATE.settings.thresholds.obstacleWarnCm || 45;
  if (cm < HARDWARE_SPEC.obstacleThresholdCm) {
    return { fill: 'rgba(239,68,68,0.34)', stroke: '#ef4444', txt: '#fecaca' };
  }
  if (cm <= warnCm) {
    return { fill: 'rgba(245,158,11,0.30)', stroke: '#f59e0b', txt: '#fde68a' };
  }
  return { fill: 'rgba(16,185,129,0.24)', stroke: '#10b981', txt: '#6ee7b7' };
}

function renderObstacleSensor(distId, stateId, cm, online) {
  const distEl = document.getElementById(distId);
  const stateEl = document.getElementById(stateId);
  if (!distEl || !stateEl) return;

  if (!online || cm === null || cm === undefined || cm < 0) {
    distEl.textContent = 'SENSOR UNAVAILABLE';
    stateEl.textContent = online ? 'NO ECHO / UNAVAILABLE' : 'SENSOR UNAVAILABLE';
    stateEl.className = 'state-pill';
    return;
  }

  distEl.textContent = `${cm} cm`;
  const warnCm = APP_STATE.settings.thresholds.obstacleWarnCm || 45;
  if (cm < HARDWARE_SPEC.obstacleThresholdCm) {
    stateEl.textContent = 'OBSTACLE DETECTED (< 25 cm)';
    stateEl.className = 'state-pill danger';
  } else if (cm <= warnCm) {
    stateEl.textContent = 'APPROACHING THRESHOLD';
    stateEl.className = 'state-pill warn';
  } else {
    stateEl.textContent = 'CLEAR';
    stateEl.className = 'state-pill ok';
  }
}

export function renderObstacleHistoryTable() {
  const body = document.getElementById('obsHistBody');
  if (!body) return;
  body.innerHTML = '';

  const cloudObs = (APP_STATE.events || [])
    .filter((e) => e.category === 'obstacle')
    .map((e) => {
      const m = e.metadata || {};
      const ack = Boolean(m.acknowledged || localAckSet.has(String(e.id)));
      return {
        id: e.id,
        cloud: typeof e.id === 'number',
        at: e.created_at,
        front_cm: m.front_cm ?? '—',
        rear_cm: m.rear_cm ?? '—',
        status: m.obstacle_state || e.title || 'OBSTACLE DETECTED',
        action: m.recovery_action || '—',
        result: m.recovery_result || e.message || '—',
        acknowledged: ack
      };
    });

  const merged = [...APP_STATE.obstacleHistory, ...cloudObs]
    .sort((a, b) => Date.parse(b.at || 0) - Date.parse(a.at || 0))
    .slice(0, 50);

  if (!merged.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 8;
    td.className = 'muted-label';
    td.textContent = 'No obstacle events recorded yet.';
    tr.appendChild(td);
    body.appendChild(tr);
    return;
  }

  for (const ev of merged) {
    const tr = document.createElement('tr');
    const fmtCm = (v) => (typeof v === 'number' ? (v >= 0 ? `${v} cm` : 'UNAVAIL') : String(v));
    const vals = [
      String(ev.id),
      formatTime(ev.at),
      fmtCm(ev.front_cm),
      fmtCm(ev.rear_cm),
      ev.status,
      ev.action,
      ev.result
    ];
    vals.forEach((v) => {
      const td = document.createElement('td');
      td.textContent = v;
      tr.appendChild(td);
    });
    const tdAck = document.createElement('td');
    if (ev.acknowledged) {
      tdAck.innerHTML = '<span class="state-pill ok">ACK</span>';
    } else {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-gold btn-xs';
      btn.textContent = 'Acknowledge';
      btn.onclick = async () => {
        ev.acknowledged = true;
        localAckSet.add(String(ev.id));
        saveLocalObstacleHistory();
        if (ev.cloud && APP_STATE.settings.mode === 'cloud' && APP_STATE.auth.authenticated) {
          try { await ackCloudObstacleEvent(APP_STATE.settings.deviceId, ev.id); } catch { /* local fallback marked */ }
        }
        renderObstacleHistoryTable();
      };
      tdAck.appendChild(btn);
    }
    tr.appendChild(tdAck);
    body.appendChild(tr);
  }
}

export function initRobotControl(onNotify) {
  if (typeof onNotify === 'function') notifyFn = onNotify;
  APP_STATE.obstacleHistory = loadLocalObstacleHistory();

  document.querySelectorAll('.dpad-btn').forEach((btn) => {
    const dir = btn.dataset.dir;
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      btn.setPointerCapture?.(e.pointerId);
      startHoldDrive(dir);
    });
    const release = () => {
      if (heldDir === dir && dir !== 'S') stopHoldDrive(true);
    };
    btn.addEventListener('pointerup', release);
    btn.addEventListener('pointercancel', release);
  });

  const keyMap = {
    w: 'F', ArrowUp: 'F',
    s: 'B', ArrowDown: 'B',
    a: 'L', ArrowLeft: 'L',
    d: 'R', ArrowRight: 'R',
    ' ': 'S'
  };

  window.addEventListener('keydown', (e) => {
    const activeView = document.querySelector('.view.active')?.dataset.view;
    if (activeView !== 'control') return;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
    const dir = keyMap[e.key] || keyMap[e.key.toLowerCase()];
    if (!dir) return;
    e.preventDefault();
    startHoldDrive(dir);
  });

  window.addEventListener('keyup', (e) => {
    const dir = keyMap[e.key] || keyMap[e.key.toLowerCase()];
    if (dir && dir !== 'S' && heldDir === dir) stopHoldDrive(true);
  });

  window.addEventListener('blur', () => stopHoldDrive(true));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopHoldDrive(true);
  });

  document.getElementById('overviewEstopBtn')?.addEventListener('click', triggerEmergencyStop);
  document.getElementById('ctrlEstopBtn')?.addEventListener('click', triggerEmergencyStop);
  document.getElementById('overviewEstopReset')?.addEventListener('click', resetEmergencyStop);
  document.getElementById('ctrlEstopResetBtn')?.addEventListener('click', resetEmergencyStop);

  document.getElementById('obsAckAllBtn')?.addEventListener('click', async () => {
    for (const ev of APP_STATE.obstacleHistory) ev.acknowledged = true;
    for (const ev of (APP_STATE.events || [])) {
      if (ev.category === 'obstacle') {
        localAckSet.add(String(ev.id));
        if (typeof ev.id === 'number' && APP_STATE.settings.mode === 'cloud' && APP_STATE.auth.authenticated) {
          try { await ackCloudObstacleEvent(APP_STATE.settings.deviceId, ev.id); } catch { /* ignore */ }
        }
      }
    }
    saveLocalObstacleHistory();
    renderObstacleHistoryTable();
    notifyFn('Alerts acknowledged', 'All recorded obstacle events marked acknowledged.', 'ok');
  });

  const audioToggle = document.getElementById('audioAlertToggle');
  if (audioToggle) {
    audioToggle.checked = Boolean(APP_STATE.settings.audioAlert);
    audioToggle.onchange = () => {
      persistSettings({ audioAlert: audioToggle.checked });
      window.dispatchEvent(new CustomEvent('igris:audio-changed'));
      if (audioToggle.checked) playWarningTone('ok', { force: true });
    };
  }

  updateEstopUi();
  renderObstacleHistoryTable();
}

export function updateControlAndSafetyView(telemetry, online) {
  const motion = online && telemetry?.robot?.motion ? telemetry.robot.motion : 'S';

  if (APP_STATE.estop.active && APP_STATE.estop.awaitingConfirm && online && motion === 'S') {
    APP_STATE.estop.awaitingConfirm = false;
    updateEstopUi();
    addLocalEvent('warn', 'safety', 'Emergency stop confirmed', 'ESP32 telemetry confirmed motion=S.');
  }

  const motionNames = { F: 'FORWARD (F)', B: 'BACKWARD (B)', L: 'LEFT (L)', R: 'RIGHT (R)', S: 'STOPPED (S)' };
  const pill = document.getElementById('ctrlMotionPill');
  if (pill) {
    pill.textContent = online ? (motionNames[motion] || motion) : 'OFFLINE';
    pill.className = `state-pill ${online ? (motion === 'S' ? 'cyan' : 'ok') : ''}`;
  }

  const states = MOTOR_MAP[online ? motion : 'S'] || MOTOR_MAP.S;
  ['motorFL', 'motorFR', 'motorRL', 'motorRR'].forEach((id, idx) => {
    const box = document.getElementById(id);
    if (!box) return;
    const st = states[idx];
    box.querySelector('strong').textContent = st;
    box.className = `motor-box ${st === 'FORWARD' ? 'fwd' : st === 'REVERSE' ? 'rev' : ''}`;
  });

  const fCm = telemetry?.front_cm;
  const rCm = telemetry?.rear_cm;
  renderObstacleSensor('obsFrontDist', 'obsFrontState', fCm, online);
  renderObstacleSensor('obsRearDist', 'obsRearState', rCm, online);

  const fBlocked = Boolean(online && typeof fCm === 'number' && fCm >= 0 && fCm < HARDWARE_SPEC.obstacleThresholdCm);
  const rBlocked = Boolean(online && typeof rCm === 'number' && rCm >= 0 && rCm < HARDWARE_SPEC.obstacleThresholdCm);
  const fAvail = Boolean(online && typeof fCm === 'number' && fCm >= 0);
  const rAvail = Boolean(online && typeof rCm === 'number' && rCm >= 0);

  let dirLabel = 'SENSOR UNAVAILABLE';
  if (online && (fAvail || rAvail)) {
    if (fBlocked && rBlocked) dirLabel = 'FRONT & REAR';
    else if (fBlocked) dirLabel = 'FRONT';
    else if (rBlocked) dirLabel = 'REAR';
    else dirLabel = 'NONE (CLEAR)';
  }
  const dirEl = document.getElementById('obsDirectionTxt');
  if (dirEl) dirEl.textContent = dirLabel;

  // Update top-view SVG
  const fc = coneColors(fCm, online);
  const rc = coneColors(rCm, online);
  const fCone = document.getElementById('obsFrontCone');
  const rCone = document.getElementById('obsRearCone');
  const fSvgTxt = document.getElementById('obsSvgFrontTxt');
  const rSvgTxt = document.getElementById('obsSvgRearTxt');
  const dirSvgTxt = document.getElementById('obsSvgDirTxt');
  if (fCone) { fCone.setAttribute('fill', fc.fill); fCone.setAttribute('stroke', fc.stroke); }
  if (rCone) { rCone.setAttribute('fill', rc.fill); rCone.setAttribute('stroke', rc.stroke); }
  if (fSvgTxt) {
    fSvgTxt.textContent = online && fAvail ? `${fCm} cm` : 'UNAVAILABLE';
    fSvgTxt.setAttribute('fill', fc.txt);
  }
  if (rSvgTxt) {
    rSvgTxt.textContent = online && rAvail ? `${rCm} cm` : 'UNAVAILABLE';
    rSvgTxt.setAttribute('fill', rc.txt);
  }
  if (dirSvgTxt) dirSvgTxt.textContent = `DIR: ${dirLabel}`;

  // Update 10-state Obstacle Response FSM
  const obsState = deriveObstacleState(telemetry, online);
  const tone = STATE_TONE[obsState] || '';
  const obsPill = document.getElementById('obsResponseStatePill');
  if (obsPill) {
    obsPill.textContent = obsState;
    obsPill.className = `state-pill ${tone}`;
  }
  document.querySelectorAll('#obsStateSteps .obs-step-chip').forEach((chip) => {
    const match = chip.dataset.obsState === obsState;
    chip.className = match ? `obs-step-chip active ${tone}` : 'obs-step-chip';
  });

  const recAction = online ? (telemetry?.robot?.recovery_action || (obsState === 'CLEAR' ? 'None' : obsState)) : 'Unavailable';
  const recResult = online ? (telemetry?.robot?.recovery_result || (obsState === 'CLEAR' ? 'Path clear' : 'Active')) : 'Unavailable';
  const actEl = document.getElementById('obsRecoveryActionTxt');
  const resEl = document.getElementById('obsRecoveryResultTxt');
  if (actEl) actEl.textContent = recAction;
  if (resEl) resEl.textContent = recResult;

  // Trigger audio warning and record obstacle event transitions
  const fWarn = Boolean(online && fAvail && fCm >= HARDWARE_SPEC.obstacleThresholdCm && fCm <= (APP_STATE.settings.thresholds.obstacleWarnCm || 45));
  const rWarn = Boolean(online && rAvail && rCm >= HARDWARE_SPEC.obstacleThresholdCm && rCm <= (APP_STATE.settings.thresholds.obstacleWarnCm || 45));
  if ((fWarn || rWarn) && !fBlocked && !rBlocked) {
    playWarningTone('warn');
  }

  if (online && obsState !== 'CLEAR' && obsState !== 'SENSOR UNAVAILABLE' && obsState !== lastObsSignature) {
    if (fBlocked || rBlocked || obsState === 'RECOVERY FAILED' || obsState === 'OPERATOR REQUIRED') {
      playObstacleTone();
    } else {
      playWarningTone('warn');
    }
    const id = `OBS-${String(obsSeq++).padStart(4, '0')}`;
    if (APP_STATE.demoPreview || APP_STATE.settings.mode === 'local') {
      APP_STATE.obstacleHistory.unshift({
        id,
        at: new Date().toISOString(),
        front_cm: fCm ?? -1,
        rear_cm: rCm ?? -1,
        status: obsState,
        action: recAction,
        result: recResult,
        acknowledged: false
      });
      if (APP_STATE.obstacleHistory.length > 80) APP_STATE.obstacleHistory.pop();
      saveLocalObstacleHistory();
    }
    addLocalEvent(
      obsState === 'OPERATOR REQUIRED' || obsState === 'RECOVERY FAILED' ? 'critical' : 'danger',
      'obstacle',
      `Obstacle state: ${obsState}`,
      `Front ${fAvail ? `${fCm} cm` : 'UNAVAIL'} · Rear ${rAvail ? `${rCm} cm` : 'UNAVAIL'} · ${recAction}`
    );
  }
  lastObsSignature = obsState;
  renderObstacleHistoryTable();
}

