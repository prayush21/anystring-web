// Copies MediaPipe's wasm runtime into public/ and downloads the hand model once, so the
// deployed site serves everything itself (no CDN at play time).
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";

const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task";

mkdirSync("public/models", { recursive: true });
cpSync("node_modules/@mediapipe/tasks-vision/wasm", "public/mediapipe-wasm", { recursive: true });
if (!existsSync("public/models/hand_landmarker.task")) {
  const res = await fetch(MODEL_URL);
  if (!res.ok) throw new Error(`model download failed: ${res.status}`);
  writeFileSync("public/models/hand_landmarker.task", Buffer.from(await res.arrayBuffer()));
  console.log("downloaded hand_landmarker.task");
}
