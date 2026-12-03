import { defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

const text = z.string();
export const routeTrySchema = z.object({
  model: text,
  effort: text.optional(),
  tier: text.optional(),
  tier_served: text.optional(),
  done: z.boolean(),
  status: z.number().int().optional(),
  fail: text.optional(),
  ms: z.number().nonnegative().optional(),
});

export const routeSchema = z.object({
  id: z.number().int(),
  time: z.iso.datetime({ offset: true }),
  kind: text.optional(),
  asked: text,
  asked_effort: text.optional(),
  asked_tier: text.optional(),
  group: text.optional(),
  model: text.optional(),
  effort: text.optional(),
  tier: text.optional(),
  tier_served: text.optional(),
  served: text.optional(),
  tries: z.array(routeTrySchema),
  done: z.boolean(),
  status: z.number().int().optional(),
  error: text.optional(),
  ms: z.number().nonnegative().optional(),
  ttft_ms: z.number().nonnegative().optional(),
  bytes: z.number().int().nonnegative().safe().optional(),
  contentAt: z.number().int().nonnegative().safe().optional(),
});

export const routeInputSchema = z.object({
  agentId: z.string().min(1).max(200),
  workspaceId: z.string().min(1).max(200),
}).strict();

export const routeStateCodeSchema = z.enum([
  "connecting",
  "session_changed",
  "waiting_session",
  "waiting_route",
  "active",
  "completed",
  "unsupported_provider",
  "unavailable",
  "unauthorized",
  "unsupported_gateway",
  "gateway_error",
  "timeout",
  "offline",
  "invalid_response",
  "incompatible_gateway",
  "session_mismatch",
  "disconnected",
  "unknown",
]);

export const routeStateSchema = z.object({
  state: z.enum([
    "connecting", "waiting_session", "waiting_route", "ready",
    "unsupported", "unavailable", "error",
  ]),
  code: routeStateCodeSchema.optional(),
  status: z.number().int().optional(),
  message: text,
  route: routeSchema.nullable(),
});

export const watchRoute = defineSubscription({
  name: "route.watch",
  input: routeInputSchema,
  event: routeStateSchema,
});

export type SessionRoute = z.infer<typeof routeSchema>;
export type RouteInput = z.infer<typeof routeInputSchema>;
export type RouteState = z.infer<typeof routeStateSchema>;
export type RouteStateCode = z.infer<typeof routeStateCodeSchema>;

export const connectingRoute: RouteState = {
  state: "connecting", code: "connecting", message: "正在关联当前会话…", route: null,
};

export function supportsRoute(provider: string): boolean {
  return provider === "codex" || provider === "claude";
}

export function routeFailed(route: SessionRoute): boolean {
  return Boolean(route.error) || (route.done && (route.status ?? 0) >= 400);
}

export const ROUTE_WAITING_AFTER_MS = 5_000;
export const ROUTE_STALLED_AFTER_MS = 20_000;

export type ActiveRouteStatus = "requesting" | "waiting" | "stalled";

export function activeRouteStatus(route: SessionRoute, now: number): ActiveRouteStatus {
  if (route.contentAt === undefined) return "requesting";
  const quietFor = Math.max(0, now - route.contentAt);
  if (quietFor >= ROUTE_STALLED_AFTER_MS) return "stalled";
  if (quietFor >= ROUTE_WAITING_AFTER_MS) return "waiting";
  return "requesting";
}
