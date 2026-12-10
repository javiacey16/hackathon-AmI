// ui/watch.js · Reloj emulado de Diego: pantalla, vibración, botones (secciones 6 y 13.4).
import { CONFIG } from "../config.js";
import { bus } from "../core/bus.js";
import { sourceText } from "../core/eventManager.js";
import { isPrivacyOn } from "../core/privacy.js";

const $ = (id) => document.getElementById(id);
const el = {
  wrap: document.querySelector(".watch-wrap"), watch: $("watch"), screen: $("screen"),
  time: $("wTime"), privacy: $("wPrivacy"), cam: $("wCam"), more: $("wMore"),
  idle: $("wIdle"), bigTime: $("wBigTime"), listen: $("wListen"), missed: $("wMissed"),
  event: $("wEvent"), icon: $("eIcon"), title: $("eTitle"), source: $("eSource"),
  level: $("eLevel"), conf: $("eConf"), ago: $("eAgo"), seen: $("btnSeen"), not: $("btnNot"), msg: $("wMsg"),
};

const st = { shown: null, active: [], missed: 0, vibKey: "", vibTimer: null, msgTimer: null, audio: null };

// ---------- Vibración emulada (sección 6) ----------
function pulse(ms, lvlColor) {
  el.watch.classList.add("buzz");
  el.wrap.classList.add("buzzing");
  el.wrap.style.setProperty("--lvl-c", lvlColor);
  el.screen.classList.remove("ring");
  void el.screen.offsetWidth;
  el.screen.classList.add("ring");
  setTimeout(() => { el.watch.classList.remove("buzz"); el.wrap.classList.remove("buzzing"); }, ms);
  // En un móvil de verdad, además, vibra (no hace nada en el portátil)
  if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.(ms);
  if (CONFIG.ui.vibrationSound) buzzSound(ms);
}

// Zumbido grave opcional, SOLO con auriculares (si sale por altavoces, el micrófono lo oiría)
function buzzSound(ms) {
  try {
    st.audio ??= new AudioContext();
    const o = st.audio.createOscillator();
    const g = st.audio.createGain();
    o.type = "sawtooth";
    o.frequency.value = 110;
    g.gain.value = 0.05;
    o.connect(g).connect(st.audio.destination);
    o.start();
    o.stop(st.audio.currentTime + ms / 1000);
  } catch { /* sin audio */ }
}

function startVibration(ev) {
  const key = ev ? `${ev.id}:${ev.level}` : "";
  if (key === st.vibKey) return;
  st.vibKey = key;
  clearInterval(st.vibTimer);
  if (!ev) return;
  const L = CONFIG.levels[ev.level];
  const color = getComputedStyle(document.documentElement).getPropertyValue(`--lvl-${ev.level}`);
  pulse(L.pulseMs, color);
  st.vibTimer = setInterval(() => pulse(L.pulseMs, color), L.periodMs); // máx. 2 pulsos/s (< 3 Hz)
}

// ---------- Pintado ----------
const hhmm = () => new Date().toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });

function renderStatus() {
  el.time.textContent = el.bigTime.textContent = hhmm();
  const priv = isPrivacyOn();
  el.privacy.textContent = priv ? "🔒" : "🎤";
  el.listen.textContent = priv ? "🔒 Privacidad: solo alarma de humo" : "🎤 Escuchando";
  const extra = st.active.length - (st.shown ? 1 : 0);
  el.more.hidden = extra <= 0;
  el.more.textContent = `+${extra}`;
  el.missed.hidden = st.missed === 0;
  el.missed.textContent = st.missed === 1 ? "1 aviso no atendido" : `${st.missed} avisos no atendidos`;
}

function agoText(ev) {
  const s = Math.max(0, Math.round((performance.now() - ev.createdAt) / 1000));
  return s < 60 ? `hace ${s} s` : `hace ${Math.floor(s / 60)} min`;
}

function render() {
  const ev = st.shown;
  renderStatus();
  el.watch.className = `watch ${ev ? `lvl-${ev.level}` : st.msgTimer ? "lvl-p" : "lvl-0"}`;
  el.idle.hidden = !!ev;
  el.event.hidden = !ev;
  el.screen.setAttribute("aria-live", ev?.level === 3 ? "assertive" : "polite");
  if (ev) {
    el.icon.textContent = ev.icon;
    el.title.textContent = ev.type === "CALL" ? "Te llaman" : ev.text;
    el.source.textContent = ev.type === "CALL" ? sourceText(ev.source) : ev.lowSmoke ? "Sonido · sin confirmar" : "Sonido";
    if (ev.type === "SMOKE" && ev.lowSmoke) el.title.textContent = "¿Alarma de humo?";
    el.level.textContent = CONFIG.levels[ev.level].name;
    el.conf.textContent = `Confianza ${ev.confidence}`;
    el.conf.className = `pill pill-conf ${ev.confidence}`;
    el.ago.textContent = agoText(ev);
  }
  startVibration(ev);
}

// Mensaje de privacidad: 3 s y un pulso único de confirmación (13.4)
function privacyMessage(on) {
  clearTimeout(st.msgTimer);
  el.msg.hidden = false;
  el.msg.innerHTML = on
    ? "<div>🔒</div><div>Privacidad activada</div><small>Solo alarma de humo</small>"
    : "<div>🎤</div><div>Escucha reanudada</div><small>Todos los avisos elegidos</small>";
  st.msgTimer = setTimeout(() => { el.msg.hidden = true; st.msgTimer = null; render(); }, CONFIG.ui.privacyMessageMs);
  render();
  pulse(CONFIG.confirmPulseMs, getComputedStyle(document.documentElement).getPropertyValue("--uc3m-blue-600"));
}

// ---------- Acciones de Diego ----------
const ack = () => st.shown && bus.emit("user:ack", { eventId: st.shown.id });
const dismiss = () => st.shown && bus.emit("user:dismiss", { eventId: st.shown.id });

export function initWatch() {
  bus.on("event:update", ({ shown, active, missed }) => {
    st.shown = shown ? { ...shown } : null;
    st.active = active;
    st.missed = missed;
    render();
  });
  bus.on("privacy:changed", ({ on }) => privacyMessage(on));
  bus.on("model:status", ({ model, status }) => { if (model === "camara") el.cam.hidden = status !== "ready"; });

  el.seen.onclick = ack;
  el.not.onclick = dismiss;
  el.privacy.onclick = (e) => { e.currentTarget.blur(); bus.emit("privacy:toggle", {}); };
  el.missed.onclick = () => bus.emit("missed:reset", {});

  document.addEventListener("keydown", (e) => {
    if (e.target.closest?.("input, select, textarea")) return;
    // Espacio y Esc son atajos del reloj: que no «pulsen» de nuevo el último botón con el foco
    // (p. ej. el 🎤/🔒, que volvería a cambiar la privacidad sin que se note)
    if (e.code === "Space" && e.target.closest?.("button")) { e.preventDefault(); e.target.blur(); }
    if (e.code === "Space" && st.shown) { e.preventDefault(); ack(); }
    if (e.key === "Escape" && st.shown && document.getElementById("debug").hidden) { e.preventDefault(); dismiss(); }
  });

  setInterval(() => { renderStatus(); if (st.shown) el.ago.textContent = agoText(st.shown); }, 1000);
  render();
}
