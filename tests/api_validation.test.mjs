import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateTelemetryPayload,
  validateCommandRequest,
  validateCommandAck,
  validateSavedLocation,
  validateSavedRoute
} from '../api/_lib/validate.js';
import {
  createMeterRectangle,
  computePolygonMetrics,
  generateCoveragePath,
  chunkWaypointsForFirmware
} from '../public/js/coverage.js';

test('validateTelemetryPayload accepts firmware JSON with null DHT11 and -1 ultrasonic', () => {
  const sample = {
    temperature: null,
    humidity: null,
    gas_raw: 820,
    gas_voltage: 0.99,
    gas_percent: 20,
    soil_raw: 2100,
    soil_percent: 52,
    front_cm: -1,
    rear_cm: 65,
    gps: { valid: false, lat: 0, lng: 0, satellites: 2, speed_kmph: 0, altitude_m: 0 },
    robot: {
      motion: 'S',
      obstacle_front: false,
      obstacle_rear: false,
      obstacle_state: 'CLEAR',
      uptime_s: 42,
      wifi_rssi: -61
    },
    nav: { state: 'idle', active: false, mission_done: false, wp_total: 0, wp_index: 0, wp_reached: 0, heading: null }
  };
  const res = validateTelemetryPayload(sample);
  assert.equal(res.ok, true);
  assert.equal(res.normalized.temperature, null);
  assert.equal(res.normalized.front_cm, -1);
  assert.equal(res.normalized.gps_valid, false);
  assert.equal(res.normalized.obstacle_state, 'CLEAR');
});

test('validateCommandRequest enforces 20-waypoint route cap and valid coordinates', () => {
  const tooMany = Array.from({ length: 21 }, (_, i) => ({ lat: 17.44 + i * 0.001, lng: 78.39 }));
  const badRes = validateCommandRequest({ command_type: 'route', payload: { pts: tooMany } });
  assert.equal(badRes.ok, false);

  const goodPts = [{ lat: 17.4412, lng: 78.391 }, { lat: 17.442, lng: 78.392 }];
  const goodRes = validateCommandRequest({ command_type: 'route', payload: { pts: goodPts, home: true, auto_start: false } });
  assert.equal(goodRes.ok, true);
  assert.equal(goodRes.payload.pts.length, 2);
  assert.equal(goodRes.payload.home, true);
  assert.equal(goodRes.payload.auto_start, false);
});

test('validateCommandRequest prioritizes stop over move and accepts start/pause/resume', () => {
  const stop = validateCommandRequest({ command_type: 'stop', payload: { emergency: true } });
  const move = validateCommandRequest({ command_type: 'move', payload: { dir: 'F' } });
  const pause = validateCommandRequest({ command_type: 'pause', payload: {} });
  const resume = validateCommandRequest({ command_type: 'resume', payload: {} });
  const start = validateCommandRequest({ command_type: 'start', payload: {} });
  assert.equal(stop.ok, true);
  assert.equal(move.ok, true);
  assert.equal(pause.ok, true);
  assert.equal(resume.ok, true);
  assert.equal(start.ok, true);
  assert.ok(stop.priority > move.priority);
});

test('validateCommandRequest rejects zero GPS coordinate on goto', () => {
  const res = validateCommandRequest({ command_type: 'goto', payload: { lat: 0, lng: 0 } });
  assert.equal(res.ok, false);
});

test('validateCommandAck validates UUID and status', () => {
  const bad = validateCommandAck({ command_id: 'not-a-uuid', status: 'completed' });
  assert.equal(bad.ok, false);

  const good = validateCommandAck({
    command_id: '550e8400-e29b-41d4-a716-446655440000',
    status: 'completed',
    robot_motion: 'S',
    nav_state: 'paused'
  });
  assert.equal(good.ok, true);
});

test('validateSavedLocation and validateSavedRoute validate payloads cleanly', () => {
  const badLoc = validateSavedLocation({ name: 'Zero', lat: 0, lng: 0 });
  assert.equal(badLoc.ok, false);
  const okLoc = validateSavedLocation({ name: 'Agricultural Field', lat: 17.4412, lng: 78.391, description: 'Soil plot' });
  assert.equal(okLoc.ok, true);

  const okRoute = validateSavedRoute({
    name: 'Field Loop',
    waypoints: [{ lat: 17.4412, lng: 78.391, label: 'Plot A' }],
    return_home: true
  });
  assert.equal(okRoute.ok, true);
  assert.equal(okRoute.data.waypoints[0].order, 1);
});

test('coverage planner builds 100-500m rectangle and fits ESP32 20-waypoint route cap', () => {
  const rect200x300 = createMeterRectangle(17.4412, 78.391, 200, 300);
  assert.equal(rect200x300.length, 4);
  const metrics = computePolygonMetrics(rect200x300);
  assert.ok(metrics.areaSqM > 59000 && metrics.areaSqM < 61000);
  assert.ok(metrics.widthM >= 198 && metrics.widthM <= 202);
  assert.ok(metrics.lengthM >= 298 && metrics.lengthM <= 302);

  const singleMission = generateCoveragePath(rect200x300, {
    orientation: 'ew',
    spacingM: 15,
    autoFitMaxWaypoints: true,
    maxWaypointsPerMission: 20
  });
  assert.equal(singleMission.autoFitted, true);
  assert.ok(singleMission.totalWaypoints <= 20);
  assert.equal(singleMission.sectors.length, 1);

  const rect500 = createMeterRectangle(17.4412, 78.391, 500, 500);
  const multiSector = generateCoveragePath(rect500, {
    orientation: 'ns',
    spacingM: 25,
    autoFitMaxWaypoints: false,
    maxWaypointsPerMission: 20
  });
  assert.equal(multiSector.autoFitted, false);
  assert.equal(multiSector.laneCount, 20);
  assert.equal(multiSector.sectors.length, 2);
  assert.equal(multiSector.sectors[0].length, 20);
  assert.equal(chunkWaypointsForFirmware(multiSector.waypoints, 20).length, 2);
});
