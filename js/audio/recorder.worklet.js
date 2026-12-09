// recorder.worklet.js: se ejecuta en el hilo de audio.
// Recibe bloques de 128 muestras y los envía al hilo principal en paquetes de 4096.
class Recorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(4096);
    this.length = 0;
  }

  process(inputs) {
    const channel = inputs[0][0]; // primer canal de la primera entrada (mono)
    if (channel) {
      for (let i = 0; i < channel.length; i++) {
        this.buffer[this.length++] = channel[i];
        if (this.length === this.buffer.length) {
          this.port.postMessage(this.buffer, [this.buffer.buffer]); // se transfiere, no se copia
          this.buffer = new Float32Array(4096);
          this.length = 0;
        }
      }
    }
    return true; // seguir procesando
  }
}

registerProcessor("recorder", Recorder);
