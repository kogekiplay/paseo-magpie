import { createHash } from "node:crypto";
import { z } from "zod";
import {
  historyAccessTypes, historyPageSizes, type HistoryInput, type HistoryOutput, type HistoryRow,
  type HistoryRowSource, type HistorySource, type HistorySourceBreakdown, type UsageOverviewData,
} from "../shared/history.ts";
import { readConfig, type MagpieConfig } from "./config.ts";
import { safeDisplayText } from "./redact.ts";
import { abortable, combineSignals, readBoundedJson, throwIfAborted, timeoutSignal } from "./budget.ts";

const count = z.number().int().nonnegative().safe();
const optionalCount = count.optional().catch(undefined);
const optionalText = z.string().optional().catch(undefined);
const optionalCharge = z.number().nonnegative().optional().catch(undefined);
export const gatewayHistoryPageSize = 500;
const maxHistoryPageBytes = 4 * 1024 * 1024;
const directoryBudgetMs = 1_500;
const directoryPageLimit = 50;
const directoryCacheMs = 8_000;
const pluginPrefix = "plugin:";
const totalsFields = z.object({
  calls: count, input: count, output: count, cache_read: count, cache_write: count,
  cache_unknown: count.default(0), cost: z.number().nonnegative(), unpriced: count.default(0),
});
function safeTokenCount({ input, output, cache_read, cache_write }: z.infer<typeof totalsFields>) {
  return Number.isSafeInteger(input + output + cache_read + cache_write);
}
const usageTotals = totalsFields.refine(safeTokenCount);
// Source blocks can omit zero fields. Distinguish a missing block from an invalid one.
const sourceTotals = totalsFields.extend({
  input: count.default(0), output: count.default(0), cache_read: count.default(0), cache_write: count.default(0),
  cost: totalsFields.shape.cost.default(0),
}).refine(safeTokenCount).optional().nullable().catch(null);
const usageBySource = z.object({ through: sourceTotals, direct: sourceTotals, reported: sourceTotals });
const gatewayPoint = z.object({ time: z.iso.datetime({ offset: true }) });
const usageSeries = z.object({
  bucket: z.enum(["hour", "day"]),
  series: z.array(z.intersection(usageTotals, gatewayPoint)).max(32),
});
const usagePage = z.object({
  rows: z.array(z.unknown()).max(gatewayHistoryPageSize),
  offset: count, total: count,
  accounts: z.array(z.object({ id: z.string(), name: optionalText })).optional().catch(undefined),
});
const usageRow = z.object({
  t: z.iso.datetime({ offset: true }),
  agent: z.string(),
  agentName: optionalText,
  source: z.string().optional(),
  provider: z.string().optional(),
  providerName: z.string().optional(),
  model: optionalText,
  served: optionalText,
  req: optionalText,
  providerAccount: optionalText,
  signed_in: z.object({ id: z.string(), name: optionalText }).optional().catch(undefined),
  session_provider: optionalText,
  session_account: optionalText,
  host: optionalText,
  access: z.enum(historyAccessTypes).optional().catch(undefined),
  ep: optionalText,
  ws: z.boolean().optional().catch(undefined),
  status: z.number().int().min(0).max(599).optional(),
  err: z.string().optional(),
  canceled: z.boolean().optional(),
  handed_on: z.boolean().optional(),
  ms: count.optional(),
  ttft_ms: count.optional(),
  first_text_ms: count.optional(),
  first_reasoning_ms: count.optional(),
  flow_ms: count.optional(),
  in: optionalCount,
  out: optionalCount,
  cache_read: optionalCount,
  cache_write: optionalCount,
  cache_unknown: z.boolean().optional().catch(undefined),
  priced: z.boolean().optional().catch(undefined),
  cost: optionalCharge,
  credits: optionalCharge,
  reasoning: count.optional(),
  reasoning_hidden: z.boolean().optional(),
  session: z.string().optional().catch(undefined),
  native_session: z.string().optional().catch(undefined),
});

type UsageRow = z.infer<typeof usageRow>;
type UsagePage = z.infer<typeof usagePage> & { overview?: UsageOverviewData; sources?: HistorySourceBreakdown };
export type HistoryRecord = { row: HistoryRow; sessionKey?: string };
type HistorySession = NonNullable<HistoryRow["session"]>;
type SessionIdentity = { provider: string; sessionId: string | null };
type SessionPersistence = SessionIdentity & { nativeHandle?: string; metadata?: Record<string, unknown> };
type SessionDirectory = (options: {
  filter: { includeArchived: true; includeBackground: true };
  sort: [{ key: "created_at"; direction: "asc" }];
  page: { limit: 200; cursor?: string };
  timeout?: number;
}) => Promise<{
  entries: { agent: {
    id: string;
    title: string | null;
    runtimeInfo?: SessionIdentity;
    persistence: SessionPersistence | null;
  } }[];
  pageInfo: { nextCursor: string | null };
}>;

// Match the Magpie Usage Requests view: decoded generation rate when it can be
// timed, otherwise the same lower bounds. A withheld burst is not a measurement.
function measureSpeed(row: UsageRow): HistoryRow["speed"] {
  const {
    ms = 0, ttft_ms: ttft = 0, out = 0, reasoning = 0, first_text_ms: text = 0,
    first_reasoning_ms: firstReasoning = 0, flow_ms: flow = 0, reasoning_hidden: hidden,
  } = row;
  const textOnly = reasoning > 0 && firstReasoning === 0;
  const start = textOnly ? text : firstReasoning ? Math.min(firstReasoning, ttft) : ttft;
  const tokens = textOnly ? out - reasoning : out;
  const window = ms - start;
  const tail = ms - (reasoning && text ? text : ttft);
  const validRate = (n: number, w: number) => n > 0 && w >= 100 && n * 1_000 <= 10_000 * w;
  if (
    ttft > 0 && (!hidden || text || firstReasoning) && (!textOnly || text > 0) && reasoning <= out
    && validRate(tokens, window) && !(flow > 0 && flow * 4 < tail)
    && !(window < 1_000 && start > 4 * window)
    && !(reasoning && text && (out - reasoning) * (text - ttft) > 20 * reasoning * tail)
  ) return { tps: tokens * 1_000 / window, lowerBound: false };

  const afterFirst = ms - ttft;
  const answer = out - reasoning;
  if (ttft > 0 && reasoning > 0 && !text && answer >= 100 && afterFirst >= 1_000
    && validRate(answer, afterFirst) && !(flow > 0 && flow * 4 < afterFirst)
  ) return { tps: answer * 1_000 / afterFirst, lowerBound: true };

  if (out >= 1_000 && ms >= 1_000 && validRate(out, ms)) return { tps: out * 1_000 / ms, lowerBound: true };
}

function safeLabel(value: string | undefined, secret?: string) {
  return value ? safeDisplayText(value, secret, 160) : "";
}

function displayAccount(row: UsageRow, names: ReadonlyMap<string, string | undefined>, secret?: string) {
  const host = row.host ?? "";
  const separator = host.lastIndexOf(" as ");
  const account = row.source === "log" ? row.session_account : row.providerAccount || (separator >= 0 ? host.slice(separator + 4) : "");
  const id = account?.trim();
  if (!id) return;
  const name = names.get(id)?.trim();
  if (name && name.toLowerCase() !== id.toLowerCase() && !name.includes("@")) return safeLabel(name, secret) || undefined;
  const tag = createHash("sha256").update(id).digest("hex").slice(0, 6);
  const initials = /^([a-z0-9]{1,2})[^@\s]*@[^@\s]+$/i.exec(id)?.[1];
  return initials && safeLabel(id, secret) === id ? `${initials}•• #${tag}` : `#${tag}`;
}

type Protocol = NonNullable<HistoryRow["protocol"]>["upstream"];

function protocolOf(path: string): Protocol | undefined {
  if (/\/messages\b/.test(path)) return "Anthropic";
  if (/\/responses\b/.test(path)) return "Responses";
  if (/\/chat\/completions\b/.test(path)) return "Chat";
  if (/[gG]enerateContent|\/generate\b/.test(path)) return "Gemini";
}

function displayProtocol(row: UsageRow): HistoryRow["protocol"] {
  if (!row.ep) return;
  const [first, last] = row.ep.split(" → ", 2);
  const client = protocolOf(first);
  const upstream = last ? protocolOf(last) : client;
  if (upstream) return {
    upstream, ...(client && client !== upstream ? { client } : {}), websocket: row.ws === true,
  };
}

function cacheHitOf(row: UsageRow) {
  if (row.cache_unknown) return;
  const read = row.cache_read ?? 0;
  const prompt = (row.in ?? 0) + read + (row.cache_write ?? 0);
  if (prompt > 0) return read / prompt;
}

function sessionKey(provider: string, id: string) {
  const key = JSON.stringify([provider, id]);
  return key.length <= 640 ? key : `sha256:${createHash("sha256").update(key).digest("hex")}`;
}

const sessionProviders = new Map([["agy", "antigravity"], ["claude-desktop", "claude"]]);
const agentNames = new Map([
  ["codex", "Codex"], ["claude", "Claude Code"], ["agy", "Antigravity CLI"], ["opencode", "OpenCode"],
]);

function requestSessionKey(row: UsageRow) {
  const id = row.native_session || row.session;
  return row.agent && id ? sessionKey(sessionProviders.get(row.agent) ?? row.agent, id) : undefined;
}

function pluginSessionId(envelope: unknown) {
  if (!envelope || typeof envelope !== "object" || !("data" in envelope)) return;
  const { data } = envelope;
  if (!data || typeof data !== "object" || !("sessionId" in data)) return;
  if (typeof data.sessionId === "string" && data.sessionId.trim()) return data.sessionId;
}

function sessionIdsOf({ sessionId, nativeHandle, metadata }: SessionPersistence) {
  const ids = new Set<string>();
  for (const id of [sessionId, nativeHandle]) {
    if (typeof id !== "string" || !id) continue;
    ids.add(id);
    if (id.length > 4_096 || !id.startsWith(pluginPrefix)) continue;
    try {
      const native = pluginSessionId(JSON.parse(id.slice(pluginPrefix.length)));
      if (native) ids.add(native);
    } catch {
      // Keep the opaque handle even if its plugin envelope is malformed.
    }
  }
  const stored = pluginSessionId(metadata?.pluginProviderPersistence);
  if (stored) ids.add(stored);
  return ids;
}

async function findHistorySessions(list: SessionDirectory, signal: AbortSignal) {
  const sessions = new Map<string, HistorySession | undefined>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  const deadline = Date.now() + directoryBudgetMs;
  for (let page = 0; page < directoryPageLimit; page++) {
    const timeout = deadline - Date.now();
    if (signal.aborted || timeout <= 0) return;
    const { entries, pageInfo } = await abortable(list({
      filter: { includeArchived: true, includeBackground: true },
      sort: [{ key: "created_at", direction: "asc" }],
      page: { limit: 200, cursor },
      timeout,
    }), signal);
    if (entries.length > 200) return;
    for (const { agent } of entries) {
      for (const identity of [agent.runtimeInfo, agent.persistence]) {
        if (!identity?.provider) continue;
        for (const id of sessionIdsOf(identity)) {
          const key = sessionKey(identity.provider, id);
          const known = sessions.get(key);
          sessions.set(key, !sessions.has(key) || known?.agentId === agent.id
            ? { agentId: agent.id, title: agent.title && agent.title.length <= 1_000 ? agent.title : "" }
            : undefined);
        }
      }
    }
    cursor = pageInfo.nextCursor ?? undefined;
    if (!cursor) return signal.aborted || Date.now() >= deadline ? undefined : sessions;
    if (cursors.has(cursor)) return;
    cursors.add(cursor);
  }
}

type RowsOptions = { refresh?: boolean; signal?: AbortSignal };

export function createHistorySessions(now = Date.now) {
  let flight: ReturnType<typeof findHistorySessions> | undefined;
  let cached: { sessions: NonNullable<Awaited<ReturnType<typeof findHistorySessions>>>; expires: number } | undefined;
  const lifetime = new AbortController();
  return {
    async rows(records: HistoryRecord[], secret?: string, list?: SessionDirectory, options: RowsOptions = {}): Promise<HistoryRow[]> {
      if (list && !lifetime.signal.aborted && !options.signal?.aborted && records.some(({ sessionKey }) => sessionKey)) {
        try {
          let sessions = !options.refresh && cached && cached.expires > now() ? cached.sessions : undefined;
          if (!sessions) {
            flight ??= findHistorySessions(list, combineSignals([lifetime.signal, timeoutSignal(directoryBudgetMs)]))
              .then((found) => {
                if (found && !lifetime.signal.aborted) cached = { sessions: found, expires: now() + directoryCacheMs };
                return found;
              })
              .catch(() => undefined).finally(() => { flight = undefined; });
            sessions = await (options.signal ? abortable(flight, options.signal) : flight);
          }
          if (sessions && !lifetime.signal.aborted && !options.signal?.aborted) return records.map(({ row, sessionKey }) => {
            const session = sessionKey ? sessions.get(sessionKey) : undefined;
            return session ? { ...row, session: { ...session, title: safeLabel(session.title, secret) } } : row;
          });
        } catch {
          // Link only when the directory scan proves the session is unique.
        }
      }
      return records.map(({ row }) => row);
    },
    dispose() {
      lifetime.abort();
      cached = undefined;
    },
  };
}

export type HistoryRows = ReturnType<typeof createHistorySessions>["rows"];

export const historyRows: HistoryRows = (records, secret, list, options) => {
  return createHistorySessions().rows(records, secret, list, options);
};

function matchesSource(row: unknown, source: HistorySource) {
  const value = row && typeof row === "object" && "source" in row ? row.source : undefined;
  switch (source) {
    case "all": return true;
    case "through": return !value;
    case "direct": return value === "log";
    case "reported": return value === "reported";
  }
}

export function requestsForSource(values: unknown[], source: HistorySource = "through") {
  return values.flatMap((value): UsageRow[] => {
    const decoded = usageRow.safeParse(value);
    // Keep this guard even when an older gateway ignores a query filter.
    return decoded.success && matchesSource(decoded.data, source) ? [decoded.data] : [];
  });
}

export function gatewayRequests(values: unknown[]) {
  return requestsForSource(values, "through");
}

export function historyAccountNames(accounts: UsagePage["accounts"]) {
  return new Map(accounts?.map(({ id, name }) => [id, name]));
}

export function projectHistoryRequest(row: UsageRow, accountNames: ReadonlyMap<string, string | undefined>, secret?: string): HistoryRecord | undefined {
  const time = Date.parse(row.t);
  if (!Number.isSafeInteger(time) || time <= 0) return;
  const outcome = row.canceled ? "canceled" : row.err || (row.status ?? 0) >= 400 ? "failed" : "completed";
  const speed = outcome === "completed" ? measureSpeed(row) : undefined;
  const rowSource: HistoryRowSource = row.source === "log" ? "local" : row.source === "reported" ? "reported" : "gateway";
  const local = rowSource === "local";
  const provider = local ? row.signed_in?.name || row.session_provider : row.providerName || row.provider;
  const agentLabel = safeLabel(row.agentName, secret) || safeLabel(agentNames.get(row.agent) ?? row.agent, secret);
  const account = displayAccount(row, accountNames, secret);
  const protocol = local ? undefined : displayProtocol(row);
  const cacheHit = cacheHitOf(row);
  const requestedModel = safeLabel(row.req, secret);
  return {
    sessionKey: requestSessionKey(row),
    row: {
      time,
      source: rowSource,
      agent: agentLabel,
      provider: safeLabel(provider, secret),
      model: safeLabel(row.served || row.model, secret),
      ...(requestedModel ? { requestedModel } : {}),
      ...(account ? { account } : {}),
      ...(!local && row.access ? { access: row.access } : {}),
      ...(protocol ? { protocol } : {}),
      ...(row.in !== undefined ? { inputTokens: row.in } : {}),
      ...(row.out !== undefined ? { outputTokens: row.out } : {}),
      ...(cacheHit !== undefined ? { cacheHit } : {}),
      ...(row.priced && row.cost !== undefined ? { costUsd: row.cost } : {}),
      ...(row.credits !== undefined ? { credits: row.credits } : {}),
      outcome,
      ...(row.status ? { status: row.status } : {}),
      ...(row.ttft_ms ? { ttftMs: row.ttft_ms } : {}),
      ...(row.ms ? { durationMs: row.ms } : {}),
      ...(speed ? { speed } : {}),
    },
  };
}

function projectTotals(totals: z.infer<typeof usageTotals>) {
  const { calls, input, output, cache_read: cacheRead, cache_write: cacheWrite, cache_unknown: unknown, cost, unpriced } = totals;
  const prompt = input + cacheRead + cacheWrite;
  const knownPrompt = prompt - unknown;
  return {
    requests: calls, costUsd: cost, unpriced, tokens: prompt + output, input, output, cacheRead, cacheWrite,
    ...(knownPrompt > 0 && cacheRead <= knownPrompt ? { cacheHit: cacheRead / knownPrompt } : {}),
  };
}

function projectSources(blocks: z.infer<typeof usageBySource>): HistorySourceBreakdown | undefined {
  if (!blocks.through || !blocks.direct || blocks.reported === null) return;
  function summary({ calls, input, output, cache_read, cache_write }: z.infer<typeof usageTotals>) {
    return { requests: calls, tokens: input + output + cache_read + cache_write };
  }
  const through = summary(blocks.through);
  const direct = summary(blocks.direct);
  const reported = blocks.reported ? summary(blocks.reported) : { requests: 0, tokens: 0 };
  const requests = through.requests + direct.requests + reported.requests;
  const tokens = through.tokens + direct.tokens + reported.tokens;
  if (Number.isSafeInteger(requests) && Number.isSafeInteger(tokens)) {
    return { all: { requests, tokens }, through, direct, reported };
  }
}

function decodeUsagePage(body: unknown, source: HistorySource, includeOverview = true): UsagePage | undefined {
  const parsed = usagePage.safeParse(body);
  if (!parsed.success) return;
  const page: UsagePage = parsed.data;
  if (!includeOverview) return page;
  // These counts cover the entire period, even when the rows and chart are filtered.
  const blocks = usageBySource.parse(body);
  const sources = projectSources(blocks);
  if (sources) page.sources = sources;
  const totals = usageTotals.safeParse(body);
  if (!totals.success) return page;
  if (source !== "all") {
    // Older gateways can ignore `via`. Never attach broader totals to a filtered list.
    const selected = blocks[source];
    if (selected && Object.keys(totals.data).some((key) => {
      const field = key as keyof typeof totals.data;
      const delta = Math.abs(totals.data[field] - selected[field]);
      return delta > (field === "cost" ? 1e-6 : 0);
    })) return page;
    if (page.rows.some((row) => !matchesSource(row, source))) return page;
  }
  const chart = usageSeries.safeParse(body);
  const now = Date.now();
  const series = chart.success ? chart.data.series.filter(({ time }) => Date.parse(time) <= now + 60_000)
    .map((point) => ({ time: point.time, ...projectTotals(point) })) : [];
  return { ...page, overview: { totals: projectTotals(totals.data), bucket: chart.data?.bucket, series } };
}

async function projectHistoryPage(
  page: UsagePage, source: HistorySource, secret?: string, list?: SessionDirectory, rowsFor = historyRows, options?: RowsOptions,
): Promise<HistoryOutput> {
  const { rows, offset, total, accounts, overview, sources } = page;
  if (rows.length > Math.max(...historyPageSizes)) return { state: "unavailable" };
  const names = historyAccountNames(accounts);
  const records = requestsForSource(rows, source).flatMap((row) => projectHistoryRequest(row, names, secret) ?? []);
  return {
    state: "ready", rows: await rowsFor(records, secret, list, options), offset, total,
    ...(overview ? { overview } : {}), ...(sources ? { sources } : {}),
  };
}

export async function projectHistory(
  body: unknown, secret?: string, list?: SessionDirectory, source: HistorySource = "all",
): Promise<HistoryOutput> {
  const page = decodeUsagePage(body, source);
  return page ? projectHistoryPage(page, source, secret, list) : { state: "unavailable" };
}

type GatewayPage = ({ state: "ready" } & UsagePage) | Exclude<HistoryOutput, { state: "ready" | "expired" }>;

export async function readGatewayHistoryPage(
  config: MagpieConfig, period: HistoryInput["period"], offset: number, limit: number,
  request: typeof fetch, options: { signal?: AbortSignal; overview?: boolean; source?: HistorySource } = {},
): Promise<GatewayPage> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  const signal = options.signal ? combineSignals([options.signal, controller.signal]) : controller.signal;
  try {
    throwIfAborted(signal);
    const url = new URL("v1/magpie/usage/requests", config.url);
    const source = options.source ?? "all";
    url.search = new URLSearchParams({
      period, ...(source === "all" ? {} : { via: source }), offset: String(offset), limit: String(limit),
    }).toString();
    const response = await abortable(request(url, {
      headers: config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {},
      redirect: "error",
      signal,
    }), signal);
    if (!response.ok) void response.body?.cancel().catch(() => {});
    if (response.status === 401 || response.status === 403) return { state: "forbidden" };
    if (response.status === 404 || response.status === 405) return { state: "unsupported" };
    if (!response.ok) return { state: "unavailable" };
    const page = decodeUsagePage(await readBoundedJson(response, maxHistoryPageBytes, signal), source, options.overview);
    return page ? { state: "ready", ...page } : { state: "unavailable" };
  } catch {
    return { state: "unavailable" };
  } finally {
    clearTimeout(timer);
  }
}

export function createHistoryReader(
  loadConfig: () => Promise<MagpieConfig> = readConfig, request: typeof fetch = fetch, rowsFor = historyRows,
  currentGeneration?: () => number,
  options: { lifetime?: AbortSignal; configSignal?: () => AbortSignal } = {},
) {
  const lifetime = options.lifetime ?? new AbortController().signal;
  const unavailable = { state: "unavailable" } as const;
  return async ({ period, offset, limit = historyPageSizes[0], source = "all", refresh }: HistoryInput, list?: SessionDirectory): Promise<HistoryOutput> => {
    try {
      throwIfAborted(lifetime);
      const config = await abortable(loadConfig(), lifetime);
      const gatewaySignal = options.configSignal?.();
      const signal = gatewaySignal ? combineSignals([lifetime, gatewaySignal]) : lifetime;
      const current = () => !signal.aborted && (config.generation === undefined || !currentGeneration
        || config.generation === currentGeneration());
      if (!current()) return unavailable;
      const page = await readGatewayHistoryPage(config, period, offset, limit, request, { signal, source });
      if (!current()) return unavailable;
      if (page.state !== "ready") return page;
      const validOffset = page.offset === offset || (offset > page.total && page.offset === page.total && page.rows.length === 0);
      if (!validOffset || page.rows.length > limit) return unavailable;
      const result = await abortable(projectHistoryPage(page, source, config.apiKey, list, rowsFor, { refresh, signal }), signal);
      return current() ? result : unavailable;
    } catch {
      return unavailable;
    }
  };
}
