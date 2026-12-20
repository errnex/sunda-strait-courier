// Sunda Strait Courier — canvas renderer.
//
// A pseudo-3D projector over a real heightfield: the terrain is a mesh
// sampled in camera space each frame and painted far-to-near with
// height-banded colours (sand, terraces, forest, ash, lava), then every
// placed object — villages, boats, lighthouse, rings, birds, storm
// cells, clouds — is projected and drawn in depth order. The aircraft
// itself is a detailed vector sprite in chase view; cockpit view swaps
// it for a lit six-gauge instrument panel.

import { VIEW, RINGS, RING_RADIUS, RUNWAY, FAR_RIDGES, ISLANDS } from './config.js';
import {
  clamp, lerp, hash2, terrainHeight, angleDelta, makeRng,
} from './world.js';
import { headingVectors, knots, feet, headingDegrees } from './aircraft.js';

const W = VIEW.width, H = VIEW.height;
const CX = W / 2, CY = H / 2;

// --- colour helpers ---------------------------------------------------------

export function hexRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function mixRgb(a, b, t) {
  return [
    Math.round(lerp(a[0], b[0], t)),
    Math.round(lerp(a[1], b[1], t)),
    Math.round(lerp(a[2], b[2], t)),
  ];
}

export const rgbCss = (c, alpha = 1) =>
  `rgba(${c[0]},${c[1]},${c[2]},${alpha})`;

/** Multiply a colour's brightness, optionally warming it toward sunset. */
export function shade(c, factor, warmth = 0) {
  const warm = [255, 176, 102];
  const base = warmth > 0 ? mixRgb(c, warm, warmth * 0.22) : c;
  return [
    clamp(Math.round(base[0] * factor), 0, 255),
    clamp(Math.round(base[1] * factor), 0, 255),
    clamp(Math.round(base[2] * factor), 0, 255),
  ];
}

// --- camera / projection ------------------------------------------------------

/**
 * Camera for the current view. Chase sits behind and above the plane
 * and only partially follows its bank, so the aircraft visibly rolls
 * against the horizon; cockpit sits at the pilot's eyes.
 */
export function makeCamera(plane, view) {
  const { fx, fy } = headingVectors(plane.heading);
  if (view === 'cockpit') {
    return {
      x: plane.x + fx * 4, y: plane.y + fy * 4, z: plane.z + 2.4,
      heading: plane.heading, pitch: plane.pitch, roll: plane.roll,
    };
  }
  const back = 58, up = 19;
  return {
    x: plane.x - fx * back, y: plane.y - fy * back, z: plane.z + up,
    heading: plane.heading,
    pitch: plane.pitch * 0.72 - 0.045,
    roll: plane.roll * 0.52,
  };
}

/** Project a world point; returns {x, y, dist, scale} or null if behind. */
export function project(cam, x, y, z) {
  const { fx, fy, rx, ry } = headingVectors(cam.heading);
  const dx = x - cam.x, dy = y - cam.y;
  const f = dx * fx + dy * fy;
  if (f < VIEW.near) return null;
  const r = dx * rx + dy * ry;
  const u = z - cam.z;
  const horizon = VIEW.horizonBase + Math.tan(cam.pitch) * VIEW.focal;
  let sx = CX + (r / f) * VIEW.focal;
  let sy = horizon - (u / f) * VIEW.focal;
  if (cam.roll) {
    const cos = Math.cos(-cam.roll), sin = Math.sin(-cam.roll);
    const ox = sx - CX, oy = sy - CY;
    sx = CX + ox * cos - oy * sin;
    sy = CY + ox * sin + oy * cos;
  }
  return { x: sx, y: sy, dist: f, scale: VIEW.focal / f };
}

function onScreen(p, margin = 260) {
  return p && p.x > -margin && p.x < W + margin && p.y > -margin && p.y < H + margin;
}

// --- sky ----------------------------------------------------------------------

function drawSky(ctx, state, cam) {
  const pal = state.route.palette;
  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, pal.skyTop);
  grad.addColorStop(0.26, pal.skyMid);
  grad.addColorStop(0.42, pal.skyLow);
  grad.addColorStop(0.475, pal.horizon);
  grad.addColorStop(1, pal.oceanNear);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  const horizon = VIEW.horizonBase + Math.tan(cam.pitch) * VIEW.focal;

  // Stars fade in at night, a few linger at dawn.
  const starAlpha = pal.night ? 0.9 : (state.route.id === 'dawn' ? 0.35 : 0.12);
  if (starAlpha > 0.05) {
    for (let i = 0; i < 150; i++) {
      const sx = hash2(i, 77) * W;
      const sy = hash2(i, 131) * horizon * 0.92;
      const tw = 0.55 + 0.45 * Math.sin(state.t * 2 + i * 1.7);
      ctx.fillStyle = `rgba(235,242,255,${starAlpha * tw * (1 - sy / (horizon + 1))})`;
      const s = hash2(i, 55) < 0.12 ? 2 : 1.2;
      ctx.fillRect(sx, sy, s, s);
    }
  }

  drawSun(ctx, state, cam, horizon);
  drawFarRidges(ctx, state, cam, horizon);
  drawSkyDetail(ctx, state, cam, horizon);

  // Ocean base under the horizon; the mesh paints detail over it.
  const ocean = ctx.createLinearGradient(0, horizon, 0, H);
  ocean.addColorStop(0, pal.oceanFar);
  ocean.addColorStop(0.25, pal.oceanNear);
  ocean.addColorStop(1, shade(hexRgb(pal.oceanNear), 0.72) && pal.oceanNear);
  ctx.fillStyle = ocean;
  ctx.fillRect(0, horizon, W, H - horizon);
}


/** Cirrus streaks, horizon haze bands and a distant cloud bank so the
 *  sky is layered depth, not a flat gradient with ellipse clouds. */
function drawSkyDetail(ctx, state, cam, horizon) {
  const pal = state.route.palette;
  const drift = (state.t * 3.2) % 1600;
  // High cirrus: long thin lit streaks, parallax-slow.
  for (let i = 0; i < 26; i++) {
    const cx = ((hash2(i, 401) * 1900 - drift * (0.25 + hash2(i, 403) * 0.4)) % 1900 + 1900) % 1900 - 310;
    const cy = 18 + hash2(i, 405) * horizon * 0.52;
    const len = 130 + hash2(i, 407) * 340;
    const thick = 3 + hash2(i, 409) * 9;
    const a = (pal.night ? 0.05 : 0.16) * (0.4 + hash2(i, 411) * 0.6);
    const g = ctx.createLinearGradient(cx - len, cy, cx + len, cy);
    const tint = pal.night ? '190,210,240' : '255,214,170';
    g.addColorStop(0, `rgba(${tint},0)`);
    g.addColorStop(0.5, `rgba(${tint},${a})`);
    g.addColorStop(1, `rgba(${tint},0)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(cx, cy, len, thick, -0.035, 0, Math.PI * 2);
    ctx.fill();
  }
  // Distant stratocumulus bank hugging the horizon: overlapping soft
  // puffs in fog colour, denser toward the sun side.
  const sunSide = Math.sign(angleDelta(cam.heading, state.route.sunAzimuth)) || 1;
  for (let i = 0; i < 34; i++) {
    const fx = hash2(i, 421);
    const cx = fx * (W + 360) - 180 - (state.t * 1.4 % 90);
    const cy = horizon - 14 - hash2(i, 423) * 74;
    const r = 46 + hash2(i, 425) * 118;
    const warm = clamp(0.5 + sunSide * (fx - 0.5), 0, 1);
    const base = pal.night ? [26, 44, 68] : mixRgb(hexRgb(pal.cloudShade), hexRgb(pal.cloudLit), warm * 0.75);
    const g = ctx.createRadialGradient(cx, cy - r * 0.22, r * 0.1, cx, cy, r);
    g.addColorStop(0, rgbCss(base, pal.night ? 0.42 : 0.46));
    g.addColorStop(0.72, rgbCss(base, 0.28));
    g.addColorStop(1, rgbCss(base, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(cx, cy, r * 1.5, r * 0.52, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  // Haze bands: two translucent strata that seat terrain into the sky.
  for (const [off, alpha] of [[-6, 0.20], [26, 0.13]]) {
    const g = ctx.createLinearGradient(0, horizon + off - 30, 0, horizon + off + 46);
    g.addColorStop(0, rgbCss(pal.fog, 0));
    g.addColorStop(0.55, rgbCss(pal.fog, alpha));
    g.addColorStop(1, rgbCss(pal.fog, 0));
    ctx.fillStyle = g;
    ctx.fillRect(0, horizon + off - 30, W, 76);
  }
}

function drawSun(ctx, state, cam, horizon) {
  const pal = state.route.palette;
  const rel = angleDelta(cam.heading, state.route.sunAzimuth);
  if (Math.abs(rel) > 1.35) return;
  const sx = CX + Math.tan(rel) * VIEW.focal;
  const sy = horizon - Math.tan(state.route.sunElevation - cam.pitch) * VIEW.focal;
  const night = pal.night === 1;

  // God rays fanning from the disc at dawn and golden hour.
  if (!night) {
    ctx.save();
    ctx.translate(sx, sy);
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2 + state.t * 0.008;
      const spread = 0.045 + 0.03 * Math.sin(i * 2.4);
      const len = 620 + 240 * hash2(i, 9);
      const ray = ctx.createLinearGradient(0, 0, Math.cos(a) * len, Math.sin(a) * len);
      ray.addColorStop(0, 'rgba(255,190,110,0.16)');
      ray.addColorStop(1, 'rgba(255,190,110,0)');
      ctx.fillStyle = ray;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.cos(a - spread) * len, Math.sin(a - spread) * len);
      ctx.lineTo(Math.cos(a + spread) * len, Math.sin(a + spread) * len);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  // Halo, then the disc itself (moon gets a cratered face).
  const haloR = night ? 120 : 300;
  const halo = ctx.createRadialGradient(sx, sy, 0, sx, sy, haloR);
  halo.addColorStop(0, night ? 'rgba(210,226,245,0.5)' : 'rgba(255,180,90,0.75)');
  halo.addColorStop(0.35, night ? 'rgba(160,190,225,0.18)' : 'rgba(255,150,70,0.32)');
  halo.addColorStop(1, 'rgba(255,150,70,0)');
  ctx.fillStyle = halo;
  ctx.beginPath(); ctx.arc(sx, sy, haloR, 0, Math.PI * 2); ctx.fill();

  const discR = night ? 30 : 44;
  const disc = ctx.createRadialGradient(sx - discR * 0.3, sy - discR * 0.3, 2, sx, sy, discR);
  disc.addColorStop(0, pal.sunCore);
  disc.addColorStop(1, pal.sun);
  ctx.fillStyle = disc;
  ctx.beginPath(); ctx.arc(sx, sy, discR, 0, Math.PI * 2); ctx.fill();
  if (night) {
    ctx.fillStyle = 'rgba(150,170,195,0.5)';
    for (const [ox, oy, r] of [[-9, -6, 6], [8, 4, 8], [-2, 11, 5], [13, -10, 4]]) {
      ctx.beginPath(); ctx.arc(sx + ox, sy + oy, r, 0, Math.PI * 2); ctx.fill();
    }
  }
}

function drawFarRidges(ctx, state, cam, horizon) {
  const pal = state.route.palette;
  const base = shade(mixRgb(hexRgb(pal.skyMid), pal.fog, 0.45), pal.night ? 0.7 : 1);
  for (const ridge of FAR_RIDGES) {
    const rel = angleDelta(cam.heading, ridge.azimuth);
    if (Math.abs(rel) > 1.5) continue;
    const cx = CX + Math.tan(rel) * VIEW.focal;
    const width = 980;
    ctx.fillStyle = rgbCss(base, 0.38);
    ctx.beginPath();
    ctx.moveTo(cx - width / 2, horizon + 6);
    const steps = 44;
    for (let i = 0; i <= steps; i++) {
      const fx = i / steps;
      const peak = Math.sin(fx * Math.PI)
        * (0.5 + 0.32 * Math.sin(fx * 19 + ridge.seed)
          + 0.18 * Math.sin(fx * 43 - ridge.seed * 2));
      ctx.lineTo(cx - width / 2 + fx * width, horizon + 4 - peak * ridge.height * 0.72);
    }
    ctx.lineTo(cx + width / 2, horizon + 6);
    ctx.closePath();
    ctx.fill();
  }
}

// --- terrain mesh ---------------------------------------------------------------

/** Height-banded land colour: sand, terraces, forest, rock, ash, lava. */
function landColour(h, slope, x, y, pal, t) {
  let c;
  if (h < 3) c = [216, 188, 128];                                   // wet sand
  else if (h < 26) c = [196, 172, 106];                             // dry shore
  else if (h < 300) {
    // Terraced fields: contour bands, small paddy plots, canopy noise
    // at two scales so slopes read textured, not checkerboard.
    const band = Math.floor(h / 26) % 2;
    const plot = hash2(Math.floor(x / 230), Math.floor(y / 230));
    const canopy = hash2(Math.floor(x / 85), Math.floor(y / 85));
    const grain = hash2(Math.floor(x / 34), Math.floor(y / 34));
    c = band ? [92, 148, 78] : [104, 160, 84];
    if (plot > 0.8) c = [150, 168, 92];                             // ripe paddy
    if (plot < 0.12) c = [72, 132, 84];                             // deep green
    if (plot > 0.55 && plot <= 0.66) c = [118, 158, 96];            // young rice
    if ((h % 26) / 26 < 0.14) c = shade(c, 0.82);                   // terrace lip
    c = shade(c, 0.9 + canopy * 0.18 + grain * 0.07);
  } else if (h < 460) {
    const canopy = hash2(Math.floor(x / 70), Math.floor(y / 70));
    const grain = hash2(Math.floor(x / 28), Math.floor(y / 28));
    c = shade([48, 106, 60], 0.82 + canopy * 0.34 + grain * 0.1);   // forest canopy
    if (canopy > 0.86) c = [86, 132, 70];                           // sunlit crowns
  } else if (h < 560) {
    const scrub = hash2(Math.floor(x / 60), Math.floor(y / 60));
    c = shade([76, 106, 66], 0.86 + scrub * 0.26);
  } else if (h < 660) {
    const streak = hash2(Math.floor(x / 46), Math.floor(y / 150));
    c = shade([124, 108, 94], 0.8 + streak * 0.38);                 // rock strata
  } else {
    const ash = hash2(Math.floor(x / 52), Math.floor(y / 52));
    c = shade([94, 78, 72], 0.84 + ash * 0.3);                      // ash cone
  }
  if (slope > 0.55) c = mixRgb(c, [128, 110, 96], clamp((slope - 0.55) * 1.1, 0, 0.75));
  // Lava glow in and around the craters of the two volcanoes.
  for (const island of ISLANDS) {
    if (!island.volcano) continue;
    const d = Math.hypot(x - island.x, y - island.y);
    if (d < island.radius * 0.23 && h > island.peak * 0.3) {
      const pulse = 0.75 + 0.25 * Math.sin(t * 2.2 + d * 0.02);
      const lava = [255, Math.round(84 * pulse), 26];
      c = mixRgb(c, lava, clamp(1 - d / (island.radius * 0.23), 0, 1) * 0.92);
    }
  }
  return shade(c, pal.ambient, pal.warmth);
}

/**
 * Sample the heightfield on a camera-space grid and paint quads
 * far-to-near. Ocean quads get depth tint, sun glitter and foam at the
 * shoreline; land quads get banded colour, slope shading and fog.
 */
function drawTerrain(ctx, state, cam) {
  const pal = state.route.palette;
  const { fx, fy, rx, ry } = headingVectors(cam.heading);
  const rows = [];
  for (let f = 80; f < VIEW.far; f *= 1.062) rows.push(f);
  const cols = 97;
  const verts = rows.map((f) => {
    const row = [];
    for (let i = 0; i < cols; i++) {
      const r = (i / (cols - 1) * 2 - 1) * f * 1.28;
      const x = cam.x + fx * f + rx * r;
      const y = cam.y + fy * f + ry * r;
      const h = terrainHeight(x, y);
      row.push({ x, y, h, p: project(cam, x, y, Math.max(h, 0)) });
    }
    return row;
  });

  const sunDir = state.route.sunAzimuth;
  for (let j = rows.length - 2; j >= 0; j--) {
    for (let i = 0; i < cols - 1; i++) {
      const a = verts[j][i], b = verts[j][i + 1];
      const c = verts[j + 1][i + 1], d = verts[j + 1][i];
      if (!a.p || !b.p || !c.p || !d.p) continue;
      if (a.p.y < -80 && b.p.y < -80 && c.p.y < -80 && d.p.y < -80) continue;
      // A near vertex high above the camera projects to a giant
      // triangle; skip quads with any vertex far off-screen.
      const wild = [a.p, b.p, c.p, d.p].some(
        (p) => p.y < -180 || p.y > H + 520 || p.x < -1500 || p.x > W + 1500);
      if (wild) continue;
      const xs = [a.p.x, b.p.x, c.p.x, d.p.x];
      const ys = [a.p.y, b.p.y, c.p.y, d.p.y];
      if (Math.max(...xs) - Math.min(...xs) > 980
        || Math.max(...ys) - Math.min(...ys) > 620) continue;
      const hAvg = (a.h + b.h + c.h + d.h) / 4;
      const dist = rows[j];
      const fogT = clamp((dist - 2600) / 10500, 0, 0.88);
      let colour;
      if (hAvg < 1.5) {
        // Ocean: depth tint, glitter path toward the sun, foam fringe.
        const depth = clamp(-hAvg / 90, 0, 1);
        colour = mixRgb(hexRgb(pal.oceanFar), hexRgb(pal.oceanNear), 0.35 + depth * 0.65);
        const cxw = (a.x + c.x) / 2, cyw = (a.y + c.y) / 2;
        const bearing = Math.atan2(cxw - cam.x, cyw - cam.y);
        const align = Math.max(0, 1 - Math.abs(angleDelta(bearing, sunDir)) / 0.34);
        const sparkle = hash2(Math.floor(cxw / 130), Math.floor(cyw / 130)
          + Math.floor(state.t * 2));
        if (align > 0 && sparkle > 0.35 && dist > 650) {
          colour = mixRgb(colour, hexRgb(pal.sun), align * (sparkle - 0.3) * (pal.night ? 0.5 : 0.95));
        }
        if (hAvg > -2.6) {
          const foam = 0.5 + 0.5 * Math.sin(state.t * 1.6 + (cxw + cyw) * 0.012);
          colour = mixRgb(colour, [240, 248, 250], (1 + hAvg / 2.6) * (0.22 + foam * 0.3));
        }
        // Swell bands + wave-crest sparkle break the ocean grid.
        const swell = 0.5 + 0.5 * Math.sin((cxw * 0.7 + cyw) * 0.006 + state.t * 0.7);
        colour = shade(colour, 0.94 + swell * 0.1);
        const crest = hash2(Math.floor(cxw / 95), Math.floor(cyw / 95) + Math.floor(state.t * 1.5));
        if (crest > 0.8 && dist > 420) colour = mixRgb(colour, [225, 242, 248], (crest - 0.8) * 1.5);
        colour = shade(colour, 1, pal.warmth * 0.3);
      } else {
        const cxw = (a.x + c.x) / 2, cyw = (a.y + c.y) / 2;
        const slope = clamp(Math.abs(b.h - a.h) / Math.max(40, dist * 0.05), 0, 1.4);
        colour = landColour(hAvg, slope, cxw, cyw, pal, state.t);
        // Sun-facing slopes brighten, lee slopes fall into shade.
        const facing = clamp(((b.h - a.h) * Math.sin(sunDir)
          + (d.h - a.h) * Math.cos(sunDir)) / 150, -0.2, 0.2);
        const tex = hash2(Math.floor(cxw / 130), Math.floor(cyw / 130));
        colour = shade(colour, (1 + facing) * (0.95 + tex * 0.1), 0);
      }
      colour = mixRgb(colour, pal.fog, fogT);
      ctx.fillStyle = rgbCss(colour);
      ctx.beginPath();
      ctx.moveTo(a.p.x, a.p.y);
      ctx.lineTo(b.p.x, b.p.y);
      ctx.lineTo(c.p.x, c.p.y);
      ctx.lineTo(d.p.x, d.p.y);
      ctx.closePath();
      ctx.fill();
    }
  }
}

/** Soft dark ellipses where cloud banks shadow the sea and slopes. */
function drawCloudShadows(ctx, state, cam) {
  const pal = state.route.palette;
  if (pal.night) return;
  for (const cloud of state.world.clouds) {
    if (cloud.z > 1800) continue;
    const p = project(cam, cloud.x + 260, cloud.y - 180, 2);
    if (!onScreen(p) || p.dist > 9000) continue;
    const w = cloud.radius * p.scale * 1.1;
    if (w < 8) continue;
    ctx.fillStyle = 'rgba(18,34,52,0.07)';
    ctx.beginPath();
    ctx.ellipse(p.x, p.y, w, w * 0.24, 0, 0, Math.PI * 2);
    ctx.fill();
  }
}

// --- runway -------------------------------------------------------------------

function drawRunway(ctx, state, cam) {
  const pal = state.route.palette;
  const { fx, fy, rx, ry } = headingVectors(RUNWAY.heading);
  const corner = (along, lateral, lift = 0) => project(
    cam,
    RUNWAY.x + fx * along + rx * lateral,
    RUNWAY.y + fy * along + ry * lateral,
    RUNWAY.elevation + lift,
  );
  const hl = RUNWAY.length / 2, hw = RUNWAY.width / 2;
  const corners = [corner(-hl, -hw), corner(hl, -hw), corner(hl, hw), corner(-hl, hw)];
  if (corners.some((p) => !p)) return;
  const centre = project(cam, RUNWAY.x, RUNWAY.y, RUNWAY.elevation);
  if (!onScreen(centre, 900)) return;

  // Apron and asphalt.
  const apron = [corner(-hl - 90, -hw - 130), corner(hl + 90, -hw - 130),
    corner(hl + 90, hw + 130), corner(-hl - 90, hw + 130)];
  if (apron.every(Boolean)) {
    ctx.fillStyle = rgbCss(shade([104, 102, 98], pal.ambient, pal.warmth), 0.9);
    ctx.beginPath();
    apron.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath(); ctx.fill();
  }
  ctx.fillStyle = rgbCss(shade([44, 46, 54], Math.max(pal.ambient, 0.55), pal.warmth * 0.4));
  ctx.beginPath();
  corners.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  ctx.closePath(); ctx.fill();

  const line = (a, b, width, colour) => {
    if (!a || !b) return;
    ctx.strokeStyle = colour;
    ctx.lineWidth = Math.max(1, width * (a.scale + b.scale) / 2);
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
  };
  // Edge lines, centreline dashes, threshold piano keys both ends.
  line(corner(-hl, -hw + 3), corner(hl, -hw + 3), 1.4, 'rgba(240,240,235,0.85)');
  line(corner(-hl, hw - 3), corner(hl, hw - 3), 1.4, 'rgba(240,240,235,0.85)');
  for (let a = -hl + 90; a < hl - 80; a += 95) {
    line(corner(a, 0), corner(a + 48, 0), 1.8, 'rgba(250,250,245,0.95)');
  }
  for (const end of [-1, 1]) {
    for (let i = -3; i <= 3; i++) {
      if (i === 0) continue;
      line(corner(end * (hl - 26), i * 7.5), corner(end * (hl - 78), i * 7.5),
        3.4, 'rgba(250,250,245,0.95)');
    }
  }
  // Touchdown zone marks.
  for (const end of [-1, 1]) {
    for (const off of [150, 240]) {
      line(corner(end * (hl - off), -9), corner(end * (hl - off - 34), -9), 3, 'rgba(250,250,245,0.8)');
      line(corner(end * (hl - off), 9), corner(end * (hl - off - 34), 9), 3, 'rgba(250,250,245,0.8)');
    }
  }

  // Edge lights and threshold greens/reds, glowing harder at night.
  const glow = pal.night ? 1 : 0.55;
  const lightDot = (p, colour, r) => {
    if (!p) return;
    const rad = Math.max(1.4, r * p.scale);
    const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, rad * 4);
    g.addColorStop(0, colour);
    g.addColorStop(1, 'rgba(255,220,150,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(p.x, p.y, rad * 4, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fff6dd';
    ctx.beginPath(); ctx.arc(p.x, p.y, rad, 0, Math.PI * 2); ctx.fill();
  };
  for (let a = -hl; a <= hl; a += 105) {
    lightDot(corner(a, -hw - 4, 1.5), `rgba(255,214,140,${0.75 * glow})`, 1.1);
    lightDot(corner(a, hw + 4, 1.5), `rgba(255,214,140,${0.75 * glow})`, 1.1);
  }
  for (let i = -3; i <= 3; i++) {
    lightDot(corner(hl + 4, i * 9, 1.5), `rgba(90,255,150,${0.8 * glow})`, 1.2);
    lightDot(corner(-hl - 4, i * 9, 1.5), `rgba(255,90,80,${0.8 * glow})`, 1.2);
  }

  // PAPI lights beside the westbound threshold: two white, two red
  // when on the glidepath; the split follows the plane's approach angle.
  const plane = state.plane;
  const papiBase = corner(hl - 190, hw + 26, 2);
  if (papiBase && centre.dist < 5200) {
    const glide = Math.atan2(plane.z - RUNWAY.elevation,
      Math.max(60, Math.hypot(plane.x - RUNWAY.x, plane.y - RUNWAY.y)));
    const whites = clamp(Math.round((glide - 0.028) / 0.016), 0, 4);
    for (let i = 0; i < 4; i++) {
      const p = corner(hl - 190, hw + 26 + i * 13, 2);
      lightDot(p, i < whites ? 'rgba(255,255,240,0.95)' : 'rgba(255,60,50,0.95)', 1.7);
    }
  }

  // Hangar, tower hut and windsock on the apron.
  drawHangar(ctx, state, cam, corner);
}

function drawHangar(ctx, state, cam, corner) {
  const pal = state.route.palette;
  const base = corner(-160, -150);
  if (!base || base.dist > 6000) return;
  const s = base.scale;
  const w = 120 * s, h = 34 * s;
  if (w < 6) return;
  ctx.fillStyle = rgbCss(shade([150, 158, 166], pal.ambient, pal.warmth));
  ctx.fillRect(base.x - w / 2, base.y - h, w, h);
  ctx.fillStyle = rgbCss(shade([176, 74, 58], pal.ambient, pal.warmth));
  ctx.beginPath();
  ctx.moveTo(base.x - w / 2 - 4 * s, base.y - h);
  ctx.lineTo(base.x, base.y - h - 20 * s);
  ctx.lineTo(base.x + w / 2 + 4 * s, base.y - h);
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = pal.night ? 'rgba(255,214,140,0.95)' : 'rgba(40,54,72,0.9)';
  for (let i = 0; i < 5; i++) {
    ctx.fillRect(base.x - w / 2 + (i + 0.4) * w / 5, base.y - h * 0.62, w / 9, h * 0.4);
  }
  // Windsock: pole plus an orange cone streaming with the wind.
  const sock = corner(60, -130);
  if (sock && sock.scale > 0.02) {
    const ph = 42 * sock.scale;
    ctx.strokeStyle = 'rgba(230,235,240,0.9)';
    ctx.lineWidth = Math.max(1, 1.6 * sock.scale);
    ctx.beginPath(); ctx.moveTo(sock.x, sock.y); ctx.lineTo(sock.x, sock.y - ph); ctx.stroke();
    const flap = Math.sin(state.t * 6) * 0.16;
    const len = 30 * sock.scale;
    ctx.fillStyle = '#ff7a2f';
    ctx.beginPath();
    ctx.moveTo(sock.x, sock.y - ph);
    ctx.lineTo(sock.x - len, sock.y - ph + len * (0.16 + flap));
    ctx.lineTo(sock.x, sock.y - ph + 7 * sock.scale);
    ctx.closePath(); ctx.fill();
  }
}

// --- placed scenery -------------------------------------------------------------

function sortedByDistance(items, cam, maxDist) {
  return items
    .map((item) => ({ item, d: Math.hypot(item.x - cam.x, item.y - cam.y) }))
    .filter((e) => e.d < maxDist)
    .sort((a, b) => b.d - a.d);
}

/** Village houses: warm window dots far away, roofed cottages up close. */
function drawHouses(ctx, state, cam) {
  const pal = state.route.palette;
  for (const { item: house } of sortedByDistance(state.world.houses, cam, 8500)) {
    const p = project(cam, house.x, house.y, house.z);
    if (!onScreen(p, 60)) continue;
    const size = house.size * p.scale;
    if (size < 2.4) {
      if (!house.lit) continue;
      const tw = 0.75 + 0.25 * Math.sin(state.t * 3 + house.phase);
      ctx.fillStyle = `rgba(255,205,120,${(pal.night ? 0.95 : 0.65) * tw})`;
      ctx.beginPath(); ctx.arc(p.x, p.y - 1, Math.max(1.1, size * 0.7), 0, Math.PI * 2); ctx.fill();
      continue;
    }
    const w = size * 1.5, h = size;
    ctx.fillStyle = 'rgba(14,26,22,0.3)';
    ctx.beginPath();
    ctx.ellipse(p.x + w * 0.24, p.y, w * 0.66, h * 0.2, 0, 0, Math.PI * 2);
    ctx.fill();
    const wallTones = [[238, 226, 200], [226, 205, 176], [210, 224, 222], [236, 210, 196]];
    const wall = wallTones[Math.floor(house.hue * wallTones.length) % wallTones.length];
    ctx.fillStyle = rgbCss(shade(wall, pal.ambient, pal.warmth));
    ctx.fillRect(p.x - w / 2, p.y - h, w, h);
    ctx.fillStyle = rgbCss(shade([168, 76, 54], pal.ambient, pal.warmth));
    ctx.beginPath();
    ctx.moveTo(p.x - w / 2 - size * 0.16, p.y - h);
    ctx.lineTo(p.x, p.y - h - size * 0.62);
    ctx.lineTo(p.x + w / 2 + size * 0.16, p.y - h);
    ctx.closePath(); ctx.fill();
    if (house.lit) {
      ctx.fillStyle = pal.night ? '#ffd98a' : 'rgba(255,220,150,0.9)';
      const ww = Math.max(1.2, w * 0.18);
      ctx.fillRect(p.x - w * 0.3, p.y - h * 0.68, ww, ww * 1.2);
      ctx.fillRect(p.x + w * 0.14, p.y - h * 0.68, ww, ww * 1.2);
    }
  }
}

/** Trees as dark cones on the slopes, dots when far. */
function drawTrees(ctx, state, cam) {
  const pal = state.route.palette;
  for (const { item: tree } of sortedByDistance(state.world.trees, cam, 5200)) {
    const p = project(cam, tree.x, tree.y, tree.z);
    if (!onScreen(p, 40)) continue;
    const size = tree.size * p.scale;
    if (size < 2) continue;
    const green = tree.hue > 0.5 ? [32, 90, 46] : [44, 112, 54];
    // Ground shadow, trunk, then a three-lobe canopy with a lit crown.
    ctx.fillStyle = 'rgba(12,28,20,0.28)';
    ctx.beginPath();
    ctx.ellipse(p.x + size * 0.3, p.y, size * 0.62, size * 0.2, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = rgbCss(shade([92, 66, 44], pal.ambient, pal.warmth * 0.5));
    ctx.lineWidth = Math.max(1, size * 0.14);
    ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x, p.y - size * 0.72); ctx.stroke();
    for (const [ox, oy, rr, f] of [[-0.34, -0.86, 0.52, 0.82], [0.34, -0.9, 0.5, 0.92], [0, -1.28, 0.62, 1.12]]) {
      ctx.fillStyle = rgbCss(shade(green, pal.ambient * f, pal.warmth * 0.6));
      ctx.beginPath();
      ctx.arc(p.x + ox * size, p.y + oy * size, rr * size, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

/** Fishing boats with hull, cabin, mast and a spreading wake. */
function drawBoats(ctx, state, cam) {
  const pal = state.route.palette;
  for (const { item: boat } of sortedByDistance(state.world.boats, cam, 9000)) {
    const bob = Math.sin(state.t * 1.4 + boat.phase) * 0.7;
    const p = project(cam, boat.x, boat.y, bob);
    if (!onScreen(p, 120)) continue;
    const s = boat.size * p.scale;
    if (s < 1.6) continue;
    const rel = angleDelta(cam.heading, boat.heading);
    const dirX = Math.sin(rel), dirY = -Math.cos(rel) * 0.32;
    // Wake: two fading lines trailing astern.
    ctx.strokeStyle = `rgba(235,248,252,${pal.night ? 0.25 : 0.5})`;
    ctx.lineWidth = Math.max(1, s * 0.09);
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(p.x - dirX * s * 0.6, p.y - dirY * s * 0.6);
      ctx.lineTo(p.x - dirX * s * 4.4 + side * s * 1.15,
        p.y - dirY * s * 4.4 + s * 0.5);
      ctx.stroke();
    }
    const hullTones = [[178, 64, 52], [52, 104, 148], [220, 220, 214], [64, 140, 110]];
    const hull = hullTones[Math.floor(boat.hue * 4) % 4];
    ctx.fillStyle = rgbCss(shade(hull, Math.max(pal.ambient, 0.5), pal.warmth));
    ctx.beginPath();
    ctx.moveTo(p.x + dirX * s, p.y + dirY * s - s * 0.22);
    ctx.lineTo(p.x - dirX * s * 0.85, p.y - dirY * s * 0.85 - s * 0.22);
    ctx.lineTo(p.x - dirX * s * 0.65, p.y - dirY * s * 0.65 + s * 0.2);
    ctx.lineTo(p.x + dirX * s * 0.55, p.y + dirY * s * 0.55 + s * 0.2);
    ctx.closePath(); ctx.fill();
    // Cabin and mast with a lamp.
    ctx.fillStyle = rgbCss(shade([242, 240, 232], Math.max(pal.ambient, 0.55), pal.warmth));
    ctx.fillRect(p.x - s * 0.28, p.y - s * 0.62, s * 0.56, s * 0.42);
    ctx.strokeStyle = 'rgba(60,48,40,0.9)';
    ctx.lineWidth = Math.max(1, s * 0.06);
    ctx.beginPath();
    ctx.moveTo(p.x + dirX * s * 0.3, p.y - s * 0.2);
    ctx.lineTo(p.x + dirX * s * 0.3, p.y - s * 1.35);
    ctx.stroke();
    if (pal.night || state.route.id !== 'dawn') {
      ctx.fillStyle = 'rgba(255,220,150,0.95)';
      ctx.beginPath();
      ctx.arc(p.x + dirX * s * 0.3, p.y - s * 1.35, Math.max(1.2, s * 0.1), 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

/** Lighthouse on the point, striped tower and a sweeping beam. */
function drawLighthouse(ctx, state, cam) {
  const pal = state.route.palette;
  const lh = state.world.lighthouse;
  const baseZ = Math.max(terrainHeight(lh.x, lh.y), 4);
  const base = project(cam, lh.x, lh.y, baseZ);
  const top = project(cam, lh.x, lh.y, baseZ + lh.height);
  if (!base || !top || !onScreen(base, 300)) return;
  const hPx = Math.max(6, base.y - top.y);
  const wPx = Math.max(2.5, hPx * 0.16);

  // Beam first, behind the tower, sweeping with time.
  const beamAngle = state.t * 0.55;
  const beamLen = hPx * 7;
  const beamAlpha = pal.night ? 0.34 : 0.16;
  for (const dir of [1, -1]) {
    const bx = top.x + Math.cos(beamAngle) * beamLen * dir;
    const by = top.y + Math.sin(beamAngle) * beamLen * 0.12 * dir;
    const grad = ctx.createLinearGradient(top.x, top.y, bx, by);
    grad.addColorStop(0, `rgba(255,240,190,${beamAlpha})`);
    grad.addColorStop(1, 'rgba(255,240,190,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(top.x, top.y);
    ctx.lineTo(bx, by - hPx * 0.34);
    ctx.lineTo(bx, by + hPx * 0.34);
    ctx.closePath(); ctx.fill();
  }

  // Striped tapered tower.
  const bands = 5;
  for (let i = 0; i < bands; i++) {
    const f0 = i / bands, f1 = (i + 1) / bands;
    const y0 = lerp(base.y, top.y, f0), y1 = lerp(base.y, top.y, f1);
    const w0 = lerp(wPx, wPx * 0.62, f0), w1 = lerp(wPx, wPx * 0.62, f1);
    ctx.fillStyle = i % 2
      ? rgbCss(shade([198, 52, 44], Math.max(pal.ambient, 0.55), pal.warmth))
      : rgbCss(shade([244, 242, 236], Math.max(pal.ambient, 0.6), pal.warmth));
    ctx.beginPath();
    ctx.moveTo(base.x - w0, y0); ctx.lineTo(base.x + w0, y0);
    ctx.lineTo(base.x + w1, y1); ctx.lineTo(base.x - w1, y1);
    ctx.closePath(); ctx.fill();
  }
  // Gallery, lamp room and cap.
  ctx.fillStyle = '#2c3440';
  ctx.fillRect(top.x - wPx * 0.85, top.y - hPx * 0.05, wPx * 1.7, hPx * 0.05);
  const lampGlow = ctx.createRadialGradient(top.x, top.y - hPx * 0.1, 0,
    top.x, top.y - hPx * 0.1, hPx * 0.5);
  lampGlow.addColorStop(0, 'rgba(255,246,200,0.95)');
  lampGlow.addColorStop(1, 'rgba(255,246,200,0)');
  ctx.fillStyle = lampGlow;
  ctx.beginPath(); ctx.arc(top.x, top.y - hPx * 0.1, hPx * 0.5, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#ffeeb8';
  ctx.fillRect(top.x - wPx * 0.5, top.y - hPx * 0.17, wPx, hPx * 0.12);
  ctx.fillStyle = '#2c3440';
  ctx.beginPath();
  ctx.moveTo(top.x - wPx * 0.75, top.y - hPx * 0.17);
  ctx.lineTo(top.x, top.y - hPx * 0.3);
  ctx.lineTo(top.x + wPx * 0.75, top.y - hPx * 0.17);
  ctx.closePath(); ctx.fill();
}

/** Floating mail pods: striped balloon, crate and envelope badge. */
function drawPods(ctx, state, cam) {
  for (const pod of state.world.pods) {
    if (pod.taken) continue;
    const bob = Math.sin(state.t * 1.1 + pod.phase) * 7;
    const p = project(cam, pod.x, pod.y, pod.z + bob);
    if (!onScreen(p, 100) || p.dist > 6500) continue;
    const s = Math.max(2, 15 * p.scale);
    // Halo so pods read as collectables.
    const halo = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, s * 3.4);
    halo.addColorStop(0, 'rgba(120,230,255,0.4)');
    halo.addColorStop(1, 'rgba(120,230,255,0)');
    ctx.fillStyle = halo;
    ctx.beginPath(); ctx.arc(p.x, p.y, s * 3.4, 0, Math.PI * 2); ctx.fill();
    // Balloon with stripes.
    ctx.save();
    ctx.beginPath(); ctx.arc(p.x, p.y - s * 1.5, s, 0, Math.PI * 2); ctx.clip();
    ctx.fillStyle = '#e8f4f8';
    ctx.fillRect(p.x - s, p.y - s * 2.5, s * 2, s * 2);
    ctx.fillStyle = '#d63c32';
    for (let i = -1; i <= 1; i++) ctx.fillRect(p.x + i * s * 0.72 - s * 0.18, p.y - s * 2.5, s * 0.36, s * 2);
    ctx.restore();
    ctx.strokeStyle = 'rgba(40,40,50,0.7)';
    ctx.lineWidth = Math.max(1, s * 0.07);
    ctx.beginPath();
    ctx.moveTo(p.x - s * 0.6, p.y - s * 0.75); ctx.lineTo(p.x - s * 0.45, p.y + s * 0.1);
    ctx.moveTo(p.x + s * 0.6, p.y - s * 0.75); ctx.lineTo(p.x + s * 0.45, p.y + s * 0.1);
    ctx.stroke();
    // Crate with an envelope mark.
    ctx.fillStyle = '#a9743f';
    ctx.fillRect(p.x - s * 0.62, p.y + s * 0.1, s * 1.24, s * 0.95);
    ctx.strokeStyle = '#7c5228';
    ctx.strokeRect(p.x - s * 0.62, p.y + s * 0.1, s * 1.24, s * 0.95);
    ctx.fillStyle = '#fff8e8';
    ctx.fillRect(p.x - s * 0.4, p.y + s * 0.34, s * 0.8, s * 0.48);
    ctx.strokeStyle = '#c33';
    ctx.beginPath();
    ctx.moveTo(p.x - s * 0.4, p.y + s * 0.34);
    ctx.lineTo(p.x, p.y + s * 0.66);
    ctx.lineTo(p.x + s * 0.4, p.y + s * 0.34);
    ctx.stroke();
  }
}

// --- rings ------------------------------------------------------------------------

/** Ring normal (route direction) and side vectors for ring i. */
export function ringBasis(i) {
  const ring = RINGS[i];
  const from = i > 0 ? RINGS[i - 1] : { x: 600, y: -5200 };
  let nx = ring.x - from.x, ny = ring.y - from.y;
  const len = Math.hypot(nx, ny) || 1;
  nx /= len; ny /= len;
  return { nx, ny, sx: -ny, sy: nx };
}

function drawRing(ctx, state, cam, i) {
  const ring = RINGS[i];
  const { sx, sy } = ringBasis(i);
  const centre = project(cam, ring.x, ring.y, ring.z);
  if (!centre || centre.dist > 12000) return;
  const isNext = i === state.ringsPassed && !state.landingPhase;
  const passed = i < state.ringsPassed;
  if (passed && state.landingPhase) return;
  if (!isNext && centre.dist > (passed ? 4200 : 7500)) return;

  const points = [];
  const segments = 44;
  for (let k = 0; k <= segments; k++) {
    const a = (k / segments) * Math.PI * 2;
    const px = ring.x + sx * Math.cos(a) * RING_RADIUS;
    const py = ring.y + sy * Math.cos(a) * RING_RADIUS;
    const pz = ring.z + Math.sin(a) * RING_RADIUS;
    points.push(project(cam, px, py, pz));
  }
  const pulse = isNext ? 0.82 + 0.18 * Math.sin(state.t * 4.2) : 1;
  const colour = passed ? '90,230,140' : isNext ? '255,196,64' : '110,220,255';
  const alpha = passed ? 0.4 : isNext ? 0.98 : clamp(1.15 - centre.dist / 6500, 0.18, 0.7);
  const radiusPx = RING_RADIUS * centre.scale;

  const strokeRing = (width, style) => {
    ctx.strokeStyle = style;
    ctx.lineWidth = width;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    let pen = false;
    for (const p of points) {
      if (!p) { pen = false; continue; }
      if (!pen) { ctx.moveTo(p.x, p.y); pen = true; }
      else ctx.lineTo(p.x, p.y);
    }
    ctx.stroke();
  };
  // Outer glow, main band, hot core.
  strokeRing(Math.max(3, radiusPx * 0.16 * pulse), `rgba(${colour},${alpha * 0.28})`);
  strokeRing(Math.max(2, radiusPx * 0.075 * pulse), `rgba(${colour},${alpha})`);
  strokeRing(Math.max(1, radiusPx * 0.028), `rgba(255,255,255,${alpha * 0.9})`);

  // Segment lights around the band.
  if (radiusPx > 16) {
    for (let k = 0; k < 12; k++) {
      const p = points[Math.floor(k * segments / 12)];
      if (!p) continue;
      const on = (Math.floor(state.t * 3) + k) % 3 !== 0;
      ctx.fillStyle = on ? `rgba(255,255,255,${alpha})` : `rgba(${colour},${alpha * 0.5})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, Math.max(1.4, radiusPx * 0.045), 0, Math.PI * 2);
      ctx.fill();
    }
  }

  if (isNext && state.mode !== 'title' && onScreen(centre, 420)) {
    // Chevrons converging on the centre, top and bottom.
    const chev = clamp(radiusPx * 0.34, 10, 46);
    const bob = Math.sin(state.t * 4.2) * chev * 0.16;
    ctx.fillStyle = `rgba(255,214,110,0.95)`;
    for (const dir of [-1, 1]) {
      const cy = centre.y + dir * (radiusPx + chev * 0.9 + bob);
      ctx.beginPath();
      ctx.moveTo(centre.x - chev, cy + dir * chev * 0.55);
      ctx.lineTo(centre.x, cy - dir * chev * 0.45);
      ctx.lineTo(centre.x + chev, cy + dir * chev * 0.55);
      ctx.lineTo(centre.x + chev * 0.55, cy + dir * chev * 0.55);
      ctx.lineTo(centre.x, cy - dir * chev * 0.05);
      ctx.lineTo(centre.x - chev * 0.55, cy + dir * chev * 0.55);
      ctx.closePath(); ctx.fill();
    }
    // Distance + label pill above the ring.
    const dist = Math.round(Math.hypot(
      ring.x - state.plane.x, ring.y - state.plane.y, ring.z - state.plane.z));
    const label = `RING ${i + 1} · ${ring.label} · ${dist} m`;
    ctx.font = '700 17px "Segoe UI", system-ui, sans-serif';
    const tw = ctx.measureText(label).width;
    const lx = centre.x - tw / 2 - 12;
    const ly = centre.y - radiusPx - 58;
    ctx.fillStyle = 'rgba(10,18,32,0.72)';
    ctx.beginPath();
    ctx.roundRect(lx, ly, tw + 24, 30, 15);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,196,64,0.85)';
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.fillStyle = '#ffe1a0';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, centre.x, ly + 16);
  }
}

function drawRings(ctx, state, cam) {
  const order = RINGS.map((ring, i) => ({
    i, d: Math.hypot(ring.x - cam.x, ring.y - cam.y),
  })).sort((a, b) => b.d - a.d);
  for (const { i } of order) drawRing(ctx, state, cam, i);
}

// --- birds, storms, clouds ---------------------------------------------------------

function drawBirds(ctx, state, cam) {
  const pal = state.route.palette;
  for (const flock of state.world.flocks) {
    const a = flock.phase + state.t * flock.speed * flock.dir;
    const cx = flock.cx + Math.cos(a) * flock.radius;
    const cy = flock.cy + Math.sin(a) * flock.radius;
    const heading = a + flock.dir * Math.PI / 2;
    const fx = Math.sin(heading), fy = Math.cos(heading);
    const rx = Math.cos(heading), ry = -Math.sin(heading);
    for (let i = 0; i < flock.birds; i++) {
      const rank = Math.ceil(i / 2);
      const side = i === 0 ? 0 : (i % 2 ? 1 : -1);
      const bx = cx - fx * rank * 26 + rx * side * rank * 30;
      const by = cy - fy * rank * 26 + ry * side * rank * 30;
      const bz = flock.z + Math.sin(state.t * 0.9 + i) * 9;
      const p = project(cam, bx, by, bz);
      if (!onScreen(p, 60) || p.dist > 5200) continue;
      const s = Math.max(1.6, 7.5 * p.scale);
      const flap = Math.sin(state.t * 11 + i * 1.3) * s * 0.75;
      ctx.strokeStyle = pal.night ? 'rgba(10,16,26,0.9)' : 'rgba(28,34,48,0.88)';
      ctx.lineWidth = Math.max(1.1, s * 0.24);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(p.x - s * 1.5, p.y - flap);
      ctx.quadraticCurveTo(p.x - s * 0.5, p.y + s * 0.22, p.x, p.y);
      ctx.quadraticCurveTo(p.x + s * 0.5, p.y + s * 0.22, p.x + s * 1.5, p.y - flap);
      ctx.stroke();
      ctx.fillStyle = 'rgba(245,245,240,0.9)';
      ctx.beginPath(); ctx.arc(p.x, p.y, Math.max(0.8, s * 0.2), 0, Math.PI * 2); ctx.fill();
    }
  }
}

function drawStorms(ctx, state, cam) {
  const pal = state.route.palette;
  for (const storm of state.world.storms) {
    const top = project(cam, storm.x, storm.y, storm.z);
    const groundP = project(cam, storm.x, storm.y, 0);
    if (!top || !groundP || top.dist > 13000) continue;
    const w = storm.radius * top.scale;
    if (w < 10 || !onScreen(top, 700)) continue;
    const rng = makeRng(storm.seed);
    // Rain curtain from cloud base to the sea.
    const curtain = ctx.createLinearGradient(0, top.y, 0, groundP.y);
    curtain.addColorStop(0, `rgba(120,150,180,${pal.night ? 0.34 : 0.3})`);
    curtain.addColorStop(1, 'rgba(120,150,180,0.05)');
    ctx.fillStyle = curtain;
    ctx.beginPath();
    ctx.moveTo(top.x - w * 0.72, top.y + w * 0.16);
    ctx.lineTo(top.x + w * 0.72, top.y + w * 0.16);
    ctx.lineTo(groundP.x + w * 0.95, groundP.y);
    ctx.lineTo(groundP.x - w * 0.95, groundP.y);
    ctx.closePath(); ctx.fill();
    // Streaks inside the curtain.
    ctx.strokeStyle = 'rgba(200,225,245,0.35)';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    for (let i = 0; i < 42; i++) {
      const fx = rng() * 2 - 1;
      const fy = rng();
      const sx = lerp(top.x, groundP.x, fy) + fx * w * (0.6 + fy * 0.3);
      const sy = lerp(top.y + w * 0.2, groundP.y, fy)
        + ((state.t * 260 + i * 53) % 90);
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx - 5, sy + 17);
    }
    ctx.stroke();
    // Towering dark cloud mass, lit from inside when lightning fires.
    const flash = state.lightning > 0.55 ? (state.lightning - 0.55) * 1.6 : 0;
    for (let i = 0; i < 16; i++) {
      const px = top.x + (rng() - 0.5) * w * 1.5;
      const py = top.y + (rng() - 0.62) * w * 0.52;
      const pr = w * (0.2 + rng() * 0.3);
      const base = mixRgb(hexRgb(pal.cloudShade), [16, 24, 40], 0.55);
      const lit = mixRgb(base, [190, 215, 255], flash * 0.75);
      ctx.fillStyle = rgbCss(lit, 0.92);
      ctx.beginPath();
      ctx.ellipse(px, py, pr, pr * 0.55, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    // Lightning bolt on flash frames.
    if (state.lightning > 0.72 && top.dist < 9000) {
      const boltRng = makeRng(storm.seed + Math.floor(state.t * 9));
      let bx = top.x + (boltRng() - 0.5) * w * 0.7;
      let by = top.y + w * 0.14;
      ctx.strokeStyle = 'rgba(235,245,255,0.95)';
      ctx.lineWidth = 2.6;
      ctx.shadowColor = 'rgba(160,200,255,0.9)';
      ctx.shadowBlur = 16;
      ctx.beginPath();
      ctx.moveTo(bx, by);
      const steps = 7;
      for (let i = 1; i <= steps; i++) {
        bx += (boltRng() - 0.5) * w * 0.16;
        by = lerp(top.y + w * 0.14, groundP.y, i / steps);
        ctx.lineTo(bx, by);
      }
      ctx.stroke();
      ctx.shadowBlur = 0;
    }
  }
}


/** Crater smoke columns drifting downwind, lit warm on the sun side,
 *  with a pulsing lava glow at each volcano summit. */
function drawVolcanoSmoke(ctx, state, cam) {
  const pal = state.route.palette;
  for (const island of ISLANDS) {
    if (!island.volcano) continue;
    const base = project(cam, island.x, island.y, island.peak * 0.96);
    if (!onScreen(base, 500) || base.dist > 14000) continue;
    // Lava glow sprite in the crater.
    const pulse = 0.8 + 0.2 * Math.sin(state.t * 2.4 + island.seed);
    const lr = Math.max(3, 90 * base.scale) * pulse;
    const lg = ctx.createRadialGradient(base.x, base.y, 0, base.x, base.y, lr * 2.6);
    lg.addColorStop(0, 'rgba(255,120,40,0.85)');
    lg.addColorStop(0.4, 'rgba(255,70,20,0.35)');
    lg.addColorStop(1, 'rgba(255,60,10,0)');
    ctx.fillStyle = lg;
    ctx.beginPath(); ctx.arc(base.x, base.y, lr * 2.6, 0, Math.PI * 2); ctx.fill();
    // Smoke: puffs rise, expand and shear with the wind.
    for (let i = 0; i < 30; i++) {
      const life = ((state.t * 0.045 + i / 30 + island.seed * 0.01) % 1);
      const wx = island.x + life * life * 1500 + Math.sin(life * 9 + island.seed) * 90;
      const wy = island.y - life * 620;
      const wz = island.peak * 0.96 + life * 1150;
      const p = project(cam, wx, wy, wz);
      if (!onScreen(p, 300)) continue;
      const r = (46 + life * 330) * p.scale;
      if (r < 2.5) continue;
      const a = (pal.night ? 0.16 : 0.3) * Math.sin(Math.min(1, life * 1.15) * Math.PI);
      const body = pal.night ? [70, 88, 112] : mixRgb(hexRgb(pal.cloudShade), hexRgb(pal.cloudLit), 0.35 + life * 0.3);
      const g = ctx.createRadialGradient(p.x - r * 0.25, p.y - r * 0.3, r * 0.1, p.x, p.y, r);
      g.addColorStop(0, rgbCss(mixRgb(body, [255, 255, 255], 0.25), a));
      g.addColorStop(0.65, rgbCss(body, a * 0.7));
      g.addColorStop(1, rgbCss(body, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, r * 1.25, r * 0.8, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function drawClouds(ctx, state, cam) {
  const pal = state.route.palette;
  const lit = hexRgb(pal.cloudLit);
  const shadeC = hexRgb(pal.cloudShade);
  const flash = state.lightning > 0.6 ? (state.lightning - 0.6) * 0.9 : 0;
  const sorted = sortedByDistance(state.world.clouds, cam, 15000);
  for (const { item: cloud } of sorted) {
    const p = project(cam, cloud.x, cloud.y, cloud.z);
    if (!onScreen(p, 620)) continue;
    const w = cloud.radius * p.scale;
    if (w < 7) continue;
    const alpha = clamp(1.05 - p.dist / 15000, 0.26, 0.8);
    const rng = makeRng(cloud.seed);
    const puffs = [];
    for (let i = 0; i < cloud.puffs; i++) {
      puffs.push({
        ox: (rng() - 0.5) * w * 1.55,
        oy: (rng() - 0.5) * w * 0.34,
        r: w * (0.24 + rng() * 0.3),
      });
    }
    // Volumetric puffs: soft radial gradients in three layers —
    // shaded belly, body, sunlit crown — plus a warm rim where the
    // low sun catches the underside at dawn and golden hour.
    const sunSide = Math.sign(angleDelta(cam.heading, state.route.sunAzimuth)) || 1;
    const puffGrad = (cx, cy, r, c, a) => {
      const g = ctx.createRadialGradient(cx, cy - r * 0.18, r * 0.08, cx, cy, r);
      g.addColorStop(0, rgbCss(c, a));
      g.addColorStop(0.62, rgbCss(c, a * 0.72));
      g.addColorStop(1, rgbCss(c, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.ellipse(cx, cy, r * 1.28, r * 0.66, 0, 0, Math.PI * 2);
      ctx.fill();
    };
    for (const puff of puffs) {
      puffGrad(p.x + puff.ox, p.y + puff.oy + puff.r * 0.16, puff.r,
        mixRgb(shadeC, [200, 222, 255], flash * 0.6), alpha * 0.8);
    }
    for (const puff of puffs) {
      puffGrad(p.x + puff.ox - sunSide * puff.r * 0.1, p.y + puff.oy - puff.r * 0.12,
        puff.r * 0.88, mixRgb(shadeC, lit, 0.55), alpha * 0.78);
    }
    for (const puff of puffs) {
      puffGrad(p.x + puff.ox - sunSide * puff.r * 0.2, p.y + puff.oy - puff.r * 0.34,
        puff.r * 0.72, mixRgb(lit, [255, 255, 255], flash * 0.5), alpha * 0.82);
    }
    if (!pal.night) {
      for (const puff of puffs) {
        puffGrad(p.x + puff.ox + sunSide * puff.r * 0.3, p.y + puff.oy + puff.r * 0.3,
          puff.r * 0.55, hexRgb(pal.sun), alpha * 0.34);
      }
    }
  }
}

function drawExhaust(ctx, state, cam) {
  for (const puff of state.plane.exhaust) {
    const p = project(cam, puff.x, puff.y, puff.z);
    if (!p) continue;
    const r = Math.max(1.5, puff.size * (1 + puff.age * 2.2) * p.scale);
    ctx.fillStyle = `rgba(225,230,235,${0.32 * (1 - puff.age / 1.6)})`;
    ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2); ctx.fill();
  }
}

/** The aircraft's shadow racing over sea and slopes below. */
function drawPlaneShadow(ctx, state, cam) {
  const plane = state.plane;
  const ground = Math.max(terrainHeight(plane.x, plane.y), 0);
  const heightAbove = plane.z - ground;
  if (heightAbove > 950) return;
  const sunOff = clamp(heightAbove * 0.35, 0, 320);
  const sx = plane.x - Math.sin(state.route.sunAzimuth) * sunOff;
  const sy = plane.y - Math.cos(state.route.sunAzimuth) * sunOff;
  const p = project(cam, sx, sy, ground + 1);
  if (!onScreen(p, 120)) return;
  const s = clamp(17 * p.scale, 4, 44);
  ctx.fillStyle = `rgba(10,20,34,${0.34 * (1 - heightAbove / 1000)})`;
  ctx.beginPath();
  ctx.ellipse(p.x, p.y, s * 1.7, s * 0.5, -plane.roll * 0.4, 0, Math.PI * 2);
  ctx.fill();
}

// --- the aircraft, chase view ------------------------------------------------------

function rivetRow(ctx, x0, y0, x1, y1, n, colour = 'rgba(70,60,55,0.55)') {
  ctx.fillStyle = colour;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    ctx.beginPath();
    ctx.arc(lerp(x0, x1, t), lerp(y0, y1, t), 1.5, 0, Math.PI * 2);
    ctx.fill();
  }
}

function navLight(ctx, x, y, colour, t, phase = 0) {
  const blink = 0.72 + 0.28 * Math.sin(t * 6 + phase);
  const g = ctx.createRadialGradient(x, y, 0, x, y, 26);
  g.addColorStop(0, colour.replace('A', String(0.9 * blink)));
  g.addColorStop(1, colour.replace('A', '0'));
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(x, y, 26, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath(); ctx.arc(x, y, 3.2, 0, Math.PI * 2); ctx.fill();
}

/**
 * The mail plane from behind and above: cream fuselage with a red
 * cheatline, swept wings with ailerons and rivets, mail pods slung
 * under each wing, spinning prop blur, canopy glint, nav lights and a
 * landing-light beam. Drawn around (cx, cy), banked by `bank`.
 */
export function drawAircraft(ctx, state, cx, cy, scale = 1) {
  const plane = state.plane;
  const pal = state.route.palette;
  const bank = plane.roll * 0.5;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(bank);
  ctx.scale(scale, scale);
  const bob = Math.sin(state.t * 2.1) * 2.2;
  ctx.translate(0, bob);

  // Landing-light beam reaching forward and down.
  const beamAlpha = pal.night ? 0.34 : 0.15;
  const beam = ctx.createLinearGradient(0, -70, 0, 300);
  beam.addColorStop(0, `rgba(255,240,200,${beamAlpha})`);
  beam.addColorStop(1, 'rgba(255,240,200,0)');
  ctx.fillStyle = beam;
  ctx.beginPath();
  ctx.moveTo(-16, -78);
  ctx.lineTo(16, -78);
  ctx.lineTo(150, 310);
  ctx.lineTo(-150, 310);
  ctx.closePath(); ctx.fill();

  // Wingtip vortices in a hard bank.
  if (Math.abs(plane.roll) > 0.34) {
    ctx.strokeStyle = 'rgba(240,248,255,0.4)';
    ctx.lineWidth = 3;
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(side * 228, -6);
      ctx.bezierCurveTo(side * 240, 70, side * 205, 150, side * 150, 230);
      ctx.stroke();
    }
  }

  // --- wings (behind the fuselage) ---
  for (const side of [-1, 1]) {
    const wingGrad = ctx.createLinearGradient(0, -40, side * 235, 30);
    wingGrad.addColorStop(0, '#f2e7d3');
    wingGrad.addColorStop(0.55, '#e3d3b4');
    wingGrad.addColorStop(1, '#c9b48c');
    ctx.fillStyle = wingGrad;
    ctx.beginPath();
    ctx.moveTo(side * 18, -34);          // root leading edge
    ctx.lineTo(side * 232, -16);         // tip leading edge
    ctx.quadraticCurveTo(side * 242, -4, side * 230, 8);
    ctx.lineTo(side * 196, 26);          // aileron outer
    ctx.lineTo(side * 66, 34);           // trailing edge
    ctx.lineTo(side * 20, 30);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = 'rgba(96,78,58,0.65)';
    ctx.lineWidth = 1.6;
    ctx.stroke();
    // Red tip band and cheatline stripe.
    ctx.fillStyle = '#c93a30';
    ctx.beginPath();
    ctx.moveTo(side * 196, -19);
    ctx.lineTo(side * 232, -16);
    ctx.quadraticCurveTo(side * 242, -4, side * 230, 8);
    ctx.lineTo(side * 196, 26);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = 'rgba(201,58,48,0.85)';
    ctx.beginPath();
    ctx.moveTo(side * 24, 12);
    ctx.lineTo(side * 196, 4);
    ctx.lineTo(side * 196, 12);
    ctx.lineTo(side * 24, 22);
    ctx.closePath(); ctx.fill();
    // Aileron hinge line, flap line, panel seams and rivets.
    ctx.strokeStyle = 'rgba(96,78,58,0.55)';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(side * 128, -8); ctx.lineTo(side * 196, 8);
    ctx.moveTo(side * 66, 6); ctx.lineTo(side * 124, 2);
    ctx.moveTo(side * 84, -26); ctx.lineTo(side * 84, 30);
    ctx.moveTo(side * 150, -20); ctx.lineTo(side * 150, 24);
    ctx.stroke();
    rivetRow(ctx, side * 34, -24, side * 220, -10, 12);
    rivetRow(ctx, side * 40, 26, side * 190, 20, 10);
    // Fuel cap and inspection plate.
    ctx.strokeStyle = 'rgba(96,78,58,0.7)';
    ctx.beginPath(); ctx.arc(side * 104, -6, 6, 0, Math.PI * 2); ctx.stroke();

    // Mail pod slung under the wing.
    const podX = side * 118, podY = 44;
    ctx.strokeStyle = 'rgba(70,60,55,0.8)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(podX - 12, 30); ctx.lineTo(podX - 12, podY - 8);
    ctx.moveTo(podX + 12, 30); ctx.lineTo(podX + 12, podY - 8);
    ctx.stroke();
    const podGrad = ctx.createLinearGradient(podX - 30, 0, podX + 30, 0);
    podGrad.addColorStop(0, '#b8c4cc');
    podGrad.addColorStop(0.5, '#eef3f6');
    podGrad.addColorStop(1, '#93a5b0');
    ctx.fillStyle = podGrad;
    ctx.beginPath();
    ctx.roundRect(podX - 31, podY - 10, 62, 34, 15);
    ctx.fill();
    ctx.strokeStyle = 'rgba(80,92,102,0.8)';
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.fillStyle = '#c93a30';
    ctx.fillRect(podX - 31, podY + 2, 62, 7);
    // Envelope badge on the pod.
    ctx.fillStyle = '#fff8e8';
    ctx.fillRect(podX - 11, podY + 11, 22, 12);
    ctx.strokeStyle = '#c93a30';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(podX - 11, podY + 11);
    ctx.lineTo(podX, podY + 19);
    ctx.lineTo(podX + 11, podY + 11);
    ctx.stroke();

    // Landing gear leg and wheel when down.
    if (plane.gearDown) {
      ctx.strokeStyle = '#4a5058';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(side * 56, 28); ctx.lineTo(side * 64, 74);
      ctx.stroke();
      ctx.fillStyle = '#22262c';
      ctx.beginPath();
      ctx.ellipse(side * 64, 84, 11, 15, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#9aa4ae';
      ctx.beginPath(); ctx.arc(side * 64, 84, 5, 0, Math.PI * 2); ctx.fill();
    }
  }

  // --- tailplane ---
  for (const side of [-1, 1]) {
    ctx.fillStyle = '#e9dcc2';
    ctx.beginPath();
    ctx.moveTo(side * 10, 92);
    ctx.lineTo(side * 96, 104);
    ctx.quadraticCurveTo(side * 102, 112, side * 94, 118);
    ctx.lineTo(side * 14, 122);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = 'rgba(96,78,58,0.6)';
    ctx.lineWidth = 1.3;
    ctx.stroke();
    ctx.fillStyle = '#c93a30';
    ctx.beginPath();
    ctx.moveTo(side * 76, 102);
    ctx.lineTo(side * 96, 104);
    ctx.quadraticCurveTo(side * 102, 112, side * 94, 118);
    ctx.lineTo(side * 76, 118);
    ctx.closePath(); ctx.fill();
  }

  // --- fuselage ---
  const bodyGrad = ctx.createLinearGradient(-34, 0, 34, 0);
  bodyGrad.addColorStop(0, '#c9b48c');
  bodyGrad.addColorStop(0.32, '#f4ead6');
  bodyGrad.addColorStop(0.55, '#fff6e2');
  bodyGrad.addColorStop(0.8, '#e0cda6');
  bodyGrad.addColorStop(1, '#b39a72');
  ctx.fillStyle = bodyGrad;
  ctx.beginPath();
  ctx.moveTo(0, -104);                       // nose
  ctx.bezierCurveTo(24, -98, 33, -66, 34, -28);
  ctx.bezierCurveTo(34, 22, 26, 74, 13, 116);
  ctx.quadraticCurveTo(0, 128, -13, 116);
  ctx.bezierCurveTo(-26, 74, -34, 22, -34, -28);
  ctx.bezierCurveTo(-33, -66, -24, -98, 0, -104);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(96,78,58,0.7)';
  ctx.lineWidth = 1.6;
  ctx.stroke();

  // Red cheatlines running nose to tail.
  for (const side of [-1, 1]) {
    ctx.fillStyle = 'rgba(201,58,48,0.92)';
    ctx.beginPath();
    ctx.moveTo(side * 30, -52);
    ctx.bezierCurveTo(side * 34, 0, side * 27, 58, side * 15, 104);
    ctx.lineTo(side * 10, 102);
    ctx.bezierCurveTo(side * 21, 52, side * 27, -2, side * 24, -50);
    ctx.closePath(); ctx.fill();
  }
  // Panel rings and rivet seams down the spine.
  ctx.strokeStyle = 'rgba(96,78,58,0.45)';
  ctx.lineWidth = 1.2;
  for (const y of [-72, -38, 6, 48, 84]) {
    const wHalf = 33 - Math.abs(y - 6) * 0.14;
    ctx.beginPath();
    ctx.ellipse(0, y, Math.max(10, wHalf), 5.5, 0, 0.15 * Math.PI, 0.85 * Math.PI);
    ctx.stroke();
  }
  rivetRow(ctx, -28, -60, -16, 96, 11);
  rivetRow(ctx, 28, -60, 16, 96, 11);

  // Engine cowling, intakes and exhaust stubs.
  ctx.fillStyle = '#8c2f28';
  ctx.beginPath();
  ctx.ellipse(0, -92, 21, 15, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#2c2c30';
  ctx.beginPath(); ctx.ellipse(-11, -90, 6, 4.4, 0, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.ellipse(11, -90, 6, 4.4, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#5a4a3c';
  ctx.fillRect(-35, -58, 6, 13);
  ctx.fillRect(29, -58, 6, 13);

  // Canopy with a sun glint and the pilot's helmet inside.
  const canopy = ctx.createLinearGradient(-20, -64, 20, -6);
  canopy.addColorStop(0, '#bfe0ee');
  canopy.addColorStop(0.45, '#4d7d99');
  canopy.addColorStop(1, '#274b63');
  ctx.fillStyle = canopy;
  ctx.beginPath();
  ctx.ellipse(0, -34, 19, 34, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(40,54,66,0.85)';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = '#e8e2d4';
  ctx.beginPath(); ctx.arc(0, -26, 8.5, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#c93a30';
  ctx.beginPath(); ctx.arc(0, -29, 8.5, Math.PI, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.85)';
  ctx.lineWidth = 3;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-12, -58);
  ctx.quadraticCurveTo(-16, -38, -11, -18);
  ctx.stroke();
  // Canopy frame bars.
  ctx.strokeStyle = 'rgba(40,54,66,0.8)';
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.moveTo(-18, -40); ctx.lineTo(18, -40);
  ctx.moveTo(0, -68); ctx.lineTo(0, -2);
  ctx.stroke();

  // Rear windows and the cargo door outline.
  ctx.fillStyle = 'rgba(50,84,108,0.9)';
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.roundRect(side * 24 - 6, 14, 12, 15, 4);
    ctx.fill();
  }
  ctx.strokeStyle = 'rgba(96,78,58,0.55)';
  ctx.lineWidth = 1.3;
  ctx.strokeRect(-15, 38, 30, 40);
  ctx.fillStyle = 'rgba(70,60,55,0.8)';
  ctx.font = '700 11px "Segoe UI", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('PK-SND', 0, 96);

  // --- vertical fin with the courier roundel ---
  const finGrad = ctx.createLinearGradient(0, 58, 0, 132);
  finGrad.addColorStop(0, '#e9dcc2');
  finGrad.addColorStop(1, '#c9b48c');
  ctx.fillStyle = finGrad;
  ctx.beginPath();
  ctx.moveTo(0, 52);
  ctx.quadraticCurveTo(7, 88, 6, 126);
  ctx.lineTo(-6, 126);
  ctx.quadraticCurveTo(-7, 88, 0, 52);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(96,78,58,0.65)';
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.fillStyle = '#c93a30';
  ctx.beginPath(); ctx.arc(0, 92, 9, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#fff6e2';
  ctx.beginPath(); ctx.arc(0, 92, 5.6, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#c93a30';
  ctx.font = '900 8px "Segoe UI", system-ui, sans-serif';
  ctx.fillText('✉', 0, 95);

  // --- propeller blur disc and spinner ---
  const propY = -104;
  ctx.save();
  ctx.translate(0, propY);
  const disc = ctx.createRadialGradient(0, 0, 4, 0, 0, 104);
  disc.addColorStop(0, 'rgba(40,40,46,0.05)');
  disc.addColorStop(0.78, 'rgba(40,40,46,0.26)');
  disc.addColorStop(0.96, 'rgba(40,40,46,0.5)');
  disc.addColorStop(1, 'rgba(40,40,46,0)');
  ctx.fillStyle = disc;
  ctx.beginPath();
  ctx.ellipse(0, 0, 108, 34, 0, 0, Math.PI * 2);
  ctx.fill();
  // Blade streaks sweeping through the disc.
  for (let i = 0; i < 3; i++) {
    const a = plane.propPhase + i * (Math.PI * 2 / 3);
    const bx = Math.cos(a) * 96;
    const by = Math.sin(a) * 24;
    ctx.strokeStyle = 'rgba(34,34,40,0.5)';
    ctx.lineWidth = 7;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(bx, by);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(240,220,170,0.65)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(bx * 0.86, by * 0.86);
    ctx.lineTo(bx, by);
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(60,56,52,0.4)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.ellipse(0, 0, 108, 34, 0, 0, Math.PI * 2);
  ctx.stroke();
  // Spinner cone.
  const spinner = ctx.createRadialGradient(-4, -4, 1, 0, 0, 13);
  spinner.addColorStop(0, '#f6e8ce');
  spinner.addColorStop(1, '#a33a30');
  ctx.fillStyle = spinner;
  ctx.beginPath(); ctx.arc(0, 0, 12, 0, Math.PI * 2); ctx.fill();
  ctx.restore();

  // Nav lights: red left, green right, white tail strobe.
  navLight(ctx, -234, -2, 'rgba(255,60,50,A)', state.t, 0);
  navLight(ctx, 234, -2, 'rgba(60,255,140,A)', state.t, 2.1);
  if (Math.sin(state.t * 7) > 0.86) {
    navLight(ctx, 0, 126, 'rgba(255,255,255,A)', state.t, 4);
  }
  // Beacon on the fin.
  navLight(ctx, 0, 56, 'rgba(255,80,60,A)', state.t, 1.2);

  ctx.restore();
}

// --- cockpit view -------------------------------------------------------------------

function gaugeFace(ctx, x, y, r, label) {
  const face = ctx.createRadialGradient(x - r * 0.3, y - r * 0.3, r * 0.1, x, y, r);
  face.addColorStop(0, '#2c3542');
  face.addColorStop(1, '#10161f');
  ctx.fillStyle = face;
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#8d99a8';
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.strokeStyle = 'rgba(255,220,170,0.25)';
  ctx.lineWidth = 1.2;
  ctx.beginPath(); ctx.arc(x, y, r - 4, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = '#cfe0ee';
  ctx.font = `700 ${Math.max(9, r * 0.21)}px "Segoe UI", system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, x, y + r * 0.52);
}

function gaugeTicks(ctx, x, y, r, count, startAngle, sweep, majorEvery = 5) {
  for (let i = 0; i <= count; i++) {
    const a = startAngle + sweep * (i / count);
    const major = i % majorEvery === 0;
    const r0 = r * (major ? 0.74 : 0.83);
    ctx.strokeStyle = major ? '#eef4fa' : 'rgba(220,232,244,0.65)';
    ctx.lineWidth = major ? 2.4 : 1.2;
    ctx.beginPath();
    ctx.moveTo(x + Math.cos(a) * r0, y + Math.sin(a) * r0);
    ctx.lineTo(x + Math.cos(a) * r * 0.92, y + Math.sin(a) * r * 0.92);
    ctx.stroke();
  }
}

function gaugeNeedle(ctx, x, y, r, angle, colour = '#ffb347') {
  ctx.strokeStyle = colour;
  ctx.lineWidth = 3.4;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x - Math.cos(angle) * r * 0.18, y - Math.sin(angle) * r * 0.18);
  ctx.lineTo(x + Math.cos(angle) * r * 0.8, y + Math.sin(angle) * r * 0.8);
  ctx.stroke();
  ctx.fillStyle = '#e8eef4';
  ctx.beginPath(); ctx.arc(x, y, r * 0.09, 0, Math.PI * 2); ctx.fill();
}

const GAUGE_START = Math.PI * 0.75;
const GAUGE_SWEEP = Math.PI * 1.5;
const gaugeAngle = (frac) => GAUGE_START + GAUGE_SWEEP * clamp(frac, 0, 1);

/** Six-pack of lit round gauges plus fuel and RPM on the right. */
function drawGauges(ctx, state, panelY) {
  const plane = state.plane;
  const r = 44;
  const cols = [306, 418, 530];
  const rows = [panelY + 92, panelY + 202];

  // Airspeed indicator (knots, green arc, redline).
  gaugeFace(ctx, cols[0], rows[0], r, 'KNOTS');
  ctx.strokeStyle = '#53d769';
  ctx.lineWidth = 5;
  ctx.beginPath(); ctx.arc(cols[0], rows[0], r * 0.86, gaugeAngle(0.28), gaugeAngle(0.78)); ctx.stroke();
  ctx.strokeStyle = '#ff5147';
  ctx.beginPath(); ctx.arc(cols[0], rows[0], r * 0.86, gaugeAngle(0.92), gaugeAngle(1)); ctx.stroke();
  gaugeTicks(ctx, cols[0], rows[0], r, 20, GAUGE_START, GAUGE_SWEEP);
  gaugeNeedle(ctx, cols[0], rows[0], r, gaugeAngle(knots(plane.speed) / 200));

  // Attitude indicator: mini horizon that rolls and pitches with us.
  gaugeFace(ctx, cols[1], rows[0], r, 'ATTITUDE');
  ctx.save();
  ctx.beginPath(); ctx.arc(cols[1], rows[0], r - 5, 0, Math.PI * 2); ctx.clip();
  ctx.translate(cols[1], rows[0]);
  ctx.rotate(-plane.roll);
  const pitchPx = clamp(plane.pitch, -0.6, 0.6) * r * 0.9;
  ctx.fillStyle = '#3d7ab8';
  ctx.fillRect(-r, -r + pitchPx, r * 2, r - pitchPx);
  ctx.fillStyle = '#7a5a3c';
  ctx.fillRect(-r, pitchPx, r * 2, r);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(-r, pitchPx); ctx.lineTo(r, pitchPx); ctx.stroke();
  ctx.strokeStyle = 'rgba(255,255,255,0.75)';
  ctx.lineWidth = 1.4;
  for (const off of [-24, -12, 12, 24]) {
    const wHalf = Math.abs(off) === 12 ? 16 : 10;
    ctx.beginPath();
    ctx.moveTo(-wHalf, pitchPx + off);
    ctx.lineTo(wHalf, pitchPx + off);
    ctx.stroke();
  }
  ctx.restore();
  // Fixed aircraft symbol.
  ctx.strokeStyle = '#ffd23e';
  ctx.lineWidth = 3.4;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cols[1] - 30, rows[0]); ctx.lineTo(cols[1] - 9, rows[0]);
  ctx.moveTo(cols[1] + 9, rows[0]); ctx.lineTo(cols[1] + 30, rows[0]);
  ctx.stroke();
  ctx.fillStyle = '#ffd23e';
  ctx.beginPath(); ctx.arc(cols[1], rows[0], 3.6, 0, Math.PI * 2); ctx.fill();

  // Altimeter (feet, drum readout).
  gaugeFace(ctx, cols[2], rows[0], r, 'ALT FT');
  gaugeTicks(ctx, cols[2], rows[0], r, 20, -Math.PI / 2, Math.PI * 2, 2);
  const altFt = feet(plane.z);
  gaugeNeedle(ctx, cols[2], rows[0], r, -Math.PI / 2 + (altFt % 1000) / 1000 * Math.PI * 2);
  gaugeNeedle(ctx, cols[2], rows[0], r * 0.62,
    -Math.PI / 2 + (altFt % 10000) / 10000 * Math.PI * 2, '#eef4fa');
  ctx.fillStyle = '#0a0f16';
  ctx.fillRect(cols[2] - 27, rows[0] + 12, 54, 19);
  ctx.strokeStyle = '#8d99a8';
  ctx.lineWidth = 1;
  ctx.strokeRect(cols[2] - 27, rows[0] + 12, 54, 19);
  ctx.fillStyle = '#ffe1a0';
  ctx.font = '700 14px "Consolas", monospace';
  ctx.fillText(String(Math.round(altFt)).padStart(5, '0'), cols[2], rows[0] + 22);

  // Turn coordinator.
  gaugeFace(ctx, cols[0], rows[1], r, 'TURN');
  gaugeTicks(ctx, cols[0], rows[1], r, 8, GAUGE_START, GAUGE_SWEEP, 4);
  ctx.save();
  ctx.translate(cols[0], rows[1] - 6);
  ctx.rotate(clamp(plane.roll, -0.7, 0.7) * 0.85);
  ctx.strokeStyle = '#eef4fa';
  ctx.lineWidth = 4;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-30, 8); ctx.lineTo(0, -4); ctx.lineTo(30, 8);
  ctx.stroke();
  ctx.restore();
  // Slip ball.
  const ballX = cols[0] + clamp(-plane.roll, -0.5, 0.5) * r * 0.9;
  ctx.strokeStyle = 'rgba(220,232,244,0.7)';
  ctx.lineWidth = 1.6;
  ctx.strokeRect(cols[0] - r * 0.52, rows[1] + r * 0.28, r * 1.04, 13);
  ctx.fillStyle = '#eef4fa';
  ctx.beginPath(); ctx.arc(ballX, rows[1] + r * 0.28 + 6.5, 5.4, 0, Math.PI * 2); ctx.fill();

  // Heading gyro with cardinal letters.
  gaugeFace(ctx, cols[1], rows[1], r, 'HEADING');
  const hdg = headingDegrees(plane.heading);
  ctx.save();
  ctx.translate(cols[1], rows[1]);
  ctx.rotate(-plane.heading);
  const cards = ['N', 'E', 'S', 'W'];
  for (let i = 0; i < 36; i++) {
    const a = i * Math.PI / 18 - Math.PI / 2;
    const major = i % 9 === 0;
    ctx.strokeStyle = major ? '#ffd23e' : 'rgba(220,232,244,0.8)';
    ctx.lineWidth = major ? 2.6 : 1.3;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * r * 0.78, Math.sin(a) * r * 0.78);
    ctx.lineTo(Math.cos(a) * r * 0.92, Math.sin(a) * r * 0.92);
    ctx.stroke();
    if (major) {
      ctx.fillStyle = '#ffd23e';
      ctx.font = '900 17px "Segoe UI", system-ui, sans-serif';
      ctx.save();
      ctx.translate(Math.cos(a) * r * 0.6, Math.sin(a) * r * 0.6);
      ctx.rotate(plane.heading);
      ctx.fillText(cards[i / 9], 0, 1);
      ctx.restore();
    }
  }
  ctx.restore();
  ctx.fillStyle = '#ff5147';
  ctx.beginPath();
  ctx.moveTo(cols[1] - 7, rows[1] - r + 2);
  ctx.lineTo(cols[1] + 7, rows[1] - r + 2);
  ctx.lineTo(cols[1], rows[1] - r + 15);
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#ffe1a0';
  ctx.font = '700 15px "Consolas", monospace';
  ctx.fillText(`${String(Math.round(hdg)).padStart(3, '0')}°`, cols[1], rows[1] + 4);

  // Vertical speed.
  gaugeFace(ctx, cols[2], rows[1], r, 'VS FT/MIN');
  gaugeTicks(ctx, cols[2], rows[1], r, 10, -Math.PI / 2, Math.PI * 1.7, 5);
  const vsFpm = plane.vspeed * 196.85;
  gaugeNeedle(ctx, cols[2], rows[1], r,
    -Math.PI / 2 + clamp(vsFpm / 2000, -0.85, 0.85) * Math.PI * 0.85,
    vsFpm < -700 ? '#ff5147' : '#7ee787');

  // Fuel and RPM stack on the right of the six-pack.
  const fx = 640;
  gaugeFace(ctx, fx, rows[0], 44, 'FUEL');
  gaugeTicks(ctx, fx, rows[0], 44, 8, GAUGE_START, GAUGE_SWEEP, 4);
  ctx.strokeStyle = '#ff5147';
  ctx.lineWidth = 5;
  ctx.beginPath(); ctx.arc(fx, rows[0], 44 * 0.86, gaugeAngle(0), gaugeAngle(0.14)); ctx.stroke();
  gaugeNeedle(ctx, fx, rows[0], 44, gaugeAngle(plane.fuel / 100),
    plane.fuel < 16 ? '#ff5147' : '#ffb347');
  gaugeFace(ctx, fx, rows[1], 44, 'RPM x100');
  gaugeTicks(ctx, fx, rows[1], 44, 12, GAUGE_START, GAUGE_SWEEP, 3);
  gaugeNeedle(ctx, fx, rows[1], 44, gaugeAngle(0.18 + plane.throttle * 0.74));
}

/** Yoke that rolls with the ailerons and pushes/pulls with pitch. */
function drawYoke(ctx, state, x, y) {
  const plane = state.plane;
  ctx.save();
  ctx.translate(x, y + plane.pitch * 46);
  ctx.rotate(plane.roll * 0.8);
  // Column.
  ctx.fillStyle = '#39424e';
  ctx.fillRect(-13, 6, 26, 86);
  ctx.fillStyle = '#232a33';
  ctx.fillRect(-13, 6, 8, 86);
  // Wheel rim: two horns and a centre hub with the roundel.
  ctx.strokeStyle = '#1d232c';
  ctx.lineWidth = 17;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(0, -6, 62, Math.PI * 0.92, Math.PI * 2.08);
  ctx.stroke();
  ctx.strokeStyle = '#39424e';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(0, -6, 62, Math.PI * 0.92, Math.PI * 2.08);
  ctx.stroke();
  for (const side of [-1, 1]) {
    ctx.fillStyle = '#1d232c';
    ctx.beginPath();
    ctx.roundRect(side * 62 - 13, -34, 26, 52, 11);
    ctx.fill();
  }
  ctx.fillStyle = '#2c3542';
  ctx.beginPath(); ctx.arc(0, -2, 27, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#8d99a8';
  ctx.lineWidth = 2.4;
  ctx.stroke();
  ctx.fillStyle = '#c93a30';
  ctx.beginPath(); ctx.arc(0, -2, 16, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#fff6e2';
  ctx.font = '900 15px "Segoe UI", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('✉', 0, -1);
  ctx.restore();
}

/** Full cockpit: windshield frame, glareshield, panel, yoke, quadrant. */
export function drawCockpit(ctx, state) {
  const plane = state.plane;
  const pal = state.route.palette;
  const panelY = 438;

  // Windshield pillars and top frame.
  ctx.fillStyle = '#1a212c';
  ctx.beginPath();
  ctx.moveTo(0, 0); ctx.lineTo(210, 0); ctx.lineTo(96, panelY + 40); ctx.lineTo(0, panelY + 90);
  ctx.closePath(); ctx.fill();
  ctx.beginPath();
  ctx.moveTo(W, 0); ctx.lineTo(W - 210, 0); ctx.lineTo(W - 96, panelY + 40); ctx.lineTo(W, panelY + 90);
  ctx.closePath(); ctx.fill();
  ctx.fillRect(0, 0, W, 34);
  ctx.fillStyle = '#232d3a';
  ctx.fillRect(0, 34, W, 7);
  // Centre post.
  ctx.fillStyle = 'rgba(26,33,44,0.92)';
  ctx.beginPath();
  ctx.moveTo(CX - 4, 34); ctx.lineTo(CX + 4, 34);
  ctx.lineTo(CX + 7, panelY); ctx.lineTo(CX - 7, panelY);
  ctx.closePath(); ctx.fill();
  // Glareshield and main panel.
  const shield = ctx.createLinearGradient(0, panelY - 26, 0, panelY + 34);
  shield.addColorStop(0, '#39424e');
  shield.addColorStop(1, '#171e28');
  ctx.fillStyle = shield;
  ctx.beginPath();
  ctx.moveTo(60, panelY + 46);
  ctx.quadraticCurveTo(CX, panelY - 44, W - 60, panelY + 46);
  ctx.lineTo(W, H); ctx.lineTo(0, H);
  ctx.closePath(); ctx.fill();
  const panel = ctx.createLinearGradient(0, panelY + 30, 0, H);
  panel.addColorStop(0, '#27313f');
  panel.addColorStop(1, '#121922');
  ctx.fillStyle = panel;
  ctx.fillRect(150, panelY + 26, W - 300, H - panelY - 26);
  ctx.strokeStyle = 'rgba(141,153,168,0.5)';
  ctx.lineWidth = 2;
  ctx.strokeRect(150, panelY + 26, W - 300, H - panelY - 26);
  // Panel screws.
  ctx.fillStyle = '#8d99a8';
  for (const [sx, sy] of [[168, panelY + 44], [W - 168, panelY + 44],
    [168, H - 18], [W - 168, H - 18], [CX, panelY + 44]]) {
    ctx.beginPath(); ctx.arc(sx, sy, 4, 0, Math.PI * 2); ctx.fill();
  }

  drawGauges(ctx, state, panelY + 6);

  // Warning lamps row above the gauges.
  const lamps = [
    ['STALL', plane.stalled, '#ff5147'],
    ['GEAR', plane.gearDown, '#53d769'],
    ['FUEL', plane.fuel < 16, '#ffb347'],
    ['BOOST', plane.boosting, '#6ee7ff'],
  ];
  lamps.forEach(([label, on, colour], i) => {
    const lx = 306 + i * 112, ly = panelY + 34;
    ctx.fillStyle = on ? colour : 'rgba(60,70,84,0.8)';
    if (on) {
      ctx.shadowColor = colour;
      ctx.shadowBlur = 14;
    }
    ctx.beginPath();
    ctx.roundRect(lx - 46, ly - 14, 92, 28, 6);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.fillStyle = on ? '#10161f' : '#9fb2c4';
    ctx.font = '900 14px "Segoe UI", system-ui, sans-serif';
    ctx.fillText(label, lx, ly + 1);
  });

  // Radio stack and switches on the right.
  const rx0 = 716;
  ctx.fillStyle = '#0d131c';
  ctx.beginPath();
  ctx.roundRect(rx0, panelY + 66, 160, 104, 9);
  ctx.fill();
  ctx.strokeStyle = 'rgba(141,153,168,0.55)';
  ctx.lineWidth = 1.6;
  ctx.stroke();
  ctx.fillStyle = '#7ee787';
  ctx.font = '700 21px "Consolas", monospace';
  ctx.textAlign = 'left';
  ctx.fillText('118.70', rx0 + 18, panelY + 98);
  ctx.fillStyle = '#ffb347';
  ctx.fillText('121.50', rx0 + 18, panelY + 130);
  ctx.fillStyle = '#9fb2c4';
  ctx.font = '700 11px "Segoe UI", system-ui, sans-serif';
  ctx.fillText('TWR', rx0 + 118, panelY + 98);
  ctx.fillText('GUARD', rx0 + 118, panelY + 130);
  for (let i = 0; i < 6; i++) {
    const sx = rx0 + 22 + i * 31, sy = panelY + 196;
    ctx.fillStyle = '#39424e';
    ctx.beginPath(); ctx.arc(sx, sy, 9, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = i % 2 ? '#53d769' : '#8d99a8';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(sx, sy + (i % 3 === 0 ? 12 : -12));
    ctx.stroke();
  }
  // Placard.
  ctx.fillStyle = '#c93a30';
  ctx.beginPath();
  ctx.roundRect(rx0, panelY + 238, 160, 34, 6);
  ctx.fill();
  ctx.fillStyle = '#fff6e2';
  ctx.font = '900 16px "Segoe UI", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('SUNDA COURIER', rx0 + 80, panelY + 256);

  // Throttle quadrant with lever position following the throttle.
  const qx = 918, qy = panelY + 210;
  ctx.fillStyle = '#1a212c';
  ctx.beginPath();
  ctx.roundRect(qx - 42, qy - 118, 84, 190, 12);
  ctx.fill();
  ctx.strokeStyle = 'rgba(141,153,168,0.55)';
  ctx.lineWidth = 1.6;
  ctx.stroke();
  ctx.strokeStyle = '#0a0f16';
  ctx.lineWidth = 9;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(qx, qy - 92); ctx.lineTo(qx, qy + 44);
  ctx.stroke();
  const leverY = lerp(qy + 44, qy - 92, plane.throttle);
  ctx.strokeStyle = '#8d99a8';
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.moveTo(qx, qy + 58); ctx.lineTo(qx, leverY);
  ctx.stroke();
  ctx.fillStyle = '#1d232c';
  ctx.beginPath(); ctx.arc(qx, leverY, 17, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#c93a30';
  ctx.beginPath(); ctx.arc(qx, leverY, 10, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#9fb2c4';
  ctx.font = '700 11px "Segoe UI", system-ui, sans-serif';
  ctx.fillText('THROTTLE', qx, qy + 86);

  drawYoke(ctx, state, 418, 694);

  // Nose and prop arc peeking over the glareshield.
  ctx.fillStyle = 'rgba(60,56,52,0.35)';
  ctx.beginPath();
  ctx.ellipse(CX, panelY - 6, 210, 30, 0, Math.PI, Math.PI * 2);
  ctx.fill();
  const noseGrad = ctx.createLinearGradient(CX - 60, 0, CX + 60, 0);
  noseGrad.addColorStop(0, '#b39a72');
  noseGrad.addColorStop(0.5, '#f4ead6');
  noseGrad.addColorStop(1, '#b39a72');
  ctx.fillStyle = noseGrad;
  ctx.beginPath();
  ctx.ellipse(CX, panelY + 16, 62, 30, 0, Math.PI, Math.PI * 2);
  ctx.fill();
  if (pal.night) {
    ctx.fillStyle = 'rgba(255,240,200,0.12)';
    ctx.beginPath();
    ctx.moveTo(CX - 30, panelY);
    ctx.lineTo(CX + 30, panelY);
    ctx.lineTo(CX + 260, 120);
    ctx.lineTo(CX - 260, 120);
    ctx.closePath(); ctx.fill();
  }
}

// --- weather overlay and scene assembly ----------------------------------------------

function drawRain(ctx, state) {
  const intensity = state.route.rain;
  if (!intensity) return;
  const count = Math.round(230 * intensity);
  ctx.strokeStyle = 'rgba(190,220,245,0.42)';
  ctx.lineWidth = 1.3;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (let i = 0; i < count; i++) {
    const seedX = hash2(i, 991) * (W + 220) - 110;
    const speed = 780 + hash2(i, 733) * 420;
    const y = ((hash2(i, 517) * H + state.t * speed) % (H + 60)) - 30;
    const x = seedX - y * 0.16;
    ctx.moveTo(x, y);
    ctx.lineTo(x - 7, y + 26);
  }
  ctx.stroke();
  // Droplets beading on the "glass" in cockpit view.
  if (state.view === 'cockpit') {
    for (let i = 0; i < 46; i++) {
      const x = hash2(i, 313) * W;
      const y = ((hash2(i, 271) * 430 + state.t * (14 + hash2(i, 199) * 30)) % 430);
      ctx.fillStyle = 'rgba(210,232,250,0.5)';
      ctx.beginPath(); ctx.arc(x, y, 1.6 + hash2(i, 167) * 2.2, 0, Math.PI * 2); ctx.fill();
    }
  }
}


/** Wingtip contrails curling behind the chase plane plus faint speed
 *  streaks at the frame edges — cinematic motion in a still frame. */
function drawContrails(ctx, state, cx, cy, scale) {
  const bank = clamp(state.plane.roll, -1, 1);
  for (const side of [-1, 1]) {
    const tipX = cx + side * 292 * scale;
    const tipY = cy + 26 * scale - side * bank * 120 * scale;
    for (let i = 0; i < 22; i++) {
      const f = i / 22;
      const x = tipX - side * f * f * 150 + Math.sin(state.t * 3 + f * 7 + side) * 9 * f;
      const y = tipY + f * 235 + f * f * 90;
      const r = (5 + f * 42) * scale;
      const a = 0.52 * (1 - f) * clamp(state.plane.speed / 70, 0.4, 1);
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, `rgba(240,246,252,${a})`);
      g.addColorStop(1, 'rgba(240,246,252,0)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    }
  }
  // Speed streaks rushing past the frame edges.
  const rush = clamp((state.plane.speed - 52) / 60, 0, 1);
  if (rush > 0.05) {
    ctx.strokeStyle = `rgba(235,244,252,${0.16 * rush})`;
    ctx.lineCap = 'round';
    for (let i = 0; i < 26; i++) {
      const edge = hash2(i, 601) < 0.5 ? 0 : 1;
      const y = hash2(i, 603) * H;
      const len = 40 + hash2(i, 605) * 110;
      const x = edge ? W - hash2(i, 607) * 190 : hash2(i, 607) * 190;
      ctx.lineWidth = 1 + hash2(i, 609) * 1.8;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + (edge ? len : -len), y + (y - CY) * 0.08);
      ctx.stroke();
    }
  }
}

/** Draw the whole world for one frame (HUD and menus live elsewhere). */
export function renderScene(ctx, state) {
  const cam = makeCamera(state.plane, state.view);
  const shake = state.plane.shake;
  ctx.save();
  if (shake > 0.02) {
    ctx.translate(
      Math.sin(state.t * 47) * shake * 7,
      Math.cos(state.t * 53) * shake * 6,
    );
  }
  drawSky(ctx, state, cam);
  drawTerrain(ctx, state, cam);
  drawCloudShadows(ctx, state, cam);
  drawRunway(ctx, state, cam);
  drawTrees(ctx, state, cam);
  drawHouses(ctx, state, cam);
  drawBoats(ctx, state, cam);
  drawLighthouse(ctx, state, cam);
  drawPlaneShadow(ctx, state, cam);
  drawVolcanoSmoke(ctx, state, cam);
  drawClouds(ctx, state, cam);
  drawPods(ctx, state, cam);
  drawRings(ctx, state, cam);
  drawBirds(ctx, state, cam);
  drawStorms(ctx, state, cam);
  drawExhaust(ctx, state, cam);
  if (state.view === 'chase') {
    const pitchOffset = clamp(state.plane.pitch, -0.6, 0.6) * 58;
    // On the title screen the plane poses right of the menu.
    const planeX = state.mode === 'title' ? 1010 : CX;
    const planeScale = state.mode === 'title' ? 0.92 : 1.02;
    drawContrails(ctx, state, planeX, 452 - pitchOffset, planeScale);
    drawAircraft(ctx, state, planeX, 452 - pitchOffset, planeScale);
  } else {
    drawCockpit(ctx, state);
  }
  ctx.restore();

  drawRain(ctx, state);
  // Lightning flash wash.
  if (state.lightning > 0.55) {
    ctx.fillStyle = `rgba(215,232,255,${(state.lightning - 0.55) * 0.5})`;
    ctx.fillRect(0, 0, W, H);
  }
  // Vignette to seat the scene.
  const vig = ctx.createRadialGradient(CX, CY, H * 0.42, CX, CY, H * 0.95);
  vig.addColorStop(0, 'rgba(0,0,0,0)');
  vig.addColorStop(1, 'rgba(4,8,16,0.34)');
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, W, H);
  // Split-tone cinematic grade: warm highlights, teal shadows, and a
  // whisper of film grain so flat areas never band.
  const grade = ctx.createLinearGradient(0, 0, 0, H);
  const night = state.route.palette.night;
  grade.addColorStop(0, night ? 'rgba(30,60,110,0.10)' : 'rgba(255,138,54,0.07)');
  grade.addColorStop(0.52, 'rgba(0,0,0,0)');
  grade.addColorStop(1, night ? 'rgba(2,10,26,0.16)' : 'rgba(0,58,82,0.10)');
  ctx.fillStyle = grade;
  ctx.fillRect(0, 0, W, H);
  const grainSeed = Math.floor(state.t * 12);
  ctx.fillStyle = 'rgba(255,255,255,0.028)';
  for (let i = 0; i < 420; i++) {
    ctx.fillRect(hash2(i, grainSeed + 701) * W, hash2(i, grainSeed + 703) * H, 1.4, 1.4);
  }
}
