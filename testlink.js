/* ===== TEST LINK (temporary) =====
   Lets test.html (open in another tab) set the sensor readings shown on this dashboard.
   Remove this file, its <script> tag and test.html when the real kit is connected. */
(function () {
  const M = window.MANUAL = window.MANUAL || { on: false, noise: false, v: { temp: 28.5, hum: 62, gas: 120, lux: 420, aqi: 75 } };
  const seen = new Set(); let bc = null; try { bc = new BroadcastChannel('rover-test'); } catch (e) { }
  const uid = () => Math.random().toString(36).slice(2);
  function send(m) { m.id = uid(); seen.add(m.id); if (bc) bc.postMessage(m); try { localStorage.setItem('rover-test-msg', JSON.stringify(m)); } catch (e) { } }
  const stateMsg = () => ({ on: M.on, noise: M.noise, v: M.v });

  /* header link to the test page */
  const link = document.createElement('a');
  link.className = 'tp-link'; link.href = 'test.html'; link.target = 'rover-test'; link.textContent = '🎛 Test page';
  link.title = 'Open the temporary page where you can change the sensor readings';
  (document.querySelector('header .chips') || document.body).appendChild(link);
  function badge() { link.classList.toggle('on', !!M.on); link.textContent = M.on ? '🎛 Test page · MANUAL ON' : '🎛 Test page'; }

  function push() {          /* send one reading right now so the dashboard reacts immediately */
    if (typeof S === 'undefined' || typeof ingest !== 'function') return;
    const last = S.hist[S.hist.length - 1]; if (!last) return;
    ingest(Object.assign({}, last, { t: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) }));
  }
  function reply() {
    const last = typeof S !== 'undefined' ? S.hist[S.hist.length - 1] : null;
    send({ type: last ? 'packet' : 'pong', p: last || null, s: stateMsg() });
  }
  function onMsg(m) {
    if (m.type === 'set') {
      M.on = !!m.on; M.noise = !!m.noise;
      if (m.v) Object.keys(M.v).forEach(k => { if (isFinite(+m.v[k])) M.v[k] = +m.v[k]; });
      badge(); if (m.push && M.on) push(); else reply();
    } else if (m.type === 'hello') reply();
    else if (m.type === 'bye') { M.on = false; badge(); }       /* test page closed: back to normal readings */
  }
  function got(m) { if (!m || !m.id || seen.has(m.id)) return; seen.add(m.id); if (seen.size > 200) seen.delete(seen.values().next().value); onMsg(m); }
  if (bc) bc.onmessage = e => got(e.data);
  addEventListener('storage', e => { if (e.key === 'rover-test-msg' && e.newValue) { try { got(JSON.parse(e.newValue)); } catch (_) { } } });

  /* called by ingest() after every reading so the test page can show what the dashboard displays */
  window.__testOut = p => send({ type: 'packet', p: { t: p.t, temp: p.temp, hum: p.hum, gas: p.gas, lux: p.lux, aqi: p.aqi, manual: !!p.manual }, s: stateMsg() });
  badge(); send({ type: 'ready' });
})();
