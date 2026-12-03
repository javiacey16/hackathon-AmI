# Avisos para personas sordas: la casa escucha y mira por ti

Asistente ambiental para una **persona sorda o con hipoacusia** en casa. Cada habitación tiene una
*estación* (portátil, tablet o móvil viejo con micrófono y cámara) que:

1. **Escucha** sonidos de casa con CLAP (Tutorial 5): alarma de humo, timbre, microondas, bebé…
   La persona puede **añadir un sonido nuevo** grabando 3 ejemplos de *su* aparato (few-shot).
2. **Mira** si alguien **levanta la mano derecha** para llamarla, con MediaPipe Pose (sesión de deixis / Lab 2).
3. **Avisa al reloj**: vibración con un patrón distinto por tipo + icono, una palabra, la habitación y la confianza.

Todo corre en el navegador. **Ni el audio ni el vídeo salen de la estación**: por el bus solo viajan etiquetas
(«Timbre», «Cocina», 0,86). Los ejemplos grabados se guardan como embeddings, nunca como audio.

## Arrancar

```powershell
python server.py
```

| Qué | Dónde |
|---|---|
| Estación de habitación | http://localhost:8000/ (o `?sala=Cocina` para nombrarla) |
| Reloj en el mismo PC | http://localhost:8000/reloj.html |
| Reloj en el móvil (misma wifi) | `http://<IP-del-PC>:8000/reloj.html` (la IP la imprime `server.py`) |

- Usad **Chrome** de escritorio para la estación. La primera vez descarga CLAP (≈160 MB) y Pose (≈6 MB); luego quedan en caché.
- En el reloj, pulsad **«Activar vibración y notificaciones»** (el navegador exige un toque antes de vibrar).
- Notificaciones en el móvil por `http://IP`: el navegador solo las permite en páginas seguras. En el Chrome del móvil,
  `chrome://flags` → *Insecure origins treated as secure* → añadir `http://<IP-del-PC>:8000`. Con eso, las notificaciones
  de Android **se reenvían solas al smartwatch emparejado** (Wear OS / Galaxy Watch). Sin el flag, el móvil vibra igual.
- Sin `server.py` (p. ej. Live Server) también funciona, pero solo entre pestañas del mismo navegador (BroadcastChannel).
- Plan B de la demo: botones «Simular timbre» y «Simular llamada» en la estación.

## Arquitectura

```
Estación (una por habitación)                                   Reloj / móvil
 Micro ─► búfer 5 s ─► cada 1 s, últimos 3 s ─► puerta dBFS ─┐
                                                             ├─► CLAP (worker) ─► zero-shot + few-shot ─► histéresis ─┐
 Cámara ─► MediaPipe Pose (~10 fps) ─► muñeca dcha. > nariz ≥ 1 s ─────────────────────────────────────────────────────┤
                                                                                                                       ▼
                                                     bus.js: BroadcastChannel + relé SSE (server.py) ─► vibración + texto
                                                     ◄──────────── «Visto» / «No era eso» ◄──────────────────────────
```

| Fichero | Qué hace |
|---|---|
| `index.html`, `estacion.js` | Estación: captura, modelos, decisión, gestión de sonidos, registro |
| `clap-worker.js`, `recorder.worklet.js` | Del Tutorial 5, sin cambios |
| `reloj.html`, `reloj.js`, `sw.js` | Reloj: avisos, vibración, notificación, feedback, estado de las habitaciones |
| `bus.js` | Mensajes entre estaciones y reloj (dos transportes, deduplicados por id) |
| `server.py` | Ficheros estáticos + relé de mensajes (solo biblioteca estándar) |

## Decisiones de diseño (y de qué parte de la ficha salen)

| Decisión | Por qué |
|---|---|
| **Few-shot con 3 ejemplos del aparato real**; zero-shot solo como respaldo | Cada microondas pita distinto; las similitudes audio-audio son mucho más fiables que audio-texto. «Decidir qué sonidos quiere conocer». |
| Clases **«fondo»** (ruido, gente hablando, TV) que nunca avisan | Clase de rechazo contra el problema de Midas. Error típico: «avisar de todo». |
| **Histéresis**: N detecciones seguidas (2 por defecto) + **enfriamiento** de 15 s por sonido | HomeSound: molestaron «las vibraciones constantes del reloj». |
| Casilla **«Avisar»** por sonido y modo **No molestar** en el reloj (solo urgentes y llamadas) | «Distinguid lo urgente de lo informativo», «dejad elegir y filtrar». |
| **Patrón de vibración por tipo** (urgente 3 largas, llamada 3 cortas, aviso 1 corta) | Se distingue sin mirar la pantalla. |
| En pantalla: **icono + una palabra + habitación + % de confianza** | «Mostrad el sonido con una palabra y un icono, y la confianza». Error típico: textos largos. |
| Destello a 2 Hz, 3 veces | «Nada parpadea más de tres veces por segundo». |
| **Latido** cada 4 s: el reloj muestra qué habitaciones escuchan, cuáles están en pausa y **avisa si una deja de escuchar** | Estado perceptible: una persona sorda no oye que el sistema ha fallado. |
| Mano **derecha por encima de la nariz durante ≥ 1 s** | Gesto amplio y deliberado; rascarse o gesticular hablando no lo dispara. |
| Botón **Pausar (privacidad)** que apaga micro y cámara, y se ve en el reloj | Consentimiento de las personas presentes. |

## Fallo previsto: falso positivo

**¿Y si el sistema se equivoca?** P. ej., la tele pone un anuncio con un timbre y el reloj avisa de «Timbre».

1. *Prevención*: puerta de silencio, clases «fondo», histéresis y umbral.
2. *Transparencia*: el reloj dice «Seguro al 62 % · puede que no».
3. *Corrección*: la persona pulsa **«No era eso»** en el reloj → la estación guarda ese clip como ejemplo de «Ruido de fondo»,
   así que **el mismo sonido no vuelve a avisar**. En el registro de la estación hay un botón **Deshacer** por si el aprendizaje fue un error.

**¿Y si la persona no responde?** Un aviso urgente sin confirmar vuelve a vibrar cada 15 s, como máximo 3 veces.
Un aviso informativo vuelve a la esfera a los 30 s y queda en el historial.

## Borrador para la ficha de equipo

- **Persona y espacio**: persona sorda que vive sola (o con otras personas) y se mueve por toda la casa.
- **Necesidad** (ficha, «Qué necesita»): saber que ha sonado algo relevante, qué ha sido, dónde y cómo de urgente es; y saber cuándo alguien la llama sin tener que estar mirando.
- **Cómo se apaña hoy**: avisadores luminosos para el timbre y el despertador, organizar la casa para tener líneas de visión, o enterarse tarde.
- **Qué no debe hacer**: avisar de todo; avisos que solo se ven si se mira una pantalla.
- **¿Cómo podríamos…?** ¿Cómo podríamos ayudar a una persona sorda a enterarse de los sonidos importantes de casa y de que alguien la llama cuando está en otra habitación o de espaldas?
- **Cuando ocurre** un sonido que la persona ha elegido o alguien levanta la mano para llamarla, **el sistema** hace vibrar su reloj con un patrón propio y muestra qué ha sido, dónde y con qué seguridad.
- **Señal 1**: sonido con CLAP zero/few-shot (Tutorial 5, Lab 4). **Señal 2**: postura con MediaPipe Pose (sesión de IA multimodal y deixis).

## Evaluación sugerida (para la entrega)

- 10 clips por sonido: aciertos zero-shot vs few-shot con 1/3/5 ejemplos; falsas alarmas con 10 min de TV de fondo.
- Llamada con la mano: 20 intentos a 1, 2 y 3 m; falsas activaciones en 5 min de conversación gesticulando.
- Latencia sonido → vibración (mediana de 3).
