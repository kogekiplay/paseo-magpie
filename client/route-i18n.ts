import { defineTranslations, useTranslation, type PluginText } from "@getpaseo/plugin/client";
import { routeFailed, type RouteState, type RouteStateCode } from "../shared/route.ts";

export const routeMessages = defineTranslations({
  resources: {
    en: {
      title: "Magpie Route",
      statusFailed: "Failed",
      statusDone: "Completed",
      statusStalled: "May be stalled",
      statusWaiting: "Waiting",
      statusRequesting: "Requesting",
      statusOffline: "Offline",
      statusWaitingSession: "Waiting for session",
      statusWaitingRoute: "Waiting for request",
      statusUnavailable: "Unavailable",
      statusConnecting: "Connecting",
      iconBusy: "Magpie requesting",
      iconIdle: "Magpie",
      contentAge: "Since last data",
      secondsValue: "{{seconds}} s",
      auxiliaryNotice: "Auxiliary request · {{kind}}. This does not represent the main turn.",
      actualRoute: "Actual route",
      notProvided: "Not provided",
      received: "Received",
      requestedModel: "Requested model",
      routeGroup: "Route group",
      servedModel: "Served model",
      askedEffort: "Requested effort",
      routeEffort: "Routed effort",
      askedTier: "Requested tier",
      routeTier: "Routed tier",
      servedTier: "Served tier",
      requestTime: "Request time (local)",
      httpStatus: "HTTP status",
      attempts: "Attempts",
      attemptsWithFallback: "Attempts · {{count}} fallback",
      unknownModel: "Unknown model",
      attemptFailed: "Failed",
      attemptDone: "Finished",
      attemptRunning: "Running",
      routeUpstreamFailed: "Upstream request failed. Check Magpie for details.",
      attemptFailedDetail: "This attempt failed. Check Magpie for details.",
      footerNote: "Auto-updates · Recent requests for this session only.\nMagpie route API does not expose account identity.",
      pillRoute: "Route",
      pillRouteTitle: "Inspect actual Magpie route for this request",
      pillTraffic: "Size",
      pillTrafficTitle: "Magpie response size for this session",
      pillModel: "Model",
      pillModelTitle: "Actual Magpie model for this session",
      pillOffline: "Offline",
      pillRouting: "Routing…",
      pillUnknownModel: "Unknown",
      pillAuxProvider: "Aux · {{provider}}",
      pillFailedProvider: "{{provider}} · Failed",
      pillAuxFailedProvider: "Aux · {{provider}} · Failed",
      pillAuxRoute: "Aux · Route",
      pillFailedRoute: "Route · Failed",
      pillAuxFailedRoute: "Aux · Route · Failed",
      pillFailed: "Failed",
      pillTrafficFailed: "{{bytes}} · Failed",
      pillNoBytes: "No bytes",
      state: {
        connecting: "Linking current session…",
        session_changed: "Session switched, re-linking…",
        waiting_session: "Waiting for native session ID…",
        waiting_route: "No recent Magpie requests for this session.",
        active: "Latest request for this session.",
        completed: "Latest completed request for this session.",
        unsupported_provider: "Route tracking is only available for Codex and Claude Code.",
        unavailable: "Magpie route information is currently unavailable.",
        unauthorized: "Gateway key does not have permission to read session routes.",
        unsupported_gateway: "This Magpie gateway does not support /v1/magpie/route. Please upgrade Magpie.",
        gateway_error: "Magpie gateway returned an error.",
        gateway_error_status: "Magpie gateway returned HTTP {{status}}.",
        timeout: "Timed out reading route from Magpie gateway.",
        offline: "Could not reach the Magpie gateway.",
        invalid_response: "Received an invalid route response from Magpie.",
        incompatible_gateway: "Incompatible Magpie gateway response.",
        session_mismatch: "Ignored route response from a different session.",
        disconnected: "Route stream disconnected. Will update automatically after reconnecting.",
        unknown: "Unable to read session route.",
      },
      aux: {
        guardian: "Approval check",
        auto_review: "Auto review",
        guardian_review: "Approval check",
        review: "Review",
        compact: "Context compaction",
        memory_consolidation: "Memory consolidation",
        memgen: "Memory consolidation",
        memory: "Memory consolidation",
        thread_title: "Title generation",
        thread_title_reconsideration: "Title regeneration",
        title_generation: "Title generation",
        title: "Title generation",
        thread_description: "Description generation",
        composer_predictions: "Input prediction",
        collab_spawn: "Subtask collaboration",
        thread_spawn: "Subtask collaboration",
        agent_job: "Subtask collaboration",
        luna_reserve: "Luna reserve",
        ambient_suggestions: "Smart suggestions",
        ambient_suggestion_safety: "Suggestion safety check",
        web_search: "Web search",
        vision: "Vision",
        routing: "Route classification",
        connection_check: "Connection check",
        provider_test: "Provider test",
        api_detect: "API detection",
        model_list: "Model list",
        mcp_tool: "MCP tool",
        keepalive: "Keepalive",
        agent_summary: "Progress summary",
        agent_summary_inferred: "Progress summary (inferred)",
        auto_mode_check: "Auto-mode check",
        auto_mode_check_inferred: "Auto-mode check (inferred)",
      },
    },
    "zh-CN": {
      title: "Magpie 路由",
      statusFailed: "请求失败",
      statusDone: "已完成",
      statusStalled: "可能卡住",
      statusWaiting: "等待响应",
      statusRequesting: "请求中",
      statusOffline: "暂时离线",
      statusWaitingSession: "等待会话",
      statusWaitingRoute: "等待请求",
      statusUnavailable: "不可用",
      statusConnecting: "关联中",
      iconBusy: "Magpie 请求中",
      iconIdle: "Magpie",
      contentAge: "距最近内容",
      secondsValue: "{{seconds}} 秒",
      auxiliaryNotice: "辅助请求 · {{kind}}。这条记录不代表主对话请求。",
      actualRoute: "实际路由",
      notProvided: "未提供",
      received: "已接收",
      requestedModel: "请求模型",
      routeGroup: "路由组",
      servedModel: "响应模型",
      askedEffort: "请求推理强度",
      routeEffort: "路由推理强度",
      askedTier: "请求服务层级",
      routeTier: "路由服务层级",
      servedTier: "响应服务层级",
      requestTime: "请求时间（本地）",
      httpStatus: "HTTP 状态",
      attempts: "尝试记录",
      attemptsWithFallback: "尝试记录 · {{count}} 次回退",
      unknownModel: "未知模型",
      attemptFailed: "失败",
      attemptDone: "已结束",
      attemptRunning: "进行中",
      routeUpstreamFailed: "上游请求失败，详情请在 Magpie 中查看。",
      attemptFailedDetail: "此尝试失败，详情请在 Magpie 中查看。",
      footerNote: "自动更新 · 仅当前会话的近期记录\nMagpie 路由接口不提供所用账号。",
      pillRoute: "实际路由",
      pillRouteTitle: "查看本次请求的 Magpie 实际路由",
      pillTraffic: "接收大小",
      pillTrafficTitle: "当前会话的 Magpie 接收大小",
      pillModel: "模型",
      pillModelTitle: "当前会话的 Magpie 实际模型",
      pillOffline: "路由离线",
      pillRouting: "路由中",
      pillUnknownModel: "未知模型",
      pillAuxProvider: "辅助 · {{provider}}",
      pillFailedProvider: "{{provider}} · 失败",
      pillAuxFailedProvider: "辅助 · {{provider}} · 失败",
      pillAuxRoute: "辅助 · 实际路由",
      pillFailedRoute: "实际路由 · 失败",
      pillAuxFailedRoute: "辅助 · 实际路由 · 失败",
      pillFailed: "失败",
      pillTrafficFailed: "{{bytes}} · 失败",
      pillNoBytes: "字节未提供",
      state: {
        connecting: "正在关联当前会话…",
        session_changed: "会话已切换，正在重新关联…",
        waiting_session: "正在等待原生会话 ID…",
        waiting_route: "当前会话暂无近期 Magpie 请求记录。",
        active: "当前会话最近一次请求。",
        completed: "当前会话最近一次已完成请求。",
        unsupported_provider: "仅 Codex 与 Claude Code 会话支持路由跟踪。",
        unavailable: "暂时无法获取 Magpie 路由信息。",
        unauthorized: "当前网关密钥无权读取会话路由。",
        unsupported_gateway: "当前 Magpie 网关不支持 /v1/magpie/route，请升级 Magpie。",
        gateway_error: "Magpie 网关返回错误。",
        gateway_error_status: "Magpie 网关返回 HTTP {{status}}。",
        timeout: "读取 Magpie 网关路由超时。",
        offline: "无法连接到 Magpie 网关。",
        invalid_response: "Magpie 返回的路由数据无效。",
        incompatible_gateway: "Magpie 网关响应格式不兼容。",
        session_mismatch: "已忽略来自其他会话的路由结果。",
        disconnected: "路由连接已断开，重连后自动更新。",
        unknown: "无法读取会话路由。",
      },
      aux: {
        guardian: "审批检查",
        auto_review: "自动审查",
        guardian_review: "审批检查",
        review: "审查",
        compact: "上下文压缩",
        memory_consolidation: "记忆整理",
        memgen: "记忆整理",
        memory: "记忆整理",
        thread_title: "生成标题",
        thread_title_reconsideration: "重新生成标题",
        title_generation: "生成标题",
        title: "生成标题",
        thread_description: "生成描述",
        composer_predictions: "输入预测",
        collab_spawn: "子任务协作",
        thread_spawn: "子任务协作",
        agent_job: "子任务协作",
        luna_reserve: "Luna 预留",
        ambient_suggestions: "智能建议",
        ambient_suggestion_safety: "智能建议安全检查",
        web_search: "网页搜索",
        vision: "图像理解",
        routing: "路由分类",
        connection_check: "连接检查",
        provider_test: "供应商测试",
        api_detect: "检测 API",
        model_list: "模型列表",
        mcp_tool: "MCP 工具",
        keepalive: "连接保活",
        agent_summary: "进度摘要",
        agent_summary_inferred: "进度摘要（推断）",
        auto_mode_check: "自动模式检查",
        auto_mode_check_inferred: "自动模式检查（推断）",
      },
    },
  },
});

export type RouteTranslate = ReturnType<typeof useTranslation<typeof routeMessages.resources.en>>["t"];

export interface RoutePillLabel {
  text: PluginText;
  key: string;
}

type AuxKind = keyof typeof routeMessages.resources.en.aux;
const auxKeyMap = Object.fromEntries(
  (Object.keys(routeMessages.resources.en.aux) as AuxKind[]).map((kind) => [kind, `aux.${kind}` as const]),
) as Record<string, `aux.${AuxKind}` | undefined>;

export function localizedAuxiliaryKind(kind: string, t: RouteTranslate): string {
  const key = auxKeyMap[kind];
  return key ? t(key) : kind;
}

export function formatByteCount(bytes?: number): string | undefined {
  if (bytes === undefined || !Number.isSafeInteger(bytes) || bytes < 0) return undefined;
  // Same 1024-based boundaries and one decimal as Magpie's routing view, with familiar units.
  if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(1)} MB`;
  if (bytes >= 1_024) return `${(bytes / 1_024).toFixed(1)} KB`;
  return `${bytes} B`;
}

export function localizedByteLabel(bytes: number | undefined, t: RouteTranslate): string {
  return formatByteCount(bytes) ?? t("notProvided");
}

export function localizedDurationLabel(ms: number | undefined, t: RouteTranslate): string {
  if (ms === undefined) return t("notProvided");
  if (ms < 1_000) return `${Math.round(ms)} ms`;
  return `${(ms / 1_000).toFixed(ms < 10_000 ? 2 : 1)} s`;
}

const LEGACY_UPSTREAM_FAILED = "上游请求失败，详情请在 Magpie 中查看。";
const LEGACY_ATTEMPT_FAILED = "此尝试失败，详情请在 Magpie 中查看。";

export function localizedRouteError(error: string, t: RouteTranslate): string {
  if (error === "upstream_failed" || error === LEGACY_UPSTREAM_FAILED) {
    return t("routeUpstreamFailed");
  }
  return error;
}

export function localizedAttemptFail(fail: string, t: RouteTranslate): string {
  if (fail === "attempt_failed" || fail === LEGACY_ATTEMPT_FAILED) {
    return t("attemptFailedDetail");
  }
  return fail;
}

const stateMessageKeys: Record<RouteStateCode, `state.${RouteStateCode}`> = {
  connecting: "state.connecting",
  session_changed: "state.session_changed",
  waiting_session: "state.waiting_session",
  waiting_route: "state.waiting_route",
  active: "state.active",
  completed: "state.completed",
  unsupported_provider: "state.unsupported_provider",
  unavailable: "state.unavailable",
  unauthorized: "state.unauthorized",
  unsupported_gateway: "state.unsupported_gateway",
  gateway_error: "state.gateway_error",
  timeout: "state.timeout",
  offline: "state.offline",
  invalid_response: "state.invalid_response",
  incompatible_gateway: "state.incompatible_gateway",
  session_mismatch: "state.session_mismatch",
  disconnected: "state.disconnected",
  unknown: "state.unknown",
};

const stateCodeFallback: Partial<Record<RouteState["state"], RouteStateCode>> = {
  connecting: "connecting",
  waiting_session: "waiting_session",
  waiting_route: "waiting_route",
  unsupported: "unsupported_provider",
  unavailable: "unavailable",
  error: "unknown",
};

export function routeStateMessage(state: RouteState, t: RouteTranslate): string {
  const code = state.code ?? stateCodeFallback[state.state];
  if (code === "gateway_error" && state.status !== undefined) {
    return t("state.gateway_error_status", { status: state.status });
  }
  if (code) return t(stateMessageKeys[code]);
  return state.message || t("state.unknown");
}

function messageLabel(key: "pillRoute" | "pillTraffic" | "pillModel" | "pillOffline" | "pillRouting" | "pillUnknownModel" | "pillAuxRoute" | "pillFailedRoute" | "pillAuxFailedRoute" | "pillFailed" | "pillNoBytes"): RoutePillLabel {
  return { text: routeMessages.message(key), key: `msg:${key}` };
}

function literalLabel(value: string): RoutePillLabel {
  return { text: value, key: `lit:${value}` };
}

export const defaultRoutePillLabel = messageLabel("pillRoute");
export const defaultTrafficPillLabel = messageLabel("pillTraffic");
export const defaultModelPillLabel = messageLabel("pillModel");

/** Native composer pills have a host-owned 160px cap. Keep their independent values separate
 * so response size cannot be ellipsized behind a long provider/model path. Labels return native
 * `PluginText` messages so Paseo re-renders them immediately when the app language changes. */
export function routePillLabels(state: RouteState): {
  provider: RoutePillLabel;
  model?: RoutePillLabel;
  traffic?: RoutePillLabel;
} {
  const route = state.route;
  if (!route) {
    return { provider: state.state === "error" ? messageLabel("pillOffline") : defaultRoutePillLabel };
  }
  const actual = route.model;
  const slash = actual?.indexOf("/") ?? -1;
  const rawProvider = actual && slash > 0 ? actual.slice(0, slash) : undefined;
  const failed = routeFailed(route);
  const aux = Boolean(route.kind);

  let provider: RoutePillLabel;
  if (rawProvider) {
    if (aux && failed) {
      provider = {
        text: routeMessages.message("pillAuxFailedProvider", { provider: rawProvider }),
        key: `msg:pillAuxFailedProvider:${rawProvider}`,
      };
    } else if (aux) {
      provider = {
        text: routeMessages.message("pillAuxProvider", { provider: rawProvider }),
        key: `msg:pillAuxProvider:${rawProvider}`,
      };
    } else if (failed) {
      provider = {
        text: routeMessages.message("pillFailedProvider", { provider: rawProvider }),
        key: `msg:pillFailedProvider:${rawProvider}`,
      };
    } else {
      provider = literalLabel(rawProvider);
    }
  } else if (aux && failed) {
    provider = messageLabel("pillAuxFailedRoute");
  } else if (aux) {
    provider = messageLabel("pillAuxRoute");
  } else if (failed) {
    provider = messageLabel("pillFailedRoute");
  } else {
    provider = defaultRoutePillLabel;
  }

  const rawModel = actual && slash > 0 ? actual.slice(slash + 1) : actual;
  const model = rawModel
    ? literalLabel(rawModel)
    : route.done ? messageLabel("pillUnknownModel") : messageLabel("pillRouting");

  const bytesText = formatByteCount(route.bytes);
  const traffic = failed
    ? (bytesText === undefined
      ? messageLabel("pillFailed")
      : { text: routeMessages.message("pillTrafficFailed", { bytes: bytesText }), key: `msg:pillTrafficFailed:${bytesText}` })
    : bytesText === undefined
      ? messageLabel("pillNoBytes")
      : literalLabel(bytesText);

  return { provider, model, traffic };
}
