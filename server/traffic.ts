import { URL } from "node:url";
import { isIP } from "node:net";
import { z } from "zod";
import type { SessionRoute } from "../shared/route.ts";
import { gatewayVersion, type MagpieConfig } from "./config.ts";
import { abortable, readBoundedJson } from "./budget.ts";

const count = z.number().int().nonnegative().safe();
const attemptSchema = z.object({
  id: z.string(), model: z.string().optional(), done: z.boolean(),
});
const seatSchema = z.object({ id: z.string(), provider: z.string() });
const traceRouteSchema = z.object({
  id: count,
  time: z.string(),
  session: z.string(),
  model: z.string(),
  provider: z.string(),
  done: z.boolean(),
  bytes: count.optional(),
  contentAt: count.optional(),
  tries: z.array(attemptSchema),
  order: z.array(seatSchema),
  left: z.array(seatSchema).optional(),
});
export const traceSchema = z.object({ object: z.literal("trace"), routes: z.array(z.unknown()) });
const traceBytes = 8 * 1024 * 1024;
const traceCacheMs = 400;
const maxGateways = 4;
type Candidate = Pick<z.infer<typeof traceRouteSchema>, "model" | "done" | "bytes" | "contentAt"> & {
  attempts: Pick<SessionRoute["tries"][number], "model" | "done">[];
};
type TraceBucket = { rows: unknown[]; candidates?: Candidate[] };
type TraceIndex = Map<string, TraceBucket>;
type CacheEntry = {
  controller: AbortController;
  promise: Promise<TraceIndex | undefined>;
  expires: number;
  timer?: ReturnType<typeof setTimeout>;
  users: number;
};

export function isLoopbackGateway(value: string): boolean {
  const host = new URL(value).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "localhost" || host === "::1" || (isIP(host) === 4 && host.startsWith("127."));
}

export function fetchTrace(config: MagpieConfig, signal: AbortSignal, request: typeof fetch) {
  return request(new URL("v1/magpie/trace", config.url), {
    headers: config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {},
    redirect: "error", signal,
  });
}

function traceKey(session: string, id: number, time: string) {
  return JSON.stringify([session, id, time]);
}

function projectTrace(body: unknown, filter?: string): TraceIndex | undefined {
  const parsed = traceSchema.safeParse(body);
  if (!parsed.success) return;
  const index: TraceIndex = new Map();
  for (const value of parsed.data.routes) {
    if (!value || typeof value !== "object" || !("session" in value && "id" in value && "time" in value)
      || typeof value.session !== "string" || value.session.length > 128 || typeof value.id !== "number"
      || typeof value.time !== "string" || value.time.length > 64) continue;
    const key = traceKey(value.session, value.id, value.time);
    if (filter && filter !== key) continue;
    const bucket = index.get(key);
    if (bucket) bucket.rows.push(value);
    else index.set(key, { rows: [value] });
  }
  return index;
}

function candidatesFor(bucket: TraceBucket): Candidate[] {
  return bucket.candidates ??= bucket.rows.flatMap((value) => {
    const item = traceRouteSchema.safeParse(value);
    if (!item.success) return [];
    const row = item.data;
    const seats = new Map<string, string>();
    for (const seat of [...row.order, ...(row.left ?? [])]) {
      if (!seats.has(seat.id)) seats.set(seat.id, seat.provider);
    }
    const attempts = row.tries.map((attempt) => {
      const provider = seats.get(attempt.id) ?? row.provider;
      return { model: provider && attempt.model ? `${provider}/${attempt.model}` : attempt.model || "", done: attempt.done };
    });
    return [{ model: row.model, done: row.done, bytes: row.bytes, contentAt: row.contentAt, attempts }];
  });
}

/** Retain only matching fields and counters. The client receives counters for its exact route. */
function matchIndex(index: TraceIndex | undefined, session: string, route: SessionRoute): SessionRoute {
  const bucket = index?.get(traceKey(session, route.id, route.time));
  if (!bucket) return route;
  let match: Candidate | undefined;
  for (const row of candidatesFor(bucket)) {
    if (row.model !== route.asked || row.done !== route.done || row.attempts.length !== route.tries.length
      || !row.attempts.every((attempt, i) => attempt.model === route.tries[i].model && attempt.done === route.tries[i].done)) continue;
    if (match && (match.bytes ?? 0) !== (row.bytes ?? 0)) return route;
    match ??= row;
  }
  return match ? {
    ...route,
    // Magpie's Route.bytes uses omitempty: a matching supported trace with no bytes means 0.
    bytes: match.bytes ?? 0,
    contentAt: match.contentAt || undefined,
  } : route;
}

export function matchTraffic(body: unknown, session: string, route: SessionRoute): SessionRoute {
  return matchIndex(projectTrace(body, traceKey(session, route.id, route.time)), session, route);
}

export function createTrafficReader(request: typeof fetch = fetch, now = Date.now) {
  const cache = new Map<ReturnType<typeof gatewayVersion>, CacheEntry>();

  function remove(key: ReturnType<typeof gatewayVersion>, entry: CacheEntry) {
    if (cache.get(key) === entry) cache.delete(key);
    clearTimeout(entry.timer);
    entry.controller.abort();
  }

  async function load(config: MagpieConfig, key: ReturnType<typeof gatewayVersion>, entry: CacheEntry) {
    const signal = entry.controller.signal;
    const timeout = setTimeout(() => entry.controller.abort(), Math.min(2_000, config.timeoutMs));
    let ttl = traceCacheMs;
    try {
      const response = await abortable(fetchTrace(config, signal, request), signal);
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        ttl = [401, 403, 404].includes(response.status) ? 30_000 : 2_500;
        return;
      }
      const index = projectTrace(await readBoundedJson(response, traceBytes, signal));
      if (!index) ttl = 2_500;
      return index;
    } catch {
      ttl = 2_500;
      return;
    } finally {
      clearTimeout(timeout);
      if (cache.get(key) === entry) {
        entry.expires = now() + ttl;
        entry.timer = setTimeout(() => remove(key, entry), ttl);
        entry.timer.unref();
      }
    }
  }

  const read = async (
    config: MagpieConfig, session: string, route: SessionRoute, signal: AbortSignal,
  ): Promise<SessionRoute> => {
    if (route.bytes !== undefined || !isLoopbackGateway(config.url) || signal.aborted) return route;
    const key = gatewayVersion(config);
    let entry = cache.get(key);
    if (!entry || entry.expires <= now()) {
      if (entry) remove(key, entry);
      if (cache.size >= maxGateways) {
        const oldest = cache.entries().next().value;
        if (oldest) remove(...oldest);
      }
      const next = { controller: new AbortController(), expires: Infinity, users: 0 } as CacheEntry;
      cache.set(key, next);
      next.promise = load(config, key, next);
      entry = next;
    }
    entry.users++;
    try {
      return matchIndex(await abortable(entry.promise, signal), session, route);
    } catch {
      return route;
    } finally {
      entry.users--;
      if (!entry.users && entry.expires === Infinity) remove(key, entry);
    }
  };
  return Object.assign(read, {
    clear() {
      for (const [key, entry] of cache) remove(key, entry);
    },
  });
}
