// audio/soundDetector.js · Sonidos con CLAP few-shot (secciones 8.1 y 9.2, Apéndice C.5).
// Bucle de 1 s sobre los últimos 2 s → puerta de energía → embedding → prototipos → confianza → ocurrencias → Detection.
import { CONFIG } from "../config.js";
import { bus, detection, now } from "../core/bus.js";
import * as mic from "./mic.js";
import { resampleOffline } from "./resample.js";

export const TARGETS = ["SMOKE", "DOORBELL", "KNOCK"];
export const ALL_CLASSES = [...TARGETS, ...CONFIG.clap.backgroundClasses];
export const CLASS_NAMES = {
  SMOKE: "Alarma de humo", DOORBELL: "Timbre", KNOCK: "Llaman a la puerta",
  bg_silence: "Fondo · silencio", bg_speech: "Fondo · conversación", bg_tv_music: "Fondo · TV o música",
  bg_kitchen: "Fondo · ruidos de casa", bg_text: "Fondo (texto)",
};
const STORE_KEY = "diego-prototypes";
const PREPROCESS = "rms-normalized"; // los ejemplos se graban con la misma normalización que el bucle
const RANK = { baja: 0, media: 1, alta: 2 };
const UP = { baja: "media", media: "alta", alta: "alta" };

const st = {
  worker: null, ready: false, busy: false, recording: false, timer: null,
  examples: Object.fromEntries(ALL_CLASSES.map((c) => [c, []])),
  protos: {}, textProtos: {}, textBg: [], device: "wasm", badEmbeds: 0,
  occ: null, smokeLow: 0, lastMs: 0,
};

// ---------- Worker ----------
let nextId = 0;
const pending = new Map();
function createWorker() {
  st.worker?.terminate();
  for (const p of pending.values()) p.reject(new Error("Worker reiniciado"));
  pending.clear();
  st.worker = new Worker(new URL("../workers/clap.worker.js", import.meta.url), { type: "module" });
  st.worker.onmessage = ({ data }) => {
    if (data.status === "progress") {
      bus.emit("model:status", { model: "clap", status: "loading", progress: data.progress, file: data.file });
      return;
    }
    const p = pending.get(data.id);
    if (!p) return;
    pending.delete(data.id);
    data.status === "error" ? p.reject(new Error(data.message)) : p.resolve(data);
  };
}
function call(type, data = {}, transfer = []) {
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    st.worker.postMessage({ type, id, ...data }, transfer);
  });
}

// ---------- Vectores ----------
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
function meanNormalized(list) {
  const out = new Float32Array(list[0].length);
  for (const v of list) for (let i = 0; i < v.length; i++) out[i] += v[i];
  const n = Math.sqrt(dot(out, out)) || 1;
  for (let i = 0; i < out.length; i++) out[i] /= n;
  return out;
}

export function recomputePrototypes() {
  st.protos = {};
  for (const c of ALL_CLASSES) if (st.examples[c].length) st.protos[c] = meanNormalized(st.examples[c]);
  bus.emit("clap:examples", counts());
}

// ---------- Prototipos: guardar y cargar (solo embeddings, nunca audio) ----------
export const counts = () => Object.fromEntries(ALL_CLASSES.map((c) => [c, st.examples[c].length]));

export function toJson() {
  return {
    model: CONFIG.clap.modelId,
    created: new Date().toISOString(),
    note: "Solo embeddings de CLAP (512 por ejemplo). No contiene audio.",
    preprocess: PREPROCESS,
    classes: Object.fromEntries(ALL_CLASSES.map((c) => [c, st.examples[c].map((e) => Array.from(e, (x) => Math.round(x * 1e5) / 1e5))])),
  };
}

export function fromJson(data) {
  if (!data?.classes) throw new Error("Falta «classes»");
  const n = Object.values(data.classes).reduce((a, l) => a + (l?.length ?? 0), 0);
  if (n && data.preprocess !== PREPROCESS) {
    console.warn("CLAP: estos ejemplos se grabaron sin normalizar el volumen; conviene volver a grabarlos (panel D).");
  }
  for (const c of ALL_CLASSES) st.examples[c] = (data.classes[c] ?? []).map((e) => Float32Array.from(e));
  recomputePrototypes();
  save();
}

function save() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(toJson())); } catch { /* sin espacio o modo privado */ }
}

async function loadPrototypes() {
  try {
    const local = localStorage.getItem(STORE_KEY);
    if (local) return fromJson(JSON.parse(local));
  } catch { /* datos corruptos: se prueba el fichero */ }
  try {
    const r = await fetch(new URL("../../data/prototypes.json", import.meta.url), { cache: "no-store" });
    if (r.ok) fromJson(await r.json());
  } catch { /* sin prototipos: respaldo zero-shot */ }
}

// ---------- Respaldo zero-shot: embedding de texto por clase ----------
async function loadTextPrototypes() {
  const tpl = CONFIG.clap.zeroShot.template;
  const embedTexts = async (labels) => (await call("text", { texts: labels.map((l) => tpl.replace("{}", l)) })).embeds;
  for (const cls of TARGETS) st.textProtos[cls] = meanNormalized(await embedTexts(CONFIG.clap.labels[cls]));
  // El fondo es heterogéneo (voces, TV, silencio…): se guarda cada etiqueta y se puntúa con la mejor
  st.textBg = await embedTexts(CONFIG.clap.labels.BACKGROUND);
}

// ---------- Carga ----------
export async function init() {
  bus.emit("model:status", { model: "clap", status: "loading", progress: 0 });
  await loadPrototypes();
  const device = CONFIG.clap.device !== "wasm" && "gpu" in navigator ? "webgpu" : "wasm";
  createWorker();
  let info;
  try {
    info = await call("load", { device });
  } catch (err) {
    if (device !== "webgpu") throw err;
    console.warn("CLAP: WebGPU ha fallado, reintento en WASM", err);
    createWorker(); // en Transformers.js 4.3.2 el mismo worker no recarga bien
    info = await call("load", { device: "wasm" });
  }
  st.device = info.device;
  await loadTextPrototypes();
  st.ready = true;
  bus.emit("model:status", { model: "clap", status: "ready", device: `${info.device} ${info.dtype}` });
  st.timer = setInterval(tick, CONFIG.clap.hopMs);
}

// Si la GPU devuelve embeddings con NaN (fp16 en algunas tarjetas), se recarga CLAP en CPU
async function fallbackToWasm() {
  st.ready = false;
  console.warn("CLAP: embeddings no válidos en WebGPU; recargo en WASM (CPU)");
  bus.emit("model:status", { model: "clap", status: "loading", progress: 0 });
  createWorker();
  const info = await call("load", { device: "wasm" });
  st.device = info.device;
  await loadTextPrototypes();
  st.badEmbeds = 0;
  st.ready = true;
  bus.emit("model:status", { model: "clap", status: "ready", device: `${info.device} ${info.dtype}` });
}

// ---------- Clasificación de una ventana (8.1) ----------
function windowDecision(sims, thetaOf, source) {
  const [top, second] = sims;
  if (!top) return null;
  if (top.cls.startsWith("bg_")) return { background: true, cls: top.cls, s: top.s };
  const th = thetaOf(top.cls);
  const m = top.s - (second?.s ?? -1);
  if (top.s < th - CONFIG.clap.lowBand) return null;
  if (top.s < th || m < CONFIG.clap.minMargin) return { cls: top.cls, conf: "baja", s: top.s, m, source };
  if (source === "few" && top.s >= th + CONFIG.clap.highDelta && m >= CONFIG.clap.highMargin) return { cls: top.cls, conf: "alta", s: top.s, m, source };
  return { cls: top.cls, conf: "media", s: top.s, m, source }; // zero-shot nunca pasa de media
}

// Zero-shot (audio-texto). Las similitudes son bajas (0,2-0,5) y los pitidos se parecen entre sí, así que
// primero se exige superar al fondo y luego se mira el margen con la segunda clase para la confianza.
function zeroDecision(zero) {
  const Z = CONFIG.clap.zeroShot;
  const bg = zero.find((r) => r.cls === "bg_text");
  const [top, second] = zero.filter((r) => r.cls !== "bg_text");
  if (!top) return null;
  if (bg && bg.s >= top.s) return { background: true, cls: "bg_text", s: bg.s };
  const mBg = top.s - (bg?.s ?? -1);
  const m = top.s - (second?.s ?? -1);
  if (top.s < Z.theta - CONFIG.clap.lowBand || mBg < Z.bgMargin) return null;
  if (top.s < Z.theta || m < Z.minMargin || mBg < Z.mediumBgMargin) return { cls: top.cls, conf: "baja", s: top.s, m, source: "zero" };
  return { cls: top.cls, conf: "media", s: top.s, m, source: "zero" }; // zero-shot nunca pasa de media
}

export function classify(e) {
  const rank = (pool, protos, thetaOf) => pool.map((cls) => ({ cls, s: dot(e, protos[cls]), theta: thetaOf(cls) })).sort((a, b) => b.s - a.s);
  const fewTheta = (c) => CONFIG.clap.theta[c] ?? CONFIG.clap.theta.DOORBELL;
  const zeroTheta = () => CONFIG.clap.zeroShot.theta;

  // Few-shot con las clases (y fondos) que tienen ejemplos grabados
  const few = rank(ALL_CLASSES.filter((c) => st.protos[c]), st.protos, fewTheta);
  const fewRes = few.length ? windowDecision(few, fewTheta, "few") : null;
  if (fewRes && !fewRes.background) return { res: fewRes, bg: null, few, zero: [] };

  // Respaldo zero-shot para las clases SIN ejemplos. Antes, si había fondos grabados, el fondo few-shot
  // ganaba siempre y las clases sin calibrar (p. ej. el humo) no se llegaban a mirar nunca.
  const zeroPool = TARGETS.filter((c) => !st.protos[c] && st.textProtos[c]);
  let zero = [];
  let zeroRes = null;
  if (zeroPool.length) {
    zero = rank(zeroPool, st.textProtos, zeroTheta);
    if (st.textBg.length) zero.push({ cls: "bg_text", s: Math.max(...st.textBg.map((b) => dot(e, b))), theta: zeroTheta() });
    zero.sort((a, b) => b.s - a.s);
    zeroRes = zeroDecision(zero);
  }
  if (fewRes?.background) {
    // Un fondo grabado solo cede ante un zero-shot claro (confianza media)
    if (zeroRes && !zeroRes.background && zeroRes.conf === "media") return { res: zeroRes, bg: null, few, zero };
    return { res: null, bg: fewRes.cls, few, zero };
  }
  return { res: zeroRes?.background ? null : zeroRes, bg: zeroRes?.background ? zeroRes.cls : null, few, zero };
}

// ---------- Embedding de un clip a la frecuencia nativa ----------
// Lleva la ventana a un volumen de referencia (RMS objetivo, ganancia máxima y sin recortar picos)
export function normalizeLevel(samples) {
  const { targetDbfs, maxGainDb } = CONFIG.clap.normalize;
  let peak = 0;
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
  if (!peak) return samples;
  const gain = Math.min(10 ** ((targetDbfs - mic.dbfs(samples)) / 20), 10 ** (maxGainDb / 20), 0.99 / peak);
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = samples[i] * gain;
  return out;
}

const finite = (v) => v?.length > 0 && v.every(Number.isFinite);

export async function embedNative(samples) {
  const clip = await resampleOffline(normalizeLevel(samples), mic.sampleRate(), CONFIG.clap.sampleRate);
  const t0 = performance.now();
  const { embed } = await call("audio", { audio: clip }, [clip.buffer]);
  st.lastMs = performance.now() - t0;
  if (!finite(embed)) throw Object.assign(new Error("CLAP devolvió un embedding no válido (NaN)"), { invalid: true });
  st.badEmbeds = 0;
  return embed;
}

// ---------- Bucle (9.2) ----------
async function tick() {
  if (!st.ready || st.busy || st.recording) return; // descarta el ciclo si sigue ocupado
  const t = now(); // fin de la ventana analizada
  const clip = mic.lastSeconds(CONFIG.clap.windowMs / 1000);
  const level = mic.dbfs(clip);
  if (level < CONFIG.clap.gateDbfs) {
    bus.emit("perception:audio", { lastSound: "Silencio" });
    bus.emit("debug:clap", { gated: true, dbfs: level });
    handleWindow(null, t);
    return;
  }
  st.busy = true;
  try {
    const e = await embedNative(clip);
    const { res, bg, few, zero } = classify(e);
    bus.emit("debug:clap", { gated: false, dbfs: level, few, zero, ms: st.lastMs });
    if (bg) bus.emit("perception:audio", { lastSound: `Fondo (${CLASS_NAMES[bg] ?? bg})` });
    else if (!res) bus.emit("perception:audio", { lastSound: "Nada reconocible" });
    else bus.emit("perception:audio", { lastSound: `${CLASS_NAMES[res.cls]} · ${res.conf}${res.source === "zero" ? " (texto)" : ""}` });
    handleWindow(res, t);
  } catch (err) {
    console.error("CLAP:", err);
    if (err.invalid && ++st.badEmbeds >= 3 && st.device === "webgpu") {
      fallbackToWasm().catch((e) => { console.error("CLAP:", e); bus.emit("model:status", { model: "clap", status: "error" }); });
    }
  } finally {
    st.busy = false;
  }
}

// ---------- De ventanas a ocurrencias (7.2) ----------
function emit(o, conf, t, meta) {
  bus.emit("detection", detection({ source: "sound", type: o.cls, confidence: conf, score: o.lastS, t, meta }));
}

function handleWindow(res, t) {
  const S = CONFIG.sound;
  if (!res) {
    if (st.occ && ++st.occ.missed >= S.endAfterMissedWindows) st.occ = null; // la ocurrencia termina
    st.smokeLow = 0;
    return;
  }
  if (!st.occ || st.occ.cls !== res.cls) {
    st.occ = { cls: res.cls, start: t, streak: 0, conf: null, emitted: false, lowEmitted: false, missed: 0, lastS: res.s };
  }
  const o = st.occ;
  o.missed = 0;
  o.lastS = res.s;

  if (res.conf === "baja") {
    o.streak = 0;
    if (res.cls === "SMOKE") {
      // Excepción SMOKE: baja en ≥ 2 ventanas seguidas → «¿Alarma de humo?» a MODERADO
      if (++st.smokeLow >= CONFIG.smoke.lowConfMinWindows && !o.emitted && !o.lowEmitted) {
        o.lowEmitted = true;
        emit(o, "baja", t, { lowSmoke: true, windows: st.smokeLow, margin: res.m, mode: res.source });
      }
    } else if (!o.emitted && !o.lowEmitted) {
      o.lowEmitted = true; // una sola entrada «baja» por ocurrencia (historial en gris)
      emit(o, "baja", t, { windows: 1, margin: res.m, mode: res.source });
    }
    return;
  }

  st.smokeLow = 0;
  o.streak++;
  let conf = o.conf && RANK[o.conf] > RANK[res.conf] ? o.conf : res.conf;
  if (o.streak >= S.persistenceWindowsForUpgrade) conf = UP[conf]; // persistencia > 0,5 s: sube un escalón
  if (res.source === "zero" && conf === "alta") conf = "media";
  o.conf = conf;
  emit(o, conf, t, { sameOccurrence: o.emitted, windows: o.streak, margin: res.m, mode: res.source });
  o.emitted = true;
}

// ---------- Calibración (panel D, sección 14) ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function recordClip(onTick) {
  const ms = CONFIG.clap.exampleMs;
  st.recording = true;
  try {
    for (let left = ms; left > 0; left -= 250) { onTick?.(left); await sleep(Math.min(250, left)); }
    return mic.lastSeconds(ms / 1000);
  } finally {
    st.recording = false;
  }
}

export async function recordExample(cls, onTick) {
  if (!st.ready) throw new Error("CLAP no está cargado");
  const clip = await recordClip(onTick);
  st.examples[cls].push(await embedNative(clip));
  recomputePrototypes();
  save();
  return st.examples[cls].length;
}

export async function recordAndEvaluate(onTick) {
  if (!st.ready) throw new Error("CLAP no está cargado");
  const clip = await recordClip(onTick);
  const { res, bg, few, zero } = classify(await embedNative(clip));
  return { predicted: res ? res.cls : bg ?? "(nada)", conf: res?.conf ?? "", s: res?.s ?? (few[0] ?? zero[0])?.s ?? 0 };
}

export function removeLast(cls) { st.examples[cls].pop(); recomputePrototypes(); save(); }
export function clearClass(cls) { st.examples[cls] = []; recomputePrototypes(); save(); }
export const isReady = () => st.ready;
export const lastInferenceMs = () => st.lastMs;
