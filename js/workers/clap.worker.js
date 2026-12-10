// worker.js: carga CLAP y calcula embeddings de audio y de texto.
// Todo lo pesado ocurre aquí para no bloquear la interfaz.
import {
  AutoProcessor,
  AutoTokenizer,
  ClapAudioModelWithProjection,
  ClapTextModelWithProjection,
} from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2";

const MODEL = "Xenova/clap-htsat-unfused";

let processor = null; // audio (48 kHz) -> espectrograma mel que espera CLAP
let tokenizer = null; // texto -> tokens
let audioModel = null; // encoder de audio (HTSAT) + proyección a 512
let textModel = null; // encoder de texto (RoBERTa) + proyección a 512

const post = (msg) => self.postMessage(msg);

// Normalización L2: con vectores de longitud 1, el producto escalar es la similitud coseno
function l2normalize(v) {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i] * v[i];
  const n = Math.sqrt(s) || 1;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
  return out;
}

// Encoder de audio: WASM con q8 (≈34 MB) o WebGPU con fp16 (≈60 MB) / fp32 (≈118 MB).
// El de texto va siempre en WASM con q8 (≈127 MB): solo se usa al cambiar las etiquetas.
async function audioDtype(device) {
  if (device !== "webgpu") return "q8";
  const adapter = await navigator.gpu?.requestAdapter();
  return adapter?.features.has("shader-f16") ? "fp16" : "fp32";
}

const progress_callback = (p) => {
  if (p.status === "progress" && p.file) {
    post({ status: "progress", file: p.file, progress: p.progress ?? 0, loaded: p.loaded, total: p.total });
  }
};

async function load({ device }) {
  const t0 = performance.now();
  const dtype = await audioDtype(device);
  tokenizer = await AutoTokenizer.from_pretrained(MODEL, { progress_callback });
  processor = await AutoProcessor.from_pretrained(MODEL, { progress_callback });
  textModel = await ClapTextModelWithProjection.from_pretrained(MODEL, {
    device: "wasm", dtype: "q8", progress_callback,
  });
  audioModel = await ClapAudioModelWithProjection.from_pretrained(MODEL, {
    device, dtype, progress_callback,
  });
  return { device, dtype, ms: performance.now() - t0 };
}

// Un embedding normalizado por texto
async function text({ texts }) {
  const inputs = tokenizer(texts, { padding: true, truncation: true });
  const { text_embeds } = await textModel(inputs); // (n, 512)
  const [n, d] = text_embeds.dims;
  const embeds = [];
  for (let i = 0; i < n; i++) embeds.push(l2normalize(text_embeds.data.subarray(i * d, (i + 1) * d)));
  return { embeds };
}

// Relleno «repeatpad» como en el CLAP original (Python): el clip se repite floor(N / longitud) veces y el resto
// se rellena con ceros. Transformers.js 4.3.2 tiene un error en ese bucle (`i < -diff`): con 2 s repetía el
// clip 4 veces y dejaba 2 s de silencio digital (un 20 % de la entrada que el modelo nunca vio al entrenar).
// Se hace aquí y el procesador recibe ya los 10 s exactos.
function repeatPad(clip, n) {
  if (clip.length >= n || !clip.length) return clip;
  const out = new Float32Array(n);
  const reps = Math.floor(n / clip.length);
  for (let r = 0; r < reps; r++) out.set(clip, r * clip.length);
  return out;
}

// Un embedding normalizado para un clip de audio mono a 48 kHz
async function audio({ audio }) {
  const t0 = performance.now();
  const inputs = await processor(repeatPad(audio, (processor.feature_extractor ?? processor).config?.nb_max_samples ?? 480000));
  const { audio_embeds } = await audioModel(inputs); // (1, 512)
  return { embed: l2normalize(audio_embeds.data), ms: performance.now() - t0 };
}

const handlers = { load, text, audio };

// Cola: los mensajes se procesan de uno en uno y cada respuesta lleva el id de su petición
let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  queue = queue
    .then(() => handlers[data.type](data))
    .then((result) => post({ id: data.id, status: "ok", ...result }))
    .catch((err) => post({ id: data.id, status: "error", message: err?.message ?? String(err) }));
};
