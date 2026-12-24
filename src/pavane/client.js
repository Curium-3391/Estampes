// Client for the local Pavane sidecar (pavane-service/): a Unix-domain socket,
// 4-byte length + JSON frames (pavane-rpc/1). A search sends progress frames
// before its answer. The socket is a private channel shared with the sidecar
// container; it is never a web endpoint and never goes through the egress guard.
import net from "node:net";
import { randomBytes } from "node:crypto";

export class PavaneClientError extends Error {
  constructor(message, code = "engine_unavailable") { super(message); this.code = code; }
}

export const PROTOCOL = "pavane-rpc/1";
const MAX_FRAME = 4 * 1024 * 1024;

export function createPavaneClient({ socketPath } = {}) {
  if (!socketPath) return null;
  // Aborting `signal` closes the connection; the sidecar then kills the work it was doing for it.
  function request(method, params = {}, { timeout = 10000, signal, onProgress } = {}) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new PavaneClientError("cancelled", "cancelled"));
      const socket = net.connect(socketPath);
      let buf = Buffer.alloc(0), settled = false;
      const id = randomBytes(8).toString("hex");
      const done = (fn, v) => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener("abort", onAbort); socket.destroy(); fn(v); };
      const fail = (message, code) => done(reject, new PavaneClientError(message, code));
      const onAbort = () => fail("cancelled", "cancelled");
      const timer = setTimeout(() => fail("the circuit engine did not answer in time", "timeout"), timeout);
      signal?.addEventListener("abort", onAbort, { once: true });
      socket.on("error", (e) => fail("the circuit engine is not reachable (" + (e.code || e.message) + ")"));
      socket.on("close", () => fail("the circuit engine closed the connection"));
      socket.on("connect", () => {
        const body = Buffer.from(JSON.stringify({ v: 1, id, method, params }));
        const head = Buffer.alloc(4); head.writeUInt32BE(body.length);
        socket.write(Buffer.concat([head, body]));
      });
      socket.on("data", (d) => {
        buf = Buffer.concat([buf, d]);
        while (!settled && buf.length >= 4) {
          const n = buf.readUInt32BE(0);
          if (n > MAX_FRAME) return fail("the circuit engine's reply is too large", "resource_limit");
          if (buf.length < 4 + n) return;
          let msg;
          try { msg = JSON.parse(buf.subarray(4, 4 + n).toString("utf8")); } catch { return fail("bad reply from the circuit engine", "internal"); }
          buf = buf.subarray(4 + n);
          if (msg.id !== id || msg.v !== 1) return fail("the circuit engine speaks another protocol than " + PROTOCOL, "unsupported");
          if (msg.progress) { try { onProgress?.(msg.progress); } catch { /* a listener must not break the request */ } continue; }
          if (msg.ok) done(resolve, msg.result);
          else fail(msg.error?.message ?? "circuit engine error", msg.error?.code ?? "internal");
        }
      });
    });
  }
  return {
    socketPath,
    // /healthz waits for this, and Docker's health check gives /healthz 5 s. The sidecar loads the SDK when it starts, so it answers at once.
    async hello() {
      const h = await request("hello", {}, { timeout: 2000 });
      if (h?.protocol !== PROTOCOL) throw new PavaneClientError("the circuit engine speaks " + String(h?.protocol).slice(0, 40) + ", not " + PROTOCOL, "unsupported");
      return h;
    },
    // `timeoutMs` is the engine's own limit; this side waits a little longer so the engine's answer, not this timer, ends the request.
    run(method, params, { timeoutMs, signal, onProgress } = {}) {
      return request(method, { ...params, timeoutMs }, { timeout: timeoutMs + 35000, signal, onProgress });
    },
  };
}
