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

// Paso bajo FIR de fase lineal (sinc con ventana de Blackman), ganancia 1 en continua.
// `cutoff` en ciclos por muestra (0,5 = Nyquist).
function lowpassTaps(cutoff, taps) {
  const h = new Float32Array(taps);
  const mid = (taps - 1) / 2;
  let sum = 0;
  for (let i = 0; i < taps; i++) {
    const x = i - mid;
    const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
    const w = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (taps - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (taps - 1));
    h[i] = sinc * w;
    sum += h[i];
  }
  for (let i = 0; i < taps; i++) h[i] /= sum;
  return h;
}

// En flujo: paso bajo FIR (corte a 0,45 × 16 kHz = 7,2 kHz, 63 coeficientes) + interpolación lineal.
// La media móvil de 3 anterior dejaba pasar casi sin atenuar lo que hay entre 8 y 16 kHz, que se plegaba
// sobre la banda de voz. Para Whisper se usa resampleOffline sobre el segmento completo.
export class StreamDownsampler {
  constructor(fromRate, toRate = 16000, frameSamples = 512, taps = 63) {
    this.step = fromRate / toRate;
    this.frameSamples = frameSamples;
    this.pos = 0;            // posición de la siguiente muestra de salida, en muestras de entrada
    this.h = fromRate > toRate ? lowpassTaps((0.45 * toRate) / fromRate, taps) : Float32Array.of(1);
    this.hist = new Float32Array(this.h.length - 1); // últimas muestras sin filtrar (memoria del FIR)
    this.last = 0;           // última muestra filtrada del bloque anterior (puente entre bloques)
    this.out = new Float32Array(frameSamples);
    this.outLen = 0;
  }

  // Devuelve las tramas completas de `frameSamples` muestras a 16 kHz
  push(chunk) {
    const n = chunk.length;
    const h = this.h, H = h.length;
    const buf = new Float32Array(H - 1 + n);
    buf.set(this.hist, 0);
    buf.set(chunk, H - 1);
    const src = new Float32Array(n + 1);
    src[0] = this.last;
    for (let i = 0; i < n; i++) {
      let acc = 0;
      for (let k = 0; k < H; k++) acc += h[k] * buf[i + k];
      src[i + 1] = acc;
    }
    this.hist = buf.slice(buf.length - (H - 1));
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
