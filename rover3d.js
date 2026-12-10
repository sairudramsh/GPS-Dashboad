/* 3D rover model (Three.js r128, built from simple shapes, no model file needed).
   Auto-rotates. Drag to rotate/tilt, double-click to reset. Front of the rover = +x. */
(function () {
  const host = document.getElementById('rover');
  if (!host || !window.THREE) return;
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true }); }
  catch (e) { host.textContent = '3D view needs WebGL.'; return; }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  host.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(38, 1, 0.1, 500);
  scene.add(new THREE.AmbientLight(0xffffff, 0.7));
  const sun = new THREE.DirectionalLight(0xffffff, 0.9); sun.position.set(30, 50, 25); scene.add(sun);
  const fill = new THREE.DirectionalLight(0x9db8ff, 0.4); fill.position.set(-30, 10, -30); scene.add(fill);

  const std = (c, o) => new THREE.MeshStandardMaterial(Object.assign({ color: c, roughness: 0.55, metalness: 0.15 }, o || {}));
  const M = {
    grey: std(0xb7bcc4, { metalness: 0.6, roughness: 0.35 }), black: std(0x1a1a1d), yellow: std(0xf2b705),
    blue: std(0x1e5bd8), red: std(0xc62828), white: std(0xf2f2f2), gold: std(0xc9a227, { metalness: 0.8, roughness: 0.3 }),
    silver: std(0xc9ced6, { metalness: 0.8, roughness: 0.3 }), stm: std(0x1c4fb5), esp: std(0x2a2d33),
    lamp: std(0xffffff, { emissive: 0xbfe3ff, emissiveIntensity: 1 }),
    acrylic: std(0xcfe6ff, { transparent: true, opacity: 0.28, roughness: 0.1, metalness: 0, depthWrite: false })
  };

  const pivot = new THREE.Group(), rover = new THREE.Group();
  pivot.add(rover); scene.add(pivot);

  function box(w, h, d, m, x, y, z, p) {
    const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); o.position.set(x, y, z); (p || rover).add(o); return o;
  }
  function cyl(r, h, m, x, y, z, rx, rz, p) {
    const o = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 28), m);
    o.position.set(x, y, z); o.rotation.x = rx || 0; o.rotation.z = rz || 0; (p || rover).add(o); return o;
  }

  /* chassis, motors, battery, motor driver */
  box(20, 3, 14, M.grey, 0, 4.5, 0);
  [-7.5, 7.5].forEach(x => [-1, 1].forEach(s => box(5.5, 2.6, 2.6, M.yellow, x, 3.3, s * 8.3)));
  box(11, 3.6, 5, M.blue, -2, 7.8, 0);
  box(1.2, 3.8, 5.2, M.black, -4.5, 7.8, 0); box(1.2, 3.8, 5.2, M.black, 0.5, 7.8, 0);
  box(5, 0.5, 5, M.red, 7.2, 6.3, 0); box(2.2, 2, 2.4, M.black, 7.2, 7.5, 0);
  box(1, 1, 1.2, M.blue, 9.2, 6.9, 1.8); box(1, 1, 1.2, M.blue, 9.2, 6.9, -1.8);

  /* wheels */
  const wheels = [];
  [-7.5, 7.5].forEach(x => [-10.8, 10.8].forEach(z => {
    const g = new THREE.Group(); g.position.set(x, 3.2, z);
    cyl(3.2, 2.4, M.black, 0, 0, 0, Math.PI / 2, 0, g);
    cyl(2.1, 2.6, M.yellow, 0, 0, 0, Math.PI / 2, 0, g);
    for (let i = 0; i < 3; i++) { const s = box(3.8, 0.5, 2.7, M.black, 0, 0, 0, g); s.rotation.z = i * Math.PI / 3; }
    for (let i = 0; i < 14; i++) {
      const a = i / 14 * Math.PI * 2, l = box(0.7, 0.5, 2.4, M.black, Math.cos(a) * 3.35, Math.sin(a) * 3.35, 0, g); l.rotation.z = a;
    }
    rover.add(g); wheels.push(g);
  }));

  /* acrylic plates + standoffs */
  box(20, 0.4, 14, M.acrylic, 0, 10.5, 0);
  box(20, 0.4, 14, M.acrylic, 0, 17.5, 0);
  [-8.5, 8.5].forEach(x => [-5.5, 5.5].forEach(z => cyl(0.35, 11.5, M.gold, x, 11.75, z)));

  /* middle layer: STM32 (ARM) and ESP32 */
  box(7, 0.5, 5.5, M.stm, -4.5, 11.0, -0.5); box(2, 0.4, 2, M.black, -4.5, 11.4, -0.5);
  box(5, 0.4, 3.2, M.esp, 5, 10.9, 0.5); box(2.5, 0.5, 2, M.silver, 5.5, 11.3, 0.5);

  /* top layer sensors */
  const y0 = 17.7;
  cyl(0.5, 9, M.black, -4, y0 + 4.5, 0);                                   /* GPS mast */
  cyl(2.9, 1.1, M.white, -4, y0 + 9.5, 0);
  const dome = new THREE.Mesh(new THREE.SphereGeometry(2.5, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), M.white);
  dome.scale.y = 0.5; dome.position.set(-4, y0 + 10, 0); rover.add(dome);
  cyl(0.4, 3.2, M.silver, 4.5, y0 + 1.6, 0);                               /* camera */
  box(2.6, 2.6, 2.6, M.black, 4.5, y0 + 4.4, 0);
  cyl(0.9, 1.2, std(0x0a0a0a, { metalness: 0.8 }), 6.2, y0 + 4.4, 0, 0, Math.PI / 2);
  box(1, 2.2, 5.4, std(0x1f4fd0), 8.6, y0 + 1.6, 0);                       /* HC-SR04 */
  [-1.5, 1.5].forEach(z => cyl(1, 1.3, M.silver, 9.3, y0 + 1.8, z, 0, Math.PI / 2));
  cyl(1.7, 3.4, M.silver, 0.5, y0 + 1.7, -5); cyl(2, 0.5, M.blue, 0.5, y0 + 0.25, -5);   /* MQ-135 */
  box(2.4, 3.2, 1.4, M.white, 0.5, y0 + 1.6, 5);                            /* DHT11 */
  [0.4, 1.2, 2.0, 2.8].forEach(h => box(2.45, 0.15, 1.45, std(0x9aa3ad), 0.5, y0 + h, 5));
  cyl(0.6, 1, M.black, -8.5, y0 + 0.5, 5.5);                                /* Wi-Fi antenna */
  cyl(0.35, 9, M.black, -8.5, y0 + 5.5, 5.5, 0, -0.08);

  /* headlights */
  [-3.5, 3.5].forEach(z => { const l = new THREE.Mesh(new THREE.SphereGeometry(0.9, 16, 12), M.lamp); l.position.set(10.2, 5, z); rover.add(l); });

  /* ground disc */
  const disc = new THREE.Mesh(new THREE.CircleGeometry(24, 64), new THREE.MeshBasicMaterial({ color: 0x6b7f99, transparent: true, opacity: 0.18 }));
  disc.rotation.x = -Math.PI / 2; disc.position.y = 0.02; scene.add(disc);
  const ring = new THREE.Mesh(new THREE.RingGeometry(23.4, 24, 64), new THREE.MeshBasicMaterial({ color: 0x6b7f99, transparent: true, opacity: 0.5, side: THREE.DoubleSide }));
  ring.rotation.x = -Math.PI / 2; ring.position.y = 0.03; scene.add(ring);

  /* camera orbit, interaction, resize */
  const EL0 = 0.45; let el = EL0, R = 62;
  function placeCam() {
    cam.position.set(R * Math.cos(el) * Math.sin(0.75), R * Math.sin(el), R * Math.cos(el) * Math.cos(0.75));
    cam.lookAt(0, 12, 0);
  }
  function resize() {
    const w = host.clientWidth, h = host.clientHeight; if (!w || !h) return;
    renderer.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix();
    R = 62 * Math.max(1, 1.15 / cam.aspect);
  }
  new ResizeObserver(resize).observe(host); resize();

  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let drag = false, lx = 0, ly = 0, resumeAt = 0, visible = true, last = performance.now();
  const cv = renderer.domElement;
  cv.addEventListener('pointerdown', e => { drag = true; lx = e.clientX; ly = e.clientY; cv.setPointerCapture(e.pointerId); });
  cv.addEventListener('pointermove', e => {
    if (!drag) return;
    rover.rotation.y += (e.clientX - lx) * 0.01;
    el = Math.max(0.05, Math.min(1.3, el + (e.clientY - ly) * 0.008));
    lx = e.clientX; ly = e.clientY;
  });
  const up = () => { drag = false; resumeAt = performance.now() + 2000; };
  cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
  cv.addEventListener('dblclick', () => { rover.rotation.y = 0; el = EL0; });
  new IntersectionObserver(en => { visible = en[0].isIntersecting; }).observe(host);

  function loop(t) {
    const dt = Math.min(0.05, (t - last) / 1000); last = t;
    if (visible) {
      if (!drag && !reduce && t > resumeAt) { rover.rotation.y += dt * 0.6; wheels.forEach(w => { w.rotation.z -= dt * 2; }); }
      placeCam(); renderer.render(scene, cam);
    }
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
})();
