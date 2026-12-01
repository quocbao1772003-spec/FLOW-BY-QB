"""Tiny fake OpenAI API for local QA (no real key, no spend).

GET  /v1/models              → a few image models (+ a text model)
POST /v1/images/generations  → 1 coloured PNG per n
POST /v1/images/edits        → same
Key ending in 'dead' → 429 insufficient_quota (to exercise rotation).
Run: python mock_openai.py 8799
"""
import base64
import io
import json
import struct
import sys
import zlib
from http.server import BaseHTTPRequestHandler, HTTPServer

def png(w=96, h=96, rgb=(242, 85, 143)):
    raw = b"".join(b"\x00" + bytes(rgb) * w for _ in range(h))
    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))

LOG = []

class H(BaseHTTPRequestHandler):
    def _send(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _auth(self):
        a = self.headers.get("authorization", "")
        if not a.startswith("Bearer sk-"):
            self._send(401, {"error": {"code": "invalid_api_key", "message": "bad key"}})
            return None
        return a[7:]

    def do_GET(self):
        key = self._auth()
        if key is None:
            return
        if self.path.endswith("/models"):
            self._send(200, {"data": [{"id": i} for i in (
                "gpt-image-2.6-sunburst", "gpt-image-2.6-flare", "gpt-image-2.5-flare",
                "gpt-image-1.5", "gpt-5", "dall-e-3")]})
        else:
            self._send(404, {"error": {"message": "nope"}})

    def do_POST(self):
        key = self._auth()
        n = int(self.headers.get("content-length") or 0)
        data = self.rfile.read(n)
        if key is None:
            return
        LOG.append({"path": self.path, "key_tail": key[-4:], "len": len(data)})
        print(json.dumps(LOG[-1]), flush=True)
        if key.endswith("dead"):
            self._send(429, {"error": {"code": "insufficient_quota", "message": "quota"}})
            return
        count = 1
        if self.path.endswith("/generations"):
            try:
                count = int(json.loads(data).get("n") or 1)
            except Exception:
                pass
        colours = [(242, 85, 143), (96, 219, 176), (237, 189, 68), (120, 140, 255)]
        self._send(200, {"created": 1, "data": [
            {"b64_json": base64.b64encode(png(rgb=colours[i % 4])).decode()} for i in range(count)]})

    def log_message(self, *a):
        pass

if __name__ == "__main__":
    HTTPServer(("127.0.0.1", int(sys.argv[1] if len(sys.argv) > 1 else 8799)), H).serve_forever()
