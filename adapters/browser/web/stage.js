/**
 * Canvas 2D SCI/VGA 5-Layer Stage Renderer (PR 23 / Wave 6 modular barrel).
 *
 * Layer stack:
 *   z=0  Room plate (1280x720 .webp with .png and .svg fallbacks)
 *   z=1  Dynamic atmosphere particles (rain, neon-bar, vip-shimmer, paper-motes, network-pulse)
 *   z=2  Interactive entity markers + floor shadow + depth-scaled protagonist sprite (larry-sheet.png)
 *   z=3  Foreground occlusion cutout (bar-fg.png, vip-fg.png) composited strictly after sprite
 *   z=4  Synchronized DOM <button> hotspot overlays (#hotspot-layer)
 */

export {
  ROOM_MOTIFS,
  PROP_ICONS,
  inferRoomMotif,
  inferPropIcon,
  isSafeBackdropUrl,
  buildProceduralRoomConfig,
  renderProceduralBackdrop,
  renderPropClipart,
} from "./visuals.js";

export {
  DEFAULT_STAGE_WIDTH,
  DEFAULT_STAGE_HEIGHT,
  DEFAULT_MANIFEST_URL,
  REDUCED_MOTION_QUERY,
  GRAPHICS_STYLES,
  DEFAULT_GRAPHICS_STYLE,
  EXIT_HOTSPOTS,
  ROOM_ID_ALIASES,
  normalizeGraphicsStyle,
  resolveStylePlate,
  resolveStyleForeground,
  resolveStyleEffectName,
  resolveStyleSpriteMeta,
  loadStageManifest,
  resolveRoomConfig,
  hasManifestRoom,
  computeHotspotOverlayRect,
  computeExitHotspotRect,
} from "./stage/assets.js";

export {
  percentToStageCoords,
  stageCoordsToPercent,
  computeDepthScale,
  isPointInPolygon,
  clampToWalkPolygon,
  segmentInsidePolygon,
  buildWalkWaypoints,
  computeSpriteFrameRect,
  computeSpriteDrawBox,
} from "./stage/sprite.js";

export {
  createParticles,
  stepParticles,
  renderParticles,
  renderNoirCinematicGrade,
} from "./stage/particles.js";

export {
  createStageController,
  createSciStage,
} from "./stage/renderer.js";
