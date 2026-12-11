import { sendJson, methodNotAllowed, serializeCookie, isHttpsRequest } from '../_lib/http.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
  const secure = isHttpsRequest(req);
  const cookie = serializeCookie('raven_access_token', '', { maxAge: 0, secure });
  return sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookie });
}
