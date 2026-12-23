// SIGKILL a throwaway Estampes server container while saves are in flight; every acked save must survive.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
const docker = (...a) => execFileSync('docker', a, { encoding: 'utf8' }).trim();
const NAME = 'estq-app', PORT = 18787, ROUNDS = +(process.argv[2] ?? 30);
let client;
async function connect() {
  for (let i = 0; ; i++) { try { if ((await fetch(`http://127.0.0.1:${PORT}/healthz`)).ok) break; } catch {} if (i > 240) throw Error('server never became healthy:\n' + docker('logs', '--tail', '30', NAME)); await delay(500); }
  client = new Client({ name: 'estq-kill', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${PORT}/mcp`)));
}
const call = async (name, args) => { const r = await client.callTool({ name, arguments: args }); if (r.isError) throw Error(JSON.stringify(r.content).slice(0, 500)); return r.structuredContent; };
docker('run', '-d', '--name', NAME, '--read-only', '--tmpfs', '/tmp:size=64m', '--cpus', '4', '--memory', '4g', '-p', `127.0.0.1:${PORT}:8787`,
  '-v', 'estq-data:/data', '-v', 'estq-uva:/uva-beta', '-e', 'ESTAMPES_REQUIRE_KEY=0', '-e', 'ESTAMPES_ALLOW_OPEN=1', '-e', 'ESTAMPES_UVA_MIRROR_IDLE_SEC=0', 'estampes-qualify:test');
await connect();
const acked = new Map(), rows = [];
let imageId, n = 0;
const save = async () => {
  const k = ++n, id = 'm' + (k % 100);
  const r = await call('draw_on_canvas', { ...(imageId ? { imageId } : { blank: {} }), annotations: [{ id, type: 'point', x: (k % 17) / 20, y: (k % 13) / 20, label: 'v' + k }] });
  imageId ??= r.imageId; acked.set(id, k);
};
await save();
for (let round = 1; round <= ROUNDS; round++) {
  let stop = false; const before = n;
  const loop = (async () => { while (!stop) await save(); })().catch(e => e.message);
  await delay(500 + Math.random() * 6000);
  docker('kill', '-s', 'KILL', NAME); stop = true; await loop; await client.close().catch(() => {});
  const pending = docker('run', '--rm', '-v', 'estq-data:/data:ro', 'estampes-qualify:test', 'sh', '-c', 'ls /data/uva-pending 2>/dev/null | grep -c json || true');
  const t = Date.now(); docker('start', NAME); await connect();
  const marks = new Map((await call('get_visual_state', { imageId })).marks.map(m => [m.id, +String(m.label).slice(1)]));
  const lost = [...acked].filter(([id, k]) => !(marks.get(id) >= k));
  const status = (await call('uva_store', { action: 'status' })).diagnostics;
  const row = { round, saves: n - before, pendingFilesAtKill: +pending, restartMs: Date.now() - t, lost, state: status.state, problem: status.problem ?? null, failedWrites: status.mirror?.canvasStore?.failedWrites };
  rows.push(row); console.log(JSON.stringify(row));
  writeFileSync(new URL('./kill-live.json', import.meta.url), JSON.stringify({ totalAckedSaves: n, rows }, null, 1));
  if (lost.length || status.state !== 'ready') { console.log('FAIL: stopping, container and volumes kept'); process.exit(1); }
}
await client.close();
// Only a passing run cleans up; a failure keeps the container and volumes to look at.
docker('rm', '-f', NAME); docker('volume', 'rm', 'estq-data', 'estq-uva');
console.log('PASS', ROUNDS, 'kills,', n, 'saves');
