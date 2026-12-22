import { sendJson, methodNotAllowed, readJsonBody, checkRateLimit } from '../_lib/http.js';
import { authenticateUser } from '../_lib/auth.js';
import { validateCommandRequest } from '../_lib/validate.js';
import { getCloudEnv, supabaseRest } from '../_lib/supabase.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);

  const auth = await authenticateUser(req, { requireOperator: true });
  if (!auth.ok) {
    return sendJson(res, auth.status, {
      ok: false,
      cloudConfigured: auth.cloudConfigured,
      error: auth.error
    });
  }

  const rl = checkRateLimit(`dash-cmd:${auth.user.id}`, 180, 60000);
  if (!rl.allowed) {
    return sendJson(res, 429, { ok: false, error: 'Command rate limit exceeded' }, {
      'Retry-After': String(rl.retryAfterSec)
    });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
  }

  const check = validateCommandRequest(body);
  if (!check.ok) {
    return sendJson(res, 400, { ok: false, error: check.error });
  }

  const env = getCloudEnv();
  const deviceId = String(body.device_id || env.deviceId || 'igris-esp32-01').trim();

  // Verify target device exists and is active
  const devices = await supabaseRest('devices', {
    query: `device_id=eq.${encodeURIComponent(deviceId)}&select=device_id,is_active&limit=1`
  });
  if (!Array.isArray(devices) || devices.length === 0) {
    return sendJson(res, 404, { ok: false, error: `Device "${deviceId}" is not registered in public.devices` });
  }
  if (!devices[0].is_active) {
    return sendJson(res, 403, { ok: false, error: `Device "${deviceId}" is inactive` });
  }

  // If STOP or CANCEL is issued, cancel older pending movement/navigation commands immediately
  if (check.commandType === 'stop' || check.commandType === 'cancel') {
    await supabaseRest('robot_commands', {
      method: 'PATCH',
      query: `device_id=eq.${encodeURIComponent(deviceId)}&status=eq.pending`,
      prefer: 'return=minimal',
      body: { status: 'cancelled' }
    });
  }

  let inserted;
  try {
    inserted = await supabaseRest('robot_commands', {
      method: 'POST',
      prefer: 'return=representation',
      body: [{
        device_id: deviceId,
        command_type: check.commandType,
        payload: check.payload,
        status: 'pending',
        priority: check.priority,
        issued_by: auth.user.id,
        issued_by_email: auth.user.email,
        expires_at: check.expiresAt
      }]
    });
  } catch (err) {
    const msg = String(err?.message || '');
    if (String(err?.details?.code || '') === '23514' || msg.includes('robot_commands_command_type_check')) {
      return sendJson(res, 409, {
        ok: false,
        error: `Run supabase/migrations/002_locations_routes_obstacle.sql in Supabase to enable "${check.commandType}" commands.`
      });
    }
    throw err;
  }

  const cmd = Array.isArray(inserted) ? inserted[0] : inserted;

  await supabaseRest('robot_events', {
    method: 'POST',
    prefer: 'return=minimal',
    body: [{
      device_id: deviceId,
      severity: check.commandType === 'stop' ? 'warn' : 'info',
      category: 'command',
      title: `Command queued: ${check.commandType.toUpperCase()}`,
      message: `${auth.user.email} queued ${check.commandType} (${JSON.stringify(check.payload)}).`,
      metadata: { command_id: cmd?.id, command_type: check.commandType, payload: check.payload },
      created_by: auth.user.id
    }]
  });

  return sendJson(res, 201, {
    ok: true,
    command: cmd
  });
}
