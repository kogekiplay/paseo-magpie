import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginButton, PluginClientContext, PluginSubscriptionHandle, PluginText } from "@getpaseo/plugin/client";
import { PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import type { RouteState } from "../shared/route.ts";
import { contributeRoutes, type ContributeRoutesOptions } from "./route-pills.ts";

const agent = { id: "synthetic-agent", workspaceId: "synthetic-workspace", provider: "codex", status: "idle" as const };
const active: RouteState = {
  state: "ready", message: "当前会话最近一次请求",
  route: { id: 1, time: "2026-01-01T00:00:00Z", asked: "group/requested", model: "vendor/actual", done: false, tries: [], bytes: 120 },
};

async function setup(initialLocale: "en" | "zh-CN" = "zh-CN", extraOptions: Partial<ContributeRoutesOptions> = {}) {
  let locale: "en" | "zh-CN" = initialLocale;
  const localeListeners = new Set<() => void>();
  const runtime = new PluginTranslationRuntime({
    getLocale: () => locale,
    subscribe: (listener) => {
      localeListeners.add(listener);
      return () => { localeListeners.delete(listener); };
    },
  });

  const buttons: { id: string; button: PluginButton<PluginText>; removed: boolean; updates: number }[] = [];
  let observer: { snapshot(value: unknown): void; update(value: unknown): void };
  let emit: (state: RouteState) => void = () => {};
  let setPopoverOpen: ((open: boolean) => void) | undefined;
  let subscriptions = 0;
  let releases = 0;
  const timers = new Set<{ callback: () => void; ms: number }>();

  const client = {
    i18n: runtime,
    paseo: { agents: { list: async () => ({ subscription: { subscribe(value: typeof observer) { observer = value; } } }) } },
    subscribe(_contract: unknown, _input: unknown, onEvent: typeof emit) {
      subscriptions++;
      emit = onEvent;
      const release = () => { releases++; };
      return Object.assign(release, { ready: Promise.resolve(), release: async () => release() }) as PluginSubscriptionHandle;
    },
    addComposerPill(value: { id: string; button: PluginButton<PluginText> }) {
      const entry = { ...value, removed: false, updates: 0 };
      buttons.push(entry);
      return {
        update(patch: Partial<PluginButton<PluginText>>) {
          entry.updates++;
          entry.button = { ...entry.button, ...patch };
        },
        remove() { entry.removed = true; },
      };
    },
  } as unknown as PluginClientContext;

  const cleanup = contributeRoutes(
    client,
    (_store, onPopoverChange) => {
      setPopoverOpen = onPopoverChange;
      return { RouteIcon: () => null, RouteContent: () => null };
    },
    {
      failedRetentionMs: 8_000,
      finishGraceMs: 1_500,
      scheduleTimer: (callback, ms) => {
        const entry = { callback, ms };
        timers.add(entry);
        return () => { timers.delete(entry); };
      },
      ...extraOptions,
    },
  );
  await Promise.resolve();
  await Promise.resolve();
  return {
    buttons,
    timers,
    resolve: (text: PluginText | undefined) => text === undefined ? undefined : runtime.resolve(text),
    setLocale: (next: "en" | "zh-CN") => {
      locale = next;
      for (const listener of localeListeners) listener();
    },
    cleanup: () => {
      cleanup();
      runtime.dispose();
    },
    snapshot: (value: Record<string, unknown> = agent) => observer!.snapshot({ entries: [{ agent: value }] }),
    update: (status: string, extra: Record<string, unknown> = {}) =>
      observer!.update({ type: "agent_update", payload: { kind: "upsert", agent: { ...agent, status, ...extra } } }),
    emit: (state: RouteState) => emit(state),
    setPopoverOpen: (open: boolean) => setPopoverOpen?.(open),
    flushTimers: (ms?: number) => {
      const pending = [...timers].filter((entry) => ms === undefined || entry.ms === ms);
      for (const entry of pending) timers.delete(entry);
      for (const entry of pending) entry.callback();
    },
    counts: () => ({ subscriptions, releases }),
  };
}

test("hidden idle pills wake for a new running request and only the provider opens details", async () => {
  const x = await setup("zh-CN");
  x.snapshot();
  assert.equal(x.counts().subscriptions, 0);
  assert.deepEqual(x.buttons.map((entry) => entry.id), ["route", "route-traffic", "route-model"]);
  assert.ok(x.buttons.every((entry) => entry.button.visible === false));
  x.update("running");
  assert.equal(x.counts().subscriptions, 1);
  x.emit(active);
  assert.ok(x.buttons.every((entry) => entry.button.visible));
  assert.deepEqual(x.buttons.map((entry) => x.resolve(entry.button.label)), ["vendor", "120 B", "actual"]);
  assert.deepEqual(x.buttons.map((entry) => x.resolve(entry.button.title)), [
    "查看本次请求的 Magpie 实际路由",
    "当前会话的 Magpie 接收大小",
    "当前会话的 Magpie 实际模型",
  ]);
  assert.equal(x.buttons[0].button.behavior.kind, "popover");
  assert.ok(!x.buttons[0].button.disabled);
  assert.ok(x.buttons.slice(1).every((entry) => entry.button.disabled && entry.button.behavior.kind === "action"));

  // Identical re-emission does not redundantly update pills.
  const updatesBefore = x.buttons.map((entry) => entry.updates);
  x.emit(active);
  assert.deepEqual(x.buttons.map((entry) => entry.updates), updatesBefore);

  x.emit({ ...active, route: { ...active.route!, done: true } });
  assert.ok(x.buttons.every((entry) => entry.button.visible === false));
  x.update("idle");
  assert.equal(x.counts().releases, 1);
  x.update("running");
  assert.equal(x.counts().subscriptions, 2);
  x.emit(active);
  assert.ok(x.buttons.every((entry) => entry.button.visible));
  x.cleanup();
  assert.ok(x.buttons.every((entry) => entry.removed));
});

test("failed request briefly retains provider pill for 8s and releases after expiry", async () => {
  const x = await setup("zh-CN");
  x.snapshot({ ...agent, status: "running" });
  x.emit(active);
  for (let n = 0; n < 5; n++) x.update("running");
  assert.equal(x.counts().subscriptions, 1);

  x.emit({ ...active, route: { ...active.route!, error: "upstream_failed" } });
  assert.equal(x.buttons[0].button.visible, true);
  assert.equal(x.resolve(x.buttons[0].button.label), "vendor · 失败");
  assert.equal(x.buttons[1].button.visible, false);
  assert.equal(x.buttons[2].button.visible, false);
  assert.equal(x.timers.size, 1);
  assert.equal([...x.timers][0].ms, 8_000);

  // Even if the agent goes idle before the 8s window ends, the failed pill stays inspectable.
  x.update("idle");
  assert.equal(x.buttons[0].button.visible, true);
  assert.equal(x.counts().releases, 0);

  // After 8s elapse, provider pill hides and route subscription releases cleanly.
  x.flushTimers(8_000);
  assert.ok(x.buttons.every((entry) => !entry.button.visible));
  assert.equal(x.counts().releases, 1);

  x.cleanup();
  assert.ok(x.buttons.every((entry) => entry.removed));
});

test("fast failure arriving after agent stops still enters 8s error retention via finishGraceMs", async () => {
  const x = await setup("zh-CN", { finishGraceMs: 1_500 });
  x.snapshot({ ...agent, status: "running" });
  assert.equal(x.counts().subscriptions, 1);

  // Agent stops immediately on fast 4xx/5xx before route poll delivers the failed route.
  x.update("error");
  assert.equal(x.counts().releases, 0);
  assert.equal(x.timers.size, 1);
  assert.equal([...x.timers][0].ms, 1_500);

  // Failed route arrives inside the 1.5s grace window -> swaps to 8s failure retention.
  x.emit({ ...active, route: { ...active.route!, done: true, status: 429, error: "upstream_failed" } });
  assert.equal(x.buttons[0].button.visible, true);
  assert.equal(x.resolve(x.buttons[0].button.label), "vendor · 失败");
  assert.equal(x.timers.size, 1);
  assert.equal([...x.timers][0].ms, 8_000);
  assert.equal(x.counts().releases, 0);

  // After 8s retention expires, pill hides and subscription releases.
  x.flushTimers(8_000);
  assert.equal(x.buttons[0].button.visible, false);
  assert.equal(x.counts().releases, 1);
  x.cleanup();
});

test("finishGraceMs releases early on normal completion or re-running, and expires if silent", async () => {
  const x = await setup("en", { finishGraceMs: 1_500 });
  x.snapshot({ ...agent, status: "running" });
  x.emit(active);

  // Agent goes idle before done event arrives -> grace window starts.
  x.update("idle");
  assert.equal(x.counts().releases, 0);
  assert.equal(x.timers.size, 1);
  assert.equal([...x.timers][0].ms, 1_500);

  // Normal completion arrives during grace window -> cancels grace timer and releases immediately.
  x.emit({ ...active, route: { ...active.route!, done: true } });
  assert.equal(x.timers.size, 0);
  assert.equal(x.counts().releases, 1);

  // Start another run, go idle, then re-enter running -> grace timer cancels and stays subscribed.
  x.update("running");
  assert.equal(x.counts().subscriptions, 2);
  x.update("idle");
  assert.equal(x.timers.size, 1);
  x.update("running");
  assert.equal(x.timers.size, 0);
  assert.equal(x.counts().releases, 1);

  // Go idle again with no further events -> grace timer expires and releases.
  x.update("idle");
  assert.equal(x.timers.size, 1);
  x.flushTimers(1_500);
  assert.equal(x.counts().releases, 2);
  x.cleanup();
});

test("shows pillOffline while agent is running in error state and hides after idle unless popover is open", async () => {
  const x = await setup("zh-CN");
  x.snapshot({ ...agent, status: "running" });
  x.emit({ state: "error", code: "unauthorized", message: "401", route: null });

  assert.equal(x.buttons[0].button.visible, true);
  assert.equal(x.resolve(x.buttons[0].button.label), "路由离线");
  assert.equal(x.buttons[1].button.visible, false);
  assert.equal(x.buttons[2].button.visible, false);

  // Runtime locale switch updates the already-registered offline pill without re-emitting.
  x.setLocale("en");
  assert.equal(x.resolve(x.buttons[0].button.label), "Offline");

  // Opening popover keeps pill visible even when agent stops running.
  x.setPopoverOpen(true);
  x.update("idle");
  assert.equal(x.buttons[0].button.visible, true);
  x.setPopoverOpen(false);
  assert.equal(x.buttons[0].button.visible, false);

  x.cleanup();
});

test("open popover defers hiding provider pill on completion and failure expiry until closed", async () => {
  const x = await setup("zh-CN");
  x.snapshot({ ...agent, status: "running" });
  x.emit(active);
  x.setPopoverOpen(true);

  // Request completes while user is inspecting the popover -> pill 0 stays visible.
  x.emit({ ...active, route: { ...active.route!, done: true } });
  assert.equal(x.buttons[0].button.visible, true);
  assert.equal(x.buttons[1].button.visible, false);
  assert.equal(x.buttons[2].button.visible, false);

  // Closing the popover hides pill 0 immediately.
  x.setPopoverOpen(false);
  assert.equal(x.buttons[0].button.visible, false);

  // Failure retention expiry while popover is open also waits until popover closes.
  x.emit({ ...active, route: { ...active.route!, id: 2, error: "upstream_failed" } });
  x.setPopoverOpen(true);
  x.flushTimers(8_000);
  assert.equal(x.buttons[0].button.visible, true);
  x.setPopoverOpen(false);
  assert.equal(x.buttons[0].button.visible, false);

  x.cleanup();
});

test("closed and background agents are filtered out and removed", async () => {
  const x = await setup();
  x.snapshot({ ...agent, status: "closed" });
  assert.equal(x.buttons.length, 0);
  assert.equal(x.counts().subscriptions, 0);

  x.update("running", { background: true });
  assert.equal(x.buttons.length, 0);
  assert.equal(x.counts().subscriptions, 0);

  // An active foreground agent gets registered, then cleaned up when closed.
  x.update("running", { background: false });
  assert.equal(x.buttons.length, 3);
  assert.equal(x.counts().subscriptions, 1);
  x.update("closed", { background: false });
  assert.ok(x.buttons.every((entry) => entry.removed));
  assert.equal(x.counts().releases, 1);

  x.cleanup();
});

test("uses native PluginText messages that switch dynamically between en and zh-CN", async () => {
  const x = await setup("en");
  x.snapshot({ ...agent, status: "running" });
  assert.deepEqual(x.buttons.map((entry) => x.resolve(entry.button.title)), [
    "Inspect actual Magpie route for this request",
    "Magpie response size for this session",
    "Actual Magpie model for this session",
  ]);
  x.emit({ ...active, route: { ...active.route!, kind: "compact", error: "upstream_failed" } });
  assert.equal(x.resolve(x.buttons[0].button.label), "Aux · vendor · Failed");

  // Switching locale at runtime immediately re-resolves existing PluginText pills.
  x.setLocale("zh-CN");
  assert.equal(x.resolve(x.buttons[0].button.label), "辅助 · vendor · 失败");
  assert.deepEqual(x.buttons.map((entry) => x.resolve(entry.button.title)), [
    "查看本次请求的 Magpie 实际路由",
    "当前会话的 Magpie 接收大小",
    "当前会话的 Magpie 实际模型",
  ]);
  x.cleanup();
});
