# Avisos para Diego · Asistente ambiental accesible

Hackathon de Inteligencia Ambiental (MUIAA, UC3M) · Perfil 1: persona sorda o con hipoacusia.

**Equipo**: Javier Aceituno (Percepción) · Daniel Martin (Interacción) · Alvaro Espinoza (Pruebas) · Integración: todos.

Diego es sordo. Cuando suena la **alarma de humo**, el **timbre** o **llaman a la puerta** (toc, toc, toc), o cuando alguien dice
**«Hey/Oye Diego»** o **levanta la palma abierta**, su reloj (emulado en la página) **vibra con un patrón según la urgencia**
y muestra **icono, palabra y confianza**. Si el estímulo se repite, la urgencia sube (Aviso → Moderado → Alarma);
voz + gesto en menos de 3 s se **fusionan**. Con la **tijera vertical 2 s** se activa el **modo privacidad**
(la alarma de humo nunca se silencia).

**Todo ocurre en el navegador**: ningún dato de cámara ni de micrófono sale del dispositivo y no se guarda audio ni vídeo.

- Demo publicada: https://javiacey16.github.io/hackathon-AmI/
- Especificación completa: [docs/especificacion.md](docs/especificacion.md)
- Fallos resueltos: [docs/fallos.md](docs/fallos.md)

## Ejecutar

1. Chrome de escritorio (última versión) con WebGPU (`chrome://gpu`).
2. Servir la carpeta con **VS Code + Live Server** o `python -m http.server 8000` y abrir `http://localhost:8000`.
   (Con `file://` fallan el micrófono, los módulos y los workers.)
3. Pulsar **Iniciar** y aceptar cámara y micrófono. La primera vez se descargan los modelos
   (CLAP ≈ 160 MB, Whisper base ≈ 150 MB, Hand Landmarker ≈ 8 MB); después quedan en la caché del navegador.
4. Tecla **D**: panel de pruebas (medidores, simulación, calibración few-shot, registro y CSV).
5. En el reloj: **Espacio** = Visto · **Esc** = No era · icono 🎤/🔒 = cambiar privacidad.

> Hasta calibrar (`data/prototypes.json` vacío), los sonidos se reconocen por **zero-shot** con texto, con confianza
> máxima «media». Graba los ejemplos de la sección 14.2 en el panel D → «Calibración few-shot» y pulsa
> «Guardar JSON» para dejarlos en `data/prototypes.json`. Los ejemplos también se guardan en el `localStorage` del navegador.

## Versiones y modelos

| Pieza | Tecnología | Versión / modelo |
|---|---|---|
| Sonidos | Transformers.js + CLAP | 4.3.2 · `Xenova/clap-htsat-unfused` |
| VAD | Transformers.js + Silero VAD | 4.3.2 · ONNX incluido en `models/silero-vad` |
| Frase clave | Transformers.js + Whisper | 4.3.2 · `onnx-community/whisper-base` |
| Manos | MediaPipe Tasks Vision | 1.2.2 · `hand_landmarker.task` float16 |

## Estructura

```
index.html · css/styles.css · assets/ (logo-uc3m.png lo aporta el equipo)
data/prototypes.json          embeddings few-shot (sin audio)
models/silero-vad/            VAD local (2 MB)
docs/especificacion.md · docs/fallos.md
js/main.js · js/config.js     arranque · TODOS los umbrales
js/core/    bus, eventManager (ocurrencias, escalado, fusión, estados), privacy, logger
js/audio/   mic, recorder.worklet, resample, soundDetector (CLAP), voiceDetector (VAD + Whisper)
js/workers/ clap.worker, vad.worker, asr.worker
js/vision/  hands (Hand Landmarker), gestures (funciones puras), holdDetector
js/ui/      watch, perception, history, preferences, debug (panel D)
js/util/    geometry, text
```

Regla de oro: los detectores solo emiten `detection` al bus; solo `eventManager` decide niveles; solo la interfaz pinta.

## Limitaciones conocidas
1. **Cualquiera** que haga la tijera 2 s cambia el modo privacidad, y cualquiera que levante la palma cuenta como llamada.
2. La TV o la radio pueden decir «Diego». Se mitiga con la confianza y con «No era».
3. Los sonidos se reconocen por similitud con ejemplos grabados en **esta** sala y con **este** micrófono: en otro entorno hay que recalibrar.
4. Con la cámara a contraluz o la mano fuera de cuadro no hay gestos; los sonidos siguen funcionando.

## Créditos
CLAP (Wu et al., 2023; LAION, Apache-2.0) · Whisper (OpenAI, MIT) · Silero VAD (MIT) · MediaPipe (Google, Apache-2.0) ·
Transformers.js (Hugging Face, Apache-2.0). Código base de los tutoriales de la asignatura.
