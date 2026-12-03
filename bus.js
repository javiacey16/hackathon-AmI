// bus.js: canal de mensajes entre las estaciones de habitación y el reloj.
//
// Dos transportes a la vez, con el mismo formato de mensaje:
//   1. BroadcastChannel: pestañas del mismo navegador (demo en un portátil).
//   2. Relé SSE de server.py (si la página se sirve con él): otro dispositivo
//      de la red local, p. ej. el móvil emparejado con el smartwatch.
// Por el bus solo viajan etiquetas («Timbre», 0,82, «Cocina»); nunca audio ni vídeo.

const CHANNEL = "ami-avisos";

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

export function createBus(onMessage, onStatus = () => {}) {
  const seen = new Set(); // los mensajes pueden llegar por los dos transportes: se filtran por id
  const deliver = (m) => {
    if (!m?.id || seen.has(m.id)) return;
    seen.add(m.id);
    if (seen.size > 1000) seen.delete(seen.values().next().value);
    onMessage(m);
  };

  const bc = new BroadcastChannel(CHANNEL);
  bc.onmessage = (e) => deliver(e.data);

  const status = { relay: false };
  let source = null;
  fetch("api/ping", { cache: "no-store" })
    .then((r) => {
      if (!r.ok) return;
      source = new EventSource("api/events");
      source.onopen = () => { status.relay = true; onStatus(status); };
      source.onerror = () => { status.relay = false; onStatus(status); };
      source.onmessage = (e) => { try { deliver(JSON.parse(e.data)); } catch { /* mensaje no válido */ } };
    })
    .catch(() => {});

  function send(msg) {
    const m = { ts: Date.now(), ...msg, id: msg.id ?? uid() };
    seen.add(m.id); // no procesar nuestro propio eco del relé
    bc.postMessage(m);
    if (source) {
      fetch("api/send", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(m) })
        .catch(() => {});
    }
    return m;
  }

  return { send, status };
}
