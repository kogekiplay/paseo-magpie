import { useCallback, useEffect, useRef, useState } from "react";

export interface ScopedRpcQueryOptions<T> {
  enabled: boolean;
  requestKey: string;
  scopeKey: string;
  fetch: () => Promise<T>;
  fallback: T;
  isReady?: (value: T) => boolean;
  /** Return false to suppress settling (e.g. when clamping an out-of-range page offset). */
  onBeforeSettle?: (value: T) => boolean | void;
}

export interface ScopedRpcQueryState<T> {
  isFetching: boolean;
  exact: T | undefined;
  scoped: T | undefined;
  scopedLastReady: T | undefined;
  clear: () => void;
}

/**
 * Shared RPC query state machine that strictly isolates cached ready data by `scopeKey`
 * (e.g. gatewayEpoch + period + active filters) so switching gateways, periods, or drilldown
 * views never leaks previous data while still supporting smooth in-scope refreshes.
 */
export function useScopedRpcQuery<T>(options: ScopedRpcQueryOptions<T>): ScopedRpcQueryState<T> {
  const { enabled, requestKey, scopeKey } = options;
  const latestRef = useRef(options);
  latestRef.current = options;

  const [result, setResult] = useState<{ key: string; scopeKey: string; value: T }>();
  const [lastReady, setLastReady] = useState<{ scopeKey: string; value: T }>();

  useEffect(() => {
    if (!enabled) return;
    let current = true;
    const { fetch: run, fallback, isReady, onBeforeSettle } = latestRef.current;
    const settle = (value: T) => {
      if (!current) return;
      if (onBeforeSettle?.(value) === false) return;
      if (isReady?.(value)) {
        setLastReady({ scopeKey, value });
      }
      setResult({ key: requestKey, scopeKey, value });
    };
    void run().then(settle, () => settle(fallback));
    return () => { current = false; };
  }, [enabled, requestKey, scopeKey]);

  const clear = useCallback(() => {
    setResult(undefined);
    setLastReady(undefined);
  }, []);

  const exact = result?.key === requestKey ? result.value : undefined;
  const scoped = result?.scopeKey === scopeKey ? result.value : undefined;
  const scopedLastReady = lastReady?.scopeKey === scopeKey ? lastReady.value : undefined;
  const isFetching = enabled && exact === undefined;

  return { isFetching, exact, scoped, scopedLastReady, clear };
}
