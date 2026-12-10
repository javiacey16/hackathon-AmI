// audio/level.js · Medidas de nivel y normalización de volumen (compartido por CLAP y Whisper).

// Nivel RMS en dBFS
export function dbfs(samples, from = 0, to = samples.length) {
  let s = 0;
  for (let i = from; i < to; i++) s += samples[i] * samples[i];
  return 10 * Math.log10(s / Math.max(1, to - from) + 1e-12);
}

// Nivel de las tramas de `frame` muestras (sin solapamiento): lista de dBFS
export function frameLevels(samples, frame) {
  const n = Math.max(1, Math.floor(samples.length / frame));
  const out = new Float32Array(n);
  for (let k = 0; k < n; k++) out[k] = dbfs(samples, k * frame, Math.min(samples.length, (k + 1) * frame));
  return out;
}

// Nivel de la trama más fuerte: detecta un golpe corto que en el RMS de 2 s se diluiría ~10 dB
export function peakFrameDbfs(samples, frame) {
  let max = -120;
  for (const v of frameLevels(samples, frame)) if (v > max) max = v;
  return max;
}

// Lleva el clip a un RMS de referencia, con ganancia máxima y sin recortar picos
export function normalizeLevel(samples, { targetDbfs, maxGainDb }) {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
  if (!peak) return new Float32Array(samples);
  const gain = Math.min(10 ** ((targetDbfs - dbfs(samples)) / 20), 10 ** (maxGainDb / 20), 0.99 / peak);
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = samples[i] * gain;
  return out;
}
