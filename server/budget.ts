// The server runs on Node, but React Native's ambient types also enter the full-project typecheck.
type NodeSignal = AbortSignal & {
  readonly reason: unknown;
  throwIfAborted(): void;
};

const nodeAbortSignal = AbortSignal as typeof AbortSignal & {
  any(signals: AbortSignal[]): NodeSignal;
  timeout(ms: number): NodeSignal;
};

export function combineSignals(signals: AbortSignal[]): AbortSignal {
  return nodeAbortSignal.any(signals);
}

export function timeoutSignal(ms: number): AbortSignal {
  return nodeAbortSignal.timeout(ms);
}

export function throwIfAborted(signal: AbortSignal): void {
  (signal as NodeSignal).throwIfAborted();
}

export async function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  let abort: () => void = () => {};
  try {
    return await new Promise<T>((resolve, reject) => {
      abort = () => reject((signal as NodeSignal).reason);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
      void promise.then(resolve, reject);
    });
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export async function readBoundedJson(response: Response, maxBytes: number, signal: AbortSignal): Promise<unknown> {
  if (!response.body) throw new Error("Missing gateway response body");
  const reader = response.body.getReader();
  let complete = false;
  try {
    if (Number(response.headers.get("content-length")) > maxBytes) throw new Error("Gateway response too large");
    let size = 0;
    let bytes = Buffer.alloc(0);
    for (;;) {
      const { done, value } = await abortable(reader.read(), signal);
      if (done) break;
      const end = size + value.byteLength;
      if (end > maxBytes) throw new Error("Gateway response too large");
      if (end > bytes.length) {
        const next = Buffer.allocUnsafe(Math.min(maxBytes, Math.max(end, bytes.length * 2, 16_384)));
        bytes.copy(next, 0, 0, size);
        bytes = next;
      }
      bytes.set(value, size);
      size = end;
    }
    complete = true;
    return JSON.parse(bytes.toString("utf8", 0, size));
  } finally {
    if (!complete) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
