// audio/resample.js · Remuestreo de calidad (OfflineAudioContext) y en flujo a 16 kHz para el VAD (sección 9.3).

// Clip completo: el navegador hace el filtrado antialiasing
export async function resampleOffline(samples, fromRate, toRate) {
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

// En flujo: media móvil de 3 (paso bajo sencillo) + interpolación lineal.
// Basta para el VAD; para Whisper se usa resampleOffline sobre el segmento completo.
export class StreamDownsampler {
  constructor(fromRate, toRate = 16000, frameSamples = 512) {
    this.step = fromRate / toRate;
    this.frameSamples = frameSamples;
    this.pos = 0;            // posición de la siguiente muestra de salida, en muestras de entrada
    this.prev1 = 0; this.prev2 = 0; // dos últimas muestras sin filtrar (media móvil)
    this.last = 0;           // última muestra filtrada del bloque anterior (puente entre bloques)
    this.out = new Float32Array(frameSamples);
    this.outLen = 0;
  }

  // Devuelve las tramas completas de `frameSamples` muestras a 16 kHz
  push(chunk) {
    const n = chunk.length;
    const src = new Float32Array(n + 1);
    src[0] = this.last;
    for (let i = 0; i < n; i++) {
      src[i + 1] = (chunk[i] + this.prev1 + this.prev2) / 3;
      this.prev2 = this.prev1;
      this.prev1 = chunk[i];
    }
    const frames = [];
    while (this.pos < n) {
      const i = Math.floor(this.pos);
      const f = this.pos - i;
      this.out[this.outLen++] = src[i] * (1 - f) + src[i + 1] * f;
      if (this.outLen === this.frameSamples) {
        frames.push(this.out);
        this.out = new Float32Array(this.frameSamples);
        this.outLen = 0;
      }
      this.pos += this.step;
    }
    this.pos -= n;
    this.last = src[n];
    return frames;
  }
}
