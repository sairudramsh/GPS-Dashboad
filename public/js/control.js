import { HARDWARE_SPEC } from './config.js';
import { APP_STATE, persistSettings, addLocalEvent, playObstacleTone, playWarningTone } from './state.js';
import { dispatchRobotCommand } from './api.js';

let heldDir = null;
let holdTimer = null;
let notifyFn = () => {};
let lastFrontBlocked = false;
let lastRearBlocked = false;

const MOTOR_MAP = {
  F: ['FORWARD', 'FORWARD', 'FORWARD', 'FORWARD'],
  B: ['REVERSE', 'REVERSE', 'REVERSE', 'REVERSE'],
  L: ['REVERSE', 'FORWARD', 'REVERSE', 'FORWARD'],
  R: ['FORWARD', 'REVERSE', 'FORWARD', 'REVERSE'],
  S: ['STOPPED', 'STOPPED', 'STOPPED', 'STOPPED']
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

export function initRobotControl(onNotify) {
  if (typeof onNotify === 'function') notifyFn = onNotify;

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
}

function renderObstacleSensor(distId, stateId, cm, online) {
  const distEl = document.getElementById(distId);
  const stateEl = document.getElementById(stateId);
  if (!distEl || !stateEl) return;

  if (!online || cm === null || cm === undefined || cm < 0) {
    distEl.textContent = 'NO ECHO / UNAVAILABLE';
    stateEl.textContent = 'UNAVAILABLE';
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

  renderObstacleSensor('obsFrontDist', 'obsFrontState', telemetry?.front_cm, online);
  renderObstacleSensor('obsRearDist', 'obsRearState', telemetry?.rear_cm, online);

  const fBlocked = Boolean(online && telemetry?.front_cm > 0 && telemetry.front_cm < HARDWARE_SPEC.obstacleThresholdCm);
  const rBlocked = Boolean(online && telemetry?.rear_cm > 0 && telemetry.rear_cm < HARDWARE_SPEC.obstacleThresholdCm);

  const fWarn = Boolean(online && telemetry?.front_cm >= HARDWARE_SPEC.obstacleThresholdCm && telemetry.front_cm <= (APP_STATE.settings.thresholds.obstacleWarnCm || 45));
  const rWarn = Boolean(online && telemetry?.rear_cm >= HARDWARE_SPEC.obstacleThresholdCm && telemetry.rear_cm <= (APP_STATE.settings.thresholds.obstacleWarnCm || 45));

  if ((fWarn || rWarn) && !fBlocked && !rBlocked) {
    playWarningTone('warn');
  }

  if (fBlocked && !lastFrontBlocked) {
    addLocalEvent('danger', 'obstacle', 'Front obstacle (< 25 cm)', `Front HC-SR04 measured ${telemetry.front_cm} cm.`);
    playObstacleTone();
  }
  if (rBlocked && !lastRearBlocked) {
    addLocalEvent('danger', 'obstacle', 'Rear obstacle (< 25 cm)', `Rear HC-SR04 measured ${telemetry.rear_cm} cm.`);
    playObstacleTone();
  }
  lastFrontBlocked = fBlocked;
  lastRearBlocked = rBlocked;
}
