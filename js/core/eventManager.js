// core/eventManager.js · Decide niveles y estados de los eventos (sección 7 y Apéndice C.1).
// Entrada: «detection», «user:ack», «user:dismiss». Salida: «event:update», «decision».
import { CONFIG } from "../config.js";
import { bus, uid, now } from "./bus.js";
import { filterReason } from "./privacy.js";

const RANK = { baja: 0, media: 1, alta: 2 };
const maxConf = (a, b) => (RANK[a] >= RANK[b] ? a : b);

const active = new Map();             // type -> EventState (solo activos)
const suppressedUntil = {};           // type -> t
const callSources = { voice: -Infinity, gesture: -Infinity }; // última detección por fuente
let missed = 0;
let lastChanged = null;

const SOURCE_TEXT = { sound: "Sonido", voice: "Voz", gesture: "Gesto", "voice+gesture": "Voz + gesto" };

function iconFor(type, source) {
  const icon = CONFIG.eventTypes[type].icon;
  return typeof icon === "string" ? icon : icon[source] ?? icon.voice;
}
function textFor(ev) {
  if (ev.type === "SMOKE" && ev.lowSmoke) return "¿Alarma de humo?";
  if (ev.type === "CALL") return `Te llaman (${SOURCE_TEXT[ev.source].toLowerCase()})`;
  return CONFIG.eventTypes[ev.type].title;
}
export const sourceText = (s) => SOURCE_TEXT[s] ?? s;

function createEvent(d, level) {
  const source = d.type === "CALL" ? d.source : "sound";
  const ev = {
    id: uid(), type: d.type, source, level, confidence: d.confidence, status: "activo",
    createdAt: d.t, lastOccurrenceAt: d.t, lastOccurrenceStart: d.t, occurrences: 1,
    fused: false, lowSmoke: !!d.meta?.lowSmoke, text: "", icon: iconFor(d.type, source),
  };
  ev.text = textFor(ev);
  return ev;
}

function decide(d, action, reason = "", ev = null) {
  const latencyMs = ["new", "escalate", "fuse"].includes(action) ? now() - d.t : null;
  bus.emit("decision", { detection: d, action, reason, level: ev?.level ?? "", latencyMs });
  return ev;
}

// Elige el evento mostrado: mayor nivel; si empatan, el más reciente
function pickShown() {
  let shown = null;
  for (const ev of active.values()) {
    if (!shown || ev.level > shown.level || (ev.level === shown.level && ev.lastOccurrenceAt > shown.lastOccurrenceAt)) shown = ev;
  }
  return shown;
}

function publish(changed = null) {
  if (changed) lastChanged = { ...changed };
  bus.emit("event:update", {
    shown: pickShown(),
    active: [...active.values()],
    missed,
    changed: changed ? { ...changed } : null,
  });
}

bus.on("detection", (d) => {
  const cfg = CONFIG.eventTypes[d.type];
  if (!cfg) return decide(d, "ignore", "tipo desconocido");

  // 0) Preferencias y privacidad (11.1, 11.3)
  const filtered = filterReason(d.type, d.source);
  if (filtered) return decide(d, "ignore", filtered);

  // Supresión tras «No era» o tras «Visto» en SMOKE
  if (now() < (suppressedUntil[d.type] ?? 0)) return decide(d, "ignore", "suprimido");

  // 1) Confianza baja: no actúa (salvo SMOKE persistente)
  if (d.confidence === "baja" && !(d.type === "SMOKE" && d.meta?.lowSmoke)) {
    return decide(d, "ignore", "confianza baja");
  }

  let ev = active.get(d.type);

  // 2) Fusión de CALL (7.5)
  if (d.type === "CALL") {
    const other = d.source === "voice" ? "gesture" : "voice";
    const fusing = ev && !ev.fused && ev.source === other && d.t - callSources[other] <= CONFIG.fusion.windowMs;
    callSources[d.source] = d.t;
    if (fusing) {
      Object.assign(ev, {
        fused: true, source: "voice+gesture", confidence: "alta",
        level: Math.max(ev.level, CONFIG.fusion.minLevel), lastOccurrenceAt: d.t,
      });
      ev.icon = iconFor("CALL", ev.source);
      ev.text = textFor(ev);
      decide(d, "fuse", "voz + gesto en ≤ 3 s", ev);
      return publish(ev);
    }
  }

  // 3) Nuevo evento
  if (!ev) {
    const level = d.type === "SMOKE" && d.meta?.lowSmoke ? CONFIG.smoke.lowConfLevel : cfg.initialLevel;
    ev = createEvent(d, level);
    active.set(d.type, ev);
    decide(d, "new", "", ev);
    return publish(ev);
  }

  // SMOKE «¿Alarma de humo?» confirmada con confianza media o alta → ALARMA
  if (d.type === "SMOKE" && ev.lowSmoke && !d.meta?.lowSmoke) {
    Object.assign(ev, { lowSmoke: false, level: 3, confidence: d.confidence, lastOccurrenceAt: d.t });
    ev.text = textFor(ev);
    decide(d, "escalate", "humo confirmado", ev);
    return publish(ev);
  }

  // 4) Misma ocurrencia o repetición (7.3)
  const sinceStart = d.t - ev.lastOccurrenceStart;
  const sinceEnd = d.t - ev.lastOccurrenceAt;
  if (d.meta?.sameOccurrence || sinceStart < CONFIG.escalation.minRepeatGapMs) {
    ev.lastOccurrenceAt = d.t;
    ev.confidence = ev.fused ? "alta" : maxConf(ev.confidence, d.confidence);
    decide(d, "merge", d.meta?.sameOccurrence ? "misma ocurrencia" : "repetición < 2 s", ev);
    return publish(ev);
  }
  if (sinceEnd <= CONFIG.escalation.windowMs) {
    const before = ev.level;
    ev.level = Math.min(ev.level + 1, cfg.maxLevel);
    ev.occurrences++;
    ev.lastOccurrenceStart = ev.lastOccurrenceAt = d.t;
    ev.confidence = ev.fused ? "alta" : d.confidence;
    decide(d, "escalate", ev.level === before ? "nivel máximo del tipo" : "repetición", ev);
    return publish(ev);
  }
  // Repetición fuera de la ventana con el evento aún activo (solo SMOKE, que no caduca)
  ev.lastOccurrenceStart = ev.lastOccurrenceAt = d.t;
  ev.occurrences++;
  decide(d, "merge", "fuera de la ventana de escalado", ev);
  publish(ev);
});

// Tick cada 500 ms: caducidad (SMOKE no caduca)
setInterval(() => {
  for (const ev of [...active.values()]) {
    const cfg = CONFIG.eventTypes[ev.type];
    if (cfg.expires && now() - ev.lastOccurrenceAt > CONFIG.expiry.noOccurrenceMs) {
      ev.status = "caducado";
      active.delete(ev.type);
      missed++;
      bus.emit("user:result", { ev: { ...ev }, action: "caducado" });
      publish(ev);
    }
  }
}, 500);

function findActive(eventId) {
  for (const ev of active.values()) if (ev.id === eventId) return ev;
  return null;
}

bus.on("user:ack", ({ eventId }) => {
  const ev = findActive(eventId);
  if (!ev) return;
  ev.status = "visto";
  active.delete(ev.type);
  if (ev.type === "SMOKE") suppressedUntil.SMOKE = now() + CONFIG.smoke.ackSilenceMs;
  bus.emit("user:result", { ev: { ...ev }, action: "visto" });
  publish(ev);
});

bus.on("user:dismiss", ({ eventId }) => {
  const ev = findActive(eventId);
  if (!ev) return;
  ev.status = "descartado";
  active.delete(ev.type);
  suppressedUntil[ev.type] = now() + (ev.type === "SMOKE" ? CONFIG.suppress.smokeAfterDismissMs : CONFIG.suppress.afterDismissMs);
  bus.emit("user:result", { ev: { ...ev }, action: "no era" });
  publish(ev);
});

bus.on("missed:reset", () => { missed = 0; publish(); });

export const getState = () => ({ shown: pickShown(), active: [...active.values()], missed, lastChanged });
