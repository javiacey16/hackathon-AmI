"""Servidor local de la demo: sirve los ficheros y hace de relé de avisos.

    python server.py            (puerto 8000)
    python server.py 8080

- Estación de habitación: http://localhost:8000/        (micro y cámara: necesita localhost o HTTPS)
- Reloj en el mismo PC:   http://localhost:8000/reloj.html
- Reloj en el móvil:      http://<IP-del-PC>:8000/reloj.html  (misma wifi)

El relé solo reenvía mensajes JSON pequeños (etiqueta, habitación, confianza).
El audio y el vídeo nunca salen del navegador de la estación.
Solo usa la biblioteca estándar de Python.
"""

import json
import queue
import socket
import sys
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
clients: set[queue.Queue] = set()
lock = threading.Lock()


class Handler(SimpleHTTPRequestHandler):
    # En Windows, el registro puede servir .js como text/plain y romper los módulos
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".json": "application/json",
        ".wasm": "application/wasm",
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def do_GET(self):
        if self.path == "/api/ping":
            return self._json({"ok": True})
        if self.path == "/api/events":
            return self._events()
        return super().do_GET()

    def do_POST(self):
        if self.path != "/api/send":
            return self.send_error(404)
        length = int(self.headers.get("Content-Length", 0))
        if length > 64 * 1024:
            return self.send_error(413)
        body = self.rfile.read(length).decode("utf-8")
        try:
            json.loads(body)
        except ValueError:
            return self.send_error(400)
        with lock:
            targets = list(clients)
        for q in targets:
            q.put(body)
        self._json({"ok": True, "clients": len(targets)})

    def _json(self, data):
        raw = json.dumps(data).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _events(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        q: queue.Queue = queue.Queue()
        with lock:
            clients.add(q)
        try:
            self.wfile.write(b": conectado\n\n")
            self.wfile.flush()
            while True:
                try:
                    msg = q.get(timeout=15)
                    self.wfile.write(f"data: {msg}\n\n".encode())
                except queue.Empty:
                    self.wfile.write(b": ping\n\n")  # mantiene viva la conexión
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            pass
        finally:
            with lock:
                clients.discard(q)

    def log_message(self, fmt, *args):
        if not self.path.startswith("/api/"):
            super().log_message(fmt, *args)


def lan_ip():
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("10.255.255.255", 1))  # no envía nada: solo elige la interfaz
            return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    server = ThreadingHTTPServer(("0.0.0.0", port), Handler)
    server.daemon_threads = True
    ip = lan_ip()
    print(f"Estación:        http://localhost:{port}/")
    print(f"Reloj (este PC): http://localhost:{port}/reloj.html")
    print(f"Reloj (móvil):   http://{ip}:{port}/reloj.html")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
