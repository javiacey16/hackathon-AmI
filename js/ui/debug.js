// ui/debug.js · Panel de pruebas (tecla D): medidores, simulación, calibración few-shot y registro (sección 14).
import { CONFIG } from "../config.js";
import { bus, detection } from "../core/bus.js";
import { getRows, exportCsv, COLUMNS } from "../core/logger.js";
import * as sound from "../audio/soundDetector.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const drawer = $("debug");
let currentTab = "meters";
const times = { clap: null, asr: null, hands: null };

// ---------- Abrir / cerrar y pestañas ----------
function toggle(force) {
  drawer.hidden = force != null ? !force : !drawer.hidden;
  if (!drawer.hidden) renderTab();
}
function showTab(name) {
  currentTab = name;
  for (const t of drawer.querySelectorAll(".tab")) t.classList.toggle("active", t.dataset.tab === name);
  for (const p of drawer.querySelectorAll(".pane")) p.hidden = p.dataset.pane !== name;
  renderTab();
}
function renderTab() {
  if (currentTab === "calib") renderCounts();
  if (currentTab === "log") renderLog();
}

// ---------- Medidores ----------
function renderClap({ gated, dbfs, few = [], zero = [], ms }) {
  $("mDb").textContent = `${dbfs.toFixed(1)} dBFS${gated ? " (bajo la puerta)" : ""}`;
  if (gated) return;
  times.clap = ms;
  const rows = few.length ? few : zero;
  $("mClapMode").textContent = few.length ? "(few-shot, audio-audio)" : "(zero-shot, audio-texto)";
  $("mClap").innerHTML = rows.map((r) => {
    const name = sound.CLASS_NAMES[r.cls] ?? r.cls;
    const bg = r.cls.startsWith("bg_");
    const pct = Math.max(0, Math.min(100, r.s * 100));
    const th = bg ? "" : `<div class="theta" style="left:${(r.theta * 100).toFixed(1)}%" title="θ = ${r.theta}"></div>`;
    return `<div class="bar"><span>${esc(name)}</span><div class="track"><div class="fill ${bg ? "bg" : r.s >= r.theta ? "over" : ""}" style="width:${pct}%"></div>${th}</div><span class="mono">${r.s.toFixed(3)}</span></div>`;
  }).join("");
  renderTimes();
}
function renderHands({ fps, inferMs, hands }) {
  times.hands = inferMs;
  $("mFps").textContent = `· ${fps.toFixed(0)} FPS`;
  $("mHands").innerHTML = hands.length ? hands.map((h, i) => {
    const f = h.m.fingers;
    const ang = (k) => `${k[0].toUpperCase()}:${Math.round(f[k].ang)}°${f[k].s === "ext" ? "↑" : f[k].s === "fold" ? "↓" : "~"}`;
    const deg = (x) => (Number.isFinite(x) ? `${Math.round(x)}°` : "↓");
    return `<div><b>Mano ${i + 1}</b> ${h.handedness} (${h.handScore.toFixed(2)}) ${h.scissors ? "✌️ TIJERA" : h.palm ? "✋ PALMA" : ""}<br>
      PIP ${["index", "middle", "ring", "pinky"].map(ang).join(" ")}<br>
      vertical mano ${deg(h.m.handUpDeg)} · dedos ${deg(h.m.fingersUpDeg)} · separación ${Math.round(h.m.spreadDeg)}° · pulgar ${h.m.thumbRatio.toFixed(2)}${h.palm || h.scissors ? "" : `<br>palma: ${esc(h.palmWhy)}`}</div>`;
  }).join("<hr>") : "Sin manos";
  renderTimes();
}
function renderTimes() {
  const f = (v) => (v == null ? "—" : `${Math.round(v)} ms`);
  $("mTimes").textContent = `CLAP ${f(times.clap)} · Whisper ${f(times.asr)} · manos ${f(times.hands)}`;
}

// ---------- Simular ----------
function simulate(kind) {
  const conf = $("simConf").value;
  if (kind === "SCISSORS") return bus.emit("privacy:toggle", {});
  const [type, src] = kind.split("_");
  const source = type === "CALL" ? (src === "voice" ? "voice" : "gesture") : "sound";
  const meta = { sim: true };
  if (type === "SMOKE" && conf === "baja") Object.assign(meta, { lowSmoke: true, windows: 2 });
  bus.emit("detection", detection({ source, type, confidence: conf, score: { alta: 1, media: 0.66, baja: 0.33 }[conf], meta }));
}

// ---------- Calibración ----------
function fillClassSelects() {
  const opts = sound.ALL_CLASSES.map((c) => `<option value="${c}">${esc(sound.CLASS_NAMES[c] ?? c)} (${c})</option>`).join("");
  $("calClass").innerHTML = opts;
  $("evalClass").innerHTML = opts;
}
function renderCounts() {
  const counts = sound.counts();
  $("calCounts").innerHTML = sound.ALL_CLASSES.map((c) =>
    `<tr><td>${esc(sound.CLASS_NAMES[c] ?? c)}</td><td>${counts[c]}</td><td>${CONFIG.clap.theta[c] ?? "—"}</td></tr>`).join("");
}
function calStatus(text) { $("calStatus").textContent = text; }

async function withRecording(btn, fn) {
  if (!sound.isReady()) return calStatus("Pulsa «Iniciar» y espera a que CLAP esté listo.");
  const buttons = drawer.querySelectorAll("[data-pane='calib'] button");
  buttons.forEach((b) => (b.disabled = true));
  try { await fn((left) => calStatus(`🔴 Grabando… ${(left / 1000).toFixed(1)} s`)); }
  catch (err) { calStatus(`Error: ${err.message}`); }
  finally { buttons.forEach((b) => (b.disabled = false)); }
}

const evalLog = [];
function renderEval() {
  $("evalRows").innerHTML = evalLog.slice().reverse().map((r, i) => {
    const ok = r.real === r.predicted || (r.real.startsWith("bg_") && (r.predicted.startsWith("bg_") || r.predicted === "(nada)"));
    return `<tr><td>${evalLog.length - i}</td><td>${esc(r.real)}</td><td class="${ok ? "ok" : "ko"}">${esc(r.predicted)} ${ok ? "✓" : "✗"}</td><td>${r.conf}</td><td class="mono">${r.s.toFixed(3)}</td></tr>`;
  }).join("");
  const hits = evalLog.filter((r) => r.real === r.predicted || (r.real.startsWith("bg_") && (r.predicted.startsWith("bg_") || r.predicted === "(nada)"))).length;
  $("evalAcc").textContent = evalLog.length ? `${hits}/${evalLog.length} aciertos (${Math.round((100 * hits) / evalLog.length)} %)` : "";
}

// ---------- Registro ----------
function renderLog() {
  const rows = getRows();
  $("logCount").textContent = `${rows.length} filas`;
  $("logRows").innerHTML = rows.slice(-150).reverse().map((r) =>
    `<tr>${COLUMNS.map((c) => `<td>${esc(c === "t" ? r.t.toFixed(2) : r[c])}</td>`).join("")}</tr>`).join("");
}

export function initDebug() {
  document.addEventListener("keydown", (e) => {
    if (e.target.closest?.("input, select, textarea") || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "d" || e.key === "D") toggle();
    if (e.key === "Escape" && !drawer.hidden) toggle(false);
  });
  $("btnDebug").onclick = () => toggle();
  $("btnCloseDebug").onclick = () => toggle(false);
  for (const t of drawer.querySelectorAll(".tab")) t.onclick = () => showTab(t.dataset.tab);

  // Medidores
  bus.on("debug:clap", (d) => { if (!drawer.hidden && currentTab === "meters") renderClap(d); else times.clap = d.ms ?? times.clap; });
  bus.on("debug:hands", (d) => { if (!drawer.hidden && currentTab === "meters") renderHands(d); });
  bus.on("debug:vad", ({ p }) => { $("mVad").style.width = `${(p * 100).toFixed(0)}%`; });
  bus.on("debug:asr", ({ text, ms }) => { times.asr = ms; $("mAsr").textContent = `«${text.trim()}» (${Math.round(ms)} ms)`; });
  const gate = $("rngGate");
  gate.value = CONFIG.clap.gateDbfs;
  $("outGate").textContent = `${CONFIG.clap.gateDbfs} dBFS`;
  gate.oninput = () => {
    CONFIG.clap.gateDbfs = Number(gate.value);
    $("outGate").textContent = `${gate.value} dBFS`;
    bus.emit("gate:changed", {});
  };

  // Simular
  for (const b of drawer.querySelectorAll("button.sim")) b.onclick = () => simulate(b.dataset.sim);
  $("chkVibSound").onchange = (e) => { CONFIG.ui.vibrationSound = e.target.checked; };

  // Calibración
  fillClassSelects();
  bus.on("clap:examples", () => { if (!drawer.hidden && currentTab === "calib") renderCounts(); });
  $("btnRecEx").onclick = (e) => withRecording(e.target, async (tick) => {
    const cls = $("calClass").value;
    const n = await sound.recordExample(cls, tick);
    calStatus(`Ejemplo guardado en ${cls}: ${n} en total.`);
  });
  $("btnUndoEx").onclick = () => { sound.removeLast($("calClass").value); calStatus("Último ejemplo quitado."); };
  $("btnClearEx").onclick = () => {
    const cls = $("calClass").value;
    if (confirm(`¿Borrar todos los ejemplos de ${cls}?`)) { sound.clearClass(cls); calStatus(`${cls} vaciada.`); }
  };
  $("btnSaveJson").onclick = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(sound.toJson())], { type: "application/json" }));
    Object.assign(document.createElement("a"), { href: url, download: "prototypes.json" }).click();
    URL.revokeObjectURL(url);
    calStatus("Descargado prototypes.json: cópialo a data/ para que sea el de partida.");
  };
  $("fileJson").onchange = async (e) => {
    const f = e.target.files[0];
    e.target.value = "";
    if (!f) return;
    try { sound.fromJson(JSON.parse(await f.text())); calStatus("Prototipos cargados."); renderCounts(); }
    catch (err) { calStatus(`JSON no válido: ${err.message}`); }
  };
  $("btnEval").onclick = (e) => withRecording(e.target, async (tick) => {
    const real = $("evalClass").value;
    const r = await sound.recordAndEvaluate(tick);
    evalLog.push({ real, ...r });
    renderEval();
    calStatus(`Predicha: ${r.predicted} ${r.conf}`);
  });

  // Registro
  $("btnCsv").onclick = exportCsv;
  bus.on("log:row", () => { if (!drawer.hidden && currentTab === "log") renderLog(); });
}
