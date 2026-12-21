import crypto from 'node:crypto';
import { sendJson, methodNotAllowed, readJsonBody, getClientIp, checkRateLimit } from '../_lib/http.js';
import { getCloudEnv, supabaseAuth, supabaseRest } from '../_lib/supabase.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);

  const env = getCloudEnv();
  if (!env.supabaseReady) {
    return sendJson(res, 503, { ok: false, error: 'CLOUD BACKEND NOT CONFIGURED' });
  }
  if (!env.adminSetupKey) {
    return sendJson(res, 403, {
      ok: false,
      error: 'Administrator bootstrap via API is disabled because ADMIN_SETUP_KEY is not configured.'
    });
  }

  const rl = checkRateLimit(`setup:${getClientIp(req)}`, 10, 60000);
  if (!rl.allowed) {
    return sendJson(res, 429, { ok: false, error: 'Too many setup attempts' }, {
      'Retry-After': String(rl.retryAfterSec)
    });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
  }

  const setupKey = String(body.setupKey || '');
  const bufA = Buffer.from(setupKey, 'utf8');
  const bufB = Buffer.from(env.adminSetupKey, 'utf8');
  if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
    return sendJson(res, 403, { ok: false, error: 'Invalid ADMIN_SETUP_KEY' });
  }

  let existingAdmins;
  try {
    existingAdmins = await supabaseRest('user_profiles', {
      query: 'role=eq.admin&approved=eq.true&select=id&limit=1'
    });
  } catch (err) {
    return sendJson(res, err.statusCode || 500, { ok: false, error: err.message });
  }
  if (Array.isArray(existingAdmins) && existingAdmins.length > 0) {
    return sendJson(res, 409, {
      ok: false,
      error: 'An approved administrator account already exists. Manage additional users in Supabase.'
    });
  }

  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  const displayName = String(body.displayName || 'System Administrator').trim().slice(0, 60);

  if (!email || password.length < 10) {
    return sendJson(res, 400, { ok: false, error: 'Valid email and password (min 10 chars) are required' });
  }

  let created;
  try {
    created = await supabaseAuth('admin/users', {
      method: 'POST',
      useServiceRole: true,
      body: {
        email,
        password,
        email_confirm: true,
        user_metadata: { display_name: displayName }
      }
    });
  } catch (err) {
    return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
  }

  const userId = created?.id;
  if (!userId) {
    return sendJson(res, 500, { ok: false, error: 'Failed to create Supabase Auth user' });
  }

  try {
    await supabaseRest('user_profiles', {
      method: 'POST',
      prefer: 'return=minimal',
      body: [{
        id: userId,
        email,
        display_name: displayName,
        role: 'admin',
        approved: true
      }]
    });
  } catch (err) {
    return sendJson(res, err.statusCode || 500, { ok: false, error: err.message });
  }

  return sendJson(res, 201, {
    ok: true,
    message: 'Administrator account created and approved. You may now sign in.'
  });
}
