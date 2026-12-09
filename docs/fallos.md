# Fallos señalados y cómo se resolvieron

| # | Origen (prueba cruzada / checkpoint / feria) | Fallo observado | Causa | Solución aplicada | Verificación (antes → después) |
|---|---|---|---|---|---|
| 1 | Prueba cruzada 3-dic | A veces no detectaba a alguien levantando la mano | Detector de postura de cuerpo entero; con el brazo fuera de cuadro no había gesto | Cambio a MediaPipe Hand Landmarker: palma abierta y levantada (cualquier mano) | … |
| 2 | Prueba cruzada 3-dic | Mantener la mano levantada 5 s era demasiado | Tiempo de mantenimiento largo | `palm.holdMs = 1000` con gracia de 200 ms y anillo de progreso visible | … |
| 3 | Revisión 9-dic | No reconocía la palma levantada | Criterios demasiado estrictos sobre fotogramas ruidosos: los 4 dedos con PIP ≥ 150° (una palma relajada está en 140-160°), mano ≤ 35° de la vertical, muñeca por encima del 85 % de la imagen y solo 200 ms de gracia; un dedo que parpadeaba reiniciaba la cuenta de 1 s | Criterio propio de la palma: ningún dedo doblado y ≥ 3 dedos con PIP ≥ 140° (salida a 130°, histéresis), vertical 40° (salida 50°), pulgar 0,30, muñeca 0,95, gracia 350 ms. La cámara muestra **qué falta** («separa el pulgar», «mano inclinada 48°»…) | Mano sintética: palma relajada (PIP 158°) antes ✗ → ahora ✓; puño y tijera siguen rechazados |
| 4 | Revisión 9-dic | No reconocía los sonidos | (a) CLAP calcula log-mel en dB **sin normalizar**: el micro del portátil capta −40/−55 dBFS y el sonido se confundía con otro o con el fondo; (b) en zero-shot el fondo era la **media** de «silencio/TV/música/voces» y el margen se medía contra cualquier clase: pitidos de humo y microondas casi empatan (margen 0,01 < 0,03) → «baja» → ignorado; (c) con fondos grabados en few-shot, el fondo ganaba siempre y las clases sin calibrar ni se miraban; (d) puerta −45 dBFS | (a) Normalización de la ventana a −20 dBFS (máx. +30 dB) antes de CLAP, también al grabar ejemplos; (b) fondo = mejor etiqueta; hay que superarlo por 0,02 (media: 0,05); (c) el zero-shot de confianza media se impone a un fondo few-shot; (d) puerta −55 dBFS; además, si la GPU devuelve NaN se recarga CLAP en CPU | Banco de pruebas en Node (q8/fp16/fp32 dan lo mismo). Timbre a −55 dBFS: D 0,377 / M 0,363 («baja») → D 0,456 / S 0,408 / fondo 0,405 («media»). Voces de fondo: siguen como fondo |
| 5 | Revisión 9-dic | «Oye Diego» se perdía a veces | Whisper comparte worker con el VAD y lo bloquea al transcribir; el aviso de fin de voz llegaba tarde y «los últimos N s» del búfer ya no contenían el principio de la frase | Cada trama de 16 kHz lleva su número; el VAD devuelve el tramo exacto y se extrae del búfer nativo (ahora de 8 s) por posición absoluta; si ya no está, se usa el audio del propio VAD | Revisión del código |

> Los ejemplos few-shot grabados **antes** de la normalización (fallo 4) no son comparables con los nuevos: hay que volver a grabarlos en el panel D (la consola avisa si se cargan unos antiguos).

## Calibración final
| Parámetro | Valor | Cómo se eligió |
|---|---|---|
| θ SMOKE | … | 100 % positivos ≥ θ; fondo … % |
| θ DOORBELL | … | ≥ 90 % positivos; ≤ 5 % ventanas de fondo |
| θ MICROWAVE | … | ≥ 90 % positivos; ≤ 5 % ventanas de fondo |
| gateDbfs | … | Ruido de la sala por debajo |
| Ángulos de gestos | … | 10 tijeras y 10 palmas de 3 personas |

## Comprobación de que la respuesta llega a Diego
- Perceptible sin mirar el portátil: …
- Nivel identificable por el ritmo de vibración: …/10
- Latencia sonido → vibración: mediana … ms, p95 … ms
- Pautas del perfil 1 cumplidas: palabra + icono + confianza ✔ · < 3 Hz ✔ · filtro de sonidos ✔
