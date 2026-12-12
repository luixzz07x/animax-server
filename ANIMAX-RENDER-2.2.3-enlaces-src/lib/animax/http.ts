// ─────────────────────────────────────────────────────────────
// ANIMAX · Cliente HTTP para scraping:
//  - Timeout duro por petición (AbortController)
//  - Headers rotatorios de navegador (anti-Cloudflare básico)
//  - Reintentos con backoff exponencial
//  - NUNCA lanza: devuelve null y el registro hace failover
// ─────────────────────────────────────────────────────────────

import { Agent, fetch as undiciFetch } from "undici";
import { execFile } from "child_process";
import tuning from "./fuentes.json";

const TUN = (tuning as unknown as { tuning: Record<string, number> }).tuning;

const agente = new Agent({
  // 256 KB de cabeceras: AnimeGratis devuelve CSP de ~20 KB y el fetch
  // nativo de Node lanza HeadersOverflowError (bun no, por eso los tests
  // directos con bun sí funcionaban). Render/VPS usan Node → mismo fix.
  maxHeaderSize: 262144,
  // 32 conexiones: en máquinas con poca RAM (4 GB) 64 conexiones vivas
  // con scraping en paralelo + streaming pueden acumular demasiada
  // memoria; 32 sigue cubriendo el máximo teórico (8 fuentes × 4 términos).
  connections: 32,
  headersTimeout: 15_000,
  bodyTimeout: 20_000,
});

interface RespuestaHttpMin {
  ok: boolean;
  status: number;
  text(): Promise<string>;
}

const USER_AGENTS = [
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.3 Safari/605.1.15",
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:123.0) Gecko/20100101 Firefox/123.0",
];

let uaIdx = 0;
/** UA rotatoria exportada (la usan los extractores para verificar links). */
export function siguienteUA(): string {
  uaIdx = (uaIdx + 1) % USER_AGENTS.length;
  return USER_AGENTS[uaIdx];
}

// ── v10 · PERFILES DE HUELLA COHERENTES (anti-anti-bot) ─────────
// BUG v9: el UA rotaba (Chrome/Safari/Firefox) pero sec-ch-ua decía
// SIEMPRE "Chromium 122" → un UA de Safari/Firefox con cabeceras
// Client-Hints de Chrome es una huella de bot OBVIA que Cloudflare
// marca al instante. Ahora cada petición usa un PERFIL completo y
// coherente: UA + sec-ch-ua + plataforma + Accept del navegador real.

interface PerfilHuella {
  ua: string;
  /** Client-Hints; vacío para Safari/Firefox (NO los envían: enviarlos
   *   sería otra incoherencia detectable). */
  ch?: Record<string, string>;
  plataforma: string;
}

const PERFILES: PerfilHuella[] = [
  {
    ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    ch: {
      "sec-ch-ua": '"Chromium";v="131", "Not_A Brand";v="24", "Google Chrome";v="131"',
      "sec-ch-ua-mobile": "?0",
      "sec-ch-ua-platform": '"Windows"',
    },
    plataforma: "windows",
  },
  {
    ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
    ch: {
      "sec-ch-ua": '"Chromium";v="130", "Not_A Brand";v="24", "Google Chrome";v="130"',
      "sec-ch-ua-mobile": "?0",
      "sec-ch-ua-platform": '"macOS"',
    },
    plataforma: "macos",
  },
  {
    ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15",
    plataforma: "macos",
  },
  {
    ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0",
    plataforma: "windows",
  },
  {
    ua: "Mozilla/5.0 (X11; Linux x86_64; rv:129.0) Gecko/20100101 Firefox/129.0",
    plataforma: "linux",
  },
];

let perfilIdx = Math.floor(Math.random() * PERFILES.length);
/** PERFIL COHERENTE rotatorio: UA + Client-Hints que CASAN entre sí. */
export function siguientePerfil(): PerfilHuella {
  perfilIdx = (perfilIdx + 1) % PERFILES.length;
  return PERFILES[perfilIdx];
}

// ── v10 · COOKIE JAR por dominio (sesiones + cf_clearance) ───────
// Muchas fuentes fijan una cookie de sesión en la 1ª visita y la
// esperan en la 2ª (o Cloudflare entrega un cf_clearance tras el
// desafío JS que undici NO puede resolver — pero las cookies normales
// sí se acumulan y suben la tasa de paso en los mirror con protección
// suave). El jar vive en memoria, se limpia solo (TTL 30 min).

const jarCookies = new Map<string, { galletas: Map<string, string>; exp: number }>();
const TTL_GALLETA_MS = 30 * 60 * 1000;

function claveJar(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function leerGalletas(url: string): Record<string, string> {
  const k = claveJar(url);
  if (!k) return {};
  const entrada = jarCookies.get(k);
  if (!entrada) return {};
  if (Date.now() > entrada.exp) {
    jarCookies.delete(k);
    return {};
  }
  return Object.fromEntries(entrada.galletas);
}

function guardarGalletas(url: string, crudas: string[] | undefined | null): void {
  if (!crudas || crudas.length === 0) return;
  const k = claveJar(url);
  if (!k) return;
  let entrada = jarCookies.get(k);
  if (!entrada || Date.now() > entrada.exp) {
    entrada = { galletas: new Map(), exp: Date.now() + TTL_GALLETA_MS };
    jarCookies.set(k, entrada);
  }
  for (const cruda of crudas) {
    const par = cruda.split(";")[0];
    const eq = par.indexOf("=");
    if (eq <= 0) continue;
    const nombre = par.slice(0, eq).trim();
    const valor = par.slice(eq + 1).trim();
    if (!nombre || /Expires=|Max-Age=|Path=|Domain=|SameSite=/i.test(nombre)) continue;
    if (valor.length > 512) continue; // no acumular basura
    entrada.galletas.set(nombre, valor);
  }
  // tope del jar: 200 dominios (LRU aproximado)
  if (jarCookies.size > 200) {
    const primera = jarCookies.keys().next().value;
    if (primera) jarCookies.delete(primera);
  }
}

/** Cabecera Cookie a partir del jar ("a=1; b=2" o ""). */
function cabeceraGalletas(url: string): string {
  const g = leerGalletas(url);
  const pares = Object.entries(g).map(([n, v]) => `${n}=${v}`);
  return pares.join("; ");
}

// ── Reescritura de dominios vivos ("siempre reproduce") ──────
// Mapa en memoria dominioMuerto → dominioVivo. Lo alimenta salud.ts
// desde la tabla FuenteViva (job de verificación cada 10 min): si
// tioanime.com cae y se descubre que tioanime.net vive, TODA petición
// HTTP se reescribe al vuelo y los scrapers siguen funcionando sin
// editar fuentes.json. Vive AQUÍ (y no en salud.ts) para evitar la
// dependencia circular salud→http→salud.

const dominiosVivos = new Map<string, string>();

/** Sustituye el mapa de reescritura (clave/valor = dominios sin www,
 *  minúsculas). Entradas identidad (a→a) se ignoran. */
export function actualizarDominiosVivos(mapa: Record<string, string>): void {
  dominiosVivos.clear();
  for (const [de, a] of Object.entries(mapa ?? {})) {
    const origen = String(de).trim().toLowerCase();
    const destino = String(a ?? "").trim().toLowerCase();
    if (!origen || !destino || origen === destino) continue;
    dominiosVivos.set(origen, destino);
  }
}

/** Reescribe una URL a su dominio vivo si procede (conserva esquema,
 *  puerto, ruta y query; respeta el prefijo www.). NUNCA lanza. */
export function reescrirUrl(url: string): string {
  if (!url || dominiosVivos.size === 0) return url;
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    const vivo = dominiosVivos.get(host.replace(/^www\./, ""));
    if (!vivo) return url;
    u.hostname = host.startsWith("www.") ? `www.${vivo}` : vivo;
    return u.toString();
  } catch {
    return url;
  }
}

const reintentos = TUN.reintentosHttp ?? 2;

export interface OpcionesHttp {
  timeoutMs?: number;
  referer?: string;
  headers?: Record<string, string>;
  /** 0 = un solo intento (útil para endpoints que Cloudflare bloquea
   *  siempre: reintentar solo añade latencia). Por defecto tuning. */
  reintentos?: number;
  /** false = no intentar el fallback vía curl del sistema (fase
   *  encuentra-todo): para llamadas rápidas donde no hace falta. */
  curl?: boolean;
}

type IntentoHttp =
  | { tipo: "ok"; res: RespuestaHttpMin }
  | { tipo: "bloqueado"; status: number }
  | { tipo: "fallo" };

async function intentoUnico(url: string, op: OpcionesHttp): Promise<IntentoHttp> {
  url = reescrirUrl(url); // dominio muerto → dominio vivo conocido
  // v10 · PERFIL COHERENTE: UA + Client-Hints del mismo navegador +
  // cookies del jar (sesión/CF ya negociadas) en una sola huella.
  const perfil = siguientePerfil();
  const galletas = cabeceraGalletas(url);
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), op.timeoutMs ?? 8000);
  try {
    const res = (await undiciFetch(url, {
      method: "GET",
      signal: ctrl.signal,
      redirect: "follow",
      dispatcher: agente,
      headers: {
        "User-Agent": perfil.ua,
        "Accept-Language": "es-ES,es;q=0.9,en;q=0.6",
        Accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
        // v9 · ANTI-PROTECCIÓN: huella de navegador completa
        "Upgrade-Insecure-Requests": "1",
        "Sec-Fetch-Dest": "document",
        "Sec-Fetch-Mode": "navigate",
        "Sec-Fetch-Site": op.referer ? "same-origin" : "none",
        "Sec-Fetch-User": "?1",
        ...(perfil.ch ?? {}), // v10: SOLO si el navegador real las envía
        ...(galletas ? { Cookie: galletas } : {}),
        ...(op.referer ? { Referer: op.referer } : {}),
        ...(op.headers ?? {}),
      },
    })) as unknown as RespuestaHttpMin;
    // v10 · cookie jar: se acumulan las Set-Cookie para la próxima
    try {
      const hs = (res as unknown as {
        headers?: { getSetCookie?: () => string[]; get?: (k: string) => string | null };
      }).headers;
      const lista =
        hs?.getSetCookie?.() ??
        (hs?.get?.("set-cookie") ? [hs.get("set-cookie") as string] : null);
      guardarGalletas(url, lista);
    } catch {
      /* el jar es opcional */
    }
    if (!res.ok) {
      if (res.status === 403 || res.status === 429 || res.status === 503) {
        return { tipo: "bloqueado", status: res.status };
      }
      return { tipo: "fallo" };
    }
    return { tipo: "ok", res };
  } catch {
    return { tipo: "fallo" };
  } finally {
    clearTimeout(t);
  }
}

/** GET que nunca lanza. Devuelve el HTML/JSON crudo o null. */
export async function obtenerHttp(url: string, op: OpcionesHttp = {}): Promise<string | null> {
  const max = op.reintentos ?? reintentos;
  for (let i = 0; i <= max; i++) {
    const intento = await intentoUnico(url, op);
    if (intento.tipo === "ok") {
      try {
        return await intento.res.text();
      } catch {
        return null;
      }
    }
    // v9 · 403/429/503 (anti-bot): directo a curl, sin reintentos
    if (intento.tipo === "bloqueado" && op.curl !== false) {
      return await obtenerViaCurl(url, op);
    }
    // backoff exponencial: 400ms · 800ms · 1600ms…
    await new Promise((r) => setTimeout(r, 400 * Math.pow(2, i)));
  }
  // FALLBACK CURL (fase encuentra-todo): Cloudflare bloquea el fingerprint
  // TLS de undici en algunos sitios (doramasflix.co: fetch→403, curl→200).
  // curl usa el OpenSSL del sistema y pasa. Solo se prueba cuando todo lo
  // demás falló, para no frenar el caso normal.
  if (op.curl !== false) return await obtenerViaCurl(url, op);
  return null;
}

/** POST que nunca lanza (para endpoints AJAX tipo monoschinos.net).
 *  body puede ser string ya codificado (a=1&b=2) o un objeto. */
export async function postHttp(
  url: string,
  body: Record<string, string> | string,
  op: OpcionesHttp = {}
): Promise<string | null> {
  const datos =
    typeof body === "string"
      ? body
      : Object.entries(body)
          .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
          .join("&");
  const max = op.reintentos ?? 1;
  for (let i = 0; i <= max; i++) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), op.timeoutMs ?? 12000);
    try {
      const res = (await undiciFetch(url, {
        method: "POST",
        signal: ctrl.signal,
        redirect: "follow",
        dispatcher: agente,
        headers: {
          "User-Agent": siguienteUA(),
          "Accept-Language": "es-ES,es;q=0.9,en;q=0.6",
          Accept: "text/javascript, application/javascript, application/ecmascript, */*; q=0.01",
          "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          "X-Requested-With": "XMLHttpRequest",
          ...(op.referer ? { Referer: op.referer } : {}),
          ...(op.headers ?? {}),
        },
        body: datos,
      })) as unknown as RespuestaHttpMin;
      if (res.ok) return await res.text();
    } catch {
      /* reintenta */
    } finally {
      clearTimeout(t);
    }
    await new Promise((r) => setTimeout(r, 500 * Math.pow(2, i)));
  }
  return null;
}

/** GET vía binario curl del sistema (fingerprint TLS distinto). */
async function obtenerViaCurl(url: string, op: OpcionesHttp): Promise<string | null> {
  url = reescrirUrl(url); // dominio muerto → dominio vivo conocido
  if (!/^https?:\/\//.test(url)) return null;
  const perfil = siguientePerfil(); // v10: huella coherente también aquí
  const galletas = cabeceraGalletas(url);
  const args = [
    "-sL", "--max-time", String(op.timeoutMs ? Math.ceil(op.timeoutMs / 1000) + 3 : 12),
    "--http2",
    "-A", perfil.ua,
    "-H", "Accept-Language: es-ES,es;q=0.9,en;q=0.6",
    "-H", "Accept: text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
    "-H", "Upgrade-Insecure-Requests: 1",
    "-H", "Sec-Fetch-Dest: document",
    "-H", "Sec-Fetch-Mode: navigate",
    "-H", "Sec-Fetch-Site: none",
  ];
  for (const [k, v] of Object.entries(perfil.ch ?? {})) args.push("-H", `${k}: ${v}`);
  if (galletas) args.push("-H", `Cookie: ${galletas}`);
  // v2.2 · headers custom del caller (api firmada de la plataforma
  // netpop: lang/currentTime/sign/aesKey) — antes se ignoraban aquí
  // y el fallback curl perdía la firma → 403 "timestamp empty".
  for (const [k, v] of Object.entries(op.headers ?? {})) {
    if (k === "User-Agent") continue; // el perfil ya manda el suyo
    args.push("-H", `${k}: ${v}`);
  }
  args.push("--compressed");
  if (op.referer) args.push("-H", `Referer: ${op.referer}`);
  args.push(url);
  return new Promise((resolve) => {
    execFile("curl", args, { timeout: 20000, maxBuffer: 12 * 1024 * 1024 }, (err, stdout) => {
      if (err || !stdout || stdout.length < 50) return resolve(null);
      if (/just a moment|cf-mitigated|_cf_chl/i.test(stdout.slice(0, 4000))) return resolve(null);
      resolve(stdout);
    });
  });
}

/** GET binario (para proxy de streaming). Nunca lanza. */
export async function obtenerStream(
  url: string,
  op: OpcionesHttp = {}
): Promise<{ res: RespuestaHttpMin } | null> {
  const intento = await intentoUnico(url, { timeoutMs: 15000, ...op });
  return intento.tipo === "ok" ? { res: intento.res } : null;
}

/** HEAD con timeout para medir latencia de servidores de video.
 *  Solo cuenta si el servidor responde OK (un 403 rápido = servidor roto). */
export async function latenciaMs(url: string, referer?: string): Promise<number | null> {
  url = reescrirUrl(url); // dominio muerto → dominio vivo conocido
  const inicio = Date.now();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 4000);
  try {
    const res = await fetch(url, {
      method: "HEAD",
      signal: ctrl.signal,
      headers: {
        "User-Agent": siguienteUA(),
        ...(referer ? { Referer: referer } : {}),
      },
    });
    if (!res.ok) return null;
    return Date.now() - inicio;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

// ── Utilidades de normalización ──────────────────────────────

/** Normaliza un título para deduplicación entre fuentes.
 *  v3: los numerales romanos de temporada se convierten a su número
 *  ("Tensei shitara Ken deshita II" = "… 2"), y "2nda", "2nd", "parte 2"
 *  también se reducen al número — así el dedupe une las variantes de
 *  temporada de todas las fuentes en una sola ficha. */
export function normalizarTitulo(t: string): string {
  return (
    t
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/\(.*?\)|\[.*?\]/g, "")
      // "season 2" / "temporada 2" / "2nd" / "2nda" / "parte 2" / el numeral
      // romano final ("… II") y el número de temporada suelto ("… 2") se
      // borran TODOS: el anime es el mismo y el dedupe lo une (la ficha
      // lista todos sus episodios). "… 8" (ep en el título) también se
      // quita: los números cortos al final suelen ser cap/temporada.
      .replace(/\b(temporada|season|s)\s*(\d+)\b/g, " ")
      .replace(/\b(\d{1,2})(nd|nda|st|sta|rd|th)\b/g, " ")
      .replace(/\b(part|parte)\s*(\d+)\b/g, " ")
      // número/romano de temporada en cualquier posición tras el título
      // base ("… II 8", "… II", "… 2"): se borra el número final primero
      // y luego el romano que queda al final (dos pasadas por si hay más)
      .replace(/\s+\d{1,3}\s*$/g, " ")
      .replace(/\s+(x|ix|viii|vii|vi|v|iv|iii|ii|i)\s*$/g, " ")
      .replace(/\s+\d{1,3}\s*$/g, " ")
      // sufijos de idioma y temporada de latanime: "one piece latino",
      // "one piece castellano", "… temporada" → base del título
      .replace(/\s+(latino|castellano|sub\s?espa?n?ol|subtitulado|sub)\b/g, " ")
      .replace(/\s+temporada\s*$/g, " ")
      .replace(/\s+(season|s)\s*$/g, " ")
      // año entre paréntesis o pegado al final ("rayearth 2026") y
      // "capitulo 4" del feed de latanime: fuera para el dedupe
      .replace(/\s+(19|20)\d{2}\s*$/g, " ")
      .replace(/\s+capitulo\s+(\d{1,4}\s*)+$/g, " ")
      .replace(/\s+capitulo\s*$/g, " ")
      .replace(/\b(tv|ova|ona|especial|movie|pelicula|movie|part)\b/g, " ")
      .replace(/[^a-z0-9\s]/g, "")
      .replace(/\s+/g, " ")
      .trim()
  );
}

/* ═══════════════════════════════════════════════════════════
 * TEMPORADAS · fix "Rent a Girlfriend" (v5)
 * normalizarTitulo BORRA los marcadores de temporada ("… 2",
 * "… 3rd Season", "… Temporada 2") para unir variantes del mismo
 * nombre, pero eso fusionaba TEMPORADAS DISTINTAS en una sola
 * ficha y el usuario siempre abría "otro Rent a Girlfriend".
 * Estas helpers extraen la temporada ANTES de normalizar.
 * ═══════════════════════════════════════════════════════════ */

const ROMANOS: Record<string, number> = {
  i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10,
};

/** Número de temporada EXPLÍCITO de un título crudo (0 = sin marca).
 *  "Rent a Girlfriend 2" → 2 · "… 3rd Season" → 3 · "… Temporada 2" → 2
 *  "… T3" → 3 · "… II" → 2 · "Kanojo… T1 y T2" (pack) → 0. */
export function numeroTemporada(t: string): number {
  const s = (t || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\(.*?\)|\[.*?\]/g, " ");
  if (!s) return 0;
  // Packs multi-temporada ("t1 y t2", "s1 and s2"): sin temporada.
  if (/\b[ts]\d\s*(y|and|&|,)\s*[ts]\d\b/.test(s)) return 0;
  const patrones: { re: RegExp; g: number }[] = [
    { re: /\b(temporada|season|temp)\s*(\d{1,2})\b/, g: 2 },
    { re: /\b(\d{1,2})(nd|nda|st|sta|rd|ra|th|va)\b/, g: 1 },
    { re: /\b[ts](\d{1,2})\b/, g: 1 },
    { re: /\b(parte|part)\s*(\d{1,2})\b/, g: 2 },
    { re: /\s(x|ix|viii|vii|vi|v|iv|iii|ii|i)\s*$/, g: 1 },
    // v7 · número final SOLO si no forma parte del título: "Kaiju No. 8",
    // "Gate 7", "Route 0"… NO son temporadas. Se excluye si el número
    // va pegado a un "no/n°/#" o a una palabra con punto final (abreviatura).
    {
      re: ((): RegExp => {
        try {
          // lookbehind de longitud variable (V8 lo soporta)
          return new RegExp("(?<!\\b(?:no|n°|nº|#|vol|cap)\\.?\\s{0,2})\\s(\\d{1,2})\\s*$", "i");
        } catch {
          return /\s(\d{1,2})\s*$/;
        }
      })(),
      g: 1,
    },
  ];
  for (const { re, g } of patrones) {
    const m = s.match(re);
    if (m) {
      const val = g === 1 && ROMANOS[m[1]] !== undefined ? ROMANOS[m[1]] : parseInt(m[g], 10);
      if (Number.isFinite(val) && val >= 1 && val <= 30) return val;
    }
  }
  return 0;
}

/** Quita los marcadores de temporada de un título crudo (para
 *  buscar alias/patrones sobre el nombre base). */
export function sinMarcadorTemporada(t: string): string {
  return (t || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\(.*?\)|\[.*?\]/g, " ")
    .replace(/\b(temporada|season|temp)\s*\d{1,2}\b/gi, " ")
    .replace(/\b\d{1,2}(nd|nda|st|sta|rd|ra|th|va)\b/gi, " ")
    .replace(/\b[ts]\d{1,2}\b/gi, " ")
    .replace(/\b(parte|part)\s*\d{1,2}\b/gi, " ")
    .replace(/\s+(x|ix|viii|vii|vi|v|iv|iii|ii|i)\s*$/i, " ")
    .replace(/(?<!\b(?:no|n°|nº|#|vol|cap)\.?\s{0,2})\s\d{1,2}\s*$/i, " ")
    // v7 · huérfanos tras quitar el ordinal: "… Season" / "… Temporada"
    // / "… Capitulo" / "… ·" — el marcador sin número no aporta nada.
    .replace(/\s*\b(temporada|season|temp|capitulo|cap|episodio|ep)\s*$/i, " ")
    .replace(/[\s·\-–—:|]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Extrae el dominio de una URL. */
export function dominioDe(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** Convierte URL relativa en absoluta respecto a la fuente. */
export function absoluta(url: string, base: string): string {
  if (!url) return "";
  try {
    return new URL(url, base.endsWith("/") ? base : base + "/").toString();
  } catch {
    return url;
  }
}
