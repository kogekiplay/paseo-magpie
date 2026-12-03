import { memo, useMemo, useRef, useState } from "react";
import { PanResponder, Pressable, Text, View, type TextStyle } from "react-native";
import { defineTranslations, useTranslation, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { UsageOverviewData } from "../shared/history.ts";
import { clamp, scrubIndexFromGesture, scrubOriginX, shouldClaimScrub } from "./chart-scrub.ts";
import { Control } from "./control.tsx";
import { compactCount, getFormatters, isFocusVisible } from "./format.ts";

const messages = defineTranslations({ resources: {
  en: {
    costUsd: "Total cost", requests: "Requests", tokens: "Total tokens", cacheHit: "Cache hit rate",
    hour: "Hourly", day: "Daily", show: "Show usage trend", hide: "Hide usage trend",
    read: "Cache read", write: "Cache write", input: "New input", output: "Output",
    estimate: "Magpie estimate", unpriced: "{{size}} unpriced", noCache: "No cache measurements in this range.",
    interval: "{{time}}, {{metric}}: {{value}}",
    prevInterval: "Previous interval", nextInterval: "Next interval", clearInterval: "Clear selection",
  },
  "zh-CN": {
    costUsd: "总成本", requests: "总请求数", tokens: "Token 总量", cacheHit: "缓存命中率",
    hour: "按小时", day: "按天", show: "展开用量趋势", hide: "收起用量趋势",
    read: "缓存读取", write: "缓存写入", input: "新增输入", output: "输出",
    estimate: "Magpie 估算", unpriced: "{{size}} 条未计价", noCache: "这段时间没有缓存统计。",
    interval: "{{time}}，{{metric}} {{value}}",
    prevInterval: "上一个时段", nextInterval: "下一个时段", clearInterval: "清除选中",
  },
} });

const metrics = ["costUsd", "requests", "tokens", "cacheHit"] as const;
const compactMetricRows = [["costUsd", "requests"], ["tokens", "cacheHit"]] as const;
const tabular: TextStyle = { fontVariant: ["tabular-nums"] };
export type UsageMetric = (typeof metrics)[number];
type Theme = PluginScreenProps["theme"];

export const UsageOverview = memo(function UsageOverview({ data, theme, compact, metric, setMetric, expanded, setExpanded }: {
  data: UsageOverviewData; theme: Theme; compact: boolean; metric: UsageMetric;
  setMetric: (metric: UsageMetric) => void; expanded: boolean; setExpanded: (value: boolean) => void;
}) {
  const { t, locale } = useTranslation(messages);
  const { colors } = theme;
  const [selected, setSelected] = useState<string>();
  const [hovered, setHovered] = useState<string>();
  const [focusedKpi, setFocusedKpi] = useState<UsageMetric>();
  const [hoveredKpi, setHoveredKpi] = useState<UsageMetric>();
  const [toggleFocused, setToggleFocused] = useState(false);
  const [plotWidth, setPlotWidth] = useState(0);

  const { totals, bucket, series } = data;
  const canExpand = bucket !== undefined && series.length > 0;
  const caption = { color: colors.foregroundMuted, fontSize: 11 };
  const formatters = useMemo(() => getFormatters(locale), [locale]);
  const plotHeight = compact ? 85 : 118;
  const labelWidth = 56;

  const formatValue = useMemo(() => (key: UsageMetric, value: number | undefined, abbreviated = false) => {
    if (value === undefined) return "—";
    if (key === "costUsd") return formatters.usd.format(value);
    if (key === "cacheHit") return formatters.percent.format(value);
    return abbreviated ? compactCount(formatters, value) : formatters.count.format(value);
  }, [formatters]);

  const computed = useMemo(() => {
    // The ledger returns wall-clock buckets in the gateway's offset. Preserve
    // those clock labels when the client is viewing a remote gateway.
    const label = (time: string) => bucket === "hour"
      ? time.slice(11, 16)
      : formatters.utcShortDate.format(new Date(`${time.slice(0, 10)}T00:00:00Z`));
    const values = series.flatMap((point) => point[metric] === undefined ? [] : [point[metric]]);
    const max = Math.max(0, ...values);
    const low = metric === "cacheHit" && values.length
      ? Math.max(0, Math.min(0.9, Math.floor(Math.min(...values) * 20) / 20 - 0.05))
      : 0;
    const magnitude = max > 0 ? 10 ** Math.floor(Math.log10(max)) : 1;
    const high = metric === "cacheHit" ? 1 : Math.max(magnitude, Math.ceil(max / magnitude) * magnitude);
    const ticks = [high, (high + low) / 2, low];
    const tickLabels = ticks.map((tick) => metric === "cacheHit"
      ? formatters.percent.format(tick)
      : metric === "costUsd"
        ? `$${tick < 1 ? formatters.axisDecimals.format(tick) : compactCount(formatters, tick)}`
        : compactCount(formatters, tick));
    const tickCount = Math.min(series.length, compact ? 4 : Math.max(2, Math.floor(plotWidth / labelWidth)));
    const labelIndices = tickCount > 0
      ? Array.from({ length: tickCount }, (_, i) => tickCount === 1 ? 0 : Math.round(i * (series.length - 1) / (tickCount - 1)))
      : [];
    const metricLabel = t(metric);
    const points = series.map((point) => {
      const value = point[metric];
      const timeLabel = label(point.time);
      const valueText = formatValue(metric, value);
      const barHeight = value === undefined || value <= low
        ? 0
        : Math.max(3, plotHeight * (value - low) / (high - low));
      return {
        point,
        timeLabel,
        valueText,
        a11yLabel: t("interval", { time: timeLabel, metric: metricLabel, value: valueText }),
        barHeight,
      };
    });
    const byTime = new Map(points.map((entry) => [entry.point.time, entry]));
    return { values, ticks, tickLabels, labelIndices, points, byTime };
  }, [series, metric, bucket, compact, plotWidth, plotHeight, formatters, formatValue, t]);

  const scrubState = useRef<{ plotWidth: number; series: typeof series; originX?: number }>({
    plotWidth,
    series,
  });
  scrubState.current.plotWidth = plotWidth;
  scrubState.current.series = series;

  const panResponder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: (_, gesture) =>
      shouldClaimScrub(gesture.dx, gesture.dy, scrubState.current.plotWidth, scrubState.current.series.length),
    onPanResponderGrant: (event) => {
      if (scrubState.current.originX === undefined) {
        const w = scrubState.current.plotWidth;
        const rawX = event?.nativeEvent?.locationX;
        scrubState.current.originX = typeof rawX === "number" && Number.isFinite(rawX)
          ? clamp(rawX, 0, w)
          : w / 2;
      }
    },
    onPanResponderMove: (_, gesture) => {
      const { plotWidth: w, series: list, originX } = scrubState.current;
      if (w <= 0 || !list.length) return;
      const index = scrubIndexFromGesture(originX ?? w / 2, gesture.dx, list.length, w);
      if (index >= 0) setSelected(list[index].time);
    },
    onPanResponderRelease: () => { scrubState.current.originX = undefined; },
    onPanResponderTerminate: () => { scrubState.current.originX = undefined; },
  }), []);

  const effectiveSelected = selected && computed.byTime.has(selected) ? selected : undefined;
  const selectedIndex = effectiveSelected ? series.findIndex((p) => p.time === effectiveSelected) : -1;
  const activeEntry = computed.byTime.get(hovered ?? effectiveSelected ?? "");
  const active = activeEntry?.point;
  const graphLabel = `${t(metric)}${bucket ? ` · ${t(bucket)}` : ""}`;
  const overviewNote = metric === "costUsd"
    ? `${t("estimate")}${totals.unpriced ? ` · ${t("unpriced", { size: formatters.count.format(totals.unpriced) })}` : ""}`
    : undefined;

  const renderKpiCard = (key: UsageMetric, isLastCol: boolean, isBottomRow: boolean) => {
    const current = canExpand && key === metric;
    const isFocused = focusedKpi === key;
    const isHovered = hoveredKpi === key;
    const fullValue = formatValue(key, totals[key]);
    const value = formatValue(key, totals[key], key === "tokens" || (compact && key === "requests" && totals.requests >= 100_000));
    const content = (
      <>
        <Text numberOfLines={1} style={caption}>{t(key)}</Text>
        <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}
          style={[tabular, { color: current ? colors.accent : colors.foreground, fontSize: compact ? 18 : 24, fontWeight: "700" }]}>
          {value}
        </Text>
      </>
    );
    const baseStyle = {
      flex: 1, minWidth: 0, minHeight: compact ? 56 : 69, justifyContent: "center" as const, gap: 3,
      paddingHorizontal: compact ? 10 : 14,
      borderRightWidth: isLastCol ? 0 : 1,
      borderRightColor: colors.border,
      borderBottomWidth: isBottomRow ? (canExpand ? 2 : 0) : 1,
      borderBottomColor: current ? colors.accent : isBottomRow ? "transparent" : colors.border,
      borderTopWidth: isFocused ? 1 : 0,
      borderLeftWidth: isFocused ? 1 : 0,
      borderTopColor: colors.accent,
      borderLeftColor: colors.accent,
    };
    return canExpand ? (
      <Pressable
        key={key}
        accessibilityRole="tab"
        accessibilityLabel={t(key)}
        accessibilityValue={{ text: fullValue }}
        aria-selected={current}
        onFocus={(event) => setFocusedKpi(isFocusVisible(event) ? key : undefined)}
        onBlur={() => setFocusedKpi((prev) => prev === key ? undefined : prev)}
        onHoverIn={() => setHoveredKpi(key)}
        onHoverOut={() => setHoveredKpi((prev) => prev === key ? undefined : prev)}
        onPress={() => { setMetric(key); setExpanded(true); }}
        style={({ pressed }) => ({
          ...baseStyle,
          backgroundColor: pressed ? colors.surface2 : current ? colors.surface1 : isHovered ? colors.surface1 : colors.surface0,
        })}
      >
        {content}
      </Pressable>
    ) : (
      <View
        key={key}
        accessible
        accessibilityLabel={`${t(key)}, ${fullValue}`}
        style={{ ...baseStyle, backgroundColor: colors.surface0 }}
      >
        {content}
      </View>
    );
  };

  return (
    <View style={{ borderBottomWidth: 1, borderBottomColor: colors.border }}>
      {compact ? (
        <View accessibilityRole={canExpand ? "tablist" : undefined} style={{ backgroundColor: colors.surface0 }}>
          {compactMetricRows.map((row, rowIndex) => (
            <View key={rowIndex} style={{ flexDirection: "row" }}>
              {row.map((key, colIndex) => renderKpiCard(key, colIndex === row.length - 1, rowIndex === compactMetricRows.length - 1))}
            </View>
          ))}
        </View>
      ) : (
        <View accessibilityRole={canExpand ? "tablist" : undefined} style={{ flexDirection: "row", backgroundColor: colors.surface0 }}>
          {metrics.map((key, i) => renderKpiCard(key, i === metrics.length - 1, true))}
        </View>
      )}
      {canExpand ? (
        <View style={{
          paddingHorizontal: compact ? 10 : 14, paddingBottom: expanded ? 10 : 0,
          borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.surface0,
        }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t(expanded ? "hide" : "show")}
            aria-expanded={expanded}
            hitSlop={{ top: 5, bottom: 5, left: 0, right: 0 }}
            onFocus={(event) => setToggleFocused(isFocusVisible(event))}
            onBlur={() => setToggleFocused(false)}
            onPress={() => setExpanded(!expanded)}
            style={({ pressed }) => ({
              minHeight: 35, flexDirection: "row", alignItems: "center", gap: 7,
              borderRadius: 6, borderWidth: 1,
              borderColor: toggleFocused ? colors.accent : "transparent",
              opacity: pressed ? 0.7 : 1,
            })}
          >
            <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 12, fontWeight: "600", flex: 1 }}>{graphLabel}</Text>
            <Icon icon={expanded ? "ChevronUp" : "ChevronDown"} color={colors.foregroundMuted} size={15} />
          </Pressable>
          {expanded && computed.values.length > 0 ? (
            <>
              <View style={{ flexDirection: "row", gap: 5, paddingTop: 6, marginTop: 2 }}>
                <View aria-hidden style={{ width: compact ? 48 : 58, height: plotHeight }}>
                  {computed.tickLabels.map((tickLabel, i) => (
                    <Text key={i} numberOfLines={1} style={[caption, tabular,
                      { position: "absolute", right: 0, top: i * plotHeight / 2 - 6 }]}>
                      {tickLabel}
                    </Text>
                  ))}
                </View>
                <View
                  style={{ flex: 1, minWidth: 0 }}
                  onLayout={({ nativeEvent }) => {
                    const next = Math.round(nativeEvent.layout.width);
                    setPlotWidth((prev) => prev === next ? prev : next);
                  }}
                >
                  <View pointerEvents="none" aria-hidden style={{ position: "absolute", top: 0, left: 0, right: 0, height: plotHeight }}>
                    {computed.ticks.map((_, i) => (
                      <View key={i} style={{
                        position: "absolute", top: i * plotHeight / 2,
                        left: 0, right: 0, height: 1, backgroundColor: colors.border,
                      }} />
                    ))}
                  </View>
                  <View style={{ flexDirection: "row", height: plotHeight }} {...panResponder.panHandlers}>
                    {computed.points.map(({ point, a11yLabel, barHeight }, index) => {
                      const chosen = point.time === active?.time;
                      return (
                        <Pressable
                          key={point.time}
                          accessibilityRole="button"
                          accessibilityLabel={a11yLabel}
                          accessibilityState={{ selected: point.time === effectiveSelected }}
                          onPressIn={(event) => {
                            scrubState.current.originX = scrubOriginX(
                              index,
                              series.length,
                              plotWidth,
                              event?.nativeEvent?.locationX,
                            );
                          }}
                          onFocus={() => setHovered(point.time)}
                          onBlur={() => setHovered(undefined)}
                          onHoverIn={() => setHovered(point.time)}
                          onHoverOut={() => setHovered(undefined)}
                          onPress={() => setSelected((previous) => previous === point.time ? undefined : point.time)}
                          style={{ flex: 1, minWidth: 0 }}
                        >
                          <View pointerEvents="none" aria-hidden style={{
                            height: plotHeight, alignItems: "center", justifyContent: "flex-end",
                            backgroundColor: chosen ? colors.surface1 : "transparent",
                          }}>
                            {barHeight > 0 ? (
                              <View style={{
                                width: "65%", maxWidth: 34, height: barHeight, backgroundColor: colors.accent,
                                opacity: active && !chosen ? 0.58 : 1, borderTopLeftRadius: 3, borderTopRightRadius: 3,
                              }} />
                            ) : null}
                          </View>
                        </Pressable>
                      );
                    })}
                  </View>
                  <View pointerEvents="none" aria-hidden style={{ height: 18, marginTop: 6 }}>
                    {plotWidth > 0 && computed.labelIndices.map((i) => {
                      const center = plotWidth * (i + 0.5) / series.length;
                      const left = Math.max(0, Math.min(plotWidth - labelWidth, center - labelWidth / 2));
                      return (
                        <Text key={i} numberOfLines={1} style={[caption, tabular,
                          { position: "absolute", left, width: labelWidth, textAlign: "center" }]}>
                          {computed.points[i].timeLabel}
                        </Text>
                      );
                    })}
                  </View>
                </View>
              </View>
              <View style={{ minHeight: 32, paddingTop: 7, flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                {activeEntry ? (
                  <Text accessibilityLiveRegion="polite" style={[tabular, { color: colors.foreground, fontSize: 12, fontWeight: "600" }]}>
                    {activeEntry.timeLabel} · {activeEntry.valueText}
                  </Text>
                ) : null}
                {selectedIndex >= 0 ? (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Control
                      variant="step"
                      label={t("prevInterval")}
                      icon="ChevronLeft"
                      disabled={selectedIndex <= 0}
                      theme={theme}
                      onPress={() => setSelected(series[selectedIndex - 1]?.time)}
                    />
                    <Control
                      variant="step"
                      label={t("nextInterval")}
                      icon="ChevronRight"
                      disabled={selectedIndex >= series.length - 1}
                      theme={theme}
                      onPress={() => setSelected(series[selectedIndex + 1]?.time)}
                    />
                    <Control
                      variant="step"
                      label={t("clearInterval")}
                      icon="X"
                      theme={theme}
                      onPress={() => setSelected(undefined)}
                    />
                  </View>
                ) : null}
                {overviewNote ? <Text style={caption}>{overviewNote}</Text> : null}
                {metric === "tokens" ? ([
                  ["input", (active ?? totals).input], ["output", (active ?? totals).output],
                  ["read", (active ?? totals).cacheRead], ["write", (active ?? totals).cacheWrite],
                ] as const).map(([key, value]) => (
                  <Text key={key} style={[caption, tabular]}>{t(key)} {compactCount(formatters, value)}</Text>
                )) : null}
              </View>
            </>
          ) : null}
          {expanded && computed.values.length === 0 ? <Text style={[caption, { paddingVertical: 5 }]}>{t("noCache")}</Text> : null}
        </View>
      ) : null}
    </View>
  );
});
