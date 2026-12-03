import assert from "node:assert/strict";
import { chmod, link, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { normalizeUrl, readConfig } from "./config.ts";
import { gatewaySettings } from "../shared/gateway-settings.ts";

test("normalizes gateway URLs and rejects credentials, query strings, and non-HTTP schemes", () => {
  assert.equal(normalizeUrl("http://localhost:3425"), "http://localhost:3425/");
  assert.equal(normalizeUrl("https://example.test/proxy/v1/"), "https://example.test/proxy/");
  for (const value of ["file:///tmp/test", "http://secret@host/", "http://host/?key=secret", "not-a-url"]) {
    assert.throws(() => normalizeUrl(value));
  }
});

test("uses defaults, re-reads settings, and accepts environment overrides without printing file contents", async () => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-magpie-config-"));
  const path = join(directory, "settings.json");
  const env = { PASEO_MAGPIE_CONFIG: path };
  try {
    assert.deepEqual(await readConfig(env), {
      url: "http://127.0.0.1:3425/", apiKey: undefined, timeoutMs: 15_000,
    });
    await writeFile(path, JSON.stringify({ url: "https://example.test/", apiKey: "local-secret" }), { mode: 0o600 });
    assert.equal((await readConfig(env)).apiKey, "local-secret");
    assert.equal((await readConfig({ ...env, PASEO_MAGPIE_URL: "http://localhost:4321" })).url, "http://localhost:4321/");
    await writeFile(path, "{local-secret");
    await assert.rejects(readConfig(env), (error: Error) => !error.message.includes("local-secret"));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a saved host address overrides the file without carrying the file's key to another gateway", async () => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-magpie-config-"));
  const path = join(directory, "config.json");
  const env = { PASEO_MAGPIE_CONFIG: path };
  try {
    await writeFile(path, JSON.stringify({ url: "https://magpie.example/old", apiKey: " daemon-only-key\n", timeoutMs: 5_000 }), { mode: 0o600 });
    assert.deepEqual(await readConfig(env, "https://magpie.example/new/v1"), {
      url: "https://magpie.example/new/", apiKey: undefined, timeoutMs: 5_000,
    });
    assert.equal((await readConfig(env, "https://another.example")).apiKey, undefined);
    assert.equal((await readConfig(env, "https://magpie.example/old/v1")).apiKey, "daemon-only-key");
    assert.equal((await readConfig(env, "")).url, "https://magpie.example/old/");
    assert.deepEqual(await readConfig({ ...env, PASEO_MAGPIE_URL: "https://override.example" }, "https://ignored.example"), {
      url: "https://override.example/", apiKey: undefined, timeoutMs: 5_000,
    });
    assert.equal((await readConfig({ ...env, PASEO_MAGPIE_URL: "https://magpie.example/new" })).apiKey, undefined);
    assert.equal((await readConfig({ ...env, PASEO_MAGPIE_URL: "HTTPS://MAGPIE.EXAMPLE:443/old/v1/" })).apiKey, "daemon-only-key");
    assert.equal((await readConfig({ ...env, PASEO_MAGPIE_URL: "https://override.example", PASEO_MAGPIE_API_KEY: " env-key " })).apiKey, "env-key");
    assert.equal((await readConfig({ ...env, PASEO_MAGPIE_URL: "https://override.example", PASEO_MAGPIE_API_KEY: " \n " })).apiKey, undefined);
    assert.equal((await readConfig({ ...env, PASEO_MAGPIE_API_KEY: "env-key" }, "https://another.example")).apiKey, undefined);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("restricts credential files while allowing legacy settings without a key", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-magpie-config-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "config.json");
  const env = { PASEO_MAGPIE_CONFIG: path };
  await assert.rejects(readConfig({ PASEO_MAGPIE_CONFIG: directory }), /config.json/);
  await writeFile(path, JSON.stringify({ apiKey: " ".repeat(32 * 1024) }));
  await assert.rejects(readConfig(env), /config.json/);
  await writeFile(path, JSON.stringify({ apiKey: " \t " }));
  assert.equal((await readConfig(env)).apiKey, undefined);
  if (process.platform !== "win32") {
    await chmod(path, 0o644);
    await writeFile(path, JSON.stringify({ apiKey: "private-key" }));
    await assert.rejects(readConfig(env), /私有权限/);
    await chmod(path, 0o600);
    const alias = join(directory, "alias.json");
    await symlink(path, alias);
    await assert.rejects(readConfig({ PASEO_MAGPIE_CONFIG: alias }), /config.json/);
    await link(path, join(directory, "hard-link.json"));
    await assert.rejects(readConfig(env), /config.json/);
  }
});

test("rejects internal spaces, line breaks and non-ASCII credential values at configuration read", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-magpie-config-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "config.json");
  const env = { PASEO_MAGPIE_CONFIG: path };
  for (const apiKey of ["key with space", "key\nsplit", "密钥", "key\x7f"]) {
    await writeFile(path, JSON.stringify({ apiKey }), { mode: 0o600 });
    await assert.rejects(readConfig(env), /config\.json apiKey.*ASCII/);
    await writeFile(path, "{}");
    await assert.rejects(readConfig({ ...env, PASEO_MAGPIE_API_KEY: apiKey }), /PASEO_MAGPIE_API_KEY.*ASCII/);
  }
});

test("validates host settings without repeatedly stripping the gateway API suffix", () => {
  assert.deepEqual(gatewaySettings.schema.parse({}), { url: "" });
  const url = "https://magpie.example/proxy/v1/v1/";
  const values = gatewaySettings.schema.parse({ url: ` ${url} ` });
  assert.deepEqual(gatewaySettings.schema.parse(values), { url });
  assert.equal(normalizeUrl(values.url), "https://magpie.example/proxy/v1/");
  for (const url of ["host:3425", "ftp://host", "https://user:password@host", "http://host/?key=example", "http://host/#fragment"]) {
    assert.equal(gatewaySettings.schema.safeParse({ url }).success, false);
  }
  assert.equal(gatewaySettings.schema.safeParse({ url: "", apiKey: "not-a-host-field" }).success, false);
});
