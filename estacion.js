// estacion.js: estación de habitación.
//
//   Micrófono → búfer de 3 s → CLAP (worker) → zero-shot + few-shot → histéresis → aviso
//   Cámara    → MediaPipe Pose → ¿muñeca derecha por encima de la cabeza ≥ N ms?  → aviso «te llaman»
//   Aviso     → bus.js (BroadcastChannel / relé SSE) → reloj.html (vibración + texto)
//
// Nada de audio ni de vídeo sale del navegador: solo etiquetas.

import { createBus, uid } from "./bus.js";
import {
  FilesetResolver,
  PoseLandmarker,
} from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/vision_bundle.mjs";

const CLAP_RATE = 48000;
const WINDOW_S = 3; // segundos de audio por análisis
const TICK_MS = 1000; // un análisis por segundo
const EXAMPLE_S = 3; // duración de cada ejemplo grabado
const ZERO_SCALE = 50; // temperatura del softmax de similitudes audio-texto
const HEARTBEAT_MS = 4000;
const STORE_KEY = "ami-sonidos-v1";
const SETTINGS_KEY = "ami-ajustes-v1";
const POSE_MODEL = "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task";

// Sonidos por defecto. urgency: urgente | aviso | fondo (fondo = clase de rechazo, nunca avisa)
const DEFAULT_SOUNDS = [
  { name: "Alarma de humo", icon: "🔥", prompt: "a smoke alarm beeping loudly", urgency: "urgente" },
  { name: "Timbre", icon: "🔔", prompt: "a doorbell ringing", urgency: "aviso" },
  { name: "Llaman a la puerta", icon: "🚪", prompt: "knocking on a door", urgency: "aviso" },
  { name: "Microondas", icon: "📟", prompt: "a microwave oven beeping", urgency: "aviso" },
  { name: "Teléfono", icon: "📱", prompt: "a phone ringing", urgency: "aviso" },
  { name: "Bebé llorando", icon: "👶", prompt: "a baby crying", urgency: "urgente" },
  { name: "Grifo abierto", icon: "💧", prompt: "water running from a tap", urgency: "aviso" },
  { name: "Ruido de fondo", icon: "🌫️", prompt: "quiet background noise", urgency: "fondo" },
  { name: "Gente hablando", icon: "🗣️", prompt: "people talking", urgency: "fondo" },
  { name: "Música o TV", icon: "📺", prompt: "music or television playing", urgency: "fondo" },
];

const DEFAULT_SETTINGS = { gate: -50, thrFew: 0.8, thrZero: 0.55, hold: 2, cooldown: 15, raiseMs: 1000 };

// ---------- Elementos ----------
const $ = (id) => document.getElementById(id);
const el = {
  txtRoom: $("txtRoom"), pillMic: $("pillMic"), pillCam: $("pillCam"), pillRelay: $("pillRelay"),
  btnStart: $("btnStart"), btnPause: $("btnPause"),
  nowIcon: $("nowIcon"), nowLabel: $("nowLabel"), meterFill: $("meterFill"), top3: $("top3"),
  progress: $("progress"), status: $("status"), btnTestSound: $("btnTestSound"), btnTestCall: $("btnTestCall"),
  video: $("video"), overlay: $("overlay"), camBox: $("camBox"), camBadge: $("camBadge"), chkPreview: $("chkPreview"),
  tblSounds: $("tblSounds"), selNewIcon: $("selNewIcon"), txtNewName: $("txtNewName"), txtNewPrompt: $("txtNewPrompt"),
  selNewUrgency: $("selNewUrgency"), btnAddSound: $("btnAddSound"), btnExport: $("btnExport"), fileImport: $("fileImport"),
  fileExample: $("fileExample"), btnReset: $("btnReset"), log: $("log"),
};

// ---------- Estado ----------
const params = new URLSearchParams(location.search);
const stationId = sessionStorage.getItem("ami-station") ?? uid();
sessionStorage.setItem("ami-station", stationId);

const settings = { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}") };
const state = {
  room: params.get("sala") ?? localStorage.getItem("ami-sala") ?? "Salón",
  sounds: loadSounds(),
  textEmbeds: [], textKey: "",
  clapReady: false, running: false, paused: false, busy: false, recording: false,
  streak: { id: null, n: 0 }, lastSent: {}, // histéresis y enfriamiento por sonido
  recent: new Map(), // avisoId → { soundId, embed } para aprender de «No era eso»
};

// ---------- Bus ----------
const bus = createBus(onBusMessage, (s) => {
  el.pillRelay.textContent = s.relay ? "📡 relé de red activo" : "📡 solo este navegador";
  el.pillRelay.className = `pill ${s.relay ? "on" : ""}`;
});

function onBusMessage(m) {
  if (m.type !== "feedback" || m.room !== state.room) return;
  const rec = state.recent.get(m.avisoId);
  if (m.verdict === "ok") {
    addLog(`✓ La persona confirmó «${m.label}»`);
    return;
  }
  // «No era eso»: falso positivo. Si era un sonido, el clip se aprende como «fondo».
  if (rec?.embed) {
    const bg = state.sounds.find((s) => s.urgency === "fondo" && s.name === "Ruido de fondo") ?? state.sounds.find((s) => s.urgency === "fondo");
    if (bg) {
      bg.examples.push(rec.embed);
      bg._proto = null;
      saveSounds();
      renderSounds();
      addLog(`✗ «${m.label}» era un falso positivo: aprendido como «${bg.name}»`, () => {
        const k = bg.examples.indexOf(rec.embed);
        if (k >= 0) { bg.examples.splice(k, 1); bg._proto = null; saveSounds(); renderSounds(); }
      });
      return;
    }
  }
  addLog(`✗ La persona marcó «${m.label}» como error`);
}

// ---------- Utilidades ----------
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function setStatus(text, kind = "") { el.status.textContent = text; el.status.className = `status ${kind}`; }

function normalize(v) {
  const n = Math.sqrt(dot(v, v)) || 1;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
  return out;
}
function prototypeOf(sound) {
  if (!sound.examples.length) return null;
  if (sound._proto) return sound._proto;
  const mean = new Float32Array(sound.examples[0].length);
  for (const e of sound.examples) for (let i = 0; i < e.length; i++) mean[i] += e[i];
  return (sound._proto = normalize(mean));
}
function softmax(xs) {
  const m = Math.max(...xs);
  const ex = xs.map((x) => Math.exp(x - m));
  const s = ex.reduce((a, b) => a + b, 0);
  return ex.map((x) => x / s);
}
function dbfs(samples) {
  let s = 0;
  for (let i = 0; i < samples.length; i++) s += samples[i] * samples[i];
  return 10 * Math.log10(s / samples.length + 1e-12);
}

// ---------- Persistencia (solo embeddings) ----------
function loadSounds() {
  try {
    const data = JSON.parse(localStorage.getItem(STORE_KEY));
    if (Array.isArray(data) && data.length) {
      return data.map((s) => ({ ...s, examples: s.examples.map((e) => Float32Array.from(e)) }));
    }
  } catch { /* datos corruptos: se usan los de por defecto */ }
  return DEFAULT_SOUNDS.map((s) => ({ id: uid(), notify: s.urgency !== "fondo", examples: [], ...s }));
}
function serializeSounds() {
  return state.sounds.map(({ _proto, examples, ...s }) => ({
    ...s, examples: examples.map((e) => Array.from(e, (x) => Math.round(x * 1e5) / 1e5)),
  }));
}
function saveSounds() { localStorage.setItem(STORE_KEY, JSON.stringify(serializeSounds())); }
function saveSettings() { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); }

// ---------- Worker de CLAP ----------
let worker = null;
let nextId = 0;
const pending = new Map();
function createWorker() {
  worker?.terminate();
  for (const p of pending.values()) p.reject(new Error("Worker reiniciado"));
  pending.clear();
  worker = new Worker(new URL("./clap-worker.js", import.meta.url), { type: "module" });
  worker.onmessage = ({ data }) => {
    if (data.status === "progress") {
      el.progress.hidden = false;
      el.progress.value = data.progress;
      setStatus(`Descargando ${data.file}: ${Math.round(data.progress)} %`);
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
    worker.postMessage({ type, id, ...data }, transfer);
  });
}

async function loadClap() {
  createWorker();
  const device = "gpu" in navigator ? "webgpu" : "wasm";
  try {
    const r = await call("load", { device });
    addLog(`CLAP cargado en ${(r.ms / 1000).toFixed(1)} s (${r.device}, ${r.dtype})`);
  } catch (err) {
    if (device !== "webgpu") throw err;
    createWorker(); // tras un fallo, el worker no recarga bien: uno nuevo en WASM
    const r = await call("load", { device: "wasm" });
    addLog(`CLAP cargado en WASM (WebGPU falló: ${err.message}) en ${(r.ms / 1000).toFixed(1)} s`);
  }
  state.clapReady = true;
  el.progress.hidden = true;
  await ensureTextEmbeds();
  renderSounds(); // habilita los botones de grabar
}

const promptsFor = () => state.sounds.map((s) => s.prompt?.trim() || s.name);
async function ensureTextEmbeds() {
  const texts = promptsFor();
  const key = texts.join("\n");
  if (!state.clapReady || key === state.textKey) return;
  const { embeds } = await call("text", { texts });
  state.textEmbeds = embeds;
  state.textKey = key;
}

// ---------- Micrófono ----------
const mic = { ctx: null, stream: null, ring: null, ringPos: 0, onChunk: null };

async function startMic() {
  mic.stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
  mic.ctx = new AudioContext();
  await mic.ctx.audioWorklet.addModule(new URL("./recorder.worklet.js", import.meta.url));
  const source = mic.ctx.createMediaStreamSource(mic.stream);
  const node = new AudioWorkletNode(mic.ctx, "recorder");
  const mute = mic.ctx.createGain();
  mute.gain.value = 0;
  source.connect(node).connect(mute).connect(mic.ctx.destination);
  mic.ring = new Float32Array(mic.ctx.sampleRate * 5);
  node.port.onmessage = ({ data }) => {
    for (let i = 0; i < data.length; i++) {
      mic.ring[mic.ringPos] = data[i];
      mic.ringPos = (mic.ringPos + 1) % mic.ring.length;
    }
    const level = Math.max(0, Math.min(1, (dbfs(data) + 70) / 70));
    el.meterFill.style.width = `${(level * 100).toFixed(0)}%`;
    mic.onChunk?.(data);
  };
}

function lastSeconds(seconds) {
  const n = Math.min(mic.ring.length, Math.round(seconds * mic.ctx.sampleRate));
  const out = new Float32Array(n);
  const start = (mic.ringPos - n + mic.ring.length) % mic.ring.length;
  for (let i = 0; i < n; i++) out[i] = mic.ring[(start + i) % mic.ring.length];
  return out;
}

function recordClip(seconds) {
  return new Promise((resolve) => {
    const need = Math.round(seconds * mic.ctx.sampleRate);
    const out = new Float32Array(need);
    let got = 0;
    mic.onChunk = (chunk) => {
      const n = Math.min(chunk.length, need - got);
      out.set(chunk.subarray(0, n), got);
      got += n;
      if (got >= need) { mic.onChunk = null; resolve(out); }
    };
  });
}

async function resample(samples, fromRate, toRate = CLAP_RATE) {
  if (fromRate === toRate) return new Float32Array(samples);
  const length = Math.ceil((samples.length * toRate) / fromRate);
  const offline = new OfflineAudioContext(1, length, toRate);
  const buffer = offline.createBuffer(1, samples.length, fromRate);
  buffer.copyToChannel(samples, 0);
  const src = offline.createBufferSource();
  src.buffer = buffer;
  src.connect(offline.destination);
  src.start();
  return new Float32Array((await offline.startRendering()).getChannelData(0));
}

async function embed(clip48k) {
  const { embed: e } = await call("audio", { audio: clip48k }, [clip48k.buffer]);
  return e;
}

// ---------- Clasificación y decisión ----------
function classify(e) {
  const sims = state.textEmbeds.map((t) => dot(e, t));
  const probs = softmax(sims.map((s) => s * ZERO_SCALE));
  const zero = state.sounds.map((s, i) => ({ sound: s, score: probs[i] })).sort((a, b) => b.score - a.score);
  const few = state.sounds.filter((s) => s.examples.length)
    .map((s) => ({ sound: s, score: dot(e, prototypeOf(s)) })).sort((a, b) => b.score - a.score);
  return { zero, few };
}

// Few-shot manda si supera su umbral; si no, zero-shot. Las clases «fondo» nunca avisan.
function decide({ zero, few }) {
  if (few[0] && few[0].score >= settings.thrFew) return { sound: few[0].sound, conf: few[0].score, method: "few-shot" };
  if (zero[0] && zero[0].score >= settings.thrZero) return { sound: zero[0].sound, conf: zero[0].score, method: "zero-shot" };
  return null;
}

let soundTimer = null;
async function soundTick() {
  if (!state.running || state.paused || state.busy || state.recording || !state.clapReady) return;
  const clip = lastSeconds(WINDOW_S);
  const level = dbfs(clip);
  if (level < settings.gate) {
    showNow("🔇", `Silencio (${level.toFixed(0)} dBFS)`);
    state.streak = { id: null, n: 0 };
    return;
  }
  state.busy = true;
  try {
    const e = await embed(await resample(clip, mic.ctx.sampleRate));
    await ensureTextEmbeds();
    const res = classify(e);
    el.top3.textContent =
      "zero-shot: " + res.zero.slice(0, 3).map((r) => `${r.sound.name} ${r.score.toFixed(2)}`).join(" · ") + "\n" +
      "few-shot:  " + (res.few.length ? res.few.slice(0, 3).map((r) => `${r.sound.name} ${r.score.toFixed(2)}`).join(" · ") : "(sin ejemplos)");
    const cand = decide(res);
    if (!cand || cand.sound.urgency === "fondo") {
      showNow(cand?.sound.icon ?? "👂", cand ? `${cand.sound.name} (no avisa)` : "Nada reconocible");
      state.streak = { id: null, n: 0 };
      return;
    }
    state.streak = state.streak.id === cand.sound.id ? { id: cand.sound.id, n: state.streak.n + 1 } : { id: cand.sound.id, n: 1 };
    showNow(cand.sound.icon, `${cand.sound.name} · ${Math.round(cand.conf * 100)} % (${cand.method}) ${state.streak.n}/${settings.hold}`);
    if (state.streak.n < settings.hold) return;
    if (!cand.sound.notify) return; // la persona ha elegido no saber de este sonido
    const last = state.lastSent[cand.sound.id] ?? 0;
    if (Date.now() - last < settings.cooldown * 1000) return;
    state.lastSent[cand.sound.id] = Date.now();
    sendAviso({ kind: "sound", label: cand.sound.name, icon: cand.sound.icon, urgency: cand.sound.urgency, confidence: cand.conf, method: cand.method }, { soundId: cand.sound.id, embed: e });
  } catch (err) {
    setStatus(err.message, "error");
  } finally {
    state.busy = false;
  }
}

function showNow(icon, label) { el.nowIcon.textContent = icon; el.nowLabel.textContent = label; }

function sendAviso(aviso, memory = {}) {
  const m = bus.send({ type: "aviso", room: state.room, stationId, ...aviso });
  state.recent.set(m.id, memory);
  if (state.recent.size > 30) state.recent.delete(state.recent.keys().next().value);
  addLog(`➜ Aviso enviado: ${aviso.icon} ${aviso.label}${aviso.confidence != null ? ` (${Math.round(aviso.confidence * 100)} %)` : ""}${aviso.test ? " [prueba]" : ""}`);
}

// ---------- Cámara y postura ----------
let pose = null;
const cam = { stream: null, lastT: 0, raiseStart: null, lastRaised: 0, lastCall: 0 };

async function startCamera() {
  cam.stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 } });
  el.video.srcObject = cam.stream;
  await el.video.play();
}

async function loadPose() {
  const files = await FilesetResolver.forVisionTasks("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm");
  const opts = (delegate) => ({ baseOptions: { modelAssetPath: POSE_MODEL, delegate }, runningMode: "VIDEO", numPoses: 3 });
  try {
    pose = await PoseLandmarker.createFromOptions(files, opts("GPU"));
  } catch {
    pose = await PoseLandmarker.createFromOptions(files, opts("CPU"));
  }
}

// Índices de MediaPipe Pose (lado anatómico de la persona, no de la imagen)
const NOSE = 0, R_SHOULDER = 12, R_ELBOW = 14, R_WRIST = 16;
const vis = (p) => p.visibility ?? 1;
function rightHandRaised(lm) {
  const w = lm[R_WRIST], s = lm[R_SHOULDER], n = lm[NOSE];
  if (vis(w) < 0.5 || vis(s) < 0.5) return false;
  return w.y < n.y && w.y < s.y - 0.05; // muñeca por encima de la nariz: gesto amplio, no accidental
}

const BONES = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [0, 11], [0, 12]];
function drawPoses(poses, raisedFlags) {
  const c = el.overlay;
  const w = (c.width = el.video.videoWidth || 640);
  const h = (c.height = el.video.videoHeight || 480);
  const g = c.getContext("2d");
  g.clearRect(0, 0, w, h);
  poses.forEach((lm, k) => {
    const raised = raisedFlags[k];
    for (const [a, b] of BONES) {
      const rightArm = (a === 12 && b === 14) || (a === 14 && b === 16);
      g.strokeStyle = rightArm ? (raised ? "#22c55e" : "#facc15") : "rgba(255,255,255,0.7)";
      g.lineWidth = rightArm ? 6 : 3;
      g.beginPath();
      g.moveTo(lm[a].x * w, lm[a].y * h);
      g.lineTo(lm[b].x * w, lm[b].y * h);
      g.stroke();
    }
  });
}

function poseLoop() {
  requestAnimationFrame(poseLoop);
  if (!pose || !state.running || state.paused || el.video.readyState < 2) return;
  const now = performance.now();
  if (now - cam.lastT < 100) return; // ≈10 fps bastan para un gesto lento
  cam.lastT = now;
  const result = pose.detectForVideo(el.video, now);
  const poses = result.landmarks ?? [];
  const flags = poses.map(rightHandRaised);
  drawPoses(poses, flags);
  const raised = flags.some(Boolean);
  if (raised) {
    cam.lastRaised = now;
    cam.raiseStart ??= now;
    const held = now - cam.raiseStart;
    el.camBadge.textContent = `✋ Mano derecha arriba ${(held / 1000).toFixed(1)} s / ${(settings.raiseMs / 1000).toFixed(1)} s`;
    if (held >= settings.raiseMs && now - cam.lastCall > 8000) {
      cam.lastCall = now;
      sendAviso({ kind: "call", label: "Alguien te llama", icon: "✋", urgency: "aviso", confidence: null, method: "postura" });
    }
  } else {
    if (now - cam.lastRaised > 300) cam.raiseStart = null; // tolera fotogramas sueltos sin detección
    el.camBadge.textContent = poses.length ? `${poses.length} persona(s) · ninguna mano derecha arriba` : "Nadie a la vista";
  }
}

// ---------- Arranque, pausa, latido ----------
async function start() {
  el.btnStart.disabled = true;
  try {
    setStatus("Pidiendo micrófono y cámara…");
    await startMic();
    setPill(el.pillMic, "on", "🎤 escuchando");
    try {
      await startCamera();
      setPill(el.pillCam, "on", "📷 mirando");
    } catch (err) {
      addLog(`Sin cámara: ${err.message}`);
      setPill(el.pillCam, "off", "📷 sin cámara");
    }
    state.running = true;
    setStatus("Cargando modelos… (la primera vez tarda)");
    await Promise.all([
      loadClap(),
      cam.stream ? loadPose().then(() => addLog("MediaPipe Pose cargado")) : Promise.resolve(),
    ]);
    soundTimer = setInterval(soundTick, TICK_MS);
    el.btnPause.disabled = false;
    setStatus("Escuchando y mirando. Los avisos van al reloj.", "ok");
    heartbeat();
  } catch (err) {
    setStatus(`No se ha podido arrancar: ${err.message}`, "error");
    el.btnStart.disabled = false;
  }
}

function setPill(p, kind, text) { p.className = `pill ${kind}`; p.textContent = text; }

function togglePause() {
  state.paused = !state.paused;
  for (const t of [...(mic.stream?.getTracks() ?? []), ...(cam.stream?.getTracks() ?? [])]) t.enabled = !state.paused;
  el.btnPause.textContent = state.paused ? "▶ Reanudar" : "⏸ Pausar (privacidad)";
  if (state.paused) {
    setPill(el.pillMic, "paused", "🎤 en pausa");
    if (cam.stream) setPill(el.pillCam, "paused", "📷 en pausa");
    showNow("⏸", "En pausa: no escucho ni miro");
  } else {
    setPill(el.pillMic, "on", "🎤 escuchando");
    if (cam.stream) setPill(el.pillCam, "on", "📷 mirando");
  }
  addLog(state.paused ? "Pausado por privacidad" : "Reanudado");
  heartbeat(); // el reloj se entera al momento
}

// El reloj sabe en todo momento qué habitaciones le están escuchando
function heartbeat() {
  bus.send({ type: "latido", room: state.room, stationId, mic: !!mic.stream, cam: !!cam.stream, paused: state.paused, running: state.running });
}
setInterval(() => state.running && heartbeat(), HEARTBEAT_MS);
window.addEventListener("pagehide", () => bus.send({ type: "adios", room: state.room, stationId }));

// ---------- Tabla de sonidos ----------
const URGENCY_TEXT = { urgente: "Urgente", aviso: "Aviso", fondo: "Fondo" };
function renderSounds() {
  el.tblSounds.innerHTML = state.sounds.map((s, i) => `
    <tr class="${s.urgency === "fondo" ? "bg" : ""}">
      <td class="icon">${esc(s.icon)}</td>
      <td><strong>${esc(s.name)}</strong></td>
      <td><input type="text" data-i="${i}" data-f="prompt" value="${esc(s.prompt ?? "")}" size="22" aria-label="Descripción en inglés de ${esc(s.name)}" /></td>
      <td><select data-i="${i}" data-f="urgency" aria-label="Tipo de ${esc(s.name)}">
        ${Object.entries(URGENCY_TEXT).map(([k, v]) => `<option value="${k}" ${k === s.urgency ? "selected" : ""}>${v}</option>`).join("")}
      </select></td>
      <td><input type="checkbox" data-i="${i}" data-f="notify" ${s.notify ? "checked" : ""} ${s.urgency === "fondo" ? "disabled" : ""} aria-label="Avisar de ${esc(s.name)}" /></td>
      <td>${s.examples.length}</td>
      <td class="row-actions">
        <button class="small" data-act="rec" data-i="${i}" ${state.clapReady && !state.recording ? "" : "disabled"}>● Grabar ejemplo</button>
        <button class="small secondary" data-act="file" data-i="${i}" ${state.clapReady ? "" : "disabled"}>Subir</button>
        <button class="small secondary" data-act="undo" data-i="${i}" ${s.examples.length ? "" : "disabled"}>Quitar último</button>
        <button class="small secondary" data-act="del" data-i="${i}">Eliminar</button>
      </td>
    </tr>`).join("");
}

el.tblSounds.addEventListener("change", (e) => {
  const i = Number(e.target.dataset.i);
  const f = e.target.dataset.f;
  if (Number.isNaN(i) || !f) return;
  const s = state.sounds[i];
  if (f === "notify") s.notify = e.target.checked;
  else if (f === "urgency") { s.urgency = e.target.value; if (s.urgency === "fondo") s.notify = false; }
  else if (f === "prompt") s.prompt = e.target.value.trim();
  saveSounds();
  renderSounds();
});

let fileTarget = null;
el.tblSounds.addEventListener("click", async (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  const i = Number(b.dataset.i);
  const s = state.sounds[i];
  switch (b.dataset.act) {
    case "rec": await recordExamples(s, 1); break;
    case "file": fileTarget = s; el.fileExample.click(); break;
    case "undo": s.examples.pop(); s._proto = null; saveSounds(); renderSounds(); break;
    case "del":
      if (confirm(`¿Eliminar «${s.name}» y sus ejemplos?`)) { state.sounds.splice(i, 1); saveSounds(); renderSounds(); }
      break;
  }
});

async function recordExamples(sound, count) {
  if (!mic.ctx || !state.clapReady) return setStatus("Empieza a escuchar antes de grabar ejemplos.", "warn");
  state.recording = true; // la detección se para mientras se graba
  renderSounds();
  try {
    for (let k = 1; k <= count; k++) {
      for (let c = 3; c > 0; c--) { setStatus(`«${sound.name}» ejemplo ${k}/${count}: haz sonar el aparato en ${c}…`, "warn"); await sleep(1000); }
      const clipP = recordClip(EXAMPLE_S);
      for (let c = EXAMPLE_S; c > 0; c--) { setStatus(`🔴 Grabando «${sound.name}» ${k}/${count}… ${c} s`, "warn"); await sleep(1000); }
      const clip = await clipP;
      setStatus("Calculando embedding…");
      sound.examples.push(await embed(await resample(clip, mic.ctx.sampleRate)));
      sound._proto = null;
      saveSounds();
      renderSounds();
    }
    setStatus(`«${sound.name}» tiene ${sound.examples.length} ejemplo(s). Ya puedo reconocerlo.`, "ok");
    addLog(`Ejemplos grabados para ${sound.icon} ${sound.name}: ${sound.examples.length}`);
  } catch (err) {
    setStatus(err.message, "error");
  } finally {
    state.recording = false;
    state.streak = { id: null, n: 0 };
    renderSounds();
  }
}

el.fileExample.onchange = async () => {
  const f = el.fileExample.files[0];
  el.fileExample.value = "";
  if (!f || !fileTarget) return;
  try {
    const ctx = mic.ctx ?? new AudioContext();
    const buf = await ctx.decodeAudioData(await f.arrayBuffer());
    const mono = new Float32Array(buf.length);
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const ch = buf.getChannelData(c);
      for (let i = 0; i < ch.length; i++) mono[i] += ch[i] / buf.numberOfChannels;
    }
    fileTarget.examples.push(await embed(await resample(mono, buf.sampleRate)));
    fileTarget._proto = null;
    saveSounds();
    renderSounds();
    setStatus(`Ejemplo añadido a «${fileTarget.name}».`, "ok");
  } catch (err) {
    setStatus(`No se ha podido leer el fichero: ${err.message}`, "error");
  }
};

el.btnAddSound.onclick = async () => {
  const name = el.txtNewName.value.trim();
  if (!name) return el.txtNewName.focus();
  if (state.sounds.some((s) => s.name.toLowerCase() === name.toLowerCase())) return setStatus("Ya existe un sonido con ese nombre.", "warn");
  const urgency = el.selNewUrgency.value;
  const sound = { id: uid(), name, icon: el.selNewIcon.value, prompt: el.txtNewPrompt.value.trim(), urgency, notify: urgency !== "fondo", examples: [] };
  state.sounds.push(sound);
  el.txtNewName.value = el.txtNewPrompt.value = "";
  saveSounds();
  renderSounds();
  await recordExamples(sound, 3);
};

el.btnExport.onclick = () => {
  const url = URL.createObjectURL(new Blob([JSON.stringify({ model: "Xenova/clap-htsat-unfused", sounds: serializeSounds() })], { type: "application/json" }));
  Object.assign(document.createElement("a"), { href: url, download: "sonidos-casa.json" }).click();
  URL.revokeObjectURL(url);
};
el.fileImport.onchange = async () => {
  const f = el.fileImport.files[0];
  el.fileImport.value = "";
  if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    state.sounds = data.sounds.map((s) => ({ ...s, id: s.id ?? uid(), examples: s.examples.map((e) => Float32Array.from(e)) }));
    saveSounds();
    renderSounds();
    setStatus(`Importados ${state.sounds.length} sonidos.`, "ok");
  } catch (err) {
    setStatus(`JSON no válido: ${err.message}`, "error");
  }
};
el.btnReset.onclick = () => {
  if (!confirm("¿Volver a los sonidos por defecto? Se pierden los ejemplos grabados.")) return;
  localStorage.removeItem(STORE_KEY);
  state.sounds = loadSounds();
  renderSounds();
};

// ---------- Ajustes ----------
const SLIDERS = [
  ["rngGate", "outGate", "gate", (v) => `${v}`],
  ["rngFew", "outFew", "thrFew", (v) => v.toFixed(2)],
  ["rngZero", "outZero", "thrZero", (v) => v.toFixed(2)],
  ["rngHold", "outHold", "hold", (v) => `${v}`],
  ["rngCooldown", "outCooldown", "cooldown", (v) => `${v} s`],
  ["rngRaise", "outRaise", "raiseMs", (v) => `${v}`],
];
for (const [rng, out, key, fmt] of SLIDERS) {
  const r = $(rng), o = $(out);
  r.value = settings[key];
  o.textContent = fmt(settings[key]);
  r.oninput = () => { settings[key] = Number(r.value); o.textContent = fmt(settings[key]); saveSettings(); };
}

// ---------- Registro ----------
function addLog(text, undo) {
  const li = document.createElement("li");
  li.innerHTML = `<time>${new Date().toLocaleTimeString()}</time><span class="grow">${esc(text)}</span>`;
  if (undo) {
    const b = document.createElement("button");
    b.className = "small secondary";
    b.textContent = "Deshacer";
    b.onclick = () => { undo(); b.disabled = true; addLog("Aprendizaje deshecho"); };
    li.append(b);
  }
  el.log.prepend(li);
  while (el.log.children.length > 60) el.log.lastChild.remove();
}

// ---------- Eventos ----------
el.txtRoom.value = state.room;
el.txtRoom.onchange = () => {
  bus.send({ type: "adios", room: state.room, stationId });
  state.room = el.txtRoom.value.trim() || "Salón";
  localStorage.setItem("ami-sala", state.room);
  heartbeat();
};
el.btnStart.onclick = start;
el.btnPause.onclick = togglePause;
el.chkPreview.onchange = () => el.camBox.classList.toggle("hidden-preview", !el.chkPreview.checked);
el.btnTestSound.onclick = () => sendAviso({ kind: "sound", label: "Timbre", icon: "🔔", urgency: "aviso", confidence: 0.9, method: "prueba", test: true });
el.btnTestCall.onclick = () => sendAviso({ kind: "call", label: "Alguien te llama", icon: "✋", urgency: "aviso", confidence: null, method: "prueba", test: true });

renderSounds();
requestAnimationFrame(poseLoop);
