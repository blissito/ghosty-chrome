// Panel: en reposo un estado amable; mientras Ghosty actúa, qué hace, en qué pestaña y ■ Detener.
// Lo técnico (terminal, servidor) vive en Ajustes. El trabajo lo hace el service worker
// (`background.js`); esto sólo lo pinta.
const $ = (id) => document.getElementById(id);
const ago = (t) => {
  const s = Math.round((Date.now() - t) / 1000);
  return s < 10 ? "hace un momento" : s < 60 ? `hace ${s} s` : s < 3600 ? `hace ${Math.round(s / 60)} min` : `hace ${Math.round(s / 3600)} h`;
};

// Cada tool en lenguaje humano: [mientras lo hace, ya hecho].
const HUMAN = {
  navigate: ["abriendo una página", "Abrió una página"],
  navigate_back: ["regresando a la página anterior", "Regresó a la página anterior"],
  read_page: ["leyendo la página", "Leyó la página"],
  get_page_text: ["leyendo la página", "Leyó la página"],
  find: ["buscando en la página", "Buscó en la página"],
  click: ["dando clic", "Dio clic"],
  type: ["escribiendo", "Escribió"],
  select_option: ["eligiendo una opción", "Eligió una opción"],
  fill_form: ["llenando un formulario", "Llenó un formulario"],
  press_key: ["presionando una tecla", "Presionó una tecla"],
  handle_dialog: ["respondiendo un aviso", "Respondió un aviso"],
  hover: ["señalando un elemento", "Señaló un elemento"],
  drag: ["arrastrando", "Arrastró un elemento"],
  scroll: ["recorriendo la página", "Recorrió la página"],
  wait_for: ["esperando a que cargue", "Esperó a que cargara"],
  take_screenshot: ["mirando la pantalla", "Miró la pantalla"],
  attach_image: ["adjuntando una imagen", "Adjuntó una imagen"],
  file_upload: ["subiendo un archivo", "Subió un archivo"],
  gif_creator: ["grabando la pantalla", "Grabó la pantalla"],
  tabs: ["organizando pestañas", "Organizó pestañas"],
  viewport: ["ajustando la ventana", "Ajustó la ventana"],
  resize: ["ajustando la ventana", "Ajustó la ventana"],
  computer: ["usando el mouse y el teclado", "Usó el mouse y el teclado"],
  console_messages: ["revisando la página", "Revisó la página"],
  network_requests: ["revisando la página", "Revisó la página"],
  evaluate: ["revisando la página", "Revisó la página"],
  batch: ["haciendo varios pasos", "Hizo varios pasos"],
};
const human = (tool, i) => HUMAN[tool]?.[i] ?? (i ? "Terminó un paso" : "trabajando");
// El llavero de la terminal (btr_…) nunca se pinta en claro.
const mask = (s) => s.replace(/btr_[A-Za-z0-9_-]+/g, "btr_••••••••");

// En Windows/Linux los atajos son Ctrl/Shift.
if (!/Mac/i.test(navigator.userAgentData?.platform ?? navigator.platform)) {
  for (const k of document.querySelectorAll("kbd")) k.textContent = { "⌘": "Ctrl", "⇧": "Shift" }[k.textContent] ?? k.textContent;
}
// Tienda y desarrollo llevan la misma versión (store/make-build.py): la de desarrollo se marca aquí.
$("version").textContent = `Ghosty ${chrome.runtime.getManifest().version}`;
chrome.management.getSelf().then((me) => {
  if (me.installType === "development") $("version").textContent += " · desarrollo";
}, () => {});

let last = null;
let shownTab = null;

function render(r) {
  if (!r) return;
  last = r;
  const on = r.status === "connected";
  // Encendido mientras el agente trabaja (los comandos llegan en ráfagas: 8 s tras el último paso).
  const l = r.lastStep;
  const working = on && !!(r.busy || (l && Date.now() - l.at < 8000));
  const stopped = Date.now() - (r.stoppedAt || 0) < 15_000;

  $("pill").className = `pill ${on ? (working ? "busy" : "on") : "off"}`;
  $("pill-text").textContent = on ? (working ? "Trabajando" : "Conectado") : r.status === "connecting" ? "Conectando" : "Sin conexión";

  // Copia vieja (gs contestó 426): «Actualiza» con la liga de descarga.
  $("update").hidden = !r.outdated;
  if (r.outdated) {
    $("update-msg").textContent = r.outdated.message ?? "Esta versión de Ghosty ya no es compatible.";
    $("update-link").href = r.outdated.download ?? "https://www.ghosty.studio/chrome";
  }

  const hero = $("hero");
  hero.dataset.mode = on ? (working ? "work" : "idle") : "off";
  $("work").hidden = !working;
  $("fix").hidden = on || r.status === "connecting" || !!r.outdated;
  $("title").classList.toggle("dots", working || r.status === "connecting");

  if (working) {
    const tool = (r.busy ?? "").split(" · ")[0] || l?.tool;
    $("title").textContent = `Ghosty está ${human(tool, 0)}`;
    $("subtitle").textContent = r.client && r.client !== "Ghosty" ? `Lo pidió ${r.client}` : "";
    void showTab(r.tabId);
  } else if (on) {
    $("title").textContent = "Listo para ayudarte";
    $("subtitle").textContent = "Pídele algo a tu agente en el chat, la app o la terminal y lo hará aquí, con tu sesión.";
  } else if (r.status === "connecting") {
    $("title").textContent = "Conectando con Ghosty Studio";
    $("subtitle").textContent = "";
  } else if (/^Sin sesión/.test(r.reason ?? "")) {
    $("title").textContent = "Entra a Ghosty Studio";
    $("subtitle").textContent = "Inicia sesión en este Chrome y Ghosty se conecta solo.";
    $("fix-btn").textContent = "Abrir Ghosty Studio";
    $("fix-btn").dataset.do = "login";
  } else {
    $("title").textContent = "No pudimos conectar";
    $("subtitle").textContent = "Revisa tu internet. Seguimos intentando.";
    $("fix-btn").textContent = "Reintentar ahora";
    $("fix-btn").dataset.do = "retry";
  }

  // Actividad reciente: sólo si existe (nada de «—»).
  const recent = !working && on && (stopped || (l && Date.now() - l.at < 30 * 60_000));
  $("recent").hidden = !recent;
  if (recent) {
    const mark = stopped ? "stopped" : l.ok ? "ok" : "bad";
    $("recent-mark").className = `mark ${mark}`;
    $("recent-text").textContent = stopped ? "Detuviste a Ghosty. Si quieres que siga, díselo a tu agente." : l.ok ? human(l.tool, 1) : `${human(l.tool, 1)}, pero algo falló`;
    $("recent-when").textContent = stopped ? ago(r.stoppedAt) : ago(l.at);
  }

  // Ajustes
  $("account").textContent = r.email ?? (on ? "Conectado" : "Sin sesión");
  $("native").hidden = !r.native;
  $("reason").hidden = !r.reason;
  $("reason").textContent = r.reason ?? "";
  if (document.activeElement !== $("gs")) $("gs").value = r.gs ?? "";
}

// Pestaña que controla Ghosty (título e ícono); clic → ir a ella.
async function showTab(tabId) {
  const tab = tabId != null ? await chrome.tabs.get(tabId).catch(() => null) : null;
  shownTab = tab;
  $("tab").hidden = !tab;
  if (!tab) return;
  $("tab-title").textContent = tab.title || tab.url || "Pestaña";
  $("tab-icon").hidden = !tab.favIconUrl;
  if (tab.favIconUrl) $("tab-icon").src = tab.favIconUrl;
}
$("tab").addEventListener("click", () => {
  if (!shownTab) return;
  chrome.tabs.update(shownTab.id, { active: true });
  chrome.windows.update(shownTab.windowId, { focused: true });
});

chrome.storage.session.get("relay").then(({ relay }) => render(relay));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "session" && changes.relay) render(changes.relay.newValue);
});
// Refresca los «hace N s» y apaga «Trabajando» al terminar la ráfaga.
setInterval(() => chrome.storage.session.get("relay").then(({ relay }) => render(relay)), 2000);
// Abrir el panel despierta al service worker y reintenta si estaba desconectado.
chrome.runtime.sendMessage({ type: "fx-reconnect-if-needed" }).catch(() => {});

$("stop").addEventListener("click", () => chrome.runtime.sendMessage({ type: "fx-stop" }));
$("fix-btn").addEventListener("click", () => {
  if ($("fix-btn").dataset.do === "login") chrome.tabs.create({ url: last?.gs ?? "https://www.ghosty.studio" });
  else chrome.runtime.sendMessage({ type: "fx-reconnect" }).catch(() => {});
});

// ── Ajustes ──
let mcp = null;
let revealed = false;
function paintMcp() {
  $("mcp").textContent = mcp ? (revealed ? mcp : mask(mcp)) : "Entra primero a Ghosty Studio en este Chrome.";
  $("copy").disabled = $("reveal").disabled = !mcp;
  $("reveal").textContent = revealed ? "Ocultar" : "Mostrar";
  $("reveal").setAttribute("aria-pressed", String(revealed));
}
async function openSettings(open) {
  $("home").hidden = open;
  $("settings").hidden = !open;
  $("gear").setAttribute("aria-expanded", String(open));
  if (!open) return;
  revealed = false;
  const { relay } = await chrome.storage.session.get("relay");
  const r = await fetch(`${relay?.gs ?? "http://localhost:5180"}/api/browser/token`, { credentials: "include" }).catch(() => null);
  const j = r?.ok ? await r.json() : null;
  mcp = j?.mcp ?? null;
  paintMcp();
}
$("gear").addEventListener("click", () => openSettings($("settings").hidden));
$("back").addEventListener("click", () => openSettings(false));
$("reveal").addEventListener("click", () => {
  revealed = !revealed;
  paintMcp();
});
$("copy").addEventListener("click", async () => {
  if (!mcp) return;
  await navigator.clipboard.writeText(mcp);
  $("copy").textContent = "¡Copiado!";
  setTimeout(() => ($("copy").textContent = "Copiar comando"), 1600);
});

$("gs-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const v = $("gs").value.trim().replace(/\/$/, "");
  const btn = e.submitter ?? $("gs-form").querySelector("button");
  // Sólo los servidores de Ghosty (uno ajeno recibiría el control del navegador).
  if (["https://www.ghosty.studio", "http://localhost:5180"].includes(v)) {
    chrome.storage.local.set({ gsUrl: v });
    btn.textContent = "Guardado";
  } else btn.textContent = "No permitido";
  setTimeout(() => (btn.textContent = "Guardar"), 1600);
});
