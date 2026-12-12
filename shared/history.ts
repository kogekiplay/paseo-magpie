import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const historyPeriods = ["today", "7d", "30d"] as const;
export const historySources = ["all", "through", "direct", "reported"] as const;
export type HistorySource = (typeof historySources)[number];
export const historyRowSources = ["gateway", "local", "reported"] as const;
export type HistoryRowSource = (typeof historyRowSources)[number];
export const historyPageSizes = [30, 50, 100] as const;
export const historyProtocols = ["Anthropic", "Responses", "Chat", "Gemini"] as const;
export const historyAccessTypes = ["subscription", "api"] as const;

const comparisonId = z.string().regex(/^[a-f0-9]{64}$/);
const timestamp = z.number().int().positive().safe();
const count = z.number().int().nonnegative().safe();
const historyError = z.object({ state: z.enum(["forbidden", "unsupported", "unavailable"]) });

export const historyInput = z.object({
  period: z.enum(historyPeriods),
  source: z.enum(historySources).optional(),
  offset: z.number().int().nonnegative().safe(),
  limit: z.literal(historyPageSizes).optional(),
  route: comparisonId.optional(),
  bucket: timestamp.optional(),
  snapshot: comparisonId.optional(),
  refresh: z.boolean().optional(),
}).strict();

const historyRow = z.object({
  time: z.number().int().positive().safe(),
  source: z.enum(historyRowSources).optional(),
  agent: z.string(),
  provider: z.string(),
  model: z.string(),
  requestedModel: z.string().optional(),
  account: z.string().optional(),
  access: z.enum(historyAccessTypes).optional(),
  protocol: z.object({
    upstream: z.enum(historyProtocols),
    client: z.enum(historyProtocols).optional(),
    websocket: z.boolean(),
  }).optional(),
  inputTokens: z.number().int().nonnegative().safe().optional(),
  outputTokens: z.number().int().nonnegative().safe().optional(),
  cacheHit: z.number().min(0).max(1).optional(),
  costUsd: z.number().nonnegative().optional(),
  credits: z.number().nonnegative().optional(),
  status: z.number().int().optional(),
  outcome: z.enum(["completed", "failed", "canceled"]),
  ttftMs: z.number().positive().optional(),
  durationMs: z.number().positive().optional(),
  speed: z.object({ tps: z.number().positive(), lowerBound: z.boolean() }).optional(),
  session: z.object({ agentId: z.string().min(1), title: z.string() }).optional(),
});

const usageTotals = z.object({
  requests: count,
  costUsd: z.number().nonnegative(),
  unpriced: count,
  tokens: count,
  input: count,
  output: count,
  cacheRead: count,
  cacheWrite: count,
  cacheHit: z.number().min(0).max(1).optional(),
});

const usageOverview = z.object({
  totals: usageTotals,
  bucket: z.enum(["hour", "day"]).optional(),
  series: z.array(usageTotals.extend({ time: z.iso.datetime({ offset: true }) })).max(32),
});

const sourceSummary = z.object({
  requests: count,
  tokens: count,
});
const historySourceBreakdown = z.object({
  all: sourceSummary,
  through: sourceSummary,
  direct: sourceSummary,
  reported: sourceSummary,
});

export const historyOutput = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("ready"),
    rows: z.array(historyRow).max(Math.max(...historyPageSizes)),
    offset: z.number().int().nonnegative().safe(),
    total: z.number().int().nonnegative().safe(),
    overview: usageOverview.optional(),
    sources: historySourceBreakdown.optional(),
  }),
  historyError,
  z.object({ state: z.literal("expired") }),
]);

const comparisonInput = z.object({
  period: z.enum(historyPeriods),
  refresh: z.boolean().optional(),
}).strict();

const comparisonProvider = z.object({
  id: comparisonId,
  name: z.string(),
  requests: z.number().int().positive(),
  ttft: z.object({ p50: z.number().positive(), p90: z.number().positive(), count: z.number().int().positive() }).optional(),
  speed: z.object({ p50: z.number().positive(), count: z.number().int().positive() }).optional(),
});

const comparisonOutput = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("ready"),
    snapshot: comparisonId,
    limitedTo: z.number().int().positive().optional(),
    models: z.array(z.object({ id: comparisonId, name: z.string(), providers: z.array(comparisonProvider) })),
  }),
  historyError,
]);

const trendInput = z.object({
  period: z.enum(historyPeriods),
  model: comparisonId,
  snapshot: comparisonId.optional(),
}).strict();
const measurement = z.object({ value: z.number().positive(), count: z.number().int().positive() });
const trendPoint = z.object({
  start: timestamp,
  requests: z.number().int().positive(),
  p90: measurement.optional(),
  tpsP50: measurement.optional(),
});
const trendOutput = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("ready"),
    snapshot: comparisonId,
    timeZone: z.string(),
    buckets: z.array(z.object({ start: timestamp, end: timestamp })),
    providers: z.array(z.object({ id: comparisonId, name: z.string(), points: z.array(trendPoint) })),
  }),
  historyError,
  z.object({ state: z.literal("expired") }),
]);

export const getHistory = defineRpc({ name: "history.list", input: historyInput, output: historyOutput });
export const getComparison = defineRpc({ name: "history.compare", input: comparisonInput, output: comparisonOutput });
export const getTrend = defineRpc({ name: "history.trend", input: trendInput, output: trendOutput });

export type HistoryInput = z.infer<typeof historyInput>;
export type HistoryOutput = z.infer<typeof historyOutput>;
export type HistoryRow = z.infer<typeof historyRow>;
export type HistorySourceBreakdown = z.infer<typeof historySourceBreakdown>;
export type HistoryPageSize = (typeof historyPageSizes)[number];
export type UsageOverviewData = z.infer<typeof usageOverview>;
export type ComparisonInput = z.infer<typeof comparisonInput>;
export type ComparisonOutput = z.infer<typeof comparisonOutput>;
export type ComparisonProvider = z.infer<typeof comparisonProvider>;
export type TrendInput = z.infer<typeof trendInput>;
export type TrendOutput = z.infer<typeof trendOutput>;
