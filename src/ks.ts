// Karplus-Strong plucked-string synth, six voices (string 0 = low E). A port of
// anystring/audio/synth.py: the same 5-tap loop kernel (two-point average convolved with
// a 3rd-order Lagrange fractional delay, solved per note so the pitch is exact), the same
// velocity-to-brightness excitation and the same raised-cosine damp. It runs inside an
// AudioWorklet, so render() allocates nothing.

export const NUM_STRINGS = 6;
const TAPS = 5;
const RING = 4096; // power of two, > longest period (C1 ~ 1468 samples at 48 kHz) + taps
const MASK = RING - 1;
const NOISE_LEN = 1 << 16;
const NOISE_STRIDE = 7919;
const NOISE_STRING_OFFSET = 10_007;
const SILENCE_RMS = 1e-5;
const MIDI_MIN = 24;
const MIDI_MAX = 108;

export interface KsOptions {
  decay: number; // loop gain per period (config ks_decay)
  brightnessMin: number;
  brightnessMax: number;
  voiceGain: number;
  darkCutoffHz: number;
  dampMs: number;
  dampFadeFraction: number;
}

export const DEFAULT_KS: KsOptions = {
  decay: 0.996,
  brightnessMin: 0.2,
  brightnessMax: 0.9,
  voiceGain: 0.35,
  darkCutoffHz: 600,
  dampMs: 30,
  dampFadeFraction: 2 / 3,
};

export type SynthEvent =
  | { kind: "on"; string: number; midi: number; velocity: number }
  | { kind: "damp"; string: number }
  | { kind: "all_off" };

export function midiToHz(midi: number): number {
  return 440 * 2 ** ((midi - 69) / 12);
}

function lagrange3(d: number): number[] {
  return [
    (-(d - 1) * (d - 2) * (d - 3)) / 6,
    (d * (d - 2) * (d - 3)) / 2,
    (-d * (d - 1) * (d - 3)) / 2,
    (d * (d - 1) * (d - 2)) / 6,
  ];
}

function averaged(l: number[]): number[] {
  // np.convolve([0.5, 0.5], l)
  const h = new Array<number>(TAPS).fill(0);
  for (let i = 0; i < l.length; i++) {
    h[i] += 0.5 * l[i];
    h[i + 1] += 0.5 * l[i];
  }
  return h;
}

/** Integer delay M and loop kernel h for fundamental f0 (see loop_design in synth.py). */
export function loopDesign(f0: number, sampleRate: number, decay: number): [number, number[]] {
  const period = sampleRate / f0;
  const m = Math.floor(period - 1.5);
  const w = (2 * Math.PI * f0) / sampleRate;
  let d = period - m - 0.5;
  for (let it = 0; it < 6; it++) {
    const h = averaged(lagrange3(d));
    let re = 0;
    let im = 0;
    for (let k = 0; k < TAPS; k++) {
      re += h[k] * Math.cos(w * k);
      im -= h[k] * Math.sin(w * k);
    }
    const tau = -Math.atan2(im, re) / w;
    d += period - m - tau;
  }
  return [m, averaged(lagrange3(d)).map((x) => x * decay)];
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class KarplusStrong {
  readonly sampleRate: number;
  private readonly opt: KsOptions;
  private readonly m = new Int32Array(128);
  private readonly h = new Float64Array(128 * TAPS);
  private readonly dark = new Float32Array(NOISE_LEN + RING);
  private readonly diff = new Float32Array(NOISE_LEN + RING);
  private readonly fade: Float32Array;
  private readonly ring = new Float32Array(NUM_STRINGS * RING);
  private readonly pos = new Int32Array(NUM_STRINGS);
  private readonly active = new Uint8Array(NUM_STRINGS);
  private readonly note = new Int32Array(NUM_STRINGS);
  private readonly fadePos = new Int32Array(NUM_STRINGS).fill(-1);
  private readonly plucks = new Int32Array(NUM_STRINGS);

  constructor(sampleRate = 48_000, opt: KsOptions = DEFAULT_KS) {
    this.sampleRate = sampleRate;
    this.opt = opt;
    for (let n = 0; n < 128; n++) {
      let f = n;
      while (f < MIDI_MIN) f += 12;
      while (f > MIDI_MAX) f -= 12;
      const [m, h] = loopDesign(midiToHz(f), sampleRate, opt.decay);
      this.m[n] = m;
      for (let k = 0; k < TAPS; k++) this.h[n * TAPS + k] = h[k];
    }
    // Excitation: white noise and a one-pole lowpassed copy at equal RMS.
    const rnd = mulberry32(0x5eed);
    const a = Math.exp((-2 * Math.PI * opt.darkCutoffHz) / sampleRate);
    let y = 0;
    let sw = 0;
    let sd = 0;
    const white = new Float32Array(this.dark.length);
    for (let i = 0; i < white.length; i++) {
      white[i] = rnd() * 2 - 1;
      y = (1 - a) * white[i] + a * y;
      this.dark[i] = y;
      sw += white[i] * white[i];
      sd += y * y;
    }
    const g = Math.sqrt(sw / sd);
    for (let i = 0; i < white.length; i++) {
      this.dark[i] *= g;
      this.diff[i] = white[i] - this.dark[i];
    }
    const nFade = Math.max(1, Math.round((opt.dampFadeFraction * opt.dampMs * sampleRate) / 1000));
    this.fade = new Float32Array(nFade);
    for (let i = 0; i < nFade; i++) this.fade[i] = 0.5 * (1 + Math.cos((Math.PI * i) / nFade));
  }

  isActive(s: number): boolean {
    return this.active[s] === 1;
  }

  handle(ev: SynthEvent): void {
    if (ev.kind === "on") this.pluck(ev.string, ev.midi, ev.velocity);
    else if (ev.kind === "damp") this.damp(ev.string);
    else for (let s = 0; s < NUM_STRINGS; s++) this.damp(s);
  }

  private pluck(s: number, midi: number, velocity: number): void {
    const m = this.m[midi];
    const span = m + TAPS - 1;
    const o = (s * NOISE_STRING_OFFSET + this.plucks[s] * NOISE_STRIDE) % NOISE_LEN;
    this.plucks[s]++;
    const t = (velocity - 1) / 126;
    const b = this.opt.brightnessMin + (this.opt.brightnessMax - this.opt.brightnessMin) * t;
    const base = s * RING;
    const p = this.pos[s];
    let mean = 0;
    for (let i = 0; i < span; i++) mean += this.dark[o + i] + b * this.diff[o + i];
    mean /= span;
    const gain = (this.opt.voiceGain * velocity) / 127;
    for (let i = 0; i < span; i++) {
      const v = this.dark[o + i] + b * this.diff[o + i] - mean;
      this.ring[base + ((p - span + i) & MASK)] = v * gain;
    }
    this.note[s] = midi;
    this.active[s] = 1;
    this.fadePos[s] = -1;
  }

  private damp(s: number): void {
    if (this.active[s] && this.fadePos[s] < 0) this.fadePos[s] = 0;
  }

  /** Overwrites out with the next mono samples (before master gain). */
  render(out: Float32Array): void {
    out.fill(0);
    const n = out.length;
    for (let s = 0; s < NUM_STRINGS; s++) {
      if (!this.active[s]) continue;
      const base = s * RING;
      const note = this.note[s];
      const m = this.m[note];
      const h0 = this.h[note * TAPS];
      const h1 = this.h[note * TAPS + 1];
      const h2 = this.h[note * TAPS + 2];
      const h3 = this.h[note * TAPS + 3];
      const h4 = this.h[note * TAPS + 4];
      let p = this.pos[s];
      let fp = this.fadePos[s];
      let energy = 0;
      for (let i = 0; i < n; i++) {
        const r = p - m;
        // y[n] = sum_k h[k] * y[n - M - k]
        const y =
          h0 * this.ring[base + (r & MASK)] +
          h1 * this.ring[base + ((r - 1) & MASK)] +
          h2 * this.ring[base + ((r - 2) & MASK)] +
          h3 * this.ring[base + ((r - 3) & MASK)] +
          h4 * this.ring[base + ((r - 4) & MASK)];
        this.ring[base + (p & MASK)] = y;
        p = (p + 1) & MASK;
        if (fp >= 0) {
          out[i] += fp < this.fade.length ? y * this.fade[fp] : 0;
          fp++;
        } else {
          out[i] += y;
          energy += y * y;
        }
      }
      this.pos[s] = p;
      this.fadePos[s] = fp;
      const silent = fp < 0 && energy < n * SILENCE_RMS * SILENCE_RMS;
      if (fp >= this.fade.length || silent) {
        this.active[s] = 0;
        this.fadePos[s] = -1;
        this.ring.fill(0, base, base + RING);
      }
    }
  }
}
