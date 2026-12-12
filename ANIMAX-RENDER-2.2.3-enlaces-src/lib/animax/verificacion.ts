// ─────────────────────────────────────────────────────────────
// ANIMAX 1.1.0 · VERIFICACIÓN REAL DE FUENTES DE VÍDEO
// ------------------------------------------------------------
// REGLA DE ORO del dueño: «No debe inventar enlaces ni afirmar
// que un vídeo funciona sin comprobarlo». Este módulo hace el
// sondeo HTTP que la carrera usaba para "coronar" ganadores:
//
//   GET {url}  ·  Range: bytes=0-1024  ·  timeout 6 s
//   UA móvil Chrome Android (el MISMO que usa el proxy /stream,
//   para que el sondeo vea lo que verá el reproductor)
//   Referer si viene (el del embed — el que el proxy reenviará)
//
// VALIDACIÓN POR MAGIC BYTES del cuerpo (no por Content-Type,
// que miente: un JSON de error de 42 bytes llega con "200 OK"):
//   · mp4  → "ftyp" en los bytes 4..8
//   · m3u8 → el cuerpo empieza con "#EXTM3U"
//   · webm → 0x1A 0x45 0xDF 0xA3 (EBML)
//   · mpd  → contiene "<MPD" en el primer KB
//   · MPEG-TS (segmentos HLS .ts) → byte de sincronía 0x47 al
//     inicio y en 188/376 — ES vídeo válido; se reporta como
//     formato "desconocido" + contenedor "ts" y ok:true
//   · HTML/texto o JSON (página/endpoint de error) → NO ok.
//
// Caché en RAM por URL (TTL 10 min, máx 500) + deduplicación de
// sondeos en vuelo. Cada sondeo alimenta las estadísticas y la
// memoria de fuentes (fiabilidad por dominio).
// ─────────────────────────────────────────────────────────────

import { Agent, fetch as undiciFetch } from "undici";
import { incrVerificacion } from "./estadisticas";
import { registrarExito, registrarFallo } from "./memoria-fuentes";

export type FormatoVideo = "mp4" | "m3u8" | "mpd" | "webm" | "desconocido";

export interface ResultadoVerificacion {
  ok: boolean;
  estadoHttp: number;
  tipoContenido: string;
  formato: FormatoVideo;
  /** true = los magic bytes del cuerpo confirman vídeo real. */
  magicOk: boolean;
  /** Contenedor extra detectado (hoy: "ts" para segmentos HLS). */
  contenedor?: "ts";
  /** Tamaño total del vídeo en bytes (de Content-Range/Length) o null. */
  tamanoTotal: number | null;
  /** Duración del sondeo en ms. */
  ms: number;
}

/** Resultado verificado para reutilizar (caché TTL 10 min). */
export const TOPE_MS = 6000;
const TTL_CACHE_MS = 10 * 60 * 1000;
const MAX_CACHE = 500;

/** UA móvil Chrome Android estándar — idéntico al del proxy /api/v1/stream
 *  (servidor-render) para que el sondeo replique las condiciones del
 *  reproductor lo máximo posible. */
const UA_MOVIL =
  "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Mobile Safari/537.36";

const agente = new Agent({
  maxHeaderSize: 262144, // CSP gigantes de algunos CDNs (mismo fix que http.ts)
  connections: 16,
  headersTimeout: 8000,
  bodyTimeout: 8000,
});

type InitConAgente = RequestInit & { dispatcher?: unknown };

/* ── Detección PURA (sin red) — exportada para pruebas ─────── */

function ascii(bytes: Uint8Array, desde: number, hasta: number): string {
  let salida = "";
  for (let i = desde; i < hasta && i < bytes.length; i++) salida += String.fromCharCode(bytes[i]);
  return salida;
}

/** ¿Empieza el cuerpo (tras BOM/espacios) con este texto ASCII? */
function empiezaCon(bytes: Uint8Array, texto: string): boolean {
  let i = 0;
  // saltar BOM UTF-8 y espacios/saltos iniciales
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) i = 3;
  while (i < bytes.length && (bytes[i] === 0x20 || bytes[i] === 0x0a || bytes[i] === 0x0d || bytes[i] === 0x09)) i++;
  for (let j = 0; j < texto.length; j++) {
    if (i + j >= bytes.length || bytes[i + j] !== texto.charCodeAt(j)) return false;
  }
  return true;
}

/**
 * Detecta el formato por MAGIC BYTES del cuerpo (primeros KB).
 * Puro y determinista: la pieza que impide coronar como "vídeo"
 * un JSON de error (caso real: vidcache.net `{"error":"Invalid
 * request (bad handoff)"}` con HTTP 200).
 */
export function detectarFormato(
  bytes: Uint8Array
): { formato: FormatoVideo; magicOk: boolean; contenedor?: "ts" } {
  if (bytes.length === 0) return { formato: "desconocido", magicOk: false };
  // mp4/mov: caja "ftyp" en bytes 4..8
  if (bytes.length >= 8 && ascii(bytes, 4, 8) === "ftyp") return { formato: "mp4", magicOk: true };
  // webm/mkv: EBML 0x1A45DFA3
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return { formato: "webm", magicOk: true };
  }
  // playlist HLS
  if (empiezaCon(bytes, "#EXTM3U")) return { formato: "m3u8", magicOk: true };
  // manifiesto DASH (XML puede traer decl. antes del root)
  if (ascii(bytes, 0, Math.min(bytes.length, 1024)).includes("<MPD")) {
    return { formato: "mpd", magicOk: true };
  }
  // segmento MPEG-TS: sync byte 0x47 cada 188 bytes
  if (bytes[0] === 0x47 && (bytes.length < 189 || bytes[188] === 0x47)) {
    return { formato: "desconocido", magicOk: true, contenedor: "ts" };
  }
  return { formato: "desconocido", magicOk: false };
}

/** Extrae el tamaño total de Content-Range ("bytes 0-1024/TOTAL") o Content-Length. */
export function tamanoDeCabeceras(
  contentRange: string | null,
  contentLength: string | null,
  estadoHttp: number
): number | null {
  if (contentRange) {
    const m = contentRange.match(/bytes\s+\d+-\d+\/(\d+|\*)/i);
    if (m && m[1] !== "*") {
      const n = parseInt(m[1], 10);
      if (Number.isFinite(n) && n >= 0) return n;
    }
    return null;
  }
  if (estadoHttp === 200 && contentLength) {
    const n = parseInt(contentLength, 10);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return null;
}

/**
 * Evalúa UNA respuesta HTTP ya hecha (sin red) — el corazón
 * testable de verificarFuente. `bytes` = primeros KB del cuerpo.
 */
export function evaluarRespuesta(
  estadoHttp: number,
  tipoContenido: string,
  bytes: Uint8Array,
  cabeceras: { contentRange?: string | null; contentLength?: string | null },
  ms: number
): ResultadoVerificacion {
  const ct = (tipoContenido || "").toLowerCase();
  const deteccion = detectarFormato(bytes);
  const tamanoTotal = tamanoDeCabeceras(
    cabeceras.contentRange ?? null,
    cabeceras.contentLength ?? null,
    estadoHttp
  );
  const base: ResultadoVerificacion = {
    ok: false,
    estadoHttp,
    tipoContenido: tipoContenido || "",
    formato: deteccion.formato,
    magicOk: deteccion.magicOk,
    ...(deteccion.contenedor ? { contenedor: deteccion.contenedor } : {}),
    tamanoTotal,
    ms: Math.max(0, Math.round(ms)),
  };
  // 1) HTTP sano: 200 (ok total) o 206 (rango parcial) — nada más.
  if (estadoHttp !== 200 && estadoHttp !== 206) return base;
  // 2) Content-Type que JAMÁS es vídeo: HTML (página de error del
  //    CDN) o JSON (endpoint de error tipo vidcache).
  if (/text\/html/i.test(ct) || /json/i.test(ct)) return base;
  // 3) MAGIC BYTES: el cuerpo debe ser de un formato de vídeo real.
  if (!deteccion.magicOk) return base;
  base.ok = true;
  return base;
}

/* ── Lectura protegida de los primeros bytes ───────────────── */

async function leerBytes(res: Response, max = 2048): Promise<Uint8Array> {
  const pedazos: Uint8Array[] = [];
  let total = 0;
  try {
    const lector = res.body?.getReader();
    if (!lector) return new Uint8Array(0);
    while (total < max) {
      const { done, value } = await lector.read();
      if (done) break;
      if (value && value.length > 0) {
        pedazos.push(value);
        total += value.length;
      }
    }
    try {
      await lector.cancel();
    } catch {
      /* el servidor ya cerró */
    }
  } catch {
    /* cuerpo ilegible: se evalúa lo leído */
  }
  try {
    await res.body?.cancel();
  } catch {
    /* drenado igual (conexión keep-alive) */
  }
  const salida = new Uint8Array(Math.min(total, max));
  let off = 0;
  for (const p of pedazos) {
    if (off >= salida.length) break;
    salida.set(p.subarray(0, salida.length - off), off);
    off += p.length;
  }
  return salida;
}

/* ── Caché de resultados por URL (TTL 10 min, máx 500) ─────── */

const cache = new Map<string, { exp: number; r: ResultadoVerificacion }>();
const enVuelo = new Map<string, Promise<ResultadoVerificacion>>();

export function cacheVerObtener(url: string): ResultadoVerificacion | null {
  const e = cache.get(url);
  if (!e) return null;
  if (Date.now() > e.exp) {
    cache.delete(url);
    return null;
  }
  return e.r;
}

function cacheVerGuardar(url: string, r: ResultadoVerificacion): void {
  cache.set(url, { exp: Date.now() + TTL_CACHE_MS, r });
  if (cache.size > MAX_CACHE) {
    const primera = cache.keys().next().value;
    if (primera) cache.delete(primera);
  }
}

/** Tamaño actual de la caché de verificaciones (para /tech/estado). */
export function cacheVerTamano(): number {
  return cache.size;
}

/** Invalida la caché de una URL (p. ej. tras un fallo del player). */
export function cacheVerInvalidar(url: string): void {
  cache.delete(url);
}

/* ── EL SONDEO ─────────────────────────────────────────────── */

/**
 * Verifica que una URL sirve VÍDEO DE VERDAD (magic bytes). No
 * lanza nunca: cualquier fallo de red devuelve ok:false con
 * estadoHttp 0. Resultado cacheado 10 min por URL.
 */
export async function verificarFuente(url: string, ref?: string): Promise<ResultadoVerificacion> {
  if (!url || !/^https?:\/\//i.test(url)) {
    return {
      ok: false,
      estadoHttp: 0,
      tipoContenido: "",
      formato: "desconocido",
      magicOk: false,
      tamanoTotal: null,
      ms: 0,
    };
  }
  const cacheado = cacheVerObtener(url);
  if (cacheado) return cacheado;
  const enMarcha = enVuelo.get(url);
  if (enMarcha) return enMarcha;

  const tarea = sondear(url, ref).then((r) => {
    // estadísticas + memoria de fuentes (solo sondeos reales)
    incrVerificacion(r.ok, r.ms);
    if (r.ok) registrarExito(url, r.ms);
    else registrarFallo(url);
    cacheVerGuardar(url, r);
    return r;
  });
  enVuelo.set(url, tarea);
  try {
    return await tarea;
  } finally {
    enVuelo.delete(url);
  }
}

async function sondear(url: string, ref?: string): Promise<ResultadoVerificacion> {
  const t0 = Date.now();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TOPE_MS);
  try {
    const opts: InitConAgente = {
      method: "GET",
      redirect: "follow",
      signal: ctrl.signal,
      dispatcher: agente,
      headers: {
        "User-Agent": UA_MOVIL,
        Accept: "*/*",
        Range: "bytes=0-1024",
        "Accept-Language": "es-419,es;q=0.9,en;q=0.6",
        ...(ref ? { Referer: ref } : {}),
      },
    };
    const res = (await undiciFetch(
      url,
      opts as unknown as Parameters<typeof undiciFetch>[1]
    )) as unknown as Response;
    const bytes = await leerBytes(res);
    return evaluarRespuesta(
      res.status,
      res.headers.get("content-type") || "",
      bytes,
      {
        contentRange: res.headers.get("content-range"),
        contentLength: res.headers.get("content-length"),
      },
      Date.now() - t0
    );
  } catch {
    // timeout / DNS / TLS / conexión rechazada: enlace muerto para
    // el reproductor también — honesto, sin inventar.
    return {
      ok: false,
      estadoHttp: 0,
      tipoContenido: "",
      formato: "desconocido",
      magicOk: false,
      tamanoTotal: null,
      ms: Date.now() - t0,
    };
  } finally {
    clearTimeout(t);
  }
}

/** ¿Una lista de resultados contiene alguno verificado ok? (helper). */
export function algunoVerificado(rs: ResultadoVerificacion[]): boolean {
  return rs.some((r) => r.ok);
}
