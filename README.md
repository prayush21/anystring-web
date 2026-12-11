# Anystring Web

Strum anything with your webcam, in the browser. No install, no command line: open the
link, allow the camera, sweep a finger across the six strings.

This is the browser version of [Anystring](https://github.com/prayush21/anystring), the
Python app that turns a racket (or a pan, or a ruler) into a guitar. This first build is a
**latency test**: it runs the real-time path (camera, hand landmarks, string crossings,
Karplus-Strong synth) in the browser and shows where the time goes, so we can compare it
with the Python app's measured ~160 ms tap-to-sound before porting the rest.

## What runs where

| Step | Browser piece | Python original |
| --- | --- | --- |
| Camera, newest frame only | `getUserMedia` (asks for 60 fps) + `requestVideoFrameCallback` | `capture/camera.py` |
| Hand landmarks | MediaPipe Tasks Vision `HandLandmarker`, VIDEO mode, GPU (CPU fallback) | `vision/hands.py` |
| String crossings, 40 ms per-string refractory, velocity curve | `src/strum.ts` | `play/strum.py`, `play/engine.py` |
| Karplus-Strong synth, 128-sample blocks | `src/ks.ts` in an `AudioWorklet` (`src/ks-worklet.ts`) | `audio/synth.py`, `audio/output.py` |

Everything (the wasm runtime and the 7.8 MB hand model) is served by this site, and no
network call sits between a strum and its sound. Video never leaves the page.

Not ported yet: the racket tracker (click-to-lock optical flow), chord by grip position,
pick-grip gate and calibration, palm mute, song mode and coach. In this build the strings
are fixed lines in the middle of the frame and `1`-`4` pick C, G, Am, F.

## The latency readout

The overlay shows, live:

- **camera**: the real resolution and frame rate (60 fps is requested; the Python app only
  ever got 30 on a MacBook).
- **frame age**: capture to our frame callback, where the browser reports `captureTime`.
- **hand model**: inference time per frame.
- **audio out**: `baseLatency + outputLatency` of the audio context.
- **capture→sound in app**: frame capture to the note reaching the speaker, median of the
  last 50 strums. Compare with the Python app's ~49 ms detect-to-audio.

For the true tap-to-sound number, tick **Latency probe beep** (`p`): every strum also plays
a 40 ms 1 kHz beep, so a phone recording of a finger tap and the beep can be measured with
the Python repo's `tools/latency_probe.py`, exactly as in its `docs/acceptance.md`.

## Develop

```bash
npm install
npm run dev        # http://localhost:5173 (camera works on localhost)
npm test           # synth pitch, damp, decay; strum crossings, refractory, velocity
npm run build      # static site in dist/
```

`npm run assets` (run by `dev` and `build`) copies MediaPipe's wasm into `public/` and
downloads the hand model once.

## Deploy

`.github/workflows/pages.yml` tests, builds and publishes `dist/` to GitHub Pages on every
push to `main`. One-time setup: repository **Settings → Pages → Source: GitHub Actions**.
