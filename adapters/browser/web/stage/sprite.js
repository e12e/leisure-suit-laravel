/**
 * Walk polygon geometry, visibility-graph routing, depth scaling,
 * and protagonist sprite frame/draw box calculations.
 */

import { DEFAULT_STAGE_WIDTH, DEFAULT_STAGE_HEIGHT, clamp } from "./assets.js";

function pointOnSegment(px, py, ax, ay, bx, by, epsilon = 1e-9) {
  const dx = bx - ax;
  const dy = by - ay;
  const edgeLen = Math.hypot(dx, dy);
  const cross = (px - ax) * dy - (py - ay) * dx;
  if (edgeLen === 0) {
    return Math.hypot(px - ax, py - ay) <= epsilon;
  }
  if (Math.abs(cross) > epsilon * edgeLen) {
    return false;
  }
  const minX = Math.min(ax, bx) - epsilon;
  const maxX = Math.max(ax, bx) + epsilon;
  const minY = Math.min(ay, by) - epsilon;
  const maxY = Math.max(ay, by) + epsilon;
  return px >= minX && px <= maxX && py >= minY && py <= maxY;
}

function sanitizePolygon(polygon) {
  if (!Array.isArray(polygon)) {
    return [];
  }
  const clean = [];
  for (let i = 0; i < polygon.length; i += 1) {
    const pt = polygon[i];
    if (Array.isArray(pt) && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
      clean.push([pt[0], pt[1]]);
    }
  }
  return clean;
}

function polygonCentroid(polygon) {
  const clean = sanitizePolygon(polygon);
  if (clean.length === 0) {
    return { x: 50, y: 82 };
  }
  let sx = 0;
  let sy = 0;
  for (const pt of clean) {
    sx += pt[0];
    sy += pt[1];
  }
  return { x: sx / clean.length, y: sy / clean.length };
}

export function distanceBetween(a, b) {
  return Math.hypot((b.x || 0) - (a.x || 0), (b.y || 0) - (a.y || 0));
}

/**
 * Convert percentage coordinates (0..100) to logical canvas pixels.
 */
export function percentToStageCoords(
  xPct,
  yPct,
  stageWidth = DEFAULT_STAGE_WIDTH,
  stageHeight = DEFAULT_STAGE_HEIGHT,
) {
  const rawX = Number(xPct);
  const rawY = Number(yPct);
  const safeX = Number.isFinite(rawX) ? rawX : 0;
  const safeY = Number.isFinite(rawY) ? rawY : 0;
  const rawW = Number(stageWidth);
  const rawH = Number(stageHeight);
  const safeW = Number.isFinite(rawW) && rawW > 0 ? rawW : DEFAULT_STAGE_WIDTH;
  const safeH = Number.isFinite(rawH) && rawH > 0 ? rawH : DEFAULT_STAGE_HEIGHT;
  return {
    x: (safeX / 100) * safeW,
    y: (safeY / 100) * safeH,
  };
}

/**
 * Convert logical canvas pixels back to percentage coordinates (0..100).
 */
export function stageCoordsToPercent(
  px,
  py,
  stageWidth = DEFAULT_STAGE_WIDTH,
  stageHeight = DEFAULT_STAGE_HEIGHT,
) {
  const rawX = Number(px);
  const rawY = Number(py);
  const safeX = Number.isFinite(rawX) ? rawX : 0;
  const safeY = Number.isFinite(rawY) ? rawY : 0;
  const rawW = Number(stageWidth);
  const rawH = Number(stageHeight);
  const safeW = Number.isFinite(rawW) && rawW > 0 ? rawW : DEFAULT_STAGE_WIDTH;
  const safeH = Number.isFinite(rawH) && rawH > 0 ? rawH : DEFAULT_STAGE_HEIGHT;
  return {
    x: (safeX / safeW) * 100,
    y: (safeY / safeH) * 100,
  };
}

/**
 * Monotonic linear interpolation across [yMin, yMax] clamped to [scaleMin, scaleMax].
 */
export function computeDepthScale(yPct, walkBounds) {
  const yMin = Number.isFinite(walkBounds?.yMin) ? walkBounds.yMin : 70;
  const yMax = Number.isFinite(walkBounds?.yMax) ? walkBounds.yMax : 92;
  const scaleMin = Number.isFinite(walkBounds?.scaleMin) ? walkBounds.scaleMin : 0.72;
  const scaleMax = Number.isFinite(walkBounds?.scaleMax) ? walkBounds.scaleMax : 1.05;

  if (yMax <= yMin) {
    return scaleMax;
  }
  const clampedY = clamp(yPct, yMin, yMax);
  const t = (clampedY - yMin) / (yMax - yMin);
  return scaleMin + t * (scaleMax - scaleMin);
}

/**
 * Ray-casting point-in-polygon check (inclusive of polygon edges).
 */
export function isPointInPolygon(xPct, yPct, polygon) {
  const clean = sanitizePolygon(polygon);
  if (clean.length < 3) {
    return false;
  }
  if (
    typeof xPct !== "number" ||
    !Number.isFinite(xPct) ||
    typeof yPct !== "number" ||
    !Number.isFinite(yPct)
  ) {
    return false;
  }
  const x = xPct;
  const y = yPct;

  let inside = false;
  for (let i = 0, j = clean.length - 1; i < clean.length; j = i, i += 1) {
    const xi = clean[i][0];
    const yi = clean[i][1];
    const xj = clean[j][0];
    const yj = clean[j][1];

    if (pointOnSegment(x, y, xj, yj, xi, yi)) {
      return true;
    }

    const intersects =
      yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersects) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Keep interior points unchanged; project exterior or non-finite points onto the nearest edge of polygon.
 */
export function clampToWalkPolygon(xPct, yPct, polygon) {
  const xValid = typeof xPct === "number" && Number.isFinite(xPct);
  const yValid = typeof yPct === "number" && Number.isFinite(yPct);
  const x = clamp(xValid ? xPct : 50, 0, 100);
  const y = clamp(yValid ? yPct : 82, 0, 100);
  const inputClamped = !xValid || !yValid || x !== xPct || y !== yPct;

  const clean = sanitizePolygon(polygon);
  if (clean.length < 3) {
    return { x, y, clamped: inputClamped };
  }

  if (isPointInPolygon(x, y, clean)) {
    return { x, y, clamped: inputClamped };
  }

  let bestX = x;
  let bestY = y;
  let bestDistSq = Infinity;

  for (let i = 0; i < clean.length; i += 1) {
    const a = clean[i];
    const b = clean[(i + 1) % clean.length];
    const ax = a[0];
    const ay = a[1];
    const bx = b[0];
    const by = b[1];

    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    const t = lenSq > 0 ? clamp(((x - ax) * dx + (y - ay) * dy) / lenSq, 0, 1) : 0;
    const projX = ax + t * dx;
    const projY = ay + t * dy;
    const distSq = (x - projX) ** 2 + (y - projY) ** 2;

    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestX = projX;
      bestY = projY;
    }
  }

  return { x: bestX, y: bestY, clamped: true };
}

export function segmentInsidePolygon(a, b, polygon) {
  const clean = sanitizePolygon(polygon);
  if (clean.length < 3) {
    return false;
  }
  if (
    !a ||
    !b ||
    !Number.isFinite(a.x) ||
    !Number.isFinite(a.y) ||
    !Number.isFinite(b.x) ||
    !Number.isFinite(b.y)
  ) {
    return false;
  }
  if (!isPointInPolygon(a.x, a.y, clean) || !isPointInPolygon(b.x, b.y, clean)) {
    return false;
  }
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    return true;
  }
  if (!isPointInPolygon((a.x + b.x) * 0.5, (a.y + b.y) * 0.5, clean)) {
    return false;
  }

  const segLen = Math.sqrt(lenSq);
  const ts = [0, 0.25, 0.5, 0.75, 1];
  for (let i = 0; i < clean.length; i += 1) {
    const p1 = clean[i];
    const p2 = clean[(i + 1) % clean.length];
    const cx = p1[0];
    const cy = p1[1];
    const ex = p2[0] - cx;
    const ey = p2[1] - cy;
    const edgeLen = Math.hypot(ex, ey);

    const denom = dx * ey - dy * ex;
    const rx = cx - a.x;
    const ry = cy - a.y;

    if (Math.abs(denom) > 1e-12 * segLen * edgeLen) {
      const t = (rx * ey - ry * ex) / denom;
      const u = (rx * dy - ry * dx) / denom;
      if (t >= -1e-6 && t <= 1 + 1e-6 && u >= -1e-6 && u <= 1 + 1e-6) {
        ts.push(clamp(t, 0, 1));
      }
    } else {
      const cross = rx * dy - ry * dx;
      if (Math.abs(cross) <= 1e-6 * segLen) {
        const t1 = ((cx - a.x) * dx + (cy - a.y) * dy) / lenSq;
        const t2 = ((cx + ex - a.x) * dx + (cy + ey - a.y) * dy) / lenSq;
        const tMin = clamp(Math.min(t1, t2), 0, 1);
        const tMax = clamp(Math.max(t1, t2), 0, 1);
        if (tMin <= tMax) {
          ts.push(tMin, tMax);
        }
      }
    }
  }

  ts.sort((p, q) => p - q);
  for (let i = 0; i < ts.length - 1; i += 1) {
    if ((ts[i + 1] - ts[i]) * segLen <= 1e-12) {
      continue;
    }
    const midT = (ts[i] + ts[i + 1]) * 0.5;
    if (!isPointInPolygon(a.x + dx * midT, a.y + dy * midT, clean)) {
      return false;
    }
  }

  return true;
}

function collectVisibilityCandidates(polygon, extraAnchor = null) {
  const clean = sanitizePolygon(polygon);
  if (clean.length < 3) {
    return [];
  }
  const candidates = [];
  const addCandidate = (pt) => {
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) {
      return;
    }
    if (!isPointInPolygon(pt.x, pt.y, clean)) {
      return;
    }
    for (const existing of candidates) {
      if (distanceBetween(existing, pt) < 1e-10) {
        return;
      }
    }
    candidates.push({ x: pt.x, y: pt.y });
  };

  if (extraAnchor) {
    addCandidate(extraAnchor);
  }
  const centroid = polygonCentroid(clean);
  addCandidate(centroid);

  const n = clean.length;
  for (let i = 0; i < n; i += 1) {
    const prev = clean[(i - 1 + n) % n];
    const curr = clean[i];
    const next = clean[(i + 1) % n];
    const vx = curr[0];
    const vy = curr[1];
    const px = prev[0];
    const py = prev[1];
    const nx = next[0];
    const ny = next[1];

    const d1x = px - vx;
    const d1y = py - vy;
    const l1 = Math.hypot(d1x, d1y);
    const d2x = nx - vx;
    const d2y = ny - vy;
    const l2 = Math.hypot(d2x, d2y);

    if (l1 > 1e-6 && l2 > 1e-6) {
      const u1x = d1x / l1;
      const u1y = d1y / l1;
      const u2x = d2x / l2;
      const u2y = d2y / l2;
      let bx = u1x + u2x;
      let by = u1y + u2y;
      let bl = Math.hypot(bx, by);
      if (bl < 1e-6) {
        bx = -u1y;
        by = u1x;
        bl = 1;
      }
      const ux = bx / bl;
      const uy = by / bl;
      for (const eps of [0.25, 0.05]) {
        addCandidate({ x: vx + ux * eps, y: vy + uy * eps });
        addCandidate({ x: vx - ux * eps, y: vy - uy * eps });
      }
    }

    addCandidate({ x: vx, y: vy });
  }

  return candidates;
}

function findShortestPolygonPath(start, end, polygon, extraAnchor = null) {
  const candidates = collectVisibilityCandidates(polygon, extraAnchor);
  const nodes = [start, ...candidates, end];
  const n = nodes.length;
  const dist = new Array(n).fill(Infinity);
  const prev = new Array(n).fill(-1);
  const visited = new Array(n).fill(false);
  dist[0] = 0;

  for (let iter = 0; iter < n; iter += 1) {
    let u = -1;
    let best = Infinity;
    for (let i = 0; i < n; i += 1) {
      if (!visited[i] && dist[i] < best) {
        best = dist[i];
        u = i;
      }
    }
    if (u === -1 || u === n - 1) {
      break;
    }
    visited[u] = true;

    for (let v = 0; v < n; v += 1) {
      if (visited[v] || u === v) {
        continue;
      }
      const w = distanceBetween(nodes[u], nodes[v]);
      if (dist[u] + w >= dist[v]) {
        continue;
      }
      if (segmentInsidePolygon(nodes[u], nodes[v], polygon)) {
        dist[v] = dist[u] + w;
        prev[v] = u;
      }
    }
  }

  if (prev[n - 1] === -1) {
    return null;
  }

  const path = [];
  for (let cur = n - 1; cur !== -1; cur = prev[cur]) {
    path.push(nodes[cur]);
  }
  path.reverse();
  return path;
}

/**
 * Build clamped walk waypoints inside walkPolygon, routing via visibility-graph
 * shortest path (or interior fallbackAnchor) if a straight segment exits a concave polygon.
 */
export function buildWalkWaypoints(
  fromPt,
  toPt,
  polygon,
  explicitWaypoints = [],
  fallbackAnchor = null,
) {
  const cleanPoly = sanitizePolygon(polygon);
  const start = clampToWalkPolygon(fromPt?.x ?? 50, fromPt?.y ?? 82, cleanPoly);
  const end = clampToWalkPolygon(toPt?.x ?? 50, toPt?.y ?? 82, cleanPoly);

  const rawList = [
    { x: start.x, y: start.y },
    ...(Array.isArray(explicitWaypoints)
      ? explicitWaypoints
          .filter(
            (pt) =>
              pt &&
              typeof pt.x === "number" &&
              Number.isFinite(pt.x) &&
              typeof pt.y === "number" &&
              Number.isFinite(pt.y),
          )
          .map((pt) => {
            const c = clampToWalkPolygon(pt.x, pt.y, cleanPoly);
            return { x: c.x, y: c.y };
          })
      : []),
    { x: end.x, y: end.y },
  ];

  const hasExplicitAnchor =
    fallbackAnchor &&
    typeof fallbackAnchor.x === "number" &&
    Number.isFinite(fallbackAnchor.x) &&
    typeof fallbackAnchor.y === "number" &&
    Number.isFinite(fallbackAnchor.y);
  const hubClamped = hasExplicitAnchor
    ? clampToWalkPolygon(fallbackAnchor.x, fallbackAnchor.y, cleanPoly)
    : null;
  const hub = hubClamped ? { x: hubClamped.x, y: hubClamped.y } : null;

  const path = [rawList[0]];
  for (let i = 1; i < rawList.length; i += 1) {
    const prev = path[path.length - 1];
    const next = rawList[i];
    if (
      distanceBetween(prev, next) < 1e-6 &&
      segmentInsidePolygon(prev, next, cleanPoly)
    ) {
      continue;
    }
    if (!segmentInsidePolygon(prev, next, cleanPoly)) {
      if (
        hub &&
        distanceBetween(prev, hub) >= 0.5 &&
        distanceBetween(hub, next) >= 0.5 &&
        segmentInsidePolygon(prev, hub, cleanPoly) &&
        segmentInsidePolygon(hub, next, cleanPoly)
      ) {
        path.push(hub);
      } else {
        const routed = findShortestPolygonPath(prev, next, cleanPoly, hub);
        if (routed && routed.length > 2) {
          for (let j = 1; j < routed.length - 1; j += 1) {
            const lastPt = path[path.length - 1];
            const distToLast = distanceBetween(lastPt, routed[j]);
            if (
              distToLast === 0 ||
              (distToLast < 0.05 &&
                segmentInsidePolygon(lastPt, routed[j + 1], cleanPoly))
            ) {
              continue;
            }
            path.push(routed[j]);
          }
        }
      }
    }
    const tail = path[path.length - 1];
    if (
      distanceBetween(tail, next) >= 1e-6 ||
      (distanceBetween(tail, next) > 0 && !segmentInsidePolygon(tail, next, cleanPoly))
    ) {
      path.push(next);
    }
  }

  return path;
}

/**
 * Compute source sprite sheet rectangle for an animation name & step index.
 */
export function computeSpriteFrameRect(spriteMeta, animName = "idle", frameStep = 0) {
  const fw =
    Number.isFinite(spriteMeta?.frameWidth) && spriteMeta.frameWidth > 0
      ? spriteMeta.frameWidth
      : 64;
  const fh =
    Number.isFinite(spriteMeta?.frameHeight) && spriteMeta.frameHeight > 0
      ? spriteMeta.frameHeight
      : 96;
  const rawCols = Number.isFinite(spriteMeta?.columns) ? Math.floor(spriteMeta.columns) : 4;
  const cols = rawCols >= 1 ? rawCols : 4;
  const anims =
    spriteMeta?.animations && typeof spriteMeta.animations === "object"
      ? spriteMeta.animations
      : {};
  const hasAnim =
    typeof animName === "string" && Object.prototype.hasOwnProperty.call(anims, animName);
  const hasIdle = Object.prototype.hasOwnProperty.call(anims, "idle");
  const anim =
    (hasAnim ? anims[animName] : null) ||
    (hasIdle ? anims.idle : null) ||
    { row: 0, frames: 4, frameIndices: [0, 1, 2, 3] };

  const safeStep = Number.isFinite(frameStep) ? Math.floor(frameStep) : 0;

  let frameIndex = 0;
  if (Array.isArray(anim.frameIndices) && anim.frameIndices.length > 0) {
    const len = anim.frameIndices.length;
    const idx = ((safeStep % len) + len) % len;
    const rawFrame = anim.frameIndices[idx];
    frameIndex = Number.isFinite(rawFrame) ? Math.max(0, Math.floor(rawFrame)) : 0;
  } else {
    const rawFrames = Number.isFinite(anim.frames) ? Math.floor(anim.frames) : cols;
    const len = rawFrames >= 1 ? rawFrames : cols;
    const idx = ((safeStep % len) + len) % len;
    const animRow = Number.isFinite(anim.row) ? Math.max(0, Math.floor(anim.row)) : 0;
    frameIndex = Math.max(0, animRow * cols + idx);
  }

  frameIndex = Math.max(0, frameIndex);
  const col = ((frameIndex % cols) + cols) % cols;
  const row = Math.max(0, Math.floor(frameIndex / cols));

  return {
    sx: col * fw,
    sy: row * fh,
    sw: fw,
    sh: fh,
    frameIndex,
    col,
    row,
  };
}

/**
 * Compute destination sprite draw rectangle anchored at anchor ({ x: 0.5, y: 0.92 }).
 */
export function computeSpriteDrawBox(
  xPct,
  yPct,
  roomConfig,
  spriteMeta,
  stageWidth = DEFAULT_STAGE_WIDTH,
  stageHeight = DEFAULT_STAGE_HEIGHT,
) {
  const scale = computeDepthScale(yPct, roomConfig?.walkBounds);
  const stagePos = percentToStageCoords(xPct, yPct, stageWidth, stageHeight);
  const anchor = spriteMeta?.anchor || { x: 0.5, y: 0.92 };
  const anchorXRatio = Number.isFinite(anchor.x) ? anchor.x : 0.5;
  const anchorYRatio = Number.isFinite(anchor.y) ? anchor.y : 0.92;
  const fw =
    Number.isFinite(spriteMeta?.frameWidth) && spriteMeta.frameWidth > 0
      ? spriteMeta.frameWidth
      : 64;
  const fh =
    Number.isFinite(spriteMeta?.frameHeight) && spriteMeta.frameHeight > 0
      ? spriteMeta.frameHeight
      : 96;
  const displayScale =
    Number.isFinite(spriteMeta?.displayScale) && spriteMeta.displayScale > 0
      ? spriteMeta.displayScale
      : 1;
  const dw = fw * displayScale * scale;
  const dh = fh * displayScale * scale;

  return {
    dx: stagePos.x - dw * anchorXRatio,
    dy: stagePos.y - dh * anchorYRatio,
    dw,
    dh,
    scale,
    anchorX: stagePos.x,
    anchorY: stagePos.y,
  };
}
