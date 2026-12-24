"""Docker healthcheck: ask the service for its health over the socket."""
import json
import os
import socket
import struct
import sys

path = os.environ.get("ESTAMPES_PAVANE_SOCKET", "/run/estampes-pavane/pavane.sock")
try:
    s = socket.socket(socket.AF_UNIX)
    s.settimeout(8)
    s.connect(path)
    body = json.dumps({"v": 1, "id": "hc", "method": "health"}).encode()
    s.sendall(struct.pack(">I", len(body)) + body)
    n = struct.unpack(">I", s.recv(4))[0]
    data = b""
    while len(data) < n:
        chunk = s.recv(n - len(data))
        if not chunk:
            sys.exit(1)
        data += chunk
    sys.exit(0 if json.loads(data).get("ok") else 1)
except Exception:
    sys.exit(1)
