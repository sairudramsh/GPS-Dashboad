import { APP_STATE, exportCsv, formatTime } from './state.js';
import { dispatchRobotCommand } from './api.js';

const COMPONENTS = [
  { id: 'esp32', name: 'ESP32 DevKit V1', bus: 'Wi-Fi / API' },
  { id: 'dht11', name: 'DHT11 Temp & Humidity', bus: 'GPIO 4' },
  { id: 'mq135', name: 'MQ-135 Gas Sensor', bus: 'GPIO 36 (ADC1)' },
  { id: 'soil', name: 'Capacitive Soil Moisture', bus: 'GPIO 39 (ADC1)' },
  { id: 'front_ultra', name: 'Front HC-SR04 Ultrasonic', bus: 'GPIO 26 / 34' },
  { id: 'rear_ultra', name: 'Rear HC-SR04 Ultrasonic', bus: 'GPIO 27 / 35' },
  { id: 'gps', name: 'NEO-6M GPS Module', bus: 'UART2 GPIO 16 / 17' },
  { id: 'motors', name: 'Dual L298N Motor System', bus: 'GPIO 13,14,18,19,21,22,23,25' },
  { id: 'cam', name: 'ESP32-CAM Module', bus: 'Independent Wi-Fi Stream' }
];

const BADGE_CLASS = {
  PASS: 'ok',
  WARNING: 'warn',
  FAIL: 'danger',
  'NOT TESTED': ''
};

function setRow(id, status, reading, detail) {
  APP_STATE.diagResults[id] = { status, reading, detail };
}

function renderTable() {
  const body = document.getElementById('diagBody');
  if (!body) return;
  body.innerHTML = '';

  for (const c of COMPONENTS) {
    const r = APP_STATE.diagResults[c.id] || {
      status: 'NOT TESTED',
      reading: '—',
      detail: 'Click "Run Diagnostics" to evaluate latest telemetry.'
    };
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><strong>${c.name}</strong></td>
      <td class="mono">${c.bus}</td>
      <td><span class="state-pill ${BADGE_CLASS[r.status] || ''}">${r.status}</span></td>
      <td class="mono"></td>
      <td></td>
    `;
    tr.children[3].textContent = r.reading;
    tr.children[4].textContent = r.detail;
    body.appendChild(tr);
  }
}

function renderDiagHistory() {
  const host = document.getElementById('diagHistList');
  if (!host) return;
  if (!APP_STATE.diagHistory.length) {
    host.className = 'event-feed empty-state';
    host.textContent = 'No diagnostic runs recorded in this session yet.';
    return;
  }
  host.className = 'event-feed';
  host.innerHTML = '';
  for (const entry of APP_STATE.diagHistory.slice(0, 12)) {
    const div = document.createElement('div');
    div.className = `event-item ${entry.fail > 0 ? 'danger' : entry.warn > 0 ? 'warn' : ''}`;
    div.innerHTML = `<div class="event-item-head"><strong>${entry.time}</strong><span>${entry.pass} PASS · ${entry.warn} WARN · ${entry.fail} FAIL</span></div><div>${entry.note}</div>`;
    host.appendChild(div);
  }
}

function checkCameraStream(url) {
  if (!url) {
    return Promise.resolve({
      status: 'NOT TESTED',
      reading: 'No URL',
      detail: 'Configure the ESP32-CAM stream URL in Camera Monitoring or Device Configuration.'
    });
  }
  if (window.location.protocol === 'https:' && url.toLowerCase().startsWith('http://')) {
    return Promise.resolve({
      status: 'WARNING',
      reading: 'HTTP on HTTPS',
      detail: 'Browser mixed-content policy blocks local http:// camera streams on an https:// dashboard. Use an HTTPS tunnel/relay.'
    });
  }
  return new Promise((resolve) => {
    const img = new Image();
    const timer = setTimeout(() => {
      img.src = '';
      resolve({ status: 'WARNING', reading: 'Timed out', detail: 'Stream URL did not respond within 3 s. Verify ESP32-CAM power and Wi-Fi.' });
    }, 3000);
    img.onload = () => {
      clearTimeout(timer);
      resolve({ status: 'PASS', reading: 'Reachable', detail: 'Image stream responded.' });
    };
    img.onerror = () => {
      clearTimeout(timer);
      resolve({ status: 'FAIL', reading: 'Unreachable', detail: 'Could not load stream URL. Check IP/tunnel and ESP32-CAM status.' });
    };
    img.src = url;
  });
}

export async function runSystemDiagnostics(onNotify) {
  const t = APP_STATE.lastTelemetry;
  const online = APP_STATE.online;

  if (!online || !t) {
    setRow('esp32', 'FAIL', 'OFFLINE', 'No active telemetry from ESP32. Check Wi-Fi, cloud credentials, or Local LAN URL.');
    ['dht11', 'mq135', 'soil', 'front_ultra', 'rear_ultra', 'gps'].forEach((id) => {
      setRow(id, 'FAIL', 'UNAVAILABLE', 'Cannot verify sensor while ESP32 is offline.');
    });
  } else {
    const rssi = t.robot?.wifi_rssi;
    if (rssi == null) {
      setRow('esp32', 'WARNING', 'Connected (no RSSI)', 'Telemetry received, Wi-Fi RSSI missing.');
    } else if (rssi < -85) {
      setRow('esp32', 'WARNING', `${rssi} dBm`, 'Weak Wi-Fi signal (< -85 dBm). Move closer to AP or improve antenna placement.');
    } else {
      setRow('esp32', 'PASS', `${rssi} dBm · up ${t.robot?.uptime_s ?? 0}s`, 'ESP32 telemetry link healthy.');
    }

    if (t.temperature == null || t.humidity == null) {
      setRow('dht11', 'FAIL', 'null', 'DHT11 returned NaN/null. Check GPIO 4 data wire, 5V/3.3V supply, and pull-up resistor.');
    } else {
      setRow('dht11', 'PASS', `${t.temperature} °C · ${t.humidity} %`, 'Reading within valid DHT11 operating envelope (uncalibrated).');
    }

    if (t.gas_raw == null) {
      setRow('mq135', 'FAIL', '—', 'Missing gas_raw field.');
    } else if (t.gas_raw <= 5 || t.gas_raw >= 4090) {
      setRow('mq135', 'WARNING', `ADC ${t.gas_raw} (${t.gas_voltage} V)`, 'ADC near rail extreme. Check MQ-135 heater supply & 10k/20k divider on GPIO 36.');
    } else {
      setRow('mq135', 'PASS', `ADC ${t.gas_raw} · ${t.gas_voltage} V · ${t.gas_percent}%`, 'ADC signal present (relative only; requires gas calibration).');
    }

    if (t.soil_raw == null) {
      setRow('soil', 'FAIL', '—', 'Missing soil_raw field.');
    } else if (t.soil_raw <= 10 || t.soil_raw >= 4090) {
      setRow('soil', 'WARNING', `ADC ${t.soil_raw} (${t.soil_percent}%)`, 'ADC near rail extreme. Verify capacitive probe wiring on GPIO 39.');
    } else {
      setRow('soil', 'PASS', `ADC ${t.soil_raw} · ${t.soil_percent}%`, 'Analog reading present (requires soil-specific calibration).');
    }

    if (t.front_cm == null || t.front_cm < 0) {
      setRow('front_ultra', 'WARNING', 'NO ECHO (-1)', 'No ultrasonic echo. Check 5V supply, TRIG GPIO 26, ECHO GPIO 34, or max range (> 4 m).');
    } else {
      setRow('front_ultra', 'PASS', `${t.front_cm} cm`, 'Valid echo pulse received.');
    }

    if (t.rear_cm == null || t.rear_cm < 0) {
      setRow('rear_ultra', 'WARNING', 'NO ECHO (-1)', 'No ultrasonic echo. Check 5V supply, TRIG GPIO 27, ECHO GPIO 35, or max range (> 4 m).');
    } else {
      setRow('rear_ultra', 'PASS', `${t.rear_cm} cm`, 'Valid echo pulse received.');
    }

    const sat = t.gps?.satellites ?? 0;
    if (t.gps?.valid) {
      setRow('gps', sat >= 4 ? 'PASS' : 'WARNING', `${sat} sats · ${t.gps.lat.toFixed(5)}, ${t.gps.lng.toFixed(5)}`, sat >= 4 ? 'GPS fix valid.' : 'Fix valid with low satellite count (< 4).');
    } else {
      setRow('gps', 'WARNING', `No fix (${sat} sats)`, 'NEO-6M searching for satellites. Move outdoors with clear sky view; verify RX16/TX17.');
    }
  }

  if (!APP_STATE.diagResults.motors) {
    setRow('motors', 'NOT TESTED', 'Not tested', 'Click "Test Motor Ack" to verify STOP/command acknowledgement safely.');
  }

  const camCheck = await checkCameraStream(APP_STATE.settings.camStreamUrl);
  setRow('cam', camCheck.status, camCheck.reading, camCheck.detail);

  const nowStr = formatTime(new Date().toISOString());
  document.getElementById('diagLastRun').textContent = `Last test: ${nowStr}`;

  const vals = Object.values(APP_STATE.diagResults);
  const summary = {
    time: nowStr,
    pass: vals.filter((v) => v.status === 'PASS').length,
    warn: vals.filter((v) => v.status === 'WARNING').length,
    fail: vals.filter((v) => v.status === 'FAIL').length,
    note: APP_STATE.demoPreview ? 'Run against Simulation Preview' : `Mode: ${APP_STATE.settings.mode.toUpperCase()}`
  };
  APP_STATE.diagHistory.unshift(summary);
  renderTable();
  renderDiagHistory();
  onNotify?.('Diagnostics complete', `${summary.pass} pass · ${summary.warn} warning · ${summary.fail} fail`, summary.fail ? 'warn' : 'ok');
}

export async function runMotorAckTest(onNotify) {
  if (!window.confirm('Motor acknowledgement test sends a STOP command to verify ESP32 command handling. Lift the rover or keep area clear before running drive tests. Continue?')) {
    return;
  }
  const t0 = performance.now();
  try {
    const res = await dispatchRobotCommand('stop', { diagnostic: true });
    const ms = Math.round(performance.now() - t0);
    if (res.ok) {
      setRow('motors', 'PASS', `Ack in ${ms} ms`, 'Command accepted by controller/cloud queue. Note: HTTP/cloud ack does not verify physical wheel rotation.');
      onNotify?.('Motor command ack PASS', `Controller acknowledged STOP in ${ms} ms.`, 'ok');
    } else {
      setRow('motors', 'FAIL', `HTTP ${res.status}`, res.data?.error || 'Command endpoint rejected request.');
      onNotify?.('Motor command ack FAIL', res.data?.error || `HTTP ${res.status}`, 'danger');
    }
  } catch (err) {
    setRow('motors', 'FAIL', 'Error', err.message);
    onNotify?.('Motor command ack FAIL', err.message, 'danger');
  }
  renderTable();
}

export function initDiagnostics(onNotify) {
  renderTable();
  renderDiagHistory();

  document.getElementById('diagRunAllBtn')?.addEventListener('click', () => runSystemDiagnostics(onNotify));
  document.getElementById('diagRunMotorBtn')?.addEventListener('click', () => runMotorAckTest(onNotify));
  document.getElementById('diagExportBtn')?.addEventListener('click', () => {
    const rows = COMPONENTS.map((c) => {
      const r = APP_STATE.diagResults[c.id] || { status: 'NOT TESTED', reading: '—', detail: '' };
      return [new Date().toISOString(), c.name, c.bus, r.status, r.reading, r.detail];
    });
    exportCsv('raven-diagnostics-report.csv', ['timestamp', 'component', 'bus', 'status', 'reading', 'detail'], rows);
  });
}
