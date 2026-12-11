import { sendJson, methodNotAllowed } from '../_lib/http.js';
import { authenticateUser } from '../_lib/auth.js';
import { getCloudEnv } from '../_lib/supabase.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') return methodNotAllowed(res, ['GET']);
  const env = getCloudEnv();
  if (!env.supabaseReady) {
    return sendJson(res, 200, {
      ok: true,
      cloudConfigured: false,
      authenticated: false,
      user: null,
      statusText: 'CLOUD BACKEND NOT CONFIGURED'
    });
  }

  const auth = await authenticateUser(req);
  if (!auth.ok) {
    return sendJson(res, 200, {
      ok: true,
      cloudConfigured: true,
      authenticated: false,
      user: null,
      reason: auth.status === 403 ? auth.error : null
    });
  }

  return sendJson(res, 200, {
    ok: true,
    cloudConfigured: true,
    authenticated: true,
    user: auth.user
  });
}
