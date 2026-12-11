import {
  sendJson, methodNotAllowed, readJsonBody, getClientIp, checkRateLimit,
  serializeCookie, isHttpsRequest
} from '../_lib/http.js';
import { getCloudEnv, supabaseAuth, supabaseRest } from '../_lib/supabase.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);

  const env = getCloudEnv();
  if (!env.supabaseReady) {
    return sendJson(res, 503, { ok: false, error: 'CLOUD BACKEND NOT CONFIGURED' });
  }

  const rl = checkRateLimit(`login:${getClientIp(req)}`, 20, 60000);
  if (!rl.allowed) {
    return sendJson(res, 429, { ok: false, error: 'Too many login attempts. Try again shortly.' }, {
      'Retry-After': String(rl.retryAfterSec)
    });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
  }

  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  if (!email || !password) {
    return sendJson(res, 400, { ok: false, error: 'Email and password are required' });
  }

  let authData;
  try {
    authData = await supabaseAuth('token?grant_type=password', {
      method: 'POST',
      body: { email, password }
    });
  } catch (err) {
    return sendJson(res, 401, { ok: false, error: err.message || 'Invalid credentials' });
  }

  const userId = authData?.user?.id;
  const accessToken = authData?.access_token;
  if (!userId || !accessToken) {
    return sendJson(res, 401, { ok: false, error: 'Authentication failed' });
  }

  const profiles = await supabaseRest('user_profiles', {
    query: `id=eq.${encodeURIComponent(userId)}&select=id,email,display_name,role,approved,preferences&limit=1`
  });

  const profile = Array.isArray(profiles) && profiles[0] ? profiles[0] : null;
  if (!profile || !profile.approved) {
    return sendJson(res, 403, {
      ok: false,
      error: 'Account exists in Supabase Auth but is not approved in public.user_profiles yet.'
    });
  }

  const secure = isHttpsRequest(req);
  const maxAge = Math.min(Number(authData.expires_in) || 3600, 86400);
  const cookie = serializeCookie('raven_access_token', accessToken, { maxAge, secure });

  return sendJson(res, 200, {
    ok: true,
    user: {
      id: userId,
      email: profile.email || email,
      displayName: profile.display_name,
      role: profile.role,
      approved: profile.approved
    }
  }, {
    'Set-Cookie': cookie
  });
}
