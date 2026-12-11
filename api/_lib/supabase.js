import crypto from 'node:crypto';

export function getCloudEnv() {
  const url = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const anonKey = (process.env.SUPABASE_ANON_KEY || '').trim();
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const deviceId = (process.env.DEVICE_ID || '').trim();
  const deviceToken = (process.env.DEVICE_TOKEN || '').trim();
  const adminSetupKey = (process.env.ADMIN_SETUP_KEY || '').trim();

  return {
    url,
    anonKey,
    serviceKey,
    deviceId,
    deviceToken,
    adminSetupKey,
    supabaseReady: Boolean(url && anonKey && serviceKey),
    deviceReady: Boolean(deviceId && deviceToken)
  };
}

export function isCloudConfigured() {
  return getCloudEnv().supabaseReady;
}

export function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

export async function supabaseRest(tablePath, {
  method = 'GET',
  query = '',
  body = undefined,
  useServiceRole = true,
  bearerToken = '',
  prefer = ''
} = {}) {
  const env = getCloudEnv();
  if (!env.supabaseReady) {
    const err = new Error('CLOUD BACKEND NOT CONFIGURED');
    err.statusCode = 503;
    err.code = 'CLOUD_NOT_CONFIGURED';
    throw err;
  }

  const key = useServiceRole ? env.serviceKey : env.anonKey;
  const authToken = bearerToken || key;
  const qs = query ? (query.startsWith('?') ? query : `?${query}`) : '';
  const target = `${env.url}/rest/v1/${tablePath}${qs}`;

  const headers = {
    apikey: key,
    Authorization: `Bearer ${authToken}`,
    Accept: 'application/json'
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (prefer) headers.Prefer = prefer;

  const res = await fetch(target, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });

  const text = await res.text();
  let parsed = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }

  if (!res.ok) {
    const err = new Error(parsed?.message || parsed?.error_description || parsed?.error || `Supabase REST error (${res.status})`);
    err.statusCode = res.status;
    err.details = parsed;
    throw err;
  }

  return parsed;
}

export async function supabaseAuth(authPath, {
  method = 'GET',
  body = undefined,
  useServiceRole = false,
  bearerToken = ''
} = {}) {
  const env = getCloudEnv();
  if (!env.supabaseReady) {
    const err = new Error('CLOUD BACKEND NOT CONFIGURED');
    err.statusCode = 503;
    err.code = 'CLOUD_NOT_CONFIGURED';
    throw err;
  }

  const key = useServiceRole ? env.serviceKey : env.anonKey;
  const authToken = bearerToken || key;
  const target = `${env.url}/auth/v1/${authPath.replace(/^\/+/, '')}`;

  const headers = {
    apikey: key,
    Authorization: `Bearer ${authToken}`,
    Accept: 'application/json'
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(target, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });

  const text = await res.text();
  let parsed = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }

  if (!res.ok) {
    const err = new Error(parsed?.msg || parsed?.error_description || parsed?.message || parsed?.error || `Supabase Auth error (${res.status})`);
    err.statusCode = res.status;
    err.details = parsed;
    throw err;
  }

  return parsed;
}

export async function ensurePrimaryDevice(deviceId, token) {
  const hash = sha256Hex(token);
  await supabaseRest('devices', {
    method: 'POST',
    query: 'on_conflict=device_id',
    prefer: 'resolution=merge-duplicates,return=minimal',
    body: [{
      device_id: deviceId,
      name: 'RAVEN ESP32 Rover',
      token_hash: hash,
      is_active: true,
      updated_at: new Date().toISOString()
    }]
  });
}
