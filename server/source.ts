import {
  hashAccountKey,
  unavailable,
  type UsageAccount,
  type UsageReport,
  type UsageSourceRegistration,
} from "@getpaseo/plugin/server/usage";
import { z } from "zod";
import { gatewayVersion, MagpieConfigError, readConfig, type MagpieConfig } from "./config.ts";
import { accountKey, accountLabel, quotaReport, responseSchema, type MagpieQuota } from "./quota.ts";
import { aggregateQuota, quotaGroups, type QuotaGroup } from "./aggregate.ts";
import { abortable, combineSignals, readBoundedJson, throwIfAborted } from "./budget.ts";
import { safeDisplayText } from "./redact.ts";

export { redact } from "./redact.ts";

const inputSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("account"), key: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
  z.object({ kind: z.literal("aggregate"), key: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
  z.object({ kind: z.literal("gateway") }).strict(),
]);

interface Snapshot {
  secret?: string;
  accountsByKey: Map<string, MagpieQuota>;
  groupsByKey: Map<string, QuotaGroup>;
  groupByAccount: Map<MagpieQuota, QuotaGroup>;
  aggregates: Map<string, ReturnType<typeof aggregateQuota>>;
}

interface Dependencies {
  config?: () => Promise<MagpieConfig>;
  request?: typeof fetch;
  now?: () => number;
  currentGeneration?: () => number;
  lifetime?: AbortSignal;
  configSignal?: () => AbortSignal;
}

class UsageError extends Error {}

export function createMagpieUsageSource(deps: Dependencies = {}): UsageSourceRegistration {
  const loadConfig = deps.config ?? readConfig;
  const request = deps.request ?? fetch;
  const now = deps.now ?? Date.now;
  // One batch serves discovery and concurrent account fetches. Paseo owns the long-lived cache.
  const lifetime = deps.lifetime ?? new AbortController().signal;
  let cached: { version: ReturnType<typeof gatewayVersion>; at: number; value: Snapshot } | undefined;
  let flight: { version: ReturnType<typeof gatewayVersion>; controller: AbortController; promise: Promise<Snapshot> } | undefined;

  function aggregate(value: Snapshot, group: QuotaGroup) {
    const time = now();
    const existing = value.aggregates.get(group.key);
    if (existing && existing.expires > time) return existing;
    const fresh = aggregateQuota(group, time, value.secret);
    value.aggregates.set(group.key, fresh);
    return fresh;
  }

  async function snapshot(): Promise<Snapshot> {
    throwIfAborted(lifetime);
    const config = await abortable(loadConfig(), lifetime);
    const gatewaySignal = deps.configSignal?.();
    const checkCurrent = () => {
      throwIfAborted(lifetime);
      if (gatewaySignal?.aborted || (config.generation !== undefined && deps.currentGeneration
        && config.generation !== deps.currentGeneration())) {
        throw new UsageError("Magpie 网关设置已变化，请刷新额度列表。");
      }
    };
    checkCurrent();
    const version = gatewayVersion(config);
    if (cached?.version !== version) cached = undefined;
    if (flight?.version !== version) flight?.controller.abort();
    if (cached && now() - cached.at < 1_000) return cached.value;
    if (flight?.version === version) {
      const value = await flight.promise;
      checkCurrent();
      return value;
    }
    const controller = new AbortController();
    const signal = combineSignals([controller.signal, lifetime, ...(gatewaySignal ? [gatewaySignal] : [])]);
    const promise = (async () => {
      const timeout = new AbortController();
      const requestSignal = combineSignals([signal, timeout.signal]);
      const timer = setTimeout(() => timeout.abort(), config.timeoutMs);
      try {
        const response = await abortable(request(new URL("v1/magpie/quotas", config.url), {
          method: "GET",
          headers: config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {},
          signal: requestSignal,
          redirect: "error",
        }), requestSignal);
        if (!response.ok) {
          void response.body?.cancel().catch(() => {});
          const remedy = [401, 403].includes(response.status) ? "，请检查网关密钥与访问权限" : "";
          throw new UsageError(`Magpie 额度读取失败（HTTP ${response.status}）${remedy}。`);
        }
        let body: unknown;
        try {
          body = await readBoundedJson(response, 4 * 1024 * 1024, requestSignal);
        } catch {
          throw new UsageError("Magpie 返回了无效的额度数据，请检查网关地址与版本。");
        }
        const parsed = responseSchema.safeParse(body);
        if (!parsed.success) throw new UsageError("Magpie 额度数据格式不兼容，请检查 Magpie 版本。");
        const accountsByKey = new Map(parsed.data.data.map((quota) => [
          accountKey(config.url, quota), quota,
        ]));
        const groups = quotaGroups(config.url, [...accountsByKey.values()]);
        const groupsByKey = new Map(groups.map((group) => [group.key, group]));
        const groupByAccount = new Map<MagpieQuota, QuotaGroup>();
        for (const group of groups) {
          for (const quota of group.members) groupByAccount.set(quota, group);
        }
        const value: Snapshot = {
          secret: config.apiKey, accountsByKey, groupsByKey, groupByAccount, aggregates: new Map(),
        };
        checkCurrent();
        throwIfAborted(signal);
        cached = { version, at: now(), value };
        return value;
      } catch (error) {
        checkCurrent();
        throwIfAborted(signal);
        if (timeout.signal.aborted) {
          throw new UsageError("读取 Magpie 额度超时，请稍后刷新。");
        }
        // Never forward fetch errors, response bodies, URLs or authorization headers.
        if (error instanceof TypeError) {
          throw new UsageError("无法连接 Magpie，请确认网关已启动且地址正确。");
        }
        throw error;
      } finally {
        clearTimeout(timer);
      }
    })();
    flight = { version, controller, promise };
    try {
      const value = await promise;
      checkCurrent();
      return value;
    } finally {
      if (flight?.promise === promise) flight = undefined;
    }
  }

  async function report(input: unknown): Promise<UsageReport> {
    const selected = inputSchema.parse(input);
    try {
      const value = await snapshot();
      if (selected.kind === "gateway") {
        return unavailable({
          kind: "no_quota",
          detail: value.accountsByKey.size
            ? "Magpie 已连接，请刷新额度列表以发现账号。"
            : "Magpie 暂无额度账号，请先在 Magpie 中添加账号或配置余额。",
        });
      }
      if (selected.kind === "aggregate") {
        const group = value.groupsByKey.get(selected.key);
        return group ? aggregate(value, group).report : unavailable({
          kind: "no_quota", detail: "当前网关已没有这组多账号额度，请刷新额度列表。",
        });
      }
      const quota = value.accountsByKey.get(selected.key);
      if (!quota) {
        return unavailable({ kind: "no_quota", detail: "此账号已不在当前 Magpie 网关中，请刷新额度列表。" });
      }
      const group = value.groupByAccount.get(quota);
      const summarized = group && aggregate(value, group).summarized.get(quota);
      return quotaReport(quota, { secret: value.secret, summary: summarized ? (span) => !summarized.has(span) : true });
    } catch (error) {
      return { status: "error", error: error instanceof UsageError || error instanceof MagpieConfigError
        ? error.message : "Magpie 额度读取失败，请检查网关配置。" };
    }
  }

  return {
    id: "magpie",
    label: "Magpie",
    icon: "assets/icon.svg",
    input: inputSchema,
    discover: async (scope) => {
      // A gateway can route one session across several accounts. Global discovery must not leak
      // those accounts into an agent's popover, whose scope represents exactly one login.
      if (scope.kind !== "global") return [];
      try {
        const { accountsByKey, groupsByKey, secret } = await snapshot();
        const accounts = new Map<string, UsageAccount>();
        for (const group of groupsByKey.values()) {
          accounts.set(group.key, {
            key: group.key,
            label: safeDisplayText(group.name, secret, 160) || "Magpie",
            harness: "Magpie",
            input: { kind: "aggregate", key: group.key },
          });
        }
        for (const [key, quota] of accountsByKey) {
          accounts.set(key, {
            key,
            label: accountLabel(quota, secret),
            harness: "Magpie",
            input: { kind: "account", key },
          });
        }
        if (accounts.size) return [...accounts.values()];
      } catch {
        // A discover() failure would silently hide the integration. Retain a visible status card.
      }
      return [{
        key: hashAccountKey("magpie-gateway"),
        label: "Magpie",
        harness: "Magpie",
        input: { kind: "gateway" },
      }];
    },
    fetch: report,
  };
}
