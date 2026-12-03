export function redact(message: string, secret?: string): string {
  const safe = secret && secret.trim().length > 0 ? message.split(secret).join("[已隐藏]") : message;
  return safe.replace(/Bearer\s+\S+/gi, "Bearer [已隐藏]")
    .replace(/\bsk-[A-Za-z0-9_-]{6,}/g, "[已隐藏]");
}

export function safeDisplayText(message: string, secret?: string, limit = 1_000): string {
  return redact(message, secret).replace(/\p{Cc}/gu, " ").trim().slice(0, limit);
}
