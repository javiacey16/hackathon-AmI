// audio/soundDetector.js · Sonidos con CLAP few-shot (secciones 8.1 y 9.2, Apéndice C.5).
// Bucle cada 0,5-1 s sobre los últimos 2 s → puerta de energía (pico) → embedding → clasificador few-shot
// (softmax + rechazo k-NN) o respaldo zero-shot → confianza → ocurrencias → Detection.
import { CONFIG } from "../config.js";
import { bus, detection, now } from "../core/bus.js";
import * as mic from "./mic.js";
import { dbfs, frameLevels, normalizeLevel, peakFrameDbfs } from "./level.js";
import { resampleOffline } from "./resample.js";
import { buildModel, crossValidate as cv, dot, softmaxProbs, topKMean } from "./fewshot.js";

export const TARGETS = ["SMOKE", "DOORBELL", "KNOCK"];
export const ALL_CLASSES = [...TARGETS, ...CONFIG.clap.backgroundClasses];
export const CLASS_NAMES = {
  SMOKE: "Alarma de humo", DOORBELL: "Timbre", KNOCK: "Llaman a la puerta",
  bg_silence: "Fondo · silencio", bg_speech: "Fondo · conversación", bg_tv_music: "Fondo · TV o música",
  bg_kitchen: "Fondo · ruidos de casa", bg_text: "Fondo (texto)",
};
const isBg = (c) => c.startsWith("bg_");
const STORE_KEY = "diego-prototypes";
// Cambia si cambia cómo se calcula un embedding: los ejemplos de otra versión no son comparables
const PREPROCESS = "v2:rms-20dBFS+repeatpad10s+ventanas2s";
const RANK = { baja: 0, media: 1, alta: 2 };
const UP = { baja: "media", media: "alta", alta: "alta" };

const st = {
  worker: null, ready: false, busy: false, recording: false, timer: null,
  recs: Object.fromEntries(ALL_CLASSES.map((c) => [c, []])), // por clase: [{ embeds: Float32Array[], clean }]
  model: { mode: null, classes: [], examples: {}, floors: {} },
  textProtos: {}, textBg: [], device: "wasm", badEmbeds: 0,
  bgAudio: [],      // fondos grabados en esta sesión (audio nativo, solo en memoria) para mezclar con los ejemplos
  occ: null, smokeLowSince: null, lastMs: 0, notice: "",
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
function meanNormalized(list) {
  const out = new Float32Array(list[0].length);
  for (const v of list) for (let i = 0; i < v.length; i++) out[i] += v[i];
  const n = Math.sqrt(dot(out, out)) || 1;
  for (let i = 0; i < out.length; i++) out[i] /= n;
  return out;
}

export function rebuildModel() {
  const t0 = performance.now();
  st.model = buildModel(st.recs, isBg, CONFIG.clap.fewShot);
  st.model.trainMs = performance.now() - t0;
  bus.emit("clap:examples", counts());
}

// ---------- Ejemplos: guardar y cargar (solo embeddings, nunca audio) ----------
export const counts = () => Object.fromEntries(ALL_CLASSES.map((c) => [c, {
  recordings: st.recs[c].length,
  windows: st.recs[c].reduce((a, r) => a + r.embeds.length, 0),
}]));
export const modelInfo = () => ({ mode: st.model.mode, floors: { ...st.model.floors }, trainMs: st.model.trainMs ?? 0, notice: st.notice });

const round = (e) => Array.from(e, (x) => Math.round(x * 1e4) / 1e4);
export function toJson() {
  return {
    model: CONFIG.clap.modelId,
    created: new Date().toISOString(),
    note: "Solo embeddings de CLAP (512 por ventana), agrupados por grabación. No contiene audio.",
    preprocess: PREPROCESS,
    classes: Object.fromEntries(ALL_CLASSES.map((c) => [c, st.recs[c].map((r) => ({ clean: r.clean, embeds: r.embeds.map(round) }))])),
  };
}

export function fromJson(data) {
  if (!data?.classes) throw new Error("Falta «classes»");
  const n = Object.values(data.classes).reduce((a, l) => a + (l?.length ?? 0), 0);
  if (n && data.preprocess !== PREPROCESS) {
    throw new Error("Son ejemplos de una versión anterior (otro preprocesado de CLAP): hay que volver a grabarlos");
  }
  for (const c of ALL_CLASSES) {
    st.recs[c] = (data.classes[c] ?? []).map((r) => ({ clean: r.clean, embeds: r.embeds.map((e) => Float32Array.from(e)) }));
  }
  rebuildModel();
  save();
}

function save() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(toJson())); }
  catch (err) { console.warn("CLAP: no se pudieron guardar los ejemplos en el navegador (usa «Guardar JSON»)", err); }
}

async function loadExamples() {
  try {
    const local = localStorage.getItem(STORE_KEY);
    if (local) return fromJson(JSON.parse(local));
  } catch (err) {
    st.notice = `Ejemplos guardados descartados: ${err.message}.`;
    console.warn("CLAP:", st.notice);
    localStorage.removeItem(STORE_KEY);
  }
  try {
    const r = await fetch(new URL("../../data/prototypes.json", import.meta.url), { cache: "no-store" });
    if (r.ok) fromJson(await r.json());
  } catch (err) {
    if (err.message.includes("versión anterior")) st.notice = `data/prototypes.json descartado: ${err.message}.`;
    /* sin ejemplos: respaldo zero-shot */
  }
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
  await loadExamples();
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
  loop();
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
// Respaldo k-NN (sin fondos grabados): umbral por clase = similitud mínima calculada de los ejemplos
function windowDecision(sims, thetaOf, source) {
  const [top, second] = sims;
  if (!top) return null;
  if (isBg(top.cls)) return { background: true, cls: top.cls, s: top.s };
  const th = thetaOf(top.cls);
  const m = top.s - (second?.s ?? -1);
  if (top.s < th - CONFIG.clap.lowBand) return null;
  if (top.s < th || m < CONFIG.clap.minMargin) return { cls: top.cls, conf: "baja", s: top.s, m, source };
  if (source === "few" && top.s >= th + CONFIG.clap.highDelta && m >= CONFIG.clap.highMargin) return { cls: top.cls, conf: "alta", s: top.s, m, source };
  return { cls: top.cls, conf: "media", s: top.s, m, source }; // zero-shot nunca pasa de media
}

// Softmax + rechazo de lo desconocido: la probabilidad da la confianza; el k-NN la limita
function lrDecision(rows) {
  const F = CONFIG.clap.fewShot;
  const [top, second] = rows;
  if (!top) return null;
  if (isBg(top.cls)) return { background: true, cls: top.cls, s: top.s };
  const m = top.s - (second?.s ?? 0);
  if (top.nn < top.floor - CONFIG.clap.lowBand) return null; // no se parece a ningún ejemplo de la clase
  let conf = top.s >= F.pHigh ? "alta" : top.s >= F.pMedium ? "media" : top.s >= F.pLow ? "baja" : null;
  if (!conf) return null;
  if (top.nn < top.floor) conf = "baja";
  return { cls: top.cls, conf, s: top.s, m, nn: top.nn, source: "few" };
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

// Filas few-shot de un modelo: [{ cls, s, theta, nn?, floor? }] ordenadas de mayor a menor
function fewRows(M, e) {
  const F = CONFIG.clap.fewShot;
  if (M.mode === "lr") {
    const p = softmaxProbs(M.lr, e);
    return M.classes.map((cls, i) => {
      const r = { cls, s: p[i], theta: F.pMedium };
      if (!isBg(cls)) Object.assign(r, { nn: topKMean(e, M.examples[cls], F.knnK), floor: M.floors[cls] });
      return r;
    }).sort((a, b) => b.s - a.s);
  }
  if (M.mode === "knn") {
    return M.classes.map((cls) => ({ cls, s: topKMean(e, M.examples[cls], F.knnK), theta: M.floors[cls] ?? 0 }))
      .sort((a, b) => b.s - a.s);
  }
  return [];
}
function fewDecision(M, rows) {
  if (M.mode === "lr") return lrDecision(rows);
  if (M.mode === "knn") return windowDecision(rows, (c) => M.floors[c] ?? CONFIG.clap.theta[c] ?? 0.75, "few");
  return null;
}

export function classify(e) {
  const few = fewRows(st.model, e);
  const fewRes = fewDecision(st.model, few);
  if (fewRes && !fewRes.background) return { res: fewRes, bg: null, few, zero: [] };

  // Respaldo zero-shot para las clases SIN ejemplos (p. ej. el humo si no se pudo grabar)
  const zeroPool = TARGETS.filter((c) => !st.recs[c].length && st.textProtos[c]);
  let zero = [];
  let zeroRes = null;
  if (zeroPool.length) {
    zero = zeroPool.map((cls) => ({ cls, s: dot(e, st.textProtos[cls]), theta: CONFIG.clap.zeroShot.theta }));
    if (st.textBg.length) zero.push({ cls: "bg_text", s: Math.max(...st.textBg.map((b) => dot(e, b))), theta: CONFIG.clap.zeroShot.theta });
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

// Para la validación cruzada: clase predicha por un modelo («(nada)» si se rechaza)
function predictWith(M, e) {
  const r = fewDecision(M, fewRows(M, e));
  if (!r) return "(nada)";
  return r.cls;
}

// ---------- Embedding de un clip a la frecuencia nativa ----------
const finite = (v) => v?.length > 0 && v.every(Number.isFinite);

export async function embedNative(samples) {
  const clip = await resampleOffline(normalizeLevel(samples, CONFIG.clap.normalize), mic.sampleRate(), CONFIG.clap.sampleRate);
  const t0 = performance.now();
  const { embed } = await call("audio", { audio: clip }, [clip.buffer]);
  st.lastMs = performance.now() - t0;
  if (!finite(embed)) throw Object.assign(new Error("CLAP devolvió un embedding no válido (NaN)"), { invalid: true });
  st.badEmbeds = 0;
  return embed;
}

// ---------- Bucle (9.2) ----------
const frameLen = () => Math.round((CONFIG.clap.gateFrameMs / 1000) * mic.sampleRate());
// Puerta efectiva: mínimo absoluto, o ruido de fondo + margen (el fondo nunca cuenta por encima de maxFloorDbfs)
export function effectiveGate() {
  const C = CONFIG.clap;
  return Math.max(C.gateDbfs, Math.min(mic.noiseFloor(), C.maxFloorDbfs) + C.aboveFloorDb);
}
const currentHop = () => (st.lastMs && st.lastMs <= CONFIG.clap.fastHopMaxInferMs ? CONFIG.clap.fastHopMs : CONFIG.clap.hopMs);

async function loop() {
  const t0 = performance.now();
  await tick();
  st.timer = setTimeout(loop, Math.max(50, currentHop() - (performance.now() - t0)));
}

async function tick() {
  if (!st.ready || st.busy || st.recording) return; // descarta el ciclo si sigue ocupado
  const t = now(); // fin de la ventana analizada
  const clip = mic.lastSeconds(CONFIG.clap.windowMs / 1000);
  const level = peakFrameDbfs(clip, frameLen());
  const gate = effectiveGate();
  if (level < gate) {
    bus.emit("perception:audio", { lastSound: "Silencio" });
    bus.emit("debug:clap", { gated: true, dbfs: level, gate });
    handleWindow(null, t);
    return;
  }
  st.busy = true;
  try {
    const e = await embedNative(clip);
    const { res, bg, few, zero } = classify(e);
    bus.emit("debug:clap", { gated: false, dbfs: level, gate, few, zero, ms: st.lastMs, hop: currentHop(), mode: st.model.mode });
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

// ---------- De ventanas a ocurrencias (7.2), medido en tiempo (el salto puede ser 0,5 o 1 s) ----------
function emit(o, conf, t, meta) {
  bus.emit("detection", detection({ source: "sound", type: o.cls, confidence: conf, score: o.lastS, t, meta }));
}

function handleWindow(res, t) {
  const S = CONFIG.sound;
  if (!res) {
    if (st.occ && t - st.occ.lastT >= S.endAfterMs) st.occ = null; // la ocurrencia termina
    st.smokeLowSince = null;
    return;
  }
  if (!st.occ || st.occ.cls !== res.cls) {
    st.occ = { cls: res.cls, start: t, streakStart: null, conf: null, emitted: false, lowEmitted: false, lastT: t, lastS: res.s };
  }
  const o = st.occ;
  o.lastT = t;
  o.lastS = res.s;

  if (res.conf === "baja") {
    o.streakStart = null;
    if (res.cls === "SMOKE") {
      // Excepción SMOKE: baja sostenida ≥ 1 s → «¿Alarma de humo?» a MODERADO
      st.smokeLowSince ??= t;
      if (t - st.smokeLowSince >= S.smokeLowMs && !o.emitted && !o.lowEmitted) {
        o.lowEmitted = true;
        emit(o, "baja", t, { lowSmoke: true, sustainedMs: t - st.smokeLowSince, margin: res.m, mode: res.source });
      }
    } else if (!o.emitted && !o.lowEmitted) {
      o.lowEmitted = true; // una sola entrada «baja» por ocurrencia (historial en gris)
      emit(o, "baja", t, { margin: res.m, mode: res.source });
    }
    return;
  }

  st.smokeLowSince = null;
  o.streakStart ??= t;
  let conf = o.conf && RANK[o.conf] > RANK[res.conf] ? o.conf : res.conf;
  if (t - o.streakStart >= S.persistMs) conf = UP[conf]; // detección sostenida: sube un escalón
  if (res.source === "zero" && conf === "alta") conf = "media";
  o.conf = conf;
  emit(o, conf, t, { sameOccurrence: o.emitted, sustainedMs: t - o.streakStart, margin: res.m, mode: res.source });
  o.emitted = true;
}

// ---------- Calibración (panel D, sección 14) ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// n elementos repartidos de forma uniforme (incluye el primero y el último)
function evenly(list, n) {
  if (list.length <= n) return list;
  if (n <= 1) return [list[Math.floor(list.length / 2)]];
  return Array.from({ length: n }, (_, i) => list[Math.round((i * (list.length - 1)) / (n - 1))]);
}

async function recordClip(ms, onTick) {
  for (let left = ms; left > 0; left -= 250) { onTick?.(left); await sleep(Math.min(250, left)); }
  return mic.lastSeconds(ms / 1000);
}

// Inicios (en muestras) de las ventanas de 2 s de una grabación; para un sonido objetivo, solo las que
// contienen su parte fuerte (un pico a ≤ eventWithinDb del pico de la grabación)
function windowStarts(clip, target) {
  const R = CONFIG.clap.record;
  const sr = mic.sampleRate();
  const win = Math.round((CONFIG.clap.windowMs / 1000) * sr);
  const hop = Math.round((R.windowHopMs / 1000) * sr);
  const starts = [];
  for (let s = 0; s + win <= clip.length; s += hop) starts.push(s);
  if (!target) return { win, starts };
  const fl = frameLen();
  const lv = frameLevels(clip, fl);
  const peak = Math.max(...lv);
  const gate = effectiveGate();
  if (peak < gate) {
    throw new Error(`no se oyó el sonido (pico ${peak.toFixed(0)} dBFS, puerta ${gate.toFixed(0)} dBFS): acércalo o sube el volumen`);
  }
  const winPeak = (s) => { let m = -120; for (let k = Math.floor(s / fl); k < Math.min(lv.length, Math.floor((s + win) / fl)); k++) m = Math.max(m, lv[k]); return m; };
  return { win, starts: starts.filter((s) => winPeak(s) >= peak - R.eventWithinDb) };
}

// Mezcla x con un trozo aleatorio de fondo a la SNR pedida (dB)
function mixWithBackground(x, snrDb) {
  const bg = st.bgAudio[Math.floor(Math.random() * st.bgAudio.length)];
  const off = Math.floor(Math.random() * Math.max(1, bg.length - x.length));
  const b = bg.subarray(off, off + x.length);
  const g = 10 ** ((dbfs(x) - dbfs(b) - snrDb) / 20);
  const out = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) out[i] = x[i] + g * (b[i] ?? 0);
  return out;
}

// Graba 4 s y guarda varias ventanas (y mezclas con fondo) como UNA grabación. onStatus(texto) informa del avance.
export async function recordExample(cls, onTick, onStatus) {
  if (!st.ready) throw new Error("CLAP no está cargado");
  const R = CONFIG.clap.record;
  const target = !isBg(cls);
  st.recording = true;
  try {
    const clip = await recordClip(R.ms, onTick);
    const { win, starts } = windowStarts(clip, target);
    const chosen = evenly(starts, target ? R.maxWindows : R.bgWindows);
    const noisy = target && st.bgAudio.length ? evenly(chosen, R.noisyCopies) : [];
    const total = chosen.length + noisy.length * R.snrDb.length;
    const embeds = [];
    for (const s of chosen) {
      onStatus?.(`Procesando ventana ${embeds.length + 1}/${total}…`);
      embeds.push(await embedNative(clip.subarray(s, s + win)));
    }
    const clean = embeds.length;
    for (const s of noisy) for (const snr of R.snrDb) {
      onStatus?.(`Procesando ventana ${embeds.length + 1}/${total} (con fondo a ${snr} dB)…`);
      embeds.push(await embedNative(mixWithBackground(clip.subarray(s, s + win), snr)));
    }
    // El fondo (salvo el silencio) se guarda en memoria para mezclarlo con los ejemplos que se graben después
    if (!target && cls !== "bg_silence") { st.bgAudio.push(clip); if (st.bgAudio.length > 8) st.bgAudio.shift(); }
    st.recs[cls].push({ embeds, clean });
    rebuildModel();
    save();
    return { recordings: st.recs[cls].length, windows: embeds.length, noisy: embeds.length - clean };
  } finally {
    st.recording = false;
  }
}

// Graba 4 s y clasifica cada ventana de 2 s (cada 0,5 s), como lo haría el bucle en vivo.
// Resultado: la detección más fuerte; si no hay ninguna, el fondo más visto; si no, «(nada)».
export async function recordAndEvaluate(onTick) {
  if (!st.ready) throw new Error("CLAP no está cargado");
  st.recording = true;
  try {
    const clip = await recordClip(CONFIG.clap.record.ms, onTick);
    const sr = mic.sampleRate();
    const win = Math.round((CONFIG.clap.windowMs / 1000) * sr);
    const hop = Math.round(0.5 * sr);
    const gate = effectiveGate();
    let best = null;
    const bgSeen = {};
    for (let s = 0; s + win <= clip.length; s += hop) {
      const w = clip.subarray(s, s + win);
      if (peakFrameDbfs(w, frameLen()) < gate) continue;
      const { res, bg } = classify(await embedNative(w));
      if (res && (!best || RANK[res.conf] > RANK[best.conf] || (res.conf === best.conf && res.s > best.s))) best = res;
      if (bg) bgSeen[bg] = (bgSeen[bg] ?? 0) + 1;
    }
    if (best) return { predicted: best.cls, conf: best.conf, s: best.s };
    const bg = Object.entries(bgSeen).sort((a, b) => b[1] - a[1])[0]?.[0];
    return { predicted: bg ?? "(nada)", conf: "", s: 0 };
  } finally {
    st.recording = false;
  }
}

// Validación cruzada dejando fuera cada grabación
export function crossValidate(onProgress) {
  return cv(st.recs, isBg, CONFIG.clap.fewShot, predictWith, onProgress);
}

export function removeLast(cls) { st.recs[cls].pop(); rebuildModel(); save(); }
export function clearClass(cls) { st.recs[cls] = []; rebuildModel(); save(); }
export const isReady = () => st.ready;
export const lastInferenceMs = () => st.lastMs;
