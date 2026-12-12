import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator, Pressable, SectionList, Text, View,
  type SectionList as SectionListRef, type ViewStyle,
} from "react-native";
import { useTranslation, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, Modal, TextInput } from "@getpaseo/plugin/client/ui";
import {
  historyPageSizes, type HistoryOutput, type HistoryPageSize, type HistoryRow,
  type HistorySource, type HistorySourceBreakdown,
} from "../shared/history.ts";
import {
  compactControlInset, Control, footerHeight, footerRadius, toolbarRadius, touchControlHeight,
} from "./control.tsx";
import { isFocusVisible, type LocaleFormatters } from "./format.ts";
import {
  emptyMessageKey, formatCacheHit, formatCompactAgentProvider, formatCost, formatTiming,
  historyMessages, numericTextStyle, resolveRowProvider, resolveRowStatus, sourceLabelKey,
  tableGutter, timingColor, timingThresholds, visibleHistorySources,
  type HistoryTheme, type RouteFilter,
} from "./history-shared.ts";
import { UsageOverview, type UsageMetric } from "./usage-overview.tsx";

const metricColumns = ["input", "output", "cache", "cost", "ttft", "duration", "speed"] as const;
type MetricColumn = (typeof metricColumns)[number];
const metricColumnSet = new Set<string>(metricColumns);
const tableColumns = ["time", "agent", "session", "requested", "provider", "model", ...metricColumns, "status"] as const;
type TableColumn = (typeof tableColumns)[number];

const columnSizes: Record<TableColumn, ViewStyle> = {
  time: { width: 68 }, agent: { width: 82 },
  session: { flex: 1.35 }, requested: { flex: 1.3 }, provider: { flex: 1.95 }, model: { flex: 1.2 },
  input: { width: 52 }, output: { width: 52 }, cache: { width: 75 }, cost: { width: 63 },
  ttft: { width: 66 }, duration: { width: 64 }, speed: { width: 83 }, status: { width: 66 },
};

function isMetric(column: TableColumn): column is MetricColumn {
  return metricColumnSet.has(column);
}

const columnStyles: Record<TableColumn, ViewStyle> = Object.fromEntries(
  tableColumns.map((column) => [
    column,
    { minWidth: 0, flexShrink: 0, ...columnSizes[column], alignItems: column === "status" || isMetric(column) ? "flex-end" : undefined },
  ]),
) as Record<TableColumn, ViewStyle>;

const tableRowStyle = { flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: tableGutter } as const;

interface KeyEventHost {
  addEventListener?: (type: string, listener: (event: { key?: string }) => void) => void;
  removeEventListener?: (type: string, listener: (event: { key?: string }) => void) => void;
}

const SourceFilterBar = memo(function SourceFilterBar({
  sources, selected, onSelect, theme, compact, formatters,
}: {
  sources: HistorySourceBreakdown;
  selected: HistorySource;
  onSelect: (source: HistorySource) => void;
  theme: HistoryTheme;
  compact: boolean;
  formatters: LocaleFormatters;
}) {
  const { t } = useTranslation(historyMessages);
  const { colors } = theme;
  const [focusedSource, setFocusedSource] = useState<HistorySource>();
  const [hoveredSource, setHoveredSource] = useState<HistorySource>();
  const visible = visibleHistorySources(sources, selected);

  if (visible.length === 0) return null;

  const renderCard = (source: HistorySource) => {
    const isSelected = source === selected;
    const isFocused = focusedSource === source;
    const isHovered = hoveredSource === source;
    const summary = sources[source];
    const label = t(sourceLabelKey(source));
    const requestsText = t("sourceRequests", { size: formatters.count.format(summary.requests) });
    const tokensText = t("sourceTokens", { tokens: formatters.tokenCompact.format(summary.tokens) });
    const valueText = t("sourceSummaryValue", { requests: requestsText, tokens: tokensText });

    return (
      <Pressable
        key={source}
        accessibilityRole="tab"
        accessibilityLabel={label}
        accessibilityValue={{ text: valueText }}
        aria-selected={isSelected}
        onFocus={(event) => setFocusedSource(isFocusVisible(event) ? source : undefined)}
        onBlur={() => setFocusedSource((prev) => prev === source ? undefined : prev)}
        onHoverIn={() => setHoveredSource(source)}
        onHoverOut={() => setHoveredSource((prev) => prev === source ? undefined : prev)}
        onPress={() => onSelect(source)}
        style={({ pressed }) => ({
          flex: 1,
          minWidth: 0,
          minHeight: compact ? 58 : 54,
          justifyContent: "center",
          gap: compact ? 3 : 4,
          paddingHorizontal: compact ? 8 : 12,
          paddingTop: compact ? 7 : 8,
          paddingBottom: compact ? 9 : 10,
          borderRadius: footerRadius,
          borderWidth: 1,
          borderColor: isFocused ? colors.accent : colors.border,
          backgroundColor: pressed ? colors.surface2 : isSelected || isHovered ? colors.surface1 : colors.surface0,
          overflow: "hidden",
        })}
      >
        <Text
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.78}
          style={{
            color: isSelected ? colors.accent : colors.foregroundMuted,
            fontSize: compact ? 11 : 12,
            fontWeight: isSelected ? "600" : "500",
          }}
        >
          {label}
        </Text>
        {compact ? (
          <View style={{ gap: 1, minWidth: 0 }}>
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.72}
              style={[numericTextStyle, {
                color: isSelected ? colors.accent : colors.foreground,
                fontSize: 13,
                fontWeight: "700",
              }]}
            >
              {requestsText}
            </Text>
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.72}
              style={[numericTextStyle, {
                color: colors.foregroundMuted,
                fontSize: 11,
                fontWeight: "500",
              }]}
            >
              {tokensText}
            </Text>
          </View>
        ) : (
          <View style={{ flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", columnGap: 8, rowGap: 2, minWidth: 0 }}>
            <Text
              numberOfLines={1}
              style={[numericTextStyle, {
                color: isSelected ? colors.accent : colors.foreground,
                fontSize: 14,
                fontWeight: "700",
              }]}
            >
              {requestsText}
            </Text>
            <Text
              numberOfLines={1}
              style={[numericTextStyle, {
                color: colors.foregroundMuted,
                fontSize: 12,
                fontWeight: "500",
              }]}
            >
              {tokensText}
            </Text>
          </View>
        )}
        {isSelected ? (
          <View
            pointerEvents="none"
            aria-hidden
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              bottom: 0,
              height: 2,
              backgroundColor: colors.accent,
            }}
          />
        ) : null}
      </Pressable>
    );
  };

  const rows: readonly (readonly HistorySource[])[] = compact && visible.length === 4
    ? [visible.slice(0, 2), visible.slice(2, 4)]
    : [visible];

  return (
    <View
      accessibilityRole="tablist"
      accessibilityLabel={t("sourceFilter")}
      style={{
        paddingHorizontal: compact ? 10 : 14,
        paddingVertical: compact ? 8 : 10,
        borderBottomWidth: 1,
        borderBottomColor: colors.border,
        backgroundColor: colors.surface0,
        borderTopLeftRadius: compact ? 0 : toolbarRadius - 1,
        borderTopRightRadius: compact ? 0 : toolbarRadius - 1,
        gap: compact ? 6 : 8,
      }}
    >
      {rows.map((row, rowIndex) => (
        <View key={rowIndex} style={{ flexDirection: "row", gap: compact ? 6 : 8 }}>
          {row.map(renderCard)}
        </View>
      ))}
    </View>
  );
});

const TableHeading = memo(function TableHeading({ theme }: { theme: HistoryTheme }) {
  const { t } = useTranslation(historyMessages);
  const label = { color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "500" as const };
  return (
    <View style={[tableRowStyle, {
      paddingVertical: 10, backgroundColor: theme.colors.surface1,
      borderTopLeftRadius: toolbarRadius - 1, borderTopRightRadius: toolbarRadius - 1,
      borderBottomWidth: 1, borderColor: theme.colors.border,
    }]}>
      {tableColumns.map((column) => {
        const rightAligned = column === "status" || isMetric(column);
        return (
          <View key={column} style={columnStyles[column]}>
            <Text style={[label, rightAligned && { textAlign: "right" }]} numberOfLines={2}>{t(column)}</Text>
          </View>
        );
      })}
    </View>
  );
});

function SourceSession({ session, theme, compact, openSession }: {
  session: HistoryRow["session"]; theme: HistoryTheme; compact: boolean; openSession?: (agentId: string) => void;
}) {
  const { t } = useTranslation(historyMessages);
  const { colors } = theme;
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const title = session ? session.title || t("untitled") : t("unmatched");
  const textStyle = { fontSize: compact ? 13 : 12, color: session && openSession ? colors.accent : session ? colors.foreground : colors.foregroundMuted };
  return (
    <View style={{ minWidth: 0 }}>
      {session && openSession ? (
        <Pressable accessibilityRole="link" accessibilityLabel={t("openSession", { title })}
          onPress={() => openSession(session.agentId)}
          onFocus={(event) => setFocused(isFocusVisible(event))}
          onBlur={() => setFocused(false)}
          onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)}
          hitSlop={{ top: 5, bottom: 5, left: 0, right: 0 }}
          style={({ pressed }) => ({
            minHeight: compact ? 44 : 32, alignItems: "center", flexDirection: "row", gap: 4, borderRadius: 5, borderWidth: 1,
            alignSelf: compact ? "stretch" : "flex-start", maxWidth: "100%", paddingRight: compact ? 0 : 5,
            borderColor: focused ? colors.accent : "transparent",
            backgroundColor: pressed || hovered ? colors.surface1 : "transparent",
          })}
        >
          <Text numberOfLines={2} style={[textStyle, { flexShrink: 1, minWidth: 0, textDecorationLine: hovered ? "underline" : "none" }]}>{title}</Text>
          <View aria-hidden style={{ flexShrink: 0 }}>
            <Icon icon="ArrowUpRight" size={11} color={colors.accent} />
          </View>
        </Pressable>
      ) : <Text numberOfLines={2} style={textStyle}>{title}</Text>}
    </View>
  );
}

const RequestRow = memo(function RequestRow({ row, theme, compact, formatters, openSession }: {
  row: HistoryRow; theme: HistoryTheme; compact: boolean; formatters: LocaleFormatters;
  openSession?: (agentId: string) => void;
}) {
  const { t } = useTranslation(historyMessages);
  const colors = theme.colors;
  const [expanded, setExpanded] = useState(false);
  const rowStatus = resolveRowStatus(row, colors, {
    succeeded: t("succeeded"),
    failed: t("failed"),
    canceled: t("canceled"),
  });
  const date = new Date(row.time);
  const isLocalTiming = row.source === "local";
  const formatTime = (ms: number | undefined) => formatTiming(ms, t("milliseconds"), t("seconds"), isLocalTiming);
  const formatTokens = (value: number | undefined) => value === undefined ? "—" : formatters.tokenCompact.format(value);
  const credits = row.credits === undefined ? undefined : `${formatters.count.format(row.credits)} ${t("credits")}`;
  const readCost = row.costUsd === undefined ? credits : formatCost(row.costUsd);
  const costLabel = row.costUsd === undefined ? credits : `${t("costHint")} ${row.costUsd}${credits ? `, ${credits}` : ""}`;
  const readings: Record<MetricColumn, { reading: string[]; color?: string; hint?: string }> = {
    input: { reading: [formatTokens(row.inputTokens)], hint: row.inputTokens === undefined ? undefined : formatters.count.format(row.inputTokens) },
    output: { reading: [formatTokens(row.outputTokens)], hint: row.outputTokens === undefined ? undefined : formatters.count.format(row.outputTokens) },
    cache: { reading: [row.cacheHit === undefined ? "—" : formatCacheHit(row.cacheHit)] },
    cost: { reading: [readCost ?? "—"], color: readCost ? colors.statusSuccess : undefined, hint: costLabel },
    ttft: { reading: formatTime(row.ttftMs), color: timingColor(colors, row.ttftMs, timingThresholds.ttft) },
    duration: { reading: formatTime(row.durationMs), color: timingColor(colors, row.durationMs, timingThresholds.duration) },
    speed: { reading: row.speed ? [`${row.speed.lowerBound ? "≥" : ""}${Math.round(row.speed.tps)}`, t("tokens")] : ["—"] },
  };
  const protocol = row.protocol;
  const protocolLabel = protocol
    ? `${protocol.client ? `${protocol.client} → ` : ""}${protocol.upstream}${protocol.websocket ? " WS" : ""}`
    : undefined;
  const sourceLabels = { localSession: t("localSession"), reportedBadge: t("reportedBadge") };
  const providerDisplay = resolveRowProvider(row, sourceLabels);
  const accessLabel = row.access ? t(row.access) : undefined;
  const hasProviderMeta = Boolean(providerDisplay.sourceBadge || accessLabel || protocolLabel);
  const provider = (
    <View style={{ gap: 2, minWidth: 0 }}>
      <Text selectable numberOfLines={1} style={{
        color: providerDisplay.mutedTitle ? colors.foregroundMuted : colors.foreground,
        fontSize: 13, fontWeight: "600",
      }}>
        {providerDisplay.title}
      </Text>
      {row.account ? <Text selectable numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 11 }}>{row.account}</Text> : null}
      {hasProviderMeta ? (
        <Text numberOfLines={2} style={{ color: colors.foregroundMuted, fontSize: 10 }}>
          {providerDisplay.sourceBadge ? <Text style={{ fontWeight: "600" }}>{providerDisplay.sourceBadge}</Text> : null}
          {providerDisplay.sourceBadge && (accessLabel || protocolLabel) ? "  " : null}
          {accessLabel ? <Text style={{ fontWeight: "600" }}>{accessLabel}</Text> : null}
          {accessLabel && protocolLabel ? "  " : null}
          {protocolLabel}
        </Text>
      ) : null}
    </View>
  );
  const statusText = (
    <Text aria-label={rowStatus.accessibilityLabel}
      numberOfLines={1}
      style={[numericTextStyle, { color: rowStatus.color, fontSize: 12, textAlign: "right" }]}>
      {rowStatus.text}
    </Text>
  );
  function metric(column: MetricColumn) {
    const { reading: [value, unit], color, hint } = readings[column];
    const performance = column === "ttft" || column === "duration" || column === "speed";
    const accessibilityLabel = value.startsWith("≥")
      ? `${t("metricHint")} ${value.slice(1)} ${unit ?? ""}`.trim()
      : value.startsWith("≈")
        ? t("estimatedTiming", { value: value.slice(1), unit: unit ?? "" }).trim()
        : hint;
    return (
      <View key={column} style={compact ? { flex: 1, minWidth: 0, gap: 2 } : { alignItems: "flex-end" }}>
        {compact ? <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>{t(column)}</Text> : null}
        <Text selectable accessibilityLabel={accessibilityLabel} numberOfLines={compact ? 2 : 1}
          style={[numericTextStyle, { color: color ?? (value === "—" ? colors.foregroundMuted : colors.foreground), fontSize: compact && performance ? 19 : 13, fontWeight: performance ? "600" : "500" }]}>
          {value}{unit ? <Text style={{ color: colors.foregroundMuted, fontSize: 10, fontWeight: "400" }}> {unit}</Text> : null}
        </Text>
        {column === "cost" && row.costUsd !== undefined && credits ? (
          <Text numberOfLines={1} style={[numericTextStyle, { color: colors.foregroundMuted, fontSize: 10 }]}>{credits}</Text>
        ) : null}
      </View>
    );
  }
  function modelName(model: string | undefined, served = false) {
    return <Text selectable numberOfLines={2} style={{
      color: model ? colors.foreground : colors.foregroundMuted, fontSize: 13, fontWeight: served ? "600" : "500",
    }}>{model || "—"}</Text>;
  }
  const source = <SourceSession session={row.session} theme={theme} compact={compact} openSession={openSession} />;

  if (!compact) {
    const cells = {
      time: <View style={{ gap: 2 }}>
        <Text style={[numericTextStyle, { color: colors.foreground, fontSize: 13 }]}>{formatters.clock.format(date)}</Text>
        <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>{formatters.shortDate.format(date)}</Text>
      </View>,
      agent: <Text selectable numberOfLines={2} style={{ color: colors.foreground, fontSize: 13, fontWeight: "500" }}>{row.agent || "—"}</Text>,
      session: source, requested: modelName(row.requestedModel), provider,
      model: modelName(row.model, true), status: statusText,
    };
    return (
      <View style={[tableRowStyle, { paddingVertical: 8, minHeight: 56, borderBottomWidth: 1, borderBottomColor: colors.border }]}>
        {tableColumns.map((column) => (
          <View key={column} style={columnStyles[column]}>
            {isMetric(column) ? metric(column) : cells[column]}
          </View>
        ))}
      </View>
    );
  }
  const meta = { color: colors.foregroundMuted, fontSize: 12 };
  const agentAndProvider = formatCompactAgentProvider(row, sourceLabels);
  return (
    <View style={{ paddingTop: 11, paddingBottom: 3, paddingHorizontal: tableGutter, gap: 5, borderBottomWidth: 1, borderBottomColor: colors.border }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 12 }}>
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text selectable numberOfLines={2} style={{ color: colors.foreground, fontSize: 15, fontWeight: "600" }}>
            {row.model || "—"}
          </Text>
          {agentAndProvider ? <Text selectable numberOfLines={1} style={meta}>{agentAndProvider}</Text> : null}
        </View>
        <View style={{ alignItems: "flex-end", gap: 2 }}>
          <Text style={[numericTextStyle, { color: colors.foreground, fontSize: 12 }]}>{formatters.clock.format(date)}</Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Text style={meta}>{formatters.shortDate.format(date)}</Text>{statusText}
          </View>
        </View>
      </View>
      <View style={{ flexDirection: "row", gap: 8, paddingTop: 5 }}>{metricColumns.slice(4).map(metric)}</View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View style={{ flex: 1, minWidth: 0 }}>{source}</View>
        <Control label={t(expanded ? "hideDetails" : "details")} display={t(expanded ? "hideDetails" : "details")}
          icon={expanded ? "ChevronUp" : "ChevronDown"} theme={theme} variant="disclosure" size="touch" expanded={expanded}
          onPress={() => setExpanded(!expanded)} />
      </View>
      {expanded ? (
        <View style={{ gap: 10, padding: 10, marginBottom: 7, borderRadius: 7, backgroundColor: colors.surface1 }}>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text style={meta}>{t("requested")}</Text>{modelName(row.requestedModel)}
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text style={meta}>{t("model")}</Text>{modelName(row.model, true)}
            </View>
          </View>
          <View style={{ gap: 2 }}>
            <Text style={meta}>{t("provider")}</Text>{provider}
          </View>
          <View style={{ flexDirection: "row", gap: 6 }}>{metricColumns.slice(0, 4).map(metric)}</View>
        </View>
      ) : null}
    </View>
  );
});

function pageNumbers(page: number, last: number) {
  const width = 3;
  const start = Math.max(2, Math.min(page - Math.floor(width / 2), last - width));
  const middle = Array.from({ length: Math.min(width, Math.max(last - 2, 0)) }, (_, i) => start + i);
  const pages = last > 1 ? [1, ...middle, last] : [1];
  return pages.flatMap((value, i) => value - (pages[i - 1] ?? 0) > 1
    ? [`gap-${value}`, value] : [value]);
}

function PageJump({ page, last, theme, compact, go }: {
  page: number; last: number; theme: HistoryTheme; compact?: boolean; go: (page: number) => void;
}) {
  const { t } = useTranslation(historyMessages);
  const [draft, setDraft] = useState(String(page));
  const [focused, setFocused] = useState(false);
  const { colors } = theme;

  useEffect(() => {
    setDraft(String(page));
  }, [page]);

  const submit = () => {
    const target = Math.min(last, Math.max(1, Number(draft) || page));
    setDraft(String(target));
    go(target);
  };
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: compact ? 3 : 7 }}>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{t("jumpLabel")}</Text>
      <TextInput
        accessibilityLabel={t("jumpTo")} value={draft} inputMode="numeric" returnKeyType="go"
        selectTextOnFocus maxLength={String(last).length + 1}
        onChangeText={(value) => setDraft(value.replace(/[^0-9]/g, ""))}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onSubmitEditing={submit}
        style={[numericTextStyle, {
          color: colors.foreground, width: Math.max(compact ? 44 : 48, String(last).length * 8 + 20),
          height: compact ? touchControlHeight : footerHeight,
          fontSize: 13, textAlign: "center", paddingVertical: 0, borderWidth: 1, borderRadius: footerRadius,
          borderColor: focused ? colors.accent : colors.border, backgroundColor: colors.surface0,
        }]}
      />
      {compact ? <Control label={t("jumpAction")} icon="ArrowRight" theme={theme} variant="pagination" size="touch" onPress={submit} />
        : t("pageUnit") ? <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{t("pageUnit")}</Text> : null}
    </View>
  );
}

function HistoryPagination({
  total, offset, limit, theme, compact, platform, formatters, sizeOpen, setSizeOpen, changeSize, go,
}: {
  total: number; offset: number; limit: HistoryPageSize; theme: HistoryTheme; compact: boolean;
  platform: PluginScreenProps["layout"]["platform"]; formatters: LocaleFormatters;
  sizeOpen: boolean; setSizeOpen: (open: boolean) => void; changeSize: (size: HistoryPageSize) => void; go: (page: number) => void;
}) {
  const { t } = useTranslation(historyMessages);
  const colors = theme.colors;
  const last = Math.ceil(total / limit);
  const current = Math.min(last, Math.floor(offset / limit) + 1);
  const label = { color: colors.foregroundMuted, fontSize: 12 };

  useEffect(() => {
    if (!sizeOpen || compact) return;
    const host = globalThis as unknown as KeyEventHost;
    if (typeof host.addEventListener !== "function" || typeof host.removeEventListener !== "function") return;
    const onKeyDown = (event: { key?: string }) => {
      if (event.key === "Escape") setSizeOpen(false);
    };
    host.addEventListener("keydown", onKeyDown);
    return () => host.removeEventListener?.("keydown", onKeyDown);
  }, [sizeOpen, compact, setSizeOpen]);

  const nav = (key: "first" | "previous" | "next" | "last", icon: string, target: number, disabled: boolean, size?: "touch" | "compact") => (
    <Control label={t(key)} icon={icon} theme={theme} variant="pagination" size={size}
      disabled={disabled} onPress={() => go(target)} />
  );
  const totalText = <Text accessibilityLiveRegion="polite" numberOfLines={1} style={[numericTextStyle, label]}>
    {t("total", { total: formatters.count.format(total) })}
  </Text>;
  if (compact) {
    return (
      <View style={{
        flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8,
        paddingHorizontal: tableGutter,
        paddingBottom: platform === "ios" ? 0 : 6,
        borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.surface0,
      }}>
        <View style={{ flexShrink: 1, minWidth: 0 }}>{totalText}</View>
        <View style={{ flexDirection: "row", alignItems: "center", paddingVertical: compactControlInset }}>
          {nav("previous", "ChevronLeft", current - 1, current === 1, "compact")}
          <Control label={t("pageOptions", { page: current, last })} display={t("pagePosition", { page: current, last })}
            icon="ChevronDown" theme={theme} variant="pageSize" size="compact" expanded={sizeOpen} onPress={() => setSizeOpen(true)} />
          {nav("next", "ChevronRight", current + 1, current === last, "compact")}
        </View>
        {sizeOpen ? (
          <Modal title={t("pagination")} open={sizeOpen} onOpenChange={setSizeOpen}>
            <Modal.Content>
              <View style={{ gap: 14 }}>
                <View style={{ gap: 6 }}>
                  <Text style={label}>{t("pageSize")}</Text>
                  <View style={{ flexDirection: "row", gap: 8 }}>
                    {historyPageSizes.map((size) => (
                      <Control key={size} label={t("pageSizeValue", { size })} display={String(size)}
                        theme={theme} variant="page" selected={limit === size} size="touch" onPress={() => changeSize(size)} />
                    ))}
                  </View>
                </View>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                  <PageJump page={current} last={last} theme={theme} compact go={go} />
                  <View style={{ flexDirection: "row" }}>
                    {nav("first", "ChevronsLeft", 1, current === 1, "touch")}
                    {nav("last", "ChevronsRight", last, current === last, "touch")}
                  </View>
                </View>
              </View>
            </Modal.Content>
          </Modal>
        ) : null}
      </View>
    );
  }
  return (
    <View style={{
      flexDirection: "row", flexWrap: "wrap", alignItems: "center",
      justifyContent: "space-between", columnGap: 12, rowGap: 6, paddingVertical: 8, paddingHorizontal: tableGutter,
      borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.surface1,
      borderBottomLeftRadius: toolbarRadius - 1, borderBottomRightRadius: toolbarRadius - 1, zIndex: 2,
    }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        {totalText}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, zIndex: 1 }}>
          <Text style={label}>{t("pageSize")}</Text>
          <View>
            <Control label={t("pageSizeValue", { size: limit })} display={String(limit)} icon="ChevronDown"
              theme={theme} variant="pageSize" expanded={sizeOpen} onPress={() => setSizeOpen(!sizeOpen)} />
            {sizeOpen ? (
              <View style={{
                position: "absolute", bottom: footerHeight + 5, left: 0, minWidth: "100%",
                borderWidth: 1, borderColor: colors.border, borderRadius: footerRadius, padding: 3,
                backgroundColor: colors.surface0, zIndex: 3,
              }}>
                {historyPageSizes.map((size) => (
                  <Control key={size} label={t("pageSizeValue", { size })} display={String(size)}
                    theme={theme} variant="page" selected={limit === size} onPress={() => changeSize(size)} />
                ))}
              </View>
            ) : null}
          </View>
        </View>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 3, alignSelf: "center" }}>
        {nav("first", "ChevronsLeft", 1, current === 1)}
        {nav("previous", "ChevronLeft", current - 1, current === 1)}
        {pageNumbers(current, last).map((page) => typeof page === "string"
          ? <Text key={page} style={[numericTextStyle, label, { width: 22, textAlign: "center" }]}>…</Text>
          : <Control key={page} label={t(page === current ? "currentPage" : "page", { page })} display={String(page)} selected={page === current}
              variant="page" theme={theme} onPress={() => go(page)} />)}
        {nav("next", "ChevronRight", current + 1, current === last)}
        {nav("last", "ChevronsRight", last, current === last)}
      </View>
      <PageJump page={current} last={last} theme={theme} go={go} />
    </View>
  );
}

export function HistoryRequestsView({
  theme, compact, compactRows, platform, formatters, requestSource, selectSource, route, page, exactResponse,
  isFetching, total, offset, limit, filterKey, usageMetric, setUsageMetric,
  usageExpanded, setUsageExpanded, sizeOpen, setSizeOpen, changeSize, go,
  openSession, backToCompare, clearRouteFilter, refresh, refreshTrendFromExpired,
}: {
  theme: HistoryTheme;
  compact: boolean;
  compactRows: boolean;
  platform: PluginScreenProps["layout"]["platform"];
  formatters: LocaleFormatters;
  requestSource: HistorySource;
  selectSource: (source: HistorySource) => void;
  route?: RouteFilter;
  page?: Extract<HistoryOutput, { state: "ready" }>;
  exactResponse?: HistoryOutput;
  isFetching: boolean;
  total: number;
  offset: number;
  limit: HistoryPageSize;
  filterKey: string;
  usageMetric: UsageMetric;
  setUsageMetric: (metric: UsageMetric) => void;
  usageExpanded: boolean;
  setUsageExpanded: (expanded: boolean) => void;
  sizeOpen: boolean;
  setSizeOpen: (open: boolean) => void;
  changeSize: (size: HistoryPageSize) => void;
  go: (page: number) => void;
  openSession?: (agentId: string) => void;
  backToCompare: () => void;
  clearRouteFilter: () => void;
  refresh: () => void;
  refreshTrendFromExpired: () => void;
}) {
  const { t } = useTranslation(historyMessages);
  const { colors } = theme;
  const sectionListRef = useRef<SectionListRef<HistoryRow>>(null);
  const lastScrollKeyRef = useRef<string>("");

  useEffect(() => {
    if (!page || exactResponse?.state !== "ready") return;
    const scrollKey = `${filterKey}:${offset}:${limit}`;
    if (lastScrollKeyRef.current && lastScrollKeyRef.current !== scrollKey && page.rows.length > 0) {
      sectionListRef.current?.scrollToLocation({ sectionIndex: 0, itemIndex: 0, viewOffset: 0, animated: false });
    }
    lastScrollKeyRef.current = scrollKey;
  }, [page, exactResponse, filterKey, offset, limit]);

  const sections = useMemo(
    () => (page?.rows.length ? [{ data: page.rows }] : []),
    [page?.rows],
  );
  const renderItem = useCallback(({ item }: { item: HistoryRow }) => (
    <RequestRow row={item} theme={theme} compact={compactRows} formatters={formatters} openSession={openSession} />
  ), [theme, compactRows, formatters, openSession]);
  const renderSectionHeader = useCallback(() => <TableHeading theme={theme} />, [theme]);
  const showSources = !route && visibleHistorySources(page?.sources, requestSource).length > 0;
  const showOverview = !route && Boolean(page?.overview);
  const listHeader = useMemo(() => (
    showSources || showOverview ? (
      <View>
        {showSources && page?.sources ? (
          <SourceFilterBar
            sources={page.sources}
            selected={requestSource}
            onSelect={selectSource}
            theme={theme}
            compact={compact}
            formatters={formatters}
          />
        ) : null}
        {showOverview && page?.overview ? (
          <UsageOverview
            data={page.overview}
            theme={theme}
            compact={compact}
            metric={usageMetric}
            setMetric={setUsageMetric}
            expanded={usageExpanded}
            setExpanded={setUsageExpanded}
          />
        ) : null}
      </View>
    ) : undefined
  ), [
    showSources, showOverview, page?.sources, page?.overview, requestSource, selectSource,
    theme, compact, formatters, usageMetric, setUsageMetric, usageExpanded, setUsageExpanded,
  ]);

  return (
    <>
      {route ? (
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6, marginBottom: 6 }}>
          <Control
            label={t("backToCompare")}
            display={t("backToCompare")}
            icon="ArrowLeft"
            iconPosition="left"
            theme={theme}
            variant="pageSize"
            size={compact ? "compact" : undefined}
            onPress={backToCompare}
          />
          <View style={{
            flexShrink: 1, maxWidth: "100%", flexDirection: "row", alignItems: "center", gap: 4,
            paddingLeft: 10, backgroundColor: colors.surface1, borderRadius: footerRadius,
          }}>
            <View style={{ flexShrink: 1, gap: 1, paddingVertical: 4 }}>
              {route.timeLabel ? <Text style={[numericTextStyle, { color: colors.foregroundMuted, fontSize: 11 }]}>{route.timeLabel}</Text> : null}
              <Text numberOfLines={1} style={{ fontSize: 12, color: colors.foreground }}>{route.provider} / {route.model}</Text>
            </View>
            <Control label={t("clearRoute")} theme={theme} variant="pagination" size={compact ? "compact" : undefined}
              icon="X" onPress={clearRouteFilter} />
          </View>
        </View>
      ) : null}
      <View style={{ flex: 1, minHeight: 0, borderWidth: compact ? 0 : 1, borderColor: colors.border, borderRadius: compact ? 0 : toolbarRadius }}>
        {page ? (
          <View style={{ flex: 1, minHeight: 0, opacity: isFetching ? 0.65 : 1 }}>
            <SectionList
              ref={sectionListRef}
              style={{ flex: 1, borderTopLeftRadius: compact ? 0 : toolbarRadius, borderTopRightRadius: compact ? 0 : toolbarRadius }}
              sections={sections}
              contentContainerStyle={compact ? { paddingBottom: 8 } : undefined}
              renderItem={renderItem}
              keyExtractor={(item, index) => `${item.time}:${index}`}
              ListHeaderComponent={listHeader}
              renderSectionHeader={!compactRows ? renderSectionHeader : undefined}
              stickySectionHeadersEnabled={!compactRows}
              onScrollToIndexFailed={() => {}}
              initialNumToRender={20}
              maxToRenderPerBatch={15}
              windowSize={7}
              ListEmptyComponent={<Text style={{ color: colors.foregroundMuted, padding: tableGutter }}>{t(emptyMessageKey(requestSource, Boolean(route)))}</Text>}
            />
          </View>
        ) : (
          <View style={{ flex: 1, alignItems: "center", paddingVertical: 28, gap: 8 }}>
            {exactResponse && exactResponse.state !== "ready" ? (
              <>
                <Text style={{ color: colors.foregroundMuted, textAlign: "center" }}>{t(exactResponse.state)}</Text>
                {exactResponse.state === "expired"
                  ? <Control label={t("refreshTrend")} theme={theme} onPress={refreshTrendFromExpired} />
                  : <Control label={t("retry")} theme={theme} onPress={refresh} />}
              </>
            ) : (
              <>
                <ActivityIndicator color={colors.foregroundMuted} />
                <Text accessibilityLiveRegion="polite" style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                  {t("loadingHistory")}
                </Text>
              </>
            )}
          </View>
        )}
        {sizeOpen && !compact ? (
          <Pressable accessible={false} tabIndex={-1} onPress={() => setSizeOpen(false)}
            style={{ position: "absolute", inset: 0, zIndex: 1 }} />
        ) : null}
        {total > 0 ? (
          <HistoryPagination
            total={total}
            offset={offset}
            limit={limit}
            theme={theme}
            compact={compact}
            platform={platform}
            formatters={formatters}
            sizeOpen={sizeOpen}
            setSizeOpen={setSizeOpen}
            changeSize={changeSize}
            go={go}
          />
        ) : null}
      </View>
    </>
  );
}
