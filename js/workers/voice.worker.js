// workers/voice.worker.js · Voz en un solo worker: Silero VAD (9.3) + Whisper (9.4).
// Van juntos a propósito: con tres runtimes de ONNX en tres workers (CLAP, VAD y Whisper) la pestaña
// se cuelga al terminar de cargar el tercero. Con dos (CLAP | voz) funciona.
//
// VAD    · Entrada: config · frame {frame (512 muestras, 16 kHz), idx} · flush
//          Salida:  ready · error · prob {p, speaking} · speech-start · misfire
//                   speech-end {audio, voicedMs, durationMs, startIdx, endIdx, cut}
// Whisper· Entrada: asr-load {device, modelId, dtype, languageToken, prompt, phrases, maxNewTokens}
//                   transcribe {id, audio (16 kHz), verify}
//          Salida:  asr-progress · asr-ready {device, threads, isolated, ms} · asr-error
//                   asr-result {id, text, ms, featMs, encMs, genMs, verMs, threads, noSpeech, keywordLp, best: {phrase, lp}}
//
// Whisper se usa en tres pasos sobre UNA sola pasada del codificador:
//  1. Transcripción con prompt inicial («Hola, Diego. Oye, Diego…»): sesga el vocabulario hacia el nombre.
//  2. Puntuación forzada SIN prompt (una pasada del decodificador en lote):
//     - log-prob del «diego» transcrito: si sin prompt es improbable, era un eco del prompt;
//     - p(<|nocaptions|>): probabilidad de que no haya voz;
//     - log-prob de cada frase candidata («Diego», «Hey, Diego»…) como transcripción completa:
//       recupera las llamadas que la transcripción libre escribió mal («de ego», «tiego»…).

import { AutoModel, AutoProcessor, AutoTokenizer, Tensor, WhisperForConditionalGeneration, env } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2";
import { normalize } from "../util/text.js";

let C = { sampleRate: 16000, frameSamples: 512, contextSamples: 64, startProb: 0.5, endProb: 0.35,
  endSilenceMs: 500, prerollMs: 250, minSpeechMs: 200, maxSegmentMs: 4000, overlapMs: 1000 };
const frameMs = () => (C.frameSamples / C.sampleRate) * 1000;
const frames = (ms) => Math.max(1, Math.round(ms / frameMs()));

env.allowLocalModels = true;
env.allowRemoteModels = false;
env.localModelPath = new URL("../../models/", import.meta.url).href;

// Hilos de ONNX Runtime (WASM). Solo hay multihilo si la página está aislada (crossOriginIsolated, ver
// coi-sw.js); si no, un hilo y Whisper tarda más de 5 s por frase. Se deja libre la mitad de los núcleos
// para la cámara, CLAP y la interfaz. Debe fijarse antes de crear la primera sesión (el VAD).
const THREADS = self.crossOriginIsolated ? Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency || 4) / 2))) : 1;
if (env.backends?.onnx?.wasm) env.backends.onnx.wasm.numThreads = THREADS;

const ready = AutoModel.from_pretrained("silero-vad", {
  config: { model_type: "custom" },
  dtype: "fp32",
  device: "wasm", // diminuto: < 1 ms por trama en CPU
});
ready.then(() => self.postMessage({ type: "ready" }), (err) => self.postMessage({ type: "error", message: err.message }));

// ---------- Whisper ----------
let asr = null; // { model, tokenizer, processor, ids, init, promptPrefix, phrases, maxNewTokens, encoderOk }

async function loadAsr({ device, modelId, dtype, languageToken, prompt, phrases, maxNewTokens }) {
  await ready.catch(() => {}); // primero el VAD (modelo local); después Whisper desde el Hub
  env.allowLocalModels = false;
  env.allowRemoteModels = true;
  const t0 = performance.now();
  const progress_callback = (p) => {
    if (p.status === "progress_total") self.postMessage({ type: "asr-progress", progress: p.progress ?? 0 });
  };
  const tokenizer = await AutoTokenizer.from_pretrained(modelId, { progress_callback });
  const processor = await AutoProcessor.from_pretrained(modelId, { progress_callback });
  const model = await WhisperForConditionalGeneration.from_pretrained(modelId, { device, dtype, progress_callback });

  const id = (tok) => {
    const v = tokenizer.convert_tokens_to_ids(tok);
    // Un token inexistente devuelve el id de unk (en Whisper es el mismo que <|endoftext|>)
    return v == null || (v === tokenizer.unk_token_id && tok !== tokenizer.unk_token) ? null : v;
  };
  const ids = {
    sot: id("<|startoftranscript|>"), lang: id(languageToken), task: id("<|transcribe|>"),
    noTs: id("<|notimestamps|>"), prev: id("<|startofprev|>"), eot: id("<|endoftext|>"),
    noSpeech: id("<|nospeech|>") ?? id("<|nocaptions|>"),
  };
  if ([ids.sot, ids.lang, ids.task, ids.noTs, ids.eot].some((v) => v == null)) throw new Error("Tokens especiales de Whisper no encontrados");
  const enc = (s) => Array.from(tokenizer.encode(s, { add_special_tokens: false }));
  const init = [ids.sot, ids.lang, ids.task, ids.noTs];
  asr = {
    model, tokenizer, processor, ids, init, maxNewTokens, encoderOk: true,
    promptPrefix: prompt && ids.prev != null ? [ids.prev, ...enc(prompt), ...init] : init,
    phrases: (phrases ?? []).map((p) => ({ phrase: p.trim(), toks: enc(p) })),
  };
  self.postMessage({ type: "asr-ready", device, threads: THREADS, isolated: !!self.crossOriginIsolated, ms: performance.now() - t0 });
}

// Salida del codificador una sola vez (se reutiliza en la generación y en la puntuación).
// Si la sesión no admite la llamada directa, se devuelve null y cada paso codifica por su cuenta.
async function encode(input_features) {
  if (!asr.encoderOk) return null;
  try {
    const r = await asr.model.sessions.model.run({ input_features: input_features.ort_tensor });
    return new Tensor(r.last_hidden_state);
  } catch (err) {
    console.warn("Whisper: no se puede reutilizar el codificador; se codifica en cada paso", err);
    asr.encoderOk = false;
    return null;
  }
}

function repeatBatch(t, n) {
  if (n === 1) return t;
  const data = new Float32Array(t.data.length * n);
  for (let i = 0; i < n; i++) data.set(t.data, i * t.data.length);
  return new Tensor("float32", data, [n, ...t.dims.slice(1)]);
}

// log-softmax de una fila de logits: devuelve una función id → log-prob
function logProbsAt(logits, row, pos) {
  const [, L, V] = logits.dims;
  const off = (row * L + pos) * V;
  const x = logits.data.subarray(off, off + V);
  let m = -Infinity;
  for (let i = 0; i < V; i++) if (x[i] > m) m = x[i];
  let s = 0;
  for (let i = 0; i < V; i++) s += Math.exp(x[i] - m);
  const lse = m + Math.log(s);
  return (id) => x[id] - lse;
}

// Tramo de tokens [a, b] que forma la palabra «diego» en la transcripción (o null)
function keywordSpan(toks) {
  const dec = (a, b) => normalize(asr.tokenizer.decode(toks.slice(a, b + 1), { skip_special_tokens: true })).replace(/ /g, "");
  for (let b = 0; b < toks.length; b++) {
    if (!dec(0, b).includes("diego")) continue;
    for (let a = b; a >= 0; a--) if (dec(a, b).includes("diego")) return [a, b];
  }
  return null;
}

async function transcribe({ id, audio, verify }) {
  const t0 = performance.now();
  const { model, tokenizer, ids, init, promptPrefix } = asr;
  const { input_features } = await asr.processor(audio);
  const tFeat = performance.now();
  const encoded = await encode(input_features);
  const tEnc = performance.now();
  const encArg = encoded ? { encoder_outputs: encoded } : {};

  // 1. Transcripción con prompt
  const gen = await model.generate({
    inputs: input_features, ...encArg, decoder_input_ids: [promptPrefix], max_new_tokens: asr.maxNewTokens,
  });
  const toks = Array.from(gen.data, Number).slice(promptPrefix.length).filter((t) => t !== ids.eot && t < ids.eot);
  const text = tokenizer.decode(toks, { skip_special_tokens: true });
  const tGen = performance.now();
  const timing = (tEnd) => ({ ms: tEnd - t0, featMs: tFeat - t0, encMs: tEnc - tFeat, genMs: tGen - tEnc, verMs: tEnd - tGen, threads: THREADS });

  // 2. Puntuación forzada sin prompt, todo en un lote: fila 0 = transcripción (hasta el «diego»); resto = frases.
  // Un segmento largo sin «diego» (conversación de fondo) no la necesita: se ahorra la pasada.
  const span = toks.length ? keywordSpan(toks) : null;
  if (!verify && !span) {
    self.postMessage({ type: "asr-result", id, text, ...timing(tGen), noSpeech: null, keywordLp: null, best: null });
    return;
  }
  // Las frases candidatas solo sirven si el texto NO contiene «diego» (matchKeyword ignora «best» cuando el
  // texto ya da confianza media o alta): con «diego» transcrito basta la fila 0 (lote de 1 en vez de 5).
  const usePhrases = verify && !span;
  const rows = [span ? toks.slice(0, span[1] + 1) : toks.length ? toks.slice(0, 48) : [ids.eot], ...(usePhrases ? asr.phrases.map((p) => p.toks) : [])];
  const L = init.length + Math.max(...rows.map((r) => r.length));
  const flat = [];
  for (const r of rows) flat.push(...init, ...r, ...Array(L - init.length - r.length).fill(ids.eot));
  const decoder_input_ids = new Tensor("int64", BigInt64Array.from(flat, BigInt), [rows.length, L]);
  const out = await model(encoded
    ? { encoder_outputs: repeatBatch(encoded, rows.length), decoder_input_ids }
    : { input_features: repeatBatch(input_features, rows.length), decoder_input_ids });
  const rowLp = (row, seq) => seq.map((tok, i) => logProbsAt(out.logits, row, init.length - 1 + i)(tok));
  const mean = (a) => a.reduce((s, x) => s + x, 0) / Math.max(1, a.length);

  // p(sin voz): lo que el modelo predice justo después de <|startoftranscript|> (fila 0, posición 0)
  const noSpeech = ids.noSpeech != null ? Math.exp(logProbsAt(out.logits, 0, 0)(ids.noSpeech)) : null;
  const keywordLp = span ? mean(rowLp(0, rows[0]).slice(span[0], span[1] + 1)) : null;
  let best = null;
  for (let r = 1; r < rows.length; r++) {
    const lp = mean(rowLp(r, rows[r]));
    if (!best || lp > best.lp) best = { phrase: asr.phrases[r - 1].phrase, lp };
  }
  self.postMessage({ type: "asr-result", id, text, ...timing(performance.now()), noSpeech, keywordLp, best });
}

// ---------- VAD ----------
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

function sendSegment(cut) {
  const audio = join(segment);
  self.postMessage({ type: "speech-end", audio, voicedMs: voiced * frameMs(), durationMs: segment.length * frameMs(),
    startIdx, endIdx: startIdx + segment.length, cut }, [audio.buffer]);
}

function endSpeech() {
  if (voiced * frameMs() >= C.minSpeechMs) sendSegment(false);
  else self.postMessage({ type: "misfire", voicedMs: voiced * frameMs() });
  speaking = false;
  segment = [];
  preRoll = [];
  preRollIdx = [];
}

// Segmento demasiado largo (voz continua): se envía y el siguiente empieza repitiendo el último segundo,
// para que una palabra que caiga justo en el corte («… Die|go …») aparezca entera en uno de los dos.
function cutSegment() {
  sendSegment(true);
  const keep = Math.min(segment.length - 1, frames(C.overlapMs));
  startIdx += segment.length - keep;
  segment = segment.slice(segment.length - keep);
  voiced = keep;
  silence = 0;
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
    // Fin: silencio sostenido; o segmento máximo alcanzado (se envía y se sigue con solapamiento)
    if (silence >= frames(C.endSilenceMs)) endSpeech();
    else if (segment.length >= frames(C.maxSegmentMs)) cutSegment();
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
