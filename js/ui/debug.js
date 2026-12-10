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
  if (currentTab === "calib") { renderCounts(); renderCv(); }
  if (currentTab === "log") renderLog();
}

// ---------- Medidores ----------
const MODE_TEXT = { lr: "few-shot: probabilidad (softmax)", knn: "few-shot: similitud k-NN (graba fondos para usar softmax)" };
function renderClap({ gated, dbfs, gate, few = [], zero = [], ms, hop, mode }) {
  $("mDb").textContent = `pico ${dbfs.toFixed(1)} dBFS · puerta ${gate?.toFixed(1) ?? "—"} dBFS${gated ? " (bajo la puerta)" : ""}`;
  if (gated) return;
  times.clap = ms;
  const parts = [few.length ? MODE_TEXT[mode] ?? "few-shot" : "", zero.length ? "zero-shot audio-texto (clases sin ejemplos)" : ""].filter(Boolean);
  $("mClapMode").textContent = `(${parts.join(" + ")}${hop ? ` · cada ${hop / 1000} s` : ""})`;
  const bar = (r, zeroShot) => {
    const name = (sound.CLASS_NAMES[r.cls] ?? r.cls) + (zeroShot && r.cls !== "bg_text" ? " (texto)" : "");
    const bg = r.cls.startsWith("bg_");
    const pct = Math.max(0, Math.min(100, r.s * 100));
    const nn = r.nn != null ? ` · k-NN ${r.nn.toFixed(2)} / umbral ${r.floor.toFixed(2)}` : "";
    const th = bg ? "" : `<div class="theta" style="left:${(r.theta * 100).toFixed(1)}%" title="θ = ${r.theta.toFixed(2)}${nn}"></div>`;
    const weak = r.nn != null && r.nn < r.floor;
    return `<div class="bar" title="${esc(nn)}"><span>${esc(name)}${weak ? " ⚠" : ""}</span><div class="track"><div class="fill ${bg ? "bg" : r.s >= r.theta ? "over" : ""}" style="width:${pct}%"></div>${th}</div><span class="mono">${r.s.toFixed(3)}</span></div>`;
  };
  $("mClap").innerHTML = few.map((r) => bar(r, false)).join("") + zero.map((r) => bar(r, true)).join("");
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
let cvResult = null; // última validación cruzada (se invalida al cambiar los ejemplos)
function renderCounts() {
  const counts = sound.counts();
  const info = sound.modelInfo();
  $("calCounts").innerHTML = sound.ALL_CLASSES.map((c) => {
    const pc = cvResult?.perClass[c];
    const acc = pc ? `${Math.round((100 * pc.ok) / pc.n)} %` : "—";
    const floor = info.floors[c] != null ? info.floors[c].toFixed(2) : "—";
    return `<tr><td>${esc(sound.CLASS_NAMES[c] ?? c)}</td><td>${counts[c].recordings}</td><td>${counts[c].windows}</td><td>${floor}</td><td>${acc}</td></tr>`;
  }).join("");
  const mode = info.mode === "lr" ? `softmax + rechazo k-NN (entrenado en ${Math.round(info.trainMs)} ms)`
    : info.mode === "knn" ? "solo k-NN: graba también fondos para entrenar el clasificador softmax"
    : "sin ejemplos: respaldo zero-shot (texto)";
  $("calMode").textContent = `Modo: ${mode}.${info.notice ? ` ⚠ ${info.notice}` : ""}`;
}
function renderCv() {
  if (!cvResult) { $("cvSummary").textContent = ""; $("cvConfusion").innerHTML = ""; return; }
  const { confusion, ok, n } = cvResult;
  $("cvSummary").textContent = n ? `${ok}/${n} ventanas bien (${Math.round((100 * ok) / n)} %)` : "Sin grabaciones.";
  const reals = Object.keys(confusion);
  const preds = [...new Set(reals.flatMap((r) => Object.keys(confusion[r])))];
  const name = (c) => esc(c === "(nada)" ? "nada" : c.replace("bg_", "·"));
  $("cvConfusion").innerHTML = reals.length ? `<table class="tbl"><thead><tr><th>real \\ predicha</th>${preds.map((p) => `<th>${name(p)}</th>`).join("")}</tr></thead><tbody>${
    reals.map((r) => `<tr><td>${name(r)}</td>${preds.map((p) => {
      const v = confusion[r][p] ?? 0;
      const ok = p === r || (r.startsWith("bg_") && (p === "(nada)" || p.startsWith("bg_")));
      return `<td class="${v ? (ok ? "ok" : "ko") : ""}">${v || ""}</td>`;
    }).join("")}</tr>`).join("")}</tbody></table>` : "";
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
  // Whisper: texto, decisión y puntuaciones acústicas (para calibrar CONFIG.asr.verify)
  bus.on("debug:asr", ({ text, ms, totalMs, featMs, encMs, genMs, verMs, threads, conf, reason, via, keywordLp, noSpeech, best }) => {
    times.asr = totalMs ?? ms;
    const r = (v) => (v == null ? "—" : Math.round(v));
    const parts = `total ${r(totalMs)} ms = espera ${r(totalMs - ms)} + mel ${r(featMs)} + cod ${r(encMs)} + texto ${r(genMs)} + verif ${r(verMs)} · ${threads} hilo${threads === 1 ? " ⚠" : "s"}`;
    const f = (v) => (v == null ? "—" : v.toFixed(2));
    const decision = conf ? `${conf} (${via}${reason ? `, ${reason}` : ""})` : reason ?? "—";
    $("mAsr").textContent = `«${text.trim()}» → ${decision} · lp«diego» ${f(keywordLp)} · p(sin voz) ${f(noSpeech)}`
      + `${best ? ` · mejor «${best.phrase}» ${f(best.lp)}` : ""} · ${parts}`;
    renderTimes();
  });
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
  bus.on("clap:examples", () => {
    cvResult = null;
    if (!drawer.hidden && currentTab === "calib") { renderCounts(); renderCv(); }
  });
  $("btnRecEx").onclick = (e) => withRecording(e.target, async (tick) => {
    const cls = $("calClass").value;
    const r = await sound.recordExample(cls, tick, calStatus);
    calStatus(`Grabación ${r.recordings} de ${cls} guardada: ${r.windows} ventanas${r.noisy ? ` (${r.noisy} mezcladas con fondo)` : ""}.`);
  });
  $("btnUndoEx").onclick = () => { sound.removeLast($("calClass").value); calStatus("Última grabación quitada."); };
  $("btnCv").onclick = (e) => withRecording(e.target, async () => {
    cvResult = await sound.crossValidate((done, total) => calStatus(`Validación cruzada ${done}/${total}…`));
    calStatus("Validación cruzada terminada (cada grabación se evalúa con un modelo entrenado sin ella).");
    renderCounts();
    renderCv();
  });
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
    try { sound.fromJson(JSON.parse(await f.text())); calStatus("Ejemplos cargados."); renderCounts(); }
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
