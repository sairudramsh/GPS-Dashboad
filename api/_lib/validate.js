const VALID_MOTIONS = new Set(['F', 'B', 'L', 'R', 'S']);
const VALID_NAV_STATES = new Set([
  'idle', 'waiting_gps', 'driving', 'turning', 'paused',
  'stopping', 'checking_rear', 'avoiding_back', 'avoiding_turn',
  'rechecking', 'resuming', 'recovery_failed', 'operator_required', 'done'
]);
const VALID_OBSTACLE_STATES = new Set([
  'CLEAR', 'OBSTACLE DETECTED', 'STOPPING', 'CHECKING REAR', 'REVERSING',
  'TURNING', 'RECHECKING', 'RESUMING', 'RECOVERY FAILED', 'OPERATOR REQUIRED',
  'SENSOR UNAVAILABLE'
]);
const VALID_COMMAND_TYPES = new Set(['move', 'stop', 'goto', 'route', 'cancel', 'start', 'pause', 'resume']);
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
  const rawObsState = typeof robot.obstacle_state === 'string'
    ? robot.obstacle_state.trim().toUpperCase().replace(/_/g, ' ')
    : '';
  const obstacleState = VALID_OBSTACLE_STATES.has(rawObsState) ? rawObsState : null;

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
      obstacle_state: obstacleState,
      recovery_action: typeof robot.recovery_action === 'string' ? robot.recovery_action.slice(0, 120) : null,
      recovery_result: typeof robot.recovery_result === 'string' ? robot.recovery_result.slice(0, 120) : null,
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
    return { ok: false, error: 'Invalid command_type. Must be one of: move, stop, goto, route, cancel, start, pause, resume' };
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

  if (commandType === 'pause' || commandType === 'resume' || commandType === 'start') {
    return {
      ok: true,
      commandType,
      payload: {},
      priority: commandType === 'pause' ? 70 : 30,
      expiresAt: new Date(now + 45000).toISOString()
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
    const routePayload = {
      pts: cleanPts,
      home: Boolean(rawPayload.home)
    };
    if (rawPayload.auto_start === false) {
      routePayload.auto_start = false;
    }
    return {
      ok: true,
      commandType: 'route',
      payload: routePayload,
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

export function validateSavedLocation(body, { partial = false } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Location payload must be a JSON object' };
  }
  const patch = {};
  if (!partial || body.name !== undefined) {
    const name = String(body.name || '').trim();
    if (name.length < 1 || name.length > 80) {
      return { ok: false, error: 'Location name is required (1–80 characters)' };
    }
    patch.name = name;
  }
  if (!partial || body.lat !== undefined || body.lng !== undefined) {
    const lat = Number(body.lat);
    const lng = Number(body.lng);
    if (!isValidLatLng(lat, lng)) {
      return { ok: false, error: 'Valid non-zero latitude (-90..90) and longitude (-180..180) are required' };
    }
    patch.lat = Number(lat.toFixed(6));
    patch.lng = Number(lng.toFixed(6));
  }
  if (body.description !== undefined) {
    patch.description = String(body.description || '').trim().slice(0, 300);
  }
  if (body.env_snapshot !== undefined) {
    patch.env_snapshot = body.env_snapshot && typeof body.env_snapshot === 'object' ? body.env_snapshot : null;
  }
  if (Object.keys(patch).length === 0) {
    return { ok: false, error: 'No valid location fields supplied' };
  }
  return { ok: true, data: patch };
}

export function validateSavedRoute(body, { partial = false } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Route payload must be a JSON object' };
  }
  const VALID_ROUTE_STATUS = new Set([
    'route_saved', 'route_sent', 'route_accepted',
    'navigation_active', 'waypoint_reached', 'route_completed', 'navigation_failed'
  ]);
  const patch = {};
  if (!partial || body.name !== undefined) {
    const name = String(body.name || '').trim();
    if (name.length < 1 || name.length > 80) {
      return { ok: false, error: 'Route name is required (1–80 characters)' };
    }
    patch.name = name;
  }
  if (!partial || body.waypoints !== undefined) {
    const rawWps = Array.isArray(body.waypoints) ? body.waypoints : [];
    if (rawWps.length < 1 || rawWps.length > 20) {
      return { ok: false, error: 'Route must include between 1 and 20 waypoints' };
    }
    const waypoints = [];
    for (let i = 0; i < rawWps.length; i++) {
      const w = rawWps[i];
      const lat = Number(w?.lat);
      const lng = Number(w?.lng);
      if (!isValidLatLng(lat, lng)) {
        return { ok: false, error: `Invalid coordinate at waypoint ${i + 1}` };
      }
      waypoints.push({
        order: i + 1,
        lat: Number(lat.toFixed(6)),
        lng: Number(lng.toFixed(6)),
        label: String(w?.label || `Waypoint ${i + 1}`).trim().slice(0, 80),
        location_id: w?.location_id ? String(w.location_id).slice(0, 64) : null
      });
    }
    patch.waypoints = waypoints;
  }
  if (body.return_home !== undefined) patch.return_home = Boolean(body.return_home);
  if (body.route_status !== undefined) {
    const st = String(body.route_status || '').trim();
    if (!VALID_ROUTE_STATUS.has(st)) {
      return { ok: false, error: 'Invalid route_status' };
    }
    patch.route_status = st;
  }
  if (Object.keys(patch).length === 0) {
    return { ok: false, error: 'No valid route fields supplied' };
  }
  return { ok: true, data: patch };
}
