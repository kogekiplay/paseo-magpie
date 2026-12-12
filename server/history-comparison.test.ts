import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createHistoryComparison } from "./history-comparison.ts";
import { getComparison, getHistory, getTrend } from "../shared/history.ts";

const config = { url: "http://127.0.0.1:3425/", timeoutMs: 1000 };
const base = {
  t: "2026-11-20T11:15:56+08:00", agent: "codex", model: "upstream-alias", req: "auto/alias",
  served: "actual-model", provider: "vendor-a", providerName: "Vendor A", status: 200, out: 400,
};

function respond(rows: unknown[], offset: number, limit: number) {
  return Response.json({ rows: rows.slice(offset, offset + limit), total: rows.length, offset });
}

test("compares actual routes and drills down into the same rows without using speed lower bounds", async () => {
  const rows = [
    { ...base, ttft_ms: 1000, ms: 3000, native_session: "private-session", providerAccount: "example@example.org" },
    { ...base, ttft_ms: 3000, ms: 7000 },
    { ...base, ttft_ms: 5000, ms: 10000, out: 2000, flow_ms: 100 },
    { ...base, ttft_ms: 20000, ms: 24000, status: 502 },
    { ...base, ttft_ms: 18000, ms: 21000, canceled: true },
    { ...base, ttft_ms: 200, ms: 700, handed_on: true },
    { ...base, ttft_ms: 500, ms: 1500, source: "log" },
    { ...base, ttft_ms: 250, ms: 1000, source: "reported" },
    { ...base, provider: "vendor-b", providerName: "Vendor B", ttft_ms: 6000, ms: 7000, agent: "claude" },
    { ...base, provider: "vendor-c", providerName: "Vendor B" },
    { ...base, served: "different-model", ttft_ms: 300, ms: 1800 },
    { ...base, served: undefined, ttft_ms: 700, ms: 2500 },
  ];
  let calls = 0;
  const service = createHistoryComparison(async () => config, async (input) => {
    const query = new URL(String(input)).searchParams;
    assert.equal(query.get("via"), "through");
    assert.equal(query.get("period"), "7d");
    assert.equal(query.get("model"), null);
    assert.equal(query.get("agent"), null);
    calls++;
    return respond(rows, Number(query.get("offset")), Number(query.get("limit")));
  });
  const output = getComparison.output.parse(await service.compare({ period: "7d" }));
  assert.equal(output.state, "ready");
  const [model, different] = output.models;
  assert.equal(model.name, "actual-model");
  assert.equal(different.name, "different-model");
  const [a, b, c] = model.providers;
  assert.deepEqual(a, { id: a.id, name: "Vendor A", requests: 5, ttft: { p50: 3000, p90: 5000, count: 3 }, speed: { p50: 150, count: 2 } });
  assert.equal(b.requests, 1);
  assert.equal(c.ttft, undefined);
  assert.equal(c.speed, undefined);
  assert.notEqual(b.id, c.id);
  const page = getHistory.output.parse(await service.details({ period: "7d", route: a.id, offset: 0 }, async () => ({
    entries: [{ agent: { id: "paseo-id", title: "Renamed in Paseo", persistence: { provider: "codex", sessionId: "private-session" } } }],
    pageInfo: { nextCursor: null },
  })));
  assert.equal(page.state, "ready");
  assert.equal(page.total, a.requests);
  assert.ok(page.rows.every((row) => row.source === "gateway"));
  assert.deepEqual(page.rows.map((row) => row.outcome), ["completed", "completed", "completed", "failed", "canceled"]);
  assert.deepEqual(page.rows[0].session, { agentId: "paseo-id", title: "Renamed in Paseo" });
  assert.equal(page.rows[2].speed?.lowerBound, true);
  assert.doesNotMatch(JSON.stringify({ output, page }), /private-session|example@example.org|vendor-a/);
  assert.equal(calls, 1, "drilldown reuses the snapshot");
});

test("continues at the last row when new requests shift offsets and refreshes only on request", async () => {
  const rows = Array.from({ length: 600 }, (_, i) => ({
    ...base, rid: `fixture-${i}`, ttft_ms: i + 1,
  }));
  let calls = 0;
  const offsets: number[] = [];
  const service = createHistoryComparison(async () => config, async (input) => {
    const query = new URL(String(input)).searchParams;
    assert.equal(query.get("via"), "through");
    const offset = Number(query.get("offset"));
    offsets.push(offset);
    calls++;
    if (calls === 2) rows.unshift({ ...base, rid: "new", ttft_ms: 9999 });
    return respond(rows, offset, Number(query.get("limit")));
  });
  const [snapshot, shared] = await Promise.all([service.compare({ period: "today" }), service.compare({ period: "today" })]);
  assert.equal(snapshot.state, "ready");
  assert.deepEqual(shared, snapshot);
  const group = snapshot.models[0].providers[0];
  assert.deepEqual(group.ttft, { p50: 300.5, p90: 540, count: 600 });
  const details = await service.details({ period: "today", route: group.id, offset: 490 });
  assert.equal(details.state, "ready");
  assert.equal(details.total, 600);
  assert.deepEqual(details.rows.map((row) => row.ttftMs), Array.from({ length: 30 }, (_, i) => i + 491));
  assert.deepEqual(offsets, [0, 484]);
  const refreshed = await service.compare({ period: "today", refresh: true });
  assert.equal(refreshed.state, "ready");
  assert.equal(refreshed.models[0].providers[0].requests, 601);
  assert.deepEqual(offsets, [0, 484, 0, 484]);
});

test("matches a unique boundary sequence without duplicating identical ledger rows", async () => {
  const rows = Array.from({ length: 530 }, (_, index) => index === 498 || index === 499 ? base : { ...base, rid: index });
  const service = createHistoryComparison(async () => config, async (input) => {
    const query = new URL(String(input)).searchParams;
    return respond(rows, Number(query.get("offset")), Number(query.get("limit")));
  });
  const comparison = await service.compare({ period: "7d" });
  assert.equal(comparison.state, "ready");
  const provider = comparison.models[0].providers[0];
  assert.equal(provider.requests, rows.length);
  const details = await service.details({ period: "7d", offset: 498, route: provider.id, snapshot: comparison.snapshot });
  assert.equal(details.state, "ready");
  assert.equal(details.total, rows.length);
  assert.deepEqual(details.rows[0], details.rows[1]);
  service.dispose();
});

test("retries a repeated boundary with a wider overlap only once and rejects persistent ambiguity", async () => {
  const rows = Array.from({ length: 530 }, () => base);
  const offsets: number[] = [];
  const service = createHistoryComparison(async () => config, async (input) => {
    const query = new URL(String(input)).searchParams;
    offsets.push(Number(query.get("offset")));
    return respond(rows, offsets.at(-1)!, Number(query.get("limit")));
  });
  assert.deepEqual(await service.compare({ period: "30d" }), { state: "unavailable" });
  assert.deepEqual(offsets, [0, 484, 0, 468]);
  service.dispose();
});

test("does not reuse another gateway key's snapshot and rejects a missing page boundary", async () => {
  let apiKey = "first";
  let loseTail = true;
  const rows = Array.from({ length: 501 }, (_, i) => ({ ...base, rid: `fixture-${i}` }));
  const service = createHistoryComparison(async () => ({ ...config, apiKey }), async (input, init) => {
    if (new Headers(init?.headers).get("Authorization") === "Bearer second") {
      return new Response("", { status: 403 });
    }
    const query = new URL(String(input)).searchParams;
    const offset = Number(query.get("offset"));
    const inputRows = offset && loseTail ? rows.filter((row) => row.rid !== "fixture-499") : rows;
    return respond(inputRows, offset, Number(query.get("limit")));
  });
  assert.deepEqual(await service.compare({ period: "7d" }), { state: "unavailable" });
  loseTail = false;
  const result = await service.compare({ period: "7d" });
  assert.equal(result.state, "ready");
  apiKey = "second";
  assert.deepEqual(await service.compare({ period: "7d" }), { state: "forbidden" });
  assert.deepEqual(await service.details({ period: "7d", offset: 0, route: result.models[0].providers[0].id }), { state: "forbidden" });
});

test("computes trends by provider and day, and paginates the exact bucket with Paseo session links", async () => {
  const day = (n: number) => new Date(2026, 10, n).getTime();
  const rows = [
    { ...base, t: new Date(day(20)).toISOString(), ttft_ms: 1_000, ms: 3_000 },
    { ...base, t: new Date(day(19)).toISOString(), served: "different-model", ttft_ms: 500, ms: 1_500 },
    ...Array.from({ length: 31 }, (_, i) => ({
      ...base, t: new Date(day(19) - i - 1).toISOString(),
      ttft_ms: i === 0 ? 5_000 : 1_000, ms: i === 0 ? 6_000 : 3_000,
      native_session: "private-session",
    })),
    { ...base, t: new Date(day(18)).toISOString(), ttft_ms: 7_000, ms: 10_000, status: 502 },
    { ...base, t: new Date(day(18)).toISOString(), ttft_ms: 9_000, ms: 10_000, handed_on: true },
    { ...base, t: new Date(day(18)).toISOString(), ttft_ms: 3_000, ms: 9_000, out: 2_000, flow_ms: 100 },
    { ...base, t: new Date(day(18)).toISOString(), provider: "vendor-b", providerName: "Vendor B", ttft_ms: 7_000, ms: 11_000 },
    { ...base, t: new Date(day(16)).toISOString(), provider: "vendor-b", providerName: "Vendor B" },
  ];
  let calls = 0;
  const service = createHistoryComparison(async () => config, async () => {
    calls++;
    return respond(rows, 0, 500);
  });
  const compared = await service.compare({ period: "7d" });
  assert.equal(compared.state, "ready");
  const [model] = compared.models;
  const output = getTrend.output.parse(await service.trend({ period: "7d", model: model.id }));
  assert.equal(output.state, "ready");
  assert.deepEqual(output.buckets.map(({ start }) => start), [day(16), day(17), day(18), day(19), day(20)]);
  const [a, b] = output.providers;
  assert.deepEqual(a.points.find((point) => point.start === day(18)), {
    start: day(18), requests: 33,
    p90: { value: 1_000, count: 32 }, tpsP50: { value: 200, count: 31 },
  });
  assert.equal(a.points.some((point) => point.start === day(19)), false, "actual model stays isolated");
  assert.deepEqual(b.points.find((point) => point.start === day(18))?.p90, { value: 7_000, count: 1 });
  assert.equal(b.points.find((point) => point.start === day(16))?.p90, undefined);
  const drilldown = { period: "7d", route: a.id, bucket: day(18), snapshot: output.snapshot, offset: 30 } as const;
  const page = await service.details(drilldown, async () => ({
    entries: [{ agent: { id: "paseo-id", title: "Renamed in Paseo", persistence: { provider: "codex", sessionId: "private-session" } } }],
    pageInfo: { nextCursor: null },
  }));
  assert.equal(page.state, "ready");
  assert.equal(page.total, 33);
  assert.equal(page.rows.length, 3);
  assert.deepEqual(page.rows[0].session, { agentId: "paseo-id", title: "Renamed in Paseo" });
  assert.doesNotMatch(JSON.stringify(output), /private-session|vendor-a/);
  assert.equal(calls, 1);
  await service.compare({ period: "7d", refresh: true });
  assert.deepEqual(await service.details(drilldown), { state: "expired" });
  assert.equal(calls, 2);
});

test("today's trend uses half-open hourly buckets", async () => {
  const start = new Date(2026, 10, 20, 10).getTime();
  const rows = [start + 3_600_000, start + 3_599_999].map((time) => ({
    ...base, t: new Date(time).toISOString(), ttft_ms: 2_000, ms: 6_000,
  }));
  const service = createHistoryComparison(async () => config, async () => respond(rows, 0, 500));
  const compared = await service.compare({ period: "today" });
  assert.equal(compared.state, "ready");
  const [model] = compared.models;
  const output = await service.trend({ period: "today", model: model.id });
  assert.equal(output.state, "ready");
  assert.deepEqual(output.buckets, [
    { start, end: start + 3_600_000 },
    { start: start + 3_600_000, end: start + 7_200_000 },
  ]);
  const page = await service.details({ period: "today", route: model.providers[0].id, bucket: start, offset: 0 });
  assert.equal(page.state, "ready");
  assert.deepEqual(page.rows.map((row) => row.time), [start + 3_599_999]);
});

test("keeps a pinned snapshot during a soft refresh and releases idle snapshots at hard expiry", async () => {
  let now = 0;
  let scans = 0;
  let respondRefresh!: (response: Response) => void;
  let startRefresh!: () => void;
  const next = new Promise<Response>((resolve) => { respondRefresh = resolve; });
  const entered = new Promise<void>((resolve) => { startRefresh = resolve; });
  const service = createHistoryComparison(async () => config, async () => {
    if (++scans === 1) return respond([base], 0, 500);
    startRefresh();
    return next;
  }, { now: () => now, hardTtlMs: 120_040 });
  const first = await service.compare({ period: "7d" });
  assert.equal(first.state, "ready");
  const pinned = { period: "7d", model: first.models[0].id, snapshot: first.snapshot } as const;
  const original = await service.trend(pinned);
  assert.equal(original.state, "ready");
  assert.equal(await service.trend(pinned), original);

  now = 120_001;
  const refresh = service.compare({ period: "7d" });
  await entered;
  assert.equal(await service.trend(pinned), original);
  const details = await service.details({ period: pinned.period, snapshot: first.snapshot, route: first.models[0].providers[0].id, offset: 0 });
  assert.equal(details.state, "ready");
  now = 120_045;
  await delay(65);
  now = 120_001;
  assert.deepEqual(await service.trend(pinned), { state: "expired" });

  respondRefresh(respond([base, base], 0, 500));
  const second = await refresh;
  assert.equal(second.state, "ready");
  assert.notEqual(second.snapshot, first.snapshot);
  service.dispose();
  assert.deepEqual(await service.trend({ ...pinned, snapshot: second.snapshot }), { state: "expired" });
  assert.equal(scans, 2);
});

test("coalesces and caps in-flight scans and aborts both active scans on disposal", async () => {
  const active: AbortSignal[] = [];
  let entered!: () => void;
  const ready = new Promise<void>((resolve) => { entered = resolve; });
  const service = createHistoryComparison(async () => config, async (_url, init) => {
    active.push(init!.signal!);
    if (active.length === 2) entered();
    return new Promise<Response>(() => {});
  });
  const results = Promise.all([
    service.compare({ period: "today" }),
    service.compare({ period: "today", refresh: true }),
    service.compare({ period: "7d" }),
    service.trend({ period: "30d", model: "fixture" }),
  ]);
  await ready;
  await delay(0);
  assert.equal(active.length, 2);
  service.dispose();
  assert.ok(active.every((signal) => signal.aborted));
  assert.deepEqual(await results, Array.from({ length: 4 }, () => ({ state: "unavailable" })));
});

test("manual detail refresh rescans a pinned route and then expires the old snapshot", async (t) => {
  let scans = 0;
  const service = createHistoryComparison(async () => config, async () => respond(Array(++scans).fill(base), 0, 500));
  t.after(service.dispose);
  const first = await service.compare({ period: "7d" });
  assert.equal(first.state, "ready");
  const input = { period: "7d", snapshot: first.snapshot, route: first.models[0].providers[0].id, offset: 0 } as const;
  const pinned = await service.details(input);
  assert.equal(pinned.state, "ready");
  assert.equal(pinned.total, 1);
  const refreshed = await service.details({ ...input, refresh: true });
  assert.equal(refreshed.state, "ready");
  assert.equal(refreshed.total, 2);
  assert.deepEqual(await service.details(input), { state: "expired" });
  assert.equal(scans, 2);
});

test("configuration and the concurrency queue consume the same comparison RPC budget", async (t) => {
  let now = 100_000;
  t.mock.method(Date, "now", () => now);
  let configReads = 0;
  let resumeConfig!: () => void;
  const configGate = new Promise<void>((resolve) => { resumeConfig = resolve; });
  let twoActive!: () => void;
  const queued = new Promise<void>((resolve) => { twoActive = resolve; });
  const responses: ((response: Response) => void)[] = [];
  const service = createHistoryComparison(async () => {
    if (++configReads === 3) await configGate;
    return config;
  }, async () => new Promise<Response>((resolve) => {
    responses.push(resolve);
    if (responses.length === 2) twoActive();
  }));
  t.after(service.dispose);
  const first = service.compare({ period: "today" });
  const second = service.compare({ period: "7d" });
  await queued;
  const third = service.trend({ period: "30d", model: "fixture" });
  now += 10_000;
  resumeConfig();
  await delay(0);
  assert.equal(responses.length, 2);
  now += 15_001;
  responses[0](respond([base], 0, 500));
  assert.deepEqual(await third, { state: "unavailable" });
  assert.equal(responses.length, 2);
  service.dispose();
  assert.deepEqual(await Promise.all([first, second]), [{ state: "unavailable" }, { state: "unavailable" }]);
});

test("evicts the oldest ready period when the shared 100,000-record budget is exceeded", async () => {
  let now = 0;
  const total = 34_000;
  const service = createHistoryComparison(async () => config, async (input) => {
    const query = new URL(String(input)).searchParams;
    const offset = Number(query.get("offset"));
    const limit = Number(query.get("limit"));
    const rows = Array.from({ length: Math.min(limit, total - offset) }, (_, index) => ({
      ...base, t: new Date(Date.UTC(2026, 0, 1) - (offset + index) * 1000).toISOString(),
    }));
    return Response.json({ offset, total, rows });
  }, { now: () => now++ });
  const oldest = await service.compare({ period: "today" });
  assert.equal(oldest.state, "ready");
  const middle = await service.compare({ period: "7d" });
  assert.equal(middle.state, "ready");
  const newest = await service.compare({ period: "30d" });
  assert.equal(newest.state, "ready");
  assert.deepEqual(await service.trend({ period: "today", model: oldest.models[0].id, snapshot: oldest.snapshot }), { state: "expired" });
  assert.equal((await service.trend({ period: "7d", model: middle.models[0].id, snapshot: middle.snapshot })).state, "ready");
  assert.equal((await service.trend({ period: "30d", model: newest.models[0].id, snapshot: newest.snapshot })).state, "ready");
  service.dispose();
});

test("limits the total number of trend buckets and keeps recent observed requests", async () => {
  const rows = Array.from({ length: 150 }, (_, index) => ({
    ...base, t: new Date(2026, 0, 1 + index * 2).toISOString(),
  }));
  const service = createHistoryComparison(async () => config, async () => respond(rows, 0, 500));
  const compared = await service.compare({ period: "30d" });
  assert.equal(compared.state, "ready");
  const trend = await service.trend({ period: "30d", model: compared.models[0].id, snapshot: compared.snapshot });
  assert.equal(trend.state, "ready");
  assert.equal(trend.buckets.length, 128);
  assert.equal(trend.providers[0].points.length, 128);
  assert.ok(trend.buckets.at(-1)!.end > Date.parse(rows.at(-1)!.t));
  service.dispose();
});
