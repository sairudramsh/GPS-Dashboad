const VALID_MOTIONS = new Set(['F', 'B', 'L', 'R', 'S']);
const VALID_NAV_STATES = new Set([
  'idle', 'waiting_gps', 'driving', 'turning', 'avoiding_back', 'avoiding_turn', 'done'
]);
const VALID_COMMAND_TYPES = new Set(['move', 'stop', 'goto', 'route', 'cancel']);
const VALID_ACK_STATUS = new Set(['accepted', 'rejected', 'completed', 'expired']);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isFiniteNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

export function isValidLatLng(lat, lng) {
  return isFiniteNum(lat) && isFiniteNum(lng) &&
    lat >= -90 && lat <= 90 &&
    lng >= -180 && lng <= 180 &&
    !(lat === 0 && lng === 0);
}

function nullableNumber(v, min, max) {
  if (v === null || v === undefined) return { ok: true, value: null };
  if (!isFiniteNum(v) || v < min || v > max) return { ok: false };
  return { ok: true, value: v };
}

export function validateTelemetryPayload(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Telemetry body must be a JSON object' };
  }

  const temp = nullableNumber(body.temperature, -40, 100);
  const hum = nullableNumber(body.humidity, 0, 100);
  if (!temp.ok || !hum.ok) {
    return { ok: false, error: 'Invalid temperature or humidity range' };
  }

  const gasRaw = nullableNumber(body.gas_raw, 0, 4095);
  const gasVolt = nullableNumber(body.gas_voltage, 0, 10);
  const gasPct = nullableNumber(body.gas_percent, 0, 100);
  const soilRaw = nullableNumber(body.soil_raw, 0, 4095);
  const soilPct = nullableNumber(body.soil_percent, 0, 100);
  if (!gasRaw.ok || !gasVolt.ok || !gasPct.ok || !soilRaw.ok || !soilPct.ok) {
    return { ok: false, error: 'Invalid analog sensor bounds' };
  }

  const frontCm = nullableNumber(body.front_cm, -1, 1000);
  const rearCm = nullableNumber(body.rear_cm, -1, 1000);
  if (!frontCm.ok || !rearCm.ok) {
    return { ok: false, error: 'Invalid ultrasonic distance bounds' };
  }

  const gps = body.gps && typeof body.gps === 'object' ? body.gps : {};
  const gpsValid = Boolean(gps.valid);
  const gpsLat = isFiniteNum(gps.lat) ? gps.lat : 0;
  const gpsLng = isFiniteNum(gps.lng) ? gps.lng : 0;
  if (gpsLat < -90 || gpsLat > 90 || gpsLng < -180 || gpsLng > 180) {
    return { ok: false, error: 'GPS coordinates out of range' };
  }

  const robot = body.robot && typeof body.robot === 'object' ? body.robot : {};
  const motion = VALID_MOTIONS.has(robot.motion) ? robot.motion : 'S';

  const nav = body.nav && typeof body.nav === 'object' ? body.nav : {};
  const navState = VALID_NAV_STATES.has(nav.state) ? nav.state : 'idle';

  return {
    ok: true,
    normalized: {
      temperature: temp.value,
      humidity: hum.value,
      gas_raw: gasRaw.value !== null ? Math.round(gasRaw.value) : null,
      gas_voltage: gasVolt.value,
      gas_percent: gasPct.value !== null ? Math.round(gasPct.value) : null,
      soil_raw: soilRaw.value !== null ? Math.round(soilRaw.value) : null,
      soil_percent: soilPct.value !== null ? Math.round(soilPct.value) : null,
      front_cm: frontCm.value !== null ? Math.round(frontCm.value) : -1,
      rear_cm: rearCm.value !== null ? Math.round(rearCm.value) : -1,
      gps_valid: gpsValid,
      gps_lat: gpsLat,
      gps_lng: gpsLng,
      gps_satellites: isFiniteNum(gps.satellites) ? Math.max(0, Math.round(gps.satellites)) : 0,
      gps_speed_kmph: isFiniteNum(gps.speed_kmph) ? Math.max(0, gps.speed_kmph) : 0,
      gps_altitude_m: isFiniteNum(gps.altitude_m) ? gps.altitude_m : 0,
      robot_motion: motion,
      obstacle_front: Boolean(robot.obstacle_front),
      obstacle_rear: Boolean(robot.obstacle_rear),
      uptime_s: isFiniteNum(robot.uptime_s) ? Math.max(0, Math.round(robot.uptime_s)) : null,
      wifi_rssi: isFiniteNum(robot.wifi_rssi) ? Math.round(robot.wifi_rssi) : null,
      nav_state: navState,
      nav_active: Boolean(nav.active),
      raw_json: body
    }
  };
}

export function validateCommandRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Command body must be a JSON object' };
  }

  const commandType = String(body.command_type || body.type || '').toLowerCase().trim();
  if (!VALID_COMMAND_TYPES.has(commandType)) {
    return { ok: false, error: 'Invalid command_type. Must be one of: move, stop, goto, route, cancel' };
  }

  const rawPayload = body.payload && typeof body.payload === 'object' ? body.payload : body;
  const now = Date.now();

  if (commandType === 'move') {
    const dir = String(rawPayload.dir || '').toUpperCase().trim();
    if (!VALID_MOTIONS.has(dir)) {
      return { ok: false, error: 'move command requires payload.dir in F, B, L, R, S' };
    }
    const ttlMs = dir === 'S' ? 20000 : 5000;
    return {
      ok: true,
      commandType,
      payload: { dir },
      priority: dir === 'S' ? 90 : 15,
      expiresAt: new Date(now + ttlMs).toISOString()
    };
  }

  if (commandType === 'stop') {
    return {
      ok: true,
      commandType: 'stop',
      payload: { dir: 'S', emergency: Boolean(rawPayload.emergency) },
      priority: 100,
      expiresAt: new Date(now + 30000).toISOString()
    };
  }

  if (commandType === 'cancel') {
    return {
      ok: true,
      commandType: 'cancel',
      payload: {},
      priority: 50,
      expiresAt: new Date(now + 30000).toISOString()
    };
  }

  if (commandType === 'goto') {
    const lat = Number(rawPayload.lat);
    const lng = Number(rawPayload.lng);
    if (!isValidLatLng(lat, lng)) {
      return { ok: false, error: 'goto command requires valid non-zero lat (-90..90) and lng (-180..180)' };
    }
    return {
      ok: true,
      commandType: 'goto',
      payload: {
        lat: Number(lat.toFixed(6)),
        lng: Number(lng.toFixed(6)),
        home: Boolean(rawPayload.home)
      },
      priority: 20,
      expiresAt: new Date(now + 60000).toISOString()
    };
  }

  if (commandType === 'route') {
    const pts = Array.isArray(rawPayload.pts) ? rawPayload.pts : [];
    if (pts.length < 1 || pts.length > 20) {
      return { ok: false, error: 'route command requires between 1 and 20 waypoints in payload.pts' };
    }
    const cleanPts = [];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const lat = Number(Array.isArray(p) ? p[0] : p?.lat);
      const lng = Number(Array.isArray(p) ? p[1] : p?.lng);
      if (!isValidLatLng(lat, lng)) {
        return { ok: false, error: `Invalid coordinate at waypoint ${i + 1}` };
      }
      cleanPts.push({ lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) });
    }
    return {
      ok: true,
      commandType: 'route',
      payload: {
        pts: cleanPts,
        home: Boolean(rawPayload.home)
      },
      priority: 20,
      expiresAt: new Date(now + 60000).toISOString()
    };
  }

  return { ok: false, error: 'Unsupported command_type' };
}

export function validateCommandAck(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Acknowledgement body must be a JSON object' };
  }
  const commandId = String(body.command_id || '').trim();
  if (!UUID_RE.test(commandId)) {
    return { ok: false, error: 'Valid UUID command_id is required' };
  }
  const status = String(body.status || '').toLowerCase().trim();
  if (!VALID_ACK_STATUS.has(status)) {
    return { ok: false, error: 'status must be accepted, rejected, completed, or expired' };
  }
  const reason = body.reason ? String(body.reason).slice(0, 240) : null;
  const robotMotion = VALID_MOTIONS.has(body.robot_motion) ? body.robot_motion : null;
  const navState = VALID_NAV_STATES.has(body.nav_state) ? body.nav_state : null;

  return {
    ok: true,
    commandId,
    status,
    reason,
    robotMotion,
    navState
  };
}
