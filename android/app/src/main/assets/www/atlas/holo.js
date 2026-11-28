// 3D holographic point-cloud mascot renderer & choreography.
// Ported faithfully from GVI/gvi_painel-os-shell/src/copilot/mascotes-holo.ts & mascot-choreography.ts.

const PALETTES = {
  gvi: {
    primary: [16, 185, 129],
    accent: [217, 119, 87],
    highlight: [167, 243, 208],
    ring: 'rgba(16,185,129,0.28)',
    glow: 'rgba(16,185,129,0.22)',
  },
  atlas: {
    primary: [255, 106, 43],
    accent: [56, 189, 248],
    highlight: [254, 215, 170],
    ring: 'rgba(255,106,43,0.32)',
    glow: 'rgba(255,106,43,0.24)',
  },
};

function hash(n) {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

function buildAtlasCloud() {
  const pts = [];
  // Head & expressive brow/cheeks (sphere + contoured halo)
  for (let i = 0; i < 190; i++) {
    const u = hash(i * 1.13);
    const v = hash(i * 2.41);
    const theta = u * Math.PI * 2;
    const phi = Math.acos(2 * v - 1);
    const r = 0.42;
    const x = r * Math.sin(phi) * Math.cos(theta);
    const y = r * Math.cos(phi) - 0.16;
    const z = r * Math.sin(phi) * Math.sin(theta) * 0.9;
    pts.push({ x, y, z, kind: 'body', phase: i * 0.17 });
  }
  // Hair crown / orbital crest
  for (let i = 0; i < 95; i++) {
    const t = (i / 95) * Math.PI * 2;
    const r = 0.56 + 0.04 * Math.sin(t * 3);
    pts.push({ x: Math.cos(t) * r, y: -0.34 + Math.sin(t * 2) * 0.06, z: Math.sin(t) * r * 0.75, kind: 'accent', phase: t });
  }
  // Shoulders / cape silhouette
  for (let i = 0; i < 155; i++) {
    const u = hash(i * 3.71 + 40);
    const v = hash(i * 5.19 + 90);
    const ang = u * Math.PI * 2;
    const h = v; // 0..1 downward
    const rad = 0.24 + h * 0.44;
    pts.push({ x: Math.cos(ang) * rad, y: 0.26 + h * 0.58, z: Math.sin(ang) * rad * 0.62, kind: 'body', phase: i * 0.21 });
  }
  // Floating collar ring
  for (let i = 0; i < 64; i++) {
    const a = (i / 64) * Math.PI * 2;
    pts.push({ x: Math.cos(a) * 0.72, y: 0.42, z: Math.sin(a) * 0.72, kind: 'ring', phase: a });
  }
  return pts;
}

function buildSeloCloud() {
  const pts = [];
  // Faceted GVI icosahedral emblem + dual rings
  const phi = (1 + Math.sqrt(5)) / 2;
  const verts = [
    [-1, phi, 0], [1, phi, 0], [-1, -phi, 0], [1, -phi, 0],
    [0, -1, phi], [0, 1, phi], [0, -1, -phi], [0, 1, -phi],
    [phi, 0, -1], [phi, 0, 1], [-phi, 0, -1], [-phi, 0, 1],
  ].map(([x, y, z]) => {
    const l = Math.hypot(x, y, z) / 0.62;
    return [x / l, y / l, z / l];
  });
  for (let i = 0; i < verts.length; i++) {
    for (let j = i + 1; j < verts.length; j++) {
      const d = Math.hypot(verts[i][0] - verts[j][0], verts[i][1] - verts[j][1], verts[i][2] - verts[j][2]);
      if (d < 0.72) {
        for (let k = 0; k <= 9; k++) {
          const t = k / 9;
          pts.push({
            x: verts[i][0] + (verts[j][0] - verts[i][0]) * t,
            y: verts[i][1] + (verts[j][1] - verts[i][1]) * t,
            z: verts[i][2] + (verts[j][2] - verts[i][2]) * t,
            kind: k === 0 || k === 9 ? 'accent' : 'body',
            phase: (i + j + k) * 0.23,
          });
        }
      }
    }
  }
  // Equator & meridian orbits
  for (let i = 0; i < 84; i++) {
    const a = (i / 84) * Math.PI * 2;
    pts.push({ x: Math.cos(a) * 0.84, y: Math.sin(a) * 0.16, z: Math.sin(a) * 0.84, kind: 'ring', phase: a });
  }
  return pts;
}

function buildRosaCloud() {
  const pts = [];
  // 8-point compass rose (Dona Rosa)
  for (let tip = 0; tip < 8; tip++) {
    const a = (tip / 8) * Math.PI * 2;
    const major = tip % 2 === 0;
    const len = major ? 0.88 : 0.56;
    const steps = major ? 28 : 18;
    for (let s = 1; s <= steps; s++) {
      const f = s / steps;
      const spread = (1 - f) * (major ? 0.12 : 0.08);
      for (const side of [-1, 0, 1]) {
        const px = Math.cos(a) * len * f - Math.sin(a) * spread * side;
        const py = Math.sin(a) * len * f + Math.cos(a) * spread * side;
        const pz = (1 - f) * (major ? 0.22 : 0.12) * (side === 0 ? 1 : -0.6);
        pts.push({ x: px, y: py, z: pz, kind: major && f > 0.72 ? 'accent' : 'body', phase: a + f });
      }
    }
  }
  // Outer gimbal ring
  for (let i = 0; i < 90; i++) {
    const a = (i / 90) * Math.PI * 2;
    pts.push({ x: Math.cos(a) * 0.82, y: Math.sin(a) * 0.82, z: Math.sin(a * 2) * 0.12, kind: 'ring', phase: a });
  }
  return pts;
}

const CLOUDS = {
  atlas: buildAtlasCloud(),
  selo: buildSeloCloud(),
  rosa: buildRosaCloud(),
};

/** Draws the crisp animated mascot glyph inside the 58x58 bottom-right FAB. */
export function drawFabMascotGlyph(ctx, size, mascotId, paletteId, timeSec, mood = 'ready') {
  const pal = PALETTES[paletteId] || PALETTES.gvi;
  const cx = size / 2;
  const cy = size / 2;
  ctx.clearRect(0, 0, size, size);

  // Subtle holographic halo
  const grad = ctx.createRadialGradient(cx, cy, 2, cx, cy, size * 0.48);
  grad.addColorStop(0, `rgba(${pal.primary[0]},${pal.primary[1]},${pal.primary[2]},0.30)`);
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const cloud = CLOUDS[mascotId] || CLOUDS.atlas;
  const rotY = timeSec * (mood === 'thinking' ? 1.55 : mood === 'speaking' ? 0.95 : 0.55);
  const rotX = Math.sin(timeSec * 0.9) * 0.22;
  const cosY = Math.cos(rotY), sinY = Math.sin(rotY);
  const cosX = Math.cos(rotX), sinX = Math.sin(rotX);
  const scale = size * 0.36;

  // Render sampled subset for razor-sharp 58px icon
  for (let i = 0; i < cloud.length; i += 2) {
    const p = cloud[i];
    const rx = p.x * cosY + p.z * sinY;
    const rz0 = -p.x * sinY + p.z * cosY;
    const ry = p.y * cosX - rz0 * sinX;
    const rz = p.y * sinX + rz0 * cosX;
    const persp = 2.4 / (2.4 - rz);
    const sx = cx + rx * scale * persp;
    const sy = cy + ry * scale * persp;
    const alpha = Math.max(0.18, Math.min(1, (rz + 1.1) / 1.9));
    const rgb = p.kind === 'accent' ? pal.accent : p.kind === 'ring' ? pal.highlight : pal.primary;
    ctx.fillStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha.toFixed(2)})`;
    const r = (p.kind === 'accent' ? 1.45 : 1.15) * persp;
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.fill();
  }
}

/** Full holographic stage renderer for the opened MascotCopilot dialog. */
export function createHoloRenderer(canvas, getOptions) {
  const ctx = canvas.getContext('2d');
  let raf = 0;
  let running = false;
  let pointerX = 0;
  let pointerY = 0;
  let smoothX = 0;
  let smoothY = 0;
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false;

  const resize = () => {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(120, Math.round(rect.width));
    const h = Math.max(100, Math.round(rect.height));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { w, h };
  };

  const renderFrame = (nowMs) => {
    if (!running) return;
    const { w, h } = resize();
    const t = reducedMotion ? 0.6 : nowMs * 0.001;
    const { mascotId = 'atlas', paletteId = 'gvi', mood = 'ready' } = getOptions();
    const pal = PALETTES[paletteId] || PALETTES.gvi;
    const cloud = CLOUDS[mascotId] || CLOUDS.atlas;

    smoothX += (pointerX - smoothX) * 0.09;
    smoothY += (pointerY - smoothY) * 0.09;

    ctx.clearRect(0, 0, w, h);
    const cx = w * 0.5;
    const cy = h * 0.50;
    const scale = Math.min(w, h) * 0.37;

    // Projection pedestal glow
    const ped = ctx.createRadialGradient(cx, h * 0.86, 4, cx, h * 0.86, scale * 1.15);
    ped.addColorStop(0, pal.glow);
    ped.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = ped;
    ctx.fillRect(0, 0, w, h);

    // Subtle scanline rings
    ctx.strokeStyle = pal.ring;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.ellipse(cx, h * 0.84, scale * 0.72, scale * 0.16, 0, 0, Math.PI * 2);
    ctx.stroke();

    // Speaking / thinking energy wave
    if (mood === 'speaking' || mood === 'thinking') {
      const pulse = 0.5 + 0.5 * Math.sin(t * (mood === 'speaking' ? 7.5 : 4.2));
      ctx.strokeStyle = `rgba(${pal.accent[0]},${pal.accent[1]},${pal.accent[2]},${(0.18 + pulse * 0.34).toFixed(2)})`;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.ellipse(cx, cy, scale * (0.95 + pulse * 0.14), scale * (0.95 + pulse * 0.14), 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    const spinSpeed = mood === 'thinking' ? 1.4 : mood === 'speaking' ? 0.85 : 0.42;
    const rotY = t * spinSpeed + smoothX * 0.55;
    const rotX = Math.sin(t * 0.7) * 0.14 - smoothY * 0.35;
    const bob = Math.sin(t * 2.1) * (mood === 'speaking' ? 0.045 : 0.025);
    const cosY = Math.cos(rotY), sinY = Math.sin(rotY);
    const cosX = Math.cos(rotX), sinX = Math.sin(rotX);

    const projected = [];
    for (let i = 0; i < cloud.length; i++) {
      const p = cloud[i];
      let px = p.x, py = p.y + bob, pz = p.z;
      if (mood === 'speaking') {
        const wave = 1 + Math.sin(t * 9 + p.phase) * 0.045;
        px *= wave; pz *= wave;
      } else if (mood === 'thinking' && p.kind === 'ring') {
        const a = t * 1.8;
        const nx = px * Math.cos(a) - pz * Math.sin(a);
        const nz = px * Math.sin(a) + pz * Math.cos(a);
        px = nx; pz = nz;
      }
      const rx = px * cosY + pz * sinY;
      const rz0 = -px * sinY + pz * cosY;
      const ry = py * cosX - rz0 * sinX;
      const rz = py * sinX + rz0 * cosX;
      const persp = 2.6 / (2.6 - rz);
      projected.push({
        sx: cx + rx * scale * persp,
        sy: cy + ry * scale * persp,
        z: rz,
        persp,
        kind: p.kind,
      });
    }

    projected.sort((a, b) => a.z - b.z);
    for (let i = 0; i < projected.length; i++) {
      const pt = projected[i];
      const alpha = Math.max(0.14, Math.min(0.98, (pt.z + 1.05) / 1.85));
      const rgb = pt.kind === 'accent' ? pal.accent : pt.kind === 'ring' ? pal.highlight : pal.primary;
      ctx.fillStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha.toFixed(2)})`;
      const r = (pt.kind === 'accent' ? 1.85 : pt.kind === 'ring' ? 1.25 : 1.55) * pt.persp;
      ctx.beginPath();
      ctx.arc(pt.sx, pt.sy, r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Expressive holographic eyes for Srta. Atlas (facing viewer subtly)
    if (mascotId === 'atlas') {
      const eyeY = cy - scale * 0.16 + bob * scale;
      const eyeSpread = scale * 0.14;
      const blink = Math.sin(t * 0.65) > 0.97 ? 0.25 : 1;
      const eyeOffX = smoothX * 6;
      const eyeOffY = smoothY * 4;
      ctx.fillStyle = `rgba(${pal.highlight[0]},${pal.highlight[1]},${pal.highlight[2]},0.95)`;
      for (const side of [-1, 1]) {
        ctx.beginPath();
        ctx.ellipse(cx + side * eyeSpread + eyeOffX, eyeY + eyeOffY, 2.7, 3.2 * blink, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      if (mood === 'speaking') {
        const mouthH = 2 + Math.abs(Math.sin(t * 14)) * 4.5;
        ctx.strokeStyle = `rgba(${pal.accent[0]},${pal.accent[1]},${pal.accent[2]},0.9)`;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.ellipse(cx + eyeOffX * 0.6, eyeY + scale * 0.12 + eyeOffY * 0.5, 5.5, mouthH, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    if (!reducedMotion) raf = requestAnimationFrame(renderFrame);
  };

  return {
    start() {
      if (running) return;
      running = true;
      raf = requestAnimationFrame(renderFrame);
    },
    stop() {
      running = false;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    },
    setPointer(nx, ny) {
      pointerX = Math.max(-1, Math.min(1, nx));
      pointerY = Math.max(-1, Math.min(1, ny));
    },
    redrawOnce() {
      if (!running) {
        running = true;
        renderFrame(performance.now());
        running = false;
      }
    },
  };
}
