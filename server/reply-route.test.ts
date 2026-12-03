import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginHookContext, PluginHookPayload } from "@getpaseo/plugin/server";
import { finalReplyId, matchReplyRoute, recordReplyRoute } from "./reply-route.ts";
import type { ReplyRoute } from "../shared/reply-route.ts";

test("a plugin row can follow the final reply without hiding it or masking a newer turn", () => {
  const reply = { turnId: "turn-a", item: { type: "assistant_message", text: "Done", messageId: "msg_final" } } as const;
  const footer = { item: { type: "plugin", id: "timing", pluginId: "timing", kind: "turn-time", version: 1, data: {} } } as const;
  assert.equal(finalReplyId([reply, footer], "turn-a"), "msg_final");
  assert.equal(finalReplyId([reply, footer, { turnId: "turn-b", item: { type: "user_message", text: "Continue" } }], "turn-a"), undefined);
});

const route = {
  agent: "claude", session: "session-a", responseId: "msg_answer", done: true, status: 200,
  provider: "first", order: [{ id: "private-seat-a", provider: "first" }],
  left: [{ id: "private-seat-b", provider: "second" }],
  tries: [
    { id: "private-seat-a", model: "requested", done: true, status: 429, fail: "private upstream error" },
    { id: "private-seat-b", model: "alias", served: "actual-model", done: true, status: 200 },
  ],
};
const trace = (...routes: unknown[]) => ({ object: "trace", routes });

test("matches the exact final reply even when another request finished later", () => {
  const data = trace(
    { ...route, responseId: "msg_tool_call" },
    route,
    { ...route, responseId: "msg_newest" },
    { ...route, session: "session-b" },
  );
  assert.deepEqual(matchReplyRoute(data, "session-a", "msg_answer"), {
    provider: "second", model: "actual-model", attempts: [
      { route: "first/requested", status: 429, failed: true },
      { route: "second/actual-model", status: 200, failed: false },
    ],
  });
});

test("does not attribute auxiliary, unfinished, canceled, or ambiguous requests", () => {
  for (const data of [
    trace({ ...route, kind: "title" }),
    trace({ ...route, subagentId: "helper" }),
    trace({ ...route, for: "title" }),
    trace({ ...route, parentSession: "parent" }),
    trace({ ...route, subagent: true }),
    trace({ ...route, done: false }),
    trace({ ...route, canceled: true }),
    trace({ ...route, status: 503 }),
    trace({ ...route, tries: [{ ...route.tries[1], status: 302 }] }),
    trace({ ...route, tries: [{ ...route.tries[1], status: undefined }] }),
    trace({ ...route, responseId: "msg_other" }),
    trace({ ...route, agent: "codex" }),
    trace(route, route),
    trace(route, { ...route, tries: null }),
  ]) {
    assert.equal(matchReplyRoute(data, "session-a", "msg_answer"), null);
  }
});

test("a short timeout reserves work for the indexed Codex turn and final identity check", async () => {
  const { context, saved, reads } = hookContext();
  const key = "fixture-gateway-key";
  const request = { provider: `provider\n${key}`, model: `model\u007f${key}`,
    attempts: [{ route: `provider/${key}\t${"x".repeat(330)}`, failed: false }] };
  const fallback: ReplyRoute = { ...request, requests: [{ ...request, phase: "model" }], turnOnly: true };
  let probe: AbortSignal | undefined;
  await recordReplyRoute(payload, context, async () => ({ url: "http://localhost/", timeoutMs: 100, apiKey: key }), {
    readReply: async (_session, _message, signal) => {
      probe = signal;
      return new Promise(() => {});
    },
    findTurn: async (session, messageId, signal) => {
      assert.equal(session, "native");
      assert.equal(messageId, "answer");
      assert.equal(probe?.aborted, true);
      assert.equal(signal.aborted, false);
      return "native-turn";
    },
    readTurn: async (_session, index) => {
      assert.equal(index, "native-turn");
      return fallback;
    },
  });
  assert.equal(reads(), 2);
  assert.equal(saved.length, 1);
  for (const route of [saved[0], ...saved[0].requests!]) {
    assert.equal(route.provider, "provider [已隐藏]");
    assert.equal(route.model, "model [已隐藏]");
    assert.ok(route.attempts[0].route.length <= 300);
    assert.doesNotMatch(route.attempts[0].route, /fixture-gateway-key|\p{Cc}/u);
  }
});

const payload: PluginHookPayload<"agent.turn.after"> = {
  agent: { id: "fixture", provider: "codex", workspaceId: null, parentAgentId: null, cwd: "/", title: null, background: false, metadata: {} },
  turnId: "turn-a",
  outcome: { kind: "completed" },
};

function hookContext() {
  const saved: ReplyRoute[] = [];
  let reads = 0;
  const context = {
    signal: new AbortController().signal,
    paseo: {
      agents: {
        ref: () => ({
          runtimeInfo: { sessionId: "native" },
          timeline: {
            refetch: async () => {
              reads++;
              return { entries: [{ turnId: "turn-a", item: { type: "assistant_message", text: "Done", messageId: "answer" } }] };
            },
            append: async ({ data }: { data: ReplyRoute }) => { saved.push(data); },
          },
        }),
      },
    },
  } as unknown as PluginHookContext;
  return { context, saved, reads: () => reads };
}

test("keeps the exact Codex reply when the optional Bridge refresh finds nothing", async () => {
  const { context, saved, reads } = hookContext();
  const exact = { provider: "fixture", model: "actual", attempts: [{ route: "fixture/actual", failed: false }] };
  const anchored: ReplyRoute = { ...exact, requests: [{ ...exact, phase: "reply" }] };
  let attempts = 0;
  await recordReplyRoute(payload, context, async () => ({ url: "http://localhost/", timeoutMs: 100 }), {
    pause: async () => {},
    readReply: async (session, messageId) => {
      assert.equal(session, "native");
      assert.equal(messageId, "answer");
      return ++attempts === 1 ? anchored : null;
    },
  });
  assert.equal(attempts, 2);
  assert.equal(reads(), 2);
  assert.deepEqual(saved, [anchored]);
});

test("bounds optional reply work and reserves a final timeline check for an anchored result", async () => {
  const { context, saved, reads } = hookContext();
  const exact = { provider: "fixture", model: "actual", attempts: [{ route: "fixture/actual", failed: false }] };
  const anchored: ReplyRoute = { ...exact, requests: [{ ...exact, phase: "reply" }] };
  let workSignal: AbortSignal | undefined;
  await recordReplyRoute(payload, context, async () => ({ url: "http://localhost/", timeoutMs: 120 }), {
    pause: async (_ms, signal) => {
      workSignal = signal;
      await new Promise<void>(() => {});
    },
    readReply: async () => anchored,
  });
  assert.equal(workSignal?.aborted, true);
  assert.equal(reads(), 2);
  assert.deepEqual(saved, [anchored]);
});
