import assert from "node:assert/strict";
import { test } from "node:test";
import { PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import { createRouteStore } from "./route-store.ts";
import { activeRouteStatus, connectingRoute, type RouteState } from "../shared/route.ts";
import {
  formatByteCount, localizedAttemptFail, localizedAuxiliaryKind, localizedByteLabel,
  localizedDurationLabel, localizedRouteError, routeMessages, routePillLabels,
  routeStateMessage, type RouteTranslate,
} from "./route-i18n.ts";

const live: RouteState = {
  state: "ready", message: "当前会话最近一次请求",
  route: {
    id: 1, time: "2026-01-01T00:00:00Z", asked: "group/requested",
    model: "vendor/actual", done: false, tries: [],
  },
};

function createTestI18n(locale: "en" | "zh-CN") {
  const runtime = new PluginTranslationRuntime({
    getLocale: () => locale,
    subscribe: () => () => {},
  });
  const t: RouteTranslate = (key, ...args) => runtime.t(routeMessages, key, ...args);
  return { runtime, t };
}

test("a mounted icon and popover share one stream; last unmount cancels it", () => {
  const { runtime } = createTestI18n("zh-CN");
  let starts = 0;
  let stops = 0;
  let emit!: (state: RouteState) => void;
  const labels: string[] = [];
  const store = createRouteStore((onState) => {
    starts++;
    emit = onState;
    return () => { stops++; };
  }, (state) => {
    const model = routePillLabels(state).model;
    labels.push(model ? runtime.resolve(model.text) : "实际路由");
  });
  assert.equal(starts, 0);
  const icon = store.subscribe(() => {});
  const popover = store.subscribe(() => {});
  assert.equal(starts, 1);
  emit(live);
  assert.equal(store.getSnapshot(), live);
  assert.equal(labels.at(-1), "actual");
  icon();
  assert.equal(stops, 0);
  popover();
  assert.equal(stops, 1);
  assert.equal(store.getSnapshot(), connectingRoute);
  emit(live);
  assert.equal(store.getSnapshot(), connectingRoute);
  runtime.dispose();
});

test("remounts and removed registrations ignore delayed responses from old subscriptions", () => {
  const emissions: ((state: RouteState) => void)[] = [];
  let stops = 0;
  const store = createRouteStore((emit) => {
    emissions.push(emit);
    return () => { stops++; };
  }, () => {});
  const unmount = store.subscribe(() => {});
  unmount();
  store.subscribe(() => {});
  emissions[0](live);
  assert.equal(store.getSnapshot(), connectingRoute);
  emissions[1](live);
  assert.equal(store.getSnapshot(), live);
  store.dispose();
  store.dispose();
  emissions[1](live);
  assert.equal(store.getSnapshot(), connectingRoute);
  assert.equal(stops, 2);
});

test("disconnects clear the route and emit disconnected code instead of keeping a stale model", () => {
  let closed!: () => void;
  const store = createRouteStore((emit, onClosed) => {
    closed = onClosed;
    emit(live);
    return () => {};
  }, () => {});
  store.subscribe(() => {});
  closed();
  assert.equal(store.getSnapshot().state, "error");
  assert.equal(store.getSnapshot().code, "disconnected");
  assert.equal(store.getSnapshot().route, null);
  store.dispose();
});

test("each agent owns its own state even when requests finish out of order", () => {
  const emissions: ((state: RouteState) => void)[] = [];
  const create = () => createRouteStore((emit) => {
    emissions.push(emit);
    return () => {};
  }, () => {});
  const first = create();
  const second = create();
  first.subscribe(() => {});
  second.subscribe(() => {});
  emissions[1]({ state: "waiting_route", message: "暂无", route: null });
  emissions[0](live);
  assert.equal(second.getSnapshot().route, null);
  assert.equal(first.getSnapshot().route?.model, "vendor/actual");
  first.dispose();
  second.dispose();
});

test("route-i18n labels distinguish actual, pending, failed, and auxiliary routes in zh-CN and en", () => {
  const zh = createTestI18n("zh-CN");
  const en = createTestI18n("en");

  assert.equal(zh.runtime.resolve(routePillLabels(live).model!.text), "actual");
  const pending = routePillLabels({ ...live, route: { ...live.route!, model: undefined } });
  assert.equal(zh.runtime.resolve(pending.model!.text), "路由中");
  assert.equal(en.runtime.resolve(pending.model!.text), "Routing…");

  const auxRoute = routePillLabels({ ...live, route: { ...live.route!, kind: "title", done: true } });
  assert.equal(zh.runtime.resolve(auxRoute.provider.text), "辅助 · vendor");
  assert.equal(en.runtime.resolve(auxRoute.provider.text), "Aux · vendor");

  const auxFailedNoProvider = routePillLabels({ ...live, route: { ...live.route!, kind: "compact", model: undefined, done: true, status: 502 } });
  assert.equal(zh.runtime.resolve(auxFailedNoProvider.provider.text), "辅助 · 实际路由 · 失败");
  assert.equal(en.runtime.resolve(auxFailedNoProvider.provider.text), "Aux · Route · Failed");

  const failedNoBytes = routePillLabels({ ...live, route: { ...live.route!, done: true, status: 500 } });
  assert.equal(zh.runtime.resolve(failedNoBytes.traffic!.text), "失败");
  assert.equal(en.runtime.resolve(failedNoBytes.traffic!.text), "Failed");

  assert.equal(localizedDurationLabel(undefined, zh.t), "未提供");
  assert.equal(localizedDurationLabel(undefined, en.t), "Not provided");
  assert.equal(localizedDurationLabel(0, en.t), "0 ms");
  assert.equal(localizedDurationLabel(700, en.t), "700 ms");
  assert.equal(localizedDurationLabel(1234, en.t), "1.23 s");

  zh.runtime.dispose();
  en.runtime.dispose();
});

test("route-i18n translates state codes, error codes, legacy sentinels, and auxiliary kinds in en and zh-CN", () => {
  const zh = createTestI18n("zh-CN");
  const en = createTestI18n("en");

  assert.equal(
    routeStateMessage({ state: "error", code: "gateway_error", status: 502, message: "raw", route: null }, en.t),
    "Magpie gateway returned HTTP 502.",
  );
  assert.equal(
    routeStateMessage({ state: "error", code: "gateway_error", status: 502, message: "raw", route: null }, zh.t),
    "Magpie 网关返回 HTTP 502。",
  );
  assert.equal(
    routeStateMessage({ state: "error", code: "disconnected", message: "raw", route: null }, en.t),
    "Route stream disconnected. Will update automatically after reconnecting.",
  );

  // Stable error codes & legacy Chinese sentinels localize cleanly in both languages.
  assert.equal(localizedRouteError("upstream_failed", en.t), "Upstream request failed. Check Magpie for details.");
  assert.equal(localizedRouteError("upstream_failed", zh.t), "上游请求失败，详情请在 Magpie 中查看。");
  assert.equal(localizedRouteError("上游请求失败，详情请在 Magpie 中查看。", en.t), "Upstream request failed. Check Magpie for details.");
  assert.equal(localizedRouteError("custom error", en.t), "custom error");

  assert.equal(localizedAttemptFail("attempt_failed", en.t), "This attempt failed. Check Magpie for details.");
  assert.equal(localizedAttemptFail("attempt_failed", zh.t), "此尝试失败，详情请在 Magpie 中查看。");
  assert.equal(localizedAttemptFail("此尝试失败，详情请在 Magpie 中查看。", en.t), "This attempt failed. Check Magpie for details.");
  assert.equal(localizedAttemptFail("custom fail", zh.t), "custom fail");

  assert.equal(localizedAuxiliaryKind("compact", zh.t), "上下文压缩");
  assert.equal(localizedAuxiliaryKind("compact", en.t), "Context compaction");
  assert.equal(localizedAuxiliaryKind("collab_spawn", zh.t), "子任务协作");
  assert.equal(localizedAuxiliaryKind("title", zh.t), "生成标题");
  assert.equal(localizedAuxiliaryKind("future_kind", en.t), "future_kind");

  zh.runtime.dispose();
  en.runtime.dispose();
});

test("marks a quiet active route as waiting and then stalled", () => {
  const route = { ...live.route!, contentAt: 1_000 };
  assert.equal(activeRouteStatus(route, 5_999), "requesting");
  assert.equal(activeRouteStatus(route, 6_000), "waiting");
  assert.equal(activeRouteStatus(route, 21_000), "stalled");
  assert.equal(activeRouteStatus({ ...route, contentAt: undefined }, 100_000), "requesting");
});

test("byte labels update across B/KB/MB without dropping the provider or inventing missing counts", () => {
  const zh = createTestI18n("zh-CN");
  const en = createTestI18n("en");
  for (const [bytes, expected] of [[0, "0 B"], [12, "12 B"], [1023, "1023 B"], [1024, "1.0 KB"],
    [1536, "1.5 KB"], [1048576, "1.0 MB"], [3145728, "3.0 MB"]] as const) {
    assert.equal(formatByteCount(bytes), expected);
    assert.equal(localizedByteLabel(bytes, en.t), expected);
    assert.equal(en.runtime.resolve(routePillLabels({ ...live, route: { ...live.route!, bytes } }).traffic!.text), expected);
  }
  for (const bytes of [undefined, NaN, Infinity, -1, 0.5]) {
    assert.equal(formatByteCount(bytes), undefined);
    assert.equal(localizedByteLabel(bytes, zh.t), "未提供");
    assert.equal(localizedByteLabel(bytes, en.t), "Not provided");
  }
  assert.equal(zh.runtime.resolve(routePillLabels({ ...live, route: { ...live.route!, bytes: 12, done: true } }).traffic!.text), "12 B");
  zh.runtime.dispose();
  en.runtime.dispose();
});

test("native pill values separate provider, model and bytes to avoid the host's 160px cap", () => {
  const zh = createTestI18n("zh-CN");
  const en = createTestI18n("en");
  const full = routePillLabels({ ...live, route: { ...live.route!, model: "kurumiai/gpt-6.1-sol", bytes: 12345 } });
  assert.deepEqual(
    {
      provider: zh.runtime.resolve(full.provider.text),
      model: zh.runtime.resolve(full.model!.text),
      traffic: zh.runtime.resolve(full.traffic!.text),
    },
    { provider: "kurumiai", model: "gpt-6.1-sol", traffic: "12.1 KB" },
  );

  const conn = routePillLabels(connectingRoute);
  assert.equal(zh.runtime.resolve(conn.provider.text), "实际路由");
  assert.equal(en.runtime.resolve(conn.provider.text), "Route");
  assert.equal(conn.model, undefined);
  assert.equal(conn.traffic, undefined);

  const pending = routePillLabels({ ...live, route: { ...live.route!, model: undefined } });
  assert.deepEqual(
    {
      provider: zh.runtime.resolve(pending.provider.text),
      model: zh.runtime.resolve(pending.model!.text),
      traffic: zh.runtime.resolve(pending.traffic!.text),
    },
    { provider: "实际路由", model: "路由中", traffic: "字节未提供" },
  );

  const failedWithBytes = routePillLabels({ ...live, route: { ...live.route!, done: true, error: "upstream_failed", bytes: 0 } });
  assert.equal(zh.runtime.resolve(failedWithBytes.traffic!.text), "0 B · 失败");
  assert.equal(en.runtime.resolve(failedWithBytes.traffic!.text), "0 B · Failed");

  zh.runtime.dispose();
  en.runtime.dispose();
});
