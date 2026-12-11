// Anystring web, latency-test build. Per camera frame (requestVideoFrameCallback):
// MediaPipe hand landmarks (GPU) -> fingertip string crossings -> note events posted to
// the Karplus-Strong AudioWorklet. Nothing sits on a network between strum and sound;
// every asset is served by this site.
import { FilesetResolver, HandLandmarker } from "@mediapipe/tasks-vision";
import workletUrl from "./ks-worklet.ts?worker&url";
import { CHORDS, StrumDetector, fieldFor, velocityForSpeed, type StringField } from "./strum.ts";
import { RollingStats } from "./stats.ts";

const TIPS = [8, 12]; // index and middle fingertips, as in play/strum.py
const BASE = import.meta.env.BASE_URL;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const startBtn = $<HTMLButtonElement>("start");
const statusEl = $("status");
const video = $<HTMLVideoElement>("cam");
const canvas = $<HTMLCanvasElement>("view");
const hud = $("hud");
const probeBox = $<HTMLInputElement>("probe");
const chordBar = $("chords");

let chord = 0;
const chordButtons = CHORDS.map(([name], i) => {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = name;
  b.onclick = () => setChord(i);
  chordBar.append(b);
  return b;
});
function setChord(i: number) {
  chord = i;
  chordButtons.forEach((b, j) => b.setAttribute("aria-pressed", String(i === j)));
}
setChord(0);

window.addEventListener("keydown", (e) => {
  if (e.key >= "1" && e.key <= "4") setChord(Number(e.key) - 1);
  if (e.key === "p") probeBox.checked = !probeBox.checked;
});

const stats = {
  frameGap: new RollingStats(60),
  frameAge: new RollingStats(60), // capture -> our callback
  infer: new RollingStats(60),
  noteAge: new RollingStats(50), // capture -> note posted to the audio thread
};

async function start() {
  startBtn.disabled = true;
  statusEl.textContent = "Starting sound…";
  try {
    // The audio context must start inside the click, or browsers keep it suspended.
    const ctx = new AudioContext({ latencyHint: "interactive", sampleRate: 48_000 });
    await ctx.audioWorklet.addModule(workletUrl);
    const synth = new AudioWorkletNode(ctx, "karplus-strong", { outputChannelCount: [2] });
    synth.connect(ctx.destination);
    await ctx.resume();

    statusEl.textContent = "Waiting for the camera…";
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 } },
    });
    video.srcObject = stream;
    await video.play();
    const track = stream.getVideoTracks()[0];

    statusEl.textContent = "Loading the hand model (about 8 MB, once)…";
    const fileset = await FilesetResolver.forVisionTasks(`${BASE}mediapipe-wasm`);
    const { hands, delegate } = await createHands(fileset);

    $("intro").hidden = true;
    $("stage").hidden = false;
    run(ctx, synth, hands, track, delegate);
  } catch (err) {
    console.error(err);
    statusEl.textContent = explain(err);
    startBtn.disabled = false;
  }
}

async function createHands(fileset: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>) {
  const make = (delegate: "GPU" | "CPU") =>
    HandLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: `${BASE}models/hand_landmarker.task`, delegate },
      runningMode: "VIDEO",
      numHands: 2,
    });
  try {
    return { hands: await make("GPU"), delegate: "GPU" };
  } catch (err) {
    console.warn("GPU hand model failed, using CPU", err);
    return { hands: await make("CPU"), delegate: "CPU" };
  }
}

function explain(err: unknown): string {
  const name = err instanceof DOMException ? err.name : "";
  if (name === "NotAllowedError") return "Camera access was blocked. Allow it in the address bar and try again.";
  if (name === "NotFoundError") return "No camera found.";
  if (name === "NotReadableError") return "The camera is in use by another app. Close it and try again.";
  return `Could not start: ${err instanceof Error ? err.message : String(err)}`;
}

function run(
  ctx: AudioContext,
  synth: AudioWorkletNode,
  hands: HandLandmarker,
  track: MediaStreamTrack,
  delegate: string,
) {
  const g = canvas.getContext("2d")!;
  let field: StringField | null = null;
  let detector: StrumDetector | null = null;
  let lastFrame = 0;
  let lastTs = 0;
  let flash = new Array<number>(6).fill(0);
  let hudAt = 0;

  const onFrame = (now: number, meta?: VideoFrameCallbackMetadata) => {
    const w = video.videoWidth;
    const h = video.videoHeight;
    if (w && h) {
      if (!field || canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        field = fieldFor(w, h);
        detector = detector ?? new StrumDetector(field);
        detector.setField(field);
      }
      // captureTime is in the performance.now() timebase where the browser offers it.
      const captured = meta?.captureTime ?? now;
      stats.frameAge.push(performance.now() - captured);
      if (lastFrame) stats.frameGap.push(captured - lastFrame);
      lastFrame = captured;

      const ts = Math.max(lastTs + 1, performance.now());
      lastTs = ts;
      const t0 = performance.now();
      const res = hands.detectForVideo(video, ts);
      stats.infer.push(performance.now() - t0);

      const seen = new Set<string>();
      const tips: { x: number; y: number }[] = [];
      let played = false;
      res.landmarks.forEach((lm, i) => {
        const side = res.handedness[i]?.[0]?.categoryName ?? String(i);
        for (const tip of TIPS) {
          const key = `${side}:${tip}`;
          const p = { x: lm[tip].x * w, y: lm[tip].y * h };
          seen.add(key);
          tips.push(p);
          for (const hit of detector!.observe(key, p, captured / 1000)) {
            const midi = CHORDS[chord][1][hit.string];
            if (midi === null) continue;
            synth.port.postMessage({ kind: "on", string: hit.string, midi, velocity: velocityForSpeed(hit.speed) });
            flash[hit.string] = now;
            played = true;
          }
        }
      });
      detector!.keepOnly(seen);
      if (played) {
        if (probeBox.checked) synth.port.postMessage({ kind: "probe" });
        stats.noteAge.push(performance.now() - captured);
      }

      draw(g, w, h, field, tips, flash, now);
      if (now - hudAt > 250) {
        hudAt = now;
        hud.textContent = hudText(ctx, track, delegate, meta?.captureTime !== undefined);
      }
    }
    schedule();
  };

  const schedule = () => {
    if ("requestVideoFrameCallback" in video) video.requestVideoFrameCallback(onFrame);
    else requestAnimationFrame((t) => onFrame(t));
  };
  schedule();
}

function draw(
  g: CanvasRenderingContext2D,
  w: number,
  h: number,
  f: StringField,
  tips: { x: number; y: number }[],
  flash: number[],
  now: number,
) {
  // Mirror only the picture, like a mirror; all detection is in camera coordinates.
  g.save();
  g.translate(w, 0);
  g.scale(-1, 1);
  g.drawImage(video, 0, 0, w, h);
  g.fillStyle = "rgba(0,0,0,0.25)";
  g.fillRect(0, 0, w, h);
  f.ys.forEach((y, i) => {
    const lit = Math.max(0, 1 - (now - flash[i]) / 300);
    g.strokeStyle = lit > 0 ? `rgba(242,184,75,${0.5 + 0.5 * lit})` : "rgba(233,230,223,0.75)";
    g.lineWidth = 1.5 + i * 0.5 + lit * 3;
    g.beginPath();
    g.moveTo(f.x0, y);
    g.lineTo(f.x1, y);
    g.stroke();
  });
  g.fillStyle = "#f2b84b";
  for (const p of tips) {
    g.beginPath();
    g.arc(p.x, p.y, 7, 0, Math.PI * 2);
    g.fill();
  }
  g.restore();
}

function hudText(ctx: AudioContext, track: MediaStreamTrack, delegate: string, hasCapture: boolean): string {
  const s = track.getSettings();
  const fps = stats.frameGap.median() ? 1000 / stats.frameGap.median() : 0;
  const audioMs = ((ctx.baseLatency ?? 0) + (ctx.outputLatency ?? 0)) * 1000;
  const noteAge = stats.noteAge.median();
  const lines = [
    `camera     ${s.width}x${s.height}, ${fps.toFixed(0)} fps (asked 60)`,
    `frame age  ${hasCapture ? `${stats.frameAge.median().toFixed(1)} ms` : "n/a in this browser"}`,
    `hand model ${stats.infer.median().toFixed(1)} ms p50, ${stats.infer.p95().toFixed(1)} p95 (${delegate})`,
    `audio out  ${audioMs.toFixed(1)} ms (+2.7 ms block)`,
    `capture→sound in app  ${noteAge ? `${(noteAge + audioMs + 2.7).toFixed(0)} ms p50` : "strum to measure"}`,
  ];
  return lines.join("\n");
}

startBtn.addEventListener("click", start);
if (!window.isSecureContext) statusEl.textContent = "The camera needs https:// or localhost.";
