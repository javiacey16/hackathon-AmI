// util/text.js · Normalización y búsqueda de la frase clave (sección 8.2 y Apéndice C.4).
// Sin dependencias: lo usan el hilo principal y el worker de voz.

export const normalize = (s) => s.toLowerCase().normalize("NFD")
  .replace(/[̀-ͯ]/g, "")
  .replace(/[^a-z0-9ñ\s]/g, " ")
  .replace(/\s+/g, " ")
  .trim();

export function levenshtein(a, b) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[a.length][b.length];
}

// Clave fonética aproximada del español: confusiones típicas de Whisper con «Diego»
// (t/d, ll/y/i, h muda, gu/g, v/b) se vuelven la misma letra.
export const phonetic = (w) => w.replace(/h/g, "").replace(/ll|y/g, "i").replace(/t/g, "d").replace(/gu(?=[ei])/g, "g").replace(/v/g, "b");

const isHallucination = (t, C) => t.length <= 2 || /^[.\s]*$/.test(t) || C.asr.hallucinations.some((h) => t.includes(h));
const RANK = { baja: 0, media: 1, alta: 2 };
const DOWN = { alta: "baja", media: "baja", baja: "baja" };

// Solo el texto: { confidence, match, via } o { confidence: null, reason }
function textMatch(t, C) {
  if (C.asr.highRegex.test(t)) return { confidence: "alta", match: t.match(C.asr.highRegex)[0], via: "texto" };
  const compact = t.replace(/ /g, "");
  if (C.asr.highCompact?.test(compact)) return { confidence: "alta", match: compact.match(C.asr.highCompact)[0], via: "texto" };
  if (C.asr.mediumRegex.test(t)) return { confidence: "media", match: "diego", via: "texto" };
  if (compact.includes("diego")) return { confidence: "media", match: "diego", via: "texto" }; // «di ego»
  // Palabras sueltas y pares de palabras pegados («de ego», «ti ego»), comparados por su clave fonética
  const words = t.split(" ");
  const cands = [...words, ...words.slice(1).map((w, i) => words[i] + w)];
  const near = cands.find((w) => w.length >= 4 && levenshtein(phonetic(w), "diego") <= C.asr.fuzzyMaxDistance);
  if (near) return { confidence: "baja", match: near, via: "texto" };
  return { confidence: null, reason: "sin frase clave" };
}

// raw = texto de Whisper; s = puntuaciones acústicas del worker { noSpeech, keywordLp, best: {phrase, lp} }
export function matchKeyword(raw, C, s = {}) {
  const V = C.asr.verify;
  const t = normalize(raw ?? "");
  const hallucinated = !t || isHallucination(t, C);
  let r = hallucinated ? { confidence: null, reason: "alucinación o vacío" } : textMatch(t, C);

  // El prompt contiene «Diego»: si sin prompt esa palabra es muy improbable, es un eco del prompt
  if (r.confidence && r.confidence !== "baja" && s.keywordLp != null && s.keywordLp < V.keywordMinLp) {
    r = { ...r, confidence: DOWN[r.confidence], reason: "posible eco del prompt" };
  }
  // Whisper cree que no hay voz y el «diego» no es claro
  if (r.confidence && s.noSpeech != null && s.noSpeech >= V.maxNoSpeech && !(s.keywordLp != null && s.keywordLp >= -1)) {
    r = { ...r, confidence: DOWN[r.confidence], reason: "probablemente no es voz" };
  }
  // Verificación acústica: el texto no lo dice (o solo «baja»), pero la frase candidata es muy probable
  if (s.best && (!r.confidence || r.confidence === "baja") && !(s.noSpeech != null && s.noSpeech >= V.maxNoSpeech)) {
    const conf = s.best.lp >= V.mediumMinLp ? "media" : s.best.lp >= V.lowMinLp ? "baja" : null;
    if (conf && (!r.confidence || RANK[conf] > RANK[r.confidence])) {
      r = { confidence: conf, match: s.best.phrase.toLowerCase(), via: "acústica" };
    }
  }
  return { ...r, text: t };
}
