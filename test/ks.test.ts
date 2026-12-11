import assert from "node:assert/strict";
import { test } from "node:test";
import { KarplusStrong, loopDesign, midiToHz } from "../src/ks.ts";

const SR = 48_000;

function renderSeconds(ks: KarplusStrong, seconds: number): Float32Array {
  const out = new Float32Array(Math.round(seconds * SR));
  const block = new Float32Array(128);
  for (let i = 0; i + 128 <= out.length; i += 128) {
    ks.render(block);
    out.set(block, i);
  }
  return out;
}

/** Fundamental by autocorrelation peak with parabolic interpolation. */
function pitchHz(x: Float32Array, f0Guess: number): number {
  const lo = Math.floor((SR / f0Guess) * 0.8);
  const hi = Math.ceil((SR / f0Guess) * 1.2);
  const ac = (lag: number) => {
    let s = 0;
    for (let i = 0; i + lag < x.length; i++) s += x[i] * x[i + lag];
    return s;
  };
  let best = lo;
  let bestV = -Infinity;
  for (let lag = lo; lag <= hi; lag++) {
    const v = ac(lag);
    if (v > bestV) [best, bestV] = [lag, v];
  }
  const a = ac(best - 1);
  const c = ac(best + 1);
  const shift = (0.5 * (a - c)) / (a - 2 * bestV + c);
  return SR / (best + shift);
}

test("loop design gives a loop delay equal to the period", () => {
  for (const midi of [40, 45, 52, 64, 67]) {
    const f0 = midiToHz(midi);
    const [m, h] = loopDesign(f0, SR, 1);
    const w = (2 * Math.PI * f0) / SR;
    let re = 0;
    let im = 0;
    h.forEach((hk, k) => {
      re += hk * Math.cos(w * k);
      im -= hk * Math.sin(w * k);
    });
    const tau = -Math.atan2(im, re) / w;
    assert.ok(Math.abs(m + tau - SR / f0) < 1e-6, `midi ${midi}`);
  }
});

test("plucked notes sound at equal-tempered pitch (within 3 cents)", () => {
  for (const midi of [40, 48, 55, 64]) {
    const ks = new KarplusStrong(SR);
    ks.handle({ kind: "on", string: 2, midi, velocity: 100 });
    const x = renderSeconds(ks, 0.5).subarray(4800);
    const f = pitchHz(x, midiToHz(midi));
    const cents = 1200 * Math.log2(f / midiToHz(midi));
    assert.ok(Math.abs(cents) < 3, `midi ${midi}: ${cents.toFixed(2)} cents`);
  }
});

test("damp silences a string within damp_ms", () => {
  const ks = new KarplusStrong(SR);
  ks.handle({ kind: "on", string: 0, midi: 40, velocity: 127 });
  renderSeconds(ks, 0.1);
  ks.handle({ kind: "damp", string: 0 });
  const after = renderSeconds(ks, 0.05);
  const tail = after.subarray(Math.round(0.03 * SR));
  assert.ok(tail.every((v) => v === 0));
  assert.equal(ks.isActive(0), false);
});

test("louder velocity is louder and a note decays to silence", () => {
  const rms = (vel: number) => {
    const ks = new KarplusStrong(SR);
    ks.handle({ kind: "on", string: 1, midi: 45, velocity: vel });
    const x = renderSeconds(ks, 0.2);
    return Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);
  };
  assert.ok(rms(127) > 2 * rms(40));
  const ks = new KarplusStrong(SR);
  ks.handle({ kind: "on", string: 5, midi: 64, velocity: 127 });
  renderSeconds(ks, 20);
  assert.equal(ks.isActive(5), false);
});
