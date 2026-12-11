/* RAVEN 3D Hardware Platform Viewer (Three.js r128)
   Accurately depicts the finalized hardware:
   - 4x 6V Geared DC Motors & Wheels (FL, FR, RL, RR)
   - 2x L298N Motor Drivers (front & rear)
   - 12V 7Ah SLA Battery + Regulated 5V Supply
   - ESP32 DevKit V1 (ESP32-WROOM-32)
   - ESP32-CAM Independent Module
   - Front & Rear HC-SR04 Ultrasonic Sensors
   - DHT11, MQ-135 Gas Sensor, Capacitive Soil Moisture Probe
   - NEO-6M GPS Module & Mast
*/

let frontLedMat = null;
let rearLedMat = null;
let gpsLedMat = null;
let resetViewFn = null;

export function initRover3D(hostId = 'rover3dHost', resetBtnId = 'reset3dBtn') {
  const host = document.getElementById(hostId);
  if (!host || !window.THREE) return;

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  } catch {
    host.textContent = '3D view requires WebGL.';
    return;
  }

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  host.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(38, 1, 0.1, 500);
  scene.add(new THREE.AmbientLight(0xffffff, 0.72));
  const sun = new THREE.DirectionalLight(0xffffff, 0.95);
  sun.position.set(35, 55, 28);
  scene.add(sun);
  const rim = new THREE.DirectionalLight(0x22d3ee, 0.35);
  rim.position.set(-35, 18, -30);
  scene.add(rim);

  const std = (color, opts = {}) => new THREE.MeshStandardMaterial({
    color,
    roughness: 0.5,
    metalness: 0.2,
    ...opts
  });

  const M = {
    chassis: std(0x222834, { metalness: 0.55, roughness: 0.4 }),
    acrylic: std(0x9bd6ff, { transparent: true, opacity: 0.22, roughness: 0.12, depthWrite: false }),
    gold: std(0xd4af37, { metalness: 0.85, roughness: 0.25 }),
    yellow: std(0xf2b705),
    rubber: std(0x14161a, { roughness: 0.85 }),
    l298n: std(0xb91c1c, { roughness: 0.45 }),
    heatsink: std(0x111317, { metalness: 0.7, roughness: 0.35 }),
    battery: std(0x1d4ed8, { roughness: 0.55 }),
    esp: std(0x1b2029, { roughness: 0.4 }),
    silver: std(0xcbd5e1, { metalness: 0.82, roughness: 0.28 }),
    ultra: std(0x1d4fd8, { roughness: 0.4 }),
    dht: std(0x38bdf8, { roughness: 0.4 }),
    soil: std(0x1e293b, { roughness: 0.4 }),
    white: std(0xf1f5f9),
    black: std(0x0f1116)
  };

  frontLedMat = new THREE.MeshBasicMaterial({ color: 0x64748b });
  rearLedMat = new THREE.MeshBasicMaterial({ color: 0x64748b });
  gpsLedMat = new THREE.MeshBasicMaterial({ color: 0x64748b });

  const rover = new THREE.Group();
  scene.add(rover);

  const box = (w, h, d, mat, x, y, z, parent = rover) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    parent.add(m);
    return m;
  };
  const cyl = (r, h, mat, x, y, z, rx = 0, rz = 0, parent = rover) => {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 24), mat);
    m.position.set(x, y, z);
    m.rotation.x = rx;
    m.rotation.z = rz;
    parent.add(m);
    return m;
  };

  // Lower chassis (+X is front)
  box(21, 1.4, 14, M.chassis, 0, 4.4, 0);

  // 4 Geared DC Motors + 4 Wheels (FL, FR, RL, RR)
  [-7.5, 7.5].forEach((x) => {
    [-1, 1].forEach((side) => {
      box(5.4, 2.4, 2.4, M.yellow, x, 3.2, side * 8.1);
      const wg = new THREE.Group();
      wg.position.set(x, 3.2, side * 10.6);
      cyl(3.2, 2.3, M.rubber, 0, 0, 0, Math.PI / 2, 0, wg);
      cyl(1.9, 2.45, M.yellow, 0, 0, 0, Math.PI / 2, 0, wg);
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        const tread = box(0.6, 0.45, 2.3, M.rubber, Math.cos(a) * 3.3, Math.sin(a) * 3.3, 0, wg);
        tread.rotation.z = a;
      }
      rover.add(wg);
    });
  });

  // 12V 7Ah SLA Battery + 5V Regulator on lower deck
  box(9.5, 4.2, 6.2, M.battery, -2.5, 7.2, 0);
  box(2.6, 1.0, 2.2, M.gold, -5.8, 5.6, 4.5);

  // Dual L298N Motor Driver Modules (Front & Rear)
  [6.8, -8.2].forEach((x) => {
    box(4.2, 0.45, 4.2, M.l298n, x, 5.4, 0);
    box(2.0, 1.8, 2.2, M.heatsink, x, 6.4, 0);
  });

  // Upper Acrylic Deck + Brass Standoffs
  box(21, 0.45, 14, M.acrylic, 0, 11.4, 0);
  [-9.0, 9.0].forEach((x) => [-5.6, 5.6].forEach((z) => cyl(0.35, 6.8, M.gold, x, 8.0, z)));

  // ESP32 DevKit V1 (Primary Controller)
  const yTop = 11.8;
  box(5.4, 0.45, 2.9, M.esp, 1.5, yTop, 0);
  box(1.9, 0.45, 1.7, M.silver, 2.6, yTop + 0.35, 0);

  // NEO-6M GPS Module & Ceramic Patch Antenna Mast
  cyl(0.42, 7.2, M.black, -6.2, yTop + 3.6, -2.5);
  box(3.4, 0.6, 3.4, M.white, -6.2, yTop + 7.4, -2.5);
  const gpsLed = new THREE.Mesh(new THREE.SphereGeometry(0.45, 12, 12), gpsLedMat);
  gpsLed.position.set(-6.2, yTop + 7.9, -2.5);
  rover.add(gpsLed);

  // ESP32-CAM Independent Module
  cyl(0.38, 3.4, M.silver, 6.2, yTop + 1.7, 0);
  box(2.8, 2.4, 3.6, M.esp, 6.2, yTop + 4.1, 0);
  cyl(0.85, 1.1, M.black, 7.8, yTop + 4.1, 0, 0, Math.PI / 2);

  // DHT11 + MQ-135 + Capacitive Soil Moisture
  box(2.0, 2.8, 1.3, M.dht, 0.5, yTop + 1.4, 4.8);             // DHT11
  cyl(1.5, 2.8, M.silver, 0.5, yTop + 1.4, -4.8);               // MQ-135
  cyl(1.75, 0.45, M.l298n, 0.5, yTop + 0.25, -4.8);
  box(1.4, 0.3, 5.2, M.soil, -3.5, yTop + 0.25, 4.5);           // Soil probe

  // Front & Rear HC-SR04 Ultrasonic Sensors + Status Indicator LEDs
  box(0.8, 2.0, 4.8, M.ultra, 10.6, 4.7, 0);
  [-1.35, 1.35].forEach((z) => cyl(0.85, 1.1, M.silver, 11.1, 4.7, z, 0, Math.PI / 2));
  const fLed = new THREE.Mesh(new THREE.SphereGeometry(0.45, 12, 12), frontLedMat);
  fLed.position.set(10.6, 6.2, 0);
  rover.add(fLed);

  box(0.8, 2.0, 4.8, M.ultra, -10.6, 4.7, 0);
  [-1.35, 1.35].forEach((z) => cyl(0.85, 1.1, M.silver, -11.1, 4.7, z, 0, Math.PI / 2));
  const rLed = new THREE.Mesh(new THREE.SphereGeometry(0.45, 12, 12), rearLedMat);
  rLed.position.set(-10.6, 6.2, 0);
  rover.add(rLed);

  // Subtle Reference Ring
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(21.5, 22.1, 64),
    new THREE.MeshBasicMaterial({ color: 0xd4af37, transparent: true, opacity: 0.32, side: THREE.DoubleSide })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.05;
  scene.add(ring);

  // Orbit & Zoom State
  let yaw = 0.65;
  let pitch = 0.42;
  let dist = 54;
  let dragging = false;
  let lx = 0;
  let ly = 0;
  let visible = true;

  function placeCam() {
    cam.position.set(
      dist * Math.cos(pitch) * Math.sin(yaw),
      dist * Math.sin(pitch) + 6,
      dist * Math.cos(pitch) * Math.cos(yaw)
    );
    cam.lookAt(0, 7.5, 0);
  }

  function resize() {
    const w = host.clientWidth;
    const h = host.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    cam.aspect = w / h;
    cam.updateProjectionMatrix();
  }

  new ResizeObserver(resize).observe(host);
  resize();

  const cv = renderer.domElement;
  cv.addEventListener('pointerdown', (e) => {
    dragging = true;
    lx = e.clientX;
    ly = e.clientY;
    cv.setPointerCapture(e.pointerId);
  });
  cv.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    yaw -= (e.clientX - lx) * 0.01;
    pitch = Math.max(0.08, Math.min(1.3, pitch + (e.clientY - ly) * 0.008));
    lx = e.clientX;
    ly = e.clientY;
  });
  const endDrag = () => { dragging = false; };
  cv.addEventListener('pointerup', endDrag);
  cv.addEventListener('pointercancel', endDrag);
  cv.addEventListener('wheel', (e) => {
    e.preventDefault();
    dist = Math.max(28, Math.min(95, dist + e.deltaY * 0.04));
  }, { passive: false });

  resetViewFn = () => { yaw = 0.65; pitch = 0.42; dist = 54; };
  cv.addEventListener('dblclick', resetViewFn);
  const resetBtn = document.getElementById(resetBtnId);
  if (resetBtn) resetBtn.addEventListener('click', resetViewFn);

  new IntersectionObserver((entries) => {
    visible = entries[0]?.isIntersecting ?? true;
  }).observe(host);

  function loop() {
    if (visible) {
      placeCam();
      renderer.render(scene, cam);
    }
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
}

export function updateRover3DTelemetry(telemetry, online) {
  if (!frontLedMat || !rearLedMat || !gpsLedMat) return;
  if (!online || !telemetry) {
    frontLedMat.color.setHex(0x64748b);
    rearLedMat.color.setHex(0x64748b);
    gpsLedMat.color.setHex(0x64748b);
    return;
  }

  const f = telemetry.front_cm;
  const r = telemetry.rear_cm;
  frontLedMat.color.setHex(
    f == null || f < 0 ? 0x64748b : f < 25 ? 0xef4444 : f < 45 ? 0xf59e0b : 0x10b981
  );
  rearLedMat.color.setHex(
    r == null || r < 0 ? 0x64748b : r < 25 ? 0xef4444 : r < 45 ? 0xf59e0b : 0x10b981
  );
  gpsLedMat.color.setHex(telemetry.gps?.valid ? 0x22d3ee : 0xf59e0b);
}
