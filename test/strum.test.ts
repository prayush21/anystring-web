import assert from "node:assert/strict";
import { test } from "node:test";
import { StrumDetector, fieldFor, velocityForSpeed } from "../src/strum.ts";

const field = fieldFor(1280, 720);

test("a fast downward sweep crosses all six strings in order", () => {
  const det = new StrumDetector(field);
  det.observe("R:8", { x: 640, y: 200 }, 0);
  const hits = det.observe("R:8", { x: 650, y: 520 }, 1 / 30);
  assert.deepEqual(
    hits.map((h) => h.string),
    [0, 1, 2, 3, 4, 5],
  );
  assert.ok(hits.every((h) => h.direction === "down"));
});

test("an up sweep plays high E first", () => {
  const det = new StrumDetector(field);
  det.observe("R:8", { x: 640, y: 520 }, 0);
  const hits = det.observe("R:8", { x: 640, y: 200 }, 1 / 30);
  assert.equal(hits[0].string, 5);
  assert.ok(hits.every((h) => h.direction === "up"));
});

test("crossings outside the string span or too slow are ignored", () => {
  const det = new StrumDetector(field);
  det.observe("R:8", { x: 100, y: 200 }, 0);
  assert.equal(det.observe("R:8", { x: 100, y: 520 }, 1 / 30).length, 0);
  const slow = new StrumDetector(field);
  slow.observe("R:8", { x: 640, y: field.ys[2] - 1 }, 0);
  assert.equal(slow.observe("R:8", { x: 640, y: field.ys[2] + 1 }, 1).length, 0);
});

test("each string has a 40 ms refractory window", () => {
  const det = new StrumDetector(field);
  const y = field.ys[0];
  det.observe("R:8", { x: 640, y: y - 30 }, 0);
  assert.equal(det.observe("R:8", { x: 640, y: y + 30 }, 0.016).length, 1);
  assert.equal(det.observe("R:8", { x: 640, y: y - 30 }, 0.032).length, 0);
  assert.equal(det.observe("R:8", { x: 640, y: y + 30 }, 0.1).length, 1);
});

test("a tip that disappeared does not strum on its first frame back", () => {
  const det = new StrumDetector(field);
  det.observe("R:8", { x: 640, y: 200 }, 0);
  det.keepOnly(new Set());
  assert.equal(det.observe("R:8", { x: 640, y: 520 }, 0.5).length, 0);
});

test("velocity follows the gamma curve", () => {
  assert.equal(velocityForSpeed(0.8), 20);
  assert.equal(velocityForSpeed(100), 127);
  assert.ok(velocityForSpeed(4) > 20 && velocityForSpeed(4) < 127);
});
