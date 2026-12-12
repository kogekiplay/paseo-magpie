/* Hallmark · v2.0.0 · scope: app · genre: modern-minimal · theme: Paseo · signature: request ledger */
/* Hallmark · pre-emit critique: compact controls leave the request list more room while preserving touch targets. */
import { useCallback, useMemo, useRef, useState } from "react";
import { SafeAreaView, View } from "react-native";
import {
  useRpc, useSubscription, useTranslation, type PluginClientContext,
  type PluginScreenProps, type PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { Modal, SidebarRow } from "@getpaseo/plugin/client/ui";
import { watchGatewayVersion } from "../shared/gateway-settings.ts";
import {
  getComparison, getHistory, historyPeriods,
  type ComparisonOutput, type HistoryInput, type HistoryOutput, type HistoryPageSize, type HistorySource,
} from "../shared/history.ts";
import { magpieIcon } from "../shared/icon.ts";
import {
  compactControlInset, Control, footerRadius, toolbarHeight, toolbarRadius,
} from "./control.tsx";
import { getFormatters } from "./format.ts";
import { PerformanceComparison } from "./history-compare.tsx";
import { HistoryRequestsView } from "./history-requests.tsx";
import { historyMessages, nextHistorySource, type RouteFilter } from "./history-shared.ts";
import type { TrendViewState } from "./history-trend.tsx";
import type { UsageMetric } from "./usage-overview.tsx";
import { useScopedRpcQuery } from "./use-rpc-query.ts";

const screenId = "request-history";
const defaultTrendViewState: TrendViewState = { metric: "p90" };
const emptySubscriptionInput = {};

function HistoryList({ theme, layout, navigation, host }: PluginScreenProps) {
  const { t, locale } = useTranslation(historyMessages);
  const formatters = useMemo(() => getFormatters(locale), [locale]);
  const readHistory = useRpc(getHistory);
  const readComparison = useRpc(getComparison);

  const [view, setView] = useState<"requests" | "compare">("requests");
  const [requestPeriod, setRequestPeriod] = useState<HistoryInput["period"]>("today");
  const [requestSource, setRequestSource] = useState<HistorySource>("all");
  const [comparisonPeriod, setComparisonPeriod] = useState<HistoryInput["period"]>("7d");
  const [modelId, setModelId] = useState<string>();
  const [route, setRoute] = useState<RouteFilter>();
  const [usageMetric, setUsageMetric] = useState<UsageMetric>("costUsd");
  const [usageExpanded, setUsageExpanded] = useState(true);
  const [offset, setOffset] = useState(0);
  const [limit, setLimit] = useState<HistoryPageSize>(50);
  const [gatewayEpoch, setGatewayEpoch] = useState(0);
  const [requestRevision, setRequestRevision] = useState(0);
  const [comparisonRevision, setComparisonRevision] = useState(0);
  const [comparisonAttempt, setComparisonAttempt] = useState(0);
  const requestRefreshRef = useRef(false);
  const comparisonRefreshRef = useRef(false);
  const gatewayVersionRef = useRef<number | undefined>(undefined);
  const previousRequestPeriodRef = useRef<HistoryInput["period"] | undefined>(undefined);
  const [paneWidth, setPaneWidth] = useState<number>();
  const [menu, setMenu] = useState<"period" | "pages">();
  const [trendStates, setTrendStates] = useState<Record<string, TrendViewState>>({});

  const sizeOpen = menu === "pages";
  const setSizeOpen = useCallback((open: boolean) => setMenu(open ? "pages" : undefined), []);
  const period = view === "compare" ? comparisonPeriod : requestPeriod;

  // Strictly isolate cached ready data by gateway epoch, period, source, route, and bucket.
  const filterKey = `${gatewayEpoch}:${requestPeriod}:${requestSource}:${route?.id ?? ""}:${route?.bucket ?? ""}`;
  const requestKey = `${filterKey}:${route?.snapshot ?? ""}:${offset}:${limit}:${requestRevision}`;
  const comparisonScopeKey = `${gatewayEpoch}:${comparisonPeriod}`;
  const comparisonRequestKey = `${comparisonScopeKey}:${comparisonAttempt}`;

  const historyQuery = useScopedRpcQuery<HistoryOutput>({
    enabled: view === "requests",
    requestKey,
    scopeKey: filterKey,
    fetch: () => {
      const isManualRefresh = requestRefreshRef.current;
      requestRefreshRef.current = false;
      return readHistory({
        period: requestPeriod,
        ...(route ? {} : { source: requestSource }),
        offset,
        limit,
        route: route?.id,
        bucket: route?.bucket,
        snapshot: route?.snapshot,
        refresh: isManualRefresh,
      });
    },
    fallback: { state: "unavailable" },
    isReady: (response) => response.state === "ready",
    onBeforeSettle: (response) => {
      if (response.state !== "ready") return true;
      const lastOffset = Math.floor(Math.max(0, response.total - 1) / limit) * limit;
      if (offset > lastOffset) {
        setOffset(lastOffset);
        return false;
      }
      return true;
    },
  });

  const comparisonQuery = useScopedRpcQuery<ComparisonOutput>({
    enabled: view === "compare",
    requestKey: comparisonRequestKey,
    scopeKey: comparisonScopeKey,
    fetch: () => {
      const isManualRefresh = comparisonRefreshRef.current;
      comparisonRefreshRef.current = false;
      return readComparison({ period: comparisonPeriod, refresh: isManualRefresh });
    },
    fallback: { state: "unavailable" },
    isReady: (response) => response.state === "ready",
  });

  // Subscribe to host gateway version changes so saving settings on any client or
  // reconnecting after a change immediately discards stale data and reloads.
  useSubscription(watchGatewayVersion, emptySubscriptionInput, ({ version }) => {
    if (gatewayVersionRef.current === undefined) {
      gatewayVersionRef.current = version;
      return;
    }
    if (gatewayVersionRef.current === version) return;
    gatewayVersionRef.current = version;
    requestRefreshRef.current = true;
    comparisonRefreshRef.current = true;
    historyQuery.clear();
    comparisonQuery.clear();
    setRoute(undefined);
    setRequestSource("all");
    setModelId(undefined);
    setTrendStates({});
    previousRequestPeriodRef.current = undefined;
    setOffset(0);
    setMenu(undefined);
    setGatewayEpoch((epoch) => epoch + 1);
    setComparisonRevision((prev) => prev + 1);
  });

  const updateTrendState = useCallback((scopeKey: string, patch: Partial<TrendViewState>) => {
    setTrendStates((prev) => ({
      ...prev,
      [scopeKey]: { ...(prev[scopeKey] ?? defaultTrendViewState), ...patch },
    }));
  }, []);

  const refresh = useCallback(() => {
    setMenu(undefined);
    if (view === "compare") {
      comparisonRefreshRef.current = true;
      setComparisonRevision((previous) => previous + 1);
      setComparisonAttempt((previous) => previous + 1);
    } else {
      requestRefreshRef.current = true;
      setOffset(0);
      // Clear any pinned comparison snapshot on drilldown refresh so the server scans fresh records.
      setRoute((current) => current?.snapshot ? {
        id: current.id,
        provider: current.provider,
        model: current.model,
        bucket: current.bucket,
        timeLabel: current.timeLabel,
      } : current);
      setRequestRevision((previous) => previous + 1);
    }
  }, [view]);

  const go = useCallback((page: number) => { setOffset((page - 1) * limit); setMenu(undefined); }, [limit]);
  const changeSize = useCallback((size: HistoryPageSize) => { setLimit(size); setOffset(0); setMenu(undefined); }, []);
  const selectSource = useCallback((clicked: HistorySource) => {
    const next = nextHistorySource(requestSource, clicked);
    setMenu(undefined);
    if (next === requestSource) return;
    setRequestSource(next);
    setOffset(0);
  }, [requestSource]);
  const changePeriod = useCallback((value: HistoryInput["period"]) => {
    if (view === "compare") {
      setComparisonPeriod(value);
    } else {
      if (value !== requestPeriod && route && (route.bucket !== undefined || route.snapshot !== undefined)) {
        setRoute({ id: route.id, provider: route.provider, model: route.model });
      }
      setRequestPeriod(value);
      setOffset(0);
    }
    setMenu(undefined);
  }, [view, requestPeriod, route]);

  const showRequests = useCallback((filter: RouteFilter) => {
    if (!route) previousRequestPeriodRef.current = requestPeriod;
    setRoute(filter);
    setRequestPeriod(comparisonPeriod);
    setOffset(0);
    setView("requests");
  }, [route, requestPeriod, comparisonPeriod]);

  const clearRouteFilter = useCallback(() => {
    setRoute(undefined);
    if (previousRequestPeriodRef.current) {
      setRequestPeriod(previousRequestPeriodRef.current);
      previousRequestPeriodRef.current = undefined;
    }
    setOffset(0);
  }, []);

  const openCompare = useCallback(() => {
    setMenu(undefined);
    setView("compare");
    // Always re-query on switching back to Compare so the server's 2-minute soft TTL can take effect.
    setComparisonAttempt((prev) => prev + 1);
  }, []);

  const refreshTrendFromExpired = useCallback(() => {
    setComparisonPeriod(requestPeriod);
    clearRouteFilter();
    setView("compare");
    comparisonRefreshRef.current = true;
    setComparisonRevision((prev) => prev + 1);
    setComparisonAttempt((prev) => prev + 1);
  }, [requestPeriod, clearRouteFilter]);

  const selectView = useCallback((nextView: "requests" | "compare") => {
    setMenu(undefined);
    if (nextView === view) return;
    if (nextView === "compare") openCompare();
    else setView("requests");
  }, [view, openCompare]);

  const openSession = useMemo(
    () => navigation ? (agentId: string) => navigation.openAgent({ agentId, serverId: host.id }) : undefined,
    [navigation, host.id],
  );

  const exactResponse = historyQuery.exact;
  const isFetchingRequests = historyQuery.isFetching;
  const isFetchingComparison = comparisonQuery.isFetching;
  const isFetching = view === "compare" ? isFetchingComparison : isFetchingRequests;

  const page = exactResponse?.state === "ready"
    ? exactResponse
    : exactResponse === undefined && historyQuery.scopedLastReady?.state === "ready"
      ? historyQuery.scopedLastReady
      : undefined;
  const displayedComparison = comparisonQuery.exact
    ?? (comparisonQuery.scopedLastReady?.state === "ready" ? comparisonQuery.scopedLastReady : undefined);
  const total = page ? page.total : 0;

  const colors = theme.colors;
  const compact = layout.compact || (paneWidth !== undefined && paneWidth < 820);
  const compactRows = layout.compact || (paneWidth !== undefined && paneWidth < 1140);
  const padding = compact ? 12 : 16;

  const filterGroup = {
    flexDirection: "row" as const, alignItems: "center" as const, padding: 2, gap: 3,
    minHeight: toolbarHeight,
    backgroundColor: colors.surface1, borderRadius: toolbarRadius, borderWidth: 1, borderColor: colors.border,
  };
  const periods = (
    <View style={filterGroup}>
      {historyPeriods.map((value) => (
        <Control key={value} label={t(value)} theme={theme} selected={period === value} segment
          onPress={() => changePeriod(value)} />
      ))}
    </View>
  );
  const reload = (
    <Control
      label={t("reload")}
      theme={theme}
      icon="RefreshCw"
      onPress={refresh}
      variant="refresh"
      busy={isFetching && Boolean(view === "compare" ? displayedComparison : page)}
      size={compact ? "compact" : undefined}
    />
  );
  const viewTabs = (
    <View accessibilityRole="tablist" style={compact
      ? { flexDirection: "row", gap: 2, backgroundColor: colors.surface1, borderRadius: footerRadius }
      : filterGroup}>
      {(["requests", "compare"] as const).map((value) => (
        <Control key={value} label={t(value)} theme={theme} selected={view === value} variant="viewTab"
          segment size={compact ? "compact" : undefined} onPress={() => selectView(value)} />
      ))}
    </View>
  );

  return (
    <View
      onLayout={({ nativeEvent }) => {
        const next = Math.round(nativeEvent.layout.width);
        setPaneWidth((prev) => prev === next ? prev : next);
      }}
      style={{
        flex: 1, width: "100%", maxWidth: 1256, alignSelf: "center",
        backgroundColor: colors.surface0, paddingHorizontal: padding, paddingBottom: compact ? 0 : padding,
      }}
    >
      {compact ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5, paddingVertical: compactControlInset }}>
          {viewTabs}<View style={{ flex: 1 }} />
          <Control label={t("periodFilter", { period: t(period) })} display={t(period)} icon="ChevronDown"
            theme={theme} variant="pageSize" size="compact" expanded={menu === "period"} onPress={() => setMenu("period")} />
          {reload}
        </View>
      ) : (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 7, paddingVertical: 6 }}>
          {viewTabs}<View style={{ flex: 1 }} />{periods}{reload}
        </View>
      )}
      {view === "compare" ? (
        <PerformanceComparison
          theme={theme}
          compact={compact}
          period={comparisonPeriod}
          gatewayEpoch={gatewayEpoch}
          refreshToken={comparisonRevision}
          selectedModel={modelId}
          selectModel={setModelId}
          formatters={formatters}
          trendStates={trendStates}
          updateTrendState={updateTrendState}
          data={displayedComparison}
          isFetching={isFetchingComparison}
          showRequests={showRequests}
          retry={refresh}
        />
      ) : (
        <HistoryRequestsView
          theme={theme}
          compact={compact}
          compactRows={compactRows}
          platform={layout.platform}
          formatters={formatters}
          requestSource={requestSource}
          selectSource={selectSource}
          route={route}
          page={page}
          exactResponse={exactResponse}
          isFetching={isFetchingRequests}
          total={total}
          offset={offset}
          limit={limit}
          filterKey={filterKey}
          usageMetric={usageMetric}
          setUsageMetric={setUsageMetric}
          usageExpanded={usageExpanded}
          setUsageExpanded={setUsageExpanded}
          sizeOpen={sizeOpen}
          setSizeOpen={setSizeOpen}
          changeSize={changeSize}
          go={go}
          openSession={openSession}
          backToCompare={openCompare}
          clearRouteFilter={clearRouteFilter}
          refresh={refresh}
          refreshTrendFromExpired={refreshTrendFromExpired}
        />
      )}
      {compact && menu === "period" ? (
        <Modal title={t("choosePeriod")} open
          onOpenChange={(open) => { if (!open) setMenu(undefined); }}>
          <Modal.Content>
            <View style={{ gap: 6 }}>
              {historyPeriods.map((value) => (
                <Control key={value} label={t(value)} theme={theme} selected={period === value} segment size="touch"
                  onPress={() => changePeriod(value)} />
              ))}
            </View>
          </Modal.Content>
        </Modal>
      ) : null}
    </View>
  );
}

function HistoryScreen(props: PluginScreenProps) {
  if (props.layout.platform !== "ios") {
    return <HistoryList key={props.host.id} {...props} />;
  }
  // The screen body reaches the window edge on iOS. Keep layout padding on
  // HistoryList so the native wrapper can apply the actual device insets.
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: props.theme.colors.surface0 }}>
      <HistoryList key={props.host.id} {...props} />
    </SafeAreaView>
  );
}

function HistorySidebar({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return <SidebarRow icon={magpieIcon} active={currentScreen?.screenId === screenId} onPress={() => openScreen({ screenId })} />;
}

export function contributeHistory(client: PluginClientContext) {
  const removeScreen = client.addScreen({ id: screenId, title: historyMessages.message("title"), Component: HistoryScreen });
  const removeSidebar = client.addSidebarHeaderItem({ id: screenId, title: historyMessages.message("sidebar"), Component: HistorySidebar });
  return () => { removeSidebar(); removeScreen(); };
}
