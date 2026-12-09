// main.js · Arranque: interfaz inmediata y, al pulsar Iniciar, cámara + micrófono + modelos en paralelo (sección 12.4).
// Cada señal funciona de forma independiente: si Whisper tarda, los sonidos y los gestos ya funcionan.
import { bus } from "./core/bus.js";
import "./core/privacy.js";
import "./core/logger.js";
import "./core/eventManager.js";
import { startMic } from "./audio/mic.js";
import * as sound from "./audio/soundDetector.js";
import * as voice from "./audio/voiceDetector.js";
import * as hands from "./vision/hands.js";
import { initWatch } from "./ui/watch.js";
import { initPerception } from "./ui/perception.js";
import { initHistory } from "./ui/history.js";
import { initPreferences } from "./ui/preferences.js";
import { initDebug } from "./ui/debug.js";

const $ = (id) => document.getElementById(id);

// ---------- Indicadores de la cabecera ----------
const IND_OF = { camara: "camara", manos: "camara", micro: "micro", clap: "clap", voz: "voz" };
const indState = {};
function setIndicator(model, status, extra = "") {
  const key = IND_OF[model];
  if (!key) return;
  // La «Cámara» solo está lista cuando también lo está el detector de manos
  if (model === "camara" && status === "ready" && indState.manos !== "ready") status = "loading";
  if (model === "manos") indState.manos = status;
  const ind = document.querySelector(`.ind[data-model="${key}"]`);
  ind.className = `ind ${status}`;
  ind.querySelector("b").textContent = extra;
  ind.title = `${model}: ${status}${extra ? ` (${extra})` : ""}`;
}
bus.on("model:status", ({ model, status, progress, device }) => {
  const extra = status === "loading" && progress != null ? `${Math.round(progress)} %` : status === "error" ? "error" : "";
  setIndicator(model, status, extra);
  if (status === "ready" && device) document.querySelector(`.ind[data-model="${IND_OF[model]}"]`).title += ` · ${device}`;
});

// Micrófono suspendido por el navegador → avisar en la cabecera (se reanuda con cualquier clic)
bus.on("mic:state", ({ state }) => {
  if (state === "running") setIndicator("micro", "ready");
  else setIndicator("micro", "error", "haz clic");
});

// ---------- Pie: FPS y latencia del último aviso ----------
let lastLatency = null;
bus.on("decision", ({ action, latencyMs }) => { if (latencyMs != null && ["new", "escalate", "fuse"].includes(action)) lastLatency = latencyMs; });
setInterval(() => {
  const fps = hands.getFps();
  $("fFps").textContent = fps ? fps.toFixed(0) : "—";
  $("fLat").textContent = lastLatency != null ? `${Math.round(lastLatency)} ms` : "—";
}, 1000);

// ---------- Interfaz ----------
initWatch();
initPerception();
initHistory();
initPreferences();
initDebug();

// ---------- Iniciar ----------
async function start() {
  const btn = $("btnStart");
  btn.disabled = true;
  btn.textContent = "Iniciando…";

  const fail = (model) => (err) => {
    console.error(model, err);
    bus.emit("model:status", { model, status: "error" });
  };

  // Cámara + manos (independiente del audio)
  const vision = hands.init($("video"), $("overlay")).catch((err) => {
    fail("manos")(err);
    fail("camara")(err);
    $("camLabel").textContent = `Sin cámara: ${err.message}`;
  });

  // Micrófono → CLAP y voz (cada uno por su lado)
  setIndicator("micro", "loading");
  const audio = startMic()
    .then(({ sampleRate }) => {
      setIndicator("micro", "ready", `${sampleRate / 1000} kHz`);
      // CLAP primero y Whisper después: cargar los dos a la vez en WebGPU puede tumbar la pestaña
      // (pérdida del dispositivo GPU). Los sonidos funcionan en cuanto CLAP está listo.
      return sound.init().catch(fail("clap")).then(() => voice.init().catch(fail("voz")));
    })
    .catch((err) => {
      fail("micro")(err);
      fail("clap")(err);
      fail("voz")(err);
    });

  await Promise.all([vision, audio]);
  btn.textContent = "En marcha";
}
$("btnStart").onclick = start;
