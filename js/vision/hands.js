// vision/hands.js · Cámara + MediaPipe Hand Landmarker + gestos (sección 10).
import { FilesetResolver, HandLandmarker } from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.2/vision_bundle.mjs";
import { CONFIG } from "../config.js";
import { bus, detection, now } from "../core/bus.js";
import { HoldDetector } from "./holdDetector.js";
import { measure, isScissorsVertical, palmCheck, palmWithMargin } from "./gestures.js";

const CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [0, 17], [17, 18], [18, 19], [19, 20],
];

const st = {
  video: null, canvas: null, landmarker: null, stream: null, lastVideoTime: -1,
  scissorsActive: false, palmActive: false, palmFrames: 0, palmGoodFrames: 0,
  fps: 0, frames: 0, fpsT: 0, inferMs: 0,
};
const scissorsHold = new HoldDetector(CONFIG.scissors);
const palmHold = new HoldDetector(CONFIG.palm);

export async function init(video, canvas) {
  st.video = video;
  st.canvas = canvas;
  bus.emit("model:status", { model: "camara", status: "loading" });
  st.stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 }, audio: false });
  video.srcObject = st.stream;
  await video.play();
  bus.emit("model:status", { model: "camara", status: "ready", device: `${video.videoWidth}×${video.videoHeight}` });

  bus.emit("model:status", { model: "manos", status: "loading" });
  const files = await FilesetResolver.forVisionTasks(CONFIG.hands.wasmUrl);
  const opts = (delegate) => ({
    baseOptions: { modelAssetPath: CONFIG.hands.modelUrl, delegate },
    runningMode: "VIDEO",
    numHands: CONFIG.hands.numHands,
  });
  let delegate = CONFIG.hands.delegate;
  try {
    st.landmarker = await HandLandmarker.createFromOptions(files, opts(delegate));
  } catch (err) {
    console.warn("Hand Landmarker: GPU ha fallado, uso CPU", err);
    delegate = "CPU";
    st.landmarker = await HandLandmarker.createFromOptions(files, opts(delegate));
  }
  bus.emit("model:status", { model: "manos", status: "ready", device: delegate });
  requestAnimationFrame(loop);
}

export const getFps = () => st.fps;

function loop() {
  requestAnimationFrame(loop);
  const v = st.video;
  if (!st.landmarker || v.readyState < 2 || v.currentTime === st.lastVideoTime) return; // solo fotogramas nuevos
  st.lastVideoTime = v.currentTime;
  const t = now();
  const result = st.landmarker.detectForVideo(v, t); // la imagen del modelo nunca se voltea
  st.inferMs = now() - t;

  st.frames++;
  if (t - st.fpsT >= 1000) { st.fps = (st.frames * 1000) / (t - st.fpsT); st.frames = 0; st.fpsT = t; }

  const w = v.videoWidth, h = v.videoHeight;
  const hands = (result.landmarks ?? []).map((Lnorm, i) => {
    const W = result.worldLandmarks[i];
    const Lpx = Lnorm.map((p) => ({ x: p.x * w, y: p.y * h }));
    const cat = (result.handedness ?? result.handednesses)?.[i]?.[0];
    const m = measure(W, Lpx, CONFIG);
    const scissors = isScissorsVertical(W, Lpx, st.scissorsActive, CONFIG, m);
    // La tijera tiene prioridad: son excluyentes por el estado del anular y el meñique
    const pc = scissors ? { ok: false, why: "es una tijera" } : palmCheck(W, Lnorm, m, CONFIG, st.palmActive, cat?.categoryName);
    return { Lnorm, Lpx, m, scissors, palm: pc.ok, palmWhy: pc.why, handedness: cat?.categoryName ?? "?", handScore: cat?.score ?? 0 };
  });

  const scissorsAny = hands.some((x) => x.scissors);
  const palmAny = hands.some((x) => x.palm);
  st.scissorsActive = scissorsAny;
  st.palmActive = palmAny;

  // ---- Tijera → modo privacidad ----
  const sc = scissorsHold.update(scissorsAny, t);
  if (sc.fired) bus.emit("privacy:toggle", {});

  // ---- Palma → llamada ----
  const pa = palmHold.update(palmAny && sc.state !== "HOLDING", t);
  if (pa.started) { st.palmFrames = 0; st.palmGoodFrames = 0; }
  if (pa.state === "HOLDING" && palmAny) {
    st.palmFrames++;
    const best = hands.find((x) => x.palm);
    if (best && palmWithMargin(best.m, CONFIG) && best.handScore >= CONFIG.palm.highConfHandedness) st.palmGoodFrames++;
  }
  if (pa.fired) {
    const ratio = st.palmFrames ? st.palmGoodFrames / st.palmFrames : 0;
    const confidence = ratio >= CONFIG.palm.highConfFrameRatio ? "alta" : "media";
    bus.emit("detection", detection({ source: "gesture", type: "CALL", confidence, score: 1, t, meta: { goodFrameRatio: +ratio.toFixed(2) } }));
  }

  // ---- Estado perceptible ----
  let gesture = { gesture: "none", progress: 0, state: "IDLE", text: "Ninguno" };
  if (sc.state === "HOLDING") gesture = { gesture: "scissors", progress: sc.progress, state: sc.state, text: `Tijera ${fmt(sc.progress * CONFIG.scissors.holdMs)} / ${fmt(CONFIG.scissors.holdMs)} s · mantén para la privacidad` };
  else if (pa.state === "HOLDING") gesture = { gesture: "palm", progress: pa.progress, state: pa.state, text: `Palma ${fmt(pa.progress * CONFIG.palm.holdMs)} / ${fmt(CONFIG.palm.holdMs)} s` };
  else if (sc.state === "WAIT_RELEASE" || pa.state === "WAIT_RELEASE") gesture = { gesture: "none", progress: 1, state: "WAIT_RELEASE", text: "Hecho · baja la mano" };
  else if (sc.state === "COOLDOWN" || pa.state === "COOLDOWN") {
    const left = Math.max(scissorsHold.cooldownLeft(t), palmHold.cooldownLeft(t));
    gesture = { gesture: "none", progress: 0, state: "COOLDOWN", text: `En espera ${Math.ceil(left / 1000)} s` };
  } else if (!hands.length) gesture.text = "Ninguno (sin manos a la vista)";
  else gesture.text = `Mano vista · para llamar: ${hands[0].palmWhy}`; // qué le falta para ser una palma
  bus.emit("gesture:progress", gesture);
  bus.emit("debug:hands", { fps: st.fps, inferMs: st.inferMs, hands: hands.map(({ m, handedness, handScore, scissors, palm, palmWhy }) => ({ m, handedness, handScore, scissors, palm, palmWhy })) });

  draw(hands, gesture, w, h);
}

const fmt = (ms) => (ms / 1000).toFixed(1).replace(".", ",");

function draw(hands, gesture, w, h) {
  const c = st.canvas;
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  const g = c.getContext("2d");
  g.clearRect(0, 0, w, h);
  for (const hand of hands) {
    const P = hand.Lpx;
    const color = hand.scissors ? "#60A5FA" : hand.palm ? "#34D399" : "rgba(255,255,255,0.85)";
    g.strokeStyle = color;
    g.lineWidth = 3;
    for (const [a, b] of CONNECTIONS) { g.beginPath(); g.moveTo(P[a].x, P[a].y); g.lineTo(P[b].x, P[b].y); g.stroke(); }
    g.fillStyle = color;
    for (const p of P) { g.beginPath(); g.arc(p.x, p.y, 3.5, 0, Math.PI * 2); g.fill(); }

    // Anillo de progreso sobre la mano que hace el gesto (retroalimentación anticipada, 10.3)
    const doing = (gesture.gesture === "scissors" && hand.scissors) || (gesture.gesture === "palm" && hand.palm);
    if (doing) {
      const cx = P[9].x, cy = Math.max(30, Math.min(...P.map((p) => p.y)) - 28);
      g.lineWidth = 7;
      g.strokeStyle = "rgba(0,0,0,0.45)";
      g.beginPath(); g.arc(cx, cy, 20, 0, Math.PI * 2); g.stroke();
      g.strokeStyle = gesture.gesture === "scissors" ? "#60A5FA" : "#34D399";
      g.beginPath(); g.arc(cx, cy, 20, -Math.PI / 2, -Math.PI / 2 + gesture.progress * Math.PI * 2); g.stroke();
    }
  }
}
