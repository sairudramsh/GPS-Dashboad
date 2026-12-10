/* ===== SENSOR SELF-TEST =====
   Everything that talks to hardware lives in the DRIVER object below.
   DUMMY mode : simulated kit (with optional fault injection) so you can test the dashboard now.
   LIVE mode  : reads the real packets that arrive from the ARM/ESP32 (see README for the field list).
   When the kit is ready: set DRIVER.mode='live' (or pick "Live" in the card). The checks do not change. */
(function () {
  const $ = id => document.getElementById(id);
  if (!$('stRun')) return;
  const N = 8;                                   /* readings collected per test run */
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const DIRN = ['Forward', 'Backward', 'Left', 'Right'];

  /* ---------- what to test ---------- */
  const TESTS = [
    { id: 'temp', name: 'Temperature · DHT11', kind: 'num', key: 'temp', unit: '°C', min: -10, max: 60, noise: 5, exp: '-10 to 60 °C' },
    { id: 'hum', name: 'Humidity · DHT11', kind: 'num', key: 'hum', unit: '%', min: 5, max: 100, noise: 15, exp: '5 to 100 %' },
    { id: 'gas', name: 'Gas / smoke · MQ-135', kind: 'num', key: 'gas', unit: 'ppm', min: 10, max: 1000, noise: 150, stuck: true, exp: '10 to 1000 ppm, changing' },
    { id: 'aqi', name: 'Air quality index', kind: 'num', key: 'aqi', unit: 'AQI', min: 0, max: 500, noise: 60, stuck: true, exp: '0 to 500, changing' },
    { id: 'lux', name: 'Light · LDR', kind: 'num', key: 'lux', unit: 'lux', min: 0, max: 5000, noise: 600, stuck: true, exp: '0 to 5000 lux, changing' },
    { id: 'gps', name: 'GPS · NEO-6M', kind: 'gps', exp: 'Fix, 4+ satellites, stable' },
    { id: 'dist', name: 'Obstacle distance · HC-SR04', kind: 'num', key: 'dist', unit: 'cm', min: 2, max: 400, noise: 40, exp: '2 to 400 cm' },
    { id: 'cam', name: 'Camera', kind: 'cam', exp: 'Video device found' },
    { id: 'esp', name: 'ESP32 Wi-Fi link', kind: 'rssi', exp: 'RSSI -75 dBm or better' },
    { id: 'stm', name: 'STM32 controller', kind: 'hb', exp: 'Heartbeat counting up' },
    { id: 'mot', name: 'Motor driver · L298N', kind: 'motor', exp: 'All 4 directions ack in 1.5 s' },
    { id: 'bat', name: 'Battery · Li-ion 11.1 V', kind: 'bat', exp: '10.8 to 12.6 V' }
  ];
  const WIN_KINDS = ['num', 'gps', 'rssi', 'hb', 'bat'];

  /* ---------- DRIVER: replace / extend this for the real kit ---------- */
  let hb = 0;
  const num = (b, s) => +(b + (Math.random() - 0.5) * s).toFixed(1);
  function dummyPacket(fault) {
    const p = {
      t: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      temp: num(28.5, 0.8), hum: Math.round(num(62, 4)), gas: Math.round(num(118, 16)), aqi: Math.round(num(75, 8)), lux: Math.round(num(420, 50)),
      lat: 17.4412 + (Math.random() - 0.5) * 0.00002, lon: 78.3910 + (Math.random() - 0.5) * 0.00002, sat: 8,
      dist: Math.round(num(85, 6)), rssi: Math.round(num(-58, 4)), vbat: num(11.7, 0.1), hb: ++hb
    };
    if (fault === 'dht') { delete p.temp; delete p.hum; }
    if (fault === 'gas') { p.gas = 118; p.aqi = 75; }
    if (fault === 'gps') { p.lat = 0; p.lon = 0; p.sat = 0; }
    if (fault === 'dist') p.dist = 0;
    if (fault === 'esp') p.rssi = -91;
    if (fault === 'stm') p.hb = 1000;
    if (fault === 'bat') p.vbat = 9.4;
    return p;
  }
  const DRIVER = {
    mode: 'dummy', fault: 'none',
    /* returns an array of N packets: {temp,hum,gas,aqi,lux,lat,lon,sat,dist,rssi,vbat,hb} */
    async window(n, tick) {
      if (this.mode === 'dummy') {
        const W = [];
        for (let i = 0; i < n; i++) { W.push(dummyPacket(this.fault)); tick(i + 1, n); await sleep(130); }
        return W;
      }
      if (typeof S === 'undefined') throw new Error('Dashboard data is not available');
      const base = S.pk, t0 = Date.now();
      while (S.pk < base + n && Date.now() - t0 < 30000) { tick(Math.max(0, S.pk - base), n); await sleep(250); }
      const got = Math.min(n, S.pk - base);
      return got > 0 ? S.hist.slice(-got) : [];
    },
    /* send one test move; resolves {ok, sec, none} */
    async command(i) {
      if (this.mode === 'dummy') {
        if (this.fault === 'motor' && i === 2) { await sleep(1500); return { ok: false, sec: 1.5 }; }
        const s = 0.5 + Math.random() * 0.4; await sleep(s * 1000); return { ok: true, sec: s };
      }
      const url = typeof CONFIG !== 'undefined' && (CONFIG.commandUrl || CONFIG.cmdUrl);
      if (!url) return { ok: false, sec: 0, none: true };
      const t0 = performance.now(), ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 1500);
      try {
        const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: ctl.signal, body: JSON.stringify({ cmd: DIRN[i].toLowerCase(), test: true, ms: 300 }) });
        clearTimeout(to); return { ok: r.ok, sec: (performance.now() - t0) / 1000 };
      } catch (e) { clearTimeout(to); return { ok: false, sec: 1.5 }; }
    },
    async cameras() {
      if (this.mode === 'dummy') return { count: this.fault === 'cam' ? 0 : 1, simulated: true };
      try { const d = await navigator.mediaDevices.enumerateDevices(); return { count: d.filter(x => x.kind === 'videoinput').length }; }
      catch (e) { return { count: 0 }; }
    }
  };
  window.ROVER_TEST_DRIVER = DRIVER;            /* handy for the browser console */

  /* ---------- checks (the same for dummy and real hardware) ---------- */
  const R = (s, v, m) => ({ s, v, m });
  const fin = x => typeof x === 'number' && isFinite(x);
  function evNum(t, W) {
    const v = W.map(p => p[t.key]).filter(fin);
    if (!v.length) return R('fail', '—', `No data received. Check wiring, power and the packet field "${t.key}".`);
    if (v.length < W.length * 0.5) return R('fail', '—', `Only ${v.length} of ${W.length} readings valid. Intermittent connection.`);
    const mean = v.reduce((a, b) => a + b, 0) / v.length, mn = Math.min(...v), mx = Math.max(...v), val = `${mean.toFixed(1)} ${t.unit}`;
    if (mean < t.min || mean > t.max) return R('fail', val, `Out of range (expected ${t.exp}).`);
    if (v.length < W.length) return R('warn', val, `${W.length - v.length} readings were missing.`);
    if (t.stuck && mx === mn) return R('warn', val, 'Value never changes. Sensor may be stuck or disconnected.');
    if (mx - mn > t.noise) return R('warn', val, `Very noisy readings (spread ${(mx - mn).toFixed(1)}).`);
    return R('pass', val, 'Reading looks healthy.');
  }
  function evGps(W) {
    const P = W.filter(p => fin(p.lat) && fin(p.lon));
    if (!P.length) return R('fail', '—', 'No GPS data received. Check the NEO-6M wiring (TX/RX) and power.');
    if (P.every(p => p.lat === 0 && p.lon === 0) || P.every(p => p.sat === 0)) return R('fail', '0, 0', 'No GPS fix. Take the antenna outdoors with a clear view of the sky.');
    const a = P[0], span = Math.max(...P.map(p => Math.hypot((p.lat - a.lat) * 111320, (p.lon - a.lon) * 111320 * Math.cos(a.lat * Math.PI / 180))));
    const sat = P[P.length - 1].sat, val = `${a.lat.toFixed(4)}, ${a.lon.toFixed(4)}`;
    if (fin(sat) && sat < 4) return R('warn', val, `Only ${sat} satellites. Position may be inaccurate.`);
    if (span > 25) return R('warn', val, `Position drifting ${Math.round(span)} m while stationary.`);
    return R('pass', val, fin(sat) ? `Fix OK with ${sat} satellites.` : 'Fix OK.');
  }
  function evRssi(W) {
    const v = W.map(p => p.rssi).filter(fin);
    if (!v.length) return R('fail', '—', 'No Wi-Fi signal data. Is the ESP32 online and sending "rssi"?');
    const m = Math.round(v.reduce((a, b) => a + b, 0) / v.length), val = `${m} dBm`;
    if (m < -85) return R('fail', val, 'Very weak signal. Move closer to the router.');
    if (m < -75) return R('warn', val, 'Weak signal. Connection may drop.');
    return R('pass', val, 'Strong Wi-Fi link.');
  }
  function evHb(W) {
    const v = W.map(p => p.hb).filter(fin);
    if (v.length < 2) return R('fail', '—', 'No heartbeat field received from the STM32.');
    const up = v.filter((x, i) => i && x > v[i - 1]).length;
    if (v.some((x, i) => i && x < v[i - 1])) return R('warn', `${up} beats`, 'Counter went backwards. The controller restarted.');
    if (up === 0) return R('fail', '0 beats', 'Heartbeat is frozen. The STM32 is not responding.');
    return R('pass', `${up} beats`, 'Controller is alive.');
  }
  function evBat(W) {
    const v = W.map(p => p.vbat).filter(fin);
    if (!v.length) return R('fail', '—', 'No battery voltage received. Check the voltage divider and the "vbat" field.');
    const m = v.reduce((a, b) => a + b, 0) / v.length, val = `${m.toFixed(2)} V`;
    if (m < 10.2) return R('fail', val, 'Battery critically low. Recharge before running the rover.');
    if (m < 10.8) return R('warn', val, 'Battery getting low.');
    if (m > 12.9) return R('warn', val, 'Voltage too high. Check the divider or sensor.');
    return R('pass', val, 'Battery level is good.');
  }
  async function evMotor() {
    if (DRIVER.mode === 'live' && !confirm('The motor test briefly moves the rover wheels. Lift the rover or clear the area first. Continue?')) return R('skip', '—', 'Skipped by user.');
    const res = [];
    for (let i = 0; i < 4; i++) {
      const r = await DRIVER.command(i);
      if (r.none) return R('warn', '—', 'No command endpoint set. Set CONFIG.commandUrl to test the motors.');
      res.push(r);
      if (typeof S !== 'undefined') {                       /* feed the response-time chart + success ring */
        S.tot.cmd++; if (r.ok) S.ok.cmd++; S.resp[i] = +r.sec.toFixed(1);
        try { cRes.data.datasets[0].data = S.resp; cRes.update(); rings(); } catch (e) { }
      }
    }
    const bad = res.map((r, i) => r.ok ? null : DIRN[i]).filter(Boolean), mx = Math.max(...res.map(r => r.sec));
    if (bad.length) return R('fail', `${bad.length} failed`, `No acknowledgement for: ${bad.join(', ')}. Check the L298N wiring and motor power.`);
    if (mx > 1.5) return R('warn', `max ${mx.toFixed(1)} s`, 'Slow response from the motor driver.');
    return R('pass', `max ${mx.toFixed(1)} s`, 'All four directions responded.');
  }
  async function evCam() {
    const c = await DRIVER.cameras();
    if (!c.count) return R('fail', '0 devices', 'No camera found. Check the USB/camera connection.');
    return R('pass', `${c.count} device${c.count > 1 ? 's' : ''}`, c.simulated ? 'Simulated camera. Use Start camera in the camera card to confirm real video.' : 'Camera detected. Use Start camera in the camera card to confirm video.');
  }

  /* ---------- UI ---------- */
  const body = $('stBody'), rows = {}, last = {};
  const BADGE = { pass: 'PASS', warn: 'WARN', fail: 'FAIL', skip: 'SKIPPED', run: 'TESTING…', idle: 'NOT RUN' };
  TESTS.forEach(t => {
    const tr = document.createElement('tr');
    tr.innerHTML = '<td></td><td><span class="st-b"></span></td><td></td><td></td><td></td><td><button>Retest</button></td>';
    tr.children[0].textContent = t.name; tr.children[3].textContent = t.exp;
    tr.lastChild.firstChild.onclick = () => run([t.id]);
    body.appendChild(tr); rows[t.id] = tr; show(t.id, 'idle', '—', 'Not tested yet.');
  });
  function show(id, s, v, m) {
    const tr = rows[id], b = tr.children[1].firstChild;
    b.className = 'st-b b-' + s; b.textContent = BADGE[s]; tr.children[2].textContent = v; tr.children[4].textContent = m;
  }
  function setBar(p) { $('stBar').style.width = Math.round(p * 100) + '%'; }
  function summary() {
    const c = { pass: 0, warn: 0, fail: 0, skip: 0 }; Object.values(last).forEach(r => c[r.s]++);
    const n = c.pass + c.warn + c.fail + c.skip; if (!n) return;
    $('stSum').textContent = `${c.pass} pass · ${c.warn} warn · ${c.fail} fail` + (c.skip ? ` · ${c.skip} skipped` : '') + (c.fail ? ' — attention needed' : c.warn ? ' — check warnings' : n === TESTS.length ? ' — all systems go' : '');
    $('stSum').className = 'sub st-sum ' + (c.fail ? 'f' : c.warn ? 'w' : 'p');
    return c;
  }
  let running = false;
  async function run(ids) {
    if (running) return; running = true;
    const list = TESTS.filter(t => !ids || ids.includes(t.id));
    document.querySelectorAll('#stRun,#stSrc,#stFault,.st-table button').forEach(b => b.disabled = true);
    list.forEach(t => show(t.id, 'run', '…', 'Collecting readings…')); setBar(0);
    let W = [];
    try {
      if (list.some(t => WIN_KINDS.includes(t.kind))) W = await DRIVER.window(N, (i, n) => setBar(0.4 * i / n));
      if (DRIVER.mode === 'live' && !W.length && list.some(t => WIN_KINDS.includes(t.kind))) $('stNote').textContent = 'No packets arrived within 30 s. Is the robot online and sending data?';
      for (let k = 0; k < list.length; k++) {
        const t = list[k]; let r;
        try {
          r = t.kind === 'num' ? evNum(t, W) : t.kind === 'gps' ? evGps(W) : t.kind === 'rssi' ? evRssi(W) : t.kind === 'hb' ? evHb(W) : t.kind === 'bat' ? evBat(W) : t.kind === 'motor' ? await evMotor() : await evCam();
        } catch (e) { r = R('fail', '—', 'Test error: ' + e.message); }
        last[t.id] = r; show(t.id, r.s, r.v, r.m); setBar(0.4 + 0.6 * (k + 1) / list.length); await sleep(120);
      }
    } catch (e) { list.forEach(t => show(t.id, 'fail', '—', 'Test error: ' + e.message)); }
    const c = summary(); stamp = new Date();
    document.querySelectorAll('#stRun,#stSrc,.st-table button').forEach(b => b.disabled = false);
    $('stFault').disabled = false; running = false;
    if (c && typeof toast === 'function') { try { toast(c.fail ? 'Self-test: attention needed' : c.warn ? 'Self-test finished with warnings' : 'Self-test passed', c.fail ? 'warn' : 'success', $('stSum').textContent); } catch (e) { } }
  }
  let stamp = null;
  function mode() {
    DRIVER.mode = $('stSrc').value;
    $('stMode').textContent = DRIVER.mode === 'dummy' ? 'DUMMY' : 'LIVE';
    $('stFaultWrap').hidden = DRIVER.mode !== 'dummy';
    $('stNote').textContent = DRIVER.mode === 'dummy'
      ? 'Dummy mode generates simulated readings so you can test the dashboard before the kit exists. Use "Simulate fault" to confirm that failures are detected.'
      : 'Live mode checks the real packets arriving from the kit. The ARM/ESP32 must send: temp, hum, gas, aqi, lux, lat, lon, sat, dist, rssi, vbat, hb. The motor test needs CONFIG.commandUrl and moves the wheels.';
  }
  $('stRun').onclick = () => run();
  $('stSrc').onchange = mode;
  $('stFault').onchange = () => { DRIVER.fault = $('stFault').value; };
  $('stCsv').onclick = () => {
    const q = s => '"' + String(s).replace(/"/g, '""') + '"', when = (stamp || new Date()).toISOString();
    const lines = ['time,source,sensor,status,reading,result'].concat(TESTS.filter(t => last[t.id]).map(t => [when, DRIVER.mode, t.name, last[t.id].s.toUpperCase(), last[t.id].v, last[t.id].m].map(q).join(',')));
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' })); a.download = 'sensor-self-test-report.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  mode();
})();
