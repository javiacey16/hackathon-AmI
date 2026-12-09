# Fallos señalados y cómo se resolvieron

| # | Origen (prueba cruzada / checkpoint / feria) | Fallo observado | Causa | Solución aplicada | Verificación (antes → después) |
|---|---|---|---|---|---|
| 1 | Prueba cruzada 3-dic | A veces no detectaba a alguien levantando la mano | Detector de postura de cuerpo entero; con el brazo fuera de cuadro no había gesto | Cambio a MediaPipe Hand Landmarker: palma abierta y levantada (cualquier mano) | … |
| 2 | Prueba cruzada 3-dic | Mantener la mano levantada 5 s era demasiado | Tiempo de mantenimiento largo | `palm.holdMs = 1000` con gracia de 200 ms y anillo de progreso visible | … |
| 3 | … | … | … | … | … |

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
