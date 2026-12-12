// Relay de la extensión (fase 5): la extensión SÓLO ejecuta. Corre las tools que le pida el agente
// que conversa en otra superficie (/c, iOS, Claude Code por `scripts/browser-mcp.mjs`, CLI `ghosty`).
//
// La red con gs la lleva un documento offscreen (`relay.html`): Chrome 139+ bloquea con «Local
// Network Access» los fetch del service worker a la red local/IPs privadas, pero no los de una página
// de la extensión. El offscreen abre el SSE con la cookie de sesión, pasa cada comando aquí por
// mensaje y sube el resultado. No hace falta tener el panel abierto.
//
// Otros dos caminos llegan a las mismas tools (`runCommand`):
// - la página de Ghosty Studio (/c) por `externally_connectable`: se empareja sola con la sesión;
// - la terminal en la misma Mac por `nativeMessaging` (host `studio.ghosty.browser`), sin pasar por gs.
import * as cdp from "./cdp.js";
import { buildTools, paintFrame } from "./tools.js";
import { ensureInGroup, groupOf, markGroupBusy } from "./tools/tabs.js";
import { pageChallenge, pageCommitments } from "./guard.js";

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

const DEFAULT_GS = "http://localhost:5180";
// Protocolo con gs (NO la versión del manifest: tienda y desarrollo comparten versión, la de store/VERSION,
// y una copia vieja puede tener cualquier número). gs rechaza con «Actualiza» lo que esté debajo de su mínimo (/api/browser/version).
//   3 = puerta de confirmación, headers x-ghosty-ext*, emparejamiento con prueba (2026-10-04).
const GHOSTY_BROWSER_PROTOCOL = 3;
// Qué código corre de verdad: hash del código (cambia con cada edición aunque la versión del manifest
// no) y las capacidades, para que el agente y la persona sepan si la recarga ya tomó lo nuevo.
const CAPABILITIES = ["tabId", "dialogs", "fileChooser", "newTabNotice", "maskSecrets", "fastNav", "sessions", "sessionEnd", "batch", "uploadUrl"];
const buildId = (async () => {
  try {
    const files = ["background.js", "tools.js", "cdp.js", "guard.js", "tools/tabs.js", "tools/computer.js", "tools/record.js"];
    const parts = await Promise.all(files.map((f) => fetch(chrome.runtime.getURL(f)).then((r) => (r.ok ? r.text() : ""))));
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(parts.join("\n")));
    return [...new Uint8Array(digest)].slice(0, 4).map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return "?";
  }
})();
// Qué build es: la de la tienda o una cargada sin empaquetar. getSelf no pide el permiso `management`.
const channel = chrome.management.getSelf().then((me) => (me.installType === "development" ? "desarrollo" : "tienda")).catch(() => "?");
// Los ÚNICOS servidores a los que la extensión se conecta (de ahí le llegan los comandos). Un servidor
// ajeno pegado en el panel o pedido por una página tendría el navegador entero: no se acepta.
const ALLOWED_GS = ["https://www.ghosty.studio", "http://localhost:5180"];
const allowedGs = (u) => (ALLOWED_GS.includes(u) ? u : DEFAULT_GS);
const RECONNECT_EVERY_MS = 4 * 60_000; // el SW no aguanta un fetch de más de 5 min
const STOP_WINDOW_MS = 15_000;

// ── Estado visible en el panel (chrome.storage.session) ──
const state = { status: "connecting", email: null, reason: null, gs: DEFAULT_GS, client: null, lastStep: null, busy: null, stoppedAt: 0 };
function publish(patch) {
  Object.assign(state, patch);
  chrome.storage.session.set({ relay: { ...state } }).catch(() => {});
}

// ── Host de las tools en el service worker ──
// Pestaña de cada agente: `session` (una por conversación de gs o por proceso MCP) → tabId. "" = los
// que no mandan session (protocolo viejo). Va a storage.session porque el SW se duerme.
const sessions = new Map();
// Pestañas que no se acumulan. Cuando el proceso del agente se desconecta (aviso `session-end` del
// host nativo), su pestaña queda libre al instante y se cierra a los ENDED_CLOSE_MS (margen para
// `browser-mcp call`, que abre y cierra socket en cada llamada). Respaldo para quien no avisa
// (conversaciones de ghosty.studio, hosts viejos): callado más de SESSION_IDLE_MS suelta la pestaña
// y a los TAB_CLOSE_MS se cierra.
const seen = new Map();
const ended = new Map();
const SESSION_IDLE_MS = 5 * 60_000;
const TAB_CLOSE_MS = 30 * 60_000;
const ENDED_CLOSE_MS = 2 * 60_000;
const sessionsReady = chrome.storage.session
  .get(["sessions", "seen", "ended"])
  .then(({ sessions: s, seen: t, ended: e }) => {
    for (const [k, v] of Object.entries(s ?? {})) if (!sessions.has(k)) sessions.set(k, v);
    for (const [k, v] of Object.entries(t ?? {})) if (!seen.has(k)) seen.set(k, v);
    for (const [k, v] of Object.entries(e ?? {})) if (!ended.has(k)) ended.set(k, v);
  })
  .catch(() => {});
const saveSessions = () => chrome.storage.session.set({ sessions: Object.fromEntries(sessions), seen: Object.fromEntries(seen), ended: Object.fromEntries(ended) }).catch(() => {});
const touch = (session) => (seen.set(session, Date.now()), ended.delete(session), void saveSessions());
// Un agente que se fue cuenta como callado desde siempre: su pestaña la puede tomar otro.
const idleFor = (session) => (ended.has(session) ? Infinity : Date.now() - (seen.get(session) ?? 0));
function forget(session) {
  sessions.delete(session);
  seen.delete(session);
  ended.delete(session);
}
async function endSession(session) {
  await sessionsReady;
  if (typeof session !== "string" || !sessions.has(session)) return;
  ended.set(session, Date.now());
  void saveSessions();
}
chrome.tabs.onRemoved.addListener((tabId) => {
  let changed = false;
  for (const [k, v] of sessions) if (v === tabId) (forget(k), (changed = true));
  if (changed) void saveSessions();
});
// Barrido (en la alarma): agentes callados → se olvidan; su pestaña del grupo se cierra si nadie la
// está viendo ni la tomó otro agente.
async function sweepSessions() {
  await sessionsReady;
  const gone = (k) => (ended.has(k) ? Date.now() - ended.get(k) > ENDED_CLOSE_MS : idleFor(k) > TAB_CLOSE_MS);
  const stale = [...sessions].filter(([k]) => gone(k) && !queues.has(`s:${k}`));
  if (!stale.length) return;
  for (const [k] of stale) forget(k);
  void saveSessions();
  const live = new Set(sessions.values());
  for (const [, tabId] of stale) {
    if (live.has(tabId)) continue;
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab || tab.active || tab.groupId === -1 || tab.groupId !== (await groupOf(tab.windowId))) continue;
    await chrome.tabs.remove(tabId).catch(() => {});
  }
}
const frame = { state: "off", tabId: null };
let frameTimer = null;
const running = new Map(); // id → AbortController de cada comando en vuelo
const recorder = { on: false, frames: [] };
const images = { shots: new Map() };

// La pestaña donde la persona platica con su agente (/c, la ficha, la app web) nunca se usa: si
// está activa, el agente trabaja en una pestaña nueva de su grupo, como Claude in Chrome.
const isChatSurface = (url) => /^https:\/\/(www\.)?ghosty\.studio\/(c|app)(\/|\?|#|$)/.test(url ?? "") || /^http:\/\/localhost:5180\/(c|app)(\/|\?|#|$)/.test(url ?? "");

// Sin tabId explícito el agente trabaja en SU grupo «Ghosty»: la pestaña activa del grupo o la más
// reciente; si no hay grupo, abre una pestaña nueva. Nunca toma la pestaña que la persona está usando.
// Una pestaña que ya es de otro agente no se toma: el segundo agente abre la suya en segundo plano.
async function pickTargetTab(session) {
  const win = await chrome.windows.getLastFocused({ windowTypes: ["normal"] }).catch(() => null);
  const windowId = win?.id ?? (await chrome.windows.getCurrent().catch(() => null))?.id;
  if (windowId == null) return null;
  const taken = new Set([...sessions].filter(([k]) => k !== session && idleFor(k) < SESSION_IDLE_MS).map(([, v]) => v));
  const groupId = await groupOf(windowId);
  if (groupId != null) {
    const tabs = (await chrome.tabs.query({ groupId })).filter((t) => !taken.has(t.id));
    const pick = tabs.find((t) => t.active) ?? tabs.sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))[0];
    if (pick) return pick.id;
  }
  const tab = await chrome.tabs.create({ windowId, url: "about:blank", active: taken.size === 0 });
  return tab.id;
}
// Las elecciones van una a la vez: dos agentes que arrancan juntos no agarran la misma pestaña.
let picking = Promise.resolve();
async function targetTab(session = "") {
  await sessionsReady;
  touch(session);
  const mine = sessions.get(session);
  if (mine != null) {
    try {
      await chrome.tabs.get(mine);
      return mine;
    } catch {}
  }
  const pick = picking.then(async () => {
    const again = sessions.get(session);
    if (again != null && (await chrome.tabs.get(again).catch(() => null))) return again;
    const id = await pickTargetTab(session);
    if (id == null) throw new Error("No hay ninguna pestaña abierta en Chrome.");
    // Si era de un agente callado, ese agente la suelta: la pestaña es de quien la está usando.
    for (const [k, v] of sessions) if (v === id && k !== session) forget(k);
    sessions.set(session, id);
    void saveSessions();
    void ensureInGroup(id);
    return id;
  });
  picking = pick.catch(() => {});
  return pick;
}
function setTargetTab(id, session = "") {
  if (frame.tabId != null && frame.tabId !== id) void paintFrame(frame.tabId, "off");
  if (id == null) forget(session);
  else (sessions.set(session, id), seen.set(session, Date.now()), ended.delete(session));
  void saveSessions();
}

// Pestañas a media corrida de un lote: sus acciones no toman snapshot (sólo el último paso).
const quietTabs = new Set();
const tools = buildTools({
  targetTab,
  setTargetTab,
  isQuiet: (tabId) => quietTabs.has(tabId),
  signal: () => null, // cada llamada trae su propia señal (ver runCommand)
  complete: async ({ system, user }) => {
    // Sin conexión con Ghosty Studio (vía nativa sin sesión) no se espera: `find` busca local.
    if (state.status !== "connected") throw new Error("sin Ghosty Studio");
    await ensureOffscreen();
    const j = await chrome.runtime.sendMessage({ type: "relay-post", body: { type: "find", system, user } });
    if (!j?.ok) throw new Error(`find: ${j?.error ?? "sin respuesta"}`);
    return j.json?.text ?? "";
  },
  vision: true,
  onTiming: () => {},
  images,
  frame,
  recorder,
});
// Modo lote: varios pasos en UNA llamada (como `browser_batch` de Claude in Chrome). Lo corre
// runBatch, no un execute: cada paso pasa por runCommand con sus topes, avisos y puertas.
const BATCH_MAX = 20;
tools.push({
  name: "batch",
  description:
    "Corre varias tools en UNA llamada, en orden, cuando ya sabes los siguientes pasos (navegar, escribir, clic, esperar, leer). Mucho más rápido que llamarlas una por una. Cada paso es {name, input} con el input exacto de esa tool. Se detiene en el primer error, en una confirmación pendiente, en un login, captcha o pago, y si la página cambió y el siguiente paso usa un ref viejo: después de navigate o de un clic que cambia de página, apunta con text o selector, no con ref. Sólo el último paso regresa snapshot. Usa wait_for como verificación (si el texto no aparece, el lote se corta). No se anida.",
  inputSchema: {
    type: "object",
    properties: {
      actions: {
        type: "array",
        minItems: 1,
        maxItems: BATCH_MAX,
        description: 'Pasos en orden. Ej.: [{"name":"navigate","input":{"url":"https://…"}},{"name":"type","input":{"selector":"input[name=q]","text":"hoy","submit":true}},{"name":"wait_for","input":{"text":"resultados"}},{"name":"get_page_text","input":{}}]',
        items: { type: "object", properties: { name: { type: "string" }, input: { type: "object" } }, required: ["name"] },
      },
      tabId: { type: "number", description: "Pestaña de todo el lote (cada paso puede traer la suya). Sin él, la pestaña del agente." },
    },
    required: ["actions"],
  },
});
const byName = new Map(tools.map((t) => [t.name, t]));
const toolList = tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));

// Borde lila mientras llegan comandos; se apaga a los 4 s sin actividad.
async function frameOn(tabHint, session) {
  clearTimeout(frameTimer);
  const tabId = tabHint ?? (await targetTab(session).catch(() => null));
  if (tabId == null) return;
  if (frame.tabId != null && frame.tabId !== tabId) void paintFrame(frame.tabId, "off");
  frame.state = "work";
  frame.tabId = tabId;
  publish({ tabId }); // el panel muestra qué pestaña controla
  void paintFrame(tabId, "work");
  void markGroupBusy(tabId, true);
}
let burst = 0; // pasos de la tarea en curso (se reinicia al terminar)
// El depurador se queda pegado TODA la tarea (la barra «depurando este navegador» no aparece y
// desaparece en cada paso, que empujaba el viewport) y se suelta tras 30 s sin pasos o con Detener.
const DEBUGGER_IDLE_MS = 30_000;
let debuggerTimer = null;
function releaseDebuggerLater() {
  clearTimeout(debuggerTimer);
  debuggerTimer = setTimeout(
    () =>
      void cdp.detachAll().then(() => {
        publish({ debuggerAttached: cdp.attachedCount() > 0 });
        // Quedó alguna con un diálogo abierto: otra vuelta.
        if (cdp.attachedCount()) releaseDebuggerLater();
      }),
    DEBUGGER_IDLE_MS,
  );
}
function frameLater() {
  clearTimeout(frameTimer);
  frameTimer = setTimeout(() => {
    frame.state = "off";
    if (frame.tabId != null) void paintFrame(frame.tabId, "off");
    if (frame.tabId != null) void markGroupBusy(frame.tabId, false);
    // Fin de la tarea (4 s sin pasos): si la persona no está viendo esa pestaña, se le avisa.
    if (burst >= 2) void notifyDone(frame.tabId);
    burst = 0;
  }, 4000);
}

// ── Notificaciones: «terminé» y «necesito que inicies sesión» ──
async function tabHidden(tabId) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) return false;
  const win = await chrome.windows.get(tab.windowId).catch(() => null);
  return !tab.active || !win?.focused;
}
async function notifyDone(tabId) {
  if (tabId == null || !(await tabHidden(tabId))) return;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  chrome.notifications.create(`tab:${tabId}:${Date.now()}`, { type: "basic", iconUrl: "icons/icon-128.png", title: "Ghosty terminó", message: tab?.title ? `Listo en «${tab.title.slice(0, 80)}».` : "Tu agente terminó en el navegador.", priority: 0 });
}
const loginNotified = new Map(); // host → cuándo se avisó (una vez cada 10 min)
// Una página de login: un campo de contraseña visible.
function pageNeedsLogin() {
  const pw = [...document.querySelectorAll("input[type=password]")].find((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
  });
  return pw ? { host: location.hostname, title: document.title } : null;
}
async function checkLogin(tabId) {
  const [r] = await chrome.scripting.executeScript({ target: { tabId }, func: pageNeedsLogin }).catch(() => []);
  const need = r?.result;
  if (!need) return null;
  if (Date.now() - (loginNotified.get(need.host) ?? 0) > 10 * 60_000) {
    loginNotified.set(need.host, Date.now());
    chrome.notifications.create(`tab:${tabId}:${Date.now()}`, { type: "basic", iconUrl: "icons/icon-128.png", title: "Ghosty necesita que inicies sesión", message: `Inicia sesión en ${need.host} y dile a tu agente que siga.`, priority: 2, requireInteraction: true });
  }
  return need.host;
}
chrome.notifications.onClicked.addListener((nid) => {
  const tabId = Number(/^tab:(\d+):/.exec(nid)?.[1]);
  if (!tabId) return;
  chrome.tabs.get(tabId).then((t) => {
    chrome.tabs.update(tabId, { active: true });
    chrome.windows.update(t.windowId, { focused: true });
  }, () => {});
  chrome.notifications.clear(nid);
});

// Comandos en fila POR PESTAÑA: en la misma pestaña, uno a la vez (como un turno); en pestañas
// distintas (`tabId`), en paralelo — dos agentes no se esperan ni se pisan.
const queues = new Map();
function handleCommand(cmd, onProgress) {
  cmd.session = typeof cmd.session === "string" ? cmd.session.slice(0, 80) : "";
  // Sin tabId, cada agente (session) tiene su fila y su pestaña: dos conversaciones no se esperan.
  const key = cmd.input?.tabId != null ? `tab:${cmd.input.tabId}` : cmd.session ? `s:${cmd.session}` : "actual";
  const prev = queues.get(key) ?? Promise.resolve();
  const done = prev.then(() => runCommand(cmd, onProgress));
  const tail = done.catch(() => {});
  queues.set(key, tail);
  void tail.then(() => queues.get(key) === tail && queues.delete(key));
  return done;
}

// Tope duro por tool: ninguna se queda colgada (ni detiene la fila de su pestaña).
function timeoutFor(tool, input) {
  if (tool === "wait_for") return (Math.min(30, Number(input?.time) || 0) + 35) * 1000;
  if (tool === "computer" && input?.action === "wait") return (Math.min(10, Number(input?.duration) || 1) + 15) * 1000;
  // Subir desde una liga baja el archivo antes (hasta 500 MB): 4 min.
  if (tool === "file_upload" && /^https?:\/\//i.test([input?.url, ...(Array.isArray(input?.paths) ? input.paths : [])].filter(Boolean).join(" ").trim())) return 240_000;
  if (/^(gif_creator|file_upload|navigate|navigate_back|tabs)$/.test(tool)) return 60_000;
  if (tool === "find") return 25_000;
  return 45_000;
}
// Qué está haciendo cada tool, para el avance en vivo (MCP `notifications/progress` y el panel).
const PHASE = {
  navigate: "esperando a que la página termine de cargar",
  navigate_back: "esperando a que la página termine de cargar",
  read_page: "leyendo la página",
  find: "buscando el elemento",
  click: "dando clic y esperando a que la página reaccione",
  type: "escribiendo",
  file_upload: "subiendo el archivo",
  wait_for: "esperando el texto en la página",
  take_screenshot: "tomando la captura",
  gif_creator: "armando el GIF",
  tabs: "abriendo la pestaña",
};
const REF = /^(f\d+)?e\d+$/;
// Captcha o 2FA: sólo la persona los resuelve, el lote se corta. Los avisos de login y de pagos o
// acuerdos pasan en la respuesta sin cortar: la puerta de confirmación ya frena lo irreversible.
const CHALLENGE = /\n\n\[La página (muestra un captcha|pide un código de verificación)/;
async function runBatch({ id, input, client, session }, onProgress) {
  const t0 = Date.now();
  const actions = Array.isArray(input?.actions) ? input.actions : [];
  if (!actions.length || actions.length > BATCH_MAX) return { id, error: `batch: actions debe traer de 1 a ${BATCH_MAX} pasos` };
  const steps = actions.map((a) => ({ name: String(a?.name ?? "").replace(/^browser_/, ""), input: a?.input && typeof a.input === "object" ? { ...a.input } : {} }));
  if (steps.some((s) => s.name === "batch")) return { id, error: "batch no se anida" };
  const unknown = steps.find((s) => !byName.has(s.name));
  if (unknown) return { id, error: `batch: tool desconocida «${unknown.name}»; no corrió ningún paso` };
  const tabId = input.tabId != null ? Number(input.tabId) : await targetTab(session).catch(() => null);
  if (tabId == null) return { id, error: "No hay ninguna pestaña abierta en Chrome." };
  const out = [];
  const images = [];
  const notes = new Set();
  let stop = null;
  let ran = 0;
  for (let i = 0; i < steps.length && !stop; i++) {
    const { name, input: stepInput } = steps[i];
    if (stepInput.tabId == null) stepInput.tabId = tabId;
    const tab = Number(stepInput.tabId);
    const last = i === steps.length - 1;
    const urlOf = () => chrome.tabs.get(tab).then((t) => t.pendingUrl || t.url, () => null);
    const before = await urlOf();
    try {
      onProgress?.({ progress: i + 1, total: steps.length, message: `batch: paso ${i + 1}/${steps.length} (${name})` });
    } catch {}
    if (!last) quietTabs.add(tab);
    let r;
    try {
      r = await runCommand({ id: `${id}.${i + 1}`, tool: name, input: stepInput, client, session }, (p) => onProgress?.({ ...p, message: `paso ${i + 1}/${steps.length}: ${p.message}` }));
    } finally {
      quietTabs.delete(tab);
    }
    ran++;
    const res = r.result;
    let text;
    if (res?.type === "libfx.tool-result") (text = res.text ?? ""), images.push(...(res.images ?? []));
    else text = typeof res === "string" ? res : res == null ? "" : JSON.stringify(res, null, 1);
    // Un aviso de la página («pide iniciar sesión…») se dice una vez por lote, no en cada paso.
    text = text.replace(/\n\n\[La página [^\]]*\]/g, (note) => (notes.has(note) ? "" : (notes.add(note), note)));
    const err = r.error ?? (res && typeof res === "object" && res.error);
    out.push(`── ${i + 1}/${steps.length} ${name} ${err ? "✗" : "✓"}\n${err ? String(err) : text}`.trimEnd());
    if (err) stop = `el paso ${i + 1} (${name}) falló`;
    else if (res?.needs_confirmation) stop = `el paso ${i + 1} (${name}) necesita el sí de la persona`;
    else if (CHALLENGE.test(text) || res?.challenge) stop = `el paso ${i + 1} (${name}) necesita a la persona (captcha o código)`;
    else if (/⚠️ (Apareció un diálogo|La página abrió|La acción abrió)|📎 La acción abrió el selector/.test(text)) stop = `el paso ${i + 1} (${name}) abrió un diálogo o el selector de archivos`;
    else if (!last) {
      // Un ref es válido hasta que cambia la página (patrón de browser-use): con text/selector se sigue.
      const next = steps[i + 1].input;
      const usesRef = [next.target, next.ref].some((t) => REF.test(String(t ?? "").trim()));
      const changed = (await urlOf()) !== before || text.includes("↗ La acción abrió una pestaña nueva");
      if (usesRef && changed) stop = `la página cambió tras el paso ${i + 1} y el paso ${i + 2} usa un ref viejo («${next.target ?? next.ref}»): lee la página (read_page) o apunta con text/selector`;
    }
  }
  const head = `Lote: ${ran}/${steps.length} pasos en ${Date.now() - t0} ms${stop ? ` · se detuvo: ${stop}.${ran < steps.length ? ` ${ran + 1 === steps.length ? `El paso ${ran + 1} no corrió` : `Los pasos ${ran + 1}–${steps.length} no corrieron`}.` : ""}` : ""}`;
  const tail = stop && ran < steps.length ? "\n(sin snapshot: llama read_page antes de seguir)" : "";
  const text = [head, ...out].join("\n") + tail;
  return { id, result: images.length ? { type: "libfx.tool-result", text, images } : text };
}

async function runCommand({ id, tool, input, client, session }, onProgress) {
  if (tool === "batch") return runBatch({ id, input, client, session }, onProgress);
  const t0 = Date.now();
  let result;
  let error;
  if (Date.now() - state.stoppedAt < STOP_WINDOW_MS) {
    error = "La persona detuvo a Ghosty desde el navegador. Pregúntale en el chat antes de seguir.";
  } else if (!byName.has(tool)) {
    error = `tool desconocida: ${tool}`;
  } else {
    publish({ client, session: session || null, busy: tool });
    if (session && sessions.has(session)) touch(session);
    burst++;
    clearTimeout(debuggerTimer);
    // `tabs` no pinta el borde de antemano: pedir «la actual» abriría una pestaña en blanco.
    if (tool !== "tabs" || input?.tabId != null) await frameOn(input?.tabId != null ? Number(input.tabId) : undefined, session);
    const abort = new AbortController();
    running.set(id, abort);
    const limit = timeoutFor(tool, input);
    let timer;
    // Avance en vivo: una tool que pasa de 3 s avisa cada 2 s qué está haciendo y cuánto lleva.
    const started = Date.now();
    let tick = 0;
    const progress = setInterval(() => {
      const secs = Math.round((Date.now() - started) / 1000);
      if (secs < 3 || (secs - 3) % 2) return; // a los 3 s y luego cada 2 s
      tick++;
      const where = input?.tabId != null ? ` (tab ${input.tabId})` : "";
      const message = `${tool}: ${PHASE[tool] ?? "trabajando"}… ${secs} s${where}`;
      publish({ busy: `${tool} · ${secs} s` });
      try {
        onProgress?.({ progress: tick, message });
      } catch {}
    }, 1000);
    try {
      result = await Promise.race([
        byName.get(tool).execute(input ?? {}, { signal: abort.signal, session }),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            abort.abort();
            reject(new Error(`La tool ${tool} no terminó en ${Math.round(limit / 1000)} s (se canceló). Revisa la página con read_page antes de seguir.`));
          }, limit);
        }),
      ]);
      // ¿Quedó en una página de login? Se avisa a la persona y se le dice al agente.
      const where = result?.tabId ?? (input?.tabId != null ? Number(input.tabId) : frame.tabId);
      // Con un diálogo nativo abierto la página está en pausa: cualquier executeScript se colgaría.
      if (/^(navigate|navigate_back|click|tabs|press_key)$/.test(tool) && where != null && !cdp.pendingDialog(where)) {
        const host = await checkLogin(where);
        // Captcha o 2FA: los resuelve la persona. Se le avisa y el agente espera.
        const [ch] = await chrome.scripting.executeScript({ target: { tabId: where }, func: pageChallenge }).catch(() => []);
        const challenge = ch?.result;
        if (challenge) {
          chrome.notifications.create(`tab:${where}:${Date.now()}`, { type: "basic", iconUrl: "icons/icon-128.png", title: challenge === "captcha" ? "Ghosty necesita que resuelvas un captcha" : "Ghosty necesita tu código de verificación", message: "Complétalo en la pestaña y dile a tu agente que siga.", priority: 2, requireInteraction: true });
          const cnote = challenge === "captcha"
            ? "\n\n[La página muestra un captcha. Lo resuelve la persona: no lo intentes ni lo rodees. Avisé con una notificación; dile que lo complete y espera a que te diga que siga.]"
            : "\n\n[La página pide un código de verificación (2FA / dos pasos). Lo escribe la persona: no lo pidas para teclearlo tú ni lo busques en su correo o teléfono. Avisé con una notificación; espera a que te diga que siga.]";
          if (typeof result === "string") result += cnote;
          else if (result && typeof result === "object" && !Array.isArray(result)) result = { ...result, challenge, note: cnote.trim() };
        }
        // Pagos y acuerdos legales: los decide la persona. Se avisa al agente para que se detenga.
        const [cm] = await chrome.scripting.executeScript({ target: { tabId: where }, func: pageCommitments }).catch(() => []);
        const commit = cm?.result;
        if (commit) {
          const what = [commit.payment ? `un pago («${commit.payment}»)` : "", commit.legal ? `aceptar ${commit.legal.map((l) => `«${l}»`).join(", ")}` : ""].filter(Boolean).join(" y ");
          const mnote = `\n\n[La página pide ${what}. Pagar y aceptar acuerdos los decide la persona: detente, cítale exactamente lo que pide y espera su respuesta. Nunca escribas datos de tarjeta.]`;
          if (typeof result === "string") result += mnote;
          else if (result && typeof result === "object" && !Array.isArray(result)) result = { ...result, commitment: commit, note: [result.note, mnote.trim()].filter(Boolean).join(" ") };
        }
        const note = host ? `\n\n[La página pide iniciar sesión en ${host}. Avisé a la persona con una notificación; pídele que inicie sesión ella (nunca tecleas contraseñas) y sigue cuando te diga.]` : "";
        if (note && typeof result === "string") result += note;
        else if (note && result && typeof result === "object" && !Array.isArray(result)) result = { ...result, login_required: host };
      }
    } catch (e) {
      error = e.message;
    } finally {
      clearTimeout(timer);
      clearInterval(progress);
      running.delete(id);
      frameLater();
      publish({ debuggerAttached: cdp.attachedCount() > 0 });
      releaseDebuggerLater();
    }
  }
  const ms = Date.now() - t0;
  const failed = !!error || !!result?.error;
  publish({ busy: null, lastStep: { tool, client, session: session || null, ms, ok: !failed, at: Date.now(), detail: String(error ?? result?.error ?? "").slice(0, 140) } });
  return { id, result, error };
}

function stop() {
  state.stoppedAt = Date.now();
  for (const a of running.values()) a.abort();
  clearTimeout(debuggerTimer);
  void cdp.detachAll();
  frame.state = "off";
  if (frame.tabId != null) void paintFrame(frame.tabId, "off");
  if (frame.tabId != null) void markGroupBusy(frame.tabId, false);
  publish({ busy: null, stoppedAt: state.stoppedAt });
}
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.type === "fx-stop") stop();
  else if (msg?.type === "sessions-test" && sender.url?.startsWith(chrome.runtime.getURL(""))) {
    // Sólo para el e2e (scripts/sessions-e2e.mjs), desde una página de la extensión: envejecer
    // agentes y barrer sin esperar 30 min.
    (async () => {
      await sessionsReady;
      for (const [k, min] of Object.entries(msg.age ?? {})) seen.set(k, Date.now() - min * 60_000);
      for (const [k, min] of Object.entries(msg.ended ?? {})) ended.has(k) && ended.set(k, Date.now() - min * 60_000);
      if (msg.sweep) await sweepSessions();
      reply({ sessions: Object.fromEntries(sessions), ended: Object.fromEntries(ended) });
    })();
    return true;
  }
  else if (msg?.type === "relay-cmd") {
    handleCommand(msg.cmd).then(reply, (e) => reply({ id: msg.cmd.id, error: e.message }));
    return true; // respuesta asíncrona
  } else if (msg?.type === "relay-state") publish(msg.patch);
  else if (msg?.type === "relay-tools") reply(toolList);
  else if (msg?.type === "relay-config") {
    const version = chrome.runtime.getManifest().version;
    const protocol = GHOSTY_BROWSER_PROTOCOL;
    chrome.storage.local.get("gsUrl").then(({ gsUrl }) => reply({ gs: allowedGs(gsUrl || DEFAULT_GS), version, protocol }), () => reply({ gs: DEFAULT_GS, version, protocol }));
    return true;
  } else if (msg?.type === "fx-reconnect" || msg?.type === "fx-reconnect-if-needed") {
    void ensureOffscreen().then(() => chrome.runtime.sendMessage({ type: msg.type === "fx-reconnect" ? "relay-reconnect" : "relay-wake" }).catch(() => {}));
  }
});

// ── Atajos de teclado (manifest `commands`): _execute_action abre el panel; éste detiene. ──
chrome.commands.onCommand.addListener((cmd) => {
  if (cmd === "stop-agent") stop();
});

// ── Páginas de Ghosty Studio (externally_connectable): se emparejan solas con la sesión ──
// /c manda `ghosty-pair` con una prueba de un solo uso firmada por gs y ligada a SU sesión. La extensión
// sólo la acepta de los orígenes exactos (www/apex en https; el servidor local sólo en la build de desarrollo),
// la verifica con ese gs (cookie de la persona) y entonces usa ESE gs. Por este canal NO se ejecutan
// tools: las tools llegan sólo por la conexión con gs y por el host nativo.
const PAGE_ORIGINS = ["https://www.ghosty.studio", "https://ghosty.studio", "http://localhost:5180"];
chrome.runtime.onMessageExternal.addListener((msg, sender, reply) => {
  // `sender.origin` lo pone Chrome (la página no lo puede falsear).
  const origin = sender.origin ?? "";
  if (!PAGE_ORIGINS.includes(origin)) return;
  if (msg?.type === "ghosty-ping") return void reply({ ok: true, t: Date.now() });
  if (msg?.type === "ghosty-hello" || msg?.type === "ghosty-pair") {
    (async () => {
      let paired = null;
      if (msg.type === "ghosty-pair") {
        const gs = allowedGs(origin === "https://ghosty.studio" ? "https://www.ghosty.studio" : origin);
        await ensureOffscreen();
        const v = typeof msg.proof === "string" ? await chrome.runtime.sendMessage({ type: "relay-post", gs, body: { type: "pair", proof: msg.proof.slice(0, 2000) } }).catch(() => null) : null;
        paired = !!v?.json?.ok;
        if (paired) {
          const { gsUrl } = await chrome.storage.local.get("gsUrl");
          if ((gsUrl || DEFAULT_GS) !== gs) await chrome.storage.local.set({ gsUrl: gs }); // reconecta solo
          else if (state.status !== "connected") void chrome.runtime.sendMessage({ type: "relay-wake" }).catch(() => {});
        }
      }
      reply({ ok: true, version: chrome.runtime.getManifest().version, protocol: GHOSTY_BROWSER_PROTOCOL, status: state.status, ...(paired != null ? { paired } : {}), native: native.connected });
    })();
    return true;
  }
});

// ── Terminal en la misma Mac (nativeMessaging): `browser-mcp.mjs` → host nativo → aquí ──
// El host (`scripts/install-native-host.sh`) abre un socket local; cada petición llega como
// {id, tool, input, client} y se contesta {id, result, error}. Si el host no está instalado,
// se reintenta con la alarma sin hacer ruido.
const NATIVE_HOST = "studio.ghosty.browser";
const native = { port: null, connected: false };
function connectNative() {
  if (native.port) return;
  let port;
  try {
    port = chrome.runtime.connectNative(NATIVE_HOST);
  } catch {
    return;
  }
  native.port = port;
  port.onMessage.addListener(async (msg) => {
    if (msg?.type === "hello") {
      native.connected = true;
      publish({ native: true });
      return;
    }
    if (msg?.type === "session-end") return void endSession(msg.session);
    if (msg?.type === "tools") return port.postMessage({ id: msg.id, result: toolList });
    if (msg?.type === "status") {
      return port.postMessage({ id: msg.id, result: { connected: true, via: "native", version: chrome.runtime.getManifest().version, build: await buildId, channel: await channel, tools: toolList.map((t) => t.name), capabilities: CAPABILITIES, protocol: GHOSTY_BROWSER_PROTOCOL, gs: { status: state.status, email: state.email }, lastStep: state.lastStep, busy: state.busy } });
    }
    if (msg?.tool) {
      const r = await handleCommand({ id: msg.id, tool: msg.tool, input: msg.input ?? {}, client: msg.client ?? "Ghosty (terminal)", session: msg.session }, (p) => {
        try {
          port.postMessage({ id: msg.id, progress: p });
        } catch {}
      });
      try {
        port.postMessage(r);
      } catch {}
    }
  });
  port.onDisconnect.addListener(() => {
    const why = chrome.runtime.lastError?.message ?? null;
    const was = native.connected;
    native.port = null;
    native.connected = false;
    publish({ native: false, nativeError: why });
    // Se cayó un host que sí estaba: se reconecta en 1 s en vez de esperar la alarma de 30 s (la
    // terminal espera 8 s). Si no hay host instalado, `was` es false y no hay bucle.
    if (was) setTimeout(connectNative, 1000);
  });
}

// ── Documento offscreen: dueño de la conexión con gs ──
let creating = null;
async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument().catch(() => false)) return;
  creating ??= chrome.offscreen
    .createDocument({ url: "relay.html", reasons: ["WORKERS"], justification: "Mantener la conexión con Ghosty Studio que trae los comandos del agente" })
    .catch((e) => {
      if (!/single offscreen/i.test(e.message)) throw e;
    })
    .finally(() => (creating = null));
  await creating;
}

// El SW puede dormirse: una alarma cada 30 s lo despierta y se asegura de que el offscreen viva.
chrome.alarms.create("ghosty-relay", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name !== "ghosty-relay") return;
  void sweepSessions();
  void ensureOffscreen().then(() => chrome.runtime.sendMessage({ type: "relay-wake" }).catch(() => {}));
  connectNative();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.gsUrl) void ensureOffscreen().then(() => chrome.runtime.sendMessage({ type: "relay-reconnect" }).catch(() => {}));
});
publish({ status: "connecting" });
void ensureOffscreen();
connectNative();
