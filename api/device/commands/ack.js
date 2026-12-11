import { sendJson, methodNotAllowed, readJsonBody, checkRateLimit } from '../../_lib/http.js';
import { authenticateDevice } from '../../_lib/auth.js';
import { validateCommandAck } from '../../_lib/validate.js';
import { supabaseRest } from '../../_lib/supabase.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);

  const auth = await authenticateDevice(req);
  if (!auth.ok) {
    return sendJson(res, auth.status, { ok: false, error: auth.error });
  }

  const rl = checkRateLimit(`dev-ack:${auth.deviceId}`, 300, 60000);
  if (!rl.allowed) {
    return sendJson(res, 429, { ok: false, error: 'Ack rate limit exceeded' }, {
      'Retry-After': String(rl.retryAfterSec)
    });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
  }

  const check = validateCommandAck(body);
  if (!check.ok) {
    return sendJson(res, 400, { ok: false, error: check.error });
  }

  const nowIso = new Date().toISOString();

  const updated = await supabaseRest('robot_commands', {
    method: 'PATCH',
    query: `id=eq.${encodeURIComponent(check.commandId)}&device_id=eq.${encodeURIComponent(auth.deviceId)}&select=id,command_type`,
    prefer: 'return=representation',
    body: {
      status: check.status,
      acknowledged_at: nowIso
    }
  });

  if (!Array.isArray(updated) || updated.length === 0) {
    return sendJson(res, 404, { ok: false, error: 'Command not found for this device' });
  }

  await supabaseRest('command_acknowledgements', {
    method: 'POST',
    prefer: 'return=minimal',
    body: [{
      command_id: check.commandId,
      device_id: auth.deviceId,
      status: check.status,
      reason: check.reason,
      robot_motion: check.robotMotion,
      nav_state: check.navState,
      acknowledged_at: nowIso,
      raw_json: body
    }]
  });

  await supabaseRest('robot_events', {
    method: 'POST',
    prefer: 'return=minimal',
    body: [{
      device_id: auth.deviceId,
      severity: check.status === 'rejected' ? 'warn' : 'info',
      category: 'command',
      title: `Command ${updated[0].command_type} ${check.status}`,
      message: check.reason || `ESP32 acknowledged ${updated[0].command_type} as ${check.status}.`,
      metadata: {
        command_id: check.commandId,
        status: check.status,
        robot_motion: check.robotMotion,
        nav_state: check.navState
      }
    }]
  });

  return sendJson(res, 200, {
    ok: true,
    command_id: check.commandId,
    status: check.status,
    acknowledged_at: nowIso
  });
}
