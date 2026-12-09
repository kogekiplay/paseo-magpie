import { memo, useEffect, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { useTranslation, type PluginButtonContentProps, type PluginButtonIconProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import type { PluginTheme } from "@getpaseo/plugin";
import {
  activeRouteStatus, ROUTE_STALLED_AFTER_MS, ROUTE_WAITING_AFTER_MS, routeFailed, type RouteState,
} from "../shared/route.ts";
import { magpieGlyphIcon, magpieIcon } from "../shared/icon.ts";
import type { RouteStore } from "./route-store.ts";
import { getFormatters } from "./format.ts";
import {
  localizedAttemptFail, localizedAuxiliaryKind, localizedByteLabel, localizedDurationLabel,
  localizedRouteError, routeMessages, routeStateMessage,
} from "./route-i18n.ts";

function Field({ label, value, theme }: { label: string; value?: string; theme: PluginTheme }) {
  if (!value) return null;
  return (
    <View style={{ gap: 3 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{label}</Text>
      <Text selectable style={{ color: theme.colors.foreground, fontSize: 14 }}>{value}</Text>
    </View>
  );
}

// Use the same platform spinner as Paseo instead of a JS-driven Animated.loop. Memoization
// keeps byte-counter updates from rendering/restarting the running indicator.
const RequestIcon = memo(function RequestIcon({ active, size, color }: {
  active: boolean; size: number; color: string;
}) {
  const { t } = useTranslation(routeMessages);
  return (
    <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}
      accessibilityLabel={t(active ? "iconBusy" : "iconIdle")}>
      <Icon icon={magpieGlyphIcon} size={active ? size * 0.65 : size} color={color} />
      {active ? <ActivityIndicator animating size={size} color={color} style={{ position: "absolute" }} /> : null}
    </View>
  );
});

function useClock(active: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

const ContentAge = memo(function ContentAge({ at, active, theme }: {
  at?: number; active: boolean; theme: PluginTheme;
}) {
  const { t } = useTranslation(routeMessages);
  const now = useClock(active && at !== undefined);
  if (at === undefined || !active) return null;
  const seconds = Math.max(0, Math.floor((now - at) / 1_000));
  return <Field label={t("contentAge")} value={t("secondsValue", { seconds })} theme={theme} />;
});

const RouteStatusBadge = memo(function RouteStatusBadge({ state, active, theme }: {
  state: RouteState; active: boolean; theme: PluginTheme;
}) {
  const { t } = useTranslation(routeMessages);
  const contentAt = active ? state.route?.contentAt : undefined;
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    if (contentAt === undefined) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      const current = Date.now();
      setNow(current);
      const elapsed = Math.max(0, current - contentAt);
      const nextThreshold = elapsed < ROUTE_WAITING_AFTER_MS
        ? ROUTE_WAITING_AFTER_MS - elapsed
        : elapsed < ROUTE_STALLED_AFTER_MS
          ? ROUTE_STALLED_AFTER_MS - elapsed
          : undefined;
      if (nextThreshold === undefined) return;
      timer = setTimeout(schedule, nextThreshold + 25);
    };
    schedule();
    return () => {
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [contentAt]);

  const route = state.route;
  const activity = active && route ? activeRouteStatus(route, now) : undefined;
  const tone = state.state === "error" || (route && routeFailed(route))
    ? theme.colors.statusDanger
    : activity === "waiting" || activity === "stalled"
      ? theme.colors.statusWarning
      : active ? theme.colors.accent : theme.colors.foregroundMuted;

  let label: string;
  if (route) {
    if (routeFailed(route)) label = t("statusFailed");
    else if (route.done) label = t("statusDone");
    else label = activity === "stalled" ? t("statusStalled") : activity === "waiting" ? t("statusWaiting") : t("statusRequesting");
  } else if (state.state === "error") {
    label = t("statusOffline");
  } else if (state.state === "waiting_session") {
    label = t("statusWaitingSession");
  } else if (state.state === "waiting_route") {
    label = t("statusWaitingRoute");
  } else if (state.state === "unsupported" || state.state === "unavailable") {
    label = t("statusUnavailable");
  } else {
    label = t("statusConnecting");
  }

  return <Text numberOfLines={1} style={{ color: tone, fontSize: 12, fontWeight: "500", flexShrink: 0 }}>{label}</Text>;
});

export function createRouteSurfaces(store: RouteStore, onPopoverChange?: (open: boolean) => void) {
  function RouteIcon({ size, color }: PluginButtonIconProps) {
    // Subscribe only while Paseo mounts this composer's icon. Opening the details shares it.
    const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
    return <RequestIcon active={Boolean(state.route && !state.route.done && !routeFailed(state.route))} size={size} color={color} />;
  }

  function RouteContent({ theme, layout }: PluginButtonContentProps) {
    const { t, locale } = useTranslation(routeMessages);
    const state = useSyncExternalStore(store.subscribe, store.getSnapshot);

    useEffect(() => {
      onPopoverChange?.(true);
      return () => { onPopoverChange?.(false); };
    }, []);

    const route = state.route;
    const active = Boolean(route && !route.done && !routeFailed(route));
    const formatters = getFormatters(locale);
    const requestTime = route ? formatters.dateTime.format(new Date(route.time)) : undefined;

    return (
      <View style={{ flex: 1, minHeight: 0, width: layout.compact ? "100%" : 380, maxWidth: "100%" }}>
        <View style={{
          flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 0,
          paddingHorizontal: 16, paddingTop: 14, paddingBottom: 12,
          borderBottomWidth: 1, borderBottomColor: theme.colors.border,
        }}>
          <Icon icon={magpieIcon} size={22} />
          <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: theme.colors.foreground, fontSize: 16, fontWeight: "600" }}>
            {t("title")}
          </Text>
          <RouteStatusBadge state={state} active={active} theme={theme} />
        </View>
        <ScrollView
          style={{ flex: 1, minHeight: 0 }}
          contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 14, paddingBottom: 16, gap: 14 }}
        >
          {!route ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
              {routeStateMessage(state, t)}
            </Text>
          ) : null}
          {route ? (
            <>
              {route.kind ? (
                <Text style={{ color: theme.colors.statusWarning, fontSize: 13, lineHeight: 19 }}>
                  {t("auxiliaryNotice", { kind: localizedAuxiliaryKind(route.kind, t) })}
                </Text>
              ) : null}
              <View style={{ gap: 6 }}>
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{t("actualRoute")}</Text>
                <Text selectable style={{ color: theme.colors.foreground, fontSize: 19, lineHeight: 25, fontWeight: "600" }}>
                  {route.model || t("notProvided")}
                </Text>
              </View>
              <View style={{ gap: 12 }}>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 28 }}>
                  <Field label={t("received")} value={localizedByteLabel(route.bytes, t)} theme={theme} />
                  <ContentAge at={route.contentAt} active={active} theme={theme} />
                </View>
                <Field label={t("requestedModel")} value={route.asked} theme={theme} />
                <Field label={t("routeGroup")} value={route.group} theme={theme} />
                <Field label={t("servedModel")} value={route.served} theme={theme} />
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 20 }}>
                  <Field label={t("askedEffort")} value={route.asked_effort} theme={theme} />
                  <Field label={t("routeEffort")} value={route.effort} theme={theme} />
                </View>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 20 }}>
                  <Field label={t("askedTier")} value={route.asked_tier} theme={theme} />
                  <Field label={t("routeTier")} value={route.tier} theme={theme} />
                  <Field label={t("servedTier")} value={route.tier_served} theme={theme} />
                </View>
                <Field label={t("requestTime")} value={requestTime} theme={theme} />
                <Field label={t("httpStatus")} value={route.status === undefined ? undefined : String(route.status)} theme={theme} />
              </View>
              {route.error ? (
                <Text style={{ color: theme.colors.statusDanger, fontSize: 13 }}>
                  {localizedRouteError(route.error, t)}
                </Text>
              ) : null}
              {route.tries.length ? (
                <View style={{ gap: 10, paddingTop: 14, borderTopWidth: 1, borderTopColor: theme.colors.border }}>
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                    {route.tries.length > 1 ? t("attemptsWithFallback", { count: route.tries.length - 1 }) : t("attempts")}
                  </Text>
                  {route.tries.map((attempt, index) => {
                    const failed = Boolean(attempt.fail) || (attempt.status ?? 0) >= 400;
                    return (
                      <View key={index} style={{ gap: 4 }}>
                        <Text selectable style={{ color: theme.colors.foreground, fontSize: 13 }}>
                          {index + 1}. {attempt.model || t("unknownModel")}
                        </Text>
                        <Text style={{ color: failed ? theme.colors.statusDanger : theme.colors.foregroundMuted, fontSize: 12 }}>
                          {failed ? t("attemptFailed") : attempt.done ? t("attemptDone") : t("attemptRunning")}
                          {attempt.status === undefined ? "" : ` · HTTP ${attempt.status}`}
                          {attempt.ms === undefined ? "" : ` · ${localizedDurationLabel(attempt.ms, t)}`}
                          {attempt.effort ? ` · ${attempt.effort}` : ""}
                          {attempt.tier_served || attempt.tier ? ` · ${attempt.tier_served || attempt.tier}` : ""}
                        </Text>
                        {attempt.fail ? (
                          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                            {localizedAttemptFail(attempt.fail, t)}
                          </Text>
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              ) : null}
            </>
          ) : null}
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 17 }}>
            {t("footerNote")}
          </Text>
        </ScrollView>
      </View>
    );
  }
  return { RouteIcon, RouteContent };
}
