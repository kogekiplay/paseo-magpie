import { memo, useCallback, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { FlatList, Icon, Modal } from "@getpaseo/plugin/client/ui";
import type { ComparisonOutput, ComparisonProvider, HistoryInput } from "../shared/history.ts";
import { Control, toolbarRadius, touchControlHeight } from "./control.tsx";
import { isFocusVisible, type LocaleFormatters } from "./format.ts";
import {
  formatTiming, historyMessages, numericTextStyle, tableGutter,
  timingColor, timingThresholds, type HistoryTheme, type RouteFilter,
} from "./history-shared.ts";
import { PerformanceTrend, trendColors, type TrendSelection, type TrendViewState } from "./history-trend.tsx";

const comparisonMetrics = ["p50", "p90", "tpsP50"] as const;
const defaultTrendViewState: TrendViewState = { metric: "p90" };

const ProviderComparisonRow = memo(function ProviderComparisonRow({
  row, model, theme, providerColor, compact, last, formatters, onPress,
}: {
  row: ComparisonProvider; model: string; theme: HistoryTheme; providerColor: string; compact: boolean;
  last: boolean; formatters: LocaleFormatters; onPress: () => void;
}) {
  const { t } = useTranslation(historyMessages);
  const { colors } = theme;
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const formatTime = (ms: number | undefined) => formatTiming(ms, t("milliseconds"), t("seconds")).join(" ");
  const metrics = [
    { value: formatTime(row.ttft?.p50), count: row.ttft?.count, color: timingColor(colors, row.ttft?.p50, timingThresholds.ttft) },
    { value: formatTime(row.ttft?.p90), color: timingColor(colors, row.ttft?.p90, timingThresholds.ttft) },
    { value: row.speed ? formatters.count.format(Math.round(row.speed.p50)) : "—", count: row.speed?.count,
      color: row.speed ? colors.foreground : colors.foregroundMuted },
  ];
  const hint = metrics.map(({ value, count }, i) =>
    `${t(comparisonMetrics[i])} ${value}${count ? `, ${t("samples", { size: formatters.count.format(count) })}` : ""}`).join(". ");
  const meta = { color: colors.foregroundMuted, fontSize: 12 };
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={t("viewRoute", { provider: row.name, model })}
      accessibilityHint={`${t("total", { total: formatters.count.format(row.requests) })}. ${hint}`}
      onPress={onPress}
      onFocus={(event) => setFocused(isFocusVisible(event))}
      onBlur={() => setFocused(false)}
      onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)}
      style={({ pressed }) => ({
        flexDirection: compact ? "column" : "row", gap: compact ? 10 : 14,
        paddingHorizontal: tableGutter, paddingVertical: compact ? 13 : 14,
        borderWidth: 1, borderColor: focused ? colors.accent : "transparent",
        borderBottomColor: focused ? colors.accent : last ? "transparent" : colors.border,
        backgroundColor: pressed || hovered ? colors.surface1 : colors.surface0,
      })}>
      <View style={{ flex: compact ? undefined : 1.4, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 }}>
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text numberOfLines={2} style={{ color: providerColor, fontSize: 14, fontWeight: "600" }}>{row.name}</Text>
          <Text style={[numericTextStyle, meta]}>{t("total", { total: formatters.count.format(row.requests) })}</Text>
        </View>
        {compact ? <Icon icon="ChevronRight" color={colors.accent} size={16} /> : null}
      </View>
      <View style={{ flex: compact ? undefined : 3, flexDirection: "row", alignItems: "flex-start", gap: 10 }}>
        {metrics.map(({ value, count, color }, i) => (
          <View key={comparisonMetrics[i]} style={{ flex: 1, minWidth: 0, gap: 2 }}>
            {compact ? <Text style={meta}>{t(comparisonMetrics[i])}</Text> : null}
            <Text style={[numericTextStyle, { color, fontSize: compact ? 16 : 17, fontWeight: "600" }]}>{value}</Text>
            {count ? <Text style={[numericTextStyle, meta]}>{t("samples", { size: formatters.count.format(count) })}</Text> : null}
          </View>
        ))}
      </View>
      {!compact ? <View style={{ justifyContent: "center" }}><Icon icon="ChevronRight" color={colors.accent} size={16} /></View> : null}
    </Pressable>
  );
});

function CompactModelPicker({ model, theme, expanded, onPress }: {
  model: string; theme: HistoryTheme; expanded: boolean; onPress: () => void;
}) {
  const { t } = useTranslation(historyMessages);
  const { colors } = theme;
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={t("selectModel", { model })}
      aria-expanded={expanded} onPress={onPress}
      onFocus={(event) => setFocused(isFocusVisible(event))}
      onBlur={() => setFocused(false)}
      onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)}
      style={({ pressed }) => ({
        minHeight: touchControlHeight, paddingHorizontal: tableGutter,
        flexDirection: "row", alignItems: "center", gap: 8,
        borderWidth: 1, borderColor: focused ? colors.accent : "transparent",
        borderBottomColor: focused ? colors.accent : colors.border,
        backgroundColor: pressed || hovered || expanded ? colors.surface2 : colors.surface1,
      })}>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{t("model")}</Text>
      <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 13, fontWeight: "600", flex: 1, minWidth: 0, textAlign: "right" }}>
        {model}
      </Text>
      <View pointerEvents="none" aria-hidden>
        <Icon icon="ChevronDown" color={colors.foregroundMuted} size={14} />
      </View>
    </Pressable>
  );
}

export function PerformanceComparison({
  theme, compact, data, isFetching, period, gatewayEpoch, refreshToken, selectedModel, selectModel,
  formatters, trendStates, updateTrendState, showRequests, retry,
}: {
  theme: HistoryTheme;
  compact: boolean;
  data: ComparisonOutput | undefined;
  isFetching: boolean;
  period: HistoryInput["period"];
  gatewayEpoch: number;
  refreshToken: number;
  selectedModel: string | undefined;
  selectModel: (id: string) => void;
  formatters: LocaleFormatters;
  trendStates: Record<string, TrendViewState>;
  updateTrendState: (scopeKey: string, patch: Partial<TrendViewState>) => void;
  showRequests: (route: RouteFilter) => void;
  retry: () => void;
}) {
  const { t } = useTranslation(historyMessages);
  const { colors } = theme;
  const [choosing, setChoosing] = useState(false);
  const ready = data?.state === "ready" ? data : undefined;
  const models = ready?.models ?? [];
  const model = models.find(({ id }) => id === selectedModel) ?? models[0];
  const caption = { color: colors.foregroundMuted, fontSize: 12 };

  const providerColors = useMemo(
    () => model ? trendColors(colors.surface0, model.providers) : new Map<string, string>(),
    [colors.surface0, model],
  );
  const trendScopeKey = model ? `${period}:${model.id}` : "";
  const trendViewState = trendScopeKey ? (trendStates[trendScopeKey] ?? defaultTrendViewState) : defaultTrendViewState;
  const handleTrendViewStateChange = useCallback((patch: Partial<TrendViewState>) => {
    if (trendScopeKey) updateTrendState(trendScopeKey, patch);
  }, [trendScopeKey, updateTrendState]);
  const handleTrendShowRequests = useCallback((selection: TrendSelection) => {
    if (model) showRequests({ ...selection, model: model.name });
  }, [model, showRequests]);

  const listHeader = useMemo(() => {
    if (!model) return null;
    return (
      <>
        {compact ? <CompactModelPicker model={model.name} theme={theme} expanded={choosing} onPress={() => setChoosing(true)} /> : null}
        <PerformanceTrend
          theme={theme}
          compact={compact}
          model={model.id}
          period={period}
          snapshot={ready?.snapshot}
          gatewayEpoch={gatewayEpoch}
          refreshToken={refreshToken}
          providerColors={providerColors}
          viewState={trendViewState}
          onViewStateChange={handleTrendViewStateChange}
          onRefresh={retry}
          showRequests={handleTrendShowRequests}
        />
        {!compact ? (
          <View style={{
            flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: tableGutter + 1,
            paddingVertical: 10, backgroundColor: colors.surface1, borderBottomWidth: 1, borderBottomColor: colors.border,
          }}>
            <Text style={[caption, { flex: 1.4 }]}>{t("supplier")}</Text>
            <View style={{ flex: 3, flexDirection: "row", gap: 10 }}>
              {comparisonMetrics.map((key) => <Text key={key} style={[caption, { flex: 1 }]}>{t(key)}</Text>)}
            </View>
            <View style={{ width: 16 }} />
          </View>
        ) : null}
      </>
    );
  }, [
    model, compact, theme, choosing, period, ready?.snapshot, gatewayEpoch, refreshToken, providerColors,
    trendViewState, handleTrendViewStateChange, retry, handleTrendShowRequests, colors.surface1, colors.border, t,
  ]);

  const renderProvider = useCallback(({ item, index }: { item: ComparisonProvider; index: number }) => {
    if (!model) return null;
    return (
      <ProviderComparisonRow
        row={item}
        model={model.name}
        theme={theme}
        compact={compact}
        formatters={formatters}
        providerColor={providerColors.get(item.id) ?? colors.foreground}
        last={index === model.providers.length - 1}
        onPress={() => showRequests({
          id: item.id,
          provider: item.name,
          model: model.name,
          snapshot: ready?.snapshot,
        })}
      />
    );
  }, [model, theme, compact, formatters, providerColors, colors.foreground, showRequests, ready?.snapshot]);

  if (!model) {
    return (
      <View style={{ alignItems: "center", gap: 8, paddingHorizontal: tableGutter, paddingVertical: 28 }}>
        {data ? (
          <>
            <Text style={{ color: colors.foregroundMuted, textAlign: "center" }}>
              {t(data.state === "ready" ? "noModels" : data.state === "unavailable" ? "comparisonUnavailable" : data.state)}
            </Text>
            {data.state !== "ready" ? <Control label={t("retry")} theme={theme} onPress={retry} /> : null}
          </>
        ) : (
          <>
            <ActivityIndicator color={colors.foregroundMuted} />
            <Text accessibilityLiveRegion="polite" style={caption}>{t("comparing")}</Text>
          </>
        )}
      </View>
    );
  }

  return (
    <View style={{ flex: 1, minHeight: 0, width: "100%", maxWidth: 860, alignSelf: "center", gap: 8 }}>
      {!compact ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 2 }}>
          <Text style={caption}>{t("model")}</Text>
          <View style={{ flexShrink: 1, minWidth: 0 }}>
            <Control label={t("selectModel", { model: model.name })} display={model.name} icon="ChevronDown" theme={theme}
              variant="pageSize" expanded={choosing} onPress={() => setChoosing(true)} />
          </View>
        </View>
      ) : null}
      {ready?.limitedTo ? <Text style={caption}>{t("limited", { size: formatters.count.format(ready.limitedTo) })}</Text> : null}
      <View style={{
        flexShrink: 1, minHeight: 0, borderWidth: 1, borderRadius: toolbarRadius,
        borderColor: colors.border, overflow: "hidden", opacity: isFetching ? 0.68 : 1,
      }}>
        <FlatList
          data={model.providers}
          keyExtractor={(item) => item.id}
          style={{ flexGrow: 0 }}
          ListHeaderComponent={listHeader}
          renderItem={renderProvider}
        />
      </View>
      {choosing ? (
        <Modal title={t("chooseModel")} open onOpenChange={setChoosing}>
          <Modal.Content scrollable={false}>
            <FlatList
              data={models}
              keyExtractor={(item) => item.id}
              style={{ maxHeight: 340 }}
              contentContainerStyle={{ gap: 6 }}
              renderItem={({ item }) => (
                <Control label={item.name} theme={theme} segment selected={model.id === item.id}
                  size="touch" onPress={() => { selectModel(item.id); setChoosing(false); }} />
              )}
            />
          </Modal.Content>
        </Modal>
      ) : null}
    </View>
  );
}
