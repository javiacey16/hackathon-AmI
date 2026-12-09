// workers/asr.worker.js · Whisper base para buscar la frase clave (sección 9.4).
// Entrada: { type: "load", device, modelId, dtype } · { type: "transcribe", id, audio (16 kHz), language }
// Salida:  progress · ready {device, ms} · result {id, text, ms} · error

import { pipeline } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2";

let asr = null;

self.onmessage = async ({ data }) => {
  try {
    if (data.type === "load") {
      const t0 = performance.now();
      asr = await pipeline("automatic-speech-recognition", data.modelId, {
        device: data.device,
        dtype: data.dtype,
        progress_callback: (p) => {
          if (p.status === "progress_total") self.postMessage({ type: "progress", progress: p.progress ?? 0 });
          else if (p.status === "progress" && p.file) self.postMessage({ type: "progress", progress: p.progress ?? 0, file: p.file });
        },
      });
      self.postMessage({ type: "ready", device: data.device, ms: performance.now() - t0 });
    }
    if (data.type === "transcribe") {
      const t0 = performance.now();
      const out = await asr(data.audio, { language: data.language, task: "transcribe" });
      self.postMessage({ type: "result", id: data.id, text: out.text ?? "", ms: performance.now() - t0 });
    }
  } catch (e) {
    self.postMessage({ type: "error", id: data.id, message: e?.message ?? String(e) });
  }
};
