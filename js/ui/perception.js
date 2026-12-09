// ui/perception.js · Panel «Lo que percibe el sistema» (sección 13.5). Se repinta como máximo 4 veces por segundo.
import { CONFIG } from "../config.js";
import { bus } from "../core/bus.js";

const $ = (id) => document.getElementById(id);
const st = { dbfs: null, lastSound: "—", voiceState: "—", gesture: "—", camLabel: null, dirty: true };

const toPct = (db) => Math.max(0, Math.min(100, ((db + 70) / 70) * 100)); // −70 dBFS → 0 %, 0 dBFS → 100 %

function render() {
  if (!st.dirty) return;
  st.dirty = false;
  if (st.dbfs != null) {
    $("pMeter").style.width = `${toPct(st.dbfs).toFixed(0)}%`;
    $("pDb").textContent = `${Math.round(st.dbfs)} dB`;
  }
  $("pGate").style.left = `${toPct(CONFIG.clap.gateDbfs)}%`;
  $("pSound").textContent = st.lastSound;
  $("pVoice").textContent = st.voiceState;
  $("pGesture").textContent = st.gesture;
}

export function initPerception() {
  bus.on("perception:audio", (p) => {
    if (p.dbfs != null) st.dbfs = p.dbfs;
    if (p.lastSound != null) st.lastSound = p.lastSound;
    if (p.voiceState != null) st.voiceState = p.voiceState;
    st.dirty = true;
  });
  bus.on("gesture:progress", ({ text }) => {
    if (text !== st.gesture) { st.gesture = text; st.dirty = true; }
    const label = $("camLabel");
    if (label.textContent !== text) label.textContent = `✋ ${text}`;
  });
  bus.on("gate:changed", () => { st.dirty = true; });
  setInterval(render, CONFIG.ui.perceptionRefreshMs);
  render();
}
