import { createHash } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { defaultGatewayUrl, normalizeUrl as normalizeGatewayUrl } from "../shared/gateway-settings.ts";

const configSchema = z.object({
  url: z.string().default(defaultGatewayUrl),
  apiKey: z.string().optional(),
  timeoutMs: z.number().int().min(100).max(15_000).default(15_000),
}).strict();

export interface MagpieConfig {
  url: string;
  apiKey?: string;
  timeoutMs: number;
  generation?: number;
}

export class MagpieConfigError extends Error {}

export function gatewayVersion({ generation, url, apiKey, timeoutMs }: MagpieConfig): number | string {
  return generation ?? createHash("sha256").update(JSON.stringify([url, apiKey, timeoutMs])).digest("hex");
}

export function requirePrivateFile(stat: Stats) {
  if (typeof process.getuid === "function" && (stat.uid !== process.getuid() || (stat.mode & 0o077))) {
    throw new Error("Expected a private file owned by the current user.");
  }
}

export async function readSettingsFile(path: string, privateFile = false) {
  const noFollow = constants.O_NOFOLLOW ?? 0;
  const before = noFollow ? undefined : await lstat(path);
  if (before && !before.isFile()) throw new Error("Expected a regular settings file.");
  const file = await open(path, constants.O_RDONLY | noFollow | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 32 * 1024
      || (before && (before.dev !== stat.dev || before.ino !== stat.ino))) {
      throw new Error("Invalid settings file.");
    }
    if (privateFile) requirePrivateFile(stat);
    const bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== stat.size) throw new Error("Settings file changed during read.");
    return { text: bytes.toString("utf8", 0, offset), stat };
  } finally {
    await file.close();
  }
}

export function configPath(env = process.env): string {
  if (env.PASEO_MAGPIE_CONFIG) return env.PASEO_MAGPIE_CONFIG;
  const directory = env.XDG_CONFIG_HOME
    || (process.platform === "win32" ? env.APPDATA : undefined)
    || join(homedir(), ".config");
  return join(directory, "paseo-magpie", "config.json");
}

export function normalizeUrl(value: string): string {
  try {
    return normalizeGatewayUrl(value);
  } catch {
    throw new MagpieConfigError("Magpie 网关地址须使用 HTTP 或 HTTPS，且不能包含密钥、查询参数或片段。");
  }
}

function normalizeKey(value: string | undefined, field: string) {
  const key = value?.trim();
  if (key && !/^[\x21-\x7e]+$/.test(key)) {
    throw new MagpieConfigError(`Magpie ${field} 密钥只能包含可见 ASCII 字符，且不能包含空格。`);
  }
  return key || undefined;
}

export async function readConfig(
  env: NodeJS.ProcessEnv = process.env,
  settingsUrl?: string,
): Promise<MagpieConfig> {
  let saved: unknown = {};
  let stat: Stats | undefined;
  try {
    const file = await readSettingsFile(configPath(env));
    saved = JSON.parse(file.text);
    stat = file.stat;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new MagpieConfigError("无法读取 Magpie 插件配置，请检查 config.json 的格式与权限。");
    }
  }
  const result = configSchema.safeParse(saved);
  if (!result.success) {
    throw new MagpieConfigError("Magpie 插件配置无效，请检查 url、apiKey 和 timeoutMs。");
  }
  const config = result.data;
  const fileKey = normalizeKey(config.apiKey, "config.json apiKey");
  if (stat && fileKey) {
    try {
      requirePrivateFile(stat);
    } catch {
      throw new MagpieConfigError("Magpie config.json 包含密钥，配置文件须由当前用户拥有并使用私有权限。");
    }
  }
  const envKey = normalizeKey(env.PASEO_MAGPIE_API_KEY, "PASEO_MAGPIE_API_KEY");
  const environmentUrl = normalizeUrl(env.PASEO_MAGPIE_URL || config.url);
  const fileUrl = fileKey ? normalizeUrl(config.url) : undefined;
  const url = !env.PASEO_MAGPIE_URL && settingsUrl ? normalizeUrl(settingsUrl) : environmentUrl;
  return {
    url,
    apiKey: (url === environmentUrl ? envKey : undefined) ?? (url === fileUrl ? fileKey : undefined),
    timeoutMs: config.timeoutMs,
  };
}
