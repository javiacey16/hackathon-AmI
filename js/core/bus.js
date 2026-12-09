// core/bus.js · Bus de eventos de la aplicación (Apéndice B).
// Los detectores solo emiten «detection»; solo eventManager decide niveles; solo la interfaz pinta.

const target = new EventTarget();

export const bus = {
  emit(type, detail = {}) {
    target.dispatchEvent(new CustomEvent(type, { detail }));
  },
  on(type, fn) {
    const handler = (e) => {
      try { fn(e.detail); } catch (err) { console.error(`[bus] ${type}:`, err); }
    };
    target.addEventListener(type, handler);
    return () => target.removeEventListener(type, handler);
  },
};

export const uid = () => Math.random().toString(36).slice(2, 9);
export const now = () => performance.now();

// Crea una Detection válida (contrato del Apéndice B)
export function detection({ source, type, confidence, score = 0, t = now(), meta = {} }) {
  return { id: uid(), t, source, type, confidence, score, meta };
}
