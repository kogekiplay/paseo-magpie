import type { PluginButtonRegistration, PluginClientContext, PluginText } from "@getpaseo/plugin/client";
import { routeFailed, supportsRoute, watchRoute, type RouteState } from "../shared/route.ts";
import { createRouteStore, type RouteStore } from "./route-store.ts";
import {
  createByteAnimation, createReduceMotionObserver,
  type AccessibilityInfoLike, type ReduceMotionObserver,
} from "./byte-animation.ts";
import {
  defaultModelPillLabel, defaultRoutePillLabel, defaultTrafficPillLabel,
  routeMessages, routePillLabels, type RoutePillLabel,
} from "./route-i18n.ts";

interface AgentTarget {
  id: string;
  workspaceId?: string | null;
  provider: string;
  status: "initializing" | "idle" | "running" | "error" | "closed";
  archivedAt?: string | null;
  background?: boolean;
}

export interface ContributeRoutesOptions {
  failedRetentionMs?: number;
  finishGraceMs?: number;
  scheduleTimer?: (callback: () => void, ms: number) => () => void;
  accessibilityInfo?: AccessibilityInfoLike;
  reduceMotion?: ReduceMotionObserver | (() => boolean);
}

const DEFAULT_FAILED_RETENTION_MS = 8_000;
const DEFAULT_FINISH_GRACE_MS = 1_500;

const defaultScheduleTimer = (callback: () => void, ms: number) => {
  const timer = setTimeout(callback, ms);
  return () => clearTimeout(timer);
};

export function contributeRoutes(
  client: PluginClientContext,
  createRouteSurfaces: (store: RouteStore, onPopoverChange?: (open: boolean) => void) => {
    RouteIcon: import("react").ComponentType<import("@getpaseo/plugin/client").PluginButtonIconProps>;
    RouteContent: import("react").ComponentType<import("@getpaseo/plugin/client").PluginButtonContentProps>;
  },
  options: ContributeRoutesOptions = {},
) {
  const failedRetentionMs = options.failedRetentionMs ?? DEFAULT_FAILED_RETENTION_MS;
  const finishGraceMs = options.finishGraceMs ?? DEFAULT_FINISH_GRACE_MS;
  const scheduleTimer = options.scheduleTimer ?? defaultScheduleTimer;
  const ownedMotionObserver = options.reduceMotion
    ? undefined
    : createReduceMotionObserver(options.accessibilityInfo);
  const reduceMotion = options.reduceMotion ?? ownedMotionObserver;

  const lifetime = new AbortController();
  const entries = new Map<string, {
    workspaceId: string;
    provider: string;
    pills: PluginButtonRegistration<PluginText>[];
    store: RouteStore;
    animation: ReturnType<typeof createByteAnimation>;
    setRunning: (running: boolean) => void;
    disposeEntry: () => void;
  }>();

  const remove = (agentId: string) => {
    const entry = entries.get(agentId);
    if (!entry) return;
    entries.delete(agentId);
    entry.disposeEntry();
    entry.animation.dispose();
    entry.store.dispose();
    for (const pill of entry.pills) pill.remove();
  };

  const register = (agent: AgentTarget) => {
    if (lifetime.signal.aborted) return;
    if (!agent.workspaceId || agent.archivedAt || agent.background || agent.status === "closed" || !supportsRoute(agent.provider)) {
      remove(agent.id);
      return;
    }
    const running = agent.status === "initializing" || agent.status === "running";
    const existing = entries.get(agent.id);
    // Preserve the component identity and behavior during status/streaming updates. Replacing
    // either closes an open popover and would churn the route subscription on every agent update.
    if (existing?.workspaceId === agent.workspaceId && existing.provider === agent.provider) {
      existing.setRunning(running);
      return;
    }
    remove(agent.id);
    const input = { agentId: agent.id, workspaceId: agent.workspaceId };
    const pills: PluginButtonRegistration<PluginText>[] = [];
    const presentation: { key: string; visible: boolean }[] = [
      { key: defaultRoutePillLabel.key, visible: false },
      { key: defaultTrafficPillLabel.key, visible: false },
      { key: defaultModelPillLabel.key, visible: false },
    ];
    const update = (index: number, label: RoutePillLabel, visible: boolean) => {
      const previous = presentation[index];
      if (previous?.key === label.key && previous.visible === visible) return;
      presentation[index] = { key: label.key, visible };
      pills[index]?.update({ label: label.text, visible });
    };

    let latest: RouteState | undefined;
    let agentRunning = running;
    let popoverOpen = false;
    let retainedFailureKey: string | undefined;
    let expiredFailureKey: string | undefined;
    let cancelFailureTimer: (() => void) | undefined;
    let cancelFinishGraceTimer: (() => void) | undefined;
    let keepAlive: (() => void) | undefined;
    let disposed = false;

    const clearFailureRetention = () => {
      cancelFailureTimer?.();
      cancelFailureTimer = undefined;
      retainedFailureKey = undefined;
    };

    const clearFinishGrace = () => {
      cancelFinishGraceTimer?.();
      cancelFinishGraceTimer = undefined;
    };

    const syncKeepAlive = () => {
      if (disposed) return;
      const shouldKeepAlive = agentRunning || retainedFailureKey !== undefined || cancelFinishGraceTimer !== undefined;
      if (shouldKeepAlive && !keepAlive) keepAlive = store.subscribe(() => {});
      if (!shouldKeepAlive && keepAlive) {
        const release = keepAlive;
        keepAlive = undefined;
        release();
      }
    };

    const syncPills = (animateTraffic: boolean) => {
      if (disposed) return;
      const state = latest;
      const route = state?.route ?? null;
      const active = Boolean(route && !route.done && !routeFailed(route));
      const failedRetained = Boolean(route && routeFailed(route) && retainedFailureKey === `${route.id}:${route.time}`);
      const offlineError = Boolean(agentRunning && state?.state === "error");
      const showProvider = active || failedRetained || offlineError || popoverOpen;
      const labels = state ? routePillLabels(state) : { provider: defaultRoutePillLabel };
      update(0, labels.provider, showProvider);
      update(2, labels.model ?? defaultModelPillLabel, active);
      if (animateTraffic) {
        animation.update(route ? `${route.id}:${route.time}` : undefined, route?.bytes, active);
      } else {
        update(1, labels.traffic ?? defaultTrafficPillLabel, active);
      }
    };

    const animation = createByteAnimation((bytes) => {
      if (disposed || !latest) return;
      const route = latest.route;
      const active = Boolean(route && !route.done && !routeFailed(route));
      const animated = route ? { ...latest, route: { ...route, bytes } } : latest;
      const labels = routePillLabels(animated);
      update(1, labels.traffic ?? defaultTrafficPillLabel, active);
    }, undefined, { reduceMotion });

    const store = createRouteStore((emit, closed) => {
      const subscription = client.subscribe(watchRoute, input, emit, { onClosed: closed });
      void subscription.ready.catch(closed);
      return () => { subscription(); };
    }, (state) => {
      latest = state;
      const route = state.route;
      if (route && routeFailed(route)) {
        clearFinishGrace();
        const failureKey = `${route.id}:${route.time}`;
        if (expiredFailureKey !== failureKey && retainedFailureKey !== failureKey) {
          clearFailureRetention();
          retainedFailureKey = failureKey;
          cancelFailureTimer = scheduleTimer(() => {
            cancelFailureTimer = undefined;
            retainedFailureKey = undefined;
            expiredFailureKey = failureKey;
            syncPills(false);
            syncKeepAlive();
          }, failedRetentionMs);
        }
      } else {
        clearFailureRetention();
        if (route) {
          expiredFailureKey = undefined;
          if (route.done) clearFinishGrace();
        }
      }
      syncPills(true);
      syncKeepAlive();
    });

    const { RouteIcon, RouteContent } = createRouteSurfaces(store, (open) => {
      popoverOpen = open;
      syncPills(false);
    });

    for (const part of [
      { id: "route", label: defaultRoutePillLabel.text, title: routeMessages.message("pillRouteTitle"), icon: RouteIcon, interactive: true },
      { id: "route-traffic", label: defaultTrafficPillLabel.text, title: routeMessages.message("pillTrafficTitle"), icon: "Download", interactive: false },
      { id: "route-model", label: defaultModelPillLabel.text, title: routeMessages.message("pillModelTitle"), icon: "Cpu", interactive: false },
    ]) {
      pills.push(client.addComposerPill({
        id: part.id, workspaceId: agent.workspaceId, agentId: agent.id,
        button: {
          title: part.title,
          label: part.label, icon: part.icon, visible: false,
          disabled: !part.interactive,
          behavior: part.interactive
            ? { kind: "popover", Content: RouteContent }
            : { kind: "action", onPress() {} },
        },
      }));
    }

    entries.set(agent.id, {
      workspaceId: agent.workspaceId,
      provider: agent.provider,
      pills,
      store,
      animation,
      setRunning: (nextRunning) => {
        const wasRunning = agentRunning;
        agentRunning = nextRunning;
        if (nextRunning) {
          clearFinishGrace();
        } else if (wasRunning && retainedFailureKey === undefined) {
          const alreadyCompleted = Boolean(latest?.route && latest.route.done && !routeFailed(latest.route));
          if (!alreadyCompleted && finishGraceMs > 0) {
            clearFinishGrace();
            cancelFinishGraceTimer = scheduleTimer(() => {
              cancelFinishGraceTimer = undefined;
              syncPills(false);
              syncKeepAlive();
            }, finishGraceMs);
          }
        }
        if (wasRunning !== nextRunning) syncPills(false);
        syncKeepAlive();
      },
      disposeEntry: () => {
        disposed = true;
        clearFailureRetention();
        clearFinishGrace();
        if (keepAlive) {
          const release = keepAlive;
          keepAlive = undefined;
          release();
        }
      },
    });
    syncKeepAlive();
  };

  void client.paseo.agents.list({ subscribe: {}, signal: lifetime.signal })
    .then(({ subscription }) => {
      if (lifetime.signal.aborted) return;
      subscription.subscribe({
        snapshot: ({ entries: agents }) => {
          const alive = new Set(agents.map(({ agent }) => agent.id));
          for (const id of entries.keys()) if (!alive.has(id)) remove(id);
          for (const { agent } of agents) register(agent);
        },
        update: (message) => {
          if (message.type !== "agent_update") return;
          const update = message.payload;
          if (update.kind === "upsert") register(update.agent);
          else remove(update.agentId);
        },
      });
    }).catch(() => {
      if (!lifetime.signal.aborted) console.error("Magpie: failed to observe agent list.");
    });
  return () => {
    lifetime.abort();
    for (const id of entries.keys()) remove(id);
    ownedMotionObserver?.dispose?.();
  };
}
