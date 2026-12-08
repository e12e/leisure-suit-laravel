/**
 * Atmosphere particle simulation, entity vector markers, and Film-Noir
 * atmospheric grading passes.
 */

import { inferPropIcon, renderPropClipart } from "../visuals.js";
import {
  DEFAULT_STAGE_WIDTH,
  DEFAULT_STAGE_HEIGHT,
  clamp,
  resolvePositiveDimension,
  setCtxProp,
  readCtxProp,
  callCtxMethod,
  computeHotspotOverlayRect,
  resolveEntitySpriteMeta,
} from "./assets.js";
import { computeDepthScale } from "./sprite.js";

/**
 * Create initial deterministic particle state for an effect preset.
 */
export function createParticles(
  effectConfig,
  width = DEFAULT_STAGE_WIDTH,
  height = DEFAULT_STAGE_HEIGHT,
  rng = Math.random,
) {
  if (!effectConfig || typeof effectConfig !== "object") {
    return [];
  }
  const safeW = resolvePositiveDimension(width, DEFAULT_STAGE_WIDTH);
  const safeH = resolvePositiveDimension(height, DEFAULT_STAGE_HEIGHT);
  const sampleRng = typeof rng === "function" ? rng : Math.random;
  const count = Math.max(0, Number(effectConfig.count) || 0);
  const type = effectConfig.type || "paper-motes";
  const particles = [];

  for (let i = 0; i < count; i += 1) {
    const r1 = sampleRng();
    const r2 = sampleRng();
    const r3 = sampleRng();
    const r4 = sampleRng();
    if (type === "rain") {
      particles.push({
        type,
        x: r1 * safeW,
        y: r2 * safeH,
        length: 14 + r3 * 14,
        speedScale: 0.75 + r4 * 0.5,
        alpha: 0.35 + r3 * 0.55,
        accent: r4 > 0.82,
        ripplePhase: r2,
      });
    } else if (type === "neon-bar") {
      particles.push({
        type,
        x: r1 * safeW,
        y: r2 * (safeH * 0.78),
        radius: 1.5 + r3 * 3.2,
        phase: r4 * Math.PI * 2,
        vx: (r3 - 0.5) * 12,
        vy: -4 - r4 * 10,
        accent: i % 3 === 0,
      });
    } else if (type === "vip-shimmer") {
      particles.push({
        type,
        x: r1 * safeW,
        y: r2 * safeH,
        radius: 1.5 + r3 * 2.5,
        phase: r4 * Math.PI * 2,
        vx: (r3 - 0.5) * 8,
        vy: -(6 + r4 * 14),
        accent: i % 4 === 0,
      });
    } else if (type === "network-pulse") {
      particles.push({
        type,
        x: r1 * safeW,
        y: r2 * (safeH * 0.78),
        radius: 2 + r3 * 2.5,
        phase: r4 * Math.PI * 2,
        vx: (r3 - 0.5) * 20,
        vy: (r4 - 0.5) * 12,
        accent: i % 3 === 0,
      });
    } else {
      // paper-motes and generic ambient dust
      particles.push({
        type,
        x: r1 * safeW,
        y: r2 * safeH,
        radius: 1.2 + r3 * 2.2,
        phase: r4 * Math.PI * 2,
        vx: (r3 - 0.5) * 10,
        vy: -3 - r4 * 8,
        accent: i % 3 === 0,
      });
    }
  }
  return particles;
}

function wrapPositiveMod(value, span) {
  if (!Number.isFinite(value) || !Number.isFinite(span) || span <= 0) {
    return 0;
  }
  return ((value % span) + span) % span;
}

/**
 * Purely advance particles by dtSec seconds. Returns a new array of particle states.
 */
export function stepParticles(
  particles,
  effectConfig,
  dtSec,
  width = DEFAULT_STAGE_WIDTH,
  height = DEFAULT_STAGE_HEIGHT,
) {
  if (!Array.isArray(particles) || particles.length === 0 || !effectConfig) {
    return [];
  }
  const dt = clamp(dtSec, 0, 0.25);
  const type = effectConfig.type || "paper-motes";
  const rawSpeed = Number(effectConfig.speed);
  const speed = Number.isFinite(rawSpeed) ? rawSpeed : 18;
  const safeW = resolvePositiveDimension(width, DEFAULT_STAGE_WIDTH);
  const safeH = resolvePositiveDimension(height, DEFAULT_STAGE_HEIGHT);

  if (type === "rain") {
    const rawAngle = Number(effectConfig.angleDeg);
    const angleRad = ((Number.isFinite(rawAngle) ? rawAngle : 12) * Math.PI) / 180;
    const sinA = Math.sin(angleRad);
    const cosA = Math.cos(angleRad);
    const nextParticles = [];

    for (let i = 0; i < particles.length; i += 1) {
      const p = particles[i];
      if (!p || typeof p !== "object") {
        continue;
      }
      const speedScale = Number.isFinite(p.speedScale) ? p.speedScale : 1;
      const dist = speed * speedScale * dt;
      const rawX = (Number.isFinite(p.x) ? p.x : 0) - sinA * dist;
      const rawY = (Number.isFinite(p.y) ? p.y : 0) + cosA * dist;
      const nx = wrapPositiveMod(rawX, safeW);
      const ny = wrapPositiveMod(rawY, safeH);
      const prevRipple = Number.isFinite(p.ripplePhase) ? p.ripplePhase : 0;
      nextParticles.push({
        ...p,
        x: nx,
        y: ny,
        ripplePhase: wrapPositiveMod(prevRipple + dt * 1.4, 1),
      });
    }
    return nextParticles;
  }

  const rawFlicker = Number(effectConfig.flickerHz);
  const rawPulse = Number(effectConfig.pulseHz);
  const freq =
    Number.isFinite(rawFlicker) && rawFlicker > 0
      ? rawFlicker
      : Number.isFinite(rawPulse) && rawPulse > 0
        ? rawPulse
        : 0.7;
  const phaseStep = dt * freq * Math.PI * 2;
  const twoPi = Math.PI * 2;
  const nextParticles = [];

  for (let i = 0; i < particles.length; i += 1) {
    const p = particles[i];
    if (!p || typeof p !== "object") {
      continue;
    }
    const speedFactor = speed / 18;
    const vx = Number.isFinite(p.vx) ? p.vx : 0;
    const vy = Number.isFinite(p.vy) ? p.vy : 0;
    const rawX = (Number.isFinite(p.x) ? p.x : 0) + vx * speedFactor * dt;
    const rawY = (Number.isFinite(p.y) ? p.y : 0) + vy * speedFactor * dt;
    const nx = wrapPositiveMod(rawX, safeW);
    const ny = wrapPositiveMod(rawY, safeH);

    const prevPhase = Number.isFinite(p.phase) ? p.phase : 0;
    nextParticles.push({
      ...p,
      x: nx,
      y: ny,
      phase: wrapPositiveMod(prevPhase + phaseStep, twoPi),
    });
  }
  return nextParticles;
}

export function renderParticles(ctx, particles, effectConfig, width, height, reducedMotion) {
  if (
    !ctx ||
    typeof ctx !== "object" ||
    Object.isFrozen(ctx) ||
    !Array.isArray(particles) ||
    particles.length === 0 ||
    !effectConfig
  ) {
    return;
  }
  const safeHeight = resolvePositiveDimension(height, DEFAULT_STAGE_HEIGHT);
  const type = effectConfig.type || "paper-motes";
  const primaryColor = effectConfig.color || "rgba(255, 255, 255, 0.25)";
  const accentColor = effectConfig.accentColor || primaryColor;

  callCtxMethod(ctx, "save");

  if (type === "rain") {
    const rawAngle = Number(effectConfig.angleDeg);
    const angleRad = ((Number.isFinite(rawAngle) ? rawAngle : 12) * Math.PI) / 180;
    const sinA = Math.sin(angleRad);
    const cosA = Math.cos(angleRad);

    if (reducedMotion) {
      // Static calm rain mist without jarring motion streaks
      setCtxProp(ctx, "fillStyle", primaryColor);
      for (let i = 0; i < particles.length; i += 3) {
        const p = particles[i];
        if (!p || typeof p !== "object" || !Number.isFinite(p.x) || !Number.isFinite(p.y)) {
          continue;
        }
        callCtxMethod(ctx, "beginPath");
        callCtxMethod(ctx, "arc", p.x, p.y, 1.5, 0, Math.PI * 2);
        callCtxMethod(ctx, "fill");
      }
      callCtxMethod(ctx, "restore");
      return;
    }

    setCtxProp(ctx, "lineWidth", 1.5);
    for (const p of particles) {
      if (!p || typeof p !== "object" || !Number.isFinite(p.x) || !Number.isFinite(p.y)) {
        continue;
      }
      const len = Number.isFinite(p.length) && p.length > 0 ? p.length : 14;
      const endX = p.x - sinA * len;
      const endY = p.y + cosA * len;
      if (!Number.isFinite(endX) || !Number.isFinite(endY)) {
        continue;
      }
      setCtxProp(ctx, "strokeStyle", p.accent ? accentColor : primaryColor);
      callCtxMethod(ctx, "beginPath");
      callCtxMethod(ctx, "moveTo", p.x, p.y);
      callCtxMethod(ctx, "lineTo", endX, endY);
      callCtxMethod(ctx, "stroke");

      const ripplePhase = Number.isFinite(p.ripplePhase) ? p.ripplePhase : 1;
      if (
        effectConfig.puddleRipples &&
        p.y > safeHeight * 0.76 &&
        ripplePhase >= 0 &&
        ripplePhase < 0.25
      ) {
        const radius = 3 + ripplePhase * 28;
        if (Number.isFinite(radius) && radius > 0) {
          callCtxMethod(ctx, "beginPath");
          callCtxMethod(ctx, "arc", p.x, p.y, radius, 0, Math.PI * 2);
          callCtxMethod(ctx, "stroke");
        }
      }
    }
    callCtxMethod(ctx, "restore");
    return;
  }

  for (let i = 0; i < particles.length; i += 1) {
    const p = particles[i];
    if (!p || typeof p !== "object" || !Number.isFinite(p.x) || !Number.isFinite(p.y)) {
      continue;
    }
    const rawPhase = Number.isFinite(p.phase) ? p.phase : 0;
    const pulse = reducedMotion ? 0.65 : 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(rawPhase));
    const alpha = readCtxProp(ctx, "globalAlpha");
    if (typeof alpha === "number" || alpha === undefined) {
      setCtxProp(ctx, "globalAlpha", clamp(pulse, 0.15, 0.9));
    }
    const radius = Number.isFinite(p.radius) && p.radius > 0 ? p.radius : 2;
    setCtxProp(ctx, "fillStyle", p.accent ? accentColor : primaryColor);
    callCtxMethod(ctx, "beginPath");
    callCtxMethod(ctx, "arc", p.x, p.y, radius, 0, Math.PI * 2);
    callCtxMethod(ctx, "fill");

    if (type === "network-pulse" && !reducedMotion && i % 5 === 0) {
      const ringRadius = radius + 4 + pulse * 6;
      if (Number.isFinite(ringRadius) && ringRadius > 0) {
        setCtxProp(ctx, "strokeStyle", accentColor);
        setCtxProp(ctx, "lineWidth", 1);
        callCtxMethod(ctx, "beginPath");
        callCtxMethod(ctx, "arc", p.x, p.y, ringRadius, 0, Math.PI * 2);
        callCtxMethod(ctx, "stroke");
      }
    }
  }

  callCtxMethod(ctx, "restore");
}

export function renderEntityMarkers(
  ctx,
  entities,
  roomHotspots,
  roomConfig,
  width,
  height,
  graphicsStyle = "sci",
  spriteContext = null,
) {
  if (!ctx || typeof ctx !== "object" || Object.isFrozen(ctx) || !Array.isArray(entities) || entities.length === 0) {
    return;
  }
  const safeWidth = resolvePositiveDimension(width, DEFAULT_STAGE_WIDTH);
  const safeHeight = resolvePositiveDimension(height, DEFAULT_STAGE_HEIGHT);
  const accent = roomConfig?.palette?.accent || "#ffbe55";
  const isProceduralRoom = Boolean(roomConfig?.procedural);
  const manifest = spriteContext?.manifest || null;
  const entitySpriteImages = spriteContext?.entitySpriteImages || null;
  callCtxMethod(ctx, "save");
  let fallbackIndex = 0;
  for (const thing of entities) {
    const staticHs =
      thing?.id &&
      roomHotspots &&
      typeof thing.id === "string" &&
      Object.prototype.hasOwnProperty.call(roomHotspots, thing.id)
        ? roomHotspots[thing.id]
        : null;
    const hasStatic = Boolean(
      staticHs &&
        Number.isFinite(staticHs.x) &&
        Number.isFinite(staticHs.y) &&
        Number.isFinite(staticHs.w) &&
        Number.isFinite(staticHs.h),
    );
    const rect = computeHotspotOverlayRect(thing, roomHotspots, fallbackIndex);
    if (!hasStatic) {
      fallbackIndex += 1;
    }
    const cx = ((rect.x + rect.w / 2) / 100) * safeWidth;
    const cy = ((rect.y + rect.h / 2) / 100) * safeHeight;
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
      continue;
    }
    const spriteMeta = manifest ? resolveEntitySpriteMeta(manifest, thing, graphicsStyle) : null;
    const spriteImg = spriteMeta?.src && entitySpriteImages ? entitySpriteImages.get(spriteMeta.src) : null;
    if (spriteMeta && spriteImg) {
      const scale = computeDepthScale(rect.y + rect.h / 2, roomConfig?.walkBounds);
      const displayScale = Number.isFinite(Number(spriteMeta.displayScale))
        ? Number(spriteMeta.displayScale)
        : 1;
      const sw = Number.isFinite(Number(spriteMeta.frameWidth)) ? Number(spriteMeta.frameWidth) : 64;
      const sh = Number.isFinite(Number(spriteMeta.frameHeight)) ? Number(spriteMeta.frameHeight) : 64;
      const dw = sw * scale * displayScale;
      const dh = sh * scale * displayScale;
      const ax = Number.isFinite(Number(spriteMeta.anchor?.x)) ? Number(spriteMeta.anchor.x) : 0.5;
      const ay = Number.isFinite(Number(spriteMeta.anchor?.y)) ? Number(spriteMeta.anchor.y) : 0.5;
      callCtxMethod(ctx, "drawImage", spriteImg, 0, 0, sw, sh, cx - dw * ax, cy - dh * ay, dw, dh);
      continue;
    }
    if (isProceduralRoom || thing?.props?.icon || thing?.properties?.icon || spriteMeta) {
      const iconKey = inferPropIcon(thing);
      const scale = computeDepthScale(rect.y + rect.h / 2, roomConfig?.walkBounds);
      renderPropClipart(ctx, iconKey, cx, cy, scale, graphicsStyle, thing?.name || "");
      continue;
    }
    setCtxProp(ctx, "fillStyle", accent);
    const alpha = readCtxProp(ctx, "globalAlpha");
    if (typeof alpha === "number" || alpha === undefined) {
      setCtxProp(ctx, "globalAlpha", 0.28);
    }
    callCtxMethod(ctx, "beginPath");
    callCtxMethod(ctx, "arc", cx, cy, 4, 0, Math.PI * 2);
    callCtxMethod(ctx, "fill");
  }
  callCtxMethod(ctx, "restore");
}

function addGradientStop(grad, offset, color) {
  if (grad && typeof grad.addColorStop === "function") {
    grad.addColorStop(offset, color);
  }
}

/**
 * Dreamy Blade Runner atmospheric pass: haze, horizontal anamorphic bloom,
 * optional sweeping penthouse searchlight, and subtle 35mm noir vignette.
 */
export function renderNoirCinematicGrade(
  ctx,
  width,
  height,
  roomConfig,
  effectConfig,
  nowMs = 0,
  reducedMotion = false,
) {
  if (!ctx || typeof ctx !== "object" || Object.isFrozen(ctx)) {
    return;
  }
  const safeW = resolvePositiveDimension(width, DEFAULT_STAGE_WIDTH);
  const safeH = resolvePositiveDimension(height, DEFAULT_STAGE_HEIGHT);
  const atmo = effectConfig?.noirAtmosphere || {};
  const hazeColor = atmo.hazeColor || "rgba(18, 52, 74, 0.20)";
  const bloomColor = atmo.bloomColor || "rgba(255, 188, 94, 0.18)";
  const bloomCenterY = clamp(atmo.bloomY ?? 0.36, 0.15, 0.75) * safeH;
  const vignetteAlpha = clamp(atmo.vignetteAlpha ?? 0.44, 0.1, 0.75);
  const createLinearGrad = readCtxProp(ctx, "createLinearGradient");
  const createRadialGrad = readCtxProp(ctx, "createRadialGradient");

  callCtxMethod(ctx, "save");

  // 1. Soft teal/slate atmospheric ground mist rising over lower background
  if (typeof createLinearGrad === "function") {
    const hazeGrad = createLinearGrad.call(ctx, 0, safeH * 0.28, 0, safeH);
    addGradientStop(hazeGrad, 0, "rgba(10, 22, 34, 0)");
    addGradientStop(hazeGrad, 0.6, hazeColor);
    addGradientStop(hazeGrad, 1, "rgba(6, 10, 18, 0.14)");
    setCtxProp(ctx, "fillStyle", hazeGrad);
  } else {
    setCtxProp(ctx, "fillStyle", hazeColor);
  }
  callCtxMethod(ctx, "fillRect", 0, safeH * 0.28, safeW, safeH * 0.72);

  // 2. Subtle horizontal anamorphic light flare / halation band
  const prevComp = readCtxProp(ctx, "globalCompositeOperation");
  setCtxProp(ctx, "globalCompositeOperation", "screen");
  if (typeof createLinearGrad === "function") {
    const bandHalf = safeH * 0.085;
    const bloomGrad = createLinearGrad.call(
      ctx,
      0,
      bloomCenterY - bandHalf,
      0,
      bloomCenterY + bandHalf,
    );
    addGradientStop(bloomGrad, 0, "rgba(0, 0, 0, 0)");
    addGradientStop(bloomGrad, 0.5, bloomColor);
    addGradientStop(bloomGrad, 1, "rgba(0, 0, 0, 0)");
    setCtxProp(ctx, "fillStyle", bloomGrad);
    callCtxMethod(ctx, "fillRect", 0, bloomCenterY - bandHalf, safeW, bandHalf * 2);
  }

  // 3. Optional slow Blade Runner searchlight cone (e.g. penthouse skyline)
  if (atmo.searchlight) {
    const sway = reducedMotion ? 0 : Math.sin((Number(nowMs) || 0) / 2600) * (safeW * 0.12);
    const originX = safeW * 0.62;
    const originY = safeH * 0.74;
    const tipX = safeW * 0.44 + sway;
    setCtxProp(ctx, "fillStyle", "rgba(125, 211, 252, 0.09)");
    callCtxMethod(ctx, "beginPath");
    callCtxMethod(ctx, "moveTo", originX - 24, originY);
    callCtxMethod(ctx, "lineTo", tipX - 110, 0);
    callCtxMethod(ctx, "lineTo", tipX + 70, 0);
    callCtxMethod(ctx, "lineTo", originX + 24, originY);
    callCtxMethod(ctx, "closePath");
    callCtxMethod(ctx, "fill");
  }

  // 3b. Warm upper-left sodium-vapor streetlight halo (90s LA Street-Noir)
  if (typeof createRadialGrad === "function") {
    const sodiumGrad = createRadialGrad.call(
      ctx,
      safeW * 0.14,
      safeH * 0.14,
      4,
      safeW * 0.14,
      safeH * 0.14,
      safeW * 0.36,
    );
    addGradientStop(sodiumGrad, 0, "rgba(255, 174, 66, 0.14)");
    addGradientStop(sodiumGrad, 0.55, "rgba(255, 140, 42, 0.05)");
    addGradientStop(sodiumGrad, 1, "rgba(0, 0, 0, 0)");
    setCtxProp(ctx, "fillStyle", sodiumGrad);
    callCtxMethod(ctx, "fillRect", 0, 0, safeW * 0.55, safeH * 0.55);
  }

  // 3c. Wet-asphalt reflection streaks along lower street band
  if (typeof createLinearGrad === "function") {
    const asphaltGrad = createLinearGrad.call(
      ctx,
      0,
      safeH * 0.78,
      0,
      safeH * 0.96,
    );
    addGradientStop(asphaltGrad, 0, "rgba(114, 222, 252, 0.08)");
    addGradientStop(asphaltGrad, 0.5, "rgba(255, 174, 66, 0.06)");
    addGradientStop(asphaltGrad, 1, "rgba(4, 8, 15, 0)");
    setCtxProp(ctx, "fillStyle", asphaltGrad);
    callCtxMethod(ctx, "fillRect", 0, safeH * 0.78, safeW, safeH * 0.18);
  }

  if (prevComp !== undefined) {
    setCtxProp(ctx, "globalCompositeOperation", prevComp);
  } else {
    setCtxProp(ctx, "globalCompositeOperation", "source-over");
  }

  // 3d. Subtle rising street-grate steam wisps
  const steamBaseY = safeH * 0.79;
  for (let i = 0; i < 4; i += 1) {
    const driftX = reducedMotion
      ? i * 18
      : Math.sin((Number(nowMs) || 0) / 1400 + i) * 14 + i * 18;
    const wispX = safeW * (0.22 + i * 0.16) + driftX;
    const wispY = steamBaseY - i * 14;
    if (typeof createRadialGrad === "function") {
      const steamGrad = createRadialGrad.call(
        ctx,
        wispX,
        wispY,
        2,
        wispX,
        wispY,
        36 + i * 6,
      );
      addGradientStop(steamGrad, 0, "rgba(196, 224, 240, 0.06)");
      addGradientStop(steamGrad, 1, "rgba(196, 224, 240, 0)");
      setCtxProp(ctx, "fillStyle", steamGrad);
      callCtxMethod(ctx, "fillRect", wispX - 44, wispY - 44, 88, 88);
    }
  }

  // 3e. Deterministic low-alpha 35mm film grain dots
  setCtxProp(ctx, "fillStyle", "rgba(232, 244, 252, 0.04)");
  const grainPhase = reducedMotion ? 0 : Math.floor((Number(nowMs) || 0) / 180) % 7;
  for (let g = 0; g < 18; g += 1) {
    const gx = ((g * 193 + grainPhase * 53) % Math.max(1, Math.floor(safeW)));
    const gy = ((g * 137 + grainPhase * 31) % Math.max(1, Math.floor(safeH)));
    callCtxMethod(ctx, "fillRect", gx, gy, 1.5, 1.5);
  }

  // 4. 35mm film-noir edge vignette keeping center stage warm and clear
  if (typeof createRadialGrad === "function") {
    const vigGrad = createRadialGrad.call(
      ctx,
      safeW * 0.5,
      safeH * 0.52,
      safeH * 0.34,
      safeW * 0.5,
      safeH * 0.52,
      safeW * 0.72,
    );
    addGradientStop(vigGrad, 0, "rgba(4, 7, 14, 0)");
    addGradientStop(vigGrad, 1, `rgba(4, 7, 14, ${vignetteAlpha.toFixed(2)})`);
    setCtxProp(ctx, "fillStyle", vigGrad);
    callCtxMethod(ctx, "fillRect", 0, 0, safeW, safeH);
  } else if (roomConfig?.palette?.floorShadow) {
    setCtxProp(ctx, "fillStyle", "rgba(4, 7, 14, 0.16)");
    callCtxMethod(ctx, "fillRect", 0, 0, safeW, safeH * 0.08);
  }

  callCtxMethod(ctx, "restore");
}
