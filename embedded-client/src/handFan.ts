export const FAN_ANGLE_VAR = "--fan-angle";
export const FAN_DROP_VAR = "--fan-drop";
export const HAND_OVERLAP_VAR = "--hand-overlap";

/** Matches `--card-width` and `--card-height` on `:root` (in rem). */
export const CARD_WIDTH_REM = 7.992;
export const CARD_HEIGHT_REM = 11.174;

/** Matches `--hand-overlap` on `:root` (in rem). */
export const BASE_HAND_OVERLAP_REM = 3.478;

/** Hand sizes above this threshold start tightening overlap for compact fanning. */
export const FAN_OVERLAP_SCALE_THRESHOLD = 6;

/** Target fan width in rem (~560px at 16px root) when scaling overlap for >6 cards. */
export const FAN_TARGET_WIDTH_REM = 35;

/** Gentle 2°–8° edge arc range for fanned hands. */
export const FAN_MIN_EDGE_ANGLE_DEG = 2;
export const FAN_MAX_EDGE_ANGLE_DEG = 8;

/** Maximum downward parabolic drop (px) at the outer edges of a full arch. */
export const FAN_MAX_DROP_PX = 20;

/** Minimum visible horizontal sliver (px) per overlapped card so cards stay grabbable. */
export const FAN_MIN_VISIBLE_PX = 22;

export type HandFanCardMetrics = {
  angleDeg: number;
  dropPx: number;
};

export type DynamicOverlapOptions = {
  cardWidthPx?: number;
  baseOverlapPx?: number;
  availableWidthPx?: number;
  targetWidthPx?: number;
  minVisiblePx?: number;
};

function round2(value: number): number {
  const rounded = (Math.sign(value) * Math.round(Math.abs(value) * 100)) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * Outer edge tilt (in degrees) for a hand of `count` cards.
 * Returns 0 for 0–1 cards and scales smoothly within [2°, 8°] for 2–10+ cards.
 */
export function handFanEdgeAngle(count: number): number {
  const safeCount = Number.isFinite(count) ? Math.floor(count) : 0;
  if (safeCount <= 1) return 0;
  const raw = FAN_MIN_EDGE_ANGLE_DEG + (safeCount - 2) * 0.75;
  return round2(Math.min(FAN_MAX_EDGE_ANGLE_DEG, Math.max(FAN_MIN_EDGE_ANGLE_DEG, raw)));
}

/**
 * Computes per-card rotation (`angleDeg`) and vertical arch drop (`dropPx`)
 * relative to hand center.
 */
export function handFanCardMetrics(index: number, count: number): HandFanCardMetrics {
  const safeCount = Number.isFinite(count) ? Math.floor(count) : 0;
  if (safeCount <= 1) {
    return { angleDeg: 0, dropPx: 0 };
  }
  const safeIndex = Number.isFinite(index) ? Math.floor(index) : 0;
  const clampedIndex = Math.max(0, Math.min(safeCount - 1, safeIndex));
  const center = (safeCount - 1) / 2;
  const normalized = center > 0 ? (clampedIndex - center) / center : 0;
  const edgeAngle = handFanEdgeAngle(safeCount);
  const angleDeg = round2(normalized * edgeAngle);
  const maxDropPx =
    safeCount <= 2 ? 0 : (edgeAngle / FAN_MAX_EDGE_ANGLE_DEG) * FAN_MAX_DROP_PX;
  const dropPx = round2(maxDropPx * normalized * normalized);
  return { angleDeg, dropPx };
}

/**
 * Computes an inline `--hand-overlap` override (in px) when a hand has more than
 * 6 cards or would overflow `availableWidthPx`. Returns `null` when the default
 * CSS `--hand-overlap` fits comfortably.
 */
export function dynamicHandOverlapPx(
  count: number,
  options?: DynamicOverlapOptions
): number | null {
  const safeCount = Number.isFinite(count) ? Math.floor(count) : 0;
  if (safeCount <= 1) return null;
  const cardWidth = options?.cardWidthPx ?? CARD_WIDTH_REM * 16;
  const baseOverlap = options?.baseOverlapPx ?? BASE_HAND_OVERLAP_REM * 16;
  if (!(cardWidth > 0) || !Number.isFinite(baseOverlap)) return null;

  const minVisible = Math.min(
    options?.minVisiblePx ?? FAN_MIN_VISIBLE_PX,
    cardWidth * 0.5
  );
  const maxOverlap = Math.max(baseOverlap, cardWidth - minVisible);

  let widthLimit =
    safeCount > FAN_OVERLAP_SCALE_THRESHOLD
      ? (options?.targetWidthPx ?? FAN_TARGET_WIDTH_REM * 16)
      : Number.POSITIVE_INFINITY;

  const available = options?.availableWidthPx;
  if (available != null && Number.isFinite(available) && available > 0) {
    widthLimit = Math.min(widthLimit, available);
  }

  if (!Number.isFinite(widthLimit)) return null;

  const defaultTotalWidth = cardWidth + (safeCount - 1) * (cardWidth - baseOverlap);
  if (defaultTotalWidth <= widthLimit) return null;

  const requiredOverlap = cardWidth - (widthLimit - cardWidth) / (safeCount - 1);
  const clamped = Math.min(maxOverlap, Math.max(baseOverlap, requiredOverlap));
  if (clamped <= baseOverlap + 0.01) return null;
  return Math.ceil(clamped * 100) / 100;
}

function rootFontSizePx(el: HTMLElement): number {
  const doc = el.ownerDocument;
  const view = doc?.defaultView;
  if (!view?.getComputedStyle || !doc?.documentElement) return 16;
  try {
    const parsed = Number.parseFloat(view.getComputedStyle(doc.documentElement).fontSize);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 16;
  } catch {
    return 16;
  }
}

function cardScaleFactor(el: HTMLElement): number {
  const doc = el.ownerDocument;
  const view = doc?.defaultView;
  const root = doc?.documentElement;
  if (!root) return 1;
  let raw = "";
  if (view?.getComputedStyle) {
    try {
      raw = view.getComputedStyle(root).getPropertyValue("--card-scale");
    } catch {
      raw = "";
    }
  }
  if (!raw && root.style?.getPropertyValue) {
    raw = root.style.getPropertyValue("--card-scale");
  }
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

function measureContainerAvailableWidth(
  container: HTMLElement,
  edgeAngleDeg: number,
  cardHeightPx: number
): number | undefined {
  const clientWidth = container.clientWidth;
  if (!Number.isFinite(clientWidth) || clientWidth <= 0) return undefined;
  const view = container.ownerDocument?.defaultView;
  let padLeft = 0;
  let padRight = 0;
  if (view?.getComputedStyle) {
    try {
      const style = view.getComputedStyle(container);
      padLeft = Number.parseFloat(style.paddingLeft) || 0;
      padRight = Number.parseFloat(style.paddingRight) || 0;
    } catch {
      padLeft = 0;
      padRight = 0;
    }
  }
  // Reserve horizontal breathing room for the rotated top corners of the two outer cards.
  const angleRad = (edgeAngleDeg * Math.PI) / 180;
  const outerOverhangPx = Math.sin(angleRad) * cardHeightPx;
  const available = clientWidth - padLeft - padRight - outerOverhangPx * 2;
  return available > 0 ? available : clientWidth;
}

/**
 * Applies `--fan-angle` and `--fan-drop` custom properties to each `.card-tile`
 * in the hand container and scales `--hand-overlap` dynamically to prevent
 * horizontal overflow.
 */
export function applyHandFanLayout(container: HTMLElement | null | undefined): void {
  if (!container) return;
  const tiles = Array.from(container.children).filter(
    (child): child is HTMLElement =>
      Boolean(child && (child as HTMLElement).classList?.contains("card-tile"))
  );
  const count = tiles.length;
  for (let i = 0; i < count; i += 1) {
    const { angleDeg, dropPx } = handFanCardMetrics(i, count);
    tiles[i].style.setProperty(FAN_ANGLE_VAR, `${angleDeg}deg`);
    tiles[i].style.setProperty(FAN_DROP_VAR, `${dropPx}px`);
  }

  if (count <= 1) {
    container.style?.removeProperty?.(HAND_OVERLAP_VAR);
    return;
  }

  const remPx = rootFontSizePx(container);
  const scale = cardScaleFactor(container);
  const cardWidthPx = CARD_WIDTH_REM * scale * remPx;
  const cardHeightPx = CARD_HEIGHT_REM * scale * remPx;
  const baseOverlapPx = BASE_HAND_OVERLAP_REM * scale * remPx;
  const targetWidthPx = FAN_TARGET_WIDTH_REM * scale * remPx;
  const edgeAngle = handFanEdgeAngle(count);
  const availableWidthPx = measureContainerAvailableWidth(
    container,
    edgeAngle,
    cardHeightPx
  );

  const overlapPx = dynamicHandOverlapPx(count, {
    cardWidthPx,
    baseOverlapPx,
    availableWidthPx,
    targetWidthPx,
  });

  if (overlapPx == null) {
    container.style?.removeProperty?.(HAND_OVERLAP_VAR);
  } else {
    container.style?.setProperty?.(HAND_OVERLAP_VAR, `${overlapPx}px`);
  }
}
