import assert from "node:assert/strict";
import { test } from "node:test";
import { createTrafficReader, isLoopbackGateway, matchTraffic } from "./traffic.ts";
import { createRouteReader, createRouteWatcher } from "./route.ts";
import { type RouteState, type SessionRoute } from "../shared/route.ts";

const session = "synthetic-native-session";
const route: SessionRoute = {
  id: 15, time: "2026-01-01T00:00:00Z", asked: "group/requested",
  model: "vendor/actual", done: false, tries: [{ model: "vendor/actual", done: false }],
};
const row = {
  id: route.id, time: route.time, session, model: route.asked, provider: "vendor", done: false,
  bytes: 12, contentAt: 1000, tries: [{ id: "synthetic-account", model: "actual", done: false }],
  order: [{ id: "synthetic-account", provider: "vendor" }],
  account: "account@example.test", private: "secret-trace-text",
};
const trace = (rows: unknown[] = [row]) => ({ object: "trace", routes: rows });
const config = { url: "http://127.0.0.1:3425/prefix/", timeoutMs: 100, apiKey: "synthetic-key" };
const input = { agentId: "test-agent", workspaceId: "test-workspace" };
const agent = { workspaceId: input.workspaceId, provider: "codex", sessionId: session, archived: false };

test("copies only counters from the exact session, request ID, time and attempted model", () => {
  const result = matchTraffic(trace(), session, route);
  assert.equal(result.bytes, 12);
  assert.equal(result.contentAt, 1000);
  assert.equal(result.model, route.model);
  for (const privateValue of ["account@example.test", "secret-trace-text", "synthetic-account", session]) {
    assert.equal(JSON.stringify(result).includes(privateValue), false);
  }
});

test("never matches another session, reused request ID, old timestamp or an advanced fallback", () => {
  for (const patch of [
    { session: "another-session" }, { id: 99 }, { time: "2026-01-02T00:00:00Z" },
    { model: "other/request" }, { done: true }, { tries: [] },
    { tries: [{ id: "synthetic-account", model: "different-model", done: false }] },
    { tries: [{ id: "synthetic-account", model: "actual", done: true }] },
    { order: [{ id: "synthetic-account", provider: "different-vendor" }] },
  ]) {
    assert.equal(matchTraffic(trace([{ ...row, ...patch }]), session, route), route);
  }
});

test("a matching trace's omitted zero stays distinct from unavailable telemetry", () => {
  assert.equal(matchTraffic(trace([{ ...row, bytes: undefined, contentAt: undefined }]), session, route).bytes, 0);
  for (const body of [null, { routes: [row] }, trace([]), trace([{ ...row, bytes: -1 }]),
    trace([{ ...row, bytes: "12" }]), trace([{ ...row, bytes: 1.5 }])]) {
    assert.equal(matchTraffic(body, session, route).bytes, undefined);
  }
  assert.equal(matchTraffic(trace([null, { ...row, id: 1 }, row]), session, route).bytes, 12);
});

test("conflicting counters from equally matching trace rows leave bytes unavailable", () => {
  assert.equal(matchTraffic(trace([row, { ...row, bytes: 13 }]), session, route), route);
  assert.equal(matchTraffic(trace([row, { ...row, bytes: undefined }]), session, route), route);
  assert.equal(matchTraffic(trace([row, { ...row }]), session, route).bytes, 12);
  assert.equal(matchTraffic(trace([row, { ...row, bytes: 13, model: "another-model" }]), session, route).bytes, 12);
});

test("fallback seat providers use order, then left, then the route's provider", () => {
  assert.equal(matchTraffic(trace([{ ...row, order: [], left: row.order }]), session, route).bytes, 12);
  assert.equal(matchTraffic(trace([{ ...row, order: [] }]), session, route).bytes, 12);
  assert.equal(matchTraffic(trace([{ ...row, order: [{ id: "synthetic-account", provider: "" }] }]), session, route).bytes, undefined);
});

test("full traces are queried only on a loopback gateway", async () => {
  for (const url of ["http://localhost:3425/", "http://127.0.0.1:3425/", "http://127.1.2.3/", "http://[::1]:3425/"]) {
    assert.equal(isLoopbackGateway(url), true);
  }
  const read = createTrafficReader(async () => { throw new Error("must not query trace"); });
  for (const url of ["https://magpie.example.test/", "http://192.168.1.20:3425/", "http://localhost.example.test/", "http://127.0.0.1.example.test/"]) {
    assert.equal(isLoopbackGateway(url), false);
    assert.equal(await read({ ...config, url }, session, route, new AbortController().signal), route);
  }
});

test("uses the configured key and proxy prefix, blocks redirects, and cools down refused telemetry", async () => {
  let calls = 0;
  const read = createTrafficReader(async (url, options) => {
    calls++;
    assert.equal(String(url), "http://127.0.0.1:3425/prefix/v1/magpie/trace");
    assert.equal(new Headers(options?.headers).get("authorization"), `Bearer ${config.apiKey}`);
    assert.equal(options?.redirect, "error");
    return new Response("private gateway refusal", { status: 403 });
  });
  for (let n = 0; n < 2; n++) assert.equal(await read(config, session, route, new AbortController().signal), route);
  assert.equal(calls, 1);
  await read({ ...config, apiKey: "changed-key" }, session, route, new AbortController().signal);
  assert.equal(calls, 2);
});

test("retries transient trace failures earlier than permission failures and missing endpoints", async () => {
  for (const status of [401, 403, 404, 503, undefined]) {
    let now = 0;
    let calls = 0;
    const read = createTrafficReader(async () => {
      if (++calls > 1) return Response.json(trace());
      if (status === undefined) throw new Error("connection failed");
      return new Response(null, { status });
    }, () => now);
    const signal = new AbortController().signal;
    const cooldown = status === 401 || status === 403 || status === 404 ? 30_000 : 2_500;
    assert.equal(await read(config, session, route, signal), route);
    now = cooldown - 1;
    assert.equal(await read(config, session, route, signal), route);
    now++;
    assert.equal((await read(config, session, route, signal)).bytes, 12);
    assert.equal(calls, 2);
    read.clear();
  }
});

test("session route byte telemetry takes precedence and does not need the local trace", async () => {
  let calls = 0;
  const read = createTrafficReader(async () => { calls++; return Response.json(trace()); });
  const direct = { ...route, bytes: 0 };
  assert.equal(await read(config, session, direct, new AbortController().signal), direct);
  assert.equal(calls, 0);
});

test("a cancelled trace request aborts and never replaces the known route", async () => {
  const controller = new AbortController();
  let cancelled = false;
  const read = createTrafficReader(async (_url, options) => new Promise((_resolve, reject) => {
    options?.signal?.addEventListener("abort", () => { cancelled = true; reject(new Error("aborted")); }, { once: true });
    controller.abort();
  }));
  assert.equal(await read(config, session, route, controller.signal), route);
  assert.equal(cancelled, true);
});

test("concurrent watchers share the same trace and retain independent cancellation", async () => {
  const first = new AbortController();
  const second = new AbortController();
  let now = 0;
  let calls = 0;
  let requestSignal: AbortSignal | null | undefined;
  let respond!: (response: Response) => void;
  const read = createTrafficReader(async (_url, init) => {
    requestSignal = init?.signal;
    calls++;
    if (calls > 1) return Response.json(trace([{ ...row, bytes: 24 }]));
    return new Promise<Response>((resolve) => { respond = resolve; });
  }, () => now);
  const a = read(config, session, route, first.signal);
  const b = read(config, session, route, second.signal);
  first.abort();
  assert.equal(await a, route);
  assert.equal(requestSignal?.aborted, false);
  respond(Response.json(trace()));
  assert.equal((await b).bytes, row.bytes);
  assert.equal((await read(config, session, route, second.signal)).bytes, row.bytes);
  assert.equal(calls, 1);
  now += 401;
  assert.equal((await read(config, session, route, second.signal)).bytes, 24);
  assert.equal(calls, 2);
  read.clear();
});

test("late trace replies are discarded if the agent changes its native session", async () => {
  let current = agent;
  const read = createRouteReader({
    resolve: async () => current, config: async () => config,
    request: async (url) => {
      if (String(url).includes("/trace")) {
        current = { ...agent, sessionId: "replacement-native-session" };
        return Response.json(trace());
      }
      return Response.json({ session, seq: 1, route });
    },
  });
  const result = await read(input, new AbortController().signal);
  assert.equal(result.state.route, null);
  assert.equal(result.state.state, "connecting");
});

test("the default timeout keeps trace bytes live and restores long polling after completion", async () => {
  const controller = new AbortController();
  let now = 0;
  const counters = [12, 2048, 3145728];
  const queries: [string | null, string | null][] = [];
  const intervals: number[] = [];
  const request: typeof fetch = async (url) => {
    const target = new URL(String(url));
    const done = now >= 1_000;
    if (target.pathname.endsWith("/trace")) {
      return Response.json(trace([{ ...row, done, bytes: counters[Math.min(2, now / 500)] }]));
    }
    queries.push([target.searchParams.get("after"), target.searchParams.get("wait")]);
    if (queries.length === 4) controller.abort();
    return Response.json({ session, seq: done ? 2 : 1, route: { ...route, done } });
  };
  const states: RouteState[] = [];
  const watch = createRouteWatcher({
    resolve: async () => agent, config: async () => ({ ...config, timeoutMs: 15_000 }),
    request, traffic: createTrafficReader(request, () => now),
    pause: async (interval) => { intervals.push(interval); now += interval; },
  });
  await watch(input, { signal: controller.signal, push: async (state) => { states.push(state); } });
  assert.deepEqual(queries, [[null, null], [null, null], [null, null], ["2", "2"]]);
  assert.deepEqual(intervals, [500, 500, 1_000]);
  assert.deepEqual(states.map((state) => state.route?.bytes), counters);
  assert.ok(states.every((state) => state.route?.model === "vendor/actual"));
});

test("unavailable optional trace preserves session routing and never fabricates zero bytes", async () => {
  const read = createRouteReader({
    resolve: async () => agent, config: async () => config,
    request: async (url) => String(url).includes("/trace")
      ? new Response("private trace failure", { status: 500 }) : Response.json({ session, seq: 1, route }),
  });
  const result = await read(input, new AbortController().signal);
  assert.equal(result.state.state, "ready");
  assert.equal(result.state.route?.model, "vendor/actual");
  assert.equal(result.state.route?.bytes, undefined);
});
