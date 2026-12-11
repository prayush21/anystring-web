// AudioWorklet processor: renders the Karplus-Strong synth in 128-sample quanta (2.7 ms
// at 48 kHz), the same block size as the Python app. Events arrive over the port and take
// effect at the next quantum. process() allocates nothing in steady state.
import { KarplusStrong, type SynthEvent } from "./ks.ts";

declare const sampleRate: number;
declare function registerProcessor(name: string, ctor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

type Msg = SynthEvent | { kind: "probe" };

const MASTER_GAIN = 0.8;
const CLIP_KNEE = 0.8;
const PROBE_HZ = 1000;
const PROBE_S = 0.04;

class KsProcessor extends AudioWorkletProcessor {
  private ks = new KarplusStrong(sampleRate);
  private mono = new Float32Array(128);
  private queue: Msg[] = [];
  private probeLeft = 0;
  private probePhase = 0;

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<Msg>) => this.queue.push(e.data);
  }

  process(_in: Float32Array[][], outputs: Float32Array[][]): boolean {
    for (const m of this.queue) {
      if (m.kind === "probe") this.probeLeft = Math.round(PROBE_S * sampleRate);
      else this.ks.handle(m);
    }
    this.queue.length = 0;
    const out = outputs[0];
    const n = out[0].length;
    if (this.mono.length !== n) this.mono = new Float32Array(n);
    this.ks.render(this.mono);
    for (let i = 0; i < n; i++) {
      let x = this.mono[i] * MASTER_GAIN;
      if (this.probeLeft > 0) {
        x += 0.5 * Math.sin(this.probePhase);
        this.probePhase += (2 * Math.PI * PROBE_HZ) / sampleRate;
        this.probeLeft--;
      }
      // Soft clip above the knee (identity below), as in audio/output.py.
      const a = Math.abs(x);
      if (a > CLIP_KNEE) x = Math.sign(x) * (CLIP_KNEE + (1 - CLIP_KNEE) * Math.tanh((a - CLIP_KNEE) / (1 - CLIP_KNEE)));
      this.mono[i] = x;
    }
    for (const ch of out) ch.set(this.mono);
    return true;
  }
}

registerProcessor("karplus-strong", KsProcessor);
