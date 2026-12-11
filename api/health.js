import { sendJson, methodNotAllowed } from './_lib/http.js';
import { getCloudEnv } from './_lib/supabase.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') return methodNotAllowed(res, ['GET']);
  const env = getCloudEnv();
  return sendJson(res, 200, {
    ok: true,
    service: 'RAVEN Cloud API',
    cloudConfigured: env.supabaseReady,
    deviceConfigured: env.deviceReady,
    statusText: env.supabaseReady ? 'CLOUD BACKEND READY' : 'CLOUD BACKEND NOT CONFIGURED',
    timestamp: new Date().toISOString()
  });
}
