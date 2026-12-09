// workers/voice.worker.js · Voz en un solo worker: Silero VAD (9.3) + Whisper (9.4).
// Van juntos a propósito: con tres runtimes de ONNX en tres workers (CLAP, VAD y Whisper) la pestaña
// se cuelga al terminar de cargar el tercero. Con dos (CLAP | voz) funciona.
//
// VAD    · Entrada: config · frame {frame (512 muestras, 16 kHz), idx} · flush
//          Salida:  ready · error · prob {p, speaking} · speech-start · speech-end {audio, voicedMs, durationMs, startIdx, endIdx} · misfire
// Whisper· Entrada: asr-load {device, modelId, dtype} · transcribe {id, audio (16 kHz), language}
//          Salida:  asr-progress · asr-ready {device, ms} · asr-result {id, text, ms} · asr-error

import { AutoModel, Tensor, env, pipeline } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2";

let C = { sampleRate: 16000, frameSamples: 512, contextSamples: 64, startProb: 0.5, endProb: 0.35,
  endSilenceMs: 500, prerollMs: 200, minSpeechMs: 300, maxSegmentMs: 4000 };
const frameMs = () => (C.frameSamples / C.sampleRate) * 1000;
const frames = (ms) => Math.max(1, Math.round(ms / frameMs()));

env.allowLocalModels = true;
env.allowRemoteModels = false;
env.localModelPath = new URL("../../models/", import.meta.url).href;

const ready = AutoModel.from_pretrained("silero-vad", {
  config: { model_type: "custom" },
  dtype: "fp32",
  device: "wasm", // diminuto: < 1 ms por trama en CPU
});
ready.then(() => self.postMessage({ type: "ready" }), (err) => self.postMessage({ type: "error", message: err.message }));

// ---------- Whisper ----------
let asr = null;
async function loadAsr({ device, modelId, dtype }) {
  await ready.catch(() => {}); // primero el VAD (modelo local); después Whisper desde el Hub
  env.allowLocalModels = false;
  env.allowRemoteModels = true;
  const t0 = performance.now();
  asr = await pipeline("automatic-speech-recognition", modelId, {
    device, dtype,
    progress_callback: (p) => {
      if (p.status === "progress_total") self.postMessage({ type: "asr-progress", progress: p.progress ?? 0 });
    },
  });
  self.postMessage({ type: "asr-ready", device, ms: performance.now() - t0 });
}
async function transcribe({ id, audio, language }) {
  const t0 = performance.now();
  const out = await asr(audio, { language, task: "transcribe" });
  self.postMessage({ type: "asr-result", id, text: out.text ?? "", ms: performance.now() - t0 });
}

const sr = new Tensor("int64", [BigInt(16000)], []);
let state, context, speaking, segment, preRoll, preRollIdx, startIdx, voiced, silence;

function reset() {
  state = new Tensor("float32", new Float32Array(2 * 128), [2, 1, 128]);
  context = new Float32Array(C.contextSamples);
  speaking = false;
  segment = [];
  preRoll = [];
  preRollIdx = [];
  startIdx = 0;
  voiced = 0;
  silence = 0;
}
reset();

function join(list) {
  const out = new Float32Array(list.length * C.frameSamples);
  list.forEach((f, i) => out.set(f, i * C.frameSamples));
  return out;
}

async function probability(frame) {
  const model = await ready;
  const data = new Float32Array(C.contextSamples + C.frameSamples);
  data.set(context, 0);
  data.set(frame, C.contextSamples);
  context = frame.slice(C.frameSamples - C.contextSamples);
  const { stateN, output } = await model({ input: new Tensor("float32", data, [1, data.length]), sr, state });
  state = stateN;
  return output.data[0];
}

function endSpeech() {
  const voicedMs = voiced * frameMs();
  if (voicedMs >= C.minSpeechMs) {
    const audio = join(segment);
    self.postMessage({ type: "speech-end", audio, voicedMs, durationMs: segment.length * frameMs(),
      startIdx, endIdx: startIdx + segment.length }, [audio.buffer]);
  } else {
    self.postMessage({ type: "misfire", voicedMs });
  }
  speaking = false;
  segment = [];
  preRoll = [];
  preRollIdx = [];
}

async function onFrame(frame, idx) {
  const p = await probability(frame);
  if (!speaking) {
    if (p >= C.startProb) {
      speaking = true;
      segment = [...preRoll, frame];
      startIdx = preRollIdx.length ? preRollIdx[0] : idx;
      voiced = 1;
      silence = 0;
      self.postMessage({ type: "speech-start" });
    } else {
      // Si se saltaron tramas (worker ocupado no; privacidad sí, pero esa hace flush) el pre-roll se rehace
      if (preRollIdx.length && preRollIdx[preRollIdx.length - 1] !== idx - 1) { preRoll = []; preRollIdx = []; }
      preRoll.push(frame);
      preRollIdx.push(idx);
      if (preRoll.length > frames(C.prerollMs)) { preRoll.shift(); preRollIdx.shift(); }
    }
  } else {
    segment.push(frame);
    if (p >= C.endProb) { voiced++; silence = 0; } else { silence++; }
    // Fin: silencio sostenido, o segmento máximo alcanzado (se corta y se envía)
    if (silence >= frames(C.endSilenceMs) || segment.length >= frames(C.maxSegmentMs)) endSpeech();
  }
  self.postMessage({ type: "prob", p, speaking });
}

let chain = Promise.resolve();
self.onmessage = ({ data }) => {
  // Whisper va fuera de la cola del VAD para que las tramas sigan procesándose
  if (data.type === "asr-load") return void loadAsr(data).catch((e) => self.postMessage({ type: "asr-error", message: e?.message ?? String(e) }));
  if (data.type === "transcribe") return void transcribe(data).catch((e) => self.postMessage({ type: "asr-error", id: data.id, message: e?.message ?? String(e) }));
  chain = chain
    .then(() => {
      if (data.type === "frame") return onFrame(data.frame, data.idx);
      if (data.type === "config") { C = { ...C, ...data.config }; reset(); }
      if (data.type === "flush") reset(); // privacidad: se descarta lo que hubiera a medias
    })
    .catch((err) => self.postMessage({ type: "error", message: err.message }));
};
