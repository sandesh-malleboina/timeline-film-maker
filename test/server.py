#!/usr/bin/env python3
"""Local test server: serves ../site on 127.0.0.1 only, accepts POST /upload/NAME into ./out,
and serves one private file at /_private/Timeline.json when PRIVATE_TIMELINE is set. For tests only."""
import http.server, os, sys
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "site"); OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "out")
PRIV = os.environ.get("PRIVATE_TIMELINE", "")
class H(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k): super().__init__(*a, directory=ROOT, **k)
    def log_message(self, *a): pass
    def do_GET(self):
        if self.path == "/_private/Timeline.json" and PRIV:
            data = open(PRIV, "rb").read(); self.send_response(200); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(data))); self.end_headers(); self.wfile.write(data); return
        super().do_GET()
    def do_POST(self):
        if not self.path.startswith("/upload/"): self.send_error(404); return
        name = os.path.basename(self.path); n = int(self.headers.get("Content-Length", 0)); data = self.rfile.read(n)
        open(os.path.join(OUT, name), "wb").write(data); self.send_response(200); self.send_header("Content-Length", "2"); self.end_headers(); self.wfile.write(b"ok")
http.server.ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1]) if len(sys.argv) > 1 else 8765), H).serve_forever()
