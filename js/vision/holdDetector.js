// vision/holdDetector.js · Mantenimiento + gracia + soltar + espera (Apéndice C.2).
// Defensa contra el problema de Midas: el gesto solo cuenta si se mantiene, medido con tiempo y no con fotogramas.

export class HoldDetector {
  constructor({ holdMs, graceMs, cooldownMs, requireRelease }) {
    Object.assign(this, { holdMs, graceMs, cooldownMs, requireRelease });
    this.state = "IDLE";
    this.start = 0;
    this.lastSeen = 0;
    this.cooldownUntil = 0;
  }

  /** @returns {{progress:number, fired:boolean, state:string, started:boolean}} */
  update(active, t) {
    if (this.state === "COOLDOWN") {
      if (t >= this.cooldownUntil) this.state = "IDLE";
      else return { progress: 0, fired: false, state: this.state, started: false };
    }
    if (this.state === "WAIT_RELEASE") {
      if (active) this.lastSeen = t;
      else if (t - this.lastSeen > this.graceMs) {
        this.state = "COOLDOWN";
        this.cooldownUntil = t + this.cooldownMs;
      }
      return { progress: 1, fired: false, state: this.state, started: false };
    }
    if (active) {
      let started = false;
      if (this.state === "IDLE") { this.state = "HOLDING"; this.start = t; started = true; }
      this.lastSeen = t;
      const progress = Math.min(1, (t - this.start) / this.holdMs);
      if (progress >= 1) {
        this.state = this.requireRelease ? "WAIT_RELEASE" : "COOLDOWN";
        this.cooldownUntil = t + this.cooldownMs;
        return { progress: 1, fired: true, state: this.state, started };
      }
      return { progress, fired: false, state: this.state, started };
    }
    // Gracia: un fotograma perdido no reinicia la cuenta
    if (this.state === "HOLDING" && t - this.lastSeen <= this.graceMs) {
      return { progress: (this.lastSeen - this.start) / this.holdMs, fired: false, state: this.state, started: false };
    }
    this.state = "IDLE";
    return { progress: 0, fired: false, state: this.state, started: false };
  }

  cooldownLeft(t) { return this.state === "COOLDOWN" ? Math.max(0, this.cooldownUntil - t) : 0; }
}
