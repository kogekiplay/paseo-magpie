import assert from "node:assert/strict";
import { test } from "node:test";
import { PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import type { HistorySourceBreakdown } from "../shared/history.ts";
import {
  emptyMessageKey, formatCompactAgentProvider, formatTiming, historyMessages,
  nextHistorySource, resolveRowProvider, resolveRowStatus, sourceLabelKey,
  visibleHistorySources,
} from "./history-shared.ts";

const colors = {
  statusSuccess: "#16a34a",
  statusDanger: "#dc2626",
  foregroundMuted: "#6b7280",
};

const statusLabels = {
  succeeded: "Succeeded",
  failed: "Failed",
  canceled: "Canceled",
};

const sourceLabels = {
  localSession: "Local session",
  reportedBadge: "Reported",
};

function makeBreakdown(overrides?: Partial<HistorySourceBreakdown>): HistorySourceBreakdown {
  return {
    all: { requests: 10, tokens: 100_000 },
    through: { requests: 7, tokens: 70_000 },
    direct: { requests: 3, tokens: 30_000 },
    reported: { requests: 0, tokens: 0 },
    ...overrides,
  };
}

test("formatTiming formats ms and seconds and applies ≈ prefix only for estimated non-empty values", () => {
  assert.deepEqual(formatTiming(undefined, "ms", "s"), ["—"]);
  assert.deepEqual(formatTiming(undefined, "ms", "s", true), ["—"]);
  assert.deepEqual(formatTiming(420, "ms", "s"), ["420", "ms"]);
  assert.deepEqual(formatTiming(420, "ms", "s", true), ["≈420", "ms"]);
  assert.deepEqual(formatTiming(2_340, "ms", "s"), ["2.3", "s"]);
  assert.deepEqual(formatTiming(2_340, "ms", "s", true), ["≈2.3", "s"]);
  assert.deepEqual(formatTiming(35_000, "毫秒", "秒", true), ["≈35", "秒"]);
  assert.deepEqual(formatTiming(40_200, "毫秒", "秒", true), ["≈40", "秒"]);
});

test("visibleHistorySources hides switcher for legacy or empty totals and reveals reported conditionally", () => {
  assert.deepEqual(visibleHistorySources(undefined, "all"), []);
  assert.deepEqual(visibleHistorySources(makeBreakdown({ all: { requests: 0, tokens: 0 } }), "all"), []);
  assert.deepEqual(visibleHistorySources(makeBreakdown(), "all"), ["all", "through", "direct"]);
  assert.deepEqual(
    visibleHistorySources(makeBreakdown({ reported: { requests: 2, tokens: 4_000 } }), "all"),
    ["all", "through", "direct", "reported"],
  );
  assert.deepEqual(
    visibleHistorySources(makeBreakdown({ reported: { requests: 0, tokens: 0 } }), "reported"),
    ["all", "through", "direct", "reported"],
  );
});

test("nextHistorySource toggles active non-all source back to all", () => {
  assert.equal(nextHistorySource("all", "all"), "all");
  assert.equal(nextHistorySource("all", "direct"), "direct");
  assert.equal(nextHistorySource("direct", "direct"), "all");
  assert.equal(nextHistorySource("through", "through"), "all");
  assert.equal(nextHistorySource("reported", "reported"), "all");
  assert.equal(nextHistorySource("direct", "through"), "through");
});

test("sourceLabelKey and emptyMessageKey map every source and route drilldown", () => {
  assert.equal(sourceLabelKey("all"), "sourceAll");
  assert.equal(sourceLabelKey("through"), "sourceThrough");
  assert.equal(sourceLabelKey("direct"), "sourceDirect");
  assert.equal(sourceLabelKey("reported"), "sourceReported");

  assert.equal(emptyMessageKey("all"), "emptyAll");
  assert.equal(emptyMessageKey("through"), "emptyThrough");
  assert.equal(emptyMessageKey("direct"), "emptyDirect");
  assert.equal(emptyMessageKey("reported"), "emptyReported");
  assert.equal(emptyMessageKey("direct", true), "empty");
  assert.equal(emptyMessageKey("all", true), "empty");
});

test("resolveRowStatus handles HTTP codes and statusless local/reported outcomes", () => {
  assert.deepEqual(resolveRowStatus({ status: 200, outcome: "completed" }, colors, statusLabels), {
    text: "200",
    color: colors.statusSuccess,
    accessibilityLabel: "HTTP 200",
  });
  assert.deepEqual(resolveRowStatus({ status: 429, outcome: "failed" }, colors, statusLabels), {
    text: "429",
    color: colors.statusDanger,
    accessibilityLabel: "HTTP 429, Failed",
  });
  assert.deepEqual(resolveRowStatus({ status: 200, outcome: "canceled" }, colors, statusLabels), {
    text: "200",
    color: colors.foregroundMuted,
    accessibilityLabel: "HTTP 200, Canceled",
  });
  assert.deepEqual(resolveRowStatus({ status: 0, outcome: "completed" }, colors, statusLabels), {
    text: "Succeeded",
    color: colors.statusSuccess,
    accessibilityLabel: "Succeeded",
  });
  assert.deepEqual(resolveRowStatus({ status: undefined, outcome: "completed" }, colors, statusLabels), {
    text: "Succeeded",
    color: colors.statusSuccess,
    accessibilityLabel: "Succeeded",
  });
  assert.deepEqual(resolveRowStatus({ status: 0, outcome: "failed" }, colors, statusLabels), {
    text: "Failed",
    color: colors.statusDanger,
    accessibilityLabel: "Failed",
  });
  assert.deepEqual(resolveRowStatus({ status: undefined, outcome: "canceled" }, colors, statusLabels), {
    text: "Canceled",
    color: colors.foregroundMuted,
    accessibilityLabel: "Canceled",
  });
});

test("resolveRowProvider formats gateway, local session, and reported providers without duplicating badges", () => {
  assert.deepEqual(resolveRowProvider({ provider: "", source: "local" }, sourceLabels), {
    title: "Local session",
    mutedTitle: false,
  });
  assert.deepEqual(resolveRowProvider({ provider: "Google", source: "local" }, sourceLabels), {
    title: "Google",
    mutedTitle: false,
    sourceBadge: "Local session",
  });
  assert.deepEqual(resolveRowProvider({ provider: "OpenAI", source: "reported" }, sourceLabels), {
    title: "OpenAI",
    mutedTitle: false,
    sourceBadge: "Reported",
  });
  assert.deepEqual(resolveRowProvider({ provider: "", source: "reported" }, sourceLabels), {
    title: "—",
    mutedTitle: true,
    sourceBadge: "Reported",
  });
  assert.deepEqual(resolveRowProvider({ provider: "Anthropic", source: "gateway" }, sourceLabels), {
    title: "Anthropic",
    mutedTitle: false,
  });
  assert.deepEqual(resolveRowProvider({ provider: "" }, sourceLabels), {
    title: "—",
    mutedTitle: true,
  });
});

test("formatCompactAgentProvider falls back to local session label when local provider is empty", () => {
  assert.equal(
    formatCompactAgentProvider({ agent: "Antigravity CLI", provider: "", source: "local" }, sourceLabels),
    "Antigravity CLI / Local session",
  );
  assert.equal(
    formatCompactAgentProvider({ agent: "", provider: "", source: "local" }, sourceLabels),
    "Local session",
  );
  assert.equal(
    formatCompactAgentProvider({ agent: "Antigravity CLI", provider: "Google", source: "local" }, sourceLabels),
    "Antigravity CLI / Google",
  );
  assert.equal(
    formatCompactAgentProvider({ agent: "MyApp", provider: "", source: "reported" }, sourceLabels),
    "MyApp / Reported",
  );
  assert.equal(
    formatCompactAgentProvider({ agent: "Codex", provider: "Codex", source: "gateway" }, sourceLabels),
    "Codex",
  );
});

test("historyMessages provides localized strings for multi-source usage in en and zh-CN", () => {
  const createRuntime = (locale: "en" | "zh-CN") => new PluginTranslationRuntime({
    getLocale: () => locale,
    subscribe: () => () => {},
  });

  const en = createRuntime("en");
  const zh = createRuntime("zh-CN");

  assert.equal(en.resolve(historyMessages.message("sourceAll")), "All requests");
  assert.equal(en.resolve(historyMessages.message("sourceThrough")), "Through Magpie");
  assert.equal(en.resolve(historyMessages.message("sourceDirect")), "Not through Magpie");
  assert.equal(en.resolve(historyMessages.message("sourceReported")), "Reported");
  assert.equal(en.resolve(historyMessages.message("sourceRequests", { size: "548" })), "548 requests");
  assert.equal(en.resolve(historyMessages.message("sourceTokens", { tokens: "120M" })), "120M tokens");
  assert.equal(en.resolve(historyMessages.message("localSession")), "Local session");
  assert.equal(en.resolve(historyMessages.message("succeeded")), "Succeeded");
  assert.equal(en.resolve(historyMessages.message("estimatedTiming", { value: "35", unit: "s" })), "Estimated 35 s");
  assert.equal(en.resolve(historyMessages.message("emptyDirect")), "No local session requests in this period.");

  assert.equal(zh.resolve(historyMessages.message("sourceAll")), "全部请求");
  assert.equal(zh.resolve(historyMessages.message("sourceThrough")), "经过 Magpie");
  assert.equal(zh.resolve(historyMessages.message("sourceDirect")), "不经过 Magpie");
  assert.equal(zh.resolve(historyMessages.message("sourceReported")), "应用上报");
  assert.equal(zh.resolve(historyMessages.message("sourceRequests", { size: "548" })), "548 请求");
  assert.equal(zh.resolve(historyMessages.message("sourceTokens", { tokens: "120M" })), "120M token");
  assert.equal(zh.resolve(historyMessages.message("localSession")), "本地会话");
  assert.equal(zh.resolve(historyMessages.message("succeeded")), "成功");
  assert.equal(zh.resolve(historyMessages.message("estimatedTiming", { value: "35", unit: "秒" })), "估算 35 秒");
  assert.equal(zh.resolve(historyMessages.message("emptyDirect")), "这段时间没有本地会话请求。");
});
