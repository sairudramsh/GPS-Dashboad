import { sendJson, methodNotAllowed, readJsonBody } from '../_lib/http.js';
import { authenticateUser } from '../_lib/auth.js';
import { getCloudEnv, supabaseRest } from '../_lib/supabase.js';
import { acknowledgeObstacleEvent } from '../_lib/store.js';

export default async function handler(req, res) {
  const reqUrl = new URL(req.url, 'http://localhost');
  const resource = reqUrl.searchParams.get('resource');

  if (resource === 'obstacle_ack') {
    if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
    const auth = await authenticateUser(req, { requireOperator: true });
    if (!auth.ok) {
      return sendJson(res, auth.status, { ok: false, cloudConfigured: auth.cloudConfigured, error: auth.error });
    }
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
    const env = getCloudEnv();
    const deviceId = String(body.device_id || env.deviceId || 'igris-esp32-01').trim();
    const eventId = Number(body.event_id);
    if (!Number.isFinite(eventId) || eventId <= 0) {
      return sendJson(res, 400, { ok: false, error: 'Valid numeric event_id is required' });
    }
    const ack = await acknowledgeObstacleEvent(deviceId, auth.user, eventId);
    if (!ack.found) return sendJson(res, 404, { ok: false, error: 'Obstacle event not found' });
    return sendJson(res, 200, { ok: true, event_id: eventId, metadata: ack.metadata });
  }

  if (req.method !== 'GET') return methodNotAllowed(res, ['GET']);

  const auth = await authenticateUser(req);
  if (!auth.ok) {
    return sendJson(res, auth.status, {
      ok: false,
      cloudConfigured: auth.cloudConfigured,
      error: auth.error
    });
  }

  const env = getCloudEnv();
  const deviceId = (reqUrl.searchParams.get('device_id') || env.deviceId || 'igris-esp32-01').trim();
  const limit = Math.max(1, Math.min(500, Number(reqUrl.searchParams.get('limit')) || 120));
  const hours = Math.max(1, Math.min(168, Number(reqUrl.searchParams.get('hours')) || 24));
  const sinceIso = new Date(Date.now() - hours * 3600 * 1000).toISOString();

  const [telemetry, events, commands] = await Promise.all([
    supabaseRest('telemetry_history', {
      query: `device_id=eq.${encodeURIComponent(deviceId)}&received_at=gte.${encodeURIComponent(sinceIso)}&select=id,received_at,temperature,humidity,gas_raw,gas_voltage,gas_percent,soil_raw,soil_percent,front_cm,rear_cm,gps_valid,gps_lat,gps_lng,gps_satellites,gps_speed_kmph,gps_altitude_m,robot_motion,obstacle_front,obstacle_rear,wifi_rssi,nav_state&order=received_at.desc&limit=${limit}`
    }),
    supabaseRest('robot_events', {
      query: `device_id=eq.${encodeURIComponent(deviceId)}&received_at=is.null&created_at=gte.${encodeURIComponent(sinceIso)}&select=id,severity,category,title,message,metadata,created_at&order=created_at.desc&limit=100`
    }).catch(() =>
      supabaseRest('robot_events', {
        query: `device_id=eq.${encodeURIComponent(deviceId)}&created_at=gte.${encodeURIComponent(sinceIso)}&select=id,severity,category,title,message,metadata,created_at&order=created_at.desc&limit=100`
      })
    ),
    supabaseRest('robot_commands', {
      query: `device_id=eq.${encodeURIComponent(deviceId)}&created_at=gte.${encodeURIComponent(sinceIso)}&select=id,command_type,payload,status,priority,issued_by_email,created_at,expires_at,dispatched_at,acknowledged_at&order=created_at.desc&limit=100`
    })
  ]);

  return sendJson(res, 200, {
    ok: true,
    device_id: deviceId,
    hours,
    telemetry: Array.isArray(telemetry) ? telemetry : [],
    events: Array.isArray(events) ? events : [],
    commands: Array.isArray(commands) ? commands : []
  });
}
