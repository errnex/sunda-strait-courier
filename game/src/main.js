// Sunda Strait Courier — game state machine and main loop.
//
// Modes: title (autopilot orbit behind the menu), playing, paused,
// won, lost, and shot (deterministic frozen presets for screenshots,
// selected with ?shot=1..4&seed=7). All flight, scoring and hazard
// logic is wired here; rendering lives in render.js and hud.js.

import { ROUTES, RINGS, RUNWAY, SCORE, CONTROLS } from './config.js';
import { buildWorld, stepWorld, clamp } from './world.js';
import {
  createAircraft, stepAircraft, checkRingPass, ringScore,
  landingScore, navTo, knots,
} from './aircraft.js';
import { renderScene } from './render.js';
import { drawHud, hudPanel, hudText, formatTime } from './hud.js';
import { Input } from './input.js';
import { FlightAudio } from './audio.js';

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const params = new URLSearchParams(location.search);
const seed = Number(params.get('seed') ?? 7) || 7;
const shotParam = params.get('shot');

const input = new Input(canvas);
const audio = new FlightAudio();
input.onFirstGesture = () => audio.ensure();

const state = {
  mode: 'title',
  routeIndex: 1,
  route: ROUTES[1],
  world: null,
  plane: createAircraft(),
  view: 'chase',
  t: 0,
  score: 0,
  ringsPassed: 0,
  landingPhase: false,
  combo: 0,
  comboTimer: 0,
  timeLeft: ROUTES[1].timeLimit,
  podsCollected: 0,
  popups: [],
  lightning: 0,
  inStorm: false,
  inBirds: false,
  muted: false,
  endReason: '',
  bestScore: 0,
  titleAngle: -2.25,
  routeCards: [],
};
try {
  state.bestScore = Number(localStorage.getItem('sunda-best') ?? 0) || 0;
} catch { state.bestScore = 0; }

function setRoute(index) {
  state.routeIndex = clamp(index, 0, ROUTES.length - 1);
  state.route = ROUTES[state.routeIndex];
  state.world = buildWorld(seed, state.route);
  state.timeLeft = state.route.timeLimit;
}

/** Reset everything for a fresh run on the selected route. */
function startRun() {
  setRoute(state.routeIndex);
  state.plane = createAircraft();
  state.view = 'chase';
  state.score = 0;
  state.ringsPassed = 0;
  state.landingPhase = false;
  state.combo = 0;
  state.comboTimer = 0;
  state.podsCollected = 0;
  state.popups = [];
  state.endReason = '';
  state.mode = 'playing';
  pushPopup(`${state.route.name} — ring 1 ahead`, '#ffc440');
}

function pushPopup(text, colour = '#eaf4fc') {
  state.popups.push({ text, colour, age: 0 });
  if (state.popups.length > 3) state.popups.shift();
}

function endRun(won, reason) {
  state.mode = won ? 'won' : 'lost';
  state.endReason = reason;
  if (won) {
    state.score += Math.round(state.timeLeft * SCORE.timeBonusPerSecond);
  }
  if (state.score > state.bestScore) {
    state.bestScore = state.score;
    try { localStorage.setItem('sunda-best', String(state.bestScore)); } catch { /* private mode */ }
  }
  audio.fanfare(won);
}

/** Lightning envelope: sharp double-flash every few seconds at night. */
function lightningAt(t, route) {
  if (!route.rain) return 0;
  const phase = t % 6.7;
  if (phase < 0.09) return 1;
  if (phase < 0.17) return 0.25;
  if (phase < 0.3) return 0.85;
  if (phase < 0.55) return Math.max(0, 0.5 - (phase - 0.3) * 2);
  return 0;
}

// --- per-mode updates -------------------------------------------------------------

function updateTitle(dt) {
  state.t += dt;
  state.titleAngle += dt * 0.021;
  const a = state.titleAngle;
  const plane = state.plane;
  plane.x = Math.cos(a) * 3450;
  plane.y = 2600 + Math.sin(a) * 3450;
  plane.z = 800 + Math.sin(state.t * 0.24) * 60;
  plane.heading = Math.atan2(-Math.sin(a), Math.cos(a));
  plane.roll = 0.3;
  plane.pitch = 0.02;
  plane.speed = 66;
  plane.throttle = 0.7;
  plane.propPhase += dt * 42;
  plane.wind = { x: 2, y: 1, gust: 0.4 };
  state.lightning = lightningAt(state.t, state.route);
  stepWorld(state.world, dt, plane.wind);
}

function updatePlaying(dt) {
  const plane = state.plane;
  const prev = { x: plane.x, y: plane.y, z: plane.z };
  const controls = input.controls();
  state.t += dt;
  state.timeLeft -= dt;

  const events = stepAircraft(plane, controls, state.route, state.world, state.t, dt);
  stepWorld(state.world, dt, plane.wind ?? { x: 0, y: 0 });
  state.inStorm = events.includes('storm');
  state.inBirds = events.includes('birds');
  if (plane.stalled) audio.warningBeep(state.t);
  if (events.includes('fuel-empty')) pushPopup('Fuel empty — glide to the strip', '#ff5147');

  // Combo decay.
  if (state.comboTimer > 0) {
    state.comboTimer -= dt;
    if (state.comboTimer <= 0) state.combo = 0;
  }

  // Ring pass.
  if (!state.landingPhase && state.ringsPassed < RINGS.length) {
    const ring = RINGS[state.ringsPassed];
    const result = checkRingPass(plane, prev, ring);
    if (result.passed) {
      const points = ringScore(result.centred, state.combo, state.route);
      state.score += points;
      state.ringsPassed += 1;
      state.combo += 1;
      state.comboTimer = SCORE.comboWindow;
      audio.ringChime(state.combo);
      const quality = result.centred > 0.72 ? 'DEAD CENTRE' : result.centred > 0.4 ? 'Clean pass' : 'Threaded it';
      pushPopup(`${quality} +${points.toLocaleString('en-US')}`, '#ffc440');
      if (state.ringsPassed >= RINGS.length) {
        state.landingPhase = true;
        pushPopup('All rings — land on Rakata Strip 26', '#53d769');
      }
    } else if (result.missed) {
      state.combo = 0;
      state.comboTimer = 0;
      pushPopup('Missed the ring — circle back', '#ff9a8a');
    }
  }

  // Mail pods.
  for (const pod of state.world.pods) {
    if (pod.taken) continue;
    const d = Math.hypot(plane.x - pod.x, plane.y - pod.y, plane.z - pod.z);
    if (d < 88) {
      pod.taken = true;
      state.podsCollected += 1;
      const points = Math.round(SCORE.mailPod * state.route.scoreScale);
      state.score += points;
      audio.podPickup();
      pushPopup(`Mail pod +${points}`, '#6ee7ff');
    }
  }

  // Touchdown, crashes and the clock.
  if (events.includes('touchdown')) {
    audio.clunk(1);
    if (state.landingPhase) {
      const landing = landingScore(plane.speed, plane.vspeed, state.route);
      state.score += landing.points;
      const verdict = landing.smooth > 0.72 ? 'Greased it on'
        : landing.smooth > 0.4 ? 'Firm arrival' : 'Any landing you walk away from';
      endRun(true, `${verdict} at ${Math.round(knots(plane.speed))} knots. `
        + `Landing bonus +${landing.points.toLocaleString('en-US')}.`);
      return;
    }
    pushPopup('Touchdown — throttle up to take off again', '#eaf4fc');
  }
  if (events.includes('belly')) {
    pushPopup('Belly scrape — gear down with G', '#ff5147');
    audio.clunk(0.7);
  }
  if (events.includes('terrain')) {
    endRun(false, 'You flew into the island. The mail is scattered over the terraces.');
    return;
  }
  if (events.includes('water')) {
    endRun(false, 'You ditched in the strait. The fishing boats will fish you out.');
    return;
  }
  if (plane.hull <= 0) {
    endRun(false, 'The airframe gave up — storm and bird damage took their toll.');
    return;
  }
  if (state.timeLeft <= 0) {
    endRun(false, 'Out of daylight. The route closes and the mail waits until tomorrow.');
    return;
  }

  // Lightning and thunder.
  const before = state.lightning;
  state.lightning = lightningAt(state.t, state.route);
  if (state.lightning > 0.8 && before <= 0.8) audio.thunder();

  for (const pop of state.popups) pop.age += dt;
  state.popups = state.popups.filter((p) => p.age < 1.9);

  audio.update(plane.throttle, plane.speed, plane.boosting, true);
}

function handleActions() {
  for (const action of input.takeActions()) {
    if (action.type === 'mute') {
      state.muted = audio.toggleMute();
      continue;
    }
    if (action.type.startsWith('route')) {
      const index = Number(action.type.slice(5));
      if (state.mode === 'title' || state.mode === 'won' || state.mode === 'lost') {
        setRoute(index);
        if (state.mode !== 'title') startRun();
      }
      continue;
    }
    if (action.type === 'click') {
      if (state.mode === 'title') {
        for (const card of state.routeCards) {
          if (action.x >= card.x && action.x <= card.x + card.w
            && action.y >= card.y && action.y <= card.y + card.h) {
            setRoute(card.index);
          }
        }
      }
      continue;
    }
    if (action.type === 'start') {
      if (state.mode === 'title' || state.mode === 'won' || state.mode === 'lost') {
        startRun();
      } else if (state.mode === 'paused') {
        state.mode = 'playing';
      }
      continue;
    }
    if (action.type === 'pause') {
      if (state.mode === 'playing') state.mode = 'paused';
      else if (state.mode === 'paused') state.mode = 'playing';
      continue;
    }
    if (state.mode !== 'playing') continue;
    if (action.type === 'view') {
      state.view = state.view === 'chase' ? 'cockpit' : 'chase';
    }
    if (action.type === 'gear') {
      state.plane.gearDown = !state.plane.gearDown;
      audio.clunk(0.45);
      pushPopup(state.plane.gearDown ? 'Gear down' : 'Gear up', '#eaf4fc');
    }
  }
}

// --- overlays ------------------------------------------------------------------------

function drawTitle(ctx) {
  // Legibility scrim on the left, scene stays alive on the right.
  const scrim = ctx.createLinearGradient(0, 0, 900, 0);
  scrim.addColorStop(0, 'rgba(6,12,24,0.78)');
  scrim.addColorStop(0.72, 'rgba(6,12,24,0.45)');
  scrim.addColorStop(1, 'rgba(6,12,24,0)');
  ctx.fillStyle = scrim;
  ctx.fillRect(0, 0, 900, 720);

  hudText(ctx, 'SUNDA STRAIT', 56, 92, 64, '#ffffff', 'left', 900);
  hudText(ctx, 'COURIER', 56, 152, 64, '#ffc440', 'left', 900);
  hudText(ctx, '12 rings · 5 volcanic islands · one lit runway', 58, 196, 19, '#cfe6f5', 'left', 700);
  hudText(ctx, 'Thread the mail rings, grab the pods, dodge the storm cells,', 58, 228, 16, '#9fc3dd', 'left', 600);
  hudText(ctx, 'then put her down on Rakata Strip 26 before the light goes.', 58, 252, 16, '#9fc3dd', 'left', 600);

  // Route cards.
  state.routeCards = [];
  ROUTES.forEach((route, i) => {
    const x = 56 + i * 252, y = 292, w = 236, h = 118;
    state.routeCards.push({ x, y, w, h, index: i });
    const selected = i === state.routeIndex;
    ctx.fillStyle = selected ? 'rgba(255,196,64,0.2)' : 'rgba(8,16,30,0.66)';
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 14);
    ctx.fill();
    ctx.strokeStyle = selected ? '#ffc440' : 'rgba(140,200,235,0.5)';
    ctx.lineWidth = selected ? 3 : 1.4;
    ctx.stroke();
    hudText(ctx, `${i + 1}`, x + 22, y + 30, 22, selected ? '#ffc440' : '#9fc3dd', 'left', 900);
    hudText(ctx, route.name, x + 52, y + 30, 21, '#ffffff', 'left', 900);
    hudText(ctx, route.tagline, x + 18, y + 62, 13.5, '#cfe6f5', 'left', 600);
    hudText(ctx, `${formatTime(route.timeLimit)} · score x${route.scoreScale} · wind ${route.wind} m/s`,
      x + 18, y + 92, 13, '#9fc3dd', 'left', 700);
  });

  // Controls, two columns.
  hudText(ctx, 'CONTROLS', 58, 452, 13, '#ffc440', 'left', 900);
  CONTROLS.forEach(([key, what], i) => {
    const col = i % 2, row = Math.floor(i / 2);
    const x = 58 + col * 392, y = 482 + row * 27;
    hudText(ctx, key, x, y, 14.5, '#ffffff', 'left', 800);
    hudText(ctx, what, x + 196, y, 14.5, '#9fc3dd', 'left', 600);
  });

  const pulse = 0.72 + 0.28 * Math.sin(state.t * 3.4);
  ctx.globalAlpha = pulse;
  hudText(ctx, 'PRESS ENTER TO FLY', 58, 648, 26, '#53d769', 'left', 900);
  ctx.globalAlpha = 1;
  if (state.bestScore > 0) {
    hudText(ctx, `Best score ${state.bestScore.toLocaleString('en-US')}`,
      1224, 684, 16, '#cfe6f5', 'right', 800);
  }
}

function drawEnd(ctx, won) {
  ctx.fillStyle = 'rgba(6,12,24,0.55)';
  ctx.fillRect(0, 0, 1280, 720);
  hudPanel(ctx, 340, 150, 600, 420, 20);
  hudText(ctx, won ? 'MAIL DELIVERED' : 'ROUTE LOST', 640, 216, 46,
    won ? '#53d769' : '#ff5147', 'center', 900);
  hudText(ctx, state.route.name, 640, 258, 19, '#ffc440', 'center', 800);
  // Wrap the reason over two lines by hand.
  const words = state.endReason.split(' ');
  const lines = [''];
  for (const word of words) {
    if ((lines[lines.length - 1] + ' ' + word).length > 52) lines.push(word);
    else lines[lines.length - 1] += (lines[lines.length - 1] ? ' ' : '') + word;
  }
  lines.slice(0, 3).forEach((line, i) => {
    hudText(ctx, line, 640, 298 + i * 26, 17, '#eaf4fc', 'center', 600);
  });
  const stats = [
    ['Score', state.score.toLocaleString('en-US')],
    ['Rings', `${state.ringsPassed} / 12`],
    ['Mail pods', `${state.podsCollected} / ${state.world.pods.length}`],
    ['Time left', formatTime(state.timeLeft)],
    ['Best', state.bestScore.toLocaleString('en-US')],
  ];
  stats.forEach(([label, value], i) => {
    const y = 396 + i * 32;
    hudText(ctx, label, 470, y, 17, '#9fc3dd', 'left', 700);
    hudText(ctx, value, 810, y, 19, '#ffffff', 'right', 900);
  });
  hudText(ctx, 'ENTER — fly again · 1/2/3 — change route', 640, 606, 17, '#53d769', 'center', 800);
}

function drawPaused(ctx) {
  ctx.fillStyle = 'rgba(6,12,24,0.5)';
  ctx.fillRect(0, 0, 1280, 720);
  hudPanel(ctx, 440, 268, 400, 184, 18);
  hudText(ctx, 'PAUSED', 640, 326, 40, '#ffffff', 'center', 900);
  hudText(ctx, 'P or Enter to resume', 640, 376, 18, '#cfe6f5', 'center', 700);
  hudText(ctx, `${state.route.name} · rings ${state.ringsPassed}/12 · ${formatTime(state.timeLeft)} left`,
    640, 410, 15, '#9fc3dd', 'center', 700);
}

// --- screenshot presets -----------------------------------------------------------------

/**
 * Deterministic mid-game moments for the entry screenshots. Each one
 * is a real playable state — route, ring progress, score, fuel and
 * weather all match what the HUD claims — frozen for the camera.
 */
function applyShot(n) {
  const deg = Math.PI / 180;
  const presets = {
    1: { // Golden Hour chase, banking toward ring 5 over the coast
      route: 1, view: 'chase', t: 8.4, rings: 4, score: 12480,
      combo: 2, comboTimer: 18, timeLeft: 222,
      plane: { x: -2600, y: -300, z: 680, heading: 32 * deg, pitch: 0.02,
        roll: -0.24, speed: 68, throttle: 0.78, fuel: 64, gearDown: false, hull: 96 },
    },
    2: { // Dawn Patrol cockpit, climbing toward the crater ring
      route: 0, view: 'cockpit', t: 5.2, rings: 6, score: 18950,
      combo: 3, comboTimer: 21, timeLeft: 176,
      plane: { x: -700, y: 1600, z: 950, heading: 20 * deg, pitch: 0.045,
        roll: 0.18, speed: 62, throttle: 0.68, fuel: 58, gearDown: false, hull: 100 },
    },
    3: { // Storm Night, lightning over the island, final ring ahead
      route: 2, view: 'chase', t: 20.16, rings: 11, score: 34210,
      combo: 1, comboTimer: 14, timeLeft: 94,
      plane: { x: 1500, y: 420, z: 600, heading: 268 * deg, pitch: -0.01,
        roll: 0.16, speed: 64, throttle: 0.82, fuel: 41, gearDown: false, hull: 88 },
    },
    4: { // Dawn final approach, gear down, PAPI and threshold ahead
      route: 0, view: 'chase', t: 11.3, rings: 12, score: 41860,
      combo: 0, comboTimer: 0, timeLeft: 61,
      plane: { x: 500, y: 700, z: 125, heading: 252 * deg, pitch: -0.055,
        roll: 0.03, speed: 40, throttle: 0.34, fuel: 38, gearDown: true, hull: 100 },
    },
  };
  const preset = presets[n] ?? presets[1];
  setRoute(preset.route);
  state.mode = 'shot';
  state.view = preset.view;
  state.t = preset.t;
  state.ringsPassed = preset.rings;
  state.landingPhase = preset.rings >= RINGS.length;
  state.score = preset.score;
  state.combo = preset.combo;
  state.comboTimer = preset.comboTimer;
  state.timeLeft = preset.timeLeft;
  state.plane = Object.assign(createAircraft(), preset.plane);
  state.plane.vspeed = Math.sin(preset.plane.pitch) * preset.plane.speed;
  state.plane.propPhase = 1.1;
  state.plane.wind = { x: -3.2, y: -2.1, gust: 0.55 };
  state.podsCollected = state.world.pods.filter((p) => p.ringIndex < preset.rings).length;
  for (const pod of state.world.pods) {
    if (pod.ringIndex < preset.rings) pod.taken = true;
  }
  state.lightning = lightningAt(state.t, state.route);
  state.popups = [];
}

// --- boot and loop ------------------------------------------------------------------------

if (shotParam) {
  applyShot(Number(shotParam));
} else {
  setRoute(1);
  updateTitle(0);
}
window.__sunda = state;

let last = performance.now();
function frame(now) {
  const dt = clamp((now - last) / 1000, 0, 0.05);
  last = now;
  handleActions();
  if (state.mode === 'title') updateTitle(dt);
  else if (state.mode === 'playing') updatePlaying(dt);
  else if (state.mode === 'paused') audio.update(0, 0, false, false);

  renderScene(ctx, state);
  if (state.mode === 'title') {
    drawTitle(ctx);
  } else {
    drawHud(ctx, state);
    if (state.mode === 'paused') drawPaused(ctx);
    if (state.mode === 'won') drawEnd(ctx, true);
    if (state.mode === 'lost') drawEnd(ctx, false);
  }
  window.__shotReady = true;
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
