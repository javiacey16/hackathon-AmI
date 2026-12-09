// workers/vad.worker.js · Silero VAD con Transformers.js (sección 9.3).
// Basado en el ejemplo 01-vad de la sesión de voz. El modelo (2 MB) va en /models/silero-vad.
//
// Entrada:  { type: "config", config }  ·  { type: "frame", frame (512 muestras, 16 kHz) }  ·  { type: "flush" }
// Salida:   ready · error · prob {p, speaking} · speech-start · speech-end {audio, voicedMs, durationMs} · misfire {voicedMs}

import { AutoModel, Tensor, env } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2";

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

const sr = new Tensor("int64", [BigInt(16000)], []);
let state, context, speaking, segment, preRoll, voiced, silence;

function reset() {
  state = new Tensor("float32", new Float32Array(2 * 128), [2, 1, 128]);
  context = new Float32Array(C.contextSamples);
  speaking = false;
  segment = [];
  preRoll = [];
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
    self.postMessage({ type: "speech-end", audio, voicedMs, durationMs: segment.length * frameMs() }, [audio.buffer]);
  } else {
    self.postMessage({ type: "misfire", voicedMs });
  }
  speaking = false;
  segment = [];
  preRoll = [];
}

async function onFrame(frame) {
  const p = await probability(frame);
  if (!speaking) {
    if (p >= C.startProb) {
      speaking = true;
      segment = [...preRoll, frame];
      voiced = 1;
      silence = 0;
      self.postMessage({ type: "speech-start" });
    } else {
      preRoll.push(frame);
      if (preRoll.length > frames(C.prerollMs)) preRoll.shift();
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
  chain = chain
    .then(() => {
      if (data.type === "frame") return onFrame(data.frame);
      if (data.type === "config") { C = { ...C, ...data.config }; reset(); }
      if (data.type === "flush") reset(); // privacidad: se descarta lo que hubiera a medias
    })
    .catch((err) => self.postMessage({ type: "error", message: err.message }));
};
