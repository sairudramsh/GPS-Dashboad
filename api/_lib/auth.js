import crypto from 'node:crypto';
import { parseCookies } from './http.js';
import { getCloudEnv, sha256Hex, supabaseAuth, supabaseRest, ensurePrimaryDevice } from './supabase.js';

function timingSafeMatch(a, b) {
  const bufA = Buffer.from(String(a), 'utf8');
  const bufB = Buffer.from(String(b), 'utf8');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export async function authenticateDevice(req) {
  const env = getCloudEnv();
  if (!env.supabaseReady) {
    return { ok: false, status: 503, error: 'CLOUD BACKEND NOT CONFIGURED' };
  }
  if (!env.deviceReady) {
    return { ok: false, status: 503, error: 'DEVICE CREDENTIALS NOT CONFIGURED ON SERVER' };
  }

  const deviceId = String(req.headers['x-device-id'] || '').trim();
  const authHeader = String(req.headers.authorization || '').trim();
  const bearer = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
  const token = bearer || String(req.headers['x-device-token'] || '').trim();

  if (!deviceId || !token) {
    return { ok: false, status: 401, error: 'Missing X-Device-Id or device token' };
  }

  if (timingSafeMatch(deviceId, env.deviceId) && timingSafeMatch(token, env.deviceToken)) {
    await ensurePrimaryDevice(deviceId, token);
    return { ok: true, deviceId };
  }

  // Also support additional devices registered in the devices table via SHA-256 token_hash
  try {
    const rows = await supabaseRest('devices', {
      query: `device_id=eq.${encodeURIComponent(deviceId)}&select=device_id,token_hash,is_active&limit=1`
    });
    if (Array.isArray(rows) && rows.length === 1) {
      const row = rows[0];
      if (!row.is_active) {
        return { ok: false, status: 403, error: 'Device is deactivated' };
      }
      if (timingSafeMatch(sha256Hex(token), row.token_hash)) {
        return { ok: true, deviceId };
      }
    }
  } catch {
    // Fall through to unauthorized
  }

  return { ok: false, status: 401, error: 'Invalid device credentials' };
}

export function extractUserToken(req) {
  const authHeader = String(req.headers.authorization || '').trim();
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const tok = authHeader.slice(7).trim();
    if (tok) return tok;
  }
  const cookies = parseCookies(req);
  return cookies.raven_access_token || '';
}

export async function authenticateUser(req, { requireOperator = false } = {}) {
  const env = getCloudEnv();
  if (!env.supabaseReady) {
    return { ok: false, status: 503, error: 'CLOUD BACKEND NOT CONFIGURED', cloudConfigured: false };
  }

  const token = extractUserToken(req);
  if (!token) {
    return { ok: false, status: 401, error: 'Authentication required', cloudConfigured: true };
  }

  let user;
  try {
    user = await supabaseAuth('user', { bearerToken: token });
  } catch {
    return { ok: false, status: 401, error: 'Invalid or expired session', cloudConfigured: true };
  }

  if (!user?.id) {
    return { ok: false, status: 401, error: 'Invalid user session', cloudConfigured: true };
  }

  let profiles = [];
  try {
    profiles = await supabaseRest('user_profiles', {
      query: `id=eq.${encodeURIComponent(user.id)}&select=id,email,display_name,role,approved,preferences&limit=1`
    });
  } catch (err) {
    return { ok: false, status: 500, error: err.message, cloudConfigured: true };
  }

  const profile = Array.isArray(profiles) && profiles[0] ? profiles[0] : null;
  if (!profile || !profile.approved) {
    return {
      ok: false,
      status: 403,
      error: 'Account pending administrator approval in user_profiles',
      cloudConfigured: true
    };
  }

  if (requireOperator && !['admin', 'operator'].includes(profile.role)) {
    return {
      ok: false,
      status: 403,
      error: 'Operator or administrator role required for robot control',
      cloudConfigured: true
    };
  }

  return {
    ok: true,
    cloudConfigured: true,
    token,
    user: {
      id: user.id,
      email: profile.email || user.email,
      displayName: profile.display_name,
      role: profile.role,
      approved: profile.approved,
      preferences: profile.preferences || {}
    }
  };
}
