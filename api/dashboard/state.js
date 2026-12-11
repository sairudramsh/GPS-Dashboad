import { sendJson, methodNotAllowed } from '../_lib/http.js';
import { authenticateUser } from '../_lib/auth.js';
import { getCloudEnv, supabaseRest } from '../_lib/supabase.js';

const OFFLINE_AFTER_MS = 15000;

export default async function handler(req, res) {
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
  const reqUrl = new URL(req.url, 'http://localhost');
  const deviceId = (reqUrl.searchParams.get('device_id') || env.deviceId || 'raven-esp32-01').trim();

  const [devices, latestRows, recentCommands, recentEvents] = await Promise.all([
    supabaseRest('devices', {
      query: `device_id=eq.${encodeURIComponent(deviceId)}&select=device_id,name,hardware_spec,is_active,firmware_version,cam_stream_url,last_seen_at,last_rssi,updated_at&limit=1`
    }),
    supabaseRest('telemetry_latest', {
      query: `device_id=eq.${encodeURIComponent(deviceId)}&limit=1`
    }),
    supabaseRest('robot_commands', {
      query: `device_id=eq.${encodeURIComponent(deviceId)}&select=id,command_type,payload,status,priority,issued_by_email,created_at,expires_at,dispatched_at,acknowledged_at&order=created_at.desc&limit=15`
    }),
    supabaseRest('robot_events', {
      query: `device_id=eq.${encodeURIComponent(deviceId)}&select=id,severity,category,title,message,metadata,created_at&order=created_at.desc&limit=25`
    })
  ]);

  const device = Array.isArray(devices) && devices[0] ? devices[0] : null;
  const latest = Array.isArray(latestRows) && latestRows[0] ? latestRows[0] : null;
  const lastSeenMs = device?.last_seen_at ? Date.parse(device.last_seen_at) : 0;
  const online = Boolean(lastSeenMs && (Date.now() - lastSeenMs) <= OFFLINE_AFTER_MS);

  return sendJson(res, 200, {
    ok: true,
    cloudConfigured: true,
    device: device ? { ...device, online } : { device_id: deviceId, online: false, last_seen_at: null },
    telemetry: latest ? latest.raw_json : null,
    received_at: latest ? latest.received_at : null,
    commands: Array.isArray(recentCommands) ? recentCommands : [],
    events: Array.isArray(recentEvents) ? recentEvents : [],
    server_time: new Date().toISOString()
  });
}
