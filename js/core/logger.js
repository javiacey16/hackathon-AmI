// core/logger.js · Registro en memoria de todas las decisiones + exportación a CSV (secciones 11.2 y 14.1).
import { bus } from "./bus.js";

const MAX_ROWS = 2000;
const rows = [];
const t0 = performance.now();

export const COLUMNS = ["t", "fuente", "tipo", "score", "confianza", "decision", "motivo", "nivel", "latencia_ms"];

export function addRow(r) {
  const row = {
    t: ((r.t ?? performance.now()) - t0) / 1000,
    fuente: r.fuente ?? "",
    tipo: r.tipo ?? "",
    score: r.score ?? "",
    confianza: r.confianza ?? "",
    decision: r.decision ?? "",
    motivo: r.motivo ?? "",
    nivel: r.nivel ?? "",
    latencia_ms: r.latencia_ms ?? "",
  };
  rows.push(row);
  if (rows.length > MAX_ROWS) rows.shift();
  bus.emit("log:row", row);
  return row;
}

export const getRows = () => rows;

// Decisiones de eventManager
bus.on("decision", ({ detection: d, action, reason, level, latencyMs }) => {
  addRow({
    t: performance.now(), fuente: d.meta?.sim ? `${d.source} (sim)` : d.source, tipo: d.type,
    score: typeof d.score === "number" ? d.score.toFixed(3) : d.score,
    confianza: d.confidence, decision: action, motivo: reason ?? "", nivel: level ?? "",
    latencia_ms: latencyMs != null ? Math.round(latencyMs) : "",
  });
});

// Acciones de Diego
bus.on("user:result", ({ ev, action }) => {
  addRow({ fuente: "usuario", tipo: ev.type, confianza: ev.confidence, decision: action,
    motivo: action === "no era" ? "falso positivo" : "", nivel: ev.level });
});

bus.on("privacy:changed", ({ on }) => addRow({ fuente: "gesto", tipo: "PRIVACY_TOGGLE", decision: on ? "privacidad ON" : "privacidad OFF" }));

export function exportCsv() {
  const esc = (v) => `"${String(v).replace(/"/g, '""')}"`;
  const lines = rows.map((r) => COLUMNS.map((c) => esc(c === "t" ? r.t.toFixed(3) : r[c])).join(","));
  const blob = new Blob([[COLUMNS.join(","), ...lines].join("\n")], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  Object.assign(document.createElement("a"), { href: url, download: `registro-diego-${stamp}.csv` }).click();
  URL.revokeObjectURL(url);
}
