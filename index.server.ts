import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createMagpieUsageSource } from "./server/source.ts";
import { handleRouteWatch } from "./server/route.ts";
import { recordReplyRoute } from "./server/reply-route.ts";
import { watchRoute } from "./shared/route.ts";
import { getComparison, getHistory, getTrend } from "./shared/history.ts";
import { createHistoryReader, createHistorySessions } from "./server/history.ts";
import { createHistoryComparison } from "./server/history-comparison.ts";
import { gatewaySettings, readGatewaySettings, saveGatewaySettings, watchGatewayVersion } from "./shared/gateway-settings.ts";
import { createGatewayConfiguration } from "./server/gateway-settings.ts";
import { createTrafficReader } from "./server/traffic.ts";
import { combineSignals } from "./server/budget.ts";

export default function contribute(server: PluginServerContext) {
  const gateway = createGatewayConfiguration(server.registerSettings(gatewaySettings));
  const config = gateway.config;
  const lifetime = new AbortController();
  const traffic = createTrafficReader();
  const sessions = createHistorySessions();
  const currentGeneration = gateway.generation;
  server.handle(readGatewaySettings, gateway.read);
  server.handle(saveGatewaySettings, gateway.save);
  server.handle(watchGatewayVersion, async (_input, context) => {
    const signal = combineSignals([context.signal, lifetime.signal]);
    if (signal.aborted) return;
    const publish = () => {
      if (!signal.aborted) void context.push({ version: gateway.generation() }).catch(() => {});
    };
    const stop = gateway.onChange(publish);
    try {
      publish();
      if (!signal.aborted) await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
    } finally {
      stop();
    }
  });
  const cancellation = { lifetime: lifetime.signal, configSignal: gateway.signal };
  server.registerUsageSource(createMagpieUsageSource({ config, currentGeneration, ...cancellation }));
  server.handle(watchRoute, (input, context) => handleRouteWatch(input, {
    paseo: context.paseo,
    push: (state) => context.push(state),
    signal: combineSignals([context.signal, lifetime.signal]),
  }, config, { traffic, currentGeneration, configSignal: gateway.signal }));
  const readHistory = createHistoryReader(config, fetch, sessions.rows, currentGeneration, cancellation);
  const comparison = createHistoryComparison(config, fetch, { rowsFor: sessions.rows, currentGeneration });
  const stopWatchingConfig = gateway.onChange(() => {
    comparison.invalidate();
    traffic.clear();
  });
  server.handle(getHistory, (input, { paseo }) => {
    const read = input.route ? comparison.details : readHistory;
    return read(input, (options) => paseo.agents.list(options));
  });
  server.handle(getComparison, comparison.compare);
  server.handle(getTrend, comparison.trend);
  const removeHook = server.addHook("agent.turn.after", (payload, context) => recordReplyRoute(payload, {
    paseo: context.paseo,
    signal: combineSignals([context.signal, lifetime.signal]),
  }, config, { currentGeneration }));
  return async () => {
    lifetime.abort();
    stopWatchingConfig();
    comparison.dispose();
    traffic.clear();
    sessions.dispose();
    await Promise.all([gateway.dispose(), removeHook()]);
  };
}
