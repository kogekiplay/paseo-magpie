import assert from "node:assert/strict";
import { test } from "node:test";
import { createByteAnimation, createReduceMotionObserver, type ByteAnimationOptions } from "./byte-animation.ts";

function setup(options?: ByteAnimationOptions) {
  let now = 0;
  const pending = new Set<() => void>();
  const frames: (number | undefined)[] = [];
  const animation = createByteAnimation((value) => frames.push(value), {
    now: () => now,
    schedule: (callback) => { pending.add(callback); return () => { pending.delete(callback); }; },
  }, options);
  return { animation, frames, pending, advance(ms: number) {
    now += ms;
    const callbacks = [...pending];
    pending.clear();
    for (const callback of callbacks) callback();
  } };
}

test("byte animation has a restrained jelly settle and ends at the confirmed reading", () => {
  const { animation, frames, pending, advance } = setup();
  animation.update("request-A", 12, true);
  assert.equal(frames.at(-1), 12);
  animation.update("request-A", 2048, true);
  advance(80);
  assert.equal(frames.at(-1), 2048);
  advance(80);
  assert.ok(frames.at(-1)! > 12 && frames.at(-1)! < 2048);
  advance(160);
  assert.equal(frames.at(-1), 2048);
  assert.equal(pending.size, 0);
});

test("throttles intermediate paints to ~30fps and never duplicates the final paint", () => {
  const { animation, frames, pending, advance } = setup();
  animation.update("request-A", 0, true);
  frames.length = 0;
  animation.update("request-A", 1000, true);
  assert.equal(frames.length, 0);
  advance(16);
  assert.equal(frames.length, 0);
  advance(17);
  assert.equal(frames.length, 1);
  advance(16);
  assert.equal(frames.length, 1);
  advance(300);
  assert.equal(pending.size, 0);
  assert.equal(frames.at(-1), 1000);
  // Ensure the final value wasn't emitted twice in a row.
  assert.notEqual(frames.at(-2), frames.at(-1));
});

test("a new request, missing data or failure cancels old frames instead of mixing traffic", () => {
  for (const [key, bytes, animate] of [["request-B", 0, true], [undefined, undefined, true], ["request-A", 99, false]] as const) {
    const { animation, frames, pending, advance } = setup();
    animation.update("request-A", 1000, true);
    animation.update("request-A", 2000, true);
    const delayed = [...pending];
    animation.update(key, bytes, animate);
    advance(200);
    for (const callback of delayed) callback();
    assert.equal(frames.at(-1), bytes);
    assert.equal(pending.size, 0);
  }
});

test("new readings replace in-flight targets and disposal prevents late updates", () => {
  const { animation, frames, pending, advance } = setup();
  animation.update("request-A", 10, true);
  animation.update("request-A", 1000, true);
  advance(90);
  const mid = frames.at(-1)!;
  animation.update("request-A", 2000, true);
  assert.equal(frames.at(-1), mid);
  advance(320);
  assert.equal(frames.at(-1), 2000);
  animation.update("request-A", 3000, true);
  const delayed = [...pending];
  animation.dispose();
  const length = frames.length;
  advance(200);
  for (const callback of delayed) callback();
  animation.update("request-A", 4000, true);
  assert.equal(frames.length, length);
});

test("respects reduced motion by painting confirmed bytes immediately and snapping in-flight frames", async () => {
  let listener: ((enabled: boolean) => void) | undefined;
  let removed = false;
  const observer = createReduceMotionObserver({
    isReduceMotionEnabled: async () => false,
    addEventListener: (_event, handler) => {
      listener = handler;
      return { remove: () => { removed = true; } };
    },
  });
  await Promise.resolve();

  const { animation, frames, pending } = setup({ reduceMotion: observer });
  animation.update("request-A", 100, true);
  animation.update("request-A", 2000, true);
  assert.equal(pending.size, 1);

  // Turning reduced motion ON mid-animation snaps immediately to the confirmed value.
  listener?.(true);
  assert.equal(pending.size, 0);
  assert.equal(frames.at(-1), 2000);

  // Subsequent updates skip animation entirely.
  animation.update("request-A", 4096, true);
  assert.equal(pending.size, 0);
  assert.equal(frames.at(-1), 4096);

  animation.dispose();
  observer.dispose?.();
  assert.equal(removed, true);
});

test("safely ignores failing or unavailable AccessibilityInfo in Node environments", async () => {
  const observer = createReduceMotionObserver({
    isReduceMotionEnabled: () => Promise.reject(new Error("unsupported")),
    addEventListener: () => { throw new Error("unsupported"); },
  });
  await Promise.resolve();
  assert.equal(observer.isEnabled(), false);
  observer.dispose?.();
});
