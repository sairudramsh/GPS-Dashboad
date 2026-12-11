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

  const [devices, acks] = await Promise.all([
    supabaseRest('devices', {
      query: `device_id=eq.${encodeURIComponent(deviceId)}&select=device_id,name,hardware_spec,is_active,firmware_version,cam_stream_url,last_seen_at,last_rssi,created_at,updated_at&limit=1`
    }),
    supabaseRest('command_acknowledgements', {
      query: `device_id=eq.${encodeURIComponent(deviceId)}&select=id,command_id,status,reason,robot_motion,nav_state,acknowledged_at&order=acknowledged_at.desc&limit=20`
    })
  ]);

  const device = Array.isArray(devices) && devices[0] ? devices[0] : null;
  const lastSeenMs = device?.last_seen_at ? Date.parse(device.last_seen_at) : 0;
  const ageSec = lastSeenMs ? Math.max(0, Math.round((Date.now() - lastSeenMs) / 1000)) : null;
  const online = Boolean(lastSeenMs && (Date.now() - lastSeenMs) <= OFFLINE_AFTER_MS);

  return sendJson(res, 200, {
    ok: true,
    cloudConfigured: true,
    device: device ? {
      ...device,
      online,
      last_seen_age_s: ageSec,
      health: online ? 'HEALTHY' : lastSeenMs ? 'STALE / OFFLINE' : 'NEVER SEEN'
    } : {
      device_id: deviceId,
      online: false,
      last_seen_at: null,
      last_seen_age_s: null,
      health: 'NOT REGISTERED'
    },
    acknowledgements: Array.isArray(acks) ? acks : []
  });
}
