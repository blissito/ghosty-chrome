// Sin sesión (401), la extensión mantiene UN solo reintento, cada vez más espaciado, y despierta al instante.
// Reloj simulado: `node scripts/relay-retry-test.mjs` (menos de 1 s). Con `--src <archivo>` prueba otra copia.
import { readFileSync } from "node:fs";
import vm from "node:vm";
import assert from "node:assert/strict";
const src = process.argv.includes("--src") ? process.argv[process.argv.indexOf("--src") + 1] : new URL("../ext/relay.js", import.meta.url);
let now = 0, id = 0, listener, status = 401, hits = 0;
const timers = new Map();
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const run = async (until) => {
  for (;;) {
    const next = [...timers].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
    if (!next) break;
    timers.delete(next[0]); now = next[1].at; next[1].fn(); await flush();
  }
  now = until;
};
vm.runInNewContext(readFileSync(src, "utf8"), {
  AbortController, TextDecoder, console,
  setTimeout: (fn, ms = 0) => (timers.set(++id, { fn, at: now + ms }), id),
  clearTimeout: (t) => timers.delete(t),
  fetch: async (_u, o) => { if (o?.method !== "POST") hits++; return { ok: false, status, body: null, json: async () => ({}) }; },
  chrome: { runtime: { sendMessage: async () => ({}), onMessage: { addListener: (f) => (listener = f) } } },
});
await flush();
for (let i = 1; i <= 12; i++) { await run(i * 1000); listener({ type: "relay-wake" }, null, () => {}); await flush(); }
assert.equal(timers.size, 1, `cadenas de reintento vivas: ${timers.size}`);
hits = 0; await run(now + 3_600_000);
assert.ok(hits <= 65, `reintentos en 1 h sin sesión: ${hits}`);
const before = hits; listener({ type: "relay-wake" }, null, () => {}); await flush();
assert.equal(hits, before + 1, "despertar intenta al instante");
status = 503; listener({ type: "relay-wake" }, null, () => {}); await flush();
hits = 0; await run(now + 2_000);
assert.ok(hits >= 4, "un deploy (503) se sigue reintentando rápido");
console.log(`ok · 1 cadena · ${before} reintentos por hora sin sesión`);
