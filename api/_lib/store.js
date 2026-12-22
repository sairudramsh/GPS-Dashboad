import crypto from 'node:crypto';
import { supabaseRest } from './supabase.js';

function isMissingTableError(err) {
  const msg = String(err?.message || '').toLowerCase();
  const code = String(err?.details?.code || '');
  return err?.statusCode === 404 || code === 'PGRST205' || code === '42P01' || msg.includes('could not find the table') || msg.includes('does not exist');
}

async function getUserPrefs(userId) {
  const rows = await supabaseRest('user_profiles', {
    query: `id=eq.${encodeURIComponent(userId)}&select=preferences&limit=1`
  });
  return (Array.isArray(rows) && rows[0]?.preferences && typeof rows[0].preferences === 'object')
    ? rows[0].preferences
    : {};
}

async function saveUserPrefs(userId, nextPrefs) {
  await supabaseRest('user_profiles', {
    method: 'PATCH',
    query: `id=eq.${encodeURIComponent(userId)}`,
    prefer: 'return=minimal',
    body: { preferences: nextPrefs, updated_at: new Date().toISOString() }
  });
}

// ---------- Saved Locations ----------
export async function listLocations(deviceId, userId) {
  try {
    const rows = await supabaseRest('saved_locations', {
      query: `device_id=eq.${encodeURIComponent(deviceId)}&order=created_at.desc&limit=200`
    });
    return { items: Array.isArray(rows) ? rows : [], storage: 'saved_locations' };
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
    const prefs = await getUserPrefs(userId);
    const items = Array.isArray(prefs.saved_locations) ? prefs.saved_locations : [];
    return { items: items.filter((x) => !x.device_id || x.device_id === deviceId), storage: 'user_profiles.preferences' };
  }
}

export async function createLocation(deviceId, user, loc) {
  const nowIso = new Date().toISOString();
  const row = {
    id: loc.id || crypto.randomUUID(),
    device_id: deviceId,
    name: loc.name,
    description: loc.description || '',
    lat: loc.lat,
    lng: loc.lng,
    env_snapshot: loc.env_snapshot || null,
    created_by: user.id,
    created_by_email: user.email,
    created_at: nowIso,
    updated_at: nowIso
  };
  try {
    const res = await supabaseRest('saved_locations', {
      method: 'POST',
      prefer: 'return=representation',
      body: [row]
    });
    return { item: Array.isArray(res) ? res[0] : row, storage: 'saved_locations' };
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
    const prefs = await getUserPrefs(user.id);
    const list = Array.isArray(prefs.saved_locations) ? prefs.saved_locations : [];
    list.unshift(row);
    await saveUserPrefs(user.id, { ...prefs, saved_locations: list.slice(0, 200) });
    return { item: row, storage: 'user_profiles.preferences' };
  }
}

export async function updateLocation(deviceId, user, id, patch) {
  const nowIso = new Date().toISOString();
  try {
    const res = await supabaseRest('saved_locations', {
      method: 'PATCH',
      query: `id=eq.${encodeURIComponent(id)}&device_id=eq.${encodeURIComponent(deviceId)}`,
      prefer: 'return=representation',
      body: { ...patch, updated_at: nowIso }
    });
    if (!Array.isArray(res) || res.length === 0) return { found: false };
    return { found: true, item: res[0], storage: 'saved_locations' };
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
    const prefs = await getUserPrefs(user.id);
    const list = Array.isArray(prefs.saved_locations) ? prefs.saved_locations : [];
    const idx = list.findIndex((x) => x.id === id);
    if (idx === -1) return { found: false };
    list[idx] = { ...list[idx], ...patch, updated_at: nowIso };
    await saveUserPrefs(user.id, { ...prefs, saved_locations: list });
    return { found: true, item: list[idx], storage: 'user_profiles.preferences' };
  }
}

export async function deleteLocation(deviceId, user, id) {
  try {
    const res = await supabaseRest('saved_locations', {
      method: 'DELETE',
      query: `id=eq.${encodeURIComponent(id)}&device_id=eq.${encodeURIComponent(deviceId)}`,
      prefer: 'return=representation'
    });
    return { deleted: Array.isArray(res) && res.length > 0, storage: 'saved_locations' };
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
    const prefs = await getUserPrefs(user.id);
    const list = Array.isArray(prefs.saved_locations) ? prefs.saved_locations : [];
    const next = list.filter((x) => x.id !== id);
    if (next.length === list.length) return { deleted: false };
    await saveUserPrefs(user.id, { ...prefs, saved_locations: next });
    return { deleted: true, storage: 'user_profiles.preferences' };
  }
}

// ---------- Saved Routes ----------
export async function listRoutes(deviceId, userId) {
  try {
    const rows = await supabaseRest('saved_routes', {
      query: `device_id=eq.${encodeURIComponent(deviceId)}&order=updated_at.desc&limit=100`
    });
    return { items: Array.isArray(rows) ? rows : [], storage: 'saved_routes' };
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
    const prefs = await getUserPrefs(userId);
    const items = Array.isArray(prefs.saved_routes) ? prefs.saved_routes : [];
    return { items: items.filter((x) => !x.device_id || x.device_id === deviceId), storage: 'user_profiles.preferences' };
  }
}

export async function createRoute(deviceId, user, route) {
  const nowIso = new Date().toISOString();
  const row = {
    id: route.id || crypto.randomUUID(),
    device_id: deviceId,
    name: route.name,
    waypoints: route.waypoints,
    return_home: Boolean(route.return_home),
    route_status: route.route_status || 'route_saved',
    created_by: user.id,
    created_by_email: user.email,
    created_at: nowIso,
    updated_at: nowIso
  };
  try {
    const res = await supabaseRest('saved_routes', {
      method: 'POST',
      prefer: 'return=representation',
      body: [row]
    });
    return { item: Array.isArray(res) ? res[0] : row, storage: 'saved_routes' };
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
    const prefs = await getUserPrefs(user.id);
    const list = Array.isArray(prefs.saved_routes) ? prefs.saved_routes : [];
    list.unshift(row);
    await saveUserPrefs(user.id, { ...prefs, saved_routes: list.slice(0, 100) });
    return { item: row, storage: 'user_profiles.preferences' };
  }
}

export async function updateRoute(deviceId, user, id, patch) {
  const nowIso = new Date().toISOString();
  try {
    const res = await supabaseRest('saved_routes', {
      method: 'PATCH',
      query: `id=eq.${encodeURIComponent(id)}&device_id=eq.${encodeURIComponent(deviceId)}`,
      prefer: 'return=representation',
      body: { ...patch, updated_at: nowIso }
    });
    if (!Array.isArray(res) || res.length === 0) return { found: false };
    return { found: true, item: res[0], storage: 'saved_routes' };
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
    const prefs = await getUserPrefs(user.id);
    const list = Array.isArray(prefs.saved_routes) ? prefs.saved_routes : [];
    const idx = list.findIndex((x) => x.id === id);
    if (idx === -1) return { found: false };
    list[idx] = { ...list[idx], ...patch, updated_at: nowIso };
    await saveUserPrefs(user.id, { ...prefs, saved_routes: list });
    return { found: true, item: list[idx], storage: 'user_profiles.preferences' };
  }
}

export async function deleteRoute(deviceId, user, id) {
  try {
    const res = await supabaseRest('saved_routes', {
      method: 'DELETE',
      query: `id=eq.${encodeURIComponent(id)}&device_id=eq.${encodeURIComponent(deviceId)}`,
      prefer: 'return=representation'
    });
    return { deleted: Array.isArray(res) && res.length > 0, storage: 'saved_routes' };
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
    const prefs = await getUserPrefs(user.id);
    const list = Array.isArray(prefs.saved_routes) ? prefs.saved_routes : [];
    const next = list.filter((x) => x.id !== id);
    if (next.length === list.length) return { deleted: false };
    await saveUserPrefs(user.id, { ...prefs, saved_routes: next });
    return { deleted: true, storage: 'user_profiles.preferences' };
  }
}

// ---------- Acknowledge Obstacle Events ----------
export async function acknowledgeObstacleEvent(deviceId, user, eventId) {
  const rows = await supabaseRest('robot_events', {
    query: `id=eq.${encodeURIComponent(eventId)}&device_id=eq.${encodeURIComponent(deviceId)}&select=id,metadata&limit=1`
  });
  if (!Array.isArray(rows) || rows.length === 0) return { found: false };
  const meta = rows[0].metadata && typeof rows[0].metadata === 'object' ? rows[0].metadata : {};
  const nextMeta = {
    ...meta,
    acknowledged: true,
    acknowledged_at: new Date().toISOString(),
    acknowledged_by: user.email
  };
  await supabaseRest('robot_events', {
    method: 'PATCH',
    query: `id=eq.${encodeURIComponent(eventId)}&device_id=eq.${encodeURIComponent(deviceId)}`,
    prefer: 'return=minimal',
    body: { metadata: nextMeta }
  });
  return { found: true, metadata: nextMeta };
}
