// util/text.js · Normalización y búsqueda de la frase clave (sección 8.2 y Apéndice C.4).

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

const isHallucination = (t, C) => t.length <= 2 || /^[.\s]*$/.test(t) || C.asr.hallucinations.some((h) => t.includes(h));

// Devuelve { confidence, match } o { confidence: null, reason }
export function matchKeyword(raw, C) {
  const t = normalize(raw ?? "");
  if (!t || isHallucination(t, C)) return { confidence: null, reason: "alucinación o vacío", text: t };
  if (C.asr.highRegex.test(t)) return { confidence: "alta", match: t.match(C.asr.highRegex)[0], text: t };
  if (C.asr.mediumRegex.test(t)) return { confidence: "media", match: "diego", text: t };
  const near = t.split(" ").find((w) => w.length >= 4 && levenshtein(w, "diego") <= C.asr.fuzzyMaxDistance);
  if (near) return { confidence: "baja", match: near, text: t };
  return { confidence: null, reason: "sin frase clave", text: t };
}
