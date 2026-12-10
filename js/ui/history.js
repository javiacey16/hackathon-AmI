// ui/history.js · Historial de eventos: últimos 8, sin scroll (sección 13.3).
import { CONFIG } from "../config.js";
import { bus } from "../core/bus.js";

const list = document.getElementById("historyList");
const entries = new Map(); // id → entrada (los eventos se actualizan en su sitio)

const STATUS = { activo: "● activo", visto: "✓ visto", descartado: "✗ no era", caducado: "⌛ caducado" };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const hhmm = () => new Date().toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });

function render() {
  const rows = [...entries.values()].sort((a, b) => b.order - a.order).slice(0, CONFIG.ui.historyMax);
  for (const k of [...entries.keys()]) if (!rows.some((r) => r.key === k)) entries.delete(k); // se recortan las antiguas
  list.innerHTML = rows.length ? rows.map((r) => r.low
    ? `<li class="low"><time>${r.time}</time><span class="hi">${r.icon}</span><span><span class="ht">${esc(r.title)}</span><span class="hm">${r.note ?? "confianza baja · no avisa"}</span></span></li>`
    : `<li><time>${r.time}</time><span class="hi">${r.icon}</span><span><span class="ht">${esc(r.title)}</span>
        <span class="hm"><span class="lvl-tag l${r.level}">${CONFIG.levels[r.level].name}</span> · ${r.conf} · ${STATUS[r.status] ?? r.status}</span></span></li>`).join("")
    : `<li class="empty">Sin avisos todavía.</li>`;
}

let order = 0;
export function initHistory() {
  bus.on("event:update", ({ changed }) => {
    if (!changed) return;
    const prev = entries.get(changed.id);
    entries.set(changed.id, {
      key: changed.id, order: prev?.order ?? ++order, time: prev?.time ?? hhmm(),
      icon: changed.icon, title: changed.text, level: changed.level, conf: changed.confidence, status: changed.status,
    });
    render();
  });
  // Entradas «baja» en gris: el sistema oyó algo pero decidió no avisar (E10)
  bus.on("decision", ({ detection: d, action, reason }) => {
    if (action !== "ignore") return;
    const cfg = CONFIG.eventTypes[d.type];
    if (!cfg) return;
    const icon = typeof cfg.icon === "string" ? cfg.icon : cfg.icon[d.source] ?? "🗣️";

    // Omitido por el modo privacidad: se deja constancia, pero no avisa
    if (reason.startsWith("privacidad")) {
      if (d.confidence === "baja") return; // tampoco habría avisado sin privacidad
      // El detector de sonidos emite cada segundo mientras dura el sonido: una sola fila por tipo y fuente
      const key = `priv-${d.type}-${d.source}`;
      const prev = entries.get(key);
      if (prev && d.t - prev.t < CONFIG.escalation.windowMs) { prev.t = d.t; return; }
      entries.delete(key);
      const title = d.type === "CALL" ? `Te llaman (${d.source === "voice" ? "voz" : "gesto"})` : cfg.title;
      entries.set(key, { key, t: d.t, order: ++order, time: hhmm(), icon, title, low: true, note: "omitido · modo privacidad 🔒" });
      return render();
    }

    if (reason !== "confianza baja") return;
    const key = `low-${d.id}`;
    entries.set(key, { key, order: ++order, time: hhmm(), icon, title: d.type === "CALL" ? "¿Te llaman?" : `¿${cfg.title}?`, low: true });
    render();
  });
  render();
}
