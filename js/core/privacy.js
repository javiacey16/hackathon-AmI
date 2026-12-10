// core/privacy.js · Modo privacidad (tijera 2 s) y preferencias de Diego (sección 11).
import { bus } from "./bus.js";

const PREFS_KEY = "diego-prefs";
const DEFAULT_PREFS = { DOORBELL: true, KNOCK: true, CALL_voice: true, CALL_gesture: true };

const state = { on: false, prefs: loadPrefs() };

function loadPrefs() {
  try {
    return { ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export const isPrivacyOn = () => state.on;
export const getPrefs = () => ({ ...state.prefs });

export function setPref(key, value) {
  if (!(key in DEFAULT_PREFS)) return; // la alarma de humo no es una preferencia: siempre activa
  state.prefs[key] = value;
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(state.prefs)); } catch { /* modo privado del navegador */ }
  bus.emit("prefs:changed", getPrefs());
}

// ¿Puede este tipo/fuente llegar al reloj ahora? Devuelve el motivo si no.
export function filterReason(type, source) {
  if (type === "SMOKE") return null; // nunca se silencia
  if (type === "CALL") {
    const key = source === "voice" ? "CALL_voice" : "CALL_gesture";
    if (!state.prefs[key]) return "desactivado en preferencias";
    if (state.on) return source === "voice" ? "privacidad (voz apagada)" : "privacidad (gesto ignorado)";
    return null;
  }
  if (!state.prefs[type]) return "desactivado en preferencias";
  if (state.on) return "privacidad (solo alarma de humo)";
  return null;
}

bus.on("privacy:toggle", () => {
  state.on = !state.on;
  bus.emit("privacy:changed", { on: state.on });
});
