// vision/gestures.js · Funciones puras de gestos (secciones 10.2–10.4, Apéndice C.3).
// W = worldLandmarks (metros) para ángulos y distancias; Lpx = landmarks en píxeles para la verticalidad.
import { sub, mid, dist, cross, angleBetween, angleBetweenVectors, angleToVertical } from "../util/geometry.js";

export const FINGERS = { index: [5, 6, 8], middle: [9, 10, 12], ring: [13, 14, 16], pinky: [17, 18, 20] };

export function fingerState(W, [mcp, pip, tip], cfg) {
  const ang = angleBetween(W[mcp], W[pip], W[tip]);
  const dTip = dist(W[0], W[tip]);
  const dPip = dist(W[0], W[pip]);
  const ratio = dTip / (dPip || 1);
  if (ang >= cfg.extendedAngleDeg && ratio > cfg.tipPipRatio) return { s: "ext", ang, ratio };
  if (ang <= cfg.foldedAngleDeg || ratio < 1) return { s: "fold", ang, ratio };
  return { s: "mid", ang, ratio };
}

const PALM_FINGERS = ["index", "middle", "ring", "pinky"];
const FINGER_ES = { index: "índice", middle: "corazón", ring: "anular", pinky: "meñique" };

// Medidas de una mano (para el panel D y para la confianza de la palma)
export function measure(W, Lpx, C) {
  const fingers = Object.fromEntries(Object.entries(FINGERS).map(([k, idx]) => [k, fingerState(W, idx, C.fingers)]));
  return {
    fingers,
    handUpDeg: angleToVertical(sub(Lpx[9], Lpx[0])),
    fingersUpDeg: angleToVertical(sub(mid(Lpx[8], Lpx[12]), mid(Lpx[5], Lpx[9]))),
    spreadDeg: angleBetweenVectors(sub(W[8], W[5]), sub(W[12], W[9])),
    thumbRatio: dist(W[4], W[5]) / (dist(W[0], W[9]) || 1),
  };
}

export function isScissorsVertical(W, Lpx, wasActive, C, m = measure(W, Lpx, C)) {
  const f = m.fingers;
  if (f.index.s !== "ext" || f.middle.s !== "ext") return false;
  if (f.ring.s !== "fold" || f.pinky.s !== "fold") return false;
  if (m.spreadDeg < C.scissors.minSpreadDeg) return false;
  const limit = wasActive ? C.scissors.verticalExitDeg : C.scissors.verticalEnterDeg; // histéresis
  return m.handUpDeg <= limit && m.fingersUpDeg <= C.scissors.fingersVerticalDeg;
}

// Palma abierta levantada. Devuelve { ok, why }: «why» explica qué criterio falla (se muestra en la
// interfaz y en el panel D, para que quien prueba sepa qué corregir en vez de ver solo «Ninguno»).
// wasActive = la palma ya se estaba manteniendo → umbrales de salida, más tolerantes (histéresis).
export function palmCheck(W, Lnorm, m, C, wasActive = false, handedness = "Right") {
  const P = C.palm;
  const minAng = wasActive ? P.fingerAngleExitDeg : P.fingerAngleDeg;
  const folded = PALM_FINGERS.filter((k) => m.fingers[k].s === "fold");
  if (folded.length) return { ok: false, why: `dedo doblado (${folded.map((k) => FINGER_ES[k]).join(", ")})` };
  const straight = PALM_FINGERS.filter((k) => m.fingers[k].ang >= minAng && m.fingers[k].ratio >= P.tipPipRatio).length;
  if (straight < P.minExtended) return { ok: false, why: `abre más los dedos (${straight}/4 estirados)` };
  if (m.thumbRatio < P.thumbOpenRatio) return { ok: false, why: "separa el pulgar" };
  const maxTilt = wasActive ? P.verticalExitDeg : P.verticalDeg;
  if (m.handUpDeg > maxTilt) return { ok: false, why: Number.isFinite(m.handUpDeg) ? `mano inclinada ${Math.round(m.handUpDeg)}° (máx. ${maxTilt}°)` : "dedos hacia abajo" };
  if (Lnorm[0].y > P.maxWristY) return { ok: false, why: "sube la mano" };
  if (P.requireFacing) {
    // Normal de la palma; el signo depende de la mano. Calibrar con el panel D antes de activarlo.
    const n = cross(sub(W[5], W[0]), sub(W[17], W[0]));
    const facing = handedness === "Right" ? n.z < 0 : n.z > 0;
    if (!facing) return { ok: false, why: "gira la palma hacia la cámara" };
  }
  return { ok: true, why: "" };
}

export const isOpenPalmRaised = (W, Lnorm, Lpx, C, m = measure(W, Lpx, C), handedness = "Right", wasActive = false) =>
  palmCheck(W, Lnorm, m, C, wasActive, handedness).ok;

// Palma «con margen» para la confianza alta (8.3)
export function palmWithMargin(m, C) {
  const need = C.fingers.extendedAngleDeg + C.palm.highConfAngleMargin;
  return PALM_FINGERS.every((k) => m.fingers[k].ang >= need);
}
