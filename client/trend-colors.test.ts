import assert from "node:assert/strict";
import { test } from "node:test";
import { createSafeDateTimeFormat } from "./format.ts";
import { parseRgb, trendColors } from "./trend-colors.ts";

test("parseRgb handles #RGB, #RGBA, #RRGGBB, #RRGGBBAA, rgb(), and rgba()", () => {
  assert.deepEqual(parseRgb("#111"), [17, 17, 17]);
  assert.deepEqual(parseRgb("#111f"), [17, 17, 17]);
  assert.deepEqual(parseRgb("#123456"), [18, 52, 86]);
  assert.deepEqual(parseRgb("#12345680"), [18, 52, 86]);
  assert.deepEqual(parseRgb("rgb(18, 24, 30)"), [18, 24, 30]);
  assert.deepEqual(parseRgb("rgba(255, 255, 255, 0.9)"), [255, 255, 255]);
  assert.deepEqual(parseRgb("rgb(20 25 30 / 0.8)"), [20, 25, 30]);
  assert.deepEqual(parseRgb("rgb(0%, 100%, 0%)"), [0, 255, 0]);
  assert.equal(parseRgb("not-a-color"), null);
});

test("trendColors picks dark palette for dark non-6-hex surfaces and light palette for light surfaces", () => {
  const providers = [{ id: "b" }, { id: "a" }];
  const darkHex6 = trendColors("#121212", providers);
  const darkHex3 = trendColors("#111", providers);
  const darkHex8 = trendColors("#121212ff", providers);
  const darkRgb = trendColors("rgb(18, 18, 18)", providers);
  const darkRgba = trendColors("rgba(12, 16, 20, 0.95)", providers);

  assert.deepEqual([...darkHex3.entries()], [...darkHex6.entries()]);
  assert.deepEqual([...darkHex8.entries()], [...darkHex6.entries()]);
  assert.deepEqual([...darkRgb.entries()], [...darkHex6.entries()]);
  assert.deepEqual([...darkRgba.entries()], [...darkHex6.entries()]);

  const lightHex3 = trendColors("#fff", providers);
  const lightRgb = trendColors("rgb(248, 248, 248)", providers);
  assert.deepEqual([...lightHex3.entries()], [...lightRgb.entries()]);
  assert.notEqual(darkHex6.get("a"), lightHex3.get("a"));
});

test("createSafeDateTimeFormat uses valid time zones and falls back cleanly on empty or invalid time zones", () => {
  const sample = Date.UTC(2026, 0, 15, 12, 30, 0);
  const utc = createSafeDateTimeFormat("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }, "UTC");
  assert.equal(utc.format(sample), "12:30");

  const emptyTz = createSafeDateTimeFormat("en-US", { month: "short", day: "numeric" }, "   ");
  assert.ok(emptyTz.format(sample).length > 0);

  const invalidTz = createSafeDateTimeFormat("en-US", { month: "short", day: "numeric" }, "Mars/Olympus_Mons");
  assert.ok(invalidTz.format(sample).length > 0);
});
