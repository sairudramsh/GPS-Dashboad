import { sendJson, methodNotAllowed, readJsonBody, getClientIp, checkRateLimit } from '../_lib/http.js';
import { authenticateDevice } from '../_lib/auth.js';
import { validateTelemetryPayload } from '../_lib/validate.js';
import { supabaseRest } from '../_lib/supabase.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);

  const auth = await authenticateDevice(req);
  if (!auth.ok) {
    return sendJson(res, auth.status, { ok: false, error: auth.error });
  }

  const rl = checkRateLimit(`dev-tel:${auth.deviceId}`, 150, 60000);
  if (!rl.allowed) {
    return sendJson(res, 429, { ok: false, error: 'Telemetry rate limit exceeded' }, {
      'Retry-After': String(rl.retryAfterSec)
    });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
  }

  const check = validateTelemetryPayload(body);
  if (!check.ok) {
    return sendJson(res, 400, { ok: false, error: check.error });
  }

  const nowIso = new Date().toISOString();
  const n = check.normalized;

  // Read previous state briefly to detect obstacle transitions without spamming robot_events
  let prev = null;
  try {
    const prevRows = await supabaseRest('telemetry_latest', {
      query: `device_id=eq.${encodeURIComponent(auth.deviceId)}&select=obstacle_front,obstacle_rear,nav_state&limit=1`
    });
    if (Array.isArray(prevRows) && prevRows[0]) prev = prevRows[0];
  } catch {
    // Non-fatal
  }

  const {
    obstacle_state: obstacleState,
    recovery_action: recoveryAction,
    recovery_result: recoveryResult,
    ...dbFields
  } = n;

  await supabaseRest('telemetry_latest', {
    method: 'POST',
    query: 'on_conflict=device_id',
    prefer: 'resolution=merge-duplicates,return=minimal',
    body: [{
      device_id: auth.deviceId,
      received_at: nowIso,
      ...dbFields
    }]
  });

  await supabaseRest('telemetry_history', {
    method: 'POST',
    prefer: 'return=minimal',
    body: [{
      device_id: auth.deviceId,
      received_at: nowIso,
      temperature: n.temperature,
      humidity: n.humidity,
      gas_raw: n.gas_raw,
      gas_voltage: n.gas_voltage,
      gas_percent: n.gas_percent,
      soil_raw: n.soil_raw,
      soil_percent: n.soil_percent,
      front_cm: n.front_cm,
      rear_cm: n.rear_cm,
      gps_valid: n.gps_valid,
      gps_lat: n.gps_lat,
      gps_lng: n.gps_lng,
      gps_satellites: n.gps_satellites,
      gps_speed_kmph: n.gps_speed_kmph,
      gps_altitude_m: n.gps_altitude_m,
      robot_motion: n.robot_motion,
      obstacle_front: n.obstacle_front,
      obstacle_rear: n.obstacle_rear,
      wifi_rssi: n.wifi_rssi,
      nav_state: n.nav_state,
      raw_json: n.raw_json
    }]
  });

  await supabaseRest('devices', {
    method: 'PATCH',
    query: `device_id=eq.${encodeURIComponent(auth.deviceId)}`,
    prefer: 'return=minimal',
    body: {
      last_seen_at: nowIso,
      last_rssi: n.wifi_rssi,
      last_ip: getClientIp(req),
      updated_at: nowIso
    }
  });

  const events = [];
  const dirLabel = n.obstacle_front && n.obstacle_rear ? 'FRONT & REAR'
    : n.obstacle_front ? 'FRONT'
      : n.obstacle_rear ? 'REAR'
        : 'NONE';
  if ((n.obstacle_front && !prev?.obstacle_front) || (n.obstacle_rear && !prev?.obstacle_rear)) {
    events.push({
      device_id: auth.deviceId,
      severity: 'danger',
      category: 'obstacle',
      title: `Obstacle detected (${dirLabel})`,
      message: `Front: ${n.front_cm >= 0 ? `${n.front_cm} cm` : 'NO ECHO'} · Rear: ${n.rear_cm >= 0 ? `${n.rear_cm} cm` : 'NO ECHO'}`,
      metadata: {
        sensor: n.obstacle_front && n.obstacle_rear ? 'both' : n.obstacle_front ? 'front' : 'rear',
        detected_direction: dirLabel,
        front_cm: n.front_cm,
        rear_cm: n.rear_cm,
        obstacle_state: obstacleState || 'OBSTACLE DETECTED',
        recovery_action: recoveryAction || 'STOPPING',
        recovery_result: recoveryResult || 'pending',
        acknowledged: false
      }
    });
  }
  if (obstacleState && (obstacleState === 'RECOVERY FAILED' || obstacleState === 'OPERATOR REQUIRED') && prev?.nav_state !== n.nav_state) {
    events.push({
      device_id: auth.deviceId,
      severity: 'critical',
      category: 'obstacle',
      title: obstacleState,
      message: `Automatic obstacle recovery stopped navigation (${dirLabel}). Operator intervention required.`,
      metadata: {
        detected_direction: dirLabel,
        front_cm: n.front_cm,
        rear_cm: n.rear_cm,
        obstacle_state: obstacleState,
        recovery_action: recoveryAction || 'HALTED',
        recovery_result: recoveryResult || 'failed',
        acknowledged: false
      }
    });
  }
  if (prev && prev.nav_state !== n.nav_state) {
    events.push({
      device_id: auth.deviceId,
      severity: 'info',
      category: 'navigation',
      title: 'Navigation state changed',
      message: `Navigation transitioned from ${prev.nav_state} to ${n.nav_state}.`,
      metadata: { from: prev.nav_state, to: n.nav_state }
    });
  }
  if (events.length > 0) {
    await supabaseRest('robot_events', {
      method: 'POST',
      prefer: 'return=minimal',
      body: events
    });
  }

  return sendJson(res, 200, {
    ok: true,
    device_id: auth.deviceId,
    received_at: nowIso
  });
}
