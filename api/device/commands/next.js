import { sendJson, methodNotAllowed, checkRateLimit } from '../../_lib/http.js';
import { authenticateDevice } from '../../_lib/auth.js';
import { supabaseRest } from '../../_lib/supabase.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') return methodNotAllowed(res, ['GET']);

  const auth = await authenticateDevice(req);
  if (!auth.ok) {
    return sendJson(res, auth.status, { ok: false, error: auth.error });
  }

  const rl = checkRateLimit(`dev-poll:${auth.deviceId}`, 300, 60000);
  if (!rl.allowed) {
    return sendJson(res, 429, { ok: false, error: 'Command polling rate limit exceeded' }, {
      'Retry-After': String(rl.retryAfterSec)
    });
  }

  const nowIso = new Date().toISOString();

  // Update device heartbeat timestamp even when no command is pending
  await supabaseRest('devices', {
    method: 'PATCH',
    query: `device_id=eq.${encodeURIComponent(auth.deviceId)}`,
    prefer: 'return=minimal',
    body: { last_seen_at: nowIso, updated_at: nowIso }
  });

  // Expire stale pending/dispatched commands
  await supabaseRest('robot_commands', {
    method: 'PATCH',
    query: `device_id=eq.${encodeURIComponent(auth.deviceId)}&status=in.(pending,dispatched)&expires_at=lt.${encodeURIComponent(nowIso)}`,
    prefer: 'return=minimal',
    body: { status: 'expired' }
  });

  // Fetch highest-priority non-expired pending command
  const pending = await supabaseRest('robot_commands', {
    query: `device_id=eq.${encodeURIComponent(auth.deviceId)}&status=eq.pending&expires_at=gte.${encodeURIComponent(nowIso)}&order=priority.desc,created_at.asc&limit=1`
  });

  if (!Array.isArray(pending) || pending.length === 0) {
    return sendJson(res, 200, { ok: true, command: null, server_time: nowIso });
  }

  const cmd = pending[0];
  await supabaseRest('robot_commands', {
    method: 'PATCH',
    query: `id=eq.${encodeURIComponent(cmd.id)}&status=eq.pending`,
    prefer: 'return=minimal',
    body: { status: 'dispatched', dispatched_at: nowIso }
  });

  return sendJson(res, 200, {
    ok: true,
    server_time: nowIso,
    command: {
      id: cmd.id,
      command_type: cmd.command_type,
      payload: cmd.payload,
      priority: cmd.priority,
      expires_at: cmd.expires_at
    }
  });
}
