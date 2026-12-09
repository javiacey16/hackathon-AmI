// vision/gestures.js · Funciones puras de gestos (secciones 10.2–10.4, Apéndice C.3).
// W = worldLandmarks (metros) para ángulos y distancias; Lpx = landmarks en píxeles para la verticalidad.
import { sub, mid, dist, cross, angleBetween, angleBetweenVectors, angleToVertical } from "../util/geometry.js";

export const FINGERS = { index: [5, 6, 8], middle: [9, 10, 12], ring: [13, 14, 16], pinky: [17, 18, 20] };

export function fingerState(W, [mcp, pip, tip], cfg) {
  const ang = angleBetween(W[mcp], W[pip], W[tip]);
  const dTip = dist(W[0], W[tip]);
  const dPip = dist(W[0], W[pip]);
  if (ang >= cfg.extendedAngleDeg && dTip > dPip * cfg.tipPipRatio) return { s: "ext", ang };
  if (ang <= cfg.foldedAngleDeg || dTip < dPip) return { s: "fold", ang };
  return { s: "mid", ang };
}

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

export function isOpenPalmRaised(W, Lnorm, Lpx, C, m = measure(W, Lpx, C), handedness = "Right") {
  if (!["index", "middle", "ring", "pinky"].every((k) => m.fingers[k].s === "ext")) return false;
  if (m.thumbRatio < C.palm.thumbOpenRatio) return false;
  if (m.handUpDeg > C.palm.verticalDeg) return false;
  if (Lnorm[0].y > C.palm.maxWristY) return false;
  if (C.palm.requireFacing) {
    // Normal de la palma; el signo depende de la mano. Calibrar con el panel D antes de activarlo.
    const n = cross(sub(W[5], W[0]), sub(W[17], W[0]));
    const facing = handedness === "Right" ? n.z < 0 : n.z > 0;
    if (!facing) return false;
  }
  return true;
}

// Palma «con margen» para la confianza alta (8.3)
export function palmWithMargin(m, C) {
  const need = C.fingers.extendedAngleDeg + C.palm.highConfAngleMargin;
  return ["index", "middle", "ring", "pinky"].every((k) => m.fingers[k].ang >= need);
}
