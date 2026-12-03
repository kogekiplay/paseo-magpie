const palettes = {
  light: ["#9236b8", "#215fd0", "#af4b0b", "#007c70", "#bb3069", "#577300", "#a02d27", "#00769e", "#6546b8", "#896400"],
  dark: ["#d490f6", "#83adff", "#ffa96a", "#47d9be", "#ff8db6", "#bddb62", "#ff9386", "#67caef", "#b49fff", "#eacc68"],
};

function parseChannel(token: string): number | null {
  const trimmed = token.trim();
  if (trimmed.endsWith("%")) {
    const pct = Number(trimmed.slice(0, -1));
    if (!Number.isFinite(pct)) return null;
    return Math.min(255, Math.max(0, (pct / 100) * 255));
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) return null;
  return Math.min(255, Math.max(0, value));
}

export function parseRgb(color: string): [number, number, number] | null {
  const value = color.trim();
  const hexShort = /^#([\da-f])([\da-f])([\da-f])([\da-f])?$/i.exec(value);
  if (hexShort) {
    return [
      parseInt(hexShort[1] + hexShort[1], 16),
      parseInt(hexShort[2] + hexShort[2], 16),
      parseInt(hexShort[3] + hexShort[3], 16),
    ];
  }
  const hexLong = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})([\da-f]{2})?$/i.exec(value);
  if (hexLong) {
    return [
      parseInt(hexLong[1], 16),
      parseInt(hexLong[2], 16),
      parseInt(hexLong[3], 16),
    ];
  }
  const rgbMatch = /^rgba?\(\s*([^)]+)\s*\)$/i.exec(value);
  if (rgbMatch) {
    const body = rgbMatch[1].split("/")[0].trim();
    const parts = body.includes(",") ? body.split(",") : body.split(/\s+/);
    if (parts.length >= 3) {
      const r = parseChannel(parts[0]);
      const g = parseChannel(parts[1]);
      const b = parseChannel(parts[2]);
      if (r !== null && g !== null && b !== null) return [r, g, b];
    }
  }
  return null;
}

export function trendColors(surface: string, providers: readonly { id: string }[]): ReadonlyMap<string, string> {
  const rgb = parseRgb(surface);
  const brightness = rgb ? 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2] : null;
  const palette = brightness !== null && brightness < 128 ? palettes.dark : palettes.light;
  return new Map(providers.map(({ id }) => id).sort().map((id, i) => [id, palette[i % palette.length]]));
}
