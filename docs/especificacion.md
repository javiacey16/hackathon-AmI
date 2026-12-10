# Especificación de implementación: «Avisos para Diego»
### Asistente ambiental accesible para una persona sorda (Hackathon de Inteligencia Ambiental, MUIAA, UC3M)

| | |
|---|---|
| **Versión** | 1.0 (8 de diciembre de 2026) |
| **Equipo** | Javier Aceituno (Percepción) · Daniel Martin (Interacción) · Alvaro Espinoza (Pruebas) · Integración: todos |
| **Perfil** | Perfil 1: persona sorda o con hipoacusia |
| **Fechas clave** | Checkpoint: mié 9-dic (vídeo 1 min) · Feria: lun 14-dic · Entrega: mar 15-dic |
| **Objetivo de este documento** | Ser la guía única para implementar **todo el sistema el 8-dic** y dedicar los días siguientes solo a calibrar y afinar |

> **Cómo usar este documento.** Las secciones 1 a 5 dicen *qué* hace el sistema. Las 6 a 11 dicen *cómo* se decide cada cosa, con todos los números en `config.js` (Apéndice A). Las 12 y 13 dicen *cómo se construye* (arquitectura e interfaz). La 15 es el plan paso a paso de hoy. La 16 y siguientes cubren pruebas, entregas y demo. Si algo no está aquí, se decide en el equipo y **se añade aquí**.

---

## Índice
1. Resumen
2. Alineación con los requisitos de la hackathon
3. Alcance, fuera de alcance y limitaciones conocidas
4. Entorno y escenarios de uso
5. Catálogo de eventos
6. Niveles de urgencia y patrones de vibración
7. Ciclo de vida de un evento: ocurrencias, escalado, fusión, «Visto» y caducidad
8. Confianza: baja, media y alta
9. Señal 1: audio (sonidos con CLAP y voz con VAD + Whisper)
10. Señal 2: cámara (gestos con MediaPipe Hand Landmarker)
11. Modo privacidad y decisiones de «no actuar»
12. Arquitectura software
13. Interfaz: diseño, layout y componentes
14. Panel de pruebas (tecla `D`) y calibración
15. Plan de implementación paso a paso (8-dic)
16. Protocolo de pruebas y métricas
17. Entregables: checkpoint, feria y entrega
18. Riesgos y mitigaciones
19. Preparación de la demo: preguntas por rol
- Apéndice A: `config.js` completo
- Apéndice B: contratos de datos y bus de eventos
- Apéndice C: pseudocódigo de los módulos críticos
- Apéndice D: plantilla de la página de fallos

---

## 1. Resumen

**Persona y espacio.** Diego es sordo y vive en un piso. En la sala hay una cámara y un micrófono conectados a un portátil. Diego lleva un reloj con pantalla y vibración, que en el prototipo se **emula en la propia interfaz web**.

**Necesidad (de la ficha de perfil).** *¿Cómo podríamos ayudar a Diego a enterarse de los sonidos de alerta que ha elegido y de si alguien le está llamando cuando está de espaldas o distraído?*

**Qué hace el sistema.** Cuando suena la **alarma de humo**, el **timbre** o **llaman a la puerta**, o cuando alguien dice **«Hey Diego» / «Oye Diego» / «Diego»** o **levanta la palma abierta**, el reloj **vibra con un patrón según la urgencia** y muestra **icono, palabra y confianza (baja/media/alta)**. Si el estímulo se repite, la urgencia **sube** (Aviso → Moderado → Alarma). Si la llamada llega a la vez por voz y por gesto, las dos señales se **fusionan** y el evento entra con más urgencia y confianza alta.

Diego puede activar un **modo privacidad** haciendo el gesto de **tijera vertical** durante 2 s. Ese modo apaga la escucha de voz, los avisos de sonido no críticos y las llamadas por gesto, pero **la alarma de humo nunca se silencia**.

**Todo ocurre en el navegador.** Ningún dato de cámara ni de micrófono sale del dispositivo y no se guarda audio ni vídeo.

---

## 2. Alineación con los requisitos de la hackathon

| Requisito del guion | Cómo lo cumplimos | Sección |
|---|---|---|
| Dos señales de laboratorios distintos | **Audio**: CLAP (Lab 4, sonido) + VAD/Whisper (sesión de voz y LLM local). **Visión**: MediaPipe Hand Landmarker (Lab 3, manos y Midas) | 9, 10 |
| Todo en el dispositivo | Transformers.js y MediaPipe en el navegador. Sin llamadas a servicios externos (solo se descargan los modelos la primera vez). Sin guardar audio ni vídeo | 12.5 |
| Estado perceptible | El reloj muestra siempre el estado de la escucha (🎤 / 🔒) y cada aviso dice **qué** se percibió, **por qué canal** y **con qué confianza** | 13.4 |
| Un fallo previsto | Falso positivo: umbral + persistencia + confianza visible + botón «No era» (deshacer). Falso negativo de la alarma de humo: umbral más bajo y nunca silenciable | 8, 11 |
| Respuesta por el canal adecuado | Vibración (patrón según urgencia) + pantalla del reloj (palabra + icono). Diego no tiene que mirar la pantalla del portátil | 6, 13 |
| Sin simular la discapacidad | Las pruebas se hacen con métricas objetivas y con la prueba cruzada. Nunca con tapones | 16 |
| Nivel **esperado**: dos señales fusionadas + estado perceptible | Fusión voz + gesto para la llamada a Diego | 7.5 |
| Nivel **avanzado**: decidir cuándo no actuar + deshacer | Confianza baja → no vibra · modo privacidad · filtro de sonidos elegidos · «No era» suprime el tipo un tiempo · «Visto» | 11 |
| Pautas del perfil 1 | Aviso visual + vibración · elegir y filtrar sonidos · urgente frente a informativo · palabra + icono + confianza · nada parpadea más de 3 veces por segundo · no avisar de todo | 6, 11, 13 |

---

## 3. Alcance, fuera de alcance y limitaciones conocidas

### 3.1 Dentro del alcance (todo se implementa el 8-dic)
- Detección de 3 clases de sonido: **alarma de humo/incendio** (una sola clase), **timbre**, **golpes en la puerta (toc, toc, toc)**. Más una clase **fondo** compuesta (silencio, conversación, TV o música).
- Detección de las frases **«Hey Diego»**, **«Oye Diego»** y **«Diego»**.
- Gesto de **llamada**: palma abierta y levantada (cualquier mano), mantenida 1 s.
- Gesto de **tijera vertical** (cualquier mano), mantenido 2 s: activa o desactiva el **modo privacidad**.
- Tres niveles de urgencia, escalado por repetición, fusión voz + gesto, «Visto», «No era» y caducidad.
- Reloj emulado con pantalla y vibración visual. Historial de eventos. Panel de percepción en vivo.
- Preferencias: qué sonidos quiere recibir Diego (el humo siempre activo).
- Panel de pruebas oculto (`D`): medidores, simulación de eventos, calibración few-shot, registro y exportación a CSV.

### 3.2 Fuera del alcance
- Reloj físico o vibración real (se emula; ver 13.4).
- Identificar quién es Diego en la imagen (sin reconocimiento facial).
- Localizar de qué habitación viene el sonido. Varios micrófonos o cámaras.
- Transcribir conversaciones: Whisper **solo** se usa para buscar las frases clave y el texto no se muestra en la interfaz principal.

### 3.3 Limitaciones conocidas (se documentan en la entrega)
1. **Cualquiera** que haga la tijera durante 2 s cambia el modo privacidad, y cualquiera que levante la palma cuenta como llamada.
2. La TV o la radio pueden decir «Diego» (problema de Midas con la voz). Se mitiga con la confianza (8.3) y con «No era».
3. Los sonidos se reconocen por similitud con ejemplos grabados en **esta** sala y con **este** micrófono. En otro entorno hay que recalibrar.
4. Con la cámara a contraluz o con la mano fuera de cuadro no hay gestos. Los sonidos siguen funcionando.

---

## 4. Entorno y escenarios de uso

### 4.1 Entorno técnico
| Elemento | Valor |
|---|---|
| Portátil | ASUS TUF Gaming F16, GPU NVIDIA RTX 5060 |
| Navegador | Chrome (última versión) con WebGPU activo (comprobar en `chrome://gpu`) |
| Servidor | VS Code + Live Server (`http://localhost`, contexto seguro) |
| Cámara | Webcam del portátil o USB, 640×480, apuntando a la sala (zona del sofá) |
| Micrófono | Micrófono del portátil o USB, **sin** cancelación de eco, supresión de ruido ni control de ganancia |
| Altavoces | **Sin sonido** de la interfaz por defecto, para que el sistema no se escuche a sí mismo (13.4) |

### 4.2 Escenarios (son también casos de prueba)
| ID | Escenario | Comportamiento esperado |
|---|---|---|
| E1 | Suena la **alarma de humo** mientras Diego está de espaldas | **ALARMA** inmediata: vibración cada 0,5 s, pantalla roja «🔥 Alarma de humo · Confianza alta». No caduca; requiere «Visto». Funciona **aunque esté en modo privacidad** |
| E2 | Tocan el **timbre** una vez | **MODERADO**: vibración cada 1,5 s, «🔔 Timbre» |
| E3 | Tocan el timbre otra vez (≥ 2 s después del primero y ≤ 30 s) | Sube a **ALARMA** |
| E4 | **Llaman a la puerta** (toc, toc, toc) | **MODERADO**: vibración cada 1,5 s, «🚪 Llaman a la puerta». Si vuelven a llamar, sube a **ALARMA** |
| E5 | Alguien dice **«Oye Diego»** | **AVISO**: «🗣️ Te llaman (voz)» |
| E6 | Lo repite al rato (≥ 2 s) y otra vez | AVISO → **MODERADO** → **ALARMA** |
| E7 | Alguien **levanta la palma** 1 s y dice «Diego» en menos de 3 s | Fusión: **MODERADO**, «🙋 Te llaman (voz + gesto) · Confianza alta» |
| E8 | Diego hace la **tijera vertical** 2 s | Anillo de progreso → modo privacidad ON. El reloj vibra una vez y muestra «🔒 Privacidad: solo alarma de humo». Repetir para salir |
| E9 | En modo privacidad suena el timbre o alguien dice «Diego» | No se avisa (voz apagada; timbre filtrado). La alarma de humo **sí** se avisa |
| E10 | Conversación normal en la sala con gestos, risas y la TV encendida | **Ningún aviso**. Como mucho, entradas «baja» en el historial |
| E11 | Diego pulsa **«No era»** en un aviso de timbre | Se detiene la vibración, se registra como falso positivo y el timbre se ignora 10 s |
| E12 | Nadie atiende un aviso de llamada a la puerta | A los 30 s sin nuevo estímulo caduca. El reloj muestra el contador «1 aviso no atendido» |

---

## 5. Catálogo de eventos

| Tipo (`type`) | Fuente | Disparador | Nivel inicial | Nivel máximo | Icono | Texto en el reloj | ¿Activo en privacidad? | ¿Diego puede desactivarlo? |
|---|---|---|---|---|---|---|---|---|
| `SMOKE` | CLAP | Clase «alarma de humo/incendio» | ALARMA (3) | 3 | 🔥 | «Alarma de humo» | **Sí, siempre** | **No** |
| `DOORBELL` | CLAP | Clase «timbre» | MODERADO (2) | 3 | 🔔 | «Timbre» | No | Sí |
| `KNOCK` | CLAP | Clase «golpes en la puerta» | MODERADO (2) | 3 | 🚪 | «Llaman a la puerta» | No | Sí |
| `CALL` | Whisper **y/o** gesto palma | «Hey/Oye Diego», «Diego», o palma 1 s | AVISO (1) | 3 | 🗣️ voz · ✋ gesto · 🙋 ambos | «Te llaman (voz / gesto / voz + gesto)» | No (voz y gesto se omiten; queda constancia en el historial) | Sí |
| `PRIVACY_TOGGLE` | Gesto tijera | Tijera vertical 2 s | n/a (vibración única de confirmación) | n/a | 🔒 / 🎤 | «Privacidad activada / desactivada» | n/a | n/a |

> **Por qué un solo `SMOKE`.** La alarma de incendio y la del detector de humo son el mismo patrón de pitidos agudos repetidos: CLAP no las distingue de forma fiable y además tienen la misma urgencia.

---

## 6. Niveles de urgencia y patrones de vibración

| Nivel | Nombre | Periodo | Duración del pulso | Color | Uso |
|---|---|---|---|---|---|
| 1 | **AVISO** | 1 pulso cada **3 s** | 200 ms | Azul cian `--lvl-1` | Informativo |
| 2 | **MODERADO** | 1 pulso cada **1,5 s** | 300 ms | Ámbar `--lvl-2` | Requiere atención pronto |
| 3 | **ALARMA** | 1 pulso cada **0,5 s** | 250 ms | Rojo `--lvl-3` | Urgente o peligro |
| — | Confirmación de privacidad | 1 pulso único | 400 ms | Azul UC3M | Cambio de estado |

- **Seguridad visual.** La frecuencia máxima es de 2 pulsos/s (< 3 Hz, pauta del perfil). Con `prefers-reduced-motion` se sustituye el temblor por un anillo que late, sin desplazamiento.
- **Emulación de la vibración.** El reloj se desplaza ±3 px en horizontal durante el pulso (keyframes), con arcos de «buzz» a ambos lados y el borde de la pantalla del color del nivel.
- **Sonido de vibración: desactivado por defecto.** Si se activa desde el panel `D` (solo con auriculares), nunca debe salir por los altavoces: el micrófono lo captaría.

---

## 7. Ciclo de vida de un evento

### 7.1 Tres conceptos
- **Detección**: una salida positiva de un detector (una ventana de CLAP, un segmento de voz con frase clave, un gesto mantenido).
- **Ocurrencia**: un estímulo físico. Un timbre suena unos 2 s y genera varias detecciones, pero es **una** ocurrencia.
- **Evento**: lo que ve Diego en el reloj. Agrupa ocurrencias del mismo tipo, tiene nivel y estado.

### 7.2 De detecciones a ocurrencias
| Fuente | Regla de agrupación |
|---|---|
| Sonido (CLAP) | Las detecciones del mismo tipo separadas ≤ `sound.mergeGapMs` (2000 ms) son la misma ocurrencia. La ocurrencia termina tras 2 ventanas seguidas sin detección |
| Voz | Cada segmento de voz (VAD) con frase clave es una ocurrencia |
| Gesto palma | Cada disparo del detector de mantenimiento es una ocurrencia. Para otra hay que **bajar la mano** y volver a levantarla (7.6 y 10.4) |

### 7.3 Escalado por repetición
Una **nueva** ocurrencia del mismo tipo **sube un nivel** (hasta el máximo del tipo) si:
1. empieza **≥ `escalation.minRepeatGapMs` (2000 ms)** después del **inicio** de la ocurrencia anterior, y
2. llega **≤ `escalation.windowMs` (30000 ms)** después del **final** de la ocurrencia anterior, y
3. el evento sigue **activo** (no se ha pulsado «Visto» ni ha caducado).

Si llega antes de 2 s, se **fusiona** con la anterior sin escalar (evita que una frase repetida en ráfaga dispare ALARMA).

### 7.4 Estados de un evento
```
            nueva ocurrencia (confianza ≥ media, o SMOKE)
 (ninguno) ───────────────────────────────────────────▶ ACTIVO(nivel)
                                                          │  │  │
     repetición válida (7.3) ─────────── nivel = min(nivel+1, max) ◀┘  │
                                                          │  │
            «Visto» (botón o Espacio) ──▶ VISTO            │  │
            «No era» ──────────────────▶ DESCARTADO (+ supresión del tipo)
            30 s sin ocurrencias ──────▶ CADUCADO (no atendido)   ◀┘
```
- **SMOKE no caduca**: sigue en ALARMA hasta «Visto». Un «Visto» en SMOKE silencia **60 s**; si sigue sonando, vuelve a ALARMA.
- Tras «Visto», una nueva ocurrencia del mismo tipo crea un **evento nuevo** en su nivel inicial.
- «No era» suprime ese tipo `suppress.afterDismissMs` (10 s), o 60 s si es SMOKE.

### 7.5 Fusión voz + gesto (evento `CALL`)
- La voz o el gesto, cada uno por separado, crea o repite el evento `CALL` con su fuente (`voice` o `gesture`).
- Si llega la **otra** fuente ≤ `fusion.windowMs` (3000 ms) después de la primera:
  - el evento pasa a `source = "voice+gesture"`, **confianza = alta**, **nivel = max(nivel, MODERADO)**;
  - esta segunda señal **no** cuenta como repetición: no sube un nivel extra.
- Una vez fusionado, cualquier ocurrencia posterior (de voz o de gesto) aplica el escalado normal (7.3).

### 7.6 Prioridad y cola
- El reloj muestra el **evento activo de mayor nivel**; si empatan, el más reciente.
- Los demás eventos activos aparecen como insignia «+N» en el reloj y en el historial.
- La vibración sigue siempre el patrón del evento mostrado.
- «Visto» y «No era» actúan sobre el evento mostrado.

---

## 8. Confianza: baja, media y alta

**Regla general.** **Baja → no vibra** (solo una línea en el historial, en gris), **salvo `SMOKE`**. **Media o alta → se avisa.** La confianza se muestra siempre en el reloj con texto («Confianza media»), no solo con color.

### 8.1 Sonidos (CLAP few-shot)
*(Revisado el 10-dic, fallo 6 de `docs/fallos.md`.)* Los ejemplos se guardan **por grabación** (cada grabación aporta varias ventanas, 14.2). Clasificador principal, cuando hay al menos una clase objetivo **y** un fondo grabados:

- **Regresión logística multiclase (softmax)** sobre el embedding, entrenada en el navegador con todas las clases grabadas (objetivos y fondos). `p₁` = probabilidad de la mejor clase.
- **Rechazo de lo desconocido (k-NN)**: `nn` = media de las 3 similitudes coseno más altas con los ejemplos de la clase ganadora. Cada clase tiene un **umbral k-NN calculado de sus propios ejemplos** (percentil 5 dejando fuera cada grabación, −0.03, entre 0.45 y 0.85; 0.6 si solo hay una grabación).

| Confianza de la ventana | Condición |
|---|---|
| (ninguna) | Gana un **fondo**, o `p₁ < 0.5`, o `nn < umbral − 0.05` |
| **baja** | `0.5 ≤ p₁ < 0.7`, o `nn < umbral` |
| **media** | `p₁ ≥ 0.7` y `nn ≥ umbral` |
| **alta** | `p₁ ≥ 0.9` y `nn ≥ umbral` |

Sin fondos grabados se usa solo el k-NN con la tabla anterior al 10-dic (`s₁` = k-NN, `θ_c` = umbral k-NN de la clase, márgenes 0.05 / 0.03 / 0.07 / 0.06).

**Confianza de la ocurrencia** = la máxima de sus ventanas, **subida un escalón** si la clase se mantiene con confianza ≥ media durante ≥ `sound.persistMs` (1 s, ≥ 2 ventanas). El tope es alta. La ocurrencia termina tras `sound.endAfterMs` (2 s) sin ventanas positivas. Se mide en tiempo porque el salto entre ventanas es adaptativo (9.2).

**Excepción `SMOKE`** (es peor no avisar que dar una falsa alarma):
- media o alta → ALARMA;
- baja **sostenida ≥ 1 s** (≥ 2 ventanas) → evento a **MODERADO** con el texto «¿Alarma de humo?». Si luego llega media o alta, sube a ALARMA.

> Los umbrales de probabilidad (0.5 / 0.7 / 0.9) y los del k-NN están en `CONFIG.clap.fewShot`. La calidad se mide con la **validación cruzada** del panel D (14.3).

**Respaldo zero-shot.** Si una clase **no tiene ejemplos grabados**, se usa su embedding de texto. Las similitudes audio-texto son mucho más bajas que las audio-audio, así que tiene umbrales propios (`zeroShot.theta = 0.25`, a calibrar) y la confianza **nunca pasa de media**.

### 8.2 Voz (Whisper)
El texto de Whisper se normaliza: minúsculas, sin tildes ni signos de puntuación.

| Confianza | Condición |
|---|---|
| **alta** | Contiene `(hey\|ey\|hei\|ei\|oye\|oie\|oi\|oy\|hola\|ola\|eh) diego` (palabras consecutivas o pegadas: «oyediego») |
| **media** | Contiene la palabra `diego` sola (también partida: «di ego») |
| **baja** | Una palabra, o dos palabras pegadas, a distancia ≤ 1 de `diego` tras una clave fonética (t→d, y/ll→i, h muda…): «tiego», «de ego» |
| (ninguna) | Nada de lo anterior, o el texto está en la lista de alucinaciones (9.5) |

**Verificación acústica** (10-dic, fallo 7). Con el mismo Whisper, sin prompt, se calcula la log-probabilidad media por token de:
- la palabra «diego» transcrita: si es `< −6`, era un eco del prompt (9.4) → **baja**;
- `<|nocaptions|>` (p. de que no haya voz): si es `≥ 0.6` y el «diego» no es claro (`< −1`) → **baja**;
- cada frase candidata («Diego», «Hey, Diego», «Hola, Diego», «Oye, Diego») como transcripción completa, solo en segmentos ≤ 3 s: si el texto no da media o alta pero la mejor frase llega a `≥ −2.0` → **media**; a `≥ −3.5` → **baja**.

Además, si la duración de voz del segmento (VAD) es < 200 ms, se descarta.

### 8.3 Gesto de llamada (palma)
| Confianza | Condición |
|---|---|
| **media** | Palma válida mantenida ≥ `palm.holdMs` (1000 ms) |
| **alta** | Lo anterior **y** ≥ 80 % de los fotogramas de la ventana de mantenimiento cumplen la palma con margen (todos los dedos con ángulo PIP ≥ `extendedAngleDeg + 10`) **y** `handedness.score ≥ 0.9` |
| baja | No aplica: si no se mantiene 1 s, no hay ocurrencia (solo se ve el progreso en el panel) |

### 8.4 Fusión
Un `CALL` fusionado (voz + gesto en ≤ 3 s) tiene **siempre confianza alta**.

---

## 9. Señal 1: audio

### 9.1 Captura
- `getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false } })`.
- `AudioContext` a la frecuencia del dispositivo (normalmente 48 kHz) + `AudioWorklet` (`recorder.worklet.js`, como el Tutorial 5) que envía bloques de 4096 muestras.
- Cada bloque se reparte a:
  1. un **búfer circular de 5 s** a la frecuencia nativa (lo usa CLAP);
  2. el **medidor de nivel** en dBFS;
  3. el **remuestreador a 16 kHz** que alimenta el VAD.
- Gráfico de audio conectado a una ganancia 0 hacia el destino (procesa sin sonar).

### 9.2 Sonidos con CLAP (worker `clap.worker.js`)
- **Modelo**: `Xenova/clap-htsat-unfused` con Transformers.js `@4.3.2`.
  - **Encoder de audio**: `device: "webgpu"`, `dtype: "fp16"` si el adaptador tiene `shader-f16` (la RTX 5060 lo tiene); si falla, `wasm` + `q8`, como `audioDtype()` del Tutorial 5.
  - **Encoder de texto**: `wasm` + `q8`. Solo se usa para el respaldo zero-shot.
- **Bucle** (cada `clap.fastHopMs` = 500 ms si CLAP tarda ≤ 300 ms por ventana, como en WebGPU; si no, cada `clap.hopMs` = 1000 ms):
  1. Si `busy` → saltar este ciclo.
  2. Tomar los últimos `clap.windowMs` = 2000 ms del búfer circular.
  3. **Puerta de energía** sobre el **pico en tramas de 50 ms** (un golpe corto no se diluye en los 2 s). Umbral = `max(gateDbfs (−60), ruido de fondo + 10 dB)`; el ruido de fondo se estima continuamente (baja rápido, sube en ~40 s) y nunca cuenta por encima de −45 dBFS. Por debajo → «silencio», no se ejecuta el modelo.
  4. Normalizar la ventana a −20 dBFS (máx. +30 dB) y remuestrear a 48 kHz con `OfflineAudioContext`.
  5. **Repetir la ventana hasta 10 s exactos** («repeatpad» del CLAP original: 5 copias de 2 s). Transformers.js 4.3.2 tiene un error en ese relleno y dejaba 2 s de silencio digital.
  6. Embedding normalizado L2 (`ClapAudioModelWithProjection`).
  7. Clasificador few-shot → decisión y confianza (8.1) → `Detection`.
- **Ejemplos (few-shot)**:
  - **Clases**: `SMOKE`, `DOORBELL`, `KNOCK`; **fondos**: `bg_silence`, `bg_speech`, `bg_tv_music`, `bg_kitchen`. Si gana cualquier fondo → no hay detección.
  - Se guardan **por grabación** en `data/prototypes.json` (solo embeddings; **nunca audio**) y se cargan al iniciar. Un JSON de otra versión del preprocesado se descarta con aviso en el panel D.
- **Etiquetas de texto** (respaldo zero-shot, plantilla `"This is a sound of {}."`):
  - `SMOKE`: `"a smoke alarm beeping"`, `"a fire alarm"`
  - `DOORBELL`: `"a doorbell ringing"`, `"ding dong doorbell"`
  - `KNOCK`: `"knocking on a door"`, `"knock knock on a wooden door"`
  - Fondo: `"people talking"`, `"silence"`, `"television"`, `"music"`
  - Embedding de la clase = media normalizada de sus frases.
- **Filtro de preferencias y privacidad** (sección 11), aplicado **después** de clasificar y antes de emitir la `Detection`.

### 9.3 VAD (worker `vad.worker.js`)
- **Silero VAD** con Transformers.js, igual que en el código de la sesión de voz (`AutoModel.from_pretrained(<id silero-vad>, { config: { model_type: "custom" }, dtype: "fp32" })`). **Verificar el ID exacto del modelo con el ejemplo de clase** (`onnx-community/silero-vad` o el que use el ejemplo).
- Entrada: tramas de **512 muestras a 16 kHz** (32 ms) con 64 muestras de contexto y estado `[2,1,128]`.
- **Segmentación con histéresis**:
  - inicio de voz cuando `p ≥ vad.startProb` (0.5);
  - fin cuando `p < vad.endProb` (0.35) durante `vad.endSilenceMs` (500 ms);
  - pre-roll de `vad.prerollMs` (250 ms);
  - segmento mínimo `vad.minSpeechMs` (200 ms: un «¡Diego!» rápido dura 250-350 ms) y máximo `vad.maxSegmentMs` (4000 ms; si se alcanza, se envía y el siguiente segmento **repite el último segundo** (`vad.overlapMs`) para no partir una palabra).
- El remuestreo a 16 kHz para el VAD se hace en flujo con un **FIR paso bajo** (sinc con ventana de Blackman, 63 coeficientes, corte a 7,2 kHz) + interpolación lineal. Para Whisper se remuestrea el **segmento completo** con `OfflineAudioContext` y se normaliza a −20 dBFS (máx. +30 dB), porque el micrófono va sin control automático de ganancia.
- **En modo privacidad el VAD no se ejecuta** (11.1).

### 9.4 Frases clave con Whisper (worker `asr.worker.js`)
- **Modelo**: `onnx-community/whisper-base`, `device: "wasm"` (la GPU es de CLAP), `dtype: { encoder_model: "fp32", decoder_model_merged: "q8" }`. q8 pesa 54 MB y es más preciso que q4 (124 MB, porque deja la tabla de vocabulario en fp32). Opción de mejora si sobra margen: `whisper-small`.
- Va en el mismo worker que el VAD (`voice.worker.js`). Por cada segmento, **una sola pasada del codificador**, reutilizada en:
  1. **Transcripción con prompt inicial** (`<|startofprev|> Hola, Diego. Oye, Diego. Hey, Diego.` + `<|startoftranscript|><|es|><|transcribe|><|notimestamps|>`). **Idioma siempre fijado.** En el banco de pruebas, «oladiago» pasa a «Hola, Diego.» y «oi, Diego» a «Oye, Diego.»; con ruido y pitidos no aparece «Diego».
  2. **Puntuación forzada sin prompt** en una sola pasada del decodificador (en lote) para la verificación acústica de 8.2.
- Si el worker está ocupado, el segmento nuevo **sustituye** al pendiente (solo se guarda el último).
- Salida → normalización → reglas de 8.2 → `Detection` de tipo `CALL` con `source: "voice"`.
- **Privacidad**: el texto **no** se muestra en la interfaz principal. Solo se ve «Voz detectada · sin frase clave» o «Frase clave: “oye diego”». El texto completo solo aparece en el panel `D`.

### 9.5 Lista de alucinaciones de Whisper (se ignoran)
Textos vacíos o que coinciden con: «subtítulos realizados por la comunidad de amara.org», «gracias por ver el video», «suscríbete», «música», «...» y cualquier texto de ≤ 2 caracteres. Se ampliará con lo que salga en las pruebas.

---

## 10. Señal 2: cámara (MediaPipe Hand Landmarker)

### 10.1 Configuración
- `@mediapipe/tasks-vision@1.2.2` (versión fijada, el `.mjs` y el `wasm` iguales), modelo `hand_landmarker.task` float16.
- `runningMode: "VIDEO"`, `numHands: 4`, `delegate: "GPU"` (si falla, CPU), umbrales de confianza por defecto 0.5.
- Bucle con `requestAnimationFrame` y `detectForVideo` **solo con fotogramas nuevos** (`video.currentTime`).
- La vista se voltea con CSS (`scaleX(-1)`); **la imagen que recibe el modelo nunca se voltea**.
- Se dibujan los puntos y las conexiones en un canvas superpuesto.

### 10.2 Medidas base (para cada mano detectada)
- `W = worldLandmarks` (metros, para ángulos y distancias). `L = landmarks` pasados a píxeles (`x·videoWidth`, `y·videoHeight`, para la verticalidad).
- `handSize = dist(W[0], W[9])`.
- `pipAngle(f)` = ángulo en la articulación PIP entre MCP–PIP–TIP (índices: índice 5-6-8, corazón 9-10-12, anular 13-14-16, meñique 17-18-20).
- **Dedo extendido**: `pipAngle ≥ fingers.extendedAngleDeg` (150) **y** `dist(W0,TIP) > dist(W0,PIP) · 1.1`.
- **Dedo doblado**: `pipAngle ≤ fingers.foldedAngleDeg` (120) **o** `dist(W0,TIP) < dist(W0,PIP)`.
- **Ángulo con la vertical** de un vector `v` (en píxeles): `angle = atan2(|v.x|, −v.y)` en grados; exige `v.y < 0` (apunta hacia arriba). 0° = perfectamente vertical.

### 10.3 Gesto de **tijera vertical** → modo privacidad
Se cumple en un fotograma si:
1. **índice y corazón extendidos**;
2. **anular y meñique doblados** (el pulgar no se evalúa porque es poco fiable);
3. **separación**: ángulo entre `W[8]−W[5]` y `W[12]−W[9]` ≥ `scissors.minSpreadDeg` (10°);
4. **vertical**: ángulo con la vertical de `L[9]−L[0]` ≤ `scissors.verticalEnterDeg` (30°) **y** de `mid(L8,L12) − mid(L5,L9)` ≤ 35°. Con **histéresis**: mientras se mantiene, se tolera hasta `scissors.verticalExitDeg` (40°).

**Defensas contra Midas** (detector de mantenimiento, Apéndice C.2):
- mantener **2000 ms** (`scissors.holdMs`), medido con tiempo (`performance.now()`) y no con fotogramas;
- **gracia** de 200 ms: un fotograma perdido no reinicia la cuenta;
- **retroalimentación anticipada**: un anillo que se llena sobre la mano en la vista y el texto «Mantén para activar privacidad…» en el panel. Si se baja la mano antes de tiempo, se cancela;
- tras el disparo: **hay que soltar** el gesto y luego hay **3000 ms de espera** (`scissors.cooldownMs`) antes de poder volver a disparar;
- la tijera tiene **prioridad** sobre la palma; son excluyentes por el estado del anular y el meñique.

**Efecto**: alterna el modo privacidad (11.1), con vibración única de confirmación y mensaje en el reloj durante 3 s.

### 10.4 Gesto de **palma abierta levantada** → llamada (`CALL`, `source: "gesture"`)
Se cumple en un fotograma si:
1. **los cuatro dedos extendidos** (índice, corazón, anular, meñique);
2. **pulgar abierto**: `dist(W[4], W[5]) / handSize ≥ palm.thumbOpenRatio` (0.35);
3. **vertical**: ángulo con la vertical de `L[9]−L[0]` ≤ `palm.verticalDeg` (35°);
4. **levantada**: `landmarks[0].y ≤ palm.maxWristY` (0.85; la muñeca no está pegada al borde inferior);
5. (opcional, **desactivado** por defecto: `palm.requireFacing = false`) la palma mira a la cámara, según el signo de la normal `(W5−W0) × (W17−W0)` y la mano. Si se activa, **calibrar el signo** con el panel `D`.

**Defensas**: mantener **1000 ms**, gracia de 200 ms, soltar y esperar **2000 ms** antes de la siguiente ocurrencia.

### 10.5 Varias manos
Se evalúa cada mano detectada y el gesto vale si **alguna** lo cumple. Los detectores de mantenimiento son **globales por gesto** (no por mano), porque el índice de mano puede cambiar entre fotogramas.

---

## 11. Modo privacidad y decisiones de «no actuar»

### 11.1 Modo privacidad (tijera 2 s)
| | Privacidad OFF (por defecto) | Privacidad ON |
|---|---|---|
| VAD + Whisper («Diego») | Activo | **Apagado** (no se procesa voz) |
| CLAP | Todas las clases elegidas | **Solo `SMOKE`** (las demás se descartan sin registrar) |
| Gesto palma (llamada) | Activo | **Omitido**: no avisa; el historial muestra «omitido · modo privacidad» |
| Gesto tijera | Activo | Activo (para salir) |
| Reloj | 🎤 «Escuchando» | 🔒 «Privacidad: solo alarma de humo» (permanente en la barra de estado del reloj) |

- Se puede **deshacer** repitiendo la tijera o pulsando el icono 🔒 del reloj.
- Al activar la privacidad, los eventos `CALL` de voz, `DOORBELL` y `KNOCK` activos **siguen** hasta «Visto» o caducidad; no se borran.

### 11.2 Cuándo el sistema decide **no** actuar
1. Confianza **baja** (salvo `SMOKE`, 8.1).
2. Clase **fondo** ganadora o energía bajo la puerta.
3. Tipo **desactivado** por Diego en preferencias, o filtrado por privacidad.
4. Tipo **suprimido** tras «No era» (10 s; 60 s para `SMOKE`).
5. Repetición demasiado rápida (< 2 s): se fusiona sin escalar.
6. Texto de Whisper en la lista de alucinaciones o segmento < 300 ms.

Todas estas decisiones se registran en el **log** (con motivo) para el panel `D` y la página de fallos.

### 11.3 Preferencias de Diego
Casillas en el panel derecho: «Timbre», «Llaman a la puerta», «Llamadas (voz)», «Llamadas (gesto)». **«Alarma de humo» aparece marcada y bloqueada**, con la nota «siempre activa por seguridad». Se guardan en `localStorage` dentro de `try/catch`.

---

## 12. Arquitectura software

### 12.1 Tecnologías (las vistas en clase)
| Pieza | Tecnología | Versión |
|---|---|---|
| Frontend | HTML + CSS + JavaScript, módulos ES, **sin bundler** | — |
| Servidor local | VS Code Live Server | — |
| Manos | `@mediapipe/tasks-vision` (Hand Landmarker) | 1.2.2 |
| Sonidos | Transformers.js + CLAP `Xenova/clap-htsat-unfused` | 4.3.2 |
| VAD | Transformers.js + Silero VAD | 4.3.2 |
| ASR | Transformers.js + `onnx-community/whisper-base` | 4.3.2 |
| Audio | Web Audio API (`AudioContext`, `AudioWorklet`, `OfflineAudioContext`) | — |
| Concurrencia | Web Workers (uno por modelo de Transformers.js) | — |

### 12.2 Estructura del repositorio
```
diego-ami/
├── index.html
├── README.md                  ← cómo ejecutar, requisitos, demo
├── css/
│   └── styles.css
├── assets/
│   └── logo-uc3m.png          ← logo oficial (lo aporta el equipo)
├── data/
│   └── prototypes.json        ← embeddings few-shot (sin audio)
├── docs/
│   ├── especificacion.md      ← este documento
│   └── fallos.md              ← página de fallos resueltos (Apéndice D)
└── js/
    ├── main.js                ← arranque, botón Iniciar, conexión de módulos
    ├── config.js              ← TODOS los umbrales (Apéndice A)
    ├── core/
    │   ├── bus.js             ← bus de eventos (EventTarget)
    │   ├── eventManager.js    ← ocurrencias, escalado, fusión, cola, estados
    │   ├── privacy.js         ← modo privacidad + preferencias
    │   └── logger.js          ← registro en memoria + exportar CSV
    ├── audio/
    │   ├── mic.js             ← getUserMedia, worklet, búfer circular, dBFS
    │   ├── recorder.worklet.js
    │   ├── resample.js        ← OfflineAudioContext + remuestreo en flujo a 16 kHz
    │   ├── soundDetector.js   ← bucle CLAP, prototipos, decisión y confianza
    │   └── voiceDetector.js   ← VAD, segmentación, envío a Whisper y frases clave
    ├── workers/
    │   ├── clap.worker.js
    │   ├── vad.worker.js
    │   └── asr.worker.js
    ├── vision/
    │   ├── hands.js           ← cámara, HandLandmarker, bucle y dibujo
    │   ├── gestures.js        ← funciones puras: isScissors, isOpenPalm, ángulos
    │   └── holdDetector.js    ← mantenimiento + gracia + soltar + espera
    ├── ui/
    │   ├── watch.js           ← reloj emulado: pantalla, vibración, botones
    │   ├── perception.js      ← panel «Lo que percibe el sistema»
    │   ├── history.js         ← historial de eventos
    │   ├── preferences.js     ← casillas de sonidos
    │   └── debug.js           ← panel D: medidores, simulación, calibración, CSV
    └── util/
        ├── geometry.js        ← dist, angleBetween, angleToVertical, cross
        └── text.js            ← normalize, levenshtein, matchKeyword
```

### 12.3 Flujo de datos
```
Micrófono ─▶ mic.js ─┬─▶ búfer 5 s ─▶ soundDetector ─▶ clap.worker ─┐
                     └─▶ 16 kHz ─▶ vad.worker ─▶ voiceDetector ─▶ asr.worker ─┤
Cámara ─▶ hands.js ─▶ gestures.js ─▶ holdDetector ─────────────────────────┤
                                                                           ▼
                         bus.js  ◀── «detection» / «privacy:toggle» ──────┘
                            │
                            ▼
                     eventManager.js ──▶ «event:update» ──▶ watch.js · history.js
                            │                              perception.js · debug.js
                            └──▶ logger.js (CSV)
```
**Regla de oro:** los detectores **no** conocen la interfaz ni los niveles; solo emiten `Detection` al bus. Solo `eventManager` decide niveles, y solo la interfaz pinta. Así cada persona trabaja en su parte en paralelo y los **botones de simulación** del panel `D` sustituyen a cualquier detector que aún no esté listo.

### 12.4 Arranque
1. Página cargada → interfaz visible con el estado «Pulsa Iniciar».
2. Botón **Iniciar** (los permisos de cámara, micrófono y `AudioContext` requieren un gesto del usuario) →
3. en paralelo: cámara + HandLandmarker · micrófono + worklet · los 3 workers cargan sus modelos (progreso en los indicadores de la cabecera, con `progress_callback`) · `prototypes.json`.
4. Cuando cada parte está lista, su indicador pasa a verde y empieza su bucle. **Cada señal funciona de forma independiente**: si Whisper tarda, los sonidos y los gestos ya funcionan.
5. Si WebGPU falla en un worker, se reintenta en un worker **nuevo** con `wasm` (comportamiento de Transformers.js 4.3.2 visto en el Tutorial 5).

### 12.5 Privacidad por diseño
- No se guarda audio ni vídeo. El búfer circular vive solo en memoria y se sobrescribe.
- `prototypes.json` contiene embeddings, no audio. Aun así, no se sube al repositorio público si contiene voces del equipo (solo sonidos).
- La interfaz principal no muestra transcripciones.
- Pie de página: «Todo se procesa en este navegador. Ningún audio ni imagen sale del dispositivo.»
- Indicadores visibles de cámara y micrófono activos.

---

## 13. Interfaz: diseño, layout y componentes

### 13.1 Restricciones
- **Una sola pantalla de portátil, sin scroll horizontal y sin scroll vertical en la vista principal.** Diseño objetivo: viewport ≥ **1280×720** CSS px (el F16 con escalado del 150 % da unos 1280×800). Debe verse bien también a 1920×1080.
- `html, body { height: 100%; overflow: hidden; }`, todos los hijos del grid con `min-width: 0` y textos con `overflow-wrap: anywhere`.
- Idioma de la interfaz: **español**. Tipografía: `system-ui, "Segoe UI", Roboto, Arial, sans-serif`.

### 13.2 Paleta (variables CSS en `:root`)
| Variable | Valor | Uso |
|---|---|---|
| `--uc3m-blue` | `#000E78` *(verificar en el Manual de Normas Gráficas de la UC3M)* | Cabecera, títulos, botones primarios |
| `--uc3m-blue-600` | `#1A2A8F` | Hover y bordes activos |
| `--uc3m-blue-050` | `#EEF1FA` | Fondos suaves de tarjetas |
| `--bg` | `#F4F6FA` | Fondo de la página |
| `--surface` | `#FFFFFF` | Tarjetas |
| `--text` | `#141A33` | Texto principal |
| `--muted` | `#5B6478` | Texto secundario |
| `--border` | `#DDE2EC` | Bordes |
| `--ok` | `#1E8E3E` | Indicadores «listo» |
| `--lvl-1` | `#0284C7` | AVISO |
| `--lvl-2` | `#D97706` | MODERADO |
| `--lvl-3` | `#DC2626` | ALARMA |
| `--low` | `#9AA3B5` | Confianza baja |

Contraste AA en todos los textos. El nivel nunca se comunica solo con color: siempre lleva texto («AVISO», «MODERADO», «ALARMA»).

### 13.3 Layout
```
┌──────────────────────────────────────────────────────────────────────────────┐
│ [logo UC3M] Avisos para Diego · Asistente ambiental accesible                │ 64 px
│             Hackathon Inteligencia Ambiental · MUIAA   ● Cámara ● Micro ● CLAP ● Voz │
│                                                        [ Iniciar ]           │
├────────────────────────────┬─────────────────────────┬───────────────────────┤
│ CÁMARA (sala)              │       RELOJ DE DIEGO     │ HISTORIAL             │
│ ┌────────────────────────┐ │      ╭───────────╮       │ 18:42 🔔 Timbre        │
│ │ vídeo + landmarks      │ │   )) │ 18:42  🎤 │ ((    │  MODERADO · alta ✓visto│
│ │ anillo de progreso     │ │   )) │    🔔     │ ((    │ 18:40 🗣️ Te llaman     │
│ │ etiqueta de gesto      │ │      │  Timbre   │       │  AVISO · media ⌛caducado│
│ └────────────────────────┘ │      │ MODERADO  │       │ …(últimos 8)          │
│ LO QUE PERCIBE EL SISTEMA  │      │Conf. alta │       ├───────────────────────┤
│ 🎚 Nivel micro ▮▮▮▮▯ -32 dB│      │[Visto][No era]    │ SONIDOS QUE QUIERO     │
│ 🔊 Sonido: timbre · alta   │      ╰───────────╯       │ ☑ Alarma de humo 🔒    │
│ 🗣 Voz: sin frase clave    │   Leyenda: ● Aviso 3 s   │ ☑ Timbre ☑ Puerta  │
│ ✋ Gesto: palma 0,6/1,0 s  │   ● Moderado 1,5 s ● Alarma 0,5 s │ ☑ Llamadas voz ☑ gesto│
├────────────────────────────┴─────────────────────────┴───────────────────────┤
│ 🔒 Todo se procesa en este navegador · FPS 30 · latencia aviso 420 ms · D = pruebas │ 28 px
└──────────────────────────────────────────────────────────────────────────────┘
```
- Grid principal: `grid-template-columns: minmax(0,1.35fr) minmax(0,1fr) minmax(0,0.95fr)`, `gap: 16px`, `padding: 16px`, filas `64px 1fr 28px`.
- **Columna izquierda**: el vídeo mantiene 4:3, con altura máxima de unos 55 % de la ventana (`max-height: calc(100vh - 64px - 28px - 32px - 190px)`). Debajo va la tarjeta «Lo que percibe el sistema», de unos 190 px.
- **Columna central**: el reloj centrado y escalado con `clamp()` (unos 300 px de pantalla a 1280×720 y unos 380 px a 1920×1080). Debajo, la leyenda de niveles.
- **Columna derecha**: historial (alto flexible, máximo 8 entradas visibles, **sin scroll**: se recortan las antiguas) y preferencias.
- **Logo**: `<img src="assets/logo-uc3m.png" alt="Universidad Carlos III de Madrid" height="40">` sobre la cabecera azul. Si la cabecera es azul, usar la versión en blanco o negativo del logo, o poner el logo sobre una placa blanca. Si la imagen falla (`onerror`), mostrar el texto «UC3M».

### 13.4 El reloj emulado (componente central)
- **Forma**: reloj inteligente genérico de diseño propio (no imitar ninguna marca): caja rectangular redondeada (radio ≈ 28 %) con correa superior e inferior, bisel oscuro `#1B1F2A` y pantalla negra `#05070F`.
- **Barra de estado** (arriba de la pantalla): hora `HH:MM`, 🎤 (escuchando) o 🔒 (privacidad), 📷 (cámara activa) e insignia «+N» si hay más eventos.
- **Pantalla en reposo**: hora grande + «Todo tranquilo» + contador «N avisos no atendidos» si los hay.
- **Pantalla con evento**: icono grande (≈ 64 px), título (≈ 26 px, negrita), línea de fuente («Sonido» / «Voz» / «Gesto» / «Voz + gesto»), píldora de nivel con su color, píldora de confianza («Confianza alta»), tiempo transcurrido («hace 4 s») y botones **«Visto»** (primario) y **«No era»** (secundario). Atajos de teclado: `Espacio` = Visto, `Esc` = No era.
- **Borde de la pantalla** del color del nivel, con un anillo que late en cada pulso.
- **Vibración**: clase `.buzz` aplicada `pulseMs` cada `periodMs` (sección 6), con keyframes `translateX(-3px ↔ 3px)` y arcos `((` `))` a los lados que aparecen durante el pulso.
- **Accesibilidad**: contenedor del mensaje con `role="status"` y `aria-live="assertive"` para ALARMA y `"polite"` para el resto.
- **Mensaje de privacidad**: al alternar, la pantalla muestra 3 s «🔒 Privacidad activada · Solo alarma de humo» o «🎤 Escucha reanudada», con un pulso único.

### 13.5 Panel «Lo que percibe el sistema» (estado perceptible para la demo)
Cuatro filas que se actualizan como máximo 4 veces por segundo:
1. **Micrófono**: barra de nivel dBFS con una marca en la puerta de energía.
2. **Sonido**: la última clase con su confianza, o «Silencio» / «Fondo».
3. **Voz**: «Escuchando…» / «Voz detectada · sin frase clave» / «Frase clave: oye diego · alta» / «Apagada (privacidad)».
4. **Gesto**: «Ninguno» / «Palma 0,6 / 1,0 s» / «Tijera 1,2 / 2,0 s» / «En espera 2 s».

---

## 14. Panel de pruebas (tecla `D`) y calibración

### 14.1 Panel
Cajón inferior superpuesto (unos 45 % de la altura, con scroll **interno** permitido), que se abre y cierra con `D`. Cuatro pestañas:
1. **Medidores**: probabilidades de CLAP por clase y fondo (barras, con línea del umbral de confianza media; ⚠ si el k-NN queda por debajo de su umbral), pico en dBFS y puerta efectiva con un deslizador del mínimo, probabilidad del VAD, último texto de Whisper con su decisión y puntuaciones acústicas (lp «diego», p(sin voz), mejor frase), medidas de gestos en vivo (ángulos PIP por dedo, ángulo con la vertical, separación, pulgar), FPS de la cámara y tiempo por inferencia de cada modelo.
2. **Simular**: botones `SMOKE`, `DOORBELL`, `KNOCK`, `CALL voz`, `CALL gesto`, `Tijera` y un selector de confianza. Emiten `Detection` al bus exactamente igual que los detectores reales.
3. **Calibración few-shot**: selector de clase (incluidos los fondos) · botón «● Grabar ejemplo (4 s)» · tabla por clase (grabaciones, ventanas, umbral k-NN, acierto en validación cruzada) · «Validación cruzada» con matriz de confusión · «Guardar JSON» / «Cargar JSON» · tabla de evaluación (clase real frente a predicha) con «Grabar y evaluar (4 s)».
4. **Registro**: tabla con `t, fuente, tipo, score, confianza, decisión, motivo, nivel, latencia_ms` y botón «Exportar CSV».
- Casilla «Sonido de vibración (solo con auriculares)», desmarcada por defecto.

### 14.2 Grabación de ejemplos (hacerla en la sala real con el micrófono de la demo)
Cada grabación dura **4 s** y se trocea en ventanas de 2 s cada 0,25 s, como las ve el bucle en vivo. De un sonido objetivo se guardan hasta 6 ventanas que contienen su parte fuerte; de un fondo, 4. Si en la sesión ya se grabó algún fondo (salvo silencio), cada grabación objetivo añade 4 copias **mezcladas con ese fondo** a 10 y 3 dB de SNR. Por eso **los fondos se graban primero**. El audio solo se usa en memoria; se guardan los embeddings.

| Orden | Clase | Grabaciones | Cómo |
|---|---|---|---|
| 1 | `bg_silence` | 3 | Sala en silencio |
| 2 | `bg_speech` | 4 | Conversación normal, incluido «Diego» dicho en frases (¡que no se confunda con un sonido!) |
| 3 | `bg_tv_music` | 3 | TV o música de fondo |
| 4 | `bg_kitchen` | 3 | Ruidos domésticos: cubiertos, puerta, pasos, teclado |
| 5 | `DOORBELL` | 5 | Al menos 2 timbres distintos (ding-dong y zumbador), a varias distancias |
| 6 | `KNOCK` | 5 | Golpes en la puerta (toc, toc, toc) con los nudillos, fuertes y suaves |
| 7 | `SMOKE` | 5 | Pitidos de alarma de humo desde el móvil (Freesound / ESC-50) a 1 m y a 3 m, con volumen medio y alto |

### 14.3 Calibración
1. Pulsar **«Validación cruzada»**: cada grabación se clasifica con un modelo entrenado sin ella. Objetivo: **≥ 90 %** por clase (100 % en `SMOKE`). La matriz de confusión dice con qué se confunde cada clase; la solución es **grabar más ejemplos variados** de las dos clases que se confunden, no tocar números.
2. Comprobar en la sala con «Grabar y evaluar (4 s)»: 10 pruebas nuevas por clase y un par de minutos de fondo natural sin falsas alarmas.
3. Solo si hace falta, ajustar `CONFIG.clap.fewShot` (`pLow`/`pMedium`/`pHigh`) y anotarlo en `docs/fallos.md`.
4. La puerta es adaptativa; el deslizador solo fija su mínimo. Los ángulos de los gestos se calibran como antes (10 tijeras y 10 palmas de 3 personas distintas).

---

## 15. Plan de implementación paso a paso (8-dic)

> **Estrategia.** Primero se fijan las **interfaces** (bus + `Detection` + simulación); después, tres líneas en paralelo; después, integración, calibración y vídeo. Cada paso tiene un **criterio de hecho** verificable.

### Paso 0 · Todos juntos (30 min): esqueleto común
| # | Tarea | Hecho cuando… |
|---|---|---|
| 0.1 | Crear el repositorio con la estructura de 12.2, `README.md` y Live Server | `index.html` abre en `localhost` |
| 0.2 | `config.js` completo (Apéndice A) | Se importa sin errores |
| 0.3 | `bus.js` + tipos de `Detection` y `EventState` (Apéndice B) | `bus.emit/on` funcionan en consola |
| 0.4 | `index.html` con el layout de 13.3 (cajas vacías) + `styles.css` base y paleta | Se ve el layout a 1280×720 sin scroll |
| 0.5 | Botones de simulación mínimos (aunque sean feos) | Emiten `Detection` al bus |

### Línea A · Percepción de audio (Javier)
| # | Tarea | Hecho cuando… |
|---|---|---|
| A1 | `mic.js` + `recorder.worklet.js`: captura, búfer circular de 5 s, dBFS | El medidor se mueve al hablar |
| A2 | `clap.worker.js`: carga CLAP (WebGPU fp16 → WASM q8 de respaldo), `audio()` y `text()` normalizados | Devuelve un embedding de 512 en < 300 ms |
| A3 | `soundDetector.js`: bucle de 1 s, puerta de energía, similitud con prototipos, confianza (8.1), filtro de privacidad y preferencias, `Detection` | Con prototipos de prueba emite `DOORBELL` al reproducir un timbre |
| A4 | Pestaña de calibración en `debug.js` (con Alvaro): grabar ejemplos, prototipos y guardar/cargar JSON | `prototypes.json` guardado con todas las clases |
| A5 | `vad.worker.js` + segmentación con histéresis en `voiceDetector.js` | La consola muestra «segmento 1,2 s» al hablar |
| A6 | `asr.worker.js` (whisper-base) + `text.js` (normalize, levenshtein, matchKeyword) + alucinaciones | «Oye Diego» → `CALL` voz alta; «hola qué tal» → nada |

### Línea B · Interacción (Daniel)
| # | Tarea | Hecho cuando… |
|---|---|---|
| B1 | `watch.js`: reloj en SVG/CSS, pantalla de reposo y de evento, barra de estado | Se ve a 1280×720 y a 1920×1080 |
| B2 | Vibración: patrones de la sección 6, `.buzz`, arcos, `prefers-reduced-motion` | Los 3 niveles se distinguen a simple vista |
| B3 | `eventManager.js`: ocurrencias, escalado, fusión, cola, Visto/No era, caducidad, supresión (Apéndice C.1) | Con los botones de simulación se reproducen E2–E7, E11 y E12 |
| B4 | `privacy.js` + `preferences.js` (humo bloqueado, `localStorage` con try/catch) | E8 y E9 se reproducen con simulación |
| B5 | `history.js` + `perception.js` + pie con FPS y latencia | Se ven los últimos 8 eventos con su estado |
| B6 | Pulido visual: logo, paleta, tipografía, contraste AA, `aria-live` | Revisión cruzada sin scroll a 1280×720 |

### Línea C · Visión, pruebas y registro (Alvaro)
| # | Tarea | Hecho cuando… |
|---|---|---|
| C1 | `hands.js`: cámara, HandLandmarker (GPU → CPU), bucle y dibujo con vista en espejo | 2 manos dibujadas a más de 20 FPS |
| C2 | `geometry.js` + `gestures.js`: medidas de 10.2, `isScissorsVertical`, `isOpenPalmRaised` | Los medidores del panel `D` muestran los ángulos en vivo |
| C3 | `holdDetector.js` (Apéndice C.2) + anillo de progreso sobre la mano | Tijera 2 s → `privacy:toggle`; bajarla a 1 s cancela |
| C4 | Palma 1 s → `Detection` `CALL` gesto con confianza (8.3) | E7 se reproduce con voz simulada + palma real |
| C5 | `logger.js` + pestaña Registro + exportar CSV + pestaña Medidores | El CSV se abre bien en una hoja de cálculo |
| C6 | Preparar el protocolo de pruebas (sección 16) y la plantilla `docs/fallos.md` | Tablas listas para rellenar |

### Paso I · Integración (todos, unos 60 min)
| # | Tarea | Hecho cuando… |
|---|---|---|
| I1 | Conectar los detectores reales al bus en `main.js`; botón Iniciar con carga en paralelo e indicadores | Los 4 indicadores en verde |
| I2 | Recorrer **E1–E12** con señales reales | Todos se comportan como en 4.2 |
| I3 | Comprobar que el sistema no se escucha a sí mismo (sin audio de interfaz) y que no hay fugas de memoria (`numTensors` / memoria estable 5 min) | OK |

### Paso K · Calibración (todos, unos 45 min)
Ejemplos few-shot (14.2) → umbrales (14.3) → ángulos de los gestos con 3 personas → `config.js` actualizado → guardar `prototypes.json`.

### Paso V · Vídeo del checkpoint (30 min)
Guion en 17.1. Grabar en la sala, con la cámara y el micrófono reales.

### Definición de hecho global (fin del 8-dic)
- [ ] E1–E12 funcionan en directo con señales reales.
- [ ] Sin scroll a 1280×720. Logo y paleta aplicados.
- [ ] Sin red tras la primera carga (comprobar desconectando el Wi-Fi: modelos en caché).
- [ ] Latencia sonido → vibración con mediana < 1,5 s. Gesto: 1 s o 2 s de mantenimiento + menos de 150 ms.
- [ ] CSV exportado de una sesión de prueba de 5 min.
- [ ] Vídeo del checkpoint subido a Aula Global.

---

## 16. Protocolo de pruebas y métricas

**Sin simular la discapacidad**: no se prueba con tapones ni con los ojos vendados. Se mide el comportamiento con datos y con otras personas.

### 16.1 Métricas
| Métrica | Cómo se mide | Objetivo inicial |
|---|---|---|
| Aciertos por clase de sonido | 10 clips nuevos por clase, a 1 m y a 3 m | ≥ 8/10 (humo: 10/10) |
| Falsos positivos de sonido | 5 min de actividad natural (conversación + TV + cocina) | ≤ 1 aviso con confianza ≥ media |
| Frase clave | 10 «Oye Diego» + 10 «Diego» de 3 voces distintas | ≥ 8/10 |
| Falsas llamadas por voz | 5 min de conversación en la que «Diego» **no** aparece | 0 |
| Gestos (aciertos) | 10 tijeras y 10 palmas de 3 personas | ≥ 8/10 |
| Activaciones involuntarias de gestos | 2 min de comportamiento natural (hablar gesticulando, beber, móvil, hacer una «V» rápida para una foto) | 0 tijeras; ≤ 1 palma |
| Latencia | Desde el fin del estímulo hasta el primer pulso (CSV) | Mediana < 1,5 s; p95 < 2,5 s |
| Escalado y fusión | Escenarios E3, E6 y E7, 5 veces cada uno | 5/5 |

### 16.2 Matriz de condiciones
Distancia (1 m / 3 m) × volumen (medio / alto) × fondo (silencio / TV) para el sonido. Luz (normal / tenue) × distancia a la cámara (1,5 m / 3 m) × mano (izquierda / derecha) para los gestos. Dos personas en escena.

### 16.3 Prueba cruzada (feria y antes)
Una persona de otro equipo usa el prototipo **sin explicación previa** durante 4 min. Anotar qué entendió mal el sistema y qué no entendió la persona. Lo encontrado va a `docs/fallos.md`.

### 16.4 Comprobación de que la respuesta llega a la persona del perfil
Con el reloj emulado se comprueba con tres criterios, que se documentan en la entrega:
1. el aviso es perceptible **sin mirar la pantalla del portátil**: solo mirando el reloj y con el patrón de vibración distinguible por nivel (prueba: un observador identifica el nivel solo por el ritmo, 10/10);
2. el mensaje cumple las pautas del perfil (palabra + icono + confianza, sin textos largos, < 3 Hz);
3. la latencia medida.

---

## 17. Entregables

### 17.1 Checkpoint, mié 9-dic (vídeo de 1 min en Aula Global, 0,25 puntos)
| Seg. | Contenido |
|---|---|
| 0–8 | «Atendemos a Diego, una persona sorda, para que sepa cuándo suena una alarma, el timbre o los golpes en la puerta, o cuándo alguien le llama, aunque esté de espaldas.» |
| 8–20 | Timbre real → el reloj vibra en MODERADO; segundo timbre → ALARMA |
| 20–32 | «Oye Diego» + palma levantada → fusión «voz + gesto», confianza alta |
| 32–44 | Tijera 2 s (se ve el anillo) → privacidad; se dice «Diego» y no avisa; suena la alarma de humo y **sí** avisa |
| 44–55 | «No era» en un falso aviso; el panel de percepción muestra la confianza |
| 55–60 | «Todo en el navegador: CLAP, Whisper y MediaPipe; nada sale del dispositivo.» |

### 17.2 Feria, lun 14-dic (1 punto)
- **Funciona en directo con dos señales**, se adecúa al perfil y responde por un canal que Diego percibe.
- Guion de demo de unos 2 min (los mismos bloques que el vídeo) + invitar a la persona visitante a probar la palma y la tijera.
- Plan B: si la sala es ruidosa, subir `gateDbfs` y usar los prototipos de `bg_*` grabados **en la feria** (llevar el panel `D` listo para grabar 5 fondos en 2 min).
- Cada persona prueba al menos 2 prototipos de otros equipos y entrega un fallo y una sugerencia de cada uno.

### 17.3 Entrega, mar 15-dic (0,75 puntos)
- **Repositorio** con `README.md`: requisitos, cómo ejecutar, versiones, estructura, limitaciones (3.3) y créditos de modelos y licencias.
- **Vídeo de 1 min** actualizado.
- **`docs/fallos.md`** (Apéndice D): fallos señalados en la prueba cruzada, el checkpoint y la feria, y cómo se resolvieron + la comprobación de 16.4 con sus datos.

---

## 18. Riesgos y mitigaciones
| Riesgo | Impacto | Mitigación |
|---|---|---|
| CLAP confunde los golpes en la puerta con otros golpes de la casa (cajones, pasos, platos) | Aviso de tipo equivocado | Few-shot con ejemplos reales de la sala, `m ≥ 0.03`, persistencia ≥ 2 ventanas. Mostrar la confianza |
| Whisper inventa texto con ruido | Falsa llamada | VAD con histéresis, segmento mínimo de 300 ms, lista de alucinaciones, «diego» como palabra completa |
| La TV dice «Diego» | Falsa llamada | Confianza «media» solo con «Diego» sin «hey/oye»; «No era» suprime 10 s; limitación documentada |
| Carga de 3 modelos + MediaPipe | Latencia o tirones | Workers separados, puerta de energía (CLAP solo con sonido), Whisper solo con voz, descartar si `busy` |
| Primera carga lenta en la feria | Demo bloqueada | Abrir la app 10 min antes (caché). Comprobar en modo avión |
| Gesto «V» al hacerse una foto | Privacidad activada sin querer | Mantener 2 s + vertical + separación + anillo visible para cancelar + confirmación en el reloj |
| El sistema se oye a sí mismo | Bucle de avisos | Interfaz sin audio por defecto |
| Cambio de sala o micrófono el día 14 | Umbrales descalibrados | Recalibrar los fondos en la feria (17.2) |
| WebGPU falla en algún modelo | Modelo sin cargar | Respaldo automático a WASM con un worker nuevo |

---

## 19. Preparación de la demo: preguntas por rol
| Rol | Pregunta probable | Respuesta preparada (resumen) |
|---|---|---|
| **Percepción** (Javier) | ¿Qué entra al modelo y qué sale? | CLAP: 2 s de audio mono a 48 kHz → embedding de 512 → coseno con prototipos few-shot (clases + fondos) → clase + confianza. Whisper: segmento de voz a 16 kHz del VAD → texto → búsqueda de frase clave. MediaPipe: fotograma → 21 puntos por mano → reglas de ángulos → gesto |
| **Interacción** (Daniel) | ¿Cómo sabe Diego qué ha entendido el sistema? | El reloj dice qué (icono + palabra), por qué canal (sonido / voz / gesto), con qué confianza y con qué urgencia (patrón de vibración + color + texto). El estado 🎤/🔒 está siempre visible. Visto y No era cierran el ciclo |
| **Pruebas** (Alvaro) | ¿Cuándo se equivoca y qué pasa entonces? | Golpes en la puerta frente a otros golpes de la casa, la TV diciendo «Diego» y la «V» de una foto. Defensas: umbral + persistencia + margen, frase con «hey/oye», mantenimiento de 2 s con anillo, «No era» con supresión. Métricas de la sección 16 con sus resultados |
| Cualquiera | ¿Por qué la alarma de humo no se puede desactivar? | Para una persona sorda, perder una alarma de incendio es el peor fallo posible. Por eso tiene umbral más bajo, no caduca y no le afecta la privacidad |
| Cualquiera | ¿Dónde está la fusión? | La llamada a Diego: voz y palma en menos de 3 s dan confianza alta y entran en MODERADO |
| Cualquiera | ¿Cuándo decide no actuar? | Sección 11.2 |

---

## Apéndice A · `config.js` completo (valores de partida)

> Son los valores **de partida del 8-dic**. Los vigentes, con el motivo de cada cambio, están en `js/config.js` (fuente de verdad) y en `docs/fallos.md`.

```js
// js/config.js · Todos los umbrales del sistema. Cambiar aquí, nunca en el código.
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
    mergeGapMs: 2000,
    endAfterMissedWindows: 2,
    persistenceWindowsForUpgrade: 2,
  },
  clap: {
    modelId: "Xenova/clap-htsat-unfused",
    sampleRate: 48000,
    windowMs: 2000,
    hopMs: 1000,
    gateDbfs: -45,                       // calibrar
    theta: { SMOKE: 0.75, DOORBELL: 0.75, KNOCK: 0.75 }, // calibrar
    lowBand: 0.05, minMargin: 0.03, highDelta: 0.07, highMargin: 0.06,
    zeroShot: { theta: 0.25, template: "This is a sound of {}." },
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
    prerollMs: 200, minSpeechMs: 300, maxSegmentMs: 4000,
  },
  asr: {
    modelId: "onnx-community/whisper-base",
    dtype: { encoder_model: "fp32", decoder_model_merged: "q4" },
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
```

---

## Apéndice B · Contratos de datos y bus de eventos

```js
// Detection: lo único que emiten los detectores
/** @typedef {{
 *   id: string,                // uuid corto
 *   t: number,                 // performance.now() del FIN del estímulo analizado
 *   source: "sound"|"voice"|"gesture"|"sim",
 *   type: "SMOKE"|"DOORBELL"|"KNOCK"|"CALL",
 *   confidence: "baja"|"media"|"alta",
 *   score: number,             // s1 (CLAP), 1/0.66/0.33 (voz), progreso (gesto)
 *   meta?: object              // {margin, windows, text, hand, angles…} solo para log/debug
 * }} Detection */

// EventState: lo que mantiene eventManager y pinta la interfaz
/** @typedef {{
 *   id: string, type: string,
 *   source: "sound"|"voice"|"gesture"|"voice+gesture",
 *   level: 1|2|3, confidence: "baja"|"media"|"alta",
 *   status: "activo"|"visto"|"descartado"|"caducado",
 *   createdAt: number, lastOccurrenceAt: number, lastOccurrenceStart: number,
 *   occurrences: number, fused: boolean, text: string, icon: string
 * }} EventState */
```

| Evento del bus | Emisor | Payload | Oyentes |
|---|---|---|---|
| `detection` | soundDetector, voiceDetector, hands, debug(sim) | `Detection` | eventManager, perception, logger |
| `decision` | eventManager | `{detection, action:"new"\|"escalate"\|"merge"\|"fuse"\|"ignore", reason}` | logger, debug |
| `event:update` | eventManager | `{shown: EventState\|null, active: EventState[], missed: number}` | watch, history |
| `privacy:toggle` | hands (tijera), watch (icono 🔒), debug | `{}` | privacy |
| `privacy:changed` | privacy | `{on: boolean}` | soundDetector, voiceDetector, watch, perception |
| `prefs:changed` | preferences | `{DOORBELL:bool, KNOCK:bool, CALL_voice:bool, CALL_gesture:bool}` | soundDetector, voiceDetector, hands |
| `user:ack` / `user:dismiss` | watch (botones, Espacio, Esc) | `{eventId}` | eventManager, logger |
| `gesture:progress` | hands | `{gesture:"scissors"\|"palm", progress:0..1, state}` | perception, hands (anillo) |
| `perception:audio` | mic, soundDetector, voiceDetector | `{dbfs, lastSound, voiceState}` | perception, debug |
| `model:status` | workers vía detectores | `{model, status:"loading"\|"ready"\|"error", progress, device}` | cabecera |

---

## Apéndice C · Pseudocódigo de los módulos críticos

### C.1 `eventManager.js`
```js
const RANK = { baja: 0, media: 1, alta: 2 };
const active = new Map();            // type -> EventState (solo activos)
const suppressedUntil = {};          // type -> t
const callSources = { voice: -Infinity, gesture: -Infinity };   // último instante por fuente

bus.on("detection", (d) => {
  const cfg = CONFIG.eventTypes[d.type];
  if (now() < (suppressedUntil[d.type] ?? 0)) return decide(d, "ignore", "suprimido");

  // 1) Confianza baja: no actúa (salvo SMOKE con persistencia, que lo resuelve soundDetector
  //    emitiendo una Detection con meta.lowSmoke=true y windows>=2)
  if (d.confidence === "baja" && !(d.type === "SMOKE" && d.meta?.lowSmoke)) {
    return decide(d, "ignore", "confianza baja");
  }

  let ev = active.get(d.type);

  // 2) Fusión de CALL
  if (d.type === "CALL") {
    const other = d.source === "voice" ? "gesture" : "voice";
    const fusing = ev && !ev.fused && ev.source === other &&
                   d.t - callSources[other] <= CONFIG.fusion.windowMs;
    callSources[d.source] = d.t;
    if (fusing) {
      Object.assign(ev, { fused: true, source: "voice+gesture", confidence: "alta",
                          level: Math.max(ev.level, CONFIG.fusion.minLevel),
                          lastOccurrenceAt: d.t });
      return publish(decide(d, "fuse"));
    }
  }

  // 3) Nuevo evento
  if (!ev) {
    const level = d.type === "SMOKE" && d.meta?.lowSmoke ? CONFIG.smoke.lowConfLevel : cfg.initialLevel;
    ev = createEvent(d, level);
    active.set(d.type, ev);
    return publish(decide(d, "new"));
  }

  // 4) Misma ocurrencia o repetición
  const sinceStart = d.t - ev.lastOccurrenceStart;
  const sinceEnd   = d.t - ev.lastOccurrenceAt;
  if (d.meta?.sameOccurrence || sinceStart < CONFIG.escalation.minRepeatGapMs) {
    ev.lastOccurrenceAt = d.t;                       // merge, no escala
    ev.confidence = maxConf(ev.confidence, d.confidence);
    return publish(decide(d, "merge"));
  }
  if (sinceEnd <= CONFIG.escalation.windowMs) {
    ev.level = Math.min(ev.level + 1, cfg.maxLevel);
    ev.occurrences++; ev.lastOccurrenceStart = ev.lastOccurrenceAt = d.t;
    ev.confidence = d.confidence;
    return publish(decide(d, "escalate"));
  }
});

// Tick cada 500 ms: caducidad + reaparición de SMOKE tras su silencio
setInterval(() => {
  for (const ev of active.values()) {
    const cfg = CONFIG.eventTypes[ev.type];
    if (cfg.expires && now() - ev.lastOccurrenceAt > CONFIG.expiry.noOccurrenceMs) {
      ev.status = "caducado"; active.delete(ev.type); missedCount++; publish();
    }
  }
}, 500);

bus.on("user:ack", ({ eventId }) => {
  const ev = findActive(eventId); if (!ev) return;
  ev.status = "visto"; active.delete(ev.type);
  if (ev.type === "SMOKE") suppressedUntil.SMOKE = now() + CONFIG.smoke.ackSilenceMs;
  publish();
});
bus.on("user:dismiss", ({ eventId }) => {
  const ev = findActive(eventId); if (!ev) return;
  ev.status = "descartado"; active.delete(ev.type);
  suppressedUntil[ev.type] = now() + (ev.type === "SMOKE"
      ? CONFIG.suppress.smokeAfterDismissMs : CONFIG.suppress.afterDismissMs);
  logger.falsePositive(ev); publish();
});

// publish(): elige el evento mostrado = mayor level, y si empatan el más reciente;
// emite "event:update" con {shown, active, missed}
```
> **Nota:** la agrupación de ventanas de CLAP en ocurrencias se hace en `soundDetector`. Marca `meta.sameOccurrence = true` en las ventanas que continúan una ocurrencia abierta (separación ≤ `sound.mergeGapMs`) y emite la primera ventana de cada ocurrencia nueva sin esa marca. Así `eventManager` solo escala con ocurrencias nuevas.

### C.2 `holdDetector.js`
```js
export class HoldDetector {
  constructor({ holdMs, graceMs, cooldownMs, requireRelease }) {
    Object.assign(this, { holdMs, graceMs, cooldownMs, requireRelease });
    this.state = "IDLE"; this.start = 0; this.lastSeen = 0; this.cooldownUntil = 0;
  }
  /** @returns {{progress:number, fired:boolean, state:string}} */
  update(active, t) {
    if (this.state === "COOLDOWN") {
      if (t >= this.cooldownUntil) this.state = "IDLE";
      else return { progress: 0, fired: false, state: this.state };
    }
    if (this.state === "WAIT_RELEASE") {
      if (!active && t - this.lastSeen > this.graceMs) {
        this.state = "COOLDOWN"; this.cooldownUntil = t + this.cooldownMs;
      }
      if (active) this.lastSeen = t;
      return { progress: 1, fired: false, state: this.state };
    }
    if (active) {
      if (this.state === "IDLE") { this.state = "HOLDING"; this.start = t; }
      this.lastSeen = t;
      const progress = Math.min(1, (t - this.start) / this.holdMs);
      if (progress >= 1) {
        this.state = this.requireRelease ? "WAIT_RELEASE" : "COOLDOWN";
        this.cooldownUntil = t + this.cooldownMs;
        return { progress: 1, fired: true, state: this.state };
      }
      return { progress, fired: false, state: this.state };
    }
    if (this.state === "HOLDING" && t - this.lastSeen <= this.graceMs) {
      return { progress: (this.lastSeen - this.start) / this.holdMs, fired: false, state: this.state };
    }
    this.state = "IDLE";
    return { progress: 0, fired: false, state: this.state };
  }
}
```

### C.3 `gestures.js` (funciones puras)
```js
const F = { index: [5,6,8], middle: [9,10,12], ring: [13,14,16], pinky: [17,18,20] };

export function fingerState(W, [mcp, pip, tip], cfg) {
  const ang = angleBetween(W[mcp], W[pip], W[tip]);
  const dTip = dist(W[0], W[tip]), dPip = dist(W[0], W[pip]);
  if (ang >= cfg.extendedAngleDeg && dTip > dPip * cfg.tipPipRatio) return { s: "ext", ang };
  if (ang <= cfg.foldedAngleDeg || dTip < dPip) return { s: "fold", ang };
  return { s: "mid", ang };
}

export function isScissorsVertical(W, Lpx, wasActive, C) {
  const fs = (k) => fingerState(W, F[k], C.fingers).s;
  if (fs("index") !== "ext" || fs("middle") !== "ext") return false;
  if (fs("ring") !== "fold" || fs("pinky") !== "fold") return false;
  const spread = angleBetweenVectors(sub(W[8], W[5]), sub(W[12], W[9]));
  if (spread < C.scissors.minSpreadDeg) return false;
  const limit = wasActive ? C.scissors.verticalExitDeg : C.scissors.verticalEnterDeg;   // histéresis
  const handUp = angleToVertical(sub(Lpx[9], Lpx[0]));
  const fingersUp = angleToVertical(sub(mid(Lpx[8], Lpx[12]), mid(Lpx[5], Lpx[9])));
  return handUp <= limit && fingersUp <= C.scissors.fingersVerticalDeg;
}

export function isOpenPalmRaised(W, Lnorm, Lpx, C) {
  const all = ["index","middle","ring","pinky"].every(k => fingerState(W, F[k], C.fingers).s === "ext");
  if (!all) return false;
  const handSize = dist(W[0], W[9]);
  if (dist(W[4], W[5]) / handSize < C.palm.thumbOpenRatio) return false;
  if (angleToVertical(sub(Lpx[9], Lpx[0])) > C.palm.verticalDeg) return false;
  if (Lnorm[0].y > C.palm.maxWristY) return false;
  return true;   // requireFacing opcional (desactivado)
}

// angleToVertical(v): v en píxeles; Infinity si apunta hacia abajo
export const angleToVertical = (v) => v.y >= 0 ? Infinity
  : Math.atan2(Math.abs(v.x), -v.y) * 180 / Math.PI;
```

### C.4 Frase clave (`text.js`)
```js
export const normalize = (s) => s.toLowerCase().normalize("NFD")
  .replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9ñ\s]/g, " ").replace(/\s+/g, " ").trim();

export function matchKeyword(raw, C) {
  const t = normalize(raw);
  if (t.length <= 2 || C.asr.hallucinations.some(h => t.includes(h))) return null;
  if (C.asr.highRegex.test(t))   return { confidence: "alta",  match: t.match(C.asr.highRegex)[0] };
  if (C.asr.mediumRegex.test(t)) return { confidence: "media", match: "diego" };
  const near = t.split(" ").find(w => w.length >= 4 && levenshtein(w, "diego") <= C.asr.fuzzyMaxDistance);
  return near ? { confidence: "baja", match: near } : null;
}
```

### C.5 Confianza de una ventana de CLAP (`soundDetector.js`)
```js
function windowDecision(sims, C) {          // sims: [{cls, s}] ordenado desc, incluye bg_*
  const [top, second] = sims;
  if (top.cls.startsWith("bg_")) return null;
  const th = C.clap.theta[top.cls], m = top.s - second.s;
  if (top.s < th - C.clap.lowBand) return null;
  if (top.s < th || m < C.clap.minMargin) return { cls: top.cls, conf: "baja", s: top.s, m };
  if (top.s >= th + C.clap.highDelta && m >= C.clap.highMargin) return { cls: top.cls, conf: "alta", s: top.s, m };
  return { cls: top.cls, conf: "media", s: top.s, m };
}
// Ocurrencia: conf = max(ventanas); +1 escalón si >= 2 ventanas consecutivas >= media (tope alta).
// SMOKE: si >= 2 ventanas consecutivas "baja" → emitir con meta.lowSmoke = true.
```

---

## Apéndice D · Plantilla de `docs/fallos.md`

```markdown
# Fallos señalados y cómo se resolvieron

| # | Origen (prueba cruzada / checkpoint / feria) | Fallo observado | Causa | Solución aplicada | Verificación (antes → después) |
|---|---|---|---|---|---|
| 1 | Prueba cruzada 3-dic | … | … | … | … |

## Calibración final
| Parámetro | Valor | Cómo se eligió |
|---|---|---|
| θ SMOKE | … | 100 % positivos ≥ θ; fondo … % |

## Comprobación de que la respuesta llega a Diego
- Perceptible sin mirar el portátil: …
- Nivel identificable por el ritmo de vibración: …/10
- Latencia sonido → vibración: mediana … ms, p95 … ms
- Pautas del perfil 1 cumplidas: palabra + icono + confianza ✔ · < 3 Hz ✔ · filtro de sonidos ✔
```
