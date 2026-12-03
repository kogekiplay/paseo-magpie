import { setTimeout as delay } from "node:timers/promises";
import { URL } from "node:url";
import type { PluginSubscriptionContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  routeSchema, supportsRoute,
  type RouteInput, type RouteState, type RouteStateCode, type SessionRoute,
} from "../shared/route.ts";
import { gatewayVersion, readConfig, type MagpieConfig } from "./config.ts";
import { safeDisplayText } from "./redact.ts";
import { createTrafficReader, isLoopbackGateway } from "./traffic.ts";
import { abortable, combineSignals, readBoundedJson, timeoutSignal } from "./budget.ts";

const responseSchema = z.object({
  session: z.string(),
  seq: z.number().int().nonnegative(),
  route: routeSchema.nullable(),
});

// This structural boundary keeps tests independent of provider internals and stored agent files.
export interface RouteAgent {
  workspaceId: string | null;
  provider: string;
  sessionId: string | null;
  archived: boolean;
}

interface Dependencies {
  resolve(input: RouteInput): Promise<RouteAgent | null>;
  config?: () => Promise<MagpieConfig>;
  request?: typeof fetch;
  pause?: (ms: number, signal: AbortSignal) => Promise<void>;
  traffic?: ReturnType<typeof createTrafficReader>;
  configSignal?: () => AbortSignal;
  currentGeneration?: () => number;
}

type Cursor = { seq: number; scope: string; activeLocalTrace: boolean };
type RouteRead = { state: RouteState; seq?: number; session?: string; cursor?: Cursor; generation?: number };
const gatewayChanged: RouteRead = {
  state: { state: "connecting", code: "connecting", message: "网关设置已变化，正在重新关联…", route: null },
};

class RouteError extends Error {
  readonly code: RouteStateCode;
  readonly status?: number;
  constructor(code: RouteStateCode, message: string, status?: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function checkAborted(signal: AbortSignal) {
  if (signal.aborted) throw new Error("路由订阅已取消。");
}

function identity(agent: RouteAgent | null, input: RouteInput): string | null {
  if (!agent || agent.workspaceId !== input.workspaceId || agent.archived
    || !supportsRoute(agent.provider)) return null;
  const session = agent.sessionId;
  // Magpie truncates session IDs at 128 bytes; reject rather than query a different identity.
  if (!session || session.trim() !== session || Buffer.byteLength(session) > 128) return null;
  return session;
}

function waiting(agent: RouteAgent | null, input: RouteInput): RouteState {
  if (!agent || agent.workspaceId !== input.workspaceId || agent.archived) {
    return { state: "unavailable", code: "unavailable", message: "当前会话已关闭或不属于此工作区。", route: null };
  }
  if (!supportsRoute(agent.provider)) {
    return { state: "unsupported", code: "unsupported_provider", message: "目前支持 Codex 和 Claude Code。", route: null };
  }
  return { state: "waiting_session", code: "waiting_session", message: "等待会话启动后关联 Magpie。", route: null };
}

function safeRoute(route: SessionRoute, key?: string): SessionRoute {
  // Provider failure messages can contain URLs, tokens or account details. Keep only safe codes.
  // Model names are still passed through credential redaction.
  const safe = (value: string | undefined) => value === undefined ? undefined
    : safeDisplayText(value, key, 160);
  return {
    ...route,
    kind: safe(route.kind),
    asked: safe(route.asked)!,
    asked_effort: safe(route.asked_effort),
    asked_tier: safe(route.asked_tier),
    model: safe(route.model),
    served: safe(route.served),
    group: safe(route.group),
    effort: safe(route.effort),
    tier: safe(route.tier),
    tier_served: safe(route.tier_served),
    error: route.error ? "upstream_failed" : undefined,
    tries: route.tries.map((attempt) => ({
      ...attempt,
      model: safe(attempt.model)!,
      effort: safe(attempt.effort),
      tier: safe(attempt.tier),
      tier_served: safe(attempt.tier_served),
      fail: attempt.fail ? "attempt_failed" : undefined,
    })),
  };
}

function routeMessage(route: SessionRoute): string {
  return route.done ? "当前会话最近一次请求" : "本次请求";
}

export function createRouteReader(deps: Dependencies) {
  const loadConfig = deps.config ?? readConfig;
  const request = deps.request ?? fetch;
  const readTraffic = deps.traffic ?? createTrafficReader(request);
  return async (
    input: RouteInput, signal: AbortSignal, cursor?: Cursor,
  ): Promise<RouteRead> => {
    checkAborted(signal);
    const agent = await abortable(deps.resolve(input), signal);
    checkAborted(signal);
    const session = identity(agent, input);
    if (!session) return { state: waiting(agent, input) };
    const config = await abortable(loadConfig(), signal);
    checkAborted(signal);
    const current = () => config.generation === undefined || !deps.currentGeneration || deps.currentGeneration() === config.generation;
    if (!current()) return gatewayChanged;
    const version = deps.configSignal?.();
    const scope = JSON.stringify([gatewayVersion(config), session, agent?.provider, input.workspaceId]);
    const timeout = new AbortController();
    const requestSignal = combineSignals([signal, timeout.signal, ...(version ? [version] : [])]);
    const timer = setTimeout(() => timeout.abort(), config.timeoutMs);
    try {
      const url = new URL("v1/magpie/route", config.url);
      url.searchParams.set("session", session);
      // Bound the long poll so quiet gateways cannot delay identity checks for a minute.
      if (cursor?.scope === scope && !cursor.activeLocalTrace && config.timeoutMs >= 3_000) {
        url.searchParams.set("after", String(cursor.seq));
        url.searchParams.set("wait", "2");
      }
      const response = await abortable(request(url, {
        headers: config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {},
        signal: requestSignal,
        redirect: "error",
      }), requestSignal);
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        const code = [401, 403].includes(response.status) ? "unauthorized"
          : response.status === 404 ? "unsupported_gateway" : "gateway_error";
        const detail = [401, 403].includes(response.status)
          ? "请检查网关密钥与路由读取权限。"
          : response.status === 404 ? "请升级支持会话路由接口的 Magpie。" : "请稍后重试。";
        throw new RouteError(code, `Magpie 路由读取失败（HTTP ${response.status}），${detail}`, response.status);
      }
      let body: unknown;
      try {
        body = await readBoundedJson(response, 256 * 1024, requestSignal);
      } catch {
        throw new RouteError("invalid_response", "Magpie 返回了无效的路由数据。");
      }
      const parsed = responseSchema.safeParse(body);
      if (!parsed.success) throw new RouteError("incompatible_gateway", "Magpie 路由格式不兼容，请检查网关版本。");
      if (parsed.data.session !== session) throw new RouteError("session_mismatch", "Magpie 返回的会话不匹配，已忽略此路由。");

      const nativeRoute = parsed.data.route;
      const activeLocalTrace = Boolean(nativeRoute && !nativeRoute.done && nativeRoute.bytes === undefined && isLoopbackGateway(config.url));
      const route = nativeRoute ? await readTraffic(config, session, nativeRoute, requestSignal) : null;
      if (version?.aborted || !current()) return gatewayChanged;

      // Refresh again after the network response: reopening/moving/deleting an agent may happen
      // while the request is in flight. A late response must never be published into a new session.
      const identitySignal = combineSignals([signal, timeoutSignal(Math.min(2_000, config.timeoutMs)),
        ...(version ? [version] : [])]);
      const updated = await abortable(deps.resolve(input), identitySignal);
      checkAborted(signal);
      if (version?.aborted || !current()) return gatewayChanged;
      if (identity(updated, input) !== session || updated?.provider !== agent?.provider) {
        return { state: identity(updated, input)
          ? { state: "connecting", code: "session_changed", message: "会话已变化，正在重新关联…", route: null }
          : waiting(updated, input) };
      }
      return {
        session,
        seq: parsed.data.seq,
        cursor: { seq: parsed.data.seq, scope, activeLocalTrace },
        generation: config.generation,
        state: route ? {
          state: "ready", code: route.done ? "completed" : "active", message: routeMessage(route), route: safeRoute(route, config.apiKey),
        } : {
          state: "waiting_route", code: "waiting_route", route: null,
          message: "暂无当前会话的近期路由。确认会话经 Magpie 发出请求后等待更新；较早记录可能已被网关清理。",
        },
      };
    } catch (error) {
      checkAborted(signal);
      if (version?.aborted || !current()) return gatewayChanged;
      if (timeout.signal.aborted) throw new RouteError("timeout", "读取 Magpie 路由超时，正在重试。");
      if (error instanceof RouteError) throw error;
      // Never send raw fetch errors, URLs or upstream response bodies to the client.
      throw new RouteError("offline", "无法连接 Magpie，正在重试。");
    } finally {
      clearTimeout(timer);
    }
  };
}

export function createRouteWatcher(deps: Dependencies) {
  const read = createRouteReader(deps);
  const pause = deps.pause ?? ((ms, signal) => delay(ms, undefined, { signal }));
  return async (input: RouteInput, context: Pick<PluginSubscriptionContext<RouteState>, "push" | "signal">) => {
    let cursor: Cursor | undefined;
    let lastEvent: string | undefined;
    const publish = async (state: RouteState) => {
      const event = JSON.stringify(state);
      if (event === lastEvent || context.signal.aborted) return;
      await context.push(state);
      lastEvent = event;
    };
    while (!context.signal.aborted) {
      let interval = 1_000;
      try {
        // The reader resolves identity again; after is only a polling hint, never a session selector.
        const result = await read(input, context.signal, cursor);
        if (context.signal.aborted) return;
        if (result.cursor && result.generation !== undefined && deps.currentGeneration
          && result.generation !== deps.currentGeneration()) {
          cursor = undefined;
          await publish(gatewayChanged.state);
          continue;
        }
        cursor = result.cursor;
        await publish(result.state);
        if (result === gatewayChanged) continue;
        if (result.state.route && !result.state.route.done) interval = 500;
        if (!cursor) interval = 1_500;
      } catch (error) {
        if (context.signal.aborted) return;
        cursor = undefined;
        await publish({
          state: "error", route: null,
          code: error instanceof RouteError ? error.code : "unknown",
          ...(error instanceof RouteError && error.status !== undefined ? { status: error.status } : {}),
          message: error instanceof RouteError ? error.message : "暂时无法读取当前会话路由，正在重试。",
        });
        interval = 5_000;
      }
      const version = deps.configSignal?.();
      try {
        await pause(interval, version ? combineSignals([context.signal, version]) : context.signal);
      } catch {
        if (context.signal.aborted) return;
        if (version?.aborted) {
          cursor = undefined;
          await publish(gatewayChanged.state);
          continue;
        }
        throw new Error("路由订阅已停止。");
      }
    }
  };
}

export function handleRouteWatch(
  input: RouteInput, context: PluginSubscriptionContext<RouteState>, config: () => Promise<MagpieConfig> = readConfig,
  options: Pick<Dependencies, "traffic" | "configSignal" | "currentGeneration"> = {},
) {
  const agent = context.paseo.agents.ref(input.agentId);
  const watch = createRouteWatcher({
    ...options,
    config,
    resolve: async () => {
      const result = await agent.refresh();
      if (!result) return null;
      return {
        workspaceId: agent.workspaceId,
        provider: agent.current()?.provider ?? agent.runtimeInfo?.provider ?? "",
        sessionId: agent.runtimeInfo?.sessionId ?? null,
        archived: Boolean(agent.archivedAt),
      };
    },
  });
  return watch(input, context);
}
