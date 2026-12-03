export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function shouldClaimScrub(dx: number, dy: number, width: number, count: number): boolean {
  return width > 0 && count > 1 && Math.abs(dx) > 6 && Math.abs(dx) > Math.abs(dy);
}

/**
 * Convert a child bucket press-in coordinate (relative to that slot's left edge)
 * into a plot-relative horizontal origin X in [0, width].
 */
export function scrubOriginX(index: number, count: number, width: number, localX?: number): number {
  if (width <= 0 || count <= 0) return 0;
  const clampedIndex = Math.max(0, Math.min(count - 1, Math.trunc(index)));
  const slotWidth = width / count;
  const offset = typeof localX === "number" && Number.isFinite(localX)
    ? clamp(localX, 0, slotWidth)
    : slotWidth / 2;
  return clampedIndex * slotWidth + offset;
}

/**
 * Resolve the target bucket index in [0, count - 1] from a plot-relative origin X
 * and a cumulative PanResponder gesture delta `dx`. Returns -1 when empty.
 */
export function scrubIndexFromGesture(originX: number, dx: number, count: number, width: number): number {
  if (count <= 0) return -1;
  if (count === 1 || width <= 0) return 0;
  const safeOrigin = Number.isFinite(originX) ? originX : 0;
  const safeDx = Number.isFinite(dx) ? dx : 0;
  const x = clamp(safeOrigin + safeDx, 0, width);
  return Math.max(0, Math.min(count - 1, Math.floor((x / width) * count)));
}
