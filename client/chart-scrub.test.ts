import assert from "node:assert/strict";
import { test } from "node:test";
import { clamp, scrubIndexFromGesture, scrubOriginX, shouldClaimScrub } from "./chart-scrub.ts";

test("clamp constrains values and handles non-finite inputs", () => {
  assert.equal(clamp(5, 0, 10), 5);
  assert.equal(clamp(-2, 0, 10), 0);
  assert.equal(clamp(15, 0, 10), 10);
  assert.equal(clamp(Number.NaN, 2, 10), 2);
  assert.equal(clamp(Number.POSITIVE_INFINITY, 2, 10), 2);
});

test("scrubOriginX maps slot-local coordinates into plot-relative coordinates", () => {
  // 4 buckets across 200px => slotWidth = 50px
  assert.equal(scrubOriginX(0, 4, 200, 10), 10);
  assert.equal(scrubOriginX(2, 4, 200, 25), 125);
  // Missing or non-finite locationX falls back to the slot midpoint
  assert.equal(scrubOriginX(2, 4, 200, undefined), 125);
  assert.equal(scrubOriginX(2, 4, 200, Number.NaN), 125);
  // Out-of-slot localX is clamped to [0, slotWidth]
  assert.equal(scrubOriginX(1, 4, 200, -20), 50);
  assert.equal(scrubOriginX(1, 4, 200, 999), 100);
  // Empty or zero-width plot returns 0
  assert.equal(scrubOriginX(1, 0, 200, 10), 0);
  assert.equal(scrubOriginX(1, 4, 0, 10), 0);
});

test("scrubIndexFromGesture tracks left and right drags from any starting slot without collapsing to 0", () => {
  // 10 buckets across 300px => slotWidth = 30px
  // Press starts in bucket 5 at localX = 15 => originX = 165 (center of bucket 5)
  const origin = scrubOriginX(5, 10, 300, 15);
  assert.equal(origin, 165);
  assert.equal(scrubIndexFromGesture(origin, 0, 10, 300), 5);
  assert.equal(scrubIndexFromGesture(origin, 30, 10, 300), 6);
  assert.equal(scrubIndexFromGesture(origin, 90, 10, 300), 8);
  assert.equal(scrubIndexFromGesture(origin, -30, 10, 300), 4);
  assert.equal(scrubIndexFromGesture(origin, -150, 10, 300), 0);
  // Clamping at boundaries (including exact right edge x === width)
  assert.equal(scrubIndexFromGesture(origin, 500, 10, 300), 9);
  assert.equal(scrubIndexFromGesture(origin, -500, 10, 300), 0);
});

test("scrubIndexFromGesture handles web missing locationX (undefined -> midpoint) and edge counts", () => {
  const webOrigin = scrubOriginX(3, 8, 320); // slotWidth 40 => origin 140
  assert.equal(scrubIndexFromGesture(webOrigin, 40, 8, 320), 4);
  assert.equal(scrubIndexFromGesture(webOrigin, -40, 8, 320), 2);
  assert.equal(scrubIndexFromGesture(0, 10, 0, 320), -1);
  assert.equal(scrubIndexFromGesture(0, 10, 1, 320), 0);
  assert.equal(scrubIndexFromGesture(0, 10, 4, 0), 0);
});

test("shouldClaimScrub only activates for horizontal drags above threshold on multi-bucket plots", () => {
  assert.equal(shouldClaimScrub(10, 2, 200, 5), true);
  assert.equal(shouldClaimScrub(-10, 2, 200, 5), true);
  assert.equal(shouldClaimScrub(6, 0, 200, 5), false);
  assert.equal(shouldClaimScrub(10, 12, 200, 5), false);
  assert.equal(shouldClaimScrub(10, 0, 0, 5), false);
  assert.equal(shouldClaimScrub(10, 0, 200, 1), false);
});
