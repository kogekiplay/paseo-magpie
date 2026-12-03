import { Fragment, memo, useCallback, useMemo, useRef, useState } from "react";
import { ActivityIndicator, PanResponder, Pressable, Text, View, type TextStyle } from "react-native";
import { defineTranslations, useRpc, useTranslation, type PluginScreenProps } from "@getpaseo/plugin/client";
import { FlatList, Icon, Modal } from "@getpaseo/plugin/client/ui";
import { getTrend, type HistoryInput, type TrendOutput } from "../shared/history.ts";
import { clamp, scrubIndexFromGesture, scrubOriginX, shouldClaimScrub } from "./chart-scrub.ts";
import { Control } from "./control.tsx";
import { createSafeDateTimeFormat, getFormatters, isFocusVisible } from "./format.ts";
import { trendColors } from "./trend-colors.ts";
import { useScopedRpcQuery } from "./use-rpc-query.ts";

export { trendColors };

const messages = defineTranslations({ resources: {
  en: {
    title: "Performance trend", p90: "First token P90", tpsP50: "Median TPS", seconds: "s", tokens: "tok/s",
    provider: "Provider", choose: "Choose provider", loading: "Loading trend…", unavailable: "Could not load the trend.",
    expired: "The comparison has changed. Refresh to load the latest trend.", refreshTrend: "Refresh trend",
    all: "All", allProviders: "All providers",
    empty: "No samples for this metric.", samples: "{{count}} samples", requests: "{{count}} requests",
    explore: "View samples for {{time}}", open: "View {{provider}} requests for {{time}}",
    highlight: "Highlight {{provider}}", single: "1 interval", noSamples: "No samples",
    prevInterval: "Previous interval", nextInterval: "Next interval", clearInterval: "Close interval details",
  },
  "zh-CN": {
    title: "性能趋势", p90: "首字 P90", tpsP50: "TPS 中位数", seconds: "秒", tokens: "token/秒",
    provider: "供应商", choose: "选择供应商", loading: "正在读取趋势…", unavailable: "无法读取性能趋势。",
    expired: "对比数据已更新，刷新后可查看最新趋势。", refreshTrend: "刷新趋势",
    all: "全部", allProviders: "全部供应商",
    empty: "当前指标没有样本。", samples: "{{count}} 个样本", requests: "{{count}} 条请求",
    explore: "查看 {{time}} 的样本", open: "查看 {{provider}} 在 {{time}} 的请求",
    highlight: "突出显示 {{provider}}", single: "1 个时段", noSamples: "无样本",
    prevInterval: "上一个时段", nextInterval: "下一个时段", clearInterval: "关闭时段详情",
  },
} });

const metrics = ["p90", "tpsP50"] as const;
const numeric: TextStyle = { fontVariant: ["tabular-nums"] };
export type TrendMetric = (typeof metrics)[number];
export interface TrendViewState {
  metric: TrendMetric;
  providerId?: string;
  spotlight?: string;
  selected?: number;
}
type Theme = PluginScreenProps["theme"];
type Ready = Extract<TrendOutput, { state: "ready" }>;
type Provider = Omit<Ready["providers"][number], "points"> & {
  color: string;
  sampleBuckets: number;
  points: Map<number, Ready["providers"][number]["points"][number]>;
};
export type TrendSelection = { id: string; provider: string; bucket: number; timeLabel: string; snapshot: string };

const TrendLines = memo(function TrendLines({
  width, height, borderColor, providers, buckets, metric, divisor, step, ticks, spotlight, selected,
}: {
  width: number;
  height: number;
  borderColor: string;
  providers: readonly Provider[];
  buckets: Ready["buckets"];
  metric: TrendMetric;
  divisor: number;
  step: number;
  ticks: readonly number[];
  spotlight?: string;
  selected?: number;
}) {
  const slotWidth = buckets.length > 0 ? width / buckets.length : 0;
  const x = (index: number) => slotWidth * (index + 0.5);
  const y = (value: number) => height * (1 - value / divisor / (3 * step));
  return (
    <View pointerEvents="none" aria-hidden style={{ position: "absolute", inset: 0 }}>
      {ticks.map((i) => (
        <View key={i} style={{
          position: "absolute", left: 0, right: 0,
          top: height * (1 - i / 3), height: 1, backgroundColor: borderColor,
        }} />
      ))}
      {width > 0 && providers.map((provider) => (
        <View key={provider.id} style={{
          position: "absolute", inset: 0,
          opacity: spotlight && spotlight !== provider.id ? 0.2 : 1,
          zIndex: spotlight === provider.id ? 2 : provider.sampleBuckets === 1 ? 1 : 0,
        }}>
          {buckets.map((bucket, i) => {
            const value = provider.points.get(bucket.start)?.[metric]?.value;
            if (value === undefined) return null;
            const previous = buckets[i - 1];
            const lastValue = previous?.end === bucket.start ? provider.points.get(previous.start)?.[metric]?.value : undefined;
            const top = y(value);
            const left = x(i);
            const dx = slotWidth;
            const dy = lastValue === undefined ? 0 : top - y(lastValue);
            const distance = Math.hypot(dx, dy);
            const isolated = provider.sampleBuckets === 1;
            const radius = isolated ? 7 : bucket.start === selected || buckets.length <= 8 ? 4 : 2.5;
            return (
              <Fragment key={bucket.start}>
                {lastValue !== undefined ? (
                  <View style={{
                    position: "absolute",
                    width: distance, height: 2, left: left - (dx + distance) / 2, top: top - dy / 2 - 1,
                    backgroundColor: provider.color, transform: [{ rotate: `${Math.atan2(dy, dx)}rad` }],
                  }} />
                ) : null}
                <View style={{
                  position: "absolute", left: left - radius, top: top - radius,
                  width: radius * 2, height: radius * 2, borderRadius: radius,
                  borderWidth: isolated ? 2 : 0, borderColor: provider.color,
                  backgroundColor: isolated ? "transparent" : provider.color,
                }} />
              </Fragment>
            );
          })}
        </View>
      ))}
    </View>
  );
});

const TrendOverlay = memo(function TrendOverlay({
  width, height, lineColor, buckets, hints, selected, highlighted, onHighlightChange, onToggleSelect, onScrubSelect,
}: {
  width: number;
  height: number;
  lineColor: string;
  buckets: Ready["buckets"];
  hints: readonly { label: string; hint: string }[];
  selected?: number;
  highlighted?: number;
  onHighlightChange: (start: number | undefined) => void;
  onToggleSelect: (start: number) => void;
  onScrubSelect: (start: number) => void;
}) {
  const scrubState = useRef<{
    width: number;
    buckets: Ready["buckets"];
    onScrubSelect: (start: number) => void;
    originX?: number;
  }>({ width, buckets, onScrubSelect });
  scrubState.current.width = width;
  scrubState.current.buckets = buckets;
  scrubState.current.onScrubSelect = onScrubSelect;

  const panResponder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: (_, gesture) =>
      shouldClaimScrub(gesture.dx, gesture.dy, scrubState.current.width, scrubState.current.buckets.length),
    onPanResponderGrant: (event) => {
      if (scrubState.current.originX === undefined) {
        const w = scrubState.current.width;
        const rawX = event?.nativeEvent?.locationX;
        scrubState.current.originX = typeof rawX === "number" && Number.isFinite(rawX)
          ? clamp(rawX, 0, w)
          : w / 2;
      }
    },
    onPanResponderMove: (_, gesture) => {
      const { width: w, buckets: list, onScrubSelect: select, originX } = scrubState.current;
      if (w <= 0 || !list.length) return;
      const index = scrubIndexFromGesture(originX ?? w / 2, gesture.dx, list.length, w);
      if (index >= 0) select(list[index].start);
    },
    onPanResponderRelease: () => { scrubState.current.originX = undefined; },
    onPanResponderTerminate: () => { scrubState.current.originX = undefined; },
  }), []);

  return (
    <View style={{ flexDirection: "row", height }} {...panResponder.panHandlers}>
      {buckets.map((bucket, index) => {
        const active = bucket.start === selected;
        const meta = hints[index];
        return (
          <Pressable
            key={bucket.start}
            accessibilityRole="button"
            accessibilityLabel={meta?.label}
            accessibilityHint={meta?.hint}
            accessibilityState={{ selected: active }}
            onPressIn={(event) => {
              scrubState.current.originX = scrubOriginX(
                index,
                buckets.length,
                width,
                event?.nativeEvent?.locationX,
              );
            }}
            onFocus={() => onHighlightChange(bucket.start)}
            onBlur={() => onHighlightChange(undefined)}
            onHoverIn={() => onHighlightChange(bucket.start)}
            onHoverOut={() => onHighlightChange(undefined)}
            onPress={() => onToggleSelect(bucket.start)}
            style={{ flex: 1, alignItems: "center" }}
          >
            {active || highlighted === bucket.start ? (
              <View style={{
                width: 1, height,
                backgroundColor: lineColor, opacity: active ? 0.55 : 0.3,
              }} />
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
});

const ticks = [3, 2, 1, 0] as const;

const Chart = memo(function Chart({
  theme, compact, data, providers, metric, spotlight, selected, highlighted,
  onHighlightChange, onToggleSelect, onScrubSelect, tickLabel, intervalLabel, numberFormat,
}: {
  theme: Theme;
  compact: boolean;
  data: Ready;
  providers: readonly Provider[];
  metric: TrendMetric;
  spotlight?: string;
  selected?: number;
  highlighted?: number;
  onHighlightChange: (start: number | undefined) => void;
  onToggleSelect: (start: number) => void;
  onScrubSelect: (start: number) => void;
  tickLabel: (start: number) => string;
  intervalLabel: (bucket: Ready["buckets"][number]) => string;
  numberFormat: Intl.NumberFormat;
}) {
  const { t } = useTranslation(messages);
  const { colors } = theme;
  const [width, setWidth] = useState(0);
  const height = compact ? 106 : 144;
  const divisor = metric === "p90" ? 1000 : 1;
  const buckets = data.buckets;

  const scale = useMemo(() => {
    let max = 0;
    for (const provider of providers) {
      for (const point of provider.points.values()) max = Math.max(max, point[metric]?.value ?? 0);
    }
    if (!max) return null;
    const interval = max / divisor / 3;
    const power = 10 ** Math.floor(Math.log10(interval));
    const step = (interval <= power ? 1 : interval <= 2 * power ? 2 : interval <= 5 * power ? 5 : 10) * power;
    const tickLabels = ticks.map((i) => numberFormat.format(i * step));
    const maxChars = Math.max(...tickLabels.map((value) => value.length));
    const yAxisWidth = Math.max(44, maxChars * 7 + 8);
    const tickCount = Math.min(buckets.length, compact ? 3 : 7);
    const labelIndices = tickCount > 0
      ? Array.from({ length: tickCount }, (_, i) => tickCount === 1 ? 0 : Math.round(i * (buckets.length - 1) / (tickCount - 1)))
      : [];
    return { step, tickLabels, yAxisWidth, labelIndices };
  }, [providers, metric, divisor, numberFormat, buckets.length, compact]);

  const hints = useMemo(() => buckets.map((bucket) => {
    const values = providers.flatMap((provider) => {
      const point = provider.points.get(bucket.start)?.[metric];
      return point ? [`${provider.name}, ${numberFormat.format(point.value / divisor)}, ${t("samples", { count: point.count })}`] : [];
    });
    return {
      label: t("explore", { time: intervalLabel(bucket) }),
      hint: values.join(". "),
    };
  }), [buckets, providers, metric, divisor, numberFormat, intervalLabel, t]);

  if (!scale) return <Text style={{ color: colors.foregroundMuted, paddingVertical: 24 }}>{t("empty")}</Text>;

  const slotWidth = buckets.length > 0 ? width / buckets.length : 0;
  const x = (index: number) => slotWidth * (index + 0.5);
  const labelWidth = Math.min(compact ? 55 : 70, width / Math.max(scale.labelIndices.length, 1));
  const caption = { color: colors.foregroundMuted, fontSize: 11 };

  return (
    <View style={{ gap: 4 }}>
      <Text style={caption}>{t(metric === "p90" ? "seconds" : "tokens")}</Text>
      <View style={{ flexDirection: "row", gap: 7, paddingTop: 6 }}>
        <View style={{ width: scale.yAxisWidth, height }} aria-hidden>
          {scale.tickLabels.map((label, idx) => (
            <Text key={ticks[idx]} numberOfLines={1} style={[caption, numeric, {
              position: "absolute", right: 0, top: height * (1 - ticks[idx] / 3) - 7,
            }]}>
              {label}
            </Text>
          ))}
        </View>
        <View
          style={{ flex: 1, minWidth: 0 }}
          onLayout={({ nativeEvent }) => {
            const next = Math.round(nativeEvent.layout.width);
            setWidth((prev) => prev === next ? prev : next);
          }}
        >
          <View style={{ height }}>
            <TrendLines
              width={width}
              height={height}
              borderColor={colors.border}
              providers={providers}
              buckets={buckets}
              metric={metric}
              divisor={divisor}
              step={scale.step}
              ticks={ticks}
              spotlight={spotlight}
              selected={selected}
            />
            <TrendOverlay
              width={width}
              height={height}
              lineColor={colors.foregroundMuted}
              buckets={buckets}
              hints={hints}
              selected={selected}
              highlighted={highlighted}
              onHighlightChange={onHighlightChange}
              onToggleSelect={onToggleSelect}
              onScrubSelect={onScrubSelect}
            />
          </View>
          <View aria-hidden style={{ height: 22, marginTop: 8 }}>
            {width > 0 && scale.labelIndices.map((i) => (
              <Text key={i} numberOfLines={1} style={[caption, numeric, {
                position: "absolute", width: labelWidth, textAlign: "center",
                left: Math.max(0, Math.min(width - labelWidth, x(i) - labelWidth / 2)),
              }]}>
                {tickLabel(buckets[i].start)}
              </Text>
            ))}
          </View>
        </View>
      </View>
    </View>
  );
});

export function PerformanceTrend({
  theme, compact, model, period, snapshot, gatewayEpoch = 0, refreshToken = 0, providerColors,
  viewState, onViewStateChange, onRefresh, showRequests,
}: {
  theme: Theme;
  compact: boolean;
  model: string;
  period: HistoryInput["period"];
  snapshot?: string;
  gatewayEpoch?: number;
  refreshToken?: number;
  providerColors: ReadonlyMap<string, string>;
  viewState?: TrendViewState;
  onViewStateChange?: (patch: Partial<TrendViewState>) => void;
  onRefresh?: () => void;
  showRequests: (selection: TrendSelection) => void;
}) {
  const { t, locale } = useTranslation(messages);
  const readTrend = useRpc(getTrend);
  const formatters = useMemo(() => getFormatters(locale), [locale]);
  const [localState, setLocalState] = useState<TrendViewState>({ metric: "p90" });
  const state = viewState ?? localState;
  const updateViewState = useCallback((patch: Partial<TrendViewState>) => {
    if (onViewStateChange) onViewStateChange(patch);
    else setLocalState((prev) => ({ ...prev, ...patch }));
  }, [onViewStateChange]);

  const { metric, providerId, spotlight, selected } = state;
  const [choosing, setChoosing] = useState(false);
  const [highlighted, setHighlighted] = useState<number>();
  const [focusedId, setFocusedId] = useState<string>();
  const scopeKey = `${gatewayEpoch}:${period}:${model}`;
  const requestKey = `${scopeKey}:${snapshot ?? ""}:${refreshToken}`;

  const trendQuery = useScopedRpcQuery<TrendOutput>({
    enabled: true,
    requestKey,
    scopeKey,
    fetch: () => readTrend({ model, period, snapshot }),
    fallback: { state: "unavailable" },
    isReady: (output) => output.state === "ready",
  });

  const { colors } = theme;
  const isFetching = trendQuery.isFetching;
  const exactOutput = trendQuery.exact;
  const ready = exactOutput?.state === "ready"
    ? exactOutput
    : exactOutput === undefined && trendQuery.scopedLastReady?.state === "ready"
      ? trendQuery.scopedLastReady
      : undefined;
  const errorState = exactOutput && exactOutput.state !== "ready" ? exactOutput.state : undefined;

  const providers = useMemo<Provider[]>(() => (ready?.providers ?? []).map(({ points, ...provider }) => ({
    ...provider, color: providerColors.get(provider.id) ?? colors.accent,
    sampleBuckets: points.filter((point) => point[metric]).length,
    points: new Map(points.map((point) => [point.start, point])),
  })), [ready, providerColors, colors.accent, metric]);

  const active = compact ? providers.find(({ id }) => id === providerId) : undefined;
  const visible = useMemo(() => active ? [active] : providers, [active, providers]);
  const hourly = period === "today";
  const timeZone = ready?.timeZone;
  const day = useMemo(
    () => createSafeDateTimeFormat(locale, { month: "short", day: "numeric" }, timeZone),
    [locale, timeZone],
  );
  const clock = useMemo(
    () => createSafeDateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }, timeZone),
    [locale, timeZone],
  );
  const describe = useCallback((bucket: Ready["buckets"][number]) => hourly
    ? `${day.format(bucket.start)} ${clock.format(bucket.start)}–${clock.format(bucket.end)}` : day.format(bucket.start),
  [hourly, day, clock]);
  const tickLabel = useCallback((start: number) => hourly ? clock.format(start) : day.format(start), [hourly, clock, day]);

  const effectiveSelected = selected !== undefined && ready?.buckets.some((b) => b.start === selected) ? selected : undefined;
  const inspectedStart = effectiveSelected ?? (!compact ? highlighted : undefined);
  const selectedIndex = effectiveSelected !== undefined && ready
    ? ready.buckets.findIndex(({ start }) => start === effectiveSelected)
    : -1;
  const inspectedBucket = ready?.buckets.find(({ start }) => start === inspectedStart);
  const effectiveSpotlight = !compact && providers.some(({ id, sampleBuckets }) => id === spotlight && sampleBuckets)
    ? spotlight : undefined;

  const toggleSelect = useCallback((start: number) => {
    updateViewState({ selected: effectiveSelected === start ? undefined : start });
  }, [effectiveSelected, updateViewState]);

  const scrubSelect = useCallback((start: number) => {
    updateViewState({ selected: start });
  }, [updateViewState]);

  const caption = { color: colors.foregroundMuted, fontSize: 12 };
  const dot = (provider: Provider) => (
    <View aria-hidden style={{
      width: 8, height: 8, borderRadius: 4,
      borderWidth: 1.5, borderColor: provider.color,
      backgroundColor: provider.sampleBuckets === 1 ? "transparent" : provider.color,
    }} />
  );
  const chooseProvider = (id?: string) => {
    updateViewState({ providerId: id, selected: undefined });
    setChoosing(false);
  };
  const renderChoice = (provider?: Provider) => {
    const name = provider?.name ?? t("allProviders");
    const checked = provider?.id === active?.id;
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={name}
        accessibilityState={{ selected: checked }}
        onPress={() => chooseProvider(provider?.id)}
        style={({ pressed }) => ({
          minHeight: 44, paddingHorizontal: 8, flexDirection: "row", alignItems: "center", gap: 8,
          borderRadius: 6, backgroundColor: pressed || checked ? colors.surface2 : "transparent",
        })}
      >
        {provider ? dot(provider) : <Icon icon="Layers" size={14} color={colors.foregroundMuted} />}
        <Text style={{ flex: 1, color: provider?.color ?? colors.foreground }}>{name}</Text>
        {checked ? <Icon icon="Check" size={16} color={colors.accent} /> : null}
      </Pressable>
    );
  };

  return (
    <View style={{ borderBottomWidth: 1, borderBottomColor: colors.border, padding: compact ? 11 : 14, gap: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 }}>
          <Text accessibilityRole="header" style={{ flexShrink: 1, fontSize: 14, fontWeight: "600", color: colors.foreground }}>{t("title")}</Text>
          {isFetching && ready ? <ActivityIndicator size="small" color={colors.foregroundMuted} /> : null}
        </View>
        <View accessibilityRole="tablist" style={{
          flexDirection: "row", flexShrink: 1, padding: 2, gap: 2, borderRadius: 8,
          borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1,
        }}>
          {metrics.map((key) => {
            const focused = focusedId === `metric:${key}`;
            return (
              <Pressable
                key={key}
                accessibilityRole="tab"
                accessibilityLabel={t(key)}
                aria-selected={key === metric}
                hitSlop={{ top: 5, bottom: 5, left: 0, right: 0 }}
                onFocus={(event) => setFocusedId(isFocusVisible(event) ? `metric:${key}` : undefined)}
                onBlur={() => setFocusedId((prev) => prev === `metric:${key}` ? undefined : prev)}
                onPress={() => updateViewState({ metric: key })}
                style={({ pressed }) => ({
                  minHeight: 32, paddingHorizontal: compact ? 6 : 9, flexShrink: 1, justifyContent: "center", borderRadius: 6,
                  borderWidth: 1, borderColor: focused ? colors.accent : "transparent",
                  backgroundColor: key === metric ? colors.accent : pressed ? colors.surface2 : "transparent",
                })}
              >
                <Text numberOfLines={1} style={{
                  color: key === metric ? colors.accentForeground : colors.foregroundMuted,
                  fontWeight: key === metric ? "600" : "500", fontSize: 12,
                }}>{t(key)}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>
      {compact && providers.length > 1 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("choose")}
          accessibilityValue={{ text: active?.name ?? t("allProviders") }}
          aria-expanded={choosing}
          hitSlop={{ top: 4, bottom: 4, left: 0, right: 0 }}
          onFocus={(event) => setFocusedId(isFocusVisible(event) ? "provider-picker" : undefined)}
          onBlur={() => setFocusedId((prev) => prev === "provider-picker" ? undefined : prev)}
          onPress={() => setChoosing(true)}
          style={({ pressed }) => ({
            flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 8,
            minHeight: 36, borderRadius: 7, borderWidth: 1,
            borderColor: focusedId === "provider-picker" ? colors.accent : "transparent",
            backgroundColor: pressed || choosing ? colors.surface2 : colors.surface1,
          })}
        >
          <Text style={[caption, { flex: 1 }]}>{t("provider")}</Text>{active ? dot(active) : null}
          <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 12, fontWeight: "600", color: active?.color ?? colors.foreground }}>
            {active?.name ?? t("all")}
          </Text>
          {active && active.sampleBuckets <= 1 ? <Text style={caption}>{t(active.sampleBuckets ? "single" : "noSamples")}</Text> : null}
          <Icon icon="ChevronDown" size={13} color={colors.foregroundMuted} />
        </Pressable>
      ) : null}
      {errorState === "expired" ? (
        <View style={{ minHeight: 100, justifyContent: "center", alignItems: "center", gap: 8 }}>
          <Text accessibilityLiveRegion="polite" style={[caption, { textAlign: "center" }]}>{t("expired")}</Text>
          {onRefresh ? (
            <Control label={t("refreshTrend")} theme={theme} onPress={onRefresh} />
          ) : null}
        </View>
      ) : ready ? (
        <View style={{ opacity: isFetching ? 0.65 : 1 }}>
          <Chart
            theme={theme}
            compact={compact}
            data={ready}
            providers={visible}
            metric={metric}
            selected={effectiveSelected}
            highlighted={highlighted}
            spotlight={effectiveSpotlight}
            onHighlightChange={setHighlighted}
            onToggleSelect={toggleSelect}
            onScrubSelect={scrubSelect}
            tickLabel={tickLabel}
            intervalLabel={describe}
            numberFormat={formatters.decimal2}
          />
        </View>
      ) : (
        <View style={{ minHeight: 100, justifyContent: "center", alignItems: "center", gap: 6 }}>
          {!errorState ? <ActivityIndicator color={colors.foregroundMuted} /> : null}
          <Text accessibilityLiveRegion="polite" style={caption}>{t(errorState ? "unavailable" : "loading")}</Text>
        </View>
      )}
      {!active && visible.length > 0 && errorState !== "expired" ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
          {visible.map((provider) => {
            const isSpotlit = spotlight === provider.id && provider.sampleBuckets > 0;
            const focused = focusedId === `legend:${provider.id}`;
            const legend = (
              <>
                {dot(provider)}
                <Text numberOfLines={1} style={{ ...caption, color: provider.color, fontWeight: "600", flexShrink: 1 }}>{provider.name}</Text>
                {provider.sampleBuckets <= 1 ? <Text style={caption}>{t(provider.sampleBuckets ? "single" : "noSamples")}</Text> : null}
              </>
            );
            const style = {
              flexDirection: "row", alignItems: "center", gap: 6, minHeight: 28,
              paddingHorizontal: 7, borderRadius: 6, maxWidth: "100%",
            } as const;
            return compact || !provider.sampleBuckets ? (
              <View key={provider.id} style={style}>{legend}</View>
            ) : (
              <Pressable
                key={provider.id}
                accessibilityRole="button"
                accessibilityLabel={t("highlight", { provider: provider.name })}
                aria-pressed={isSpotlit}
                onFocus={(event) => setFocusedId(isFocusVisible(event) ? `legend:${provider.id}` : undefined)}
                onBlur={() => setFocusedId((prev) => prev === `legend:${provider.id}` ? undefined : prev)}
                onPress={() => updateViewState({ spotlight: isSpotlit ? undefined : provider.id })}
                style={({ pressed }) => ({
                  ...style, borderWidth: 1,
                  borderColor: focused ? colors.accent : isSpotlit ? provider.color : colors.border,
                  backgroundColor: isSpotlit || pressed ? colors.surface1 : colors.surface0,
                })}
              >
                {legend}
              </Pressable>
            );
          })}
        </View>
      ) : null}
      {inspectedBucket && ready && errorState !== "expired" ? (
        <View style={{ backgroundColor: colors.surface1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, marginVertical: 4 }}>
            <Text accessibilityLiveRegion="polite" style={[caption, numeric, { flex: 1 }]}>{describe(inspectedBucket)}</Text>
            {selectedIndex >= 0 ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Control
                  variant="step"
                  surface="surface0"
                  label={t("prevInterval")}
                  icon="ChevronLeft"
                  disabled={selectedIndex <= 0}
                  theme={theme}
                  onPress={() => updateViewState({ selected: ready.buckets[selectedIndex - 1]?.start })}
                />
                <Control
                  variant="step"
                  surface="surface0"
                  label={t("nextInterval")}
                  icon="ChevronRight"
                  disabled={selectedIndex >= ready.buckets.length - 1}
                  theme={theme}
                  onPress={() => updateViewState({ selected: ready.buckets[selectedIndex + 1]?.start })}
                />
                <Control
                  variant="step"
                  surface="surface0"
                  label={t("clearInterval")}
                  icon="X"
                  theme={theme}
                  onPress={() => updateViewState({ selected: undefined })}
                />
              </View>
            ) : null}
          </View>
          {visible.map((provider) => {
            const point = provider.points.get(inspectedBucket.start);
            if (!point) return null;
            const sample = point[metric];
            const unit = metric === "p90" ? t("seconds") : t("tokens");
            const value = sample ? `${formatters.decimal2.format(sample.value / (metric === "p90" ? 1000 : 1))} ${unit}` : "—";
            const focused = focusedId === `drill:${provider.id}`;
            return (
              <Pressable
                key={provider.id}
                accessibilityRole="button"
                accessibilityLabel={t("open", { provider: provider.name, time: describe(inspectedBucket) })}
                onFocus={(event) => setFocusedId(isFocusVisible(event) ? `drill:${provider.id}` : undefined)}
                onBlur={() => setFocusedId((prev) => prev === `drill:${provider.id}` ? undefined : prev)}
                onPress={() => showRequests({
                  id: provider.id, provider: provider.name, bucket: inspectedBucket.start,
                  timeLabel: describe(inspectedBucket), snapshot: ready.snapshot,
                })}
                style={({ pressed }) => ({
                  minHeight: 44, flexDirection: "row", alignItems: "center", gap: 6,
                  borderRadius: 6, borderWidth: 1, paddingHorizontal: 4,
                  borderColor: focused ? colors.accent : "transparent",
                  opacity: pressed ? 0.7 : 1,
                })}
              >
                {dot(provider)}
                <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: provider.color, fontSize: 13 }}>{provider.name}</Text>
                <View style={{ alignItems: "flex-end" }}>
                  <Text style={[numeric, { fontSize: 13, fontWeight: "600", color: colors.foreground }]}>{value}</Text>
                  <Text style={[numeric, caption]}>
                    {t("samples", { count: sample?.count ?? 0 })} · {t("requests", { count: point.requests })}
                  </Text>
                </View>
                <Icon icon="ChevronRight" size={14} color={colors.accent} />
              </Pressable>
            );
          })}
          {!visible.some((provider) => provider.points.has(inspectedBucket.start)) ? <Text style={caption}>{t("empty")}</Text> : null}
        </View>
      ) : null}
      {choosing ? (
        <Modal title={t("choose")} open onOpenChange={setChoosing}>
          <Modal.Content scrollable={false}>
            <FlatList
              data={providers}
              keyExtractor={(provider) => provider.id}
              style={{ maxHeight: 340 }}
              ListHeaderComponent={renderChoice()}
              renderItem={({ item }) => renderChoice(item)}
            />
          </Modal.Content>
        </Modal>
      ) : null}
    </View>
  );
}
