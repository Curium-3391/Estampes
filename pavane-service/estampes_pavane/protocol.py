"""pavane-rpc/1: 4-byte big-endian length + UTF-8 JSON, the calculator's envelope.

Request   {v, id, method: hello|health|simulate|check|search|cancel, params}
Progress  {v, id, progress: {...}}            (search only, zero or more)
Response  {v, id, ok: true, result} | {v, id, ok: false, error: {code, message}}
"""
import json
import struct

from .limits import PavaneError

VERSION = 1
NAME = "pavane-rpc/1"


def encode(obj, max_bytes):
    body = json.dumps(obj, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode("utf-8")
    if len(body) > max_bytes:
        raise PavaneError("resource_limit", "the reply is larger than %d bytes" % max_bytes)
    return struct.pack(">I", len(body)) + body


def _no_constants(name):
    raise ValueError("non-finite number " + name)


async def read_frame(reader, max_bytes):
    length = struct.unpack(">I", await reader.readexactly(4))[0]
    if length > max_bytes:
        raise PavaneError("resource_limit", "request frame too large")
    return json.loads((await reader.readexactly(length)).decode("utf-8"), parse_constant=_no_constants)
