const METERS_PER_DEG_LAT = 111320;

export function metersPerDegLng(lat) {
  return METERS_PER_DEG_LAT * Math.max(0.1, Math.cos((Number(lat) * Math.PI) / 180));
}

export function isValidCoord(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) &&
    lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180 && !(lat === 0 && lng === 0);
}

/**
 * Great-circle distance in meters between two WGS-84 coordinates.
 */
export function haversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Create a meter-exact rectangular field polygon centered at (centerLat, centerLng).
 * widthM spans East-West, lengthM spans North-South.
 */
export function createMeterRectangle(centerLat, centerLng, widthM = 200, lengthM = 200) {
  const cLat = Number(centerLat);
  const cLng = Number(centerLng);
  const w = Math.max(10, Math.min(2000, Number(widthM) || 200));
  const l = Math.max(10, Math.min(2000, Number(lengthM) || 200));
  if (!isValidCoord(cLat, cLng)) {
    throw new Error('Center coordinate must be valid non-zero latitude and longitude.');
  }
  const halfLatDeg = (l / 2) / METERS_PER_DEG_LAT;
  const halfLngDeg = (w / 2) / metersPerDegLng(cLat);
  return [
    { lat: Number((cLat + halfLatDeg).toFixed(6)), lng: Number((cLng - halfLngDeg).toFixed(6)) }, // NW
    { lat: Number((cLat + halfLatDeg).toFixed(6)), lng: Number((cLng + halfLngDeg).toFixed(6)) }, // NE
    { lat: Number((cLat - halfLatDeg).toFixed(6)), lng: Number((cLng + halfLngDeg).toFixed(6)) }, // SE
    { lat: Number((cLat - halfLatDeg).toFixed(6)), lng: Number((cLng - halfLngDeg).toFixed(6)) }  // SW
  ];
}

function projectToLocalMeters(polygon) {
  const n = polygon.length;
  const lat0 = polygon.reduce((s, p) => s + Number(p.lat), 0) / n;
  const lng0 = polygon.reduce((s, p) => s + Number(p.lng), 0) / n;
  const mLng = metersPerDegLng(lat0);
  const pts = polygon.map((p) => ({
    x: (Number(p.lng) - lng0) * mLng,
    y: (Number(p.lat) - lat0) * METERS_PER_DEG_LAT
  }));
  return { lat0, lng0, mLng, pts };
}

function unprojectPoint(x, y, ref) {
  return {
    lat: Number((ref.lat0 + y / METERS_PER_DEG_LAT).toFixed(6)),
    lng: Number((ref.lng0 + x / ref.mLng).toFixed(6))
  };
}

/**
 * Compute area (m^2), bounding dimensions (m), and perimeter (m) of a polygon.
 */
export function computePolygonMetrics(polygon) {
  if (!Array.isArray(polygon) || polygon.length < 3) {
    return { areaSqM: 0, widthM: 0, lengthM: 0, perimeterM: 0 };
  }
  const ref = projectToLocalMeters(polygon);
  let shoelace = 0;
  let perimeter = 0;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < ref.pts.length; i++) {
    const a = ref.pts[i];
    const b = ref.pts[(i + 1) % ref.pts.length];
    shoelace += a.x * b.y - b.x * a.y;
    perimeter += Math.hypot(b.x - a.x, b.y - a.y);
    if (a.x < minX) minX = a.x;
    if (a.x > maxX) maxX = a.x;
    if (a.y < minY) minY = a.y;
    if (a.y > maxY) maxY = a.y;
  }
  return {
    areaSqM: Math.round(Math.abs(shoelace) / 2),
    widthM: Math.round(maxX - minX),
    lengthM: Math.round(maxY - minY),
    perimeterM: Math.round(perimeter)
  };
}

/**
 * Split a waypoint list into ESP32-compatible chunks of <= maxPerMission waypoints.
 */
export function chunkWaypointsForFirmware(waypoints, maxPerMission = 20) {
  const cap = Math.max(2, Math.min(20, Number(maxPerMission) || 20));
  const sectors = [];
  for (let i = 0; i < waypoints.length; i += cap) {
    sectors.push(waypoints.slice(i, i + cap));
  }
  return sectors;
}

function scanlineXIntersections(pts, y) {
  const xs = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    if ((a.y <= y && b.y > y) || (b.y <= y && a.y > y)) {
      const t = (y - a.y) / (b.y - a.y);
      xs.push(a.x + t * (b.x - a.x));
    }
  }
  xs.sort((u, v) => u - v);
  return xs;
}

/**
 * Generate a serpentine (boustrophedon) lawn-mower coverage path inside a field polygon.
 * Supports orientation ('ew' | 'ns'), swath spacing in meters, and optional auto-fit to <= 20 waypoints
 * so the whole field runs in a single ESP32 /route mission (or multi-sector chunks when autoFit is false).
 */
export function generateCoveragePath(polygon, {
  orientation = 'ew',
  spacingM = 25,
  autoFitMaxWaypoints = true,
  maxWaypointsPerMission = 20
} = {}) {
  if (!Array.isArray(polygon) || polygon.length < 3) {
    throw new Error('Select a field area with at least 3 corner points first.');
  }

  const metrics = computePolygonMetrics(polygon);
  const ref = projectToLocalMeters(polygon);
  const vertical = orientation === 'ns';
  // Transform coordinates uniformly so North-South sweep reuses the East-West scanline pass
  const workPts = vertical ? ref.pts.map((p) => ({ x: p.y, y: p.x })) : ref.pts;

  let minY = Infinity, maxY = -Infinity;
  for (const p of workPts) {
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const spanY = Math.max(1, maxY - minY);
  const requestedSpacing = Math.max(5, Math.min(250, Number(spacingM) || 25));
  const maxLanesSingleMission = Math.max(1, Math.floor(maxWaypointsPerMission / 2));

  let laneCount = Math.max(2, Math.round(spanY / requestedSpacing));
  let effectiveSpacingM = spanY / laneCount;
  let autoFitted = false;

  if (autoFitMaxWaypoints && laneCount > maxLanesSingleMission) {
    laneCount = maxLanesSingleMission;
    effectiveSpacingM = spanY / laneCount;
    autoFitted = true;
  }

  const allWaypoints = [];
  for (let lane = 0; lane < laneCount; lane++) {
    const y = minY + ((lane + 0.5) * spanY) / laneCount;
    const xs = scanlineXIntersections(workPts, y);
    if (xs.length < 2) continue;

    const x0 = xs[0];
    const x1 = xs[xs.length - 1];
    const inset = Math.min(1.5, Math.max(0, (x1 - x0) * 0.04));
    const startX = x0 + inset;
    const endX = x1 - inset;
    const pair = lane % 2 === 0
      ? [{ x: startX, y }, { x: endX, y }]
      : [{ x: endX, y }, { x: startX, y }];

    for (const pt of pair) {
      const localX = vertical ? pt.y : pt.x;
      const localY = vertical ? pt.x : pt.y;
      const geo = unprojectPoint(localX, localY, ref);
      allWaypoints.push({
        lat: geo.lat,
        lng: geo.lng,
        label: `Sweep R${lane + 1}${allWaypoints.length % 2 === 0 ? 'A' : 'B'}`,
        location_id: null
      });
    }
  }

  if (allWaypoints.length < 2) {
    throw new Error('Could not generate valid sweep lines inside the selected polygon.');
  }

  let totalPathMeters = 0;
  for (let i = 1; i < allWaypoints.length; i++) {
    totalPathMeters += haversineMeters(
      allWaypoints[i - 1].lat,
      allWaypoints[i - 1].lng,
      allWaypoints[i].lat,
      allWaypoints[i].lng
    );
  }

  const sectors = chunkWaypointsForFirmware(allWaypoints, maxWaypointsPerMission);
  return {
    metrics,
    laneCount,
    effectiveSpacingM: Number(effectiveSpacingM.toFixed(1)),
    autoFitted,
    totalWaypoints: allWaypoints.length,
    totalPathMeters: Math.round(totalPathMeters),
    waypoints: allWaypoints,
    sectors
  };
}
