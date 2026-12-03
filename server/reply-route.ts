import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { PluginHookContext, PluginHookPayload } from "@getpaseo/plugin/server";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import { z } from "zod";
import { replyRouteKind, type ReplyRoute } from "../shared/reply-route.ts";
import { readCodexReplyRoute, readCodexTurnRoutes, sanitizeReplyRoute } from "./codex-reply-route.ts";
import { findCodexTurn } from "./codex-turn.ts";
import { readConfig } from "./config.ts";
import { fetchTrace, isLoopbackGateway, traceSchema } from "./traffic.ts";
import { abortable, combineSignals, readBoundedJson, throwIfAborted } from "./budget.ts";

const seat = z.object({ id: z.string(), provider: z.string() });
const traceReplySchema = z.object({
  agent: z.string(),
  session: z.string(),
  responseId: z.string().optional(),
  done: z.boolean(),
  canceled: z.boolean().optional(),
  error: z.string().optional(),
  status: z.number().int().optional(),
  provider: z.string(),
  order: z.array(seat),
  left: z.array(seat).optional(),
  tries: z.array(z.object({
    id: z.string(),
    model: z.string().optional(),
    served: z.string().optional(),
    done: z.boolean(),
    status: z.number().int().optional(),
    error: z.string().optional(),
    fail: z.string().optional(),
  })),
});
const auxiliaryFields = ["kind", "sub", "subagentId", "for", "parentSession", "subagent"];

function isSuccess(status: number | undefined) {
  return status !== undefined && status >= 200 && status < 300;
}

export function matchReplyRoute(body: unknown, session: string, messageId: string, key?: string): ReplyRoute | null {
  if (!session || !messageId) return null;
  const trace = traceSchema.safeParse(body);
  if (!trace.success) return null;

  let row: z.infer<typeof traceReplySchema> | undefined;
  for (const value of trace.data.routes) {
    if (!value || typeof value !== "object" || !("agent" in value && "session" in value && "responseId" in value)
      || value.agent !== "claude" || value.session !== session || value.responseId !== messageId) continue;
    const metadata = value as Record<string, unknown>;
    if (auxiliaryFields.some((field) => metadata[field])) continue;
    const candidate = traceReplySchema.safeParse(value);
    if (!candidate.success || row) return null;
    row = candidate.data;
  }
  if (!row?.done || row.canceled || row.error || !isSuccess(row.status)) return null;
  const seats = [...row.order, ...(row.left ?? [])];
  const attempts = row.tries.slice(-30).map((attempt) => ({
    provider: seats.find(({ id }) => id === attempt.id)?.provider ?? row.provider,
    model: attempt.served || attempt.model,
    status: attempt.status,
    failed: !attempt.done || Boolean(attempt.error || attempt.fail)
      || (attempt.status !== undefined && !isSuccess(attempt.status)),
  }));
  const last = attempts.at(-1);
  if (!last?.provider || !last.model || last.failed || !isSuccess(last.status)) return null;

  return sanitizeReplyRoute({
    provider: last.provider,
    model: last.model,
    attempts: attempts.map((attempt) => ({
      route: attempt.model ? `${attempt.provider}/${attempt.model}` : attempt.provider,
      ...(attempt.status === undefined ? {} : { status: attempt.status }),
      failed: attempt.failed,
    })),
  }, key);
}

export function finalReplyId(
  entries: readonly { item: AgentTimelineItem; turnId?: string | null }[], turnId: string,
): string | undefined {
  const latest = entries.findLast((entry) => entry.item.type !== "plugin");
  if (latest?.turnId !== turnId) return;
  const reply = entries.findLast(({ item, turnId: entryTurn }) =>
    entryTurn === turnId
      && (item.type === "tool_call" || (item.type === "assistant_message" && item.text.trim())),
  )?.item;
  if (reply?.type === "assistant_message") return reply.messageId;
}

export async function recordReplyRoute(
  { agent, turnId, outcome }: PluginHookPayload<"agent.turn.after">,
  { paseo, signal }: PluginHookContext,
  loadConfig = readConfig,
  {
    readReply = readCodexReplyRoute,
    findTurn = findCodexTurn,
    readTurn = readCodexTurnRoutes,
    pause = (ms, signal) => delay(ms, undefined, { signal }),
    currentGeneration,
  }: {
    readReply?: typeof readCodexReplyRoute;
    findTurn?: typeof findCodexTurn;
    readTurn?: typeof readCodexTurnRoutes;
    pause?: (ms: number, signal: AbortSignal) => Promise<void>;
    currentGeneration?: () => number;
  } = {},
) {
  if ((agent.provider !== "claude" && agent.provider !== "codex") || !turnId || outcome.kind !== "completed") return;
  const started = Date.now();
  const deadline = new AbortController();
  let timer = setTimeout(() => deadline.abort(), 2_000);
  let workTimer: ReturnType<typeof setTimeout> | undefined;
  let bridgeTimer: ReturnType<typeof setTimeout> | undefined;
  const lifetime = combineSignals([signal, deadline.signal]);

  try {
    throwIfAborted(lifetime);
    const config = await abortable(loadConfig(), lifetime);
    if (!isLoopbackGateway(config.url)) return;
    const remaining = started + Math.min(config.timeoutMs, 2_000) - Date.now();
    if (remaining <= 0) return;
    clearTimeout(timer);
    timer = setTimeout(() => deadline.abort(), remaining);
    const ref = paseo.agents.ref(agent.id);
    const latestReplyId = async () => {
      throwIfAborted(lifetime);
      // Other turn-end hooks can append rows without a turn ID before ours runs.
      const page = await abortable(ref.timeline.refetch({ direction: "tail", limit: 20 }), lifetime);
      return finalReplyId(page.entries, turnId);
    };
    const work = new AbortController();
    const workMs = Math.max(1, remaining - Math.min(150, remaining / 4));
    workTimer = setTimeout(() => work.abort(), workMs);
    const workSignal = combineSignals([work.signal, lifetime]);
    const codex = agent.provider === "codex";
    const bridge = new AbortController();
    const bridgeMs = Math.max(1, workMs - Math.min(400, workMs / 2));
    const bridgeDeadline = Date.now() + bridgeMs;
    if (codex) bridgeTimer = setTimeout(() => bridge.abort(), bridgeMs);
    const probeSignal = codex ? combineSignals([bridge.signal, workSignal]) : workSignal;
    const messageId = await latestReplyId();
    if (!messageId) return;
    const session = ref.runtimeInfo?.sessionId;
    if (!session || workSignal.aborted) return;

    let route: ReplyRoute | null = null;
    // The reply can complete before Magpie closes the trace or runs its response hook.
    const waits = codex ? [0, 150, 350, 750] : [0, 150, 350];
    for (const wait of waits) {
      if (probeSignal.aborted || (codex && wait > 0 && Date.now() + wait >= bridgeDeadline)) break;
      if (codex) {
        try {
          if (wait) await abortable(pause(wait, probeSignal), probeSignal);
          route = await abortable(readReply(session, messageId, probeSignal), probeSignal);
        } catch (error) {
          if (probeSignal.aborted) break;
          throw error;
        }
        if (!route) continue;
        // Completion hooks can index an earlier request after the final one.
        if (route.requests) {
          try {
            await abortable(pause(650, workSignal), workSignal);
            const refreshed = await abortable(readReply(session, messageId, workSignal), workSignal);
            if (refreshed?.requests && refreshed.requests.length >= route.requests.length
              && refreshed.provider === route.provider && refreshed.model === route.model
              && JSON.stringify(refreshed.attempts) === JSON.stringify(route.attempts)) route = refreshed;
          } catch {
            // The anchored route is already safe to use.
          }
        }
        break;
      }
      if (wait) await abortable(pause(wait, workSignal), workSignal);
      const response = await abortable(fetchTrace(config, workSignal, fetch), workSignal);
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        return;
      }
      route = matchReplyRoute(await readBoundedJson(response, 8 * 1024 * 1024, workSignal), session, messageId, config.apiKey);
      if (route) break;
    }
    if (!route && codex && !workSignal.aborted) {
      const nativeTurn = await abortable(findTurn(session, messageId, workSignal), workSignal);
      if (nativeTurn) route = await abortable(readTurn(session, nativeTurn, workSignal), workSignal) ?? null;
    }
    if (!route || lifetime.aborted) return;
    if (await latestReplyId() !== messageId || ref.runtimeInfo?.sessionId !== session || lifetime.aborted) return;
    if (config.generation !== undefined && currentGeneration && config.generation !== currentGeneration()) return;

    const id = createHash("sha256").update(turnId).update("\0").update(messageId).digest("hex");
    const data = codex ? sanitizeReplyRoute(route, config.apiKey) : route;
    await abortable(ref.timeline.append({ type: "plugin", id, kind: replyRouteKind, version: 1, data }), lifetime);
  } catch {
    // The route is optional. Suppress fetch bodies, credentials and SDK error payloads.
  } finally {
    clearTimeout(timer);
    clearTimeout(workTimer);
    clearTimeout(bridgeTimer);
  }
}
