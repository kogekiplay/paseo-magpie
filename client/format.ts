const units = [[1e12, "T"], [1e9, "B"], [1e6, "M"], [1e3, "K"]] as const;

export interface LocaleFormatters {
  count: Intl.NumberFormat;
  abbreviated: Intl.NumberFormat;
  decimal2: Intl.NumberFormat;
  axisDecimals: Intl.NumberFormat;
  usd: Intl.NumberFormat;
  percent: Intl.NumberFormat;
  tokenCompact: Intl.NumberFormat;
  clock: Intl.DateTimeFormat;
  shortDate: Intl.DateTimeFormat;
  utcShortDate: Intl.DateTimeFormat;
  dateTime: Intl.DateTimeFormat;
}

const cache = new Map<string, LocaleFormatters>();
const MAX_LOCALES = 12;

export function getFormatters(locale?: string): LocaleFormatters {
  const key = locale || "default";
  const cached = cache.get(key);
  if (cached) return cached;
  const tag = locale || undefined;
  const created: LocaleFormatters = {
    count: new Intl.NumberFormat(tag),
    abbreviated: new Intl.NumberFormat(tag, { maximumFractionDigits: 1 }),
    decimal2: new Intl.NumberFormat(tag, { maximumFractionDigits: 2 }),
    axisDecimals: new Intl.NumberFormat(tag, { maximumFractionDigits: 4 }),
    usd: new Intl.NumberFormat(tag, { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol" }),
    percent: new Intl.NumberFormat(tag, { style: "percent", maximumFractionDigits: 1 }),
    tokenCompact: new Intl.NumberFormat(tag, { notation: "compact", maximumFractionDigits: 1 }),
    clock: new Intl.DateTimeFormat(tag, { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }),
    shortDate: new Intl.DateTimeFormat(tag, { month: "short", day: "numeric" }),
    utcShortDate: new Intl.DateTimeFormat(tag, { month: "short", day: "numeric", timeZone: "UTC" }),
    dateTime: new Intl.DateTimeFormat(tag, {
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    }),
  };
  if (cache.size >= MAX_LOCALES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, created);
  return created;
}

export function compactCount(formatters: Pick<LocaleFormatters, "abbreviated">, value: number): string {
  const unit = units.find(([size]) => value >= size);
  return unit ? `${formatters.abbreviated.format(value / unit[0])}${unit[1]}` : formatters.abbreviated.format(value);
}

export function createSafeDateTimeFormat(
  locale: string | undefined,
  options: Intl.DateTimeFormatOptions,
  timeZone?: string,
): Intl.DateTimeFormat {
  const trimmed = timeZone?.trim();
  if (trimmed) {
    try {
      return new Intl.DateTimeFormat(locale || undefined, { ...options, timeZone: trimmed });
    } catch {
      // Fall back to the local time zone when the runtime does not recognize the host time zone.
    }
  }
  return new Intl.DateTimeFormat(locale || undefined, options);
}

export function isFocusVisible(event: unknown): boolean {
  const target = (event as { currentTarget?: { matches?: (selector: string) => boolean } } | null)?.currentTarget;
  return target?.matches?.(":focus-visible") ?? true;
}
