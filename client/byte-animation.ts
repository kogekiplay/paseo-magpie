export interface Clock {
  now(): number;
  schedule(callback: () => void): () => void;
}

export interface AccessibilityInfoLike {
  isReduceMotionEnabled?: () => Promise<boolean>;
  addEventListener?: (
    eventName: "reduceMotionChanged",
    handler: (enabled: boolean) => void,
  ) => { remove?: () => void } | void;
}

export interface ReduceMotionObserver {
  isEnabled(): boolean;
  subscribe?(listener: (enabled: boolean) => void): () => void;
  dispose?(): void;
}

export interface ByteAnimationOptions {
  reduceMotion?: ReduceMotionObserver | (() => boolean);
  accessibilityInfo?: AccessibilityInfoLike;
}

interface RafHost {
  requestAnimationFrame?: (callback: () => void) => number;
  cancelAnimationFrame?: (handle: number) => void;
}

interface MediaQueryListLike {
  matches: boolean;
  addEventListener?: (type: "change", listener: (event: { matches: boolean }) => void) => void;
  removeEventListener?: (type: "change", listener: (event: { matches: boolean }) => void) => void;
}

interface MatchMediaHost {
  matchMedia?: (query: string) => MediaQueryListLike;
}

const FRAME_MS = 33;
const ANIMATION_MS = 320;

const clock: Clock = {
  now: () => Date.now(),
  schedule: (callback) => {
    const host = globalThis as unknown as RafHost;
    if (typeof host.requestAnimationFrame === "function" && typeof host.cancelAnimationFrame === "function") {
      const handle = host.requestAnimationFrame(callback);
      return () => host.cancelAnimationFrame?.(handle);
    }
    const timer = setTimeout(callback, FRAME_MS);
    return () => clearTimeout(timer);
  },
};

/** Observe system reduced-motion preferences safely across React Native, Web, and Node tests. */
export function createReduceMotionObserver(accessibilityInfo?: AccessibilityInfoLike): ReduceMotionObserver {
  let enabled = false;
  let disposed = false;
  const listeners = new Set<(value: boolean) => void>();
  const cleanups: (() => void)[] = [];

  const setEnabled = (next: boolean) => {
    if (disposed || enabled === next) return;
    enabled = next;
    for (const listener of [...listeners]) {
      try {
        listener(enabled);
      } catch {
        // Isolate observer callback failures.
      }
    }
  };

  try {
    const host = globalThis as unknown as MatchMediaHost;
    if (typeof host.matchMedia === "function") {
      const media = host.matchMedia("(prefers-reduced-motion: reduce)");
      if (media) {
        enabled = Boolean(media.matches);
        if (typeof media.addEventListener === "function") {
          const onChange = (event: { matches: boolean }) => setEnabled(Boolean(event.matches));
          media.addEventListener("change", onChange);
          cleanups.push(() => media.removeEventListener?.("change", onChange));
        }
      }
    }
  } catch {
    // Ignore unsupported matchMedia environments.
  }

  try {
    if (typeof accessibilityInfo?.isReduceMotionEnabled === "function") {
      void Promise.resolve(accessibilityInfo.isReduceMotionEnabled())
        .then((value) => setEnabled(Boolean(value)), () => {});
    }
    if (typeof accessibilityInfo?.addEventListener === "function") {
      const subscription = accessibilityInfo.addEventListener("reduceMotionChanged", (value) => {
        setEnabled(Boolean(value));
      });
      if (subscription && typeof subscription.remove === "function") {
        cleanups.push(() => subscription.remove?.());
      }
    }
  } catch {
    // Ignore environments without AccessibilityInfo support.
  }

  return {
    isEnabled: () => enabled,
    subscribe: (listener) => {
      if (disposed) return () => {};
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      listeners.clear();
      for (const cleanup of cleanups.splice(0)) {
        try {
          cleanup();
        } catch {
          // Ignore cleanup errors.
        }
      }
    },
  };
}

/** A restrained spring: it reaches the new reading quickly, gives a small jelly-like settle,
 * then lands on the exact value. The clamp keeps the displayed count from exceeding telemetry. */
function springProgress(progress: number): number {
  const t = Math.min(1, Math.max(0, progress));
  const value = 1 - Math.exp(-5.5 * t) * Math.cos(10.5 * t);
  return Math.min(1, Math.max(0, value));
}

/** Animate only between two real readings of the same request. Never carry a count through a
 * session/request change, unavailable telemetry or failure, and always finish at the real value. */
export function createByteAnimation(
  paint: (value: number | undefined) => void,
  time: Clock = clock,
  options?: ByteAnimationOptions,
) {
  let request: string | undefined;
  let displayed: number | undefined;
  let target: number | undefined;
  let stop: (() => void) | undefined;
  let generation = 0;
  let disposed = false;

  const ownedObserver = options?.reduceMotion
    ? undefined
    : createReduceMotionObserver(options?.accessibilityInfo);
  const observer = typeof options?.reduceMotion === "object" ? options.reduceMotion : ownedObserver;
  const isReduceMotion = () => {
    if (typeof options?.reduceMotion === "function") return Boolean(options.reduceMotion());
    return Boolean(observer?.isEnabled());
  };

  const unsubscribeMotion = observer?.subscribe?.((reduced) => {
    if (disposed || !reduced || !stop) return;
    stop();
    stop = undefined;
    generation++;
    if (displayed !== target) {
      displayed = target;
      paint(displayed);
    }
  });

  return {
    update(key: string | undefined, bytes: number | undefined, animate: boolean) {
      if (disposed) return;
      stop?.();
      stop = undefined;
      const current = ++generation;
      const start = displayed;
      const sameRequest = key !== undefined && key === request;
      request = key;
      target = bytes;
      if (!sameRequest || !animate || isReduceMotion() || bytes === undefined || start === undefined || bytes <= start) {
        displayed = bytes;
        paint(bytes);
        return;
      }
      const began = time.now();
      let lastPaintAt = began;
      const frame = () => {
        if (disposed || current !== generation) return;
        if (isReduceMotion()) {
          stop = undefined;
          if (displayed !== bytes) {
            displayed = bytes;
            paint(bytes);
          }
          return;
        }
        const now = time.now();
        const progress = Math.min(1, Math.max(0, (now - began) / ANIMATION_MS));
        if (progress >= 1) {
          stop = undefined;
          if (displayed !== bytes) {
            displayed = bytes;
            paint(bytes);
          }
          return;
        }
        const next = Math.min(bytes, Math.round(start + (bytes - start) * springProgress(progress)));
        if (next !== displayed && now - lastPaintAt >= FRAME_MS) {
          displayed = next;
          lastPaintAt = now;
          paint(displayed);
        }
        stop = time.schedule(frame);
      };
      stop = time.schedule(frame);
    },
    dispose() {
      disposed = true;
      generation++;
      stop?.();
      stop = undefined;
      unsubscribeMotion?.();
      ownedObserver?.dispose?.();
    },
  };
}
