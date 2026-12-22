import { sendJson, methodNotAllowed, readJsonBody } from '../_lib/http.js';
import { authenticateUser } from '../_lib/auth.js';
import { getCloudEnv, supabaseRest } from '../_lib/supabase.js';
import { validateSavedLocation, validateSavedRoute } from '../_lib/validate.js';
import {
  listLocations, createLocation, updateLocation, deleteLocation,
  listRoutes, createRoute, updateRoute, deleteRoute
} from '../_lib/store.js';

const OFFLINE_AFTER_MS = 15000;

async function handleResource(req, res, resource) {
  const isRead = req.method === 'GET';
  if (!['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method)) {
    return methodNotAllowed(res, ['GET', 'POST', 'PATCH', 'PUT', 'DELETE']);
  }

  const auth = await authenticateUser(req, { requireOperator: !isRead });
  if (!auth.ok) {
    return sendJson(res, auth.status, {
      ok: false,
      cloudConfigured: auth.cloudConfigured,
      error: auth.error
    });
  }

  const env = getCloudEnv();
  const reqUrl = new URL(req.url, 'http://localhost');
  const deviceId = (reqUrl.searchParams.get('device_id') || env.deviceId || 'igris-esp32-01').trim();
  const isLoc = resource === 'locations';

  if (req.method === 'GET') {
    const out = isLoc
      ? await listLocations(deviceId, auth.user.id)
      : await listRoutes(deviceId, auth.user.id);
    return sendJson(res, 200, { ok: true, items: out.items, storage: out.storage, device_id: deviceId });
  }

  let body = {};
  if (req.method !== 'DELETE') {
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
  }

  const targetDevice = String(body.device_id || deviceId).trim();

  if (req.method === 'POST') {
    const check = isLoc ? validateSavedLocation(body) : validateSavedRoute(body);
    if (!check.ok) return sendJson(res, 400, { ok: false, error: check.error });
    const out = isLoc
      ? await createLocation(targetDevice, auth.user, { ...check.data, id: body.id })
      : await createRoute(targetDevice, auth.user, { ...check.data, id: body.id });
    return sendJson(res, 201, { ok: true, item: out.item, storage: out.storage });
  }

  const id = String(reqUrl.searchParams.get('id') || body.id || '').trim();
  if (!id) return sendJson(res, 400, { ok: false, error: 'Missing id' });

  if (req.method === 'PATCH' || req.method === 'PUT') {
    const check = isLoc ? validateSavedLocation(body, { partial: true }) : validateSavedRoute(body, { partial: true });
    if (!check.ok) return sendJson(res, 400, { ok: false, error: check.error });
    const out = isLoc
      ? await updateLocation(targetDevice, auth.user, id, check.data)
      : await updateRoute(targetDevice, auth.user, id, check.data);
    if (!out.found) return sendJson(res, 404, { ok: false, error: `${isLoc ? 'Location' : 'Route'} not found` });
    return sendJson(res, 200, { ok: true, item: out.item, storage: out.storage });
  }

  const out = isLoc
    ? await deleteLocation(targetDevice, auth.user, id)
    : await deleteRoute(targetDevice, auth.user, id);
  if (!out.deleted) return sendJson(res, 404, { ok: false, error: `${isLoc ? 'Location' : 'Route'} not found` });
  return sendJson(res, 200, { ok: true, deleted: true, id, storage: out.storage });
}

export default async function handler(req, res) {
  const reqUrl = new URL(req.url, 'http://localhost');
  const resource = reqUrl.searchParams.get('resource');
  if (resource === 'locations' || resource === 'routes') {
    return handleResource(req, res, resource);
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
