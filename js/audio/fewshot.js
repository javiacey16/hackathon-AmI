// audio/fewshot.js · Clasificador few-shot sobre embeddings de CLAP (sin dependencias; se prueba en Node).
//
// - Regresión logística multiclase (softmax) con regularización L2 y pesos por clase (una clase con más
//   ventanas no domina), entrenada con Adam en el navegador (~0,2-0,5 s). Las clases de fondo grabadas son
//   clases más: así el modelo aprende la frontera «timbre» / «TV» en lugar de un umbral fijo de coseno.
// - k-NN (media de las k similitudes más altas) para rechazar lo desconocido: un sonido que no se parece a
//   ningún ejemplo de la clase ganadora no se acepta aunque el softmax la elija (el softmax siempre elige una).
// - Umbral k-NN por clase calculado dejando fuera cada grabación (las ventanas de una misma grabación se
//   parecen entre sí y darían un umbral demasiado optimista).

export const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

export function topKMean(e, list, k) {
  if (!list.length) return -1;
  const sims = list.map((v) => dot(e, v)).sort((a, b) => b - a);
  const n = Math.min(k, sims.length);
  let s = 0;
  for (let i = 0; i < n; i++) s += sims[i];
  return s / n;
}

function percentile(values, q) {
  const v = [...values].sort((a, b) => a - b);
  if (!v.length) return NaN;
  const pos = (v.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
  return v[lo] + (v[hi] - v[lo]) * (pos - lo);
}

// recs: [{ embeds: Float32Array[] }]  →  similitud mínima k-NN aceptable para la clase
export function knnFloor(recs, cfg) {
  if (recs.length < 2) return cfg.defaultFloor;
  const scores = [];
  recs.forEach((r, i) => {
    const others = recs.filter((_, j) => j !== i).flatMap((o) => o.embeds);
    for (const e of r.embeds) scores.push(topKMean(e, others, cfg.knnK));
  });
  const f = percentile(scores, cfg.floorPercentile) - cfg.floorSlack;
  return Math.min(cfg.floorMax, Math.max(cfg.floorMin, f));
}

// X: Float32Array[] (D), y: índices de clase. Devuelve { W (C×D), b (C), C, D }
export function trainSoftmax(X, y, C, { l2, iterations, learningRate }) {
  const N = X.length, D = X[0].length;
  const count = new Float32Array(C);
  for (const c of y) count[c]++;
  const present = count.filter((n) => n > 0).length;
  const sw = y.map((c) => N / (present * count[c])); // pesos por clase
  const P = C * D + C;
  const theta = new Float32Array(P), m = new Float32Array(P), v = new Float32Array(P), g = new Float32Array(P);
  const b1 = 0.9, b2 = 0.999, eps = 1e-8;
  const z = new Float32Array(C);
  for (let it = 1; it <= iterations; it++) {
    g.fill(0);
    for (let n = 0; n < N; n++) {
      const x = X[n];
      let max = -Infinity;
      for (let c = 0; c < C; c++) {
        let s = theta[C * D + c];
        const off = c * D;
        for (let d = 0; d < D; d++) s += theta[off + d] * x[d];
        z[c] = s;
        if (s > max) max = s;
      }
      let sum = 0;
      for (let c = 0; c < C; c++) { z[c] = Math.exp(z[c] - max); sum += z[c]; }
      for (let c = 0; c < C; c++) {
        const err = (sw[n] * (z[c] / sum - (y[n] === c ? 1 : 0))) / N;
        if (!err) continue;
        const off = c * D;
        for (let d = 0; d < D; d++) g[off + d] += err * x[d];
        g[C * D + c] += err;
      }
    }
    for (let i = 0; i < C * D; i++) g[i] += l2 * theta[i];
    const lr = (learningRate * Math.sqrt(1 - b2 ** it)) / (1 - b1 ** it);
    for (let i = 0; i < P; i++) {
      m[i] = b1 * m[i] + (1 - b1) * g[i];
      v[i] = b2 * v[i] + (1 - b2) * g[i] * g[i];
      theta[i] -= (lr * m[i]) / (Math.sqrt(v[i]) + eps);
    }
  }
  return { W: theta.subarray(0, C * D), b: theta.subarray(C * D), C, D };
}

export function softmaxProbs({ W, b, C, D }, e) {
  const z = new Float32Array(C);
  let max = -Infinity;
  for (let c = 0; c < C; c++) {
    let s = b[c];
    for (let d = 0; d < D; d++) s += W[c * D + d] * e[d];
    z[c] = s;
    if (s > max) max = s;
  }
  let sum = 0;
  for (let c = 0; c < C; c++) { z[c] = Math.exp(z[c] - max); sum += z[c]; }
  for (let c = 0; c < C; c++) z[c] /= sum;
  return z;
}

// recs: { cls: [{ embeds, clean }] } → modelo completo. isBg(cls) dice si una clase es de fondo.
// mode: "lr" (hay clases objetivo y al menos un fondo), "knn" (sin fondos) o null (sin ejemplos)
export function buildModel(recs, isBg, cfg) {
  const classes = Object.keys(recs).filter((c) => recs[c].length);
  const targets = classes.filter((c) => !isBg(c));
  const examples = Object.fromEntries(classes.map((c) => [c, recs[c].flatMap((r) => r.embeds)]));
  const floors = Object.fromEntries(targets.map((c) => [c, knnFloor(recs[c], cfg)]));
  if (!classes.length) return { mode: null, classes, examples, floors };
  if (!targets.length || targets.length === classes.length) return { mode: "knn", classes, examples, floors };
  const X = [], y = [];
  classes.forEach((c, i) => { for (const e of examples[c]) { X.push(e); y.push(i); } });
  const lr = trainSoftmax(X, y, classes.length, cfg);
  return { mode: "lr", classes, examples, floors, lr };
}

// Validación cruzada dejando fuera cada grabación (solo sus ventanas limpias, sin mezclas con fondo).
// Devuelve { confusion: {real: {predicha: n}}, perClass: {cls: {ok, n}}, ok, n }
export async function crossValidate(recs, isBg, cfg, predict, onProgress) {
  const folds = [];
  for (const c of Object.keys(recs)) recs[c].forEach((r, i) => folds.push([c, i]));
  const confusion = {}, perClass = {};
  let ok = 0, n = 0, done = 0;
  for (const [c, i] of folds) {
    const train = Object.fromEntries(Object.entries(recs).map(([k, list]) => [k, k === c ? list.filter((_, j) => j !== i) : list]));
    const model = buildModel(train, isBg, cfg);
    for (const e of recs[c][i].embeds.slice(0, recs[c][i].clean ?? recs[c][i].embeds.length)) {
      const pred = predict(model, e);
      const hit = pred === c || (isBg(c) && (pred === "(nada)" || isBg(pred)));
      confusion[c] ??= {};
      confusion[c][pred] = (confusion[c][pred] ?? 0) + 1;
      perClass[c] ??= { ok: 0, n: 0 };
      perClass[c].n++; n++;
      if (hit) { perClass[c].ok++; ok++; }
    }
    onProgress?.(++done, folds.length);
    await new Promise((r) => setTimeout(r, 0)); // deja respirar a la interfaz
  }
  return { confusion, perClass, ok, n };
}
