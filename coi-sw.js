// coi-sw.js · Service worker mínimo que activa el «aislamiento entre orígenes» (crossOriginIsolated).
// Sin él, el navegador no permite SharedArrayBuffer y ONNX Runtime (WASM) corre Whisper en UN solo hilo:
// cada frase tardaba más de 5 s. Con aislamiento usa varios núcleos.
// Live Server y `python -m http.server` no envían las cabeceras COOP/COEP: las añade este worker a las
// respuestas del propio sitio. Debe estar en la raíz para controlar toda la app. No guarda nada en caché.
// COEP «credentialless»: los recursos de otros orígenes (CDN, Hugging Face, MediaPipe) se cargan sin cookies
// y no necesitan cabeceras especiales.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (new URL(req.url).origin !== self.location.origin) return; // otros orígenes: sin tocar
  if (req.cache === "only-if-cached" && req.mode !== "same-origin") return;
  e.respondWith(
    fetch(req).then((res) => {
      if (res.status === 0) return res;
      const headers = new Headers(res.headers);
      headers.set("Cross-Origin-Embedder-Policy", "credentialless");
      headers.set("Cross-Origin-Opener-Policy", "same-origin");
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
    }),
  );
});
