import type { TextStyle } from "react-native";
import { defineTranslations, type PluginScreenProps } from "@getpaseo/plugin/client";
import type { HistoryRow, HistorySource, HistorySourceBreakdown } from "../shared/history.ts";

export const historyMessages = defineTranslations({
  resources: {
    en: {
      title: "Magpie Usage", sidebar: "Magpie Usage", today: "Today", "7d": "7 days", "30d": "30 days",
      time: "Time", agent: "Agent", requested: "Requested model", provider: "Provider / account",
      model: "Served model", input: "Input", output: "Output", cache: "Cache hit rate", cost: "Cost",
      status: "Status", session: "Source session",
      subscription: "Subscription", api: "API", credits: "credits", costHint: "Estimated cost in USD",
      untitled: "Untitled session", unmatched: "Unlinked", openSession: "Open session {{title}}",
      ttft: "First token", duration: "Total time", speed: "TPS",
      milliseconds: "ms", seconds: "s", tokens: "tok/s",
      reload: "Refresh", loadingHistory: "Loading request history…",
      first: "First page", previous: "Previous", next: "Next", last: "Last page", retry: "Retry",
      empty: "No gateway requests in this period.",
      emptyAll: "No requests in this period.",
      emptyThrough: "No requests through Magpie in this period.",
      emptyDirect: "No local session requests in this period.",
      emptyReported: "No app-reported requests in this period.",
      forbidden: "The configured Magpie gateway did not grant access to request history.",
      unsupported: "This Magpie gateway does not expose request history.",
      unavailable: "Could not load Magpie request history.",
      expired: "The comparison has changed. Refresh the trend and select the interval again.",
      refreshTrend: "Refresh trend",
      succeeded: "Succeeded", failed: "Failed", canceled: "Canceled",
      localSession: "Local session", reportedBadge: "Reported",
      sourceFilter: "Filter requests by source",
      sourceAll: "All requests",
      sourceThrough: "Through Magpie",
      sourceDirect: "Not through Magpie",
      sourceReported: "Reported",
      sourceRequests: "{{size}} requests",
      sourceTokens: "{{tokens}} tokens",
      sourceSummaryValue: "{{requests}}, {{tokens}}",
      estimatedTiming: "Estimated {{value}} {{unit}}",
      total: "{{total}} requests", pageSize: "Per page", pageSizeValue: "{{size}} per page",
      page: "Page {{page}}", currentPage: "Current page {{page}}",
      pagePosition: "{{page}} / {{last}}", pagination: "Page options",
      pageOptions: "Page {{page}} of {{last}}. Open page options",
      jumpTo: "Go to page", jumpLabel: "Go to", jumpAction: "Go", pageUnit: "",
      metricHint: "Speed lower bound",
      details: "Details", hideDetails: "Hide details",
      choosePeriod: "Choose date range", periodFilter: "Choose date range. Current: {{period}}",
      compare: "Compare", requests: "Requests", chooseModel: "Choose served model",
      selectModel: "Choose served model. Current: {{model}}", supplier: "Provider",
      p50: "First token P50", p90: "First token P90", tpsP50: "Median TPS",
      samples: "{{size}} samples", comparing: "Comparing request history…",
      noModels: "No gateway requests with a served model in this period.",
      comparisonUnavailable: "Could not compare routes. Try again or choose a shorter range.",
      viewRoute: "View requests for {{provider}} and {{model}}",
      clearRoute: "Clear provider and model filter",
      backToCompare: "Back to compare",
      limited: "Includes the {{size}} most recent gateway records in this period.",
    },
    "zh-CN": {
      title: "Magpie 用量", sidebar: "Magpie 用量", today: "今天", "7d": "近 7 天", "30d": "近 30 天",
      time: "时间", agent: "Agent", requested: "请求模型", provider: "供应商 / 账号",
      model: "实际模型", input: "输入", output: "输出", cache: "缓存命中率", cost: "费用",
      status: "状态", session: "来源会话",
      subscription: "订阅账号", api: "API", credits: "积分", costHint: "估算费用（美元）",
      untitled: "未命名会话", unmatched: "未关联", openSession: "打开会话 {{title}}",
      ttft: "首字延迟", duration: "总耗时", speed: "TPS",
      milliseconds: "毫秒", seconds: "秒", tokens: "token/秒",
      reload: "刷新", loadingHistory: "正在读取请求历史…",
      first: "第一页", previous: "上一页", next: "下一页", last: "最后一页", retry: "重试",
      empty: "这段时间没有网关请求。",
      emptyAll: "这段时间没有请求记录。",
      emptyThrough: "这段时间没有经过 Magpie 的请求。",
      emptyDirect: "这段时间没有本地会话请求。",
      emptyReported: "这段时间没有应用上报的请求。",
      forbidden: "当前 Magpie 网关未授予读取请求历史的权限。",
      unsupported: "当前 Magpie 网关没有提供请求历史接口。",
      unavailable: "无法读取 Magpie 请求历史。",
      expired: "对比数据已更新，刷新趋势后可重新选择时段。",
      refreshTrend: "刷新趋势",
      succeeded: "成功", failed: "失败", canceled: "已取消",
      localSession: "本地会话", reportedBadge: "应用上报",
      sourceFilter: "按来源筛选请求",
      sourceAll: "全部请求",
      sourceThrough: "经过 Magpie",
      sourceDirect: "不经过 Magpie",
      sourceReported: "应用上报",
      sourceRequests: "{{size}} 请求",
      sourceTokens: "{{tokens}} token",
      sourceSummaryValue: "{{requests}}，{{tokens}}",
      estimatedTiming: "估算 {{value}} {{unit}}",
      total: "共 {{total}} 条", pageSize: "每页", pageSizeValue: "每页 {{size}} 条",
      page: "第 {{page}} 页", currentPage: "当前第 {{page}} 页",
      pagePosition: "{{page}} / {{last}}", pagination: "分页选项",
      pageOptions: "第 {{page}} 页，共 {{last}} 页。打开分页选项",
      jumpTo: "跳至页码", jumpLabel: "跳至", jumpAction: "跳页", pageUnit: "页",
      metricHint: "速度下界",
      details: "详情", hideDetails: "收起",
      choosePeriod: "选择日期范围", periodFilter: "选择日期范围，当前 {{period}}",
      compare: "性能对比", requests: "请求列表", chooseModel: "选择实际模型",
      selectModel: "选择实际模型，当前 {{model}}", supplier: "供应商",
      p50: "首字 P50", p90: "首字 P90", tpsP50: "TPS 中位数",
      samples: "{{size}} 个样本", comparing: "正在统计历史请求…",
      noModels: "这段时间没有记录实际模型的网关请求。",
      comparisonUnavailable: "无法完成路由对比。可以重试或缩短日期范围。",
      viewRoute: "查看 {{provider}} 的 {{model}} 请求",
      clearRoute: "清除供应商和模型筛选",
      backToCompare: "返回性能对比",
      limited: "统计范围为此期间最近 {{size}} 条网关记录。",
    },
  },
});

export type HistoryTheme = PluginScreenProps["theme"];

export interface RouteFilter {
  id: string;
  provider: string;
  model: string;
  bucket?: number;
  timeLabel?: string;
  snapshot?: string;
}

export const tableGutter = 14;
export const timingThresholds = { ttft: [5_000, 15_000], duration: [10_000, 30_000] } as const;
export const numericTextStyle: TextStyle = { fontVariant: ["tabular-nums"] };

export function formatTiming(
  ms: number | undefined,
  milliseconds: string,
  seconds: string,
  estimated = false,
) {
  if (ms === undefined) return ["—"];
  const prefix = estimated ? "≈" : "";
  return ms < 1_000
    ? [`${prefix}${Math.round(ms)}`, milliseconds]
    : [`${prefix}${(ms / 1_000).toFixed(ms < 10_000 ? 1 : 0)}`, seconds];
}

export function visibleHistorySources(
  sources: HistorySourceBreakdown | undefined,
  active: HistorySource,
): readonly HistorySource[] {
  if (!sources || sources.all.requests <= 0) return [];
  if (sources.reported.requests > 0 || active === "reported") {
    return ["all", "through", "direct", "reported"];
  }
  return ["all", "through", "direct"];
}

export function nextHistorySource(current: HistorySource, clicked: HistorySource): HistorySource {
  return clicked === current && clicked !== "all" ? "all" : clicked;
}

export type HistorySourceLabelKey = "sourceAll" | "sourceThrough" | "sourceDirect" | "sourceReported";

export function sourceLabelKey(source: HistorySource): HistorySourceLabelKey {
  switch (source) {
    case "through": return "sourceThrough";
    case "direct": return "sourceDirect";
    case "reported": return "sourceReported";
    default: return "sourceAll";
  }
}

export type HistoryEmptyMessageKey = "empty" | "emptyAll" | "emptyThrough" | "emptyDirect" | "emptyReported";

export function emptyMessageKey(source: HistorySource, hasRoute = false): HistoryEmptyMessageKey {
  if (hasRoute) return "empty";
  switch (source) {
    case "through": return "emptyThrough";
    case "direct": return "emptyDirect";
    case "reported": return "emptyReported";
    default: return "emptyAll";
  }
}

export interface RowStatusDisplay {
  text: string;
  color: string;
  accessibilityLabel: string;
}

export function resolveRowStatus(
  row: Pick<HistoryRow, "status" | "outcome">,
  colors: Pick<HistoryTheme["colors"], "statusSuccess" | "statusDanger" | "foregroundMuted">,
  labels: { succeeded: string; failed: string; canceled: string },
): RowStatusDisplay {
  if (row.status) {
    const text = String(row.status);
    const color = row.outcome === "failed"
      ? colors.statusDanger
      : row.outcome === "completed" && row.status < 400
        ? colors.statusSuccess
        : colors.foregroundMuted;
    const accessibilityLabel = row.outcome === "completed"
      ? `HTTP ${row.status}`
      : `HTTP ${row.status}, ${labels[row.outcome]}`;
    return { text, color, accessibilityLabel };
  }
  if (row.outcome === "completed") {
    return { text: labels.succeeded, color: colors.statusSuccess, accessibilityLabel: labels.succeeded };
  }
  if (row.outcome === "failed") {
    return { text: labels.failed, color: colors.statusDanger, accessibilityLabel: labels.failed };
  }
  return { text: labels.canceled, color: colors.foregroundMuted, accessibilityLabel: labels.canceled };
}

export interface RowProviderDisplay {
  title: string;
  mutedTitle: boolean;
  sourceBadge?: string;
}

export function resolveRowProvider(
  row: Pick<HistoryRow, "provider" | "source">,
  labels: { localSession: string; reportedBadge: string },
): RowProviderDisplay {
  if (row.source === "local") {
    if (!row.provider) {
      return { title: labels.localSession, mutedTitle: false };
    }
    return { title: row.provider, mutedTitle: false, sourceBadge: labels.localSession };
  }
  if (row.source === "reported") {
    return { title: row.provider || "—", mutedTitle: !row.provider, sourceBadge: labels.reportedBadge };
  }
  return { title: row.provider || "—", mutedTitle: !row.provider };
}

export function formatCompactAgentProvider(
  row: Pick<HistoryRow, "agent" | "provider" | "source">,
  labels: { localSession: string; reportedBadge: string },
): string {
  const providerLabel = row.provider
    || (row.source === "local" ? labels.localSession : row.source === "reported" ? labels.reportedBadge : "");
  if (row.agent && providerLabel && row.agent !== providerLabel) {
    return `${row.agent} / ${providerLabel}`;
  }
  return row.agent || providerLabel;
}

export function timingColor(
  colors: HistoryTheme["colors"],
  ms: number | undefined,
  [fast, slow]: readonly [number, number],
) {
  if (ms === undefined) return colors.foregroundMuted;
  if (ms < fast) return colors.statusSuccess;
  return ms < slow ? colors.statusWarning : colors.statusDanger;
}

export function formatCost(cost: number) {
  if (cost >= 1) return `$${cost.toFixed(2)}`;
  if (cost === 0 || cost >= 0.001) return `$${cost.toFixed(3)}`;
  const decimals = 1 - Math.floor(Math.log10(cost));
  return `$${decimals <= 7 ? cost.toFixed(decimals) : cost.toExponential(1)}`;
}

export function formatCacheHit(hit: number) {
  const percent = Number((hit * 100).toFixed(2));
  if (hit > 0 && percent === 0) return "0.01%";
  if (hit < 1 && percent === 100) return "99.99%";
  return `${percent.toFixed(2)}%`;
}
