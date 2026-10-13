// e2e del modo lote (browser_batch): el mismo flujo paso por paso vs en un lote (mismo resultado,
// menos caracteres de respuesta), y los cortes: contraseña, captcha, ref viejo tras navegar, anidado.
import puppeteer from "puppeteer-core";
import http from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
const ROOT = resolve(import.meta.dirname, "..");
const MCP = process.env.MCP ?? join(homedir(), "ghosty-studio/packages/browser-mcp/bin/browser-mcp.mjs");
const srv = http.createServer((q, r) => {
  let body;
  try {
    body = readFileSync(join(ROOT, "scripts/fixtures", new URL(q.url, "http://x").pathname.slice(1)));
  } catch {
    return r.writeHead(404).end();
  }
  r.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(body);
});
await new Promise((r) => srv.listen(5196, "127.0.0.1", r));
const URL0 = "http://127.0.0.1:5196";

const profile = mkdtempSync(join(tmpdir(), "lote-"));
// Socket propio: con el de ~/.ghosty los agentes de prueba acabarían en el Chrome de verdad.
const SOCK = join(profile, "browser.sock");
execFileSync("node", [MCP, "install-host", "--dir", join(profile, "NativeMessagingHosts")], { stdio: "ignore" });
const b = await puppeteer.launch({ executablePath: join(homedir(), ".cache/puppeteer/chrome/mac_arm-139.0.7258.66/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"), headless: "new", userDataDir: profile, env: { ...process.env, GHOSTY_BROWSER_SOCK: SOCK }, defaultViewport: null, args: [`--disable-extensions-except=${ROOT}/ext`, `--load-extension=${ROOT}/ext`, "--window-size=1200,850"] });
const sw = await b.waitForTarget((t) => t.type() === "service_worker");
const [home] = await b.pages();
await home.goto("https://example.com");
const panel = await b.newPage();
await panel.goto(`chrome-extension://${new URL(sw.url()).host}/panel.html`);
await home.bringToFront();
for (let i = 0; !(await panel.evaluate(() => chrome.storage.session.get("relay"))).relay?.native; i++) {
  if (i > 60) throw new Error("sin host nativo");
  await new Promise((r) => setTimeout(r, 500));
}

const env = { ...process.env, GHOSTY_BROWSER_VIA: "native", GHOSTY_BROWSER_SOCK: SOCK, GS_BROWSER_CLIENT: "Lote", GS_BROWSER_SESSION: "lote" };
const p = spawn("node", [MCP], { env, stdio: ["pipe", "pipe", "inherit"] });
const w = new Map();
let n = 1;
createInterface({ input: p.stdout }).on("line", (l) => {
  const m = JSON.parse(l);
  w.get(m.id)?.(m);
});
const rpc = (method, params) => new Promise((res) => { const id = n++; w.set(id, res); p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); });
const tool = async (name, args) => (await rpc("tools/call", { name, arguments: args })).result.content.map((c) => c.text ?? "").join("\n");
await rpc("initialize", {});

// El flujo: llenar nombre, elegir estado, dos clics al contador, verificar y leer.
const flow = [
  { name: "navigate", input: { url: `${URL0}/banco.html` } },
  { name: "type", input: { target: "#nombre", text: "Ana" } },
  { name: "select_option", input: { target: "#estado", values: ["oax"] } },
  { name: "click", input: { target: "#contador" } },
  { name: "click", input: { target: "#contador" } },
  { name: "wait_for", input: { text: "Contador: 2" } },
  { name: "get_page_text", input: { maxChars: 400 } },
];
let t = Date.now();
let seqChars = 0;
for (const s of flow) seqChars += (await tool(`browser_${s.name}`, s.input)).length;
const seqMs = Date.now() - t;
t = Date.now();
const lote = await tool("browser_batch", { actions: flow });
const batchMs = Date.now() - t;
const state = await tool("browser_read_page", {});

const pass = await tool("browser_batch", { actions: [{ name: "navigate", input: { url: `${URL0}/banco.html` } }, { name: "type", input: { target: "#clave", text: "x" } }, { name: "get_page_text", input: {} }] });
const cap = await tool("browser_batch", { actions: [{ name: "navigate", input: { url: `${URL0}/captcha.html` } }, { name: "get_page_text", input: {} }] });
const snap = await tool("browser_navigate", { url: `${URL0}/banco.html` });
const ref = /textbox "Nombre" \[ref=(e\d+)\]/.exec(snap)?.[1];
const stale = await tool("browser_batch", { actions: [{ name: "navigate", input: { url: `${URL0}/demo.html` } }, { name: "type", input: { target: ref, text: "x" } }] });
const nested = await tool("browser_batch", { actions: [{ name: "batch", input: { actions: [] } }] });

const checks = [
  [`el lote corrió los 7 pasos`, /Lote: 7\/7 pasos/.test(lote)],
  [`mismo resultado (Ana, Oaxaca, contador 2)`, /Contador: 2/.test(state) && /Ana/.test(state) && /Oaxaca/.test(state)],
  [`menos texto: ${lote.length} vs ${seqChars} caracteres suelto (${batchMs} ms vs ${seqMs} ms)`, lote.length < seqChars * 0.6],
  [`contraseña: se detiene en el paso 2`, /Lote: 2\/3 pasos/.test(pass) && /contraseña/.test(pass)],
  [`captcha: se detiene en el paso 1`, /Lote: 1\/2 pasos/.test(cap) && /captcha/.test(cap)],
  [`ref viejo tras navegar (${ref}): se detiene`, ref && /Lote: 1\/2 pasos/.test(stale) && /ref viejo/.test(stale)],
  [`batch anidado: error`, /no se anida/.test(nested)],
];
for (const [msg, ok] of checks) console.log(`${ok ? "✓" : "✗"} ${msg}`);
if (process.env.SHOW) console.log(lote, "\n---\n", pass, "\n---\n", cap, "\n---\n", stale);
p.kill();
await b.close();
srv.close();
process.exit(checks.every(([, ok]) => ok) ? 0 : 1);
