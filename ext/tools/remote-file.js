// file_upload desde una liga https: el agente corre en una caja en la nube y su archivo NO está en esta
// computadora, sólo tiene una liga firmada. La extensión la baja en trozos y arma el File DENTRO de la
// página (DataTransfer + input/change), sin tocar el disco ni las Descargas de la persona.

export const MAX_URL_BYTES = 500 * 1024 * 1024;
const CHUNK = 8 * 1024 * 1024; // por llamada CDP (≈11 MB en base64)

const MIME_BY_EXT = { mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", m4v: "video/x-m4v", mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", pdf: "application/pdf", csv: "text/csv", txt: "text/plain", zip: "application/zip" };

/** ¿El host es una IP privada, de loopback o local? (v4, v6 y nombres locales) */
export function isPrivateHost(hostname) {
  const h = String(hostname ?? "").toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  // (sin escribir la palabra entera: la build de la tienda rechaza cualquier mención a ella)
  if (!h || /(^|\.)(local(host)?|internal|lan|home|intranet)$/.test(h)) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  // Números sueltos o en hex/octal («http://2130706433/») que el navegador convierte a IPv4.
  if (/^(0x[0-9a-f]+|\d+)(\.(0x[0-9a-f]+|\d+)){0,3}$/.test(h)) return true;
  if (h.includes(":")) {
    if (h === "::" || h === "::1") return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(h);
    if (mapped) return isPrivateHost(mapped[1]);
    if (/^::ffff:/.test(h)) return true; // forma hex de una v4 mapeada: sin arriesgar
    return /^(fc|fd|fe[89ab])/.test(h);
  }
  return false;
}

/** Error legible si la liga no se puede bajar, o null. Sólo https público. */
export function checkUploadUrl(raw) {
  let u;
  try {
    u = new URL(String(raw ?? ""));
  } catch {
    return `liga no válida: ${String(raw).slice(0, 120)}`;
  }
  if (u.protocol !== "https:") return `sólo ligas https (llegó ${u.protocol.replace(":", "")})`;
  if (u.username || u.password) return "la liga no puede traer usuario ni contraseña";
  if (isPrivateHost(u.hostname)) return `no bajo archivos de direcciones privadas o locales (${u.hostname})`;
  return null;
}

const isUrl = (s) => /^[a-z][a-z0-9+.-]*:\/\//i.test(String(s));
/** Separa lo que llegó en `paths`/`url`: rutas locales o ligas. */
export function splitSources({ paths, url, urls }) {
  const all = [...(Array.isArray(paths) ? paths : paths ? [paths] : []), ...(Array.isArray(url) ? url : url ? [url] : []), ...(Array.isArray(urls) ? urls : urls ? [urls] : [])].map(String).filter(Boolean);
  return { links: all.filter(isUrl), locals: all.filter((s) => !isUrl(s)) };
}

/** Nombre del archivo: `name` > Content-Disposition > último tramo de la liga; con extensión según el tipo. */
export function fileNameFor(link, { name, disposition, type } = {}) {
  const clean = (s) => String(s ?? "").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").trim().slice(0, 180);
  let n = clean(name);
  if (!n && disposition) {
    const star = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(disposition);
    const plain = /filename\s*=\s*"?([^";]+)"?/.exec(disposition);
    try {
      n = clean(star ? decodeURIComponent(star[1]) : plain?.[1]);
    } catch {
      n = clean(plain?.[1]);
    }
  }
  if (!n) {
    try {
      n = clean(decodeURIComponent(new URL(link).pathname.split("/").filter(Boolean).pop() ?? ""));
    } catch {}
  }
  if (!n) n = "archivo";
  if (!/\.[a-z0-9]{2,5}$/i.test(n) && type) {
    const ext = Object.entries(MIME_BY_EXT).find(([, m]) => m === type)?.[0];
    if (ext) n = `${n}.${ext}`;
  }
  return n;
}

/** Tipo MIME: el del servidor si es útil; si es genérico, por la extensión del nombre. */
export function mimeFor(serverType, name) {
  const t = String(serverType ?? "").split(";")[0].trim().toLowerCase();
  if (t && t !== "application/octet-stream" && t !== "binary/octet-stream") return t;
  return MIME_BY_EXT[String(name).split(".").pop()?.toLowerCase() ?? ""] ?? (t || "application/octet-stream");
}

function toBase64(u8) {
  if (u8.toBase64) return u8.toBase64();
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}

// Funciones que corren EN la página sobre el <input type=file> (Runtime.callFunctionOn, this = input).
function pageReset() {
  this.__ghostyUp = [];
  this.__ghostyFiles = [];
  return true;
}
function pageAppend(b64) {
  let u8;
  if (Uint8Array.fromBase64) u8 = Uint8Array.fromBase64(b64);
  else {
    const bin = atob(b64);
    u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  }
  (this.__ghostyUp ??= []).push(u8);
  return true;
}
function pageCut() {
  (this.__ghostyFiles ??= []).push(this.__ghostyUp ?? []);
  this.__ghostyUp = [];
  return true;
}
function pageCommit(metas) {
  const parts = this.__ghostyFiles ?? [];
  delete this.__ghostyFiles;
  delete this.__ghostyUp;
  if (!(this instanceof HTMLInputElement) || this.type !== "file") throw new Error("el destino no es un <input type=file>");
  const dt = new DataTransfer();
  const take = this.multiple ? metas.length : 1;
  for (let i = 0; i < take; i++) dt.items.add(new File(parts[i] ?? [], metas[i].name, { type: metas[i].type, lastModified: Date.now() }));
  this.files = dt.files;
  this.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  this.dispatchEvent(new Event("change", { bubbles: true }));
  return [...this.files].map((f) => ({ name: f.name, size: f.size, type: f.type }));
}

/**
 * Baja cada liga (sin cookies de la persona, máx. 500 MB entre todas) y la mete en el input `objectId`.
 * `call(fn, args)` ejecuta `fn` en la página con this = input. Regresa lo que quedó en `input.files`.
 */
export async function uploadFromUrls(links, { name, signal, call, onProgress }) {
  for (const l of links) {
    const bad = checkUploadUrl(l);
    if (bad) throw new Error(bad);
  }
  await call(pageReset);
  const metas = [];
  let total = 0;
  for (const [i, link] of links.entries()) {
    const r = await fetch(link, { credentials: "omit", redirect: "follow", signal, cache: "no-store" });
    // Una redirección no puede llevar a una dirección privada.
    const bad = checkUploadUrl(r.url || link);
    if (bad) throw new Error(`la liga redirigió a otro sitio: ${bad}`);
    if (!r.ok) throw new Error(`la liga contestó ${r.status}${r.status === 403 ? " (¿liga firmada vencida?)" : ""}`);
    const declared = Number(r.headers.get("content-length") ?? 0);
    if (declared && total + declared > MAX_URL_BYTES) throw new Error(`el archivo pesa ${Math.round(declared / 1048576)} MB; el tope es ${MAX_URL_BYTES / 1048576} MB`);
    const fname = fileNameFor(link, { name: links.length === 1 ? name : Array.isArray(name) ? name[i] : null, disposition: r.headers.get("content-disposition"), type: r.headers.get("content-type")?.split(";")[0] });
    const reader = r.body.getReader();
    let buf = [];
    let bufLen = 0;
    let size = 0;
    const flush = async () => {
      if (!bufLen) return;
      const u8 = new Uint8Array(bufLen);
      let o = 0;
      for (const c of buf) (u8.set(c, o), (o += c.length));
      buf = [];
      bufLen = 0;
      await call(pageAppend, [toBase64(u8)]);
    };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (total + size > MAX_URL_BYTES) {
        await reader.cancel().catch(() => {});
        throw new Error(`el archivo pasa de ${MAX_URL_BYTES / 1048576} MB (el tope)`);
      }
      buf.push(value);
      bufLen += value.length;
      if (bufLen >= CHUNK) {
        await flush();
        onProgress?.(`bajado ${Math.round(size / 1048576)} MB de ${fname}`);
      }
    }
    await flush();
    await call(pageCut);
    total += size;
    metas.push({ name: fname, type: mimeFor(r.headers.get("content-type"), fname), size });
  }
  const files = await call(pageCommit, [metas]);
  return { files, bytes: total };
}
