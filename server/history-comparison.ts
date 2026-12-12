import { createHash, randomBytes } from "node:crypto";
import {
  historyPageSizes, type ComparisonInput, type ComparisonOutput, type HistoryInput, type HistoryOutput,
  type TrendInput, type TrendOutput,
} from "../shared/history.ts";
import { gatewayVersion, readConfig, type MagpieConfig } from "./config.ts";
import {
  gatewayHistoryPageSize, gatewayRequests, historyAccountNames, historyRows, projectHistoryRequest,
  readGatewayHistoryPage, type HistoryRecord, type HistoryRows,
} from "./history.ts";
import { abortable, combineSignals, throwIfAborted } from "./budget.ts";

const maxRequests = 50_000;
const maxScanPages = 512;
const overlap = 16;
const softTtlMs = 2 * 60_000;
const hardTtlMs = 10 * 60_000;
const maxCachedRecords = 2 * maxRequests;
const maxConcurrentScans = 2;
const comparisonBudgetMs = 25_000;
const maxTrendBuckets = 128;
const maxCachedTrends = 4;
type Period = HistoryInput["period"];
type Comparison = Extract<ComparisonOutput, { state: "ready" }>;
type ReadySnapshot = {
  state: "ready";
  id: string;
  comparison: Comparison;
  routes: Map<string, Group>;
  records: number;
  trends: Map<string, TrendOutput>;
};
type Snapshot = ReadySnapshot | Exclude<ComparisonOutput, { state: "ready" }>;
type CacheEntry = { snapshot: ReadySnapshot; since: number };
type CacheOptions = { now?: () => number; hardTtlMs?: number; rowsFor?: HistoryRows; currentGeneration?: () => number };
type Budget = { signal: AbortSignal; deadline: number };
type Group = { id: string; name: string; records: HistoryRecord[]; buckets?: Map<number, HistoryRecord[]> };
type Model = { id: string; name: string; requests: number; providers: Map<string, Group> };

function identity(...parts: unknown[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function median(sorted: number[]) {
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function summarize(records: HistoryRecord[]) {
  const firstToken: number[] = [];
  const speeds: number[] = [];
  for (const { row } of records) {
    if (row.outcome !== "completed") continue;
    if (row.ttftMs !== undefined) firstToken.push(row.ttftMs);
    if (row.speed && !row.speed.lowerBound) speeds.push(row.speed.tps);
  }
  firstToken.sort((a, b) => a - b);
  speeds.sort((a, b) => a - b);
  return {
    requests: records.length,
    ttft: firstToken.length ? {
      p50: median(firstToken), p90: firstToken[Math.ceil(firstToken.length * 0.9) - 1], count: firstToken.length,
    } : undefined,
    speed: speeds.length ? { p50: median(speeds), count: speeds.length } : undefined,
  };
}

function historyBucket(time: number, period: Period) {
  const day = new Date(time);
  day.setHours(0, 0, 0, 0);
  const midnight = day.getTime();
  day.setDate(day.getDate() + 1);
  day.setHours(0, 0, 0, 0);
  const tomorrow = day.getTime();
  if (period !== "today") return { start: midnight, end: tomorrow };
  const hour = 3_600_000;
  const start = midnight + Math.floor((time - midnight) / hour) * hour;
  return { start, end: Math.min(start + hour, tomorrow) };
}

function bucketsFor(group: Group, period: Period) {
  if (group.buckets) return group.buckets;
  const buckets = new Map<number, HistoryRecord[]>();
  for (const record of group.records) {
    const { start } = historyBucket(record.row.time, period);
    const rows = buckets.get(start);
    if (rows) rows.push(record);
    else buckets.set(start, [record]);
  }
  return group.buckets = buckets;
}

function trend(snapshot: ReadySnapshot, modelId: string, period: Period): TrendOutput {
  const model = snapshot.comparison.models.find(({ id }) => id === modelId);
  const observed = new Set<number>();
  const groups = (model?.providers ?? []).map(({ id, name }) => {
    const buckets = bucketsFor(snapshot.routes.get(id)!, period);
    for (const start of buckets.keys()) observed.add(start);
    return { id, name, buckets };
  });
  const starts = [...observed].sort((a, b) => a - b).slice(-maxTrendBuckets);
  const included = new Set(starts);
  const providers = groups.map(({ id, name, buckets }) => {
    const points = [];
    for (const [start, records] of buckets) {
      if (!included.has(start)) continue;
      const { requests, ttft, speed } = summarize(records);
      points.push({
        start, requests,
        p90: ttft && { value: ttft.p90, count: ttft.count },
        tpsP50: speed && { value: speed.p50, count: speed.count },
      });
    }
    return { id, name, points };
  });
  const slots: ReturnType<typeof historyBucket>[] = [];
  let gapBudget = maxTrendBuckets - starts.length;
  for (const start of starts) {
    const bucket = historyBucket(start, period);
    if (slots.length) {
      let next = slots[slots.length - 1].end;
      const gaps: typeof slots = [];
      while (next < bucket.start && gaps.length < Math.min(32, gapBudget)) {
        const gap = historyBucket(next, period);
        gaps.push(gap);
        next = gap.end;
      }
      if (next === bucket.start) {
        slots.push(...gaps);
        gapBudget -= gaps.length;
      }
    }
    slots.push(bucket);
  }
  return { state: "ready", snapshot: snapshot.id, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, buckets: slots, providers };
}

function timestampOf(value: unknown): unknown {
  return value && typeof value === "object" && "t" in value ? value.t : undefined;
}

function resumeAfter(rows: unknown[], anchor: string[], time: unknown) {
  let match = -1;
  for (let end = anchor.length - 1; end < rows.length; end++) {
    if (timestampOf(rows[end]) !== time) continue;
    if (!anchor.every((value, index) => value === JSON.stringify(rows[end - anchor.length + 1 + index]))) continue;
    if (match !== -1) return -1;
    match = end;
  }
  return match;
}

async function scan(
  config: MagpieConfig, period: Period, request: typeof fetch, signal: AbortSignal,
  deadline: number, anchorSize: number,
): Promise<Snapshot | undefined> {
  const models = new Map<string, Model>();
  const routes = new Map<string, Group>();
  let offset = 0;
  let seen = 0;
  let records = 0;
  let anchor: string[] | undefined;
  let tailTime: unknown;
  let limitedTo: number | undefined;
  for (let pageNumber = 0; ; pageNumber++) {
    const timeoutMs = Math.min(config.timeoutMs, deadline - Date.now());
    if (pageNumber >= maxScanPages || signal.aborted || timeoutMs <= 0) return { state: "unavailable" };
    const page = await readGatewayHistoryPage({ ...config, timeoutMs }, period, offset, gatewayHistoryPageSize, request,
      { signal, overview: false, source: "through" });
    if (signal.aborted || Date.now() >= deadline) return { state: "unavailable" };
    if (page.state !== "ready") return page;
    if (page.offset !== offset) return;

    // With newest-first offsets, completed requests can shift the next page.
    // Resume after the previous tail to avoid silently duplicating or skipping rows.
    const previous = anchor ? resumeAfter(page.rows, anchor, tailTime) : -1;
    if (anchor && previous < 0) return;
    const fresh = page.rows.slice(previous + 1);
    const chunk = fresh.slice(0, maxRequests - seen);
    const names = historyAccountNames(page.accounts);
    for (const source of gatewayRequests(chunk)) {
      if (source.handed_on || !source.provider?.trim() || !source.served?.trim()) continue;
      const record = projectHistoryRequest(source, names, config.apiKey);
      if (!record?.row.model || !record.row.provider) continue;

      let model = models.get(source.served);
      if (!model) {
        model = { id: identity(source.served), name: record.row.model, requests: 0, providers: new Map() };
        models.set(source.served, model);
      }
      let group = model.providers.get(source.provider);
      if (!group) {
        group = { id: identity(source.provider, source.served), name: record.row.provider, records: [] };
        model.providers.set(source.provider, group);
        routes.set(group.id, group);
      }
      group.records.push(record);
      model.requests++;
      records++;
    }

    seen += chunk.length;
    const end = page.offset + page.rows.length;
    if (seen === maxRequests) {
      if (fresh.length > chunk.length || end < page.total) limitedTo = seen;
      break;
    }
    if (end >= page.total) break;
    if (fresh.length === 0 || end - 1 <= offset) return;
    const overlapSize = Math.min(anchorSize > 8 ? overlap * 2 : overlap, page.rows.length - 1);
    anchor = page.rows.slice(-Math.min(anchorSize, overlapSize)).map((row) => JSON.stringify(row));
    tailTime = timestampOf(page.rows.at(-1));
    offset = end - overlapSize;
  }
  const id = randomBytes(32).toString("hex");
  return {
    state: "ready", id, routes, records, trends: new Map(),
    comparison: {
      state: "ready", snapshot: id, limitedTo,
      models: [...models.values()].sort((a, b) => b.requests - a.requests || a.name.localeCompare(b.name)).map((model) => ({
        id: model.id, name: model.name,
        providers: [...model.providers.values()].map(({ id, name, records }) => ({ id, name, ...summarize(records) })).sort((a, b) =>
          (a.ttft?.p50 ?? Infinity) - (b.ttft?.p50 ?? Infinity) || b.requests - a.requests || a.name.localeCompare(b.name)),
      })),
    },
  };
}

export function createHistoryComparison(
  loadConfig: () => Promise<MagpieConfig> = readConfig, request: typeof fetch = fetch, options: CacheOptions = {},
) {
  const now = options.now ?? Date.now;
  const hardTtl = options.hardTtlMs ?? hardTtlMs;
  const rowsFor = options.rowsFor ?? historyRows;
  const cache = new Map<Period, CacheEntry>();
  const flights = new Map<Period, Promise<Snapshot>>();
  const running = new Set<Promise<Snapshot>>();
  const lifetime = new AbortController();
  let version = new AbortController();
  let key: ReturnType<typeof gatewayVersion> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const unavailable = { state: "unavailable" } as const;
  const expired = { state: "expired" } as const;

  function prune() {
    clearTimeout(timer);
    timer = undefined;
    let expiry = Infinity;
    for (const [period, entry] of cache) {
      const end = entry.since + hardTtl;
      if (end <= now()) cache.delete(period);
      else expiry = Math.min(expiry, end);
    }
    if (expiry !== Infinity) {
      timer = setTimeout(prune, Math.max(1, expiry - now()));
      timer.unref();
    }
  }

  function invalidate() {
    version.abort();
    version = new AbortController();
    key = undefined;
    flights.clear();
    cache.clear();
    prune();
  }

  function scope(config: MagpieConfig, budget: Budget) {
    if (budget.signal.aborted || !isCurrent(config)) return;
    const next = gatewayVersion(config);
    if (key !== next) {
      invalidate();
      key = next;
    }
    return { ...budget, signal: combineSignals([budget.signal, version.signal]) };
  }

  function isCurrent(config: MagpieConfig) {
    return config.generation === undefined || !options.currentGeneration || config.generation === options.currentGeneration();
  }

  async function withinBudget<T>(work: (budget: Budget) => Promise<T>): Promise<T | typeof unavailable> {
    const deadline = Date.now() + comparisonBudgetMs;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), comparisonBudgetMs);
    const signal = combineSignals([lifetime.signal, controller.signal]);
    try {
      throwIfAborted(signal);
      const result = await work({ deadline, signal });
      return Date.now() < deadline ? result : unavailable;
    } catch {
      return unavailable;
    } finally {
      clearTimeout(timer);
    }
  }

  function remember(period: Period, snapshot: ReadySnapshot) {
    cache.set(period, { snapshot, since: now() });
    prune();
    let count = [...cache.values()].reduce((sum, entry) => sum + entry.snapshot.records, 0);
    for (const [oldPeriod, { snapshot: oldest }] of [...cache].sort((a, b) => a[1].since - b[1].since)) {
      if (count <= maxCachedRecords) break;
      if (oldPeriod !== period) {
        cache.delete(oldPeriod);
        count -= oldest.records;
      }
    }
    prune();
  }

  async function run(config: MagpieConfig, period: Period, { signal, deadline }: Budget): Promise<Snapshot> {
    while (running.size >= maxConcurrentScans) {
      await abortable(Promise.race(running), signal);
    }
    throwIfAborted(signal);
    const task = (async () => {
      const first = await scan(config, period, request, signal, deadline, 8);
      return first ?? await scan(config, period, request, signal, deadline, 16) ?? unavailable;
    })().catch(() => unavailable);
    running.add(task);
    try {
      const snapshot = await task;
      if (signal.aborted || Date.now() >= deadline || !isCurrent(config)) return unavailable;
      if (snapshot.state === "ready") remember(period, snapshot);
      return snapshot;
    } finally {
      running.delete(task);
    }
  }

  async function load(
    config: MagpieConfig, period: Period, budget: Budget, refresh = false, keepSnapshot = false,
  ): Promise<Snapshot> {
    prune();
    const cached = cache.get(period);
    if (cached && !refresh && (keepSnapshot || cached.since + softTtlMs > now())) return cached.snapshot;
    const pending = flights.get(period);
    if (pending) return abortable(pending, budget.signal);
    const flight = run(config, period, budget).catch(() => unavailable).finally(() => {
      if (flights.get(period) === flight) flights.delete(period);
    });
    flights.set(period, flight);
    return flight;
  }

  function pinned(period: Period, expected: string): ReadySnapshot | undefined {
    prune();
    const snapshot = cache.get(period)?.snapshot;
    if (snapshot?.id === expected) return snapshot;
  }

  return {
    invalidate,
    dispose() {
      lifetime.abort();
      invalidate();
    },
    async compare({ period, refresh }: ComparisonInput): Promise<ComparisonOutput> {
      return withinBudget(async (budget) => {
        const config = await abortable(loadConfig(), budget.signal);
        const scoped = scope(config, budget);
        if (!scoped) return unavailable;
        const snapshot = await load(config, period, scoped, refresh);
        if (scoped.signal.aborted || !isCurrent(config)) return unavailable;
        return snapshot.state === "ready" ? snapshot.comparison : snapshot;
      });
    },
    async trend({ period, model, snapshot: expected }: TrendInput): Promise<TrendOutput> {
      if (lifetime.signal.aborted && expected) return expired;
      return withinBudget(async (budget) => {
        const config = await abortable(loadConfig(), budget.signal);
        const scoped = scope(config, budget);
        if (!scoped) return expected ? expired : unavailable;
        const snapshot = expected ? pinned(period, expected) : await load(config, period, scoped, false, true);
        if (!snapshot || scoped.signal.aborted || !isCurrent(config)) return expected ? expired : unavailable;
        if (snapshot.state !== "ready") return snapshot;
        const previous = snapshot.trends.get(model);
        if (previous) return previous;
        const output = trend(snapshot, model, period);
        const oldest = snapshot.trends.keys().next().value;
        if (snapshot.trends.size >= maxCachedTrends && oldest) snapshot.trends.delete(oldest);
        snapshot.trends.set(model, output);
        return output;
      });
    },
    async details(
      { period, offset, limit = historyPageSizes[0], route, bucket, snapshot: expected, refresh }: HistoryInput,
      list?: Parameters<typeof historyRows>[2],
    ): Promise<HistoryOutput> {
      const pinnedId = refresh ? undefined : expected;
      if (lifetime.signal.aborted && pinnedId) return expired;
      return withinBudget(async (budget) => {
        const config = await abortable(loadConfig(), budget.signal);
        const scoped = scope(config, budget);
        if (!scoped) return pinnedId ? expired : unavailable;
        const { signal } = scoped;
        const snapshot = pinnedId ? pinned(period, pinnedId) : await load(config, period, scoped, refresh, true);
        if (!snapshot || signal.aborted || !isCurrent(config)) return pinnedId ? expired : unavailable;
        if (snapshot.state !== "ready") return snapshot;
        const group = route ? snapshot.routes.get(route) : undefined;
        const records = (group && (bucket === undefined ? group.records
          : bucketsFor(group, period).get(historyBucket(bucket, period).start))) ?? [];
        const rows = await abortable(rowsFor(records.slice(offset, offset + limit), config.apiKey, list, { refresh, signal }), signal)
          .catch((error) => {
            if (!signal.aborted) throw error;
            return [];
          });
        if (signal.aborted || !isCurrent(config) || (pinnedId && !pinned(period, pinnedId))) return pinnedId ? expired : unavailable;
        return { state: "ready" as const, rows, offset, total: records.length };
      });
    },
  };
}
