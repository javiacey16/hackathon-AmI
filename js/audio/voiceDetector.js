// audio/voiceDetector.js · Voz: VAD → segmento → Whisper → frase clave «(oye|hey) Diego» (secciones 8.2, 9.3 y 9.4).
import { CONFIG } from "../config.js";
import { bus, detection, now } from "../core/bus.js";
import { addRow } from "../core/logger.js";
import { isPrivacyOn, getPrefs } from "../core/privacy.js";
import { matchKeyword } from "../util/text.js";
import * as mic from "./mic.js";
import { resampleOffline } from "./resample.js";

const SCORE = { alta: 1, media: 0.66, baja: 0.33 };
const st = { w: null, vadReady: false, asrReady: false, asrBusy: false, pending: null, lastProbEmit: 0, nextId: 0 };

const active = () => st.vadReady && !isPrivacyOn() && getPrefs().CALL_voice;
const voiceState = (text) => bus.emit("perception:audio", { voiceState: text });

function idleState() {
  if (isPrivacyOn()) return "Apagada (privacidad)";
  if (!getPrefs().CALL_voice) return "Apagada (preferencias)";
  if (!st.asrReady) return "Cargando Whisper…";
  return "Escuchando…";
}

// ---------- Whisper (en el mismo worker que el VAD) ----------
let asrWaiter = null;
function loadAsrOn(device) {
  return new Promise((resolve, reject) => {
    asrWaiter = { resolve, reject };
    st.w.postMessage({ type: "asr-load", device, modelId: CONFIG.asr.modelId, dtype: CONFIG.asr.dtype });
  });
}

async function loadAsr() {
  const device = CONFIG.asr.device === "webgpu" && "gpu" in navigator ? "webgpu" : "wasm";
  let info;
  try {
    info = await loadAsrOn(device);
  } catch (err) {
    if (device !== "webgpu") throw err;
    console.warn("Whisper: WebGPU ha fallado, reintento en WASM", err);
    info = await loadAsrOn("wasm");
  }
  st.asrReady = true;
  return info;
}

function transcribe(seg) {
  // Si Whisper está ocupado, el segmento nuevo sustituye al pendiente (solo se guarda el último)
  if (st.asrBusy) { st.pending = seg; return; }
  st.asrBusy = true;
  st.current = seg;
  st.w.postMessage({ type: "transcribe", id: ++st.nextId, audio: seg.audio, language: CONFIG.asr.language }, [seg.audio.buffer]);
}

function onAsrMessage(data) {
  if (data.type === "asr-progress") { bus.emit("model:status", { model: "voz", status: "loading", progress: data.progress }); return; }
  if (data.type === "asr-ready") { asrWaiter?.resolve(data); asrWaiter = null; return; }
  if (data.type === "asr-error" && asrWaiter) { asrWaiter.reject(new Error(data.message)); asrWaiter = null; return; }
  const seg = st.current;
  st.asrBusy = false;
  if (data.type === "asr-error") {
    console.error("Whisper:", data.message);
  } else {
    bus.emit("debug:asr", { text: data.text, ms: data.ms });
    handleText(data.text, seg);
  }
  if (st.pending) { const next = st.pending; st.pending = null; transcribe(next); }
}

function handleText(text, seg) {
  if (isPrivacyOn()) return; // llegó tarde: se activó la privacidad mientras se transcribía
  const r = matchKeyword(text, CONFIG);
  if (!r.confidence) {
    voiceState(r.reason === "sin frase clave" ? "Voz detectada · sin frase clave" : "Voz detectada · descartada");
    addRow({ fuente: "voice", tipo: "CALL", decision: "ignore", motivo: r.reason });
    return;
  }
  voiceState(`Frase clave: «${r.match}» · ${r.confidence}`);
  bus.emit("detection", detection({
    source: "voice", type: "CALL", confidence: r.confidence, score: SCORE[r.confidence], t: seg.t,
    meta: { text: r.text, match: r.match, durationMs: seg.durationMs },
  }));
}

// ---------- VAD ----------
function onVadMessage(data) {
  if (data.type === "ready") { st.vadReady = true; return; }
  if (data.type === "error") { console.error("VAD:", data.message); return; }
  if (data.type === "prob") {
    const t = performance.now();
    if (t - st.lastProbEmit > 100) { st.lastProbEmit = t; bus.emit("debug:vad", { p: data.p, speaking: data.speaking }); }
    return;
  }
  if (!active()) return;
  if (data.type === "speech-start") voiceState("Voz detectada…");
  if (data.type === "misfire") {
    voiceState(idleState());
    addRow({ fuente: "voice", tipo: "CALL", decision: "ignore", motivo: `segmento < ${CONFIG.vad.minSpeechMs} ms` });
  }
  if (data.type === "speech-end") onSpeechEnd(data);
}

async function onSpeechEnd({ durationMs, startIdx, endIdx, audio: vadAudio }) {
  if (!st.asrReady) { voiceState("Voz detectada · Whisper aún cargando"); return; }
  const t = now();
  voiceState("Voz detectada · buscando la frase…");
  // Para Whisper se remuestrea el segmento desde el búfer nativo (mejor calidad), localizado por su número
  // de trama. Antes se cogían «los últimos N segundos», pero Whisper comparte worker con el VAD y lo bloquea
  // mientras transcribe: el aviso llegaba tarde y se perdía el principio («Oye…»).
  const native = mic.framesToNative(startIdx, endIdx, 0.15);
  const audio = native ? await resampleOffline(native, mic.sampleRate(), 16000) : vadAudio;
  transcribe({ audio, t, durationMs });
}

export async function init() {
  bus.emit("model:status", { model: "voz", status: "loading", progress: 0 });
  st.w = new Worker(new URL("../workers/voice.worker.js", import.meta.url), { type: "module" });
  st.w.onmessage = ({ data }) => (data.type.startsWith("asr-") ? onAsrMessage(data) : onVadMessage(data));
  st.w.postMessage({ type: "config", config: CONFIG.vad });

  // El VAD no se ejecuta en modo privacidad (11.1)
  mic.onFrame16k((frame, idx) => { if (active()) st.w.postMessage({ type: "frame", frame, idx }); });
  const reset = () => { st.w.postMessage({ type: "flush" }); st.pending = null; voiceState(idleState()); };
  bus.on("privacy:changed", reset);
  bus.on("prefs:changed", reset);

  voiceState(idleState());
  const info = await loadAsr();
  voiceState(idleState());
  bus.emit("model:status", { model: "voz", status: "ready", device: info.device });
}
