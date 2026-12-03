import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import contribute from "../index.server.ts";
import { getComparison, getTrend } from "../shared/history.ts";
import { saveGatewaySettings, watchGatewayVersion } from "../shared/gateway-settings.ts";

test("the plugin entry invalidates pinned history on settings save and aborts pending scans on unload", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "paseo-magpie-entry-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const previousEnv = process.env;
  process.env = { ...previousEnv, PASEO_HOME: home, PASEO_MAGPIE_CONFIG: join(home, "config.json") };
  delete process.env.PASEO_MAGPIE_URL;
  delete process.env.PASEO_MAGPIE_API_KEY;
  t.after(() => { process.env = previousEnv; });

  let networkRequests = 0;
  let lastSignal: AbortSignal | null | undefined;
  let entered!: () => void;
  const active = new Promise<void>((resolve) => { entered = resolve; });
  t.mock.method(globalThis, "fetch", async (_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
    lastSignal = init?.signal;
    if (++networkRequests > 1) {
      entered();
      return new Promise<Response>(() => {});
    }
    return Response.json({
      offset: 0, total: 1, rows: [{
        t: "2026-11-01T00:00:00Z", agent: "codex", provider: "fixture", served: "test-model",
      }],
    });
  });
  let removedHook = false;
  type SubscriptionContext = { signal: AbortSignal; push(event: unknown): Promise<void> };
  const handlers = new Map<string, (input: unknown, context?: SubscriptionContext) => unknown>();
  const server = {
    handle(contract: { name: string }, handler: (input: unknown, context?: SubscriptionContext) => unknown) {
      handlers.set(contract.name, handler);
    },
    registerSettings() {
      return { read: async () => ({ status: "ready", revision: "entry", values: { url: "https://fixture.test/" } }) };
    },
    registerUsageSource() {},
    addHook() { return () => { removedHook = true; }; },
  } as unknown as PluginServerContext;
  const cleanup = contribute(server);
  const watch = handlers.get(watchGatewayVersion.name)!;
  const subscribe = () => {
    const controller = new AbortController();
    const events: unknown[] = [];
    const stopped = watch({}, { signal: controller.signal, push: async (event) => { events.push(event); } });
    return { controller, events, stopped };
  };
  const firstWatcher = subscribe();
  const secondWatcher = subscribe();
  assert.deepEqual(firstWatcher.events, [{ version: 0 }]);
  assert.deepEqual(secondWatcher.events, firstWatcher.events);
  const compare = handlers.get(getComparison.name)!;
  const trend = handlers.get(getTrend.name)!;
  const snapshot = getComparison.output.parse(await compare({ period: "7d" }));
  assert.equal(snapshot.state, "ready");
  const input = { period: "7d", model: snapshot.models[0].id, snapshot: snapshot.snapshot };
  assert.equal(getTrend.output.parse(await trend(input)).state, "ready");
  firstWatcher.controller.abort();
  await firstWatcher.stopped;
  const saved = await handlers.get(saveGatewaySettings.name)!({
    url: "https://new.fixture.test/", revision: "legacy:entry", apiKey: "private-fixture-key",
  });
  assert.equal(saveGatewaySettings.output.parse(saved).status, "saved");
  assert.deepEqual(firstWatcher.events, [{ version: 0 }, { version: 1 }]);
  assert.deepEqual(secondWatcher.events, [{ version: 0 }, { version: 1 }, { version: 2 }]);
  assert.deepEqual(await trend(input), { state: "expired" });

  const pending = compare({ period: "7d" });
  await active;
  await cleanup();
  await secondWatcher.stopped;
  assert.equal(lastSignal?.aborted, true);
  assert.equal(removedHook, true);
  assert.deepEqual(await pending, { state: "unavailable" });
  assert.equal(networkRequests, 2);
});
