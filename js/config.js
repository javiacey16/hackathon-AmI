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
    KNOCK:     { initialLevel: 2, maxLevel: 3, icon: "🚪", title: "Llaman a la puerta", expires: true,  privacyAllowed: false, userCanDisable: true },
    CALL:      { initialLevel: 1, maxLevel: 3, icon: { voice: "🗣️", gesture: "✋", "voice+gesture": "🙋" },
                 title: "Te llaman", expires: true, privacyAllowed: false, userCanDisable: true },
  },

  escalation: { minRepeatGapMs: 2000, windowMs: 30000 },
  expiry:     { noOccurrenceMs: 30000 },
  smoke:      { ackSilenceMs: 60000, lowConfMinWindows: 2, lowConfLevel: 2 },
  suppress:   { afterDismissMs: 10000, smokeAfterDismissMs: 60000 },
  fusion:     { windowMs: 3000, minLevel: 2 },

  sound: {
    endAfterMs: 2000,        // sin ventanas positivas durante este tiempo → la ocurrencia termina
    persistMs: 1000,         // detección sostenida ≥ 1 s (≥ 2 ventanas) → la confianza sube un escalón
    smokeLowMs: 1000,        // humo con confianza baja sostenido ≥ 1 s → «¿Alarma de humo?»
  },
  clap: {
    modelId: "Xenova/clap-htsat-unfused",
    device: "auto",          // "auto" = WebGPU si existe; "wasm" = CPU
    sampleRate: 48000,
    windowMs: 2000,
    // Salto adaptativo: 0,5 s si CLAP tarda menos de fastHopMaxInferMs por ventana (WebGPU); si no, 1 s
    hopMs: 1000, fastHopMs: 500, fastHopMaxInferMs: 300,
    // Puerta de energía: nivel de PICO en tramas de 50 ms (un golpe de 150 ms ya no se diluye en 2 s).
    // Umbral efectivo = max(gateDbfs, ruido de fondo + aboveFloorDb); el ruido de fondo se limita a maxFloorDbfs
    // para que una alarma larga no «se convierta» en fondo.
    gateDbfs: -60, gateFrameMs: 50, aboveFloorDb: 10, maxFloorDbfs: -45,
    // Normalización de volumen antes de CLAP: su log-mel en dB no se normaliza y un timbre a -50 dBFS
    // se parece más a «silencio» que a sí mismo a -20 dBFS. Se lleva la ventana a ~-20 dBFS (máx. +30 dB).
    normalize: { targetDbfs: -20, maxGainDb: 30 },
    // Respaldo k-NN (sin fondos grabados): θ por clase calculado de los ejemplos; este es el valor inicial
    theta: { SMOKE: 0.75, DOORBELL: 0.75, KNOCK: 0.75 },
    lowBand: 0.05, minMargin: 0.03, highDelta: 0.07, highMargin: 0.06,
    // Clasificador few-shot: regresión logística (softmax) sobre los embeddings + rechazo de lo desconocido
    // por similitud con el vecino más cercano (k-NN). Las probabilidades dan la confianza.
    fewShot: {
      knnK: 3,                          // media de las k similitudes más altas con los ejemplos de la clase
      defaultFloor: 0.6,                // similitud mínima k-NN si la clase solo tiene 1 grabación
      floorPercentile: 0.05, floorSlack: 0.03, floorMin: 0.45, floorMax: 0.85,
      pLow: 0.5, pMedium: 0.7, pHigh: 0.9,
      l2: 1e-3, iterations: 250, learningRate: 0.05,
    },
    // Grabación de ejemplos (panel D): 4 s → ventanas de 2 s cada 0,25 s (como las ve el bucle en vivo),
    // solo las que contienen la parte fuerte del sonido; y copias mezcladas con el fondo grabado en la sesión.
    record: {
      ms: 4000, windowHopMs: 250, maxWindows: 6, bgWindows: 4,
      eventWithinDb: 3,                 // la ventana debe contener un pico a ≤ 3 dB del pico de la grabación
      noisyCopies: 2, snrDb: [10, 3],   // por cada copia: ventana + fondo a 10 y 3 dB de SNR
    },
    // Zero-shot: el fondo puntúa con su MEJOR etiqueta (la media de «silencio»+«música»+… lo diluía).
    // bgMargin: distancia mínima al fondo para considerar el sonido; mediumBgMargin: para confianza media.
    zeroShot: { theta: 0.25, template: "This is a sound of {}.", minMargin: 0.03, bgMargin: 0.02, mediumBgMargin: 0.05 },
    labels: {
      SMOKE:     ["a smoke alarm beeping", "a fire alarm"],
      DOORBELL:  ["a doorbell ringing", "ding dong doorbell"],
      KNOCK:     ["knocking on a door", "knock knock on a wooden door"],
      BACKGROUND:["people talking", "silence", "television", "music"],
    },
    backgroundClasses: ["bg_silence", "bg_speech", "bg_tv_music", "bg_kitchen"],
  },
  vad: {
    sampleRate: 16000, frameSamples: 512, contextSamples: 64,
    startProb: 0.5, endProb: 0.35, endSilenceMs: 500,
    // 200 ms: un «¡Diego!» rápido dura 250-350 ms y con 300 ms se descartaba antes de llegar a Whisper
    prerollMs: 250, minSpeechMs: 200, maxSegmentMs: 4000,
    overlapMs: 1000,         // al cortar un segmento largo, el siguiente repite el último segundo
  },
  asr: {
    modelId: "onnx-community/whisper-base",
    // q8 en el decodificador: 54 MB y más preciso que q4 (124 MB; q4 deja la tabla de vocabulario en fp32)
    dtype: { encoder_model: "fp32", decoder_model_merged: "q8" },
    // WASM (CPU): con CLAP y Whisper a la vez en WebGPU la pestaña se queda sin memoria de GPU y se cae.
    // CLAP (sonidos, humo) se queda la GPU; Whisper solo trabaja cuando alguien habla.
    device: "wasm",
    languageToken: "<|es|>",
    // Volumen del segmento antes de Whisper (el micro va sin control automático de ganancia)
    normalize: { targetDbfs: -20, maxGainDb: 30 },
    // Prompt inicial (<|startofprev|>): le dice a Whisper que «Diego» es una palabra esperable.
    // En el banco de pruebas: «oladiago» → «Hola, Diego.» y «oi, Diego» → «Oye, Diego.»
    prompt: " Hola, Diego. Oye, Diego. Hey, Diego.",
    maxNewTokens: 40,        // 4 s de voz ≈ 20 tokens; un tope menor corta antes las alucinaciones repetitivas
    highRegex: /\b(hey|ey|hei|ei|oye|oie|oi|oy|hola|ola|eh)\s+diego\b/,
    highCompact: /(hey|oye|oie|hola)diego/,   // «oyediego», «hola diego» pegado
    mediumRegex: /\bdiego\b/,
    fuzzyMaxDistance: 1,
    // Verificación acústica con el mismo Whisper (puntuación forzada, sin prompt, log-prob media por token)
    verify: {
      phrases: [" Diego", " Hey, Diego", " Hola, Diego", " Oye, Diego"],
      maxSegmentMs: 3000,    // solo para frases cortas (la frase candidata ocupa todo el segmento)
      mediumMinLp: -2.0,     // sin «diego» en el texto, pero la frase candidata es muy probable → media
      lowMinLp: -3.5,        // → baja (solo queda en el historial)
      keywordMinLp: -6.0,    // «diego» en el texto pero improbable sin prompt → posible eco del prompt → baja
      maxNoSpeech: 0.6,      // p(<|nocaptions|>) por encima → probablemente no es voz
    },
    hallucinations: ["subtitulos realizados por la comunidad de amara org",
                     "gracias por ver el video", "suscribete", "musica"],
  },
  hands: {
    numHands: 2, delegate: "GPU",          // con 4 bajaban los FPS sin aportar nada
    modelUrl: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
    wasmUrl: "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.2/wasm",
  },
  fingers: { extendedAngleDeg: 150, foldedAngleDeg: 120, tipPipRatio: 1.1 },
  scissors: {
    holdMs: 2000, graceMs: 200, cooldownMs: 3000, requireRelease: true,
    verticalEnterDeg: 30, verticalExitDeg: 40, fingersVerticalDeg: 35, minSpreadDeg: 10,
  },
  palm: {
    holdMs: 1000, graceMs: 350, cooldownMs: 2000, requireRelease: true,
    // Dedos de la palma, más tolerante que «ext» (una palma relajada tiene los PIP a 140-160° y con 150°
    // un dedo parpadeaba y reiniciaba la cuenta). Histéresis: dentro del gesto se sale con valores peores.
    fingerAngleDeg: 140, fingerAngleExitDeg: 130, tipPipRatio: 1.05, minExtended: 3,
    verticalDeg: 40, verticalExitDeg: 50, thumbOpenRatio: 0.3, maxWristY: 0.95,
    requireFacing: false, highConfFrameRatio: 0.8, highConfHandedness: 0.9, highConfAngleMargin: 10,
  },
  ui: {
    historyMax: 8, perceptionRefreshMs: 250, privacyMessageMs: 3000,
    vibrationSound: false,               // solo con auriculares
  },
};
