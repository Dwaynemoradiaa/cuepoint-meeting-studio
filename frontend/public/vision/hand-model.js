import { FilesetResolver, GestureRecognizer } from './vendor/vision_bundle.mjs';

const wasmDirectory = new URL('./vendor/wasm', import.meta.url).href;
const modelUrl = new URL('./vendor/gesture_recognizer.task', import.meta.url);

export async function loadHandModel(canvas, signal) {
  if (!(canvas.getContext('webgl2') || canvas.getContext('webgl'))) {
    throw new Error('WebGL is unavailable in this browser.');
  }
  const [fileset, response] = await Promise.all([
    FilesetResolver.forVisionTasks(wasmDirectory),
    fetch(modelUrl, { signal, credentials: 'same-origin' }),
  ]);
  if (!response.ok) {
    throw new Error(`The local gesture model could not load (HTTP ${response.status}).`);
  }
  const modelAssetBuffer = new Uint8Array(await response.arrayBuffer());
  return GestureRecognizer.createFromOptions(fileset, {
    canvas,
    baseOptions: { modelAssetBuffer, delegate: 'CPU' },
    runningMode: 'VIDEO',
    numHands: 1,
    minHandDetectionConfidence: 0.6,
    minHandPresenceConfidence: 0.6,
    minTrackingConfidence: 0.5,
    cannedGesturesClassifierOptions: {
      categoryAllowlist: ['Open_Palm'],
      scoreThreshold: 0.65,
      maxResults: 1,
    },
  });
}

export function hasRaisedPalm(model, frame, timestamp) {
  const { gestures, landmarks } = model.recognizeForVideo(frame, timestamp);
  return gestures.some((categories, index) => {
    if (categories[0]?.categoryName !== 'Open_Palm') return false;
    const hand = landmarks[index];
    if (hand?.length !== 21) return false;
    const wrist = hand[0];
    const knuckle = hand[9];
    const tip = hand[12];
    const rise = wrist.y - tip.y;
    const horizontalSpan = Math.abs(wrist.x - tip.x) * frame.width / frame.height;
    // Frame-relative cue: fingertips cross halfway up and point mostly upwards.
    return tip.y <= 0.5 && (wrist.y + knuckle.y) / 2 <= 0.65
      && rise >= 0.065 && rise >= horizontalSpan * 0.8;
  });
}
