// Per-string crossing detection on six on-screen strings, following play/strum.py: a hit
// is a sign change of a fingertip's signed distance to a string between two frames, with
// the crossing point inside the string's span and the perpendicular speed above
// min_speed. Each string has its own 40 ms refractory window; there is no global
// cooldown, so a sweep plays the strings in order.
//
// This latency-test build has no racket: the strings are horizontal lines in the middle
// of the camera frame, and the "head length" unit is the string spread / 0.6, as in the
// Python app (strings sit at v -0.30..+0.30 head lengths).

export interface Point {
  x: number;
  y: number;
}

export interface StringField {
  x0: number; // pixel span of every string
  x1: number;
  ys: number[]; // pixel y of strings 0 (low E, top) .. 5 (high E, bottom)
  headLen: number; // pixels per head length
}

export interface Hit {
  string: number;
  direction: "down" | "up"; // down = low E toward high E (increasing y here)
  speed: number; // head lengths per second
  order: number; // crossing fraction between the two frames, for ordering a sweep
}

export interface StrumOptions {
  minSpeed: number; // head lengths/s
  refractoryS: number;
}

export const DEFAULT_STRUM: StrumOptions = { minSpeed: 0.8, refractoryS: 0.04 };

export function fieldFor(width: number, height: number): StringField {
  const top = height * 0.38;
  const bottom = height * 0.62;
  const ys = Array.from({ length: 6 }, (_, i) => top + ((bottom - top) * i) / 5);
  return { x0: width * 0.22, x1: width * 0.78, ys, headLen: (bottom - top) / 0.6 };
}

/** Tracks fingertips by key (e.g. "Left:8") and reports string crossings. */
export class StrumDetector {
  private prev = new Map<string, { p: Point; t: number }>();
  private lastHit: number[] = new Array(6).fill(-Infinity);

  private field: StringField;
  private readonly opt: StrumOptions;

  constructor(field: StringField, opt: StrumOptions = DEFAULT_STRUM) {
    this.field = field;
    this.opt = opt;
  }

  setField(field: StringField): void {
    this.field = field;
    this.prev.clear();
  }

  /** Forget tips not seen this frame (a lost hand must not strum when it returns). */
  keepOnly(keys: Set<string>): void {
    for (const k of this.prev.keys()) if (!keys.has(k)) this.prev.delete(k);
  }

  observe(key: string, p: Point, t: number): Hit[] {
    const last = this.prev.get(key);
    this.prev.set(key, { p, t });
    if (!last || t <= last.t) return [];
    const dt = t - last.t;
    const hits: Hit[] = [];
    const f = this.field;
    for (let i = 0; i < f.ys.length; i++) {
      const a = last.p.y - f.ys[i];
      const b = p.y - f.ys[i];
      if (a === 0 || Math.sign(a) === Math.sign(b)) continue;
      const frac = a / (a - b);
      const x = last.p.x + (p.x - last.p.x) * frac;
      if (x < f.x0 || x > f.x1) continue;
      const speed = Math.abs(p.y - last.p.y) / dt / f.headLen;
      if (speed < this.opt.minSpeed) continue;
      const tHit = last.t + dt * frac;
      if (tHit - this.lastHit[i] < this.opt.refractoryS) continue;
      this.lastHit[i] = tHit;
      hits.push({ string: i, direction: b > a ? "down" : "up", speed, order: frac });
    }
    return hits.sort((h1, h2) => h1.order - h2.order);
  }
}

export interface VelocityOptions {
  minVelocity: number;
  maxVelocity: number;
  gamma: number;
  speedAtMin: number;
  speedAtMax: number;
}

export const DEFAULT_VELOCITY: VelocityOptions = {
  minVelocity: 20,
  maxVelocity: 127,
  gamma: 1.6,
  speedAtMin: 0.8,
  speedAtMax: 8,
};

/** Perpendicular speed (head lengths/s) to MIDI velocity on a gamma curve (engine.py). */
export function velocityForSpeed(speed: number, v: VelocityOptions = DEFAULT_VELOCITY): number {
  const span = v.speedAtMax - v.speedAtMin;
  const x = Math.min(1, Math.max(0, span > 0 ? (speed - v.speedAtMin) / span : 1));
  const vel = v.minVelocity + (v.maxVelocity - v.minVelocity) * x ** v.gamma;
  return Math.min(127, Math.max(1, Math.round(vel)));
}

/** Chord voicings from config.py DEFAULT_CHORDS (null = string not played). */
export const CHORDS: [string, (number | null)[]][] = [
  ["C", [null, 48, 52, 55, 60, 64]],
  ["G", [43, 47, 50, 55, 59, 67]],
  ["Am", [null, 45, 52, 57, 60, 64]],
  ["F", [41, 48, 53, 57, 60, 65]],
];
