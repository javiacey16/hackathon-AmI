// reloj.js: el smartwatch (o el móvil emparejado con él).
// Recibe avisos de las estaciones, vibra con un patrón distinto por tipo, muestra
// icono + una palabra + habitación + confianza, y deja responder «Visto» / «No era eso».

import { createBus } from "./bus.js";

const STALE_MS = 15000; // sin latido en 15 s → la habitación ha dejado de escuchar
const REPEAT_MS = 15000; // un aviso urgente sin confirmar vuelve a vibrar…
const MAX_REPEATS = 3; // …hasta 3 veces
const INFO_TIMEOUT_MS = 30000; // un aviso no urgente vuelve a la esfera a los 30 s (queda en el historial)

// Patrones de vibración: se distinguen sin mirar
const PATTERNS = {
  urgente: [600, 200, 600, 200, 600],
  call: [150, 100, 150, 100, 150],
  aviso: [300],
  warn: [100, 100, 100],
};

const $ = (id) => document.getElementById(id);
const el = {
  watch: $("watch"), idle: $("idle"), clock: $("clock"), rooms: $("rooms"),
  alert: $("alert"), aIcon: $("aIcon"), aLabel: $("aLabel"), aRoom: $("aRoom"), aConf: $("aConf"),
  btnOk: $("btnOk"), btnNo: $("btnNo"), btnEnable: $("btnEnable"), chkDnd: $("chkDnd"), history: $("history"), note: $("note"),
};

const rooms = new Map(); // room → { ts, paused, mic, cam, offline }
let current = null; // aviso en pantalla
let repeatTimer = null, infoTimer = null;
let swReg = null;
el.chkDnd.checked = localStorage.getItem("ami-dnd") === "1";

const bus = createBus(onMessage);

function onMessage(m) {
  if (m.type === "latido") {
    const prev = rooms.get(m.room);
    rooms.set(m.room, { ts: Date.now(), paused: m.paused, mic: m.mic, cam: m.cam, offline: false });
    if (prev?.offline) {
      addHistory({ icon: "✅", label: `${m.room} vuelve a escuchar`, room: m.room });
      if (!current) el.watch.className = "watch";
    }
    renderRooms();
  } else if (m.type === "adios") {
    rooms.delete(m.room);
    renderRooms();
  } else if (m.type === "aviso") {
    rooms.set(m.room, { ...(rooms.get(m.room) ?? {}), ts: Date.now(), offline: false });
    receive(m);
  }
}

function kindOf(a) { return a.kind === "call" ? "call" : a.urgency === "urgente" ? "urgente" : "aviso"; }

function receive(a) {
  const kind = kindOf(a);
  // No molestar: los avisos informativos se guardan en silencio en el historial
  if (el.chkDnd.checked && kind === "aviso") {
    addHistory(a, "silenciado (no molestar)");
    return;
  }
  // Un aviso informativo no tapa uno urgente sin confirmar
  if (current && kindOf(current) === "urgente" && kind !== "urgente") {
    addHistory(a, "en cola: hay un urgente en pantalla");
    buzz(PATTERNS[kind]);
    return;
  }
  if (current) addHistory(current, "sustituido");
  show(a);
}

function show(a) {
  current = a;
  const kind = kindOf(a);
  clearTimeout(infoTimer);
  clearInterval(repeatTimer);
  el.idle.classList.add("hidden");
  el.alert.classList.remove("hidden");
  el.aIcon.textContent = a.icon;
  el.aLabel.textContent = a.label;
  el.aRoom.textContent = `en ${a.room}${a.test ? " (prueba)" : ""}`;
  el.aConf.textContent = a.confidence != null ? `Seguro al ${Math.round(a.confidence * 100)} % · ${confWord(a.confidence, a.method)}` : a.method === "postura" ? "Mano derecha levantada" : "";
  el.watch.className = `watch ${kind}`;
  flash();
  buzz(PATTERNS[kind]);
  notify(a, kind);
  if (kind === "urgente") {
    let n = 0; // ¿y si la persona no responde? → se repite, pero con límite
    repeatTimer = setInterval(() => {
      if (++n > MAX_REPEATS) return clearInterval(repeatTimer);
      flash();
      buzz(PATTERNS.urgente);
    }, REPEAT_MS);
  } else {
    infoTimer = setTimeout(() => dismiss("sin respuesta"), INFO_TIMEOUT_MS);
  }
}

function confWord(c, method) {
  // Las similitudes few-shot (audio-audio) y las probabilidades zero-shot no están en la misma escala
  const high = method === "few-shot" ? 0.9 : 0.8;
  return c >= high ? "bastante seguro" : "puede que no";
}

function dismiss(verdictText, verdict) {
  if (!current) return;
  if (verdict) bus.send({ type: "feedback", avisoId: current.id, verdict, label: current.label, room: current.room });
  addHistory(current, verdictText);
  current = null;
  clearTimeout(infoTimer);
  clearInterval(repeatTimer);
  el.alert.classList.add("hidden");
  el.idle.classList.remove("hidden");
  el.watch.className = "watch";
  renderRooms();
}

// ---------- Canales de salida ----------
function buzz(pattern) {
  // El navegador solo deja vibrar después de un primer toque en la página
  if ("vibrate" in navigator && navigator.userActivation?.hasBeenActive !== false) navigator.vibrate(pattern);
  // En el portátil no hay motor: se simula moviendo la esfera
  el.watch.classList.remove("buzz");
  void el.watch.offsetWidth;
  el.watch.classList.add("buzz");
}
function flash() {
  el.watch.classList.remove("flash");
  void el.watch.offsetWidth;
  el.watch.classList.add("flash");
}
async function notify(a, kind) {
  if (!swReg || Notification.permission !== "granted") return;
  try {
    await swReg.showNotification(`${a.icon} ${a.label}`, {
      body: `${a.room}${a.confidence != null ? ` · ${Math.round(a.confidence * 100)} %` : ""}`,
      tag: `ami-${a.room}-${a.label}`, renotify: true,
      vibrate: PATTERNS[kind], requireInteraction: kind === "urgente",
    });
  } catch { /* algunas plataformas no admiten todas las opciones */ }
}

async function enable() {
  buzz([50]); // la vibración necesita un gesto del usuario la primera vez
  if (window.isSecureContext && "serviceWorker" in navigator) {
    try { swReg = await navigator.serviceWorker.register("sw.js"); } catch { /* sin SW */ }
  }
  if ("Notification" in window && window.isSecureContext) {
    const p = await Notification.requestPermission();
    el.note.textContent = p === "granted"
      ? "Notificaciones activadas: también llegan al smartwatch emparejado con este móvil."
      : "Sin permiso de notificaciones: solo vibración y pantalla.";
  } else {
    el.note.textContent = "Esta página no es segura (http sin localhost): solo vibración y pantalla. Ver README para activar notificaciones.";
  }
  el.btnEnable.textContent = "✓ Avisos activados";
}

// ---------- Esfera e historial ----------
function renderRooms() {
  if (!rooms.size) { el.rooms.textContent = "Sin estaciones conectadas"; return; }
  el.rooms.innerHTML = [...rooms.entries()].map(([name, r]) => {
    const [cls, txt] = r.offline ? ["off", "sin conexión"] : r.paused ? ["paused", "en pausa"] : ["ok", "escuchando"];
    return `<div><span class="dot ${cls}"></span>${escapeHtml(name)} · ${txt}</div>`;
  }).join("");
}

// Estado perceptible: si una habitación deja de escuchar, la persona se entera
setInterval(() => {
  el.clock.textContent = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  for (const [name, r] of rooms) {
    if (!r.offline && Date.now() - r.ts > STALE_MS) {
      r.offline = true;
      addHistory({ icon: "⚠️", label: `${name} ha dejado de escuchar`, room: name });
      if (!current) { el.watch.className = "watch warn"; buzz(PATTERNS.warn); }
    }
  }
  renderRooms();
}, 1000);

function addHistory(a, verdict = "") {
  const li = document.createElement("li");
  li.innerHTML = `<time>${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</time>
    <span>${escapeHtml(a.icon)}</span><span class="grow">${escapeHtml(a.label)} · ${escapeHtml(a.room ?? "")}${a.confidence != null ? ` · ${Math.round(a.confidence * 100)} %` : ""}</span>
    <span class="verdict">${escapeHtml(verdict)}</span>`;
  el.history.prepend(li);
  while (el.history.children.length > 30) el.history.lastChild.remove();
}

const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

el.btnOk.onclick = () => dismiss("✓ visto", "ok");
el.btnNo.onclick = () => dismiss("✗ no era eso (la estación aprende)", "error");
el.btnEnable.onclick = enable;
el.chkDnd.onchange = () => localStorage.setItem("ami-dnd", el.chkDnd.checked ? "1" : "0");
