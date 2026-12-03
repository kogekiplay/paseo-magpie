import assert from "node:assert/strict";
import { test } from "node:test";
import { createMagpieUsageSource, redact } from "./source.ts";
import { accountKey, quotaSchema } from "./quota.ts";

const config = { url: "http://127.0.0.1:3425/", timeoutMs: 100, apiKey: "sample-secret" };
const rows = [
  { provider: "codex", name: "Codex", kind: "subscription", user: "one@example.test", windows: [{ name: "5h", used: 25 }] },
  { provider: "codex", name: "Codex", kind: "subscription", user: "two@example.test", windows: [{ name: "5h", used: 50 }] },
];
const response = (data: unknown = rows) => Response.json({ object: "list", data });

test("global discovery and concurrent fetches share one request without exposing credentials", async () => {
  let requests = 0;
  const source = createMagpieUsageSource({
    config: async () => config,
    request: async (input, init) => {
      requests++;
      assert.equal(String(input), "http://127.0.0.1:3425/v1/magpie/quotas");
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer sample-secret");
      assert.equal(init?.redirect, "error");
      return response();
    },
  });
  const accounts = await source.discover({ kind: "global" });
  assert.equal(accounts.length, 3);
  assert.equal(JSON.stringify(accounts).includes("sample-secret"), false);
  assert.equal(JSON.stringify(accounts.map((a) => a.input)).includes("@"), false);
  const reports = await Promise.all(accounts.map((account) => source.fetch(account.input)));
  assert.ok(reports.every((report) => report.status === "available"));
  const totalIndex = accounts.findIndex((account) => (account.input as { kind: string }).kind === "aggregate");
  assert.ok(totalIndex >= 0);
  const total = reports[totalIndex];
  assert.equal(total.status, "available");
  if (total.status === "available") assert.equal(total.windows[0].usedPct, 37.5);
  for (const [index, account] of accounts.entries()) {
    const report = reports[index];
    if ((account.input as { kind: string }).kind === "account" && report.status === "available") {
      assert.ok(report.windows.every((window) => window.summary === false));
    }
  }
  assert.equal(requests, 1);
});

test("session discovery never reads configuration or returns global accounts", async () => {
  const source = createMagpieUsageSource({
    config: async () => { throw new Error("must not read global configuration"); },
  });
  assert.deepEqual(await source.discover({
    kind: "session", provider: "codex", model: "auto/model", env: {},
  }), []);
});

test("offline gateways retain an error card, recover, and do not cache failures", async () => {
  let online = false;
  const source = createMagpieUsageSource({
    config: async () => config,
    request: async () => {
      if (!online) throw new TypeError("fetch failed: sample-secret");
      return response();
    },
  });
  const offline = await source.discover({ kind: "global" });
  assert.equal(offline.length, 1);
  const error = await source.fetch(offline[0].input);
  assert.equal(error.status, "error");
  assert.equal(JSON.stringify(error).includes("sample-secret"), false);
  online = true;
  assert.equal((await source.discover({ kind: "global" })).length, 3);
});

test("empty gateways and account removal stay unavailable instead of showing zero", async () => {
  let currentRows = rows;
  let now = 0;
  const source = createMagpieUsageSource({
    config: async () => config,
    now: () => now,
    request: async () => response(currentRows),
  });
  const accounts = await source.discover({ kind: "global" });
  currentRows = [];
  now = 2_000;
  const removed = await source.fetch(accounts[0].input);
  assert.equal(removed.status, "unavailable");
  const gateway = await source.discover({ kind: "global" });
  assert.equal(gateway.length, 1);
  assert.equal((await source.fetch(gateway[0].input)).status, "unavailable");
});

test("configuration changes invalidate batches and cannot silently replace a selected account", async () => {
  let url = config.url;
  let requests = 0;
  const source = createMagpieUsageSource({
    config: async () => ({ ...config, url }),
    request: async () => { requests++; return response(); },
  });
  const accounts = await source.discover({ kind: "global" });
  url = "https://other.example.test/";
  assert.equal((await source.fetch(accounts[0].input)).status, "unavailable");
  assert.equal(requests, 2);
});

test("rejects invalid response data and does not reveal upstream error bodies", async () => {
  const source = createMagpieUsageSource({
    config: async () => config,
    request: async () => new Response("sample-secret", { status: 403 }),
  });
  const [account] = await source.discover({ kind: "global" });
  const report = await source.fetch(account.input);
  assert.equal(report.status, "error");
  assert.match(JSON.stringify(report), /403/);
  assert.equal(JSON.stringify(report).includes("sample-secret"), false);
  const invalid = createMagpieUsageSource({
    config: async () => config,
    request: async () => Response.json({ data: [{ provider: 123 }] }),
  });
  const [bad] = await invalid.discover({ kind: "global" });
  assert.equal((await invalid.fetch(bad.input)).status, "error");
});

test("redacts configured keys and bearer tokens in account read errors", async () => {
  const source = createMagpieUsageSource({
    config: async () => config,
    request: async () => response([{
      ...rows[0], windows: [], error: "failed sample-secret Bearer another-secret sk-longsecretvalue",
    }]),
  });
  const [account] = await source.discover({ kind: "global" });
  const output = JSON.stringify(await source.fetch(account.input));
  assert.equal(output.includes("sample-secret"), false);
  assert.equal(output.includes("another-secret"), false);
  assert.equal(output.includes("sk-longsecretvalue"), false);
});

test("sanitizes quota labels, plan, displays, and errors while preserving account identity", async () => {
  const key = "custom-gateway-key";
  const unsafe = `before ${key}\nBearer another-token\u009f ${"x".repeat(2_000)}`;
  const row = {
    ...rows[0], user: key, name: unsafe, plan: unsafe, balance: unsafe, error: unsafe,
    windows: [{ name: unsafe, used: 25, display: unsafe }],
  };
  const source = createMagpieUsageSource({
    config: async () => ({ ...config, apiKey: key }),
    request: async () => response([row]),
  });
  const [account] = await source.discover({ kind: "global" });
  assert.equal(account.key, accountKey(config.url, quotaSchema.parse(row)));
  const report = await source.fetch(account.input);
  assert.equal(report.status, "available");
  const texts = [account.label, report.planLabel!, report.windows[0].label, ...(report.details ?? []).map(({ value }) => value)];
  for (const text of texts) {
    assert.ok(typeof text === "string");
    assert.doesNotMatch(text, /custom-gateway-key|another-token|\p{Cc}/u);
    assert.ok(text.length <= 1_000);
  }
  assert.equal(redact("ordinary words stay intact", " \t "), "ordinary words stay intact");
});

test("aborts a slow gateway within the plugin deadline", async () => {
  const source = createMagpieUsageSource({
    config: async () => config,
    request: async (_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    }),
  });
  const report = await source.fetch({ kind: "gateway" });
  assert.equal(report.status, "error");
  assert.match(JSON.stringify(report), /超时/);
});

test("shares the group report and leaves the independent plan in account summaries", async () => {
  let now = 0;
  let requests = 0;
  const mixed = [
    ...rows.map((row) => ({
      ...row, plan: "Team", asOf: new Date(0).toISOString(),
      windows: row.windows.map((span) => ({ ...span, resetsAt: new Date(500).toISOString() })),
    })),
    { ...rows[0], user: "standalone@example.test", plan: "Pro" },
  ];
  const source = createMagpieUsageSource({
    config: async () => config, now: () => now,
    request: async () => { requests++; return response(mixed); },
  });
  const accounts = await source.discover({ kind: "global" });
  const [group, one, two, standalone] = accounts;
  const [aggregate, first, second, pro, repeated] = await Promise.all([
    source.fetch(group.input), source.fetch(one.input), source.fetch(two.input),
    source.fetch(standalone.input), source.fetch(group.input),
  ]);
  assert.equal(aggregate, repeated);
  assert.equal(aggregate.status, "available");
  for (const report of [first, second, pro]) assert.equal(report.status, "available");
  assert.deepEqual([first, second, pro].map((report) => report.status === "available" && report.windows[0].summary),
    [false, false, true]);
  now = 500;
  assert.equal((await source.fetch(group.input)).status, "unavailable");
  const renewed = await source.fetch(one.input);
  assert.equal(renewed.status, "available");
  assert.equal(renewed.windows[0].summary, true);
  assert.equal(requests, 1);
});

test("omits shared wallets that report a limit and derives count usage from percentages", async () => {
  const wallet = { name: "Wallet", limit: 100, balance: 30, unit: "USD" };
  const source = createMagpieUsageSource({
    config: async () => config,
    request: async () => response([
      { ...rows[0], sharedBalance: "shared", windows: [wallet, { name: "Count", limit: 100, used: 50, unit: "credits" }] },
      { ...rows[1], sharedBalance: "shared", windows: [wallet, { name: "Count", limit: 200, amount: 0, used: 25, unit: "credits" }] },
      { ...rows[1], user: "third-user", windows: [{ name: "Count", limit: 100, unit: "credits" }] },
    ]),
  });
  const [group] = await source.discover({ kind: "global" });
  const report = await source.fetch(group.input);
  assert.equal(report.status, "available");
  assert.equal(report.windows.length, 1);
  assert.equal(report.windows[0].usedPct, 25);
  assert.deepEqual(report.balances?.map(({ limit, used, remaining }) => [limit, used, remaining]), [[400, 100, 300]]);
});

test("distinguishes pooled plans in details while keeping the period-only sidebar label", async () => {
  const source = createMagpieUsageSource({
    config: async () => config,
    request: async () => response(["team", "pro"].flatMap((plan) => rows.map((row) => ({
      ...row, plan, user: `${plan}-${row.user}`,
    })))),
  });
  const [group] = await source.discover({ kind: "global" });
  const report = await source.fetch(group.input);
  assert.equal(report.status, "available");
  assert.deepEqual(report.windows.map(({ label, shortLabel }) => [label, shortLabel]), [
    ["5 小时 · Team", "5 小时"], ["5 小时 · Pro", "5 小时"],
  ]);
});

test("a prior generation cannot overwrite a newer completed quota batch", async () => {
  let generation = 1;
  const requests: number[] = [];
  const pending = new Map<number, (response: Response) => void>();
  const source = createMagpieUsageSource({
    config: async () => ({ ...config, generation }),
    request: async () => {
      const requested = generation;
      requests.push(requested);
      if (requests.length > 2) return response();
      return new Promise<Response>((resolve) => { pending.set(requested, resolve); });
    },
  });
  const waitFor = async (id: number) => {
    while (!pending.has(id)) await new Promise<void>((resolve) => setImmediate(resolve));
  };
  const older = source.discover({ kind: "global" });
  await waitFor(1);
  generation = 2;
  const newer = source.discover({ kind: "global" });
  await waitFor(2);
  pending.get(2)!(response());
  assert.equal((await newer).length, 3);
  pending.get(1)!(response([]));
  await older;
  assert.equal((await source.discover({ kind: "global" })).length, 3);
  assert.deepEqual(requests, [1, 2]);
});

test("quota waiters share a batch and switching or unloading aborts it for all waiters", async () => {
  const lifetime = new AbortController();
  let gateway = new AbortController();
  let generation = 1;
  let requests = 0;
  let entered!: (signal: AbortSignal) => void;
  let active = new Promise<AbortSignal>((resolve) => { entered = resolve; });
  const source = createMagpieUsageSource({
    config: async () => ({ ...config, timeoutMs: 15_000, generation }),
    lifetime: lifetime.signal, configSignal: () => gateway.signal, currentGeneration: () => generation,
    request: async (_url, options) => {
      requests++;
      entered(options!.signal!);
      return new Promise<Response>(() => {});
    },
  });
  for (const reason of ["switch", "unload"]) {
    const first = source.fetch({ kind: "gateway" });
    const second = source.fetch({ kind: "gateway" });
    const signal = await active;
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (reason === "switch") {
      generation++;
      gateway.abort();
      gateway = new AbortController();
      active = new Promise<AbortSignal>((resolve) => { entered = resolve; });
    } else {
      lifetime.abort();
    }
    assert.ok(signal.aborted);
    assert.deepEqual((await Promise.all([first, second])).map(({ status }) => status), ["error", "error"]);
  }
  assert.equal(requests, 2);
});
