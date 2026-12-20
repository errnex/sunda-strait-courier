// Sunda Strait Courier — world generation and terrain.
//
// Everything here is deterministic from a seed: the same seed always
// builds the same archipelago, villages, boats, clouds and bird flocks,
// which is what makes the screenshot presets reproducible.

import { ISLANDS, RINGS, RUNWAY, LIGHTHOUSE } from './config.js';

// --- deterministic random -------------------------------------------------

/** Mulberry32: tiny fast seeded PRNG, returns floats in [0, 1). */
export function makeRng(seed) {
  let a = seed >>> 0;
  return function rng() {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Hash a pair of integers to a stable float in [0, 1). */
export function hash2(ix, iy) {
  let h = Math.imul(ix | 0, 374761393) + Math.imul(iy | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth value noise over the plane, period `scale` metres. */
export function valueNoise(x, y, scale) {
  const gx = x / scale, gy = y / scale;
  const ix = Math.floor(gx), iy = Math.floor(gy);
  const fx = gx - ix, fy = gy - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy), b = hash2(ix + 1, iy);
  const c = hash2(ix, iy + 1), d = hash2(ix + 1, iy + 1);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

/** Ridged fractal noise: sharp crests, good for volcanic slopes. */
export function ridgeNoise(x, y, scale) {
  let sum = 0, amp = 0.55, s = scale, norm = 0;
  for (let octave = 0; octave < 3; octave++) {
    const n = 1 - Math.abs(2 * valueNoise(x, y, s) - 1);
    sum += n * n * amp;
    norm += amp;
    amp *= 0.5;
    s *= 0.45;
  }
  return sum / norm;
}

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (a, b, v) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Shortest signed angle from a to b, in radians. */
export function angleDelta(a, b) {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

// --- terrain ---------------------------------------------------------------

/**
 * Height of one island at a world point. A broad cone with ridged noise
 * carved into the flanks; volcanoes dip into a crater near the summit.
 * Returns metres above sea level, negative under water.
 */
export function islandHeight(island, x, y) {
  const dx = x - island.x, dy = y - island.y;
  const dist = Math.hypot(dx, dy);
  const t = dist / island.radius;
  if (t > 1.35) return -60;
  // Coastline wobble so islands are not perfect circles.
  const angle = Math.atan2(dy, dx);
  const wobble = 1 + 0.16 * Math.sin(angle * 3 + island.seed)
    + 0.10 * Math.sin(angle * 5 - island.seed * 2)
    + 0.14 * (valueNoise(x + island.seed * 91, y - island.seed * 57, 1500) - 0.5);
  const tt = t / wobble;
  if (tt >= 1) {
    // Shallow shelf falling away under the sea.
    return -8 - (tt - 1) * 220;
  }
  const cone = Math.pow(1 - tt, 1.35);
  const ridges = ridgeNoise(x + island.seed * 131, y + island.seed * 71, 1150);
  let h = island.peak * cone * (0.72 + 0.5 * ridges);
  // Terraced lower slopes: gentle steps the renderer bands by colour.
  if (h > 30 && h < island.peak * 0.55) {
    const step = 26;
    h = lerp(h, Math.round(h / step) * step, 0.35);
  }
  if (island.volcano) {
    const craterR = island.radius * 0.13;
    if (dist < craterR) {
      const dip = 1 - dist / craterR;
      h -= island.peak * 0.30 * dip * dip;
    }
  }
  return h;
}

/** Distance from a point to the runway centreline segment. */
export function runwayDistance(x, y) {
  const fx = Math.sin(RUNWAY.heading), fy = Math.cos(RUNWAY.heading);
  const rx = x - RUNWAY.x, ry = y - RUNWAY.y;
  const along = clamp(rx * fx + ry * fy, -RUNWAY.length / 2, RUNWAY.length / 2);
  const px = RUNWAY.x + fx * along, py = RUNWAY.y + fy * along;
  return { dist: Math.hypot(x - px, y - py), along, lateral: rx * fy - ry * fx };
}

/** Full terrain height: highest island wins, runway apron is flattened. */
export function terrainHeight(x, y) {
  let h = -40;
  for (const island of ISLANDS) {
    const ih = islandHeight(island, x, y);
    if (ih > h) h = ih;
  }
  // Flatten a generous apron around the strip so landings are fair.
  const rd = runwayDistance(x, y);
  if (rd.dist < 420) {
    const blend = smoothstep(420, 130, rd.dist);
    h = lerp(h, RUNWAY.elevation, blend);
  }
  // Carve approach / departure corridors along the extended centreline
  // so the glidepath never flies into the island's shoulder.
  const fx = Math.sin(RUNWAY.heading), fy = Math.cos(RUNWAY.heading);
  const relX = x - RUNWAY.x, relY = y - RUNWAY.y;
  const along = relX * fx + relY * fy;
  const lateral = Math.abs(relX * fy - relY * fx);
  if (Math.abs(along) < 1250 && lateral < 400) {
    const beyond = Math.max(0, Math.abs(along) - RUNWAY.length / 2);
    const cap = RUNWAY.elevation + beyond * 0.055;
    if (h > cap) {
      h = lerp(h, cap, smoothstep(400, 110, lateral));
    }
  }
  return h;
}

/** Which island (if any) a point belongs to, for labels and villages. */
export function islandAt(x, y) {
  let best = null, bestH = 4;
  for (const island of ISLANDS) {
    const h = islandHeight(island, x, y);
    if (h > bestH) { bestH = h; best = island; }
  }
  return best;
}

/** Slope estimate via finite differences, 0 flat .. ~1 cliff. */
export function terrainSlope(x, y) {
  const e = 60;
  const dx = terrainHeight(x + e, y) - terrainHeight(x - e, y);
  const dy = terrainHeight(x, y + e) - terrainHeight(x, y - e);
  return clamp(Math.hypot(dx, dy) / (2 * e), 0, 1.4);
}

// --- placed scenery --------------------------------------------------------

function scatterOnIsland(rng, island, count, minH, maxH) {
  const out = [];
  let guard = 0;
  while (out.length < count && guard++ < count * 40) {
    const angle = rng() * Math.PI * 2;
    const dist = island.radius * (0.25 + rng() * 0.72);
    const x = island.x + Math.cos(angle) * dist;
    const y = island.y + Math.sin(angle) * dist;
    const h = terrainHeight(x, y);
    if (h >= minH && h <= maxH) out.push({ x, y, z: h });
  }
  return out;
}

/**
 * Build the whole placed world for a route: villages of lit houses,
 * fishing boats with wakes, cloud banks, bird flocks, storm cells and
 * the floating mail pods that hang beside some rings.
 */
export function buildWorld(seed, route) {
  const rng = makeRng(seed * 7919 + 17);

  // Villages cluster on low coastal ground of every island.
  const houses = [];
  for (const island of ISLANDS) {
    const centres = scatterOnIsland(rng, island, 4, 6, 130);
    for (const c of centres) {
      const n = 14 + Math.floor(rng() * 22);
      for (let i = 0; i < n; i++) {
        const x = c.x + (rng() - 0.5) * 420;
        const y = c.y + (rng() - 0.5) * 420;
        const z = terrainHeight(x, y);
        if (z < 3 || z > 190) continue;
        houses.push({
          x, y, z,
          size: 8 + rng() * 7,
          hue: rng(),
          lit: rng() < 0.82,
          phase: rng() * Math.PI * 2,
        });
      }
    }
  }
  // A denser town around the home strip.
  for (let i = 0; i < 90; i++) {
    const x = RUNWAY.x + (rng() - 0.5) * 1700;
    const y = RUNWAY.y - 260 + (rng() - 0.5) * 700;
    const z = terrainHeight(x, y);
    if (z < 3 || z > 160) continue;
    if (runwayDistance(x, y).dist < 300) continue;
    houses.push({ x, y, z, size: 8 + rng() * 7, hue: rng(), lit: rng() < 0.9, phase: rng() * 6.28 });
  }

  // Named coastal villages so the shore always reads inhabited:
  // lighthouse point, the strip town and the south-coast anchorages.
  const villageSpots = [
    [-1750, 620], [-1150, 180], [-150, -60], [850, 60],
    [1750, 420], [-2350, 1250], [1250, 1150],
  ];
  for (const [vx, vy] of villageSpots) {
    for (let i = 0; i < 58; i++) {
      const x = vx + (rng() - 0.5) * 560;
      const y = vy + (rng() - 0.5) * 460;
      const z = terrainHeight(x, y);
      if (z < 3 || z > 170) continue;
      if (runwayDistance(x, y).dist < 300) continue;
      houses.push({
        x, y, z, size: 8 + rng() * 7, hue: rng(),
        lit: rng() < 0.9, phase: rng() * Math.PI * 2,
      });
    }
  }

  // Fishing boats drifting in the strait, each with a wake.
  const boats = [];
  let guard = 0;
  while (boats.length < 44 && guard++ < 800) {
    const x = (rng() - 0.5) * 13000;
    const y = -4200 + rng() * 11500;
    if (terrainHeight(x, y) > -4) continue;
    boats.push({
      x, y,
      heading: rng() * Math.PI * 2,
      speed: 3 + rng() * 5,
      size: 16 + rng() * 22,
      hue: rng(),
      phase: rng() * Math.PI * 2,
    });
  }

  // Cloud banks at cruising altitude, plus a high thin layer.
  const clouds = [];
  for (let i = 0; i < 58; i++) {
    clouds.push({
      x: (rng() - 0.5) * 16000,
      y: -5000 + rng() * 14000,
      z: 1080 + rng() * 720,
      radius: 230 + rng() * 430,
      puffs: 8 + Math.floor(rng() * 6),
      seed: Math.floor(rng() * 100000),
      drift: 2 + rng() * 4,
    });
  }
  for (let i = 0; i < 24; i++) {
    clouds.push({
      x: (rng() - 0.5) * 20000,
      y: -6000 + rng() * 17000,
      z: 2100 + rng() * 700,
      radius: 700 + rng() * 900,
      puffs: 6 + Math.floor(rng() * 5),
      seed: Math.floor(rng() * 100000),
      drift: 5 + rng() * 5,
    });
  }

  // Bird flocks: V formations wheeling over the coast.
  const flocks = [];
  for (let i = 0; i < 10; i++) {
    const island = ISLANDS[i % ISLANDS.length];
    flocks.push({
      cx: island.x + (rng() - 0.5) * island.radius * 1.5,
      cy: island.y + (rng() - 0.5) * island.radius * 1.5,
      z: 420 + rng() * 420,
      radius: 260 + rng() * 420,
      speed: 0.05 + rng() * 0.05,
      phase: rng() * Math.PI * 2,
      birds: 9 + Math.floor(rng() * 9),
      dir: rng() < 0.5 ? 1 : -1,
    });
  }

  // Storm cells: dark rain columns to avoid. Night route gets more.
  const stormSpots = [
    { x: 3600, y: 4300 }, { x: -4800, y: 3400 },
    { x: -900, y: 1600 }, { x: 900, y: 5200 },
  ];
  const storms = stormSpots.slice(0, route.stormCells).map((s, i) => ({
    x: s.x, y: s.y, z: 1250, radius: 780 + i * 90,
    seed: 500 + i * 37, phase: rng() * Math.PI * 2,
  }));

  // Mail pods hang from small balloons beside alternate rings.
  const pods = [];
  RINGS.forEach((ring, i) => {
    if (i % 2 === 1) return;
    const side = i % 4 === 0 ? 1 : -1;
    pods.push({
      x: ring.x + side * 210,
      y: ring.y - 60,
      z: ring.z - 40,
      taken: false,
      phase: rng() * Math.PI * 2,
      ringIndex: i,
    });
  });

  // Palm / pine trees on the low slopes, drawn as dark cones up close.
  const trees = [];
  for (const island of ISLANDS) {
    const spots = scatterOnIsland(rng, island, 230, 8, island.peak * 0.62);
    for (const s of spots) {
      trees.push({ x: s.x, y: s.y, z: s.z, size: 13 + rng() * 15, hue: rng() });
    }
  }

  return { houses, boats, clouds, flocks, storms, pods, trees, lighthouse: LIGHTHOUSE };
}

/** Advance the living scenery (boats, clouds, flocks) by dt seconds. */
export function stepWorld(world, dt, wind) {
  for (const boat of world.boats) {
    boat.x += Math.sin(boat.heading) * boat.speed * dt;
    boat.y += Math.cos(boat.heading) * boat.speed * dt;
    if (Math.abs(boat.x) > 8000 || boat.y > 8500 || boat.y < -5600) {
      boat.heading += Math.PI;
    }
  }
  for (const cloud of world.clouds) {
    cloud.x += (wind.x * 0.6 + cloud.drift) * dt;
    cloud.y += wind.y * 0.6 * dt;
    if (cloud.x > 11000) cloud.x = -11000;
    if (cloud.x < -11000) cloud.x = 11000;
  }
}
