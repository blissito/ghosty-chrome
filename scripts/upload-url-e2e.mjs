// e2e de file_upload desde una liga https (el agente en la nube sólo tiene la liga firmada de su caja):
// input oculto por ref, selector interceptado tras un clic (patrón TikTok), varias ligas, y rechazos
// (http, IP privada, mezcla con rutas, 404). Usa videos públicos de prueba; no publica nada.
import puppeteer from "puppeteer-core";
import http from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
const ROOT = resolve(import.meta.dirname, "..");
const MCP = process.env.MCP ?? join(homedir(), "ghosty-studio/packages/browser-mcp/bin/browser-mcp.mjs");
const SMALL = process.env.SMALL_URL ?? "https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/360/Big_Buck_Bunny_360_10s_1MB.mp4";
const BIG = process.env.BIG_URL ?? "https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/1080/Big_Buck_Bunny_1080_10s_30MB.mp4";
const srv = http.createServer((q, r) => {
  let body;
  try {
    body = readFileSync(join(ROOT, "scripts/fixtures", new URL(q.url, "http://x").pathname.slice(1)));
  } catch {
    return r.writeHead(404).end();
  }
  r.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(body);
});
await new Promise((r) => srv.listen(5197, "127.0.0.1", r));
const URL0 = "http://127.0.0.1:5197";

const profile = mkdtempSync(join(tmpdir(), "subida-url-"));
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
const env = { ...process.env, GHOSTY_BROWSER_VIA: "native", GHOSTY_BROWSER_SOCK: SOCK, GS_BROWSER_CLIENT: "Subida", GS_BROWSER_SESSION: "subida", GHOSTY_BROWSER_TIMEOUT_MS: "250000" };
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
const page = async () => (await b.pages()).find((x) => x.url().startsWith(URL0));
const shown = async () => (await page())?.$eval("#nombre", (e) => e.textContent);

const checks = [];
const check = (label, ok, extra = "") => checks.push([label, ok, extra]);

// 1) Input oculto por selector (como el ref de «Subir archivos»).
await tool("browser_navigate", { url: `${URL0}/subida-toktok.html` });
let t = Date.now();
const r1 = await tool("browser_file_upload", { target: "#f", url: SMALL });
check("liga → input oculto (change con nombre y tamaño)", /Big_Buck_Bunny_360_10s_1MB\.mp4 · \d{6,} bytes/.test(await shown()), `${Date.now() - t} ms · ${await shown()}`);

// 2) Patrón TikTok: el clic abre el selector (interceptado) y file_upload sin target lo llena, con nombre propio.
await tool("browser_navigate", { url: `${URL0}/subida-toktok.html` });
const click = await tool("browser_click", { target: "#pick" });
t = Date.now();
const r2 = await tool("browser_file_upload", { paths: [BIG], name: "reel-ghosty.mp4" });
const big = await shown();
check("clic → selector interceptado → liga sin target (video de 20–30 MB)", /selector de archivos/.test(click) && /interceptado/.test(r2) && /^reel-ghosty\.mp4 · \d{7,} bytes$/.test(big), `${Date.now() - t} ms · ${big}`);
const type = await (await page()).$eval("#f", (e) => e.files[0]?.type);
check("tipo video/mp4", type === "video/mp4", type);

// 3) Rechazos.
const http0 = await tool("browser_file_upload", { target: "#f", url: SMALL.replace("https:", "http:") });
check("http rechazado", /sólo ligas https/.test(http0));
const priv = await tool("browser_file_upload", { target: "#f", url: "https://192.168.1.10/v.mp4" });
check("IP privada rechazada", /direcciones privadas/.test(priv));
const meta = await tool("browser_file_upload", { target: "#f", url: "https://169.254.169.254/latest/meta-data" });
check("metadata de nube rechazada", /direcciones privadas/.test(meta));
const mix = await tool("browser_file_upload", { target: "#f", paths: ["/tmp/a.mp4", SMALL] });
check("mezcla de rutas y ligas rechazada", /No mezcles/.test(mix));
const nf = await tool("browser_file_upload", { target: "#f", url: "https://test-videos.co.uk/no-existe-ghosty.mp4" });
check("404 legible", /contestó 404/.test(nf), nf.slice(0, 160));
check("el input conserva el archivo bueno tras los rechazos", /^reel-ghosty\.mp4/.test(await shown()), await shown());

// 4) Rutas locales siguen igual.
const local = await tool("browser_file_upload", { target: "#f", paths: [join(ROOT, "scripts/fixtures/demo.html")] });
check("ruta local sigue funcionando", /demo\.html/.test(await shown()), (await shown()) + " " + local.slice(0, 80));

for (const [l, ok, x] of checks) console.log(`${ok ? "✓" : "✗"} ${l}${x ? `  — ${x}` : ""}`);
console.log(checks.every((c) => c[1]) ? `\nOK ${checks.length}/${checks.length}` : `\nFALLÓ ${checks.filter((c) => !c[1]).length}`);
if (!checks.every((c) => c[1])) console.log({ r1: r1.slice(0, 300), r2: r2.slice(0, 300) });
p.kill();
await b.close();
srv.close();
process.exit(checks.every((c) => c[1]) ? 0 : 1);
