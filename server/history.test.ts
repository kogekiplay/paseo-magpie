import assert from "node:assert/strict";
import { test } from "node:test";
import { getHistory } from "../shared/history.ts";
import { createHistoryReader, createHistorySessions, projectHistory } from "./history.ts";

const base = {
  agent: "codex", t: "2026-11-20T11:15:56.123456+08:00", provider: "codex", providerName: "Codex",
  model: "alias", served: "served-model", status: 200, ttft_ms: 8_700, ms: 12_000, out: 600,
};

test("keeps gateway timing and separates measured speed, lower bounds and unavailable speed", async () => {
  const result = await projectHistory({ offset: 30, total: 87, rows: [
    base,
    { ...base, out: 1_200, reasoning: 600, first_text_ms: 9_000 },
    { ...base, out: 1_200, reasoning: 600, reasoning_hidden: true },
    { ...base, out: 600, flow_ms: 300 },
    { ...base, out: 1_200, flow_ms: 300 },
    { ...base, out: 1_200, err: "private upstream error" },
    { ...base, source: "log" },
  ] }, undefined, undefined, "through");

  assert.equal(result.state, "ready");
  assert.equal(result.offset, 30);
  assert.deepEqual(result.rows.map((row) => row.speed && [Math.round(row.speed.tps), row.speed.lowerBound]), [
    [182, false], [200, false], [182, true], undefined, [100, true], undefined,
  ]);
  assert.equal(result.rows[5].outcome, "failed");
  assert.deepEqual(result.rows[0], {
    time: Date.parse(base.t), source: "gateway", agent: "Codex", provider: "Codex", model: "served-model", outcome: "completed",
    status: 200, outputTokens: 600, ttftMs: 8_700, durationMs: 12_000, speed: { tps: 600_000 / 3_300, lowerBound: false },
  });
});

test("reads one gateway page across agents in ledger order and exposes only allowed fields", async () => {
  const config = async () => ({ url: "https://magpie.example/gateway/", apiKey: "private-key", timeoutMs: 1_000 });
  const read = createHistoryReader(config, async (url, init) => {
    assert.equal(String(url), "https://magpie.example/gateway/v1/magpie/usage/requests?period=7d&via=through&offset=100&limit=100");
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer private-key");
    assert.equal(init?.redirect, "error");
    return Response.json({ offset: 100, total: 106, rows: [
      { ...base, agent: "custom-agent", agentName: " Lab\nAgent ", t: "2026-11-20T11:16:00+08:00", served: "private-key",
        providerAccount: "private-account", session: "private-session", input: "private-prompt" },
      { ...base, agent: "claude", agentName: "  ", providerName: "Same upstream", source: "" },
      { ...base, agent: "opencode", providerName: "Same upstream" },
      { ...base, agent: "private-key", agentName: 42 },
      base,
      { ...base, source: "local" },
    ] });
  });
  const result = await read({ period: "7d", offset: 100, limit: 100, source: "through" });
  assert.equal(result.state, "ready");
  assert.equal(result.offset, 100);
  assert.equal(result.total, 106);
  assert.deepEqual(result.rows.map((row) => row.agent), ["Lab Agent", "Claude Code", "OpenCode", "[已隐藏]", "Codex"]);
  assert.deepEqual(result.rows.map((row) => row.time), [Date.parse("2026-11-20T11:16:00+08:00"), ...Array(4).fill(Date.parse(base.t))]);
  assert.equal(result.rows[0].model, "[已隐藏]");
  assert.match(result.rows[0].account ?? "", /^#[a-f0-9]{6}$/);
  assert.doesNotMatch(JSON.stringify(result), /private-/);
  const denied = createHistoryReader(config, async () => new Response("private details", { status: 403 }));
  assert.deepEqual(await denied({ period: "today", offset: 0 }), { state: "forbidden" });
});

test("uses period totals across pages and subtracts unknown prompt tokens from the cache denominator", async () => {
  const totals = {
    calls: 180, input: 100, output: 20, cache_read: 70, cache_write: 30,
    cache_unknown: 50, cost: 8.75, unpriced: 4,
  };
  const time = "2025-01-02T13:00:00+08:00";
  const unknownTime = "2025-01-02T14:00:00+08:00";
  const clockSkew = new Date(Date.now() + 45_000).toISOString();
  const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const read = createHistoryReader(async () => ({ url: "http://127.0.0.1:3425/", timeoutMs: 1_000 }), async (url) => {
    const query = new URL(String(url)).searchParams;
    assert.equal(query.has("via"), false);
    return Response.json({
      ...totals, through: totals,
      rows: [base], total: 182, offset: Number(query.get("offset")),
      bucket: "hour",
      series: [
        { ...totals, time, by: { byAgent: "private-dimensions" } },
        { ...totals, time: unknownTime, input: 50, cache_read: 0, cache_write: 0, cache_unknown: 50 },
        { ...totals, time: clockSkew },
        { ...totals, time: future },
      ],
    });
  });
  const first = getHistory.output.parse(await read({ period: "today", offset: 0 }));
  const next = getHistory.output.parse(await read({ period: "today", offset: 50, limit: 50 }));
  assert.equal(first.state, "ready");
  assert.equal(next.state, "ready");
  assert.equal(next.total, 182);
  assert.equal(next.offset, 50);
  assert.deepEqual(first.overview, next.overview);
  assert.deepEqual(first.overview?.totals, {
    requests: 180, input: 100, output: 20, cacheRead: 70, cacheWrite: 30,
    tokens: 220, cacheHit: 70 / 150, costUsd: 8.75, unpriced: 4,
  });
  assert.equal(first.overview?.bucket, "hour");
  assert.deepEqual(first.overview?.series.map((point) => [point.time, point.cacheHit]),
    [[time, 70 / 150], [unknownTime, undefined], [clockSkew, 70 / 150]]);
  assert.doesNotMatch(JSON.stringify(first), /private-dimensions/);
});

test("preserves the request list when gateway totals are missing or include direct calls", async () => {
  const page = { rows: [base], offset: 0, total: 1 };
  const totals = { calls: 50, input: 500, output: 100, cache_read: 100, cache_write: 0, cost: 1 };
  for (const response of [page, { ...page, ...totals, through: { ...totals, calls: 1 } }]) {
    const result = await projectHistory(response, undefined, undefined, "through");
    assert.equal(result.state, "ready");
    assert.equal(result.rows.length, 1);
    assert.equal(result.overview, undefined);
  }
});

test("requests the selected scope while keeping the full period's source counts and the selected chart", async () => {
  const through = { calls: 7, input: 90, output: 10, cache_read: 4, cache_write: 1, cost: 2 };
  const direct = { calls: 2, input: 20, output: 11, cache_read: 8, cache_write: 2, cost: 0.5 };
  const reported = { calls: 3, input: 11, output: 6, cache_read: 0, cache_write: 0, cost: 0 };
  const all = { calls: 12, input: 121, output: 27, cache_read: 12, cache_write: 3, cost: 2.5 };
  const sources = {
    all: { requests: 12, tokens: 163 }, through: { requests: 7, tokens: 105 },
    direct: { requests: 2, tokens: 41 }, reported: { requests: 3, tokens: 17 },
  };
  const local = { ...base, source: "log" };
  const app = { ...base, source: "reported" };
  const time = "2025-01-02T13:00:00+08:00";
  for (const [source, totals, rows, expected] of [
    [undefined, all, [base, local, app], ["gateway", "local", "reported"]],
    ["all", all, [base, local, app], ["gateway", "local", "reported"]],
    ["through", through, [base], ["gateway"]],
    ["direct", direct, [local], ["local"]],
    ["reported", reported, [app], ["reported"]],
  ] as const) {
    const read = createHistoryReader(async () => ({ url: "https://magpie.example/", timeoutMs: 1_000 }), async (url) => {
      const query = new URL(String(url)).searchParams;
      assert.deepEqual(query.getAll("via"), !source || source === "all" ? [] : [source]);
      return Response.json({
        offset: 0, total: totals.calls, rows, ...totals, through, direct,
        reported: { calls: 3, input: 11, output: 6 },
        bucket: "day", series: [{ ...totals, time }],
      });
    });
    const input = getHistory.input.parse({ period: "7d", offset: 0, source });
    const page = getHistory.output.parse(await read(input));
    assert.equal(page.state, "ready");
    assert.deepEqual(page.rows.map((row) => row.source), expected);
    assert.deepEqual(page.sources, sources);
    assert.equal(page.overview?.totals.requests, totals.calls);
    assert.equal(page.overview?.totals.tokens, sources[source ?? "all"].tokens);
    assert.deepEqual(page.overview?.series, [{ ...page.overview?.totals, time }]);
  }
  assert.equal(getHistory.input.safeParse({ period: "7d", offset: 0, source: "log" }).success, false);
});

test("filters mixed pages from older gateways and withholds mismatched overviews independently of source counts", async () => {
  const totals = { calls: 6, input: 60, output: 0, cache_read: 0, cache_write: 0, cost: 0 };
  const blocks = { through: totals, direct: totals, reported: totals };
  const mixed = [base, { ...base, source: "" }, { ...base, source: "log" }, { ...base, source: "reported" }];
  for (const [source, expected, matching] of [
    ["through", ["gateway", "gateway"], mixed.slice(0, 2)],
    ["direct", ["local"], [mixed[2]]],
    ["reported", ["reported"], [mixed[3]]],
  ] as const) {
    for (const data of [{ rows: mixed }, { rows: matching, calls: 18 }, { rows: matching, input: 180 }]) {
      const result = await projectHistory({ offset: 0, total: 18, ...totals, ...blocks, ...data }, undefined, undefined, source);
      assert.equal(result.state, "ready");
      assert.deepEqual(result.rows.map((row) => row.source), expected);
      assert.equal(result.overview, undefined);
      assert.deepEqual(result.sources?.all, { requests: 18, tokens: 180 });
    }
  }
});

test("decodes sparse source totals without top-level totals and rejects unsafe or malformed breakdowns", async () => {
  const page = { offset: 0, total: 2, rows: [base], through: { calls: 1, input: 1 }, direct: { calls: 1 } };
  const sparse = await projectHistory(page);
  assert.equal(sparse.state, "ready");
  assert.deepEqual(sparse.sources, {
    all: { requests: 2, tokens: 1 }, through: { requests: 1, tokens: 1 },
    direct: { requests: 1, tokens: 0 }, reported: { requests: 0, tokens: 0 },
  });
  assert.equal(sparse.overview, undefined);
  for (const invalid of [
    { through: undefined }, { direct: { calls: -1 } }, { reported: { calls: 1.5 } },
    { through: { calls: 1, input: Number.MAX_SAFE_INTEGER, output: 1 } },
    { direct: { calls: 1, cache_read: Number.MAX_SAFE_INTEGER } },
    { reported: { calls: Number.MAX_SAFE_INTEGER } },
  ]) {
    const result = await projectHistory({ ...page, ...invalid });
    assert.equal(result.state, "ready");
    assert.equal(result.rows.length, 1);
    assert.equal(result.sources, undefined);
  }
});

test("projects local session labels and masked accounts without gateway-only fields", async () => {
  const local = {
    t: base.t, source: "log", agent: "agy", provider: "session-unknown", providerName: "Local session",
    model: "local-model", status: 0, access: "api", ep: "/v1/responses", ws: true,
    host: "host as private-host", providerAccount: "private-account",
  };
  const email = "lily@example.net";
  const result = await projectHistory({ offset: 0, total: 5, rows: [
    local,
    { ...local, signed_in: { id: "private-id", name: " Signed in " }, session_provider: "Other", session_account: email },
    { ...local, signed_in: { id: 1 }, session_provider: "private-key", agent: "opencode", err: "private-error" },
    { ...local, agentName: "Custom Agent", session_provider: "Vendor", served: "served", canceled: true },
    { ...base, source: "reported", providerAccount: email, access: "api", ep: "/v1/responses" },
  ] }, "private-key");
  assert.equal(result.state, "ready");
  const [unknown, signed, failed, canceled, app] = result.rows;
  assert.deepEqual(unknown, {
    time: Date.parse(base.t), source: "local", agent: "Antigravity CLI", provider: "", model: "local-model", outcome: "completed",
  });
  assert.equal(signed.provider, "Signed in");
  assert.match(signed.account ?? "", /^li•• #[a-f0-9]{6}$/);
  assert.equal(failed.agent, "OpenCode");
  assert.equal(failed.provider, "[已隐藏]");
  assert.equal(failed.outcome, "failed");
  assert.equal(canceled.agent, "Custom Agent");
  assert.equal(canceled.provider, "Vendor");
  assert.equal(canceled.model, "served");
  assert.equal(canceled.outcome, "canceled");
  assert.equal(app.account, signed.account);
  assert.equal(app.provider, "Codex");
  assert.equal(app.access, "api");
  assert.equal(app.protocol?.upstream, "Responses");
  assert.doesNotMatch(JSON.stringify(result), /private-|example\.net|lily|session-unknown|Local session/);
});

test("links local Antigravity CLI and Claude Desktop sessions by provider alias only when unique", async () => {
  const session = "b9b6711c-2451-4a52-8d00-4f1d8a5b8782";
  const local = { ...base, source: "log", agent: "agy", session };
  const entry = (id: string, provider: string, sessionId = session) => ({
    agent: { id, title: id, persistence: { provider, sessionId } },
  });
  const result = await projectHistory({ offset: 0, total: 3, rows: [
    local, { ...local, agent: "claude-desktop" }, { ...local, session: "duplicate" },
  ] }, undefined, async () => ({
    entries: [
      entry("other", "codex"), entry("ag", "antigravity"), entry("desktop", "claude"),
      entry("first", "antigravity", "duplicate"), entry("second", "antigravity", "duplicate"),
    ],
    pageInfo: { nextCursor: null },
  }));
  assert.equal(result.state, "ready");
  assert.deepEqual(result.rows.map((row) => row.session), [
    { agentId: "ag", title: "ag" }, { agentId: "desktop", title: "desktop" }, undefined,
  ]);
  assert.equal(JSON.stringify(result).includes(session), false);
});

test("links plugin sessions by native and wrapped IDs within each provider", async () => {
  const session = "8a4008c8-e2ed-4b10-bdd2-ddc80d121817";
  const envelope = { version: 1, data: { sessionId: session } };
  const wrapped = `plugin:${JSON.stringify(envelope)}`;
  const local = { t: base.t, source: "log", agent: "agy", session };
  const identity = { provider: "antigravity", sessionId: wrapped };
  const result = await projectHistory({ offset: 0, total: 3, rows: [
    local, { ...local, session: wrapped }, { ...local, agent: "hermes" },
  ] }, undefined, async () => ({
    entries: [
      { agent: { id: "ag", title: "Antigravity", runtimeInfo: identity,
        persistence: { ...identity, metadata: { pluginProviderPersistence: envelope } } } },
      { agent: { id: "hm", title: "Hermes", runtimeInfo: { provider: "hermes", sessionId: wrapped }, persistence: null } },
    ],
    pageInfo: { nextCursor: null },
  }));
  assert.equal(result.state, "ready");
  assert.deepEqual(result.rows.map((row) => row.session?.agentId), ["ag", "ag", "hm"]);
  assert.equal(JSON.stringify(result).includes(session), false);
});

test("links metadata-only plugin sessions and rejects native IDs shared by different agents", async () => {
  const local = { t: base.t, source: "log", agent: "agy" };
  const provider = "antigravity";
  const entry = (id: string, sessionId: string) => {
    const envelope = { version: 1, data: { sessionId, label: id } };
    const identity = { provider, sessionId: `plugin:${JSON.stringify(envelope)}` };
    return { agent: { id, title: id, runtimeInfo: identity, persistence: identity } };
  };
  const result = await projectHistory({ offset: 0, total: 3, rows: [
    { ...local, session: "metadata" }, { ...local, session: "shared" }, { ...local, session: "wrapped" },
  ] }, undefined, async () => ({
    entries: [
      { agent: { id: "only", title: "Metadata", persistence: {
        provider, sessionId: null, metadata: { pluginProviderPersistence: { version: 1, data: { sessionId: "metadata" } } },
      } } },
      entry("first", "shared"), entry("second", "shared"), entry("wire", "wrapped"),
    ],
    pageInfo: { nextCursor: null },
  }));
  assert.equal(result.state, "ready");
  assert.deepEqual(result.rows.map((row) => row.session?.agentId), ["only", undefined, "wire"]);
});

test("skips malformed and oversized plugin envelopes without losing other session links", async () => {
  const oversized = 'plugin:{"version":1,"data":{"sessionId":"oversized"}}'.padEnd(4_097);
  const valid = 'plugin:{"version":1,"data":{"sessionId":"valid"}}'.padEnd(4_096);
  const rows = ["oversized", "valid", oversized].map((session) => ({ t: base.t, source: "log", agent: "agy", session }));
  const result = await projectHistory({ offset: 0, total: rows.length, rows }, undefined, async () => ({
    entries: ["plugin:{invalid", oversized, valid].map((sessionId, i) => ({
      agent: { id: String(i), title: null, persistence: { provider: "antigravity", sessionId } },
    })),
    pageInfo: { nextCursor: null },
  }));
  assert.equal(result.state, "ready");
  assert.deepEqual(result.rows.map((row) => row.session?.agentId), [undefined, "2", "1"]);
});

test("links only unique native sessions on the selected host and reads their current Paseo titles", async () => {
  const body = { offset: 0, total: 7, rows: [
    { ...base, native_session: "native", session: "override", title: "Codex original title" },
    { ...base, agent: "claude", native_session: "native" },
    { ...base, agent: "opencode", native_session: "native" },
    { ...base, session: "archived" },
    { ...base, native_session: "duplicate" },
    { ...base, native_session: "unknown", session: "override" },
    { ...base, session: "other-provider" },
  ] };
  const live = (id: string, sessionId: string, title: string, provider = "codex") => ({
    agent: { id, title, runtimeInfo: { provider, sessionId }, persistence: null },
  });
  let title = "Paseo first title";
  const cursors: (string | undefined)[] = [];
  const list: NonNullable<Parameters<typeof projectHistory>[2]> = async ({ filter, page }) => {
    assert.deepEqual(filter, { includeArchived: true, includeBackground: true });
    cursors.push(page.cursor);
    return page.cursor ? {
      entries: [
        live("first", "native", title),
        live("claude-shared", "native", "Claude shared ID", "claude"),
        { agent: { id: "open", title: "OpenCode title", persistence: { provider: "opencode", sessionId: "native" } } },
        live("another-copy", "duplicate", "Second duplicate"),
        { agent: { id: "old", title: "Archived in Paseo", persistence: { provider: "codex", sessionId: "stored", nativeHandle: "archived" } } },
      ],
      pageInfo: { nextCursor: null },
    } : {
      entries: [
        live("unrelated", "override", "Wrong conversation"),
        live("original-copy", "duplicate", "First duplicate"),
        live("claude", "other-provider", "Claude conversation", "claude"),
      ],
      pageInfo: { nextCursor: "second" },
    };
  };
  const before = await projectHistory(body, undefined, list);
  assert.equal(before.state, "ready");
  assert.equal(before.rows[0].session?.title, title);
  title = "Renamed in Paseo";
  const after = await projectHistory(body, undefined, list);
  assert.equal(after.state, "ready");
  assert.deepEqual(after.rows.map((row) => row.session), [
    { agentId: "first", title }, { agentId: "claude-shared", title: "Claude shared ID" },
    { agentId: "open", title: "OpenCode title" }, { agentId: "old", title: "Archived in Paseo" }, undefined, undefined, undefined,
  ]);
  assert.deepEqual(cursors, [undefined, "second", undefined, "second"]);
  assert.doesNotMatch(JSON.stringify(after), /native|Codex original title|Wrong conversation/);
});

test("a Paseo directory error leaves Claude Code performance history available", async () => {
  const result = await projectHistory({
    offset: 0, total: 1, rows: [{ ...base, agent: "claude", native_session: "private-session" }],
  }, undefined, async () => { throw new Error("private directory details"); });
  assert.equal(result.state, "ready");
  assert.equal(result.rows[0].ttftMs, 8_700);
  assert.equal(result.rows[0].session, undefined);
  assert.doesNotMatch(JSON.stringify(result), /private-/);
});

test("rejects mismatched pagination and cancels an oversized streamed history response", async () => {
  const config = async () => ({ url: "https://example.test/", timeoutMs: 500 });
  const readMismatch = createHistoryReader(config, async () => Response.json({ offset: 0, total: 10, rows: [] }));
  assert.deepEqual(await readMismatch({ period: "7d", offset: 1 }), { state: "unavailable" });
  let cancelled = false;
  const endpoint = new ReadableStream<Uint8Array>({
    pull(controller) { controller.enqueue(new Uint8Array(2 * 1024 * 1024 + 1)); },
    cancel() { cancelled = true; },
  });
  // Node accepts a Web stream body. React Native's ambient Response declaration omits it.
  const body = endpoint as unknown as ConstructorParameters<typeof Response>[0];
  const readOversize = createHistoryReader(config, async () => new Response(body));
  assert.deepEqual(await readOversize({ period: "7d", offset: 0 }), { state: "unavailable" });
  assert.equal(cancelled, true);
});

test("accepts only the empty clamp to an out-of-range final offset", async () => {
  const config = async () => ({ url: "https://magpie.example/", timeoutMs: 1_000 });
  const variants = [
    [{ offset: 9, total: 9, rows: [] }, { state: "ready", rows: [], offset: 9, total: 9 }],
    [{ offset: 9, total: 9, rows: [base] }, { state: "unavailable" }],
    [{ offset: 9, total: 10, rows: [] }, { state: "unavailable" }],
    [{ offset: 11, total: 11, rows: [] }, { state: "unavailable" }],
    [{ offset: 10, total: 11, rows: Array(51).fill(base) }, { state: "unavailable" }],
  ] as const;
  for (const [body, result] of variants) {
    const read = createHistoryReader(config, async () => Response.json(body));
    assert.deepEqual(await read({ period: "today", offset: 10, limit: 50 }), result);
  }
});

test("discards old gateway HTTP states and cancels history on switch or unload", async () => {
  for (const status of [403, 404, 503]) {
    let generation = 1;
    const read = createHistoryReader(async () => ({ url: "https://magpie.example/", timeoutMs: 1_000, generation }), async () => {
      generation++;
      return new Response(null, { status });
    }, undefined, () => generation);
    assert.deepEqual(await read({ period: "today", offset: 0 }), { state: "unavailable" });
  }
  for (const reason of ["switch", "unload"]) {
    const version = new AbortController();
    const lifetime = new AbortController();
    let started!: (signal: AbortSignal) => void;
    const entered = new Promise<AbortSignal>((resolve) => { started = resolve; });
    const read = createHistoryReader(async () => ({ url: "https://magpie.example/", timeoutMs: 15_000, generation: 1 }),
      async (_url, options) => {
        started(options!.signal!);
        return new Promise<Response>(() => {});
      }, undefined, () => 1, { lifetime: lifetime.signal, configSignal: () => version.signal });
    const pending = read({ period: "7d", offset: 0 });
    const signal = await entered;
    (reason === "switch" ? version : lifetime).abort();
    assert.equal(signal.aborted, true);
    assert.deepEqual(await pending, { state: "unavailable" });
  }
});

test("caches complete session scans until expiry, refresh or disposal", async () => {
  let now = 0;
  let scans = 0;
  const sessions = createHistorySessions(() => now);
  const read = createHistoryReader(async () => ({ url: "https://magpie.example/", timeoutMs: 1_000 }),
    async () => Response.json({ total: 1, offset: 0, rows: [{ ...base, native_session: "fixture" }] }), sessions.rows);
  const list = async () => ({
    entries: [{ agent: { id: "fixture-agent", title: `Scan ${++scans}`, persistence: { provider: "codex", sessionId: "fixture" } } }],
    pageInfo: { nextCursor: null },
  });
  const input = { period: "today", offset: 0 } as const;
  const title = async (refresh?: boolean) => {
    const result = await read({ ...input, refresh }, list);
    return result.state === "ready" ? result.rows[0].session?.title : undefined;
  };
  assert.equal(await title(), "Scan 1");
  now += 5_000;
  assert.equal(await title(), "Scan 1");
  assert.equal(await title(true), "Scan 2");
  now += 10_000;
  assert.equal(await title(), "Scan 3");
  sessions.dispose();
  assert.equal(await title(), undefined);
  assert.equal(scans, 3);
});

test("shares an in-flight directory scan and withholds links when its page budget cannot prove uniqueness", async () => {
  const sessions = createHistorySessions();
  const config = async () => ({ url: "https://example.test/", timeoutMs: 500 });
  const read = createHistoryReader(config, async (url) => Response.json({
    offset: Number(new URL(String(url)).searchParams.get("offset")),
    total: 2, rows: [{ ...base, native_session: "fixture" }],
  }), sessions.rows);
  let calls = 0;
  let complete!: () => void;
  const pause = new Promise<void>((resolve) => { complete = resolve; });
  const list: NonNullable<Parameters<typeof projectHistory>[2]> = async ({ page, timeout }) => {
    calls++;
    assert.ok(timeout! > 0 && timeout! <= 1_500);
    if (!page.cursor) await pause;
    return {
      entries: page.cursor ? [] : [{
        agent: { id: "first", title: "First", persistence: { provider: "codex", sessionId: "fixture" } },
      }],
      pageInfo: { nextCursor: String(Number(page.cursor ?? "0") + 1) },
    };
  };
  const first = read({ period: "7d", offset: 0 }, list);
  const second = read({ period: "7d", offset: 1 }, list);
  while (calls === 0) await new Promise<void>((resolve) => setImmediate(resolve));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(calls, 1);
  complete();
  for (const page of await Promise.all([first, second])) {
    assert.equal(page.state, "ready");
    assert.equal(page.rows[0].session, undefined);
  }
  assert.equal(calls, 50);
  sessions.dispose();
});

test("projects the Magpie ledger columns with their original usage and cost semantics", async () => {
  const result = await projectHistory({
    offset: 0,
    total: 5,
    accounts: [{ id: "custom-account", name: "Work subscription" }],
    rows: [
      { ...base, req: "auto/alias", providerAccount: "custom-account", access: "subscription",
        ep: "/private/chat/completions → /private/responses", ws: true, in: 452, cache_read: 250_624,
        cache_write: 2_000, cost: 0.0261, priced: true, credits: 0 },
      { ...base, served: undefined, host: "private.example as lily@example.net", in: 0, out: 0,
        cache_read: 100, cache_write: 0, cost: 0, priced: true },
      { ...base, providerAccount: "lily@example.net", in: 44, cache_unknown: true, cost: 6, priced: false, credits: 1.5 },
      { ...base, in: 400, cache_read: 0, cache_write: 100, access: "unknown", ep: "/private/non-model", cost: 4 },
      { ...base, in: 0, cache_read: 0, cache_write: 0, ws: true, cost: -1, priced: true, credits: null },
    ],
  });
  assert.equal(result.state, "ready");
  const [priced, free, unknownCache, miss, emptyPrompt] = result.rows;
  assert.equal(priced.requestedModel, "auto/alias");
  assert.equal(priced.model, "served-model");
  assert.equal(priced.account, "Work subscription");
  assert.equal(priced.access, "subscription");
  assert.deepEqual(priced.protocol, { client: "Chat", upstream: "Responses", websocket: true });
  assert.equal(priced.inputTokens, 452);
  assert.equal(priced.outputTokens, 600);
  assert.equal(priced.cacheHit, 250_624 / (452 + 250_624 + 2_000));
  assert.equal(priced.costUsd, 0.0261);
  assert.equal(priced.credits, 0);
  assert.equal(free.model, "alias");
  assert.equal(free.requestedModel, undefined);
  assert.equal(free.inputTokens, 0);
  assert.equal(free.outputTokens, 0);
  assert.equal(free.cacheHit, 1);
  assert.equal(free.costUsd, 0);
  assert.match(free.account ?? "", /^li•• #[a-f0-9]{6}$/);
  assert.equal(unknownCache.account, free.account);
  assert.equal(unknownCache.cacheHit, undefined);
  assert.equal(unknownCache.costUsd, undefined);
  assert.equal(unknownCache.credits, 1.5);
  assert.equal(miss.cacheHit, 0);
  assert.equal(miss.costUsd, undefined);
  assert.equal(miss.access, undefined);
  assert.equal(miss.protocol, undefined);
  assert.equal(emptyPrompt.cacheHit, undefined);
  assert.equal(emptyPrompt.costUsd, undefined);
  assert.equal(emptyPrompt.protocol, undefined);
  assert.doesNotMatch(JSON.stringify(result), /custom-account|example|\/private/);
});
