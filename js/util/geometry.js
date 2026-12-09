// util/geometry.js · Vectores en 2D/3D para los gestos (sección 10.2).

export const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: (a.z ?? 0) - (b.z ?? 0) });
export const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: ((a.z ?? 0) + (b.z ?? 0)) / 2 });
export const dot = (a, b) => a.x * b.x + a.y * b.y + (a.z ?? 0) * (b.z ?? 0);
export const norm = (v) => Math.sqrt(dot(v, v));
export const dist = (a, b) => norm(sub(a, b));
export const cross = (a, b) => ({
  x: a.y * (b.z ?? 0) - (a.z ?? 0) * b.y,
  y: (a.z ?? 0) * b.x - a.x * (b.z ?? 0),
  z: a.x * b.y - a.y * b.x,
});

const DEG = 180 / Math.PI;

// Ángulo (grados) entre dos vectores
export function angleBetweenVectors(u, v) {
  const c = dot(u, v) / ((norm(u) * norm(v)) || 1);
  return Math.acos(Math.max(-1, Math.min(1, c))) * DEG;
}

// Ángulo (grados) en el vértice b del triángulo a-b-c
export const angleBetween = (a, b, c) => angleBetweenVectors(sub(a, b), sub(c, b));

// Ángulo con la vertical de un vector en píxeles (y hacia abajo). Infinity si apunta hacia abajo.
export const angleToVertical = (v) => (v.y >= 0 ? Infinity : Math.atan2(Math.abs(v.x), -v.y) * DEG);
