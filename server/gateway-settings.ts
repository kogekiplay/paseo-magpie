import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { PluginSettings } from "@getpaseo/plugin/server";
import { gatewayKey, gatewaySettings, gatewayUrlSetting, saveGatewaySettings, type GatewayStatus } from "../shared/gateway-settings.ts";
import { readConfig, readSettingsFile, type MagpieConfig } from "./config.ts";

const storedGateway = z.object({
  url: gatewayUrlSetting,
  revision: z.string().uuid(),
  credential: z.object({ url: z.string().min(1), value: gatewayKey }).optional(),
});
type StoredGateway = Omit<z.infer<typeof storedGateway>, "revision"> & { revision: string };
type GatewaySnapshot = { stored: StoredGateway; config: MagpieConfig; status: GatewayStatus };
const cacheMs = 500;
type Legacy = PluginSettings<typeof gatewaySettings.schema>;

export function createGatewayConfiguration(
  legacy: Pick<Legacy, "read"> & Partial<Pick<Legacy, "subscribe">>,
  env: NodeJS.ProcessEnv = process.env,
  now = Date.now,
) {
  const path = join(env.PASEO_HOME || join(homedir(), ".paseo"), "paseo-magpie", "gateway.json");
  let pending: Promise<unknown> = Promise.resolve();
  let generation = 0;
  let version = new AbortController();
  let cached: { snapshot: GatewaySnapshot; expires: number; environment: string } | undefined;
  let flight: Promise<GatewaySnapshot | undefined> | undefined;
  let legacyState: Awaited<ReturnType<Legacy["read"]>> | undefined;
  let legacyUpdate = 0;
  let disposed = false;
  const listeners = new Set<(generation: number) => void>();

  function changed() {
    const previous = version;
    version = new AbortController();
    previous.abort();
    for (const listener of listeners) {
      try {
        listener(generation);
      } catch {
        // A subscriber failure cannot interrupt configuration updates.
      }
    }
  }

  async function load(): Promise<StoredGateway> {
    try {
      const { text } = await readSettingsFile(path, true);
      return storedGateway.parse(JSON.parse(text));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new Error("Unable to read private Magpie gateway settings.");
      }
    }
    let previous = legacyState;
    if (!previous) {
      const result = await legacy.read();
      previous = legacyState ?? result;
      if (legacy.subscribe) legacyState = previous;
    }
    return { url: previous.status === "ready" ? previous.values.url : "", revision: `legacy:${previous.revision}` };
  }

  function managed(config: MagpieConfig): boolean {
    return Boolean(config.apiKey && config.apiKey === env.PASEO_MAGPIE_API_KEY?.trim());
  }

  function status(stored: StoredGateway, config: MagpieConfig): GatewayStatus {
    return {
      url: stored.url,
      revision: stored.revision,
      environmentOverride: Boolean(env.PASEO_MAGPIE_URL),
      hasSavedKey: stored.credential !== undefined,
      keySource: managed(config) ? "environment" : stored.credential?.url === config.url ? "saved" : config.apiKey ? "host" : "none",
    };
  }

  function environment() {
    return JSON.stringify([env.PASEO_MAGPIE_CONFIG, env.XDG_CONFIG_HOME, env.APPDATA,
      env.PASEO_MAGPIE_URL, env.PASEO_MAGPIE_API_KEY]);
  }

  function remember(stored: StoredGateway, base: MagpieConfig, settingsEnvironment: string) {
    const config = !managed(base) && stored.credential?.url === base.url
      ? { ...base, apiKey: stored.credential.value } : base;
    const previous = cached?.snapshot;
    const nextStatus = status(stored, base);
    const differs = !previous || previous.stored.revision !== stored.revision || previous.stored.url !== stored.url
      || previous.config.url !== config.url || previous.config.apiKey !== config.apiKey
      || previous.config.timeoutMs !== config.timeoutMs
      || previous.status.environmentOverride !== nextStatus.environmentOverride
      || previous.status.keySource !== nextStatus.keySource || previous.status.hasSavedKey !== nextStatus.hasSavedKey;
    if (differs) generation++;
    const snapshot = { stored, config: { ...config, generation }, status: nextStatus };
    cached = { snapshot, expires: now() + cacheMs, environment: settingsEnvironment };
    if (differs) changed();
    return snapshot;
  }

  function startLoad(settingsEnvironment: string) {
    const started = generation;
    const update = legacyUpdate;
    const current = () => started === generation && settingsEnvironment === environment() && update === legacyUpdate && !disposed;
    const result = (async () => {
      try {
        const stored = await load();
        const config = await readConfig(env, stored.url);
        if (current()) return remember(stored, config, settingsEnvironment);
      } catch (error) {
        if (!current()) return;
        if (cached) {
          cached = undefined;
          generation++;
          changed();
        }
        throw error;
      }
    })().finally(() => {
      if (flight === result) flight = undefined;
    });
    return flight = result;
  }

  async function effective(refresh = false): Promise<GatewaySnapshot> {
    if (refresh && flight) await flight.catch(() => {});
    for (let attempt = 0; attempt < 2 && !disposed; attempt++) {
      const settingsEnvironment = environment();
      const update = legacyUpdate;
      if (!refresh && cached?.environment === settingsEnvironment && cached.expires > now()) return cached.snapshot;
      const snapshot = await (flight ?? startLoad(settingsEnvironment));
      if (snapshot && snapshot.config.generation === generation && cached?.environment === environment()
        && update === legacyUpdate && !disposed) return snapshot;
    }
    throw new Error("Magpie gateway settings changed during read.");
  }

  async function write(settings: StoredGateway): Promise<void> {
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
      await mkdir(dirname(path), { mode: 0o700, recursive: true });
      await writeFile(temporary, JSON.stringify(settings), { flag: "wx", mode: 0o600 });
      await rename(temporary, path);
    } catch {
      throw new Error("Unable to save private Magpie gateway settings.");
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
    }
  }

  const stopLegacy = legacy.subscribe?.((state) => {
    if (disposed) return;
    const previous = legacyState;
    legacyState = state;
    if (previous?.revision === state.revision && previous.status === state.status
      && (state.status !== "ready" || (previous.status === "ready" && previous.values.url === state.values.url))) return;
    legacyUpdate++;
    if (cached) cached.expires = -Infinity;
    void effective(true).catch(() => {});
  });

  return {
    async config(): Promise<MagpieConfig> {
      return (await effective()).config;
    },
    async read(): Promise<GatewayStatus> {
      return (await effective(true)).status;
    },
    generation: () => generation,
    signal: () => version.signal,
    onChange(listener: (generation: number) => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    dispose() {
      disposed = true;
      cached = undefined;
      listeners.clear();
      version.abort();
      return stopLegacy?.();
    },
    save(input: z.output<typeof saveGatewaySettings.input>): Promise<z.output<typeof saveGatewaySettings.output>> {
      const result = pending.then(async () => {
        if (disposed) throw new Error("Magpie gateway settings are closed.");
        const current = await load();
        if (current.revision !== input.revision) return { status: "conflict" } as const;
        const settingsEnvironment = environment();
        const url = env.PASEO_MAGPIE_URL ? current.url : input.url;
        const config = await readConfig(env, url);
        if (typeof input.apiKey === "string" && managed(config)) return { status: "managed" } as const;
        const credential = typeof input.apiKey === "string" ? { url: config.url, value: input.apiKey }
          : input.apiKey === null ? undefined : current.credential;
        const next = { url, credential, revision: randomUUID() };
        await write(next);
        const settings = disposed ? status(next, config) : remember(next, config, settingsEnvironment).status;
        return { status: "saved", settings } as const;
      });
      pending = result.catch(() => {});
      return result;
    },
  };
}
