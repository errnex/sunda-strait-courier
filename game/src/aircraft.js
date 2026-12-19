// Sunda Strait Courier — aircraft state and flight physics.
//
// A deliberately arcade model with honest instruments: throttle drives
// thrust against drag and gravity along the flight path, bank turns the
// heading, pitch trades speed for altitude, low speed stalls, wind and
// gusts push the airframe, and fuel is a real budget.

import { PLANE, RINGS, RING_RADIUS, RUNWAY, SCORE } from './config.js';
import { clamp, lerp, terrainHeight, runwayDistance, angleDelta } from './world.js';

/** Fresh aircraft on the south anchorage approach, ready to fly north. */
export function createAircraft() {
  return {
    x: 600, y: -5200, z: PLANE.startAltitude,
    heading: 0,            // radians clockwise from north
    pitch: 0,              // radians, positive nose-up
    roll: 0,               // radians, positive bank right
    speed: PLANE.cruiseSpeed,
    throttle: 0.72,
    fuel: PLANE.fuelCapacity,
    gearDown: false,
    hull: 100,
    vspeed: 0,             // m/s, derived each step
    stalled: false,
    boosting: false,
    onGround: false,
    propPhase: 0,
    shake: 0,              // turbulence / damage shake, decays
    exhaust: [],           // puffs trailing the engine
  };
}

/** Forward / right unit vectors for a heading. */
export function headingVectors(heading) {
  return {
    fx: Math.sin(heading), fy: Math.cos(heading),
    rx: Math.cos(heading), ry: -Math.sin(heading),
  };
}

/**
 * Wind for a route at time t: a steady vector plus layered gusts.
 * Returns {x, y, gust} in m/s; gust is 0..1 turbulence strength.
 */
export function windAt(route, t, x, y) {
  const baseAngle = 2.25; // prevailing wind out of the southwest
  const gust = 0.5 + 0.5 * Math.sin(t * 0.37 + x * 0.0004)
    * Math.sin(t * 0.23 - y * 0.0003 + 1.7);
  const strength = route.wind * (0.65 + 0.7 * gust);
  return {
    x: Math.sin(baseAngle) * strength,
    y: Math.cos(baseAngle) * strength,
    gust,
  };
}

/**
 * Advance the aircraft one step.
 * input: {pitch, roll, throttleDelta, boost} each roughly -1..1.
 * Returns a list of event strings ('stall', 'terrain', ...) for the
 * caller to turn into sound, score and messages.
 */
export function stepAircraft(plane, input, route, world, t, dt) {
  const events = [];
  const wind = windAt(route, t, plane.x, plane.y);

  // --- controls ---------------------------------------------------------
  plane.throttle = clamp(plane.throttle + input.throttleDelta * dt * 0.55, 0, 1);
  const targetRoll = input.roll * PLANE.maxRoll;
  plane.roll = lerp(plane.roll, targetRoll, 1 - Math.exp(-dt * 3.2));
  plane.pitch = clamp(
    plane.pitch + input.pitch * PLANE.pitchRate * dt,
    -PLANE.maxPitch, PLANE.maxPitch,
  );
  // No pitch input: the nose settles back toward level flight.
  if (Math.abs(input.pitch) < 0.05) {
    plane.pitch = lerp(plane.pitch, 0, 1 - Math.exp(-dt * 0.7));
  }

  // --- stall ------------------------------------------------------------
  plane.stalled = plane.speed < PLANE.stallSpeed && !plane.onGround;
  if (plane.stalled) {
    plane.pitch = lerp(plane.pitch, -0.34, 1 - Math.exp(-dt * 1.6));
    plane.roll += Math.sin(t * 7.3) * dt * 0.35;
    events.push('stall');
  }

  // --- thrust, drag, gravity along the flight path ----------------------
  const hasFuel = plane.fuel > 0;
  const thrust = hasFuel ? plane.throttle * 30 : 0;
  plane.boosting = Boolean(input.boost && hasFuel && plane.fuel > 0.5);
  const boost = plane.boosting ? PLANE.boostThrust : 0;
  const drag = 0.0042 * plane.speed * plane.speed
    + (plane.gearDown ? 2.6 : 0)
    + Math.abs(plane.roll) * 1.8;
  const gravityAlongPath = -9.81 * Math.sin(plane.pitch);
  plane.speed = clamp(
    plane.speed + (thrust + boost - drag + gravityAlongPath) * dt,
    PLANE.minSpeed, PLANE.maxSpeed,
  );

  // Fuel burn follows throttle, boost drinks it.
  if (hasFuel) {
    plane.fuel = Math.max(0, plane.fuel
      - PLANE.fuelBurn * (0.25 + plane.throttle) * dt
      - (plane.boosting ? 1.5 * dt : 0));
    if (plane.fuel === 0) events.push('fuel-empty');
  }

  // --- turn and climb -----------------------------------------------------
  const turnAuthority = clamp(plane.speed / PLANE.cruiseSpeed, 0.35, 1.25);
  plane.heading += Math.sin(plane.roll) * PLANE.turnRate * turnAuthority * dt;
  const climbRate = Math.sin(plane.pitch) * plane.speed
    - (plane.stalled ? 9 : 0)
    + (wind.gust - 0.5) * route.wind * 0.22;
  plane.vspeed = lerp(plane.vspeed, climbRate, 1 - Math.exp(-dt * 4));

  const { fx, fy } = headingVectors(plane.heading);
  const groundSpeedX = fx * Math.cos(plane.pitch) * plane.speed + wind.x;
  const groundSpeedY = fy * Math.cos(plane.pitch) * plane.speed + wind.y;
  plane.x += groundSpeedX * dt;
  plane.y += groundSpeedY * dt;
  plane.z += plane.vspeed * dt;
  plane.propPhase += dt * (14 + plane.throttle * 46 + (plane.boosting ? 22 : 0));
  plane.shake = Math.max(0, plane.shake - dt * 2.4);

  // Exhaust puffs, denser at high throttle.
  if (hasFuel && plane.throttle > 0.25 && Math.random() < dt * 26) {
    plane.exhaust.push({
      x: plane.x - fx * 9, y: plane.y - fy * 9, z: plane.z - 1,
      age: 0, size: 2.2 + plane.throttle * 2,
    });
  }
  for (const puff of plane.exhaust) { puff.age += dt; puff.z += dt * 2.5; }
  plane.exhaust = plane.exhaust.filter((p) => p.age < 1.6);

  // --- hazards ------------------------------------------------------------
  // Storm cells: turbulence, hull stress and a shove.
  for (const storm of world.storms) {
    const d = Math.hypot(plane.x - storm.x, plane.y - storm.y);
    if (d < storm.radius && plane.z < storm.z + 260) {
      const strength = 1 - d / storm.radius;
      plane.shake = Math.min(1, plane.shake + strength * dt * 3);
      plane.roll += Math.sin(t * 5.1 + storm.phase) * strength * dt * 0.9;
      plane.hull -= strength * dt * 4.5;
      events.push('storm');
    }
  }
  // Bird strikes near flock centres.
  for (const flock of world.flocks) {
    const a = flock.phase + t * flock.speed * flock.dir;
    const bx = flock.cx + Math.cos(a) * flock.radius;
    const by = flock.cy + Math.sin(a) * flock.radius;
    if (Math.hypot(plane.x - bx, plane.y - by) < 90
      && Math.abs(plane.z - flock.z) < 70) {
      plane.hull -= dt * 26;
      plane.shake = Math.min(1, plane.shake + dt * 4);
      events.push('birds');
    }
  }

  // --- ground -------------------------------------------------------------
  const ground = terrainHeight(plane.x, plane.y);
  const rd = runwayDistance(plane.x, plane.y);
  const overRunway = rd.dist < RUNWAY.width && Math.abs(rd.along) < RUNWAY.length / 2;
  if (plane.z <= Math.max(ground, 0) + 2.2) {
    if (overRunway && plane.gearDown && plane.speed < 58 && plane.vspeed > -7) {
      plane.z = RUNWAY.elevation + 2.2;
      plane.onGround = true;
      events.push('touchdown');
    } else if (overRunway && !plane.gearDown) {
      plane.hull -= dt * 60;
      plane.z = RUNWAY.elevation + 2.2;
      plane.shake = 1;
      events.push('belly');
    } else {
      events.push(ground > 2 ? 'terrain' : 'water');
      plane.hull = 0;
    }
  } else if (plane.z > ground + 30) {
    plane.onGround = false;
  }
  plane.z = Math.max(plane.z, 2);
  plane.hull = clamp(plane.hull, 0, 100);
  plane.wind = wind;
  return events;
}

/**
 * Check the next ring: the plane must cross the ring's plane within its
 * radius. Returns {passed, centred} where centred is 1 dead-centre.
 */
export function checkRingPass(plane, prev, ring) {
  // Ring faces the route direction: use the vector from the previous
  // ring (or the start) to this one as its normal.
  const idx = RINGS.indexOf(ring);
  const from = idx > 0 ? RINGS[idx - 1] : { x: 600, y: -5200 };
  let nx = ring.x - from.x, ny = ring.y - from.y;
  const len = Math.hypot(nx, ny) || 1;
  nx /= len; ny /= len;
  const sidePrev = (prev.x - ring.x) * nx + (prev.y - ring.y) * ny;
  const sideNow = (plane.x - ring.x) * nx + (plane.y - ring.y) * ny;
  if (sidePrev === 0 || Math.sign(sidePrev) === Math.sign(sideNow)) {
    return { passed: false, centred: 0 };
  }
  // Interpolate the crossing point and measure offset from ring centre.
  const f = Math.abs(sidePrev) / (Math.abs(sidePrev) + Math.abs(sideNow));
  const cx = lerp(prev.x, plane.x, f);
  const cy = lerp(prev.y, plane.y, f);
  const cz = lerp(prev.z, plane.z, f);
  const offset = Math.hypot(cx - ring.x, cy - ring.y, cz - ring.z);
  if (offset > RING_RADIUS) return { passed: false, centred: 0, missed: true };
  return { passed: true, centred: clamp(1 - offset / RING_RADIUS, 0, 1) };
}

/** Distance and bearing from the plane to a world point. */
export function navTo(plane, x, y, z) {
  const dx = x - plane.x, dy = y - plane.y;
  return {
    distance: Math.hypot(dx, dy, (z ?? plane.z) - plane.z),
    bearing: Math.atan2(dx, dy),
    relative: angleDelta(plane.heading, Math.atan2(dx, dy)),
  };
}

/** Score for a ring pass given centring and the current combo chain. */
export function ringScore(centred, combo, route) {
  const base = SCORE.ring + SCORE.ringCenterBonus * centred;
  return Math.round(base * (1 + SCORE.comboStep * combo) * route.scoreScale);
}

/** Landing quality from touchdown speed and sink rate. */
export function landingScore(speed, vspeed, route) {
  const smooth = clamp(1 - Math.abs(vspeed) / 6, 0, 1)
    * clamp(1 - Math.max(0, speed - 38) / 30, 0, 1);
  return {
    smooth,
    points: Math.round((SCORE.landing + SCORE.smoothLanding * smooth) * route.scoreScale),
  };
}

export const knots = (ms) => ms * 1.94384;
export const feet = (m) => m * 3.28084;
export const headingDegrees = (rad) => ((rad * 180 / Math.PI) % 360 + 360) % 360;
