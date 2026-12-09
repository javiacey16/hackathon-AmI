// audio/mic.js · Captura del micrófono (sección 9.1).
// Cada bloque de 4096 muestras va a: búfer circular de 5 s (CLAP), medidor dBFS y remuestreo a 16 kHz (VAD).
import { CONFIG } from "../config.js";
import { bus } from "../core/bus.js";
import { StreamDownsampler } from "./resample.js";

const mic = { ctx: null, stream: null, ring: null, ringPos: 0, dbfs: -100, downsampler: null };
const frameListeners = new Set();
const chunkListeners = new Set();

export function dbfs(samples) {
  let s = 0;
  for (let i = 0; i < samples.length; i++) s += samples[i] * samples[i];
  return 10 * Math.log10(s / samples.length + 1e-12);
}

export async function startMic() {
  // El AudioContext se crea YA, dentro del clic en «Iniciar». Si se crea después de esperar el permiso
  // del micrófono, Chrome puede dejarlo suspendido (sin gesto del usuario) y no llega ningún audio.
  mic.ctx = new AudioContext();
  try {
    mic.stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
  } catch (err) {
    mic.ctx.close();
    mic.ctx = null;
    throw err;
  }
  await resumeAudio();
  // Por si aun así sigue suspendido: se reanuda con el siguiente clic o tecla
  const kick = () => { resumeAudio(); if (mic.ctx?.state === "running") { removeEventListener("pointerdown", kick); removeEventListener("keydown", kick); } };
  addEventListener("pointerdown", kick);
  addEventListener("keydown", kick);
  mic.ctx.onstatechange = () => bus.emit("mic:state", { state: mic.ctx.state });
  await mic.ctx.audioWorklet.addModule(new URL("./recorder.worklet.js", import.meta.url));
  const source = mic.ctx.createMediaStreamSource(mic.stream);
  const node = new AudioWorkletNode(mic.ctx, "recorder");
  const mute = mic.ctx.createGain();
  mute.gain.value = 0; // procesa sin sonar: el sistema no se escucha a sí mismo
  source.connect(node).connect(mute).connect(mic.ctx.destination);

  mic.ring = new Float32Array(mic.ctx.sampleRate * 5);
  mic.downsampler = new StreamDownsampler(mic.ctx.sampleRate, CONFIG.vad.sampleRate, CONFIG.vad.frameSamples);

  node.port.onmessage = ({ data }) => {
    for (let i = 0; i < data.length; i++) {
      mic.ring[mic.ringPos] = data[i];
      mic.ringPos = (mic.ringPos + 1) % mic.ring.length;
    }
    mic.dbfs = dbfs(data);
    bus.emit("perception:audio", { dbfs: mic.dbfs });
    for (const fn of chunkListeners) fn(data);
    if (frameListeners.size) {
      const frames = mic.downsampler.push(data);
      for (const f of frames) for (const fn of frameListeners) fn(f);
    }
  };
  return { sampleRate: mic.ctx.sampleRate };
}

async function resumeAudio() {
  if (mic.ctx && mic.ctx.state !== "running") {
    try { await Promise.race([mic.ctx.resume(), new Promise((r) => setTimeout(r, 1000))]); } catch {}
  }
}

export const sampleRate = () => mic.ctx?.sampleRate ?? 48000;
export const isRunning = () => !!mic.ctx;
export const currentDbfs = () => mic.dbfs;

// Últimos `seconds` segundos del búfer circular, en orden (frecuencia nativa)
export function lastSeconds(seconds) {
  const n = Math.min(mic.ring.length, Math.round(seconds * mic.ctx.sampleRate));
  const out = new Float32Array(n);
  const start = (mic.ringPos - n + mic.ring.length) % mic.ring.length;
  for (let i = 0; i < n; i++) out[i] = mic.ring[(start + i) % mic.ring.length];
  return out;
}

// Tramas de 512 muestras a 16 kHz (VAD)
export function onFrame16k(fn) { frameListeners.add(fn); return () => frameListeners.delete(fn); }
// Bloques crudos a la frecuencia nativa
export function onChunk(fn) { chunkListeners.add(fn); return () => chunkListeners.delete(fn); }
