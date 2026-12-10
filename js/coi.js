// coi.js · Registra coi-sw.js y recarga una vez para que la página quede aislada (crossOriginIsolated).
// Script clásico en <head>: se ejecuta antes de cargar los modelos.
(() => {
  if (window.crossOriginIsolated) { sessionStorage.removeItem("coi-reload"); return; }
  if (!window.isSecureContext || !("serviceWorker" in navigator)) {
    console.warn("Sin aislamiento entre orígenes: Whisper irá en un solo hilo (lento). Abre la app en http://localhost.");
    return;
  }
  navigator.serviceWorker.register("coi-sw.js").then((reg) => {
    // Una sola recarga por sesión: si tras recargar sigue sin aislamiento, se avisa y se sigue sin él
    if (sessionStorage.getItem("coi-reload")) {
      console.warn("El service worker no ha activado el aislamiento entre orígenes: Whisper irá en un solo hilo.");
      return;
    }
    const reload = () => { sessionStorage.setItem("coi-reload", "1"); location.reload(); };
    // Ya activo (p. ej. tras Ctrl+F5, que se salta el service worker): basta una recarga normal.
    // Primera instalación: se espera a que tome el control de la página.
    if (navigator.serviceWorker.controller || reg.active) reload();
    else navigator.serviceWorker.addEventListener("controllerchange", reload, { once: true });
  }, (err) => console.warn("No se pudo registrar coi-sw.js:", err));
})();
