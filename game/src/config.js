// Sunda Strait Courier — static configuration: canvas, routes, palettes,
// the five volcanic islands, the 12-ring mail route and the home runway.
//
// World units are metres. x grows east, y grows north, z is altitude.
// Heading 0 is north, 90 is east, measured clockwise like a compass.

export const VIEW = {
  width: 1280,
  height: 720,
  focal: 640,          // projection focal length in pixels
  horizonBase: 330,    // screen y of the horizon at level pitch
  near: 24,            // closest projected distance
  far: 15000,          // terrain mesh reach
};

export const PLANE = {
  cruiseSpeed: 66,     // m/s, about 128 knots
  stallSpeed: 27,      // m/s, about 52 knots
  maxSpeed: 118,
  minSpeed: 12,
  maxThrottle: 1,
  boostThrust: 26,     // extra m/s^2 while Space is held
  turnRate: 0.62,      // rad/s at full bank, scaled by speed
  pitchRate: 0.85,     // rad/s of pitch input
  maxPitch: 0.62,      // rad, about 36 degrees
  maxRoll: 1.05,       // rad, about 60 degrees of bank
  fuelCapacity: 100,   // percent units
  fuelBurn: 0.55,      // percent per second at full throttle
  startAltitude: 540,
};

// The five named islands of the strait. `peak` is summit altitude in
// metres, `radius` the coastline radius, `volcano` islands get a crater
// with a lava glow and an ash cone.
export const ISLANDS = [
  { name: 'Anak Rakata',   x: 0,     y: 2600,  radius: 2600, peak: 880, volcano: true,  seed: 11 },
  { name: 'Pulau Sertung', x: -4200, y: 6200,  radius: 1900, peak: 520, volcano: false, seed: 23 },
  { name: 'Pulau Panaitan',x: 5200,  y: 6000,  radius: 2100, peak: 610, volcano: true,  seed: 37 },
  { name: 'Pulau Sebesi',  x: -3400, y: -1500, radius: 1500, peak: 380, volcano: false, seed: 41 },
  { name: 'Pulau Legundi', x: 4200,  y: -1200, radius: 1700, peak: 440, volcano: false, seed: 53 },
];

// Distant silhouettes beyond the playable strait, drawn as parallax
// ridgelines so the horizon is never empty.
export const FAR_RIDGES = [
  { azimuth: -0.9, height: 150, seed: 3 },
  { azimuth: -0.35, height: 210, seed: 5 },
  { azimuth: 0.25, height: 170, seed: 7 },
  { azimuth: 0.85, height: 240, seed: 9 },
  { azimuth: 1.5, height: 140, seed: 13 },
  { azimuth: 2.4, height: 190, seed: 17 },
  { azimuth: -2.2, height: 160, seed: 19 },
  { azimuth: -1.6, height: 120, seed: 29 },
];

// The 12 mail rings, in order. The route leaves the south anchorage,
// swings west around Anak Rakata, crosses the crater, runs east to
// Pulau Legundi and comes home along the south coast to the runway.
export const RINGS = [
  { x: 600,   y: -3800, z: 500,  label: 'South Anchorage' },
  { x: -900,  y: -3000, z: 540,  label: 'Sebesi Channel' },
  { x: -2400, y: -1900, z: 600,  label: 'West Strait' },
  { x: -3100, y: -600,  z: 650,  label: 'Rakata West' },
  { x: -2176, y: 378,   z: 740,  label: 'Lighthouse Point' },
  { x: -900,  y: 1500,  z: 860,  label: 'Terrace Slope' },
  { x: 200,   y: 2750,  z: 1020, label: 'Crater Rim' },
  { x: 1600,  y: 3600,  z: 880,  label: 'Ash Ridge' },
  { x: 3300,  y: 3000,  z: 760,  label: 'East Strait' },
  { x: 4300,  y: 1400,  z: 680,  label: 'Legundi North' },
  { x: 2600,  y: 200,   z: 600,  label: 'South Coast' },
  { x: 400,   y: 500,   z: 560,  label: 'Final Gate' },
];

export const RING_RADIUS = 112;

// Home strip on the south coast of Anak Rakata. Heading is the runway
// direction; approaches normally land toward 260 degrees (westbound).
export const RUNWAY = {
  name: 'Rakata Strip 26',
  x: -500,
  y: 350,
  heading: 80 * Math.PI / 180,
  length: 1050,
  width: 62,
  elevation: 16,
};

export const LIGHTHOUSE = { x: -1838, y: 762, height: 58 };

// Three routes share the same ring course but change light, weather,
// wind, time budget and scoring pressure.
export const ROUTES = [
  {
    id: 'dawn',
    name: 'Dawn Patrol',
    tagline: 'First light, calm air',
    timeLimit: 420,
    wind: 3,
    stormCells: 1,
    rain: 0,
    scoreScale: 1,
    sunAzimuth: 0.72,      // radians clockwise from north: east
    sunElevation: 0.10,
    palette: {
      skyTop: '#2e4d82', skyMid: '#7d9fc4', skyLow: '#f4b183',
      horizon: '#f7c08d', fog: [244, 183, 138],
      oceanNear: '#1c5a74', oceanFar: '#7fa8bd',
      sun: '#ffd9a0', sunCore: '#fff3d6',
      ambient: 0.92, warmth: 0.35, night: 0,
      cloudLit: '#ffe3c2', cloudShade: '#8d9db8',
    },
  },
  {
    id: 'golden',
    name: 'Golden Hour',
    tagline: 'Sunset over the crater',
    timeLimit: 390,
    wind: 5,
    stormCells: 2,
    rain: 0,
    scoreScale: 1.25,
    sunAzimuth: -0.18,     // west-northwest
    sunElevation: 0.07,
    palette: {
      skyTop: '#27396b', skyMid: '#6d72a8', skyLow: '#ff9a4d',
      horizon: '#ffb066', fog: [250, 166, 96],
      oceanNear: '#17506b', oceanFar: '#6f87a0',
      sun: '#ffb347', sunCore: '#ffe9b8',
      ambient: 0.88, warmth: 0.55, night: 0,
      cloudLit: '#ffc98f', cloudShade: '#6d6a94',
    },
  },
  {
    id: 'storm',
    name: 'Storm Night',
    tagline: 'Lightning, rain, lit strip',
    timeLimit: 450,
    wind: 11,
    stormCells: 4,
    rain: 1,
    scoreScale: 1.6,
    sunAzimuth: 0.7,       // the moon, east of north
    sunElevation: 0.34,
    palette: {
      skyTop: '#04081a', skyMid: '#0d1d38', skyLow: '#274b63',
      horizon: '#31536b', fog: [38, 66, 92],
      oceanNear: '#0a2438', oceanFar: '#1d4258',
      sun: '#dfe9f5', sunCore: '#ffffff',
      ambient: 0.42, warmth: 0.05, night: 1,
      cloudLit: '#5d7d99', cloudShade: '#16283e',
    },
  },
];

export const CONTROLS = [
  ['Arrows / WASD', 'pitch and roll'],
  ['Shift / Ctrl or R / F', 'throttle up / down'],
  ['Mouse (hold)', 'steer toward pointer'],
  ['Space', 'boost (burns fuel)'],
  ['C', 'chase / cockpit view'],
  ['G', 'landing gear'],
  ['P', 'pause'],
  ['M', 'mute'],
  ['Enter', 'start / restart'],
  ['1 · 2 · 3', 'choose route'],
];

export const SCORE = {
  ring: 1000,
  ringCenterBonus: 500,   // scaled by how centred the pass was
  mailPod: 350,
  comboStep: 0.25,        // +25% per chained ring inside the window
  comboWindow: 26,        // seconds to keep a combo alive
  landing: 2500,
  smoothLanding: 1200,
  timeBonusPerSecond: 12,
};
