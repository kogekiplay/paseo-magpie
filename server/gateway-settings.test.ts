import assert from "node:assert/strict";
import { chmod, mkdtemp, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createGatewayConfiguration } from "./gateway-settings.ts";

test("migrates the saved address and privately saves, scopes, replaces, and removes its key", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "paseo-magpie-gateway-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const legacy = { read: async () => ({ status: "ready" as const, revision: "previous", values: { url: "https://remote.test/api/v1" } }) };
  const env = { PASEO_HOME: home, PASEO_MAGPIE_CONFIG: join(home, "config.json") };
  const gateway = createGatewayConfiguration(legacy, env);
  const before = await gateway.read();
  assert.equal(before.url, "https://remote.test/api/v1");
  const key = "fixture-gateway-key";
  const saved = await gateway.save({ url: before.url, revision: before.revision, apiKey: key });
  assert.equal(saved.status, "saved");
  assert.equal(JSON.stringify(saved).includes(key), false);

  const reloaded = createGatewayConfiguration(legacy, env);
  assert.equal((await reloaded.read()).keySource, "saved");
  assert.equal((await reloaded.config()).apiKey, key);
  if (process.platform !== "win32") {
    assert.equal((await stat(join(home, "paseo-magpie", "gateway.json"))).mode & 0o777, 0o600);
  }

  const { revision } = await reloaded.read();
  const [changed, stale] = await Promise.all([
    reloaded.save({ url: "https://remote.test/other", revision }),
    reloaded.save({ url: before.url, revision, apiKey: "stale-key" }),
  ]);
  assert.equal(changed.status, "saved");
  assert.equal(stale.status, "conflict");
  assert.equal((await reloaded.config()).apiKey, undefined);
  await reloaded.save({ url: before.url, revision: (await reloaded.read()).revision });
  assert.equal((await reloaded.config()).apiKey, key);

  const nextKey = "rotated-fixture-key";
  await reloaded.save({ url: before.url, revision: (await reloaded.read()).revision, apiKey: nextKey });
  assert.equal((await reloaded.config()).apiKey, nextKey);
  await reloaded.save({ url: before.url, revision: (await reloaded.read()).revision, apiKey: null });
  assert.equal((await reloaded.config()).apiKey, undefined);
  assert.equal((await reloaded.read()).hasSavedKey, false);
});

test("retains file configuration and honors an environment-managed key for its gateway", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "paseo-magpie-gateway-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const legacy = { read: async () => ({ status: "ready" as const, revision: "missing", values: { url: "" } }) };
  const file = join(home, "config.json");
  await writeFile(file, JSON.stringify({ url: "https://remote.test", apiKey: "file-key" }), { mode: 0o600 });
  const env = { PASEO_HOME: home, PASEO_MAGPIE_CONFIG: file };
  let now = 0;
  const gateway = createGatewayConfiguration(legacy, env, () => now);
  assert.equal((await gateway.read()).keySource, "host");
  await gateway.save({ url: "", revision: (await gateway.read()).revision, apiKey: "replacement-key" });
  assert.equal((await gateway.config()).apiKey, "replacement-key");
  const managed = createGatewayConfiguration(legacy, { ...env, PASEO_MAGPIE_API_KEY: " env-key " });
  assert.equal((await managed.read()).keySource, "environment");
  assert.deepEqual(await managed.save({ url: "", revision: (await managed.read()).revision, apiKey: "ignored-key" }), { status: "managed" });
  assert.equal((await managed.config()).apiKey, "env-key");
  await managed.save({ url: "", revision: (await managed.read()).revision, apiKey: null });
  now += 1_000;
  assert.equal((await gateway.config()).apiKey, "file-key");
});

test("shares configuration reads and invalidates a generation on saves and external edits", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "paseo-magpie-gateway-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const file = join(home, "config.json");
  let now = 0;
  let reads = 0;
  const gateway = createGatewayConfiguration({
    read: async () => {
      reads++;
      return { status: "ready", revision: "first", values: { url: "" } };
    },
  }, { PASEO_HOME: home, PASEO_MAGPIE_CONFIG: file }, () => now);
  const changes: number[] = [];
  const release = gateway.onChange((generation) => changes.push(generation));
  const [first, second] = await Promise.all([gateway.config(), gateway.config()]);
  assert.equal(reads, 1);
  assert.equal(first, second);
  const version = gateway.signal();

  await writeFile(file, JSON.stringify({ timeoutMs: 3_000 }));
  assert.equal(await gateway.config(), first);
  now += 500;
  const external = await gateway.config();
  assert.equal(external.timeoutMs, 3_000);
  assert.equal(external.generation, first.generation! + 1);
  assert.equal(version.aborted, true);

  const previous = gateway.signal();
  const saved = await gateway.save({ revision: "legacy:first", url: "https://next.example.test", apiKey: "fixture-private" });
  assert.equal(saved.status, "saved");
  assert.equal(previous.aborted, true);
  assert.equal((await gateway.config()).generation, external.generation! + 1);
  assert.deepEqual(changes, [first.generation, external.generation, gateway.generation()]);
  release();
});

test("rejects permissive private settings and symlinks", { skip: typeof process.getuid !== "function" }, async (t) => {
  const home = await mkdtemp(join(tmpdir(), "paseo-magpie-gateway-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const legacy = { read: async () => ({ status: "ready" as const, revision: "first", values: { url: "" } }) };
  const env = { PASEO_HOME: home, PASEO_MAGPIE_CONFIG: join(home, "config.json") };
  const gateway = createGatewayConfiguration(legacy, env);
  await gateway.save({ revision: "legacy:first", url: "" });
  const file = join(home, "paseo-magpie", "gateway.json");
  await chmod(file, 0o644);
  await assert.rejects(() => gateway.read(), /private Magpie gateway settings/);
  await chmod(file, 0o600);
  await rename(file, `${file}.other`);
  await symlink(`${file}.other`, file);
  await assert.rejects(() => gateway.read(), /private Magpie gateway settings/);
});

test("a refreshed settings read waits for the old flight and reads again", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "paseo-magpie-gateway-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const state = (revision: string) => ({ status: "ready" as const, revision, values: { url: `https://${revision}.test/` } });
  let release!: () => void;
  let entered!: () => void;
  const firstRead = new Promise<void>((resolve) => { entered = resolve; });
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  let reads = 0;
  const gateway = createGatewayConfiguration({
    async read() {
      if (++reads > 1) return state("new");
      entered();
      await blocked;
      return state("old");
    },
  }, { PASEO_HOME: home, PASEO_MAGPIE_CONFIG: join(home, "config.json") });
  t.after(() => gateway.dispose());
  const versions: number[] = [];
  gateway.onChange(() => { throw new Error("one broken listener"); });
  gateway.onChange((version) => versions.push(version));
  const old = gateway.config();
  await firstRead;
  const fresh = gateway.read();
  release();
  assert.equal((await old).url, "https://old.test/");
  assert.equal((await fresh).url, "https://new.test/");
  assert.equal(reads, 2);
  assert.deepEqual(versions, [1, 2]);
});

test("uses subscribed legacy settings after cache expiry and releases the listener on disposal", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "paseo-magpie-gateway-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const state = (revision: string) => ({ status: "ready" as const, revision, values: { url: `https://${revision}.test/` } });
  let reads = 0;
  let now = 0;
  let publish: ((value: ReturnType<typeof state>) => void) | undefined;
  const gateway = createGatewayConfiguration({
    async read() { reads++; return state("first"); },
    subscribe(listener) {
      publish = listener;
      return () => { publish = undefined; };
    },
  }, { PASEO_HOME: home, PASEO_MAGPIE_CONFIG: join(home, "config.json") }, () => now);
  const initial = await gateway.config();
  now += 1_000;
  assert.equal((await gateway.config()).generation, initial.generation);
  assert.equal(reads, 1);
  const changed = new Promise<number>((resolve) => { gateway.onChange(resolve); });
  publish!(state("second"));
  assert.equal(await changed, initial.generation! + 1);
  assert.equal((await gateway.config()).url, "https://second.test/");
  assert.equal(reads, 1);
  await gateway.dispose();
  assert.equal(publish, undefined);
});
