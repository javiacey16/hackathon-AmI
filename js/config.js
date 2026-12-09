// js/config.js · Todos los umbrales del sistema. Cambiar aquí, nunca en el código.
// (Apéndice A de docs/especificacion.md)
export const CONFIG = {
  levels: {
    1: { name: "AVISO",    periodMs: 3000, pulseMs: 200, color: "var(--lvl-1)" },
    2: { name: "MODERADO", periodMs: 1500, pulseMs: 300, color: "var(--lvl-2)" },
    3: { name: "ALARMA",   periodMs: 500,  pulseMs: 250, color: "var(--lvl-3)" },
  },
  confirmPulseMs: 400,

  eventTypes: {
    SMOKE:     { initialLevel: 3, maxLevel: 3, icon: "🔥", title: "Alarma de humo", expires: false, privacyAllowed: true,  userCanDisable: false },
    DOORBELL:  { initialLevel: 2, maxLevel: 3, icon: "🔔", title: "Timbre",          expires: true,  privacyAllowed: false, userCanDisable: true },
    MICROWAVE: { initialLevel: 1, maxLevel: 1, icon: "🍽️", title: "Microondas",      expires: true,  privacyAllowed: false, userCanDisable: true },
    CALL:      { initialLevel: 1, maxLevel: 3, icon: { voice: "🗣️", gesture: "✋", "voice+gesture": "🙋" },
                 title: "Te llaman", expires: true, privacyAllowed: "gestureOnly", userCanDisable: true },
  },

  escalation: { minRepeatGapMs: 2000, windowMs: 30000 },
  expiry:     { noOccurrenceMs: 30000 },
  smoke:      { ackSilenceMs: 60000, lowConfMinWindows: 2, lowConfLevel: 2 },
  suppress:   { afterDismissMs: 10000, smokeAfterDismissMs: 60000 },
  fusion:     { windowMs: 3000, minLevel: 2 },

  sound: {
    mergeGapMs: 2000,
    endAfterMissedWindows: 2,
    persistenceWindowsForUpgrade: 2,
  },
  clap: {
    modelId: "Xenova/clap-htsat-unfused",
    device: "auto",          // "auto" = WebGPU si existe; "wasm" = CPU
    sampleRate: 48000,
    windowMs: 2000,
    hopMs: 1000,
    gateDbfs: -45,                       // calibrar
    theta: { SMOKE: 0.75, DOORBELL: 0.75, MICROWAVE: 0.75 }, // calibrar
    lowBand: 0.05, minMargin: 0.03, highDelta: 0.07, highMargin: 0.06,
    zeroShot: { theta: 0.25, template: "This is a sound of {}." },
    labels: {
      SMOKE:     ["a smoke alarm beeping", "a fire alarm"],
      DOORBELL:  ["a doorbell ringing", "ding dong doorbell"],
      MICROWAVE: ["a microwave oven beeping", "kitchen appliance beep"],
      BACKGROUND:["people talking", "silence", "television", "music"],
    },
    backgroundClasses: ["bg_silence", "bg_speech", "bg_tv_music", "bg_kitchen"],
    exampleMs: 2000,                     // duración de cada ejemplo grabado en el panel D
  },
  vad: {
    sampleRate: 16000, frameSamples: 512, contextSamples: 64,
    startProb: 0.5, endProb: 0.35, endSilenceMs: 500,
    prerollMs: 200, minSpeechMs: 300, maxSegmentMs: 4000,
  },
  asr: {
    modelId: "onnx-community/whisper-base",
    dtype: { encoder_model: "fp32", decoder_model_merged: "q4" },
    // WASM (CPU): con CLAP y Whisper a la vez en WebGPU la pestaña se queda sin memoria de GPU y se cae.
    // CLAP (sonidos, humo) se queda la GPU; Whisper solo trabaja cuando alguien habla.
    device: "wasm",
    language: "spanish",
    highRegex: /\b(hey|ey|hei|oye|oie|eh)\s+diego\b/,
    mediumRegex: /\bdiego\b/,
    fuzzyMaxDistance: 1,
    hallucinations: ["subtitulos realizados por la comunidad de amara org",
                     "gracias por ver el video", "suscribete", "musica"],
  },
  hands: {
    numHands: 4, delegate: "GPU",
    modelUrl: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
    wasmUrl: "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.2/wasm",
  },
  fingers: { extendedAngleDeg: 150, foldedAngleDeg: 120, tipPipRatio: 1.1 },
  scissors: {
    holdMs: 2000, graceMs: 200, cooldownMs: 3000, requireRelease: true,
    verticalEnterDeg: 30, verticalExitDeg: 40, fingersVerticalDeg: 35, minSpreadDeg: 10,
  },
  palm: {
    holdMs: 1000, graceMs: 200, cooldownMs: 2000, requireRelease: true,
    verticalDeg: 35, thumbOpenRatio: 0.35, maxWristY: 0.85,
    requireFacing: false, highConfFrameRatio: 0.8, highConfHandedness: 0.9, highConfAngleMargin: 10,
  },
  ui: {
    historyMax: 8, perceptionRefreshMs: 250, privacyMessageMs: 3000,
    vibrationSound: false,               // solo con auriculares
  },
};
