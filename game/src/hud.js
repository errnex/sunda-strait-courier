// Sunda Strait Courier — heads-up display.
//
// Nine-plus lit instruments frame the scene so no corner is dead:
// airspeed tape (left), altitude tape (right), compass ribbon (top),
// score / rings / timer block (top-left), minimap (top-right),
// throttle + fuel + hull bars (bottom-left), wind and objective
// readouts (bottom-right), plus centre warnings and a target marker.

import { VIEW, ISLANDS, RINGS, RUNWAY } from './config.js';
import { clamp } from './world.js';
import { knots, feet, headingDegrees, navTo } from './aircraft.js';
import { makeCamera, project } from './render.js';

const W = VIEW.width, H = VIEW.height;
const PANEL = 'rgba(8,16,30,0.66)';
const PANEL_EDGE = 'rgba(140,200,235,0.55)';
const INK = '#eaf4fc';
const DIM = '#9fc3dd';
const GOLD = '#ffc440';
const GREEN = '#53d769';
const RED = '#ff5147';

function panel(ctx, x, y, w, h, r = 12) {
  ctx.fillStyle = PANEL;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
  ctx.strokeStyle = PANEL_EDGE;
  ctx.lineWidth = 1.4;
  ctx.stroke();
}

function text(ctx, str, x, y, size = 16, colour = INK, align = 'left', weight = 700) {
  ctx.fillStyle = colour;
  ctx.font = `${weight} ${size}px "Segoe UI", system-ui, sans-serif`;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.fillText(str, x, y);
}

export function formatTime(seconds) {
  const s = Math.max(0, Math.ceil(seconds));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** Vertical tape (airspeed / altitude) with a moving scale and readout. */
function drawTape(ctx, x, y, w, h, value, step, label, unit, colour, dangerBelow = null) {
  panel(ctx, x, y, w, h, 12);
  text(ctx, label, x + w / 2, y + 17, 12, DIM, 'center', 800);
  const midY = y + h / 2 + 8;
  const pxPerUnit = (h - 96) / (step * 6);
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x + 3, y + 30, w - 6, h - 62, 8);
  ctx.clip();
  const first = Math.floor((value - step * 3.4) / step) * step;
  for (let v = first; v < value + step * 3.6; v += step) {
    if (v < 0) continue;
    const ty = midY - (v - value) * pxPerUnit;
    const major = Math.round(v / step) % 2 === 0;
    ctx.strokeStyle = dangerBelow !== null && v < dangerBelow ? RED : 'rgba(200,226,245,0.8)';
    ctx.lineWidth = major ? 2.2 : 1.2;
    ctx.beginPath();
    ctx.moveTo(x + w - (major ? 26 : 17), ty);
    ctx.lineTo(x + w - 7, ty);
    ctx.stroke();
    if (major) {
      text(ctx, String(Math.round(v)), x + 9, ty, 14,
        dangerBelow !== null && v < dangerBelow ? RED : INK, 'left', 700);
    }
  }
  ctx.restore();
  // Centre readout box with pointer.
  ctx.fillStyle = 'rgba(6,12,24,0.92)';
  ctx.beginPath();
  ctx.roundRect(x + 6, midY - 19, w - 12, 38, 8);
  ctx.fill();
  ctx.strokeStyle = colour;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = colour;
  ctx.beginPath();
  ctx.moveTo(x + w - 2, midY - 8);
  ctx.lineTo(x + w + 9, midY);
  ctx.lineTo(x + w - 2, midY + 8);
  ctx.closePath(); ctx.fill();
  text(ctx, String(Math.round(value)), x + w / 2 - 4, midY - 4, 23, INK, 'center', 900);
  text(ctx, unit, x + w / 2 - 4, midY + 13, 10, DIM, 'center', 800);
}

/** Compass ribbon across the top with cardinal letters and a lubber line. */
function drawCompass(ctx, state) {
  const w = 520, x = W / 2 - w / 2, y = 14, h = 46;
  panel(ctx, x, y, w, h, 12);
  const hdg = headingDegrees(state.plane.heading);
  const pxPerDeg = w / 110;
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x + 4, y + 4, w - 8, h - 8, 9);
  ctx.clip();
  const cards = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' };
  for (let d = Math.floor((hdg - 58) / 5) * 5; d < hdg + 58; d += 5) {
    const norm = ((d % 360) + 360) % 360;
    const tx = W / 2 + (d - hdg) * pxPerDeg;
    const major = norm % 45 === 0;
    const mid = norm % 15 === 0;
    ctx.strokeStyle = major ? GOLD : 'rgba(200,226,245,0.75)';
    ctx.lineWidth = major ? 2.6 : 1.4;
    ctx.beginPath();
    ctx.moveTo(tx, y + h - 8);
    ctx.lineTo(tx, y + h - (major ? 22 : mid ? 16 : 11));
    ctx.stroke();
    if (major) text(ctx, cards[norm], tx, y + 16, 17, GOLD, 'center', 900);
    else if (norm % 30 === 0) text(ctx, String(norm / 10), tx, y + 15, 12, DIM, 'center', 700);
  }
  // Next-ring bearing bug on the ribbon.
  const target = state.landingPhase
    ? { x: RUNWAY.x, y: RUNWAY.y }
    : RINGS[state.ringsPassed];
  if (target) {
    const nav = navTo(state.plane, target.x, target.y);
    const relDeg = nav.relative * 180 / Math.PI;
    if (Math.abs(relDeg) < 55) {
      const bx = W / 2 + relDeg * pxPerDeg;
      ctx.fillStyle = GOLD;
      ctx.beginPath();
      ctx.moveTo(bx, y + h - 4);
      ctx.lineTo(bx - 8, y + h - 18);
      ctx.lineTo(bx + 8, y + h - 18);
      ctx.closePath(); ctx.fill();
    }
  }
  ctx.restore();
  // Lubber line and digital heading.
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(W / 2 - 8, y + 2);
  ctx.lineTo(W / 2 + 8, y + 2);
  ctx.lineTo(W / 2, y + 14);
  ctx.closePath(); ctx.fill();
  panel(ctx, W / 2 - 42, y + h + 5, 84, 30, 9);
  text(ctx, `${String(Math.round(hdg)).padStart(3, '0')}°`, W / 2, y + h + 21, 19, INK, 'center', 900);
}

/** Score, rings, timer, route and combo block, top-left. */
function drawScoreBlock(ctx, state) {
  panel(ctx, 16, 14, 252, 128, 14);
  text(ctx, state.route.name.toUpperCase(), 32, 36, 13, GOLD, 'left', 900);
  text(ctx, state.score.toLocaleString('en-US'), 32, 66, 34, INK, 'left', 900);
  text(ctx, 'SCORE', 196, 58, 11, DIM, 'left', 800);
  // Ring pips.
  for (let i = 0; i < 12; i++) {
    const px = 38 + i * 18.5, py = 96;
    ctx.beginPath();
    ctx.arc(px, py, 6.4, 0, Math.PI * 2);
    if (i < state.ringsPassed) {
      ctx.fillStyle = GREEN;
      ctx.fill();
    } else if (i === state.ringsPassed && !state.landingPhase) {
      ctx.fillStyle = GOLD;
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,196,64,0.55)';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(px, py, 9.5 + Math.sin(state.t * 4.2) * 1.6, 0, Math.PI * 2);
      ctx.stroke();
    } else {
      ctx.strokeStyle = 'rgba(160,205,235,0.75)';
      ctx.lineWidth = 1.8;
      ctx.stroke();
    }
  }
  text(ctx, `RINGS ${state.ringsPassed}/12`, 32, 124, 15, INK, 'left', 800);
  const timeColour = state.timeLeft < 45 ? RED : state.timeLeft < 90 ? GOLD : INK;
  text(ctx, formatTime(state.timeLeft), 252, 124, 19, timeColour, 'right', 900);
  if (state.combo > 0 && state.comboTimer > 0) {
    const frac = clamp(state.comboTimer / 26, 0, 1);
    panel(ctx, 16, 150, 252, 40, 11);
    text(ctx, `COMBO x${(1 + state.combo * 0.25).toFixed(2)}`, 32, 166, 16, GOLD, 'left', 900);
    ctx.fillStyle = 'rgba(255,196,64,0.3)';
    ctx.fillRect(32, 180, 220, 5);
    ctx.fillStyle = GOLD;
    ctx.fillRect(32, 180, 220 * frac, 5);
  }
}

/** Minimap: islands, ring course, runway, plane and heading wedge. */
function drawMinimap(ctx, state) {
  const size = 196, x = W - size - 16, y = 14;
  panel(ctx, x, y, size, size + 30, 14);
  text(ctx, 'SUNDA STRAIT', x + size / 2, y + 17, 12, DIM, 'center', 900);
  const mapX = x + 10, mapY = y + 30, mapS = size - 20;
  const worldToMap = (wx, wy) => [
    mapX + (wx + 7500) / 15000 * mapS,
    mapY + mapS - (wy + 5600) / 14200 * mapS,
  ];
  // Sea and graticule.
  ctx.fillStyle = 'rgba(16,52,84,0.85)';
  ctx.beginPath();
  ctx.roundRect(mapX, mapY, mapS, mapS, 9);
  ctx.fill();
  ctx.strokeStyle = 'rgba(140,200,235,0.16)';
  ctx.lineWidth = 1;
  for (let i = 1; i < 4; i++) {
    ctx.beginPath();
    ctx.moveTo(mapX + mapS * i / 4, mapY);
    ctx.lineTo(mapX + mapS * i / 4, mapY + mapS);
    ctx.moveTo(mapX, mapY + mapS * i / 4);
    ctx.lineTo(mapX + mapS, mapY + mapS * i / 4);
    ctx.stroke();
  }
  // Islands with seeded irregular coastlines, a shallow-water contour
  // ring, volcano marks and every island named.
  const coast = (island, scaleF) => {
    const [ix, iy] = worldToMap(island.x, island.y);
    const ir = island.radius / 15000 * mapS * scaleF;
    ctx.beginPath();
    for (let i = 0; i <= 36; i++) {
      const a = i / 36 * Math.PI * 2;
      const wobble = 0.82
        + 0.13 * Math.sin(a * 3 + island.seed)
        + 0.09 * Math.sin(a * 5 - island.seed * 1.7)
        + 0.05 * Math.sin(a * 9 + island.seed * 0.6);
      const px = ix + Math.cos(a) * ir * wobble;
      const py = iy + Math.sin(a) * ir * wobble * 0.92;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.closePath();
    return [ix, iy, ir];
  };
  for (const island of ISLANDS) {
    ctx.strokeStyle = 'rgba(110,200,230,0.35)';
    ctx.lineWidth = 1;
    coast(island, 1.22);
    ctx.stroke();
    const [ix, iy, ir] = coast(island, 1);
    const grad = ctx.createRadialGradient(ix, iy, 1, ix, iy, ir);
    grad.addColorStop(0, island.volcano ? '#9a7454' : '#55a05c');
    grad.addColorStop(0.62, 'rgba(62,130,78,0.92)');
    grad.addColorStop(0.88, 'rgba(196,178,116,0.9)');
    grad.addColorStop(1, 'rgba(196,178,116,0.55)');
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.strokeStyle = 'rgba(230,240,210,0.5)';
    ctx.stroke();
    if (island.volcano) {
      ctx.fillStyle = '#ff7a2f';
      ctx.beginPath(); ctx.arc(ix, iy, 3.6, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#ffd9a0';
      ctx.beginPath(); ctx.arc(ix, iy, 1.6, 0, Math.PI * 2); ctx.fill();
    }
  }
  for (const [label, wx, wy] of [
    ['RAKATA', 0, 2600], ['SERTUNG', -4200, 6200], ['PANAITAN', 5200, 6000],
    ['SEBESI', -3400, -1500], ['LEGUNDI', 4200, -1200],
  ]) {
    const [lx, ly] = worldToMap(wx, wy);
    text(ctx, label, lx, ly + 21, 8.5, 'rgba(207,232,216,0.92)', 'center', 800);
  }
  // Fishing fleet as pale dots, lighthouse as a gold star.
  ctx.fillStyle = 'rgba(220,240,250,0.75)';
  for (const boat of state.world.boats) {
    const [bx, by] = worldToMap(boat.x, boat.y);
    if (bx < mapX + 2 || bx > mapX + mapS - 2 || by < mapY + 2 || by > mapY + mapS - 2) continue;
    ctx.beginPath(); ctx.arc(bx, by, 1.3, 0, Math.PI * 2); ctx.fill();
  }
  const [lhx, lhy] = worldToMap(-1838, 762);
  ctx.fillStyle = GOLD;
  ctx.beginPath();
  ctx.moveTo(lhx, lhy - 5); ctx.lineTo(lhx + 1.8, lhy - 1.8); ctx.lineTo(lhx + 5, lhy);
  ctx.lineTo(lhx + 1.8, lhy + 1.8); ctx.lineTo(lhx, lhy + 5); ctx.lineTo(lhx - 1.8, lhy + 1.8);
  ctx.lineTo(lhx - 5, lhy); ctx.lineTo(lhx - 1.8, lhy - 1.8);
  ctx.closePath(); ctx.fill();
  // Ring course line and dots.
  ctx.strokeStyle = 'rgba(110,220,255,0.4)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  RINGS.forEach((ring, i) => {
    const [rx, ry] = worldToMap(ring.x, ring.y);
    if (i === 0) ctx.moveTo(rx, ry); else ctx.lineTo(rx, ry);
  });
  ctx.stroke();
  RINGS.forEach((ring, i) => {
    const [rx, ry] = worldToMap(ring.x, ring.y);
    ctx.beginPath();
    ctx.arc(rx, ry, i === state.ringsPassed ? 5 : 3.4, 0, Math.PI * 2);
    ctx.fillStyle = i < state.ringsPassed ? GREEN
      : i === state.ringsPassed ? GOLD : 'rgba(160,220,255,0.9)';
    ctx.fill();
  });
  // Runway tick.
  const [rwx, rwy] = worldToMap(RUNWAY.x, RUNWAY.y);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(rwx - 8, rwy + 1.5);
  ctx.lineTo(rwx + 8, rwy - 1.5);
  ctx.stroke();
  // Storm cells as purple smudges.
  for (const storm of state.world.storms) {
    const [sx, sy] = worldToMap(storm.x, storm.y);
    ctx.fillStyle = 'rgba(150,110,220,0.4)';
    ctx.beginPath(); ctx.arc(sx, sy, storm.radius / 15000 * mapS, 0, Math.PI * 2); ctx.fill();
  }
  // Plane wedge.
  const [px, py] = worldToMap(state.plane.x, state.plane.y);
  ctx.save();
  ctx.translate(px, py);
  ctx.rotate(state.plane.heading);
  ctx.fillStyle = 'rgba(255,255,255,0.22)';
  ctx.beginPath();
  ctx.moveTo(0, 0); ctx.lineTo(-13, -30); ctx.lineTo(13, -30);
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#12314e';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(0, -10); ctx.lineTo(6.5, 7); ctx.lineTo(0, 3.4); ctx.lineTo(-6.5, 7);
  ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.restore();
  // North arrow.
  text(ctx, 'N', x + size - 22, y + 44, 13, GOLD, 'center', 900);
  ctx.fillStyle = GOLD;
  ctx.beginPath();
  ctx.moveTo(x + size - 22, y + 52);
  ctx.lineTo(x + size - 27, y + 62);
  ctx.lineTo(x + size - 17, y + 62);
  ctx.closePath(); ctx.fill();
}

/** Throttle, fuel and hull bars with gear / boost lamps, bottom-left. */
function drawEngineBlock(ctx, state) {
  const plane = state.plane;
  const x = 16, y = H - 132, w = 252;
  panel(ctx, x, y, w, 116, 14);
  const bar = (label, frac, colour, valueText, row) => {
    const by = y + 24 + row * 30;
    text(ctx, label, x + 16, by, 12, DIM, 'left', 900);
    ctx.fillStyle = 'rgba(120,160,195,0.25)';
    ctx.beginPath();
    ctx.roundRect(x + 86, by - 8, 104, 16, 8);
    ctx.fill();
    ctx.fillStyle = colour;
    ctx.beginPath();
    ctx.roundRect(x + 86, by - 8, Math.max(8, 104 * clamp(frac, 0, 1)), 16, 8);
    ctx.fill();
    text(ctx, valueText, x + w - 14, by, 14, INK, 'right', 900);
  };
  bar('THR', plane.throttle, plane.boosting ? '#6ee7ff' : GOLD,
    `${Math.round(plane.throttle * 100)}%`, 0);
  bar('FUEL', plane.fuel / 100, plane.fuel < 16 ? RED : GREEN,
    `${Math.round(plane.fuel)}%`, 1);
  bar('HULL', plane.hull / 100, plane.hull < 35 ? RED : '#6ee7ff',
    `${Math.round(plane.hull)}%`, 2);
  // Gear and boost lamps.
  const lamp = (lx, label, on, colour) => {
    ctx.fillStyle = on ? colour : 'rgba(70,90,112,0.7)';
    ctx.beginPath(); ctx.arc(lx, y + 102, 7, 0, Math.PI * 2); ctx.fill();
    text(ctx, label, lx + 13, y + 103, 12, on ? INK : DIM, 'left', 800);
  };
  lamp(x + 24, plane.gearDown ? 'GEAR DOWN' : 'GEAR UP', plane.gearDown, GREEN);
  lamp(x + 142, 'BOOST', plane.boosting, '#6ee7ff');
}

/** Objective, wind and vertical-speed readout, bottom-right. */
function drawObjectiveBlock(ctx, state) {
  const plane = state.plane;
  const w = 300, x = W - w - 16, y = H - 132;
  panel(ctx, x, y, w, 116, 14);
  let objective, distText;
  if (state.landingPhase) {
    objective = 'LAND · RAKATA STRIP 26';
    const nav = navTo(plane, RUNWAY.x, RUNWAY.y, RUNWAY.elevation);
    distText = `${Math.round(nav.distance)} m · gear ${plane.gearDown ? 'DOWN' : 'UP — press G'}`;
  } else {
    const ring = RINGS[state.ringsPassed];
    objective = `RING ${state.ringsPassed + 1} · ${ring.label.toUpperCase()}`;
    const nav = navTo(plane, ring.x, ring.y, ring.z);
    distText = `${Math.round(nav.distance)} m · alt ${Math.round(feet(ring.z))} ft`;
  }
  text(ctx, 'OBJECTIVE', x + 16, y + 22, 11, DIM, 'left', 900);
  text(ctx, objective, x + 16, y + 46, objective.length > 20 ? 15.5 : 18, GOLD, 'left', 900);
  text(ctx, distText, x + 16, y + 72, 15, INK, 'left', 700);

  // Wind arrow and strength.
  const wind = plane.wind ?? { x: 0, y: 0, gust: 0 };
  const windSpeed = Math.hypot(wind.x, wind.y);
  const windFrom = Math.atan2(-wind.x, -wind.y);
  const wx = x + w - 44, wy = y + 44;
  ctx.strokeStyle = 'rgba(140,200,235,0.6)';
  ctx.lineWidth = 1.6;
  ctx.beginPath(); ctx.arc(wx, wy, 23, 0, Math.PI * 2); ctx.stroke();
  ctx.save();
  ctx.translate(wx, wy);
  ctx.rotate(windFrom - plane.heading);
  ctx.fillStyle = '#6ee7ff';
  ctx.beginPath();
  ctx.moveTo(0, -21); ctx.lineTo(6, 6); ctx.lineTo(0, 1); ctx.lineTo(-6, 6);
  ctx.closePath(); ctx.fill();
  ctx.restore();
  text(ctx, `WIND ${Math.round(knots(windSpeed))} kt`, wx, wy + 36, 11, DIM, 'center', 800);

  // Vertical speed chip.
  const vsFpm = Math.round(plane.vspeed * 196.85);
  const vsColour = vsFpm < -800 ? RED : vsFpm > 200 ? GREEN : INK;
  text(ctx, `VS ${vsFpm > 0 ? '+' : ''}${vsFpm} fpm`, x + 16, y + 98, 14, vsColour, 'left', 800);
  text(ctx, state.muted ? 'MUTED (M)' : state.view.toUpperCase() + ' VIEW (C)',
    x + w - 16, y + 98, 12, DIM, 'right', 800);
}

/** Centre warnings: stall, gear, storm, low fuel, combo popups. */
function drawWarnings(ctx, state) {
  const plane = state.plane;
  const warnings = [];
  if (plane.stalled) warnings.push(['STALL', RED]);
  if (state.inStorm) warnings.push(['STORM CELL', '#c9a6ff']);
  if (state.inBirds) warnings.push(['BIRD FLOCK', GOLD]);
  if (plane.fuel < 16 && plane.fuel > 0) warnings.push(['LOW FUEL', GOLD]);
  if (plane.fuel <= 0) warnings.push(['FUEL EMPTY — GLIDE', RED]);
  if (state.landingPhase && !plane.gearDown && plane.z < 320) {
    warnings.push(['GEAR UP', RED]);
  }
  warnings.slice(0, 2).forEach(([label, colour], i) => {
    const blink = 0.75 + 0.25 * Math.sin(state.t * 9);
    const y = 128 + i * 46;
    ctx.font = '900 26px "Segoe UI", system-ui, sans-serif';
    const tw = ctx.measureText(label).width;
    ctx.fillStyle = `rgba(30,8,10,${0.62 * blink})`;
    ctx.beginPath();
    ctx.roundRect(W / 2 - tw / 2 - 22, y - 21, tw + 44, 42, 11);
    ctx.fill();
    ctx.strokeStyle = colour;
    ctx.lineWidth = 2;
    ctx.stroke();
    text(ctx, label, W / 2, y + 1, 26, colour, 'center', 900);
  });

  // Floating score popups, rising and fading.
  for (const pop of state.popups) {
    ctx.globalAlpha = clamp(1 - pop.age / 1.9, 0, 1);
    text(ctx, pop.text, W / 2, 252 - pop.age * 44, 30, pop.colour, 'center', 900);
    ctx.globalAlpha = 1;
  }
}

/** Flight-path marker and off-screen target arrow. */
function drawTargetMarker(ctx, state) {
  // Velocity vector marker at screen centre, offset by pitch/roll feel.
  const cx = W / 2, cy = 330 + clamp(state.plane.pitch, -0.6, 0.6) * 90;
  ctx.strokeStyle = 'rgba(126,231,135,0.9)';
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.arc(cx, cy, 13, 0, Math.PI * 2);
  ctx.moveTo(cx - 30, cy); ctx.lineTo(cx - 15, cy);
  ctx.moveTo(cx + 15, cy); ctx.lineTo(cx + 30, cy);
  ctx.moveTo(cx, cy - 24); ctx.lineTo(cx, cy - 15);
  ctx.stroke();
  ctx.fillStyle = 'rgba(126,231,135,0.95)';
  ctx.beginPath(); ctx.arc(cx, cy, 2.6, 0, Math.PI * 2); ctx.fill();

  // Edge arrow toward the objective when it is off-screen.
  const target = state.landingPhase
    ? { x: RUNWAY.x, y: RUNWAY.y, z: RUNWAY.elevation }
    : RINGS[state.ringsPassed];
  if (!target) return;
  const cam = makeCamera(state.plane, state.view);
  const p = project(cam, target.x, target.y, target.z);
  const nav = navTo(state.plane, target.x, target.y, target.z);
  const offScreen = !p || p.x < 90 || p.x > W - 90 || p.y < 110 || p.y > H - 90;
  if (!offScreen) return;
  const angle = Math.atan2(
    clamp((p ? p.y : (nav.relative > 0 ? 200 : 200)) - cy, -260, 260),
    Math.sin(nav.relative) * 420,
  );
  const ax = cx + Math.cos(angle) * 330;
  const ay = clamp(cy + Math.sin(angle) * 230, 130, H - 170);
  ctx.save();
  ctx.translate(ax, ay);
  ctx.rotate(angle);
  ctx.fillStyle = GOLD;
  ctx.beginPath();
  ctx.moveTo(26, 0); ctx.lineTo(-14, -17); ctx.lineTo(-6, 0); ctx.lineTo(-14, 17);
  ctx.closePath(); ctx.fill();
  ctx.restore();
  text(ctx, `${Math.round(nav.distance)} m`, ax, ay + 34, 15, GOLD, 'center', 900);
}

/** The full HUD for one frame. */
export function drawHud(ctx, state) {
  const plane = state.plane;
  drawTape(ctx, 16, 206, 96, 330, knots(plane.speed), 10, 'AIRSPEED', 'KNOTS',
    plane.stalled ? RED : '#6ee7ff', knots(27));
  drawTape(ctx, W - 112, 262, 96, 274, feet(plane.z), 200, 'ALTITUDE', 'FEET', GOLD);
  drawCompass(ctx, state);
  drawScoreBlock(ctx, state);
  drawMinimap(ctx, state);
  // Cockpit gauges already show throttle/fuel; keep the corner clear.
  if (state.view !== 'cockpit') drawEngineBlock(ctx, state);
  drawObjectiveBlock(ctx, state);
  drawTargetMarker(ctx, state);
  drawWarnings(ctx, state);

  // Route tag under the compass heading box.
  text(ctx, state.route.tagline, W / 2, 112, 13, 'rgba(234,244,252,0.75)', 'center', 600);
}

export { panel as hudPanel, text as hudText };
