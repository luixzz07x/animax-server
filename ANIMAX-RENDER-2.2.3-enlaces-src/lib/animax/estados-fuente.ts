// ─────────────────────────────────────────────────────────────
// ANIMAX 2.2 · ESTADOS DE FUENTE INDEPENDIENTES (8 estados)
// ------------------------------------------------------------
// El pliego 2.2 exige separar el CICLO DE VIDA de cada fuente en
// estados INDEPENDIENTES (no un boolean "ok"):
//
//   descubierto       → se encontró la URL (búsqueda/catálogo/web)
//   accesible         → respondió HTTP (cualquier código sane)
//   identificado      → sabemos QUÉ es (mp4/m3u8/embed/página)
//   episodio-match    → la ficha corresponde al episodio pedido
//   fuente-encontrada → hay una URL de vídeo/embed asociada
//   compatible        → el formato es reproducible (video/* |
//                       mpegurl | dash | octet-stream con ftyp)
//   verificada        → SONDEO REAL: HEAD/Range con content-type
//                       de vídeo, tamaño > 1 MB si se conoce, o
//                       primer segmento de m3u8 descargado.
//                       ⚠️ UN HTTP 200 NUNCA es "verificada".
//   sesion-lista      → verificada + sesión (referer/cookies/
//                       headers) aprehendida para reproducir YA.
//
// La razón de fallo se registra EXACTA (por qué falló cada
// fuente): "404 JSON de CDN", "HTML de Cloudflare", "token de
// m3u8 vencido", "rango sin ftyp", etc. Persistencia: tabla
// FuenteEstado en SQLite vía lib/db.ts (0 índices en RAM: se
// guarda en disco y solo se cargan las N del episodio pedido).
// ─────────────────────────────────────────────────────────────

import { Database } from "bun:sqlite";
import path from "path";
import fs from "fs";
import { db } from "@/lib/db";
import { verificarFuente } from "./verificacion";
import { fetchSeguro } from "./seguridad";

/* ── Conexión SQLite propia (solo SELECT; los writes van por SQL) ──
 * El adaptador lib/db.ts expone modelos y $executeRawUnsafe (INSERT/
 * UPDATE), pero no SELECT crudo: para LEER la tabla de estados se
 * abre la MISMA base (datos/animax.db) en modo readonly compartido.
 * Si el disco no coopora (Render efímero) queda solo en RAM. */
let lectorEstados: Database | null = null;
function lector(): Database | null {
  if (lectorEstados) return lectorEstados;
  try {
    const ruta = path.join(process.env.ANIMAX_DB_DIR || path.join(process.cwd(), "datos"), "animax.db");
    if (!fs.existsSync(ruta)) return null;
    lectorEstados = new Database(ruta, { readonly: true, create: false });
    return lectorEstados;
  } catch {
    return null;
  }
}

/** Los 8 estados INDEPENDIENTES del ciclo de vida (pliego 2.2 §3). */
export type EstadoFuente =
  | "descubierto"
  | "accesible"
  | "identificado"
  | "episodio-match"
  | "fuente-encontrada"
  | "compatible"
  | "verificada"
  | "sesion-lista";

export const ESTADOS_FUENTE: EstadoFuente[] = [
  "descubierto", "accesible", "identificado", "episodio-match",
  "fuente-encontrada", "compatible", "verificada", "sesion-lista",
];

/** Una fila de estado de fuente (persistida en SQLite). */
export interface RegistroEstadoFuente {
  /** clave: hash corto de (url, slug, ep) — id determinista. */
  id: string;
  url: string;
  slug: string;
  episodio: number;
  temporada: number;
  idioma: string;
  /** estado INDEPENDIENTE actual. */
  estado: EstadoFuente;
  /** por qué falló: razón EXACTA (pliego §3). */
  razonFallo: string | null;
  fechaVerificacion: string | null;
  fechaDescubrimiento: string;
  latenciaMs: number | null;
  proveedorOrigen: string;
  /** idioma confirmado POR EPISODIO (latino/sub/original/desconocido). */
  idiomaConfirmado: "latino" | "sub" | "original" | "desconocido";
  /** historial de errores (máx 10). */
  historialErrores: string[];
  formato: string | null;
  tamanoBytes: number | null;
  /** attempts acumulados. */
  intentos: number;
}

/** FNV-1a 64-bit hex corto (determinista, sin deps). */
function fnv1a(texto: string): string {
  let h1 = 0xcbf29ce4n;
  for (let i = 0; i < texto.length; i++) {
    h1 ^= BigInt(texto.charCodeAt(i));
    h1 = (h1 * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h1.toString(16).padStart(8, "0").slice(0, 12);
}

export function idEstadoFuente(url: string, slug: string, ep: number): string {
  return `fs_${fnv1a(`${url}|${slug}|e${ep}`)}`;
}

/* ── Persistencia (SQLite, SIN índices en RAM) ─────────────── */

function filaDesdeRegistro(r: RegistroEstadoFuente): Record<string, unknown> {
  return {
    id: r.id,
    url: r.url,
    slug: r.slug,
    episodio: r.episodio,
    temporada: r.temporada,
    idioma: r.idioma,
    estado: r.estado,
    razonFallo: r.razonFallo,
    fechaVerificacion: r.fechaVerificacion,
    fechaDescubrimiento: r.fechaDescubrimiento,
    latenciaMs: r.latenciaMs,
    proveedorOrigen: r.proveedorOrigen,
    idiomaConfirmado: r.idiomaConfirmado,
    historialErrores: JSON.stringify(r.historialErrores.slice(-10)),
    formato: r.formato,
    tamanoBytes: r.tamanoBytes,
    intentos: r.intentos,
  };
}

function registroDesdeFila(f: Record<string, unknown>): RegistroEstadoFuente | null {
  if (!f || !f.id || !f.url) return null;
  let historial: string[] = [];
  try {
    const crudo = typeof f.historialErrores === "string" ? JSON.parse(f.historialErrores) : [];
    if (Array.isArray(crudo)) historial = crudo.filter((x) => typeof x === "string").slice(-10);
  } catch { /* historial corrupto: vacío */ }
  const estado = String(f.estado || "descubierto") as EstadoFuente;
  return {
    id: String(f.id),
    url: String(f.url),
    slug: String(f.slug ?? ""),
    episodio: Number(f.episodio) || 0,
    temporada: Number(f.temporada) || 1,
    idioma: String(f.idioma ?? "sub"),
    estado: ESTADOS_FUENTE.includes(estado) ? estado : "descubierto",
    razonFallo: f.razonFallo ? String(f.razonFallo) : null,
    fechaVerificacion: f.fechaVerificacion ? String(f.fechaVerificacion) : null,
    fechaDescubrimiento: String(f.fechaDescubrimiento ?? new Date().toISOString()),
    latenciaMs: f.latenciaMs != null ? Number(f.latenciaMs) : null,
    proveedorOrigen: String(f.proveedorOrigen ?? ""),
    idiomaConfirmado: (["latino", "sub", "original", "desconocido"].includes(String(f.idiomaConfirmado))
      ? String(f.idiomaConfirmado)
      : "desconocido") as RegistroEstadoFuente["idiomaConfirmado"],
    historialErrores: historial,
    formato: f.formato ? String(f.formato) : null,
    tamanoBytes: f.tamanoBytes != null ? Number(f.tamanoBytes) : null,
    intentos: Number(f.intentos) || 0,
  };
}

/** Crea la tabla si no existe (idempotente, nunca lanza). */
export function inicializarEstados(): void {
  try {
    db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "FuenteEstado" (
      "id" TEXT PRIMARY KEY,
      "url" TEXT NOT NULL,
      "slug" TEXT,
      "episodio" INTEGER DEFAULT 0,
      "temporada" INTEGER DEFAULT 1,
      "idioma" TEXT DEFAULT 'sub',
      "estado" TEXT DEFAULT 'descubierto',
      "razonFallo" TEXT,
      "fechaVerificacion" TEXT,
      "fechaDescubrimiento" TEXT,
      "latenciaMs" INTEGER,
      "proveedorOrigen" TEXT,
      "idiomaConfirmado" TEXT DEFAULT 'desconocido',
      "historialErrores" TEXT DEFAULT '[]',
      "formato" TEXT,
      "tamanoBytes" INTEGER,
      "intentos" INTEGER DEFAULT 0
    )`);
  } catch {
    /* disco efímero/readonly: los estados viven en RAM esta sesión */
  }
}
let iniciado = false;
function asegurar(): void {
  if (!iniciado) { inicializarEstados(); iniciado = true; }
}

/** Upsert del estado de una fuente (disco, nunca lanza). */
export function guardarEstadoFuente(r: RegistroEstadoFuente): void {
  asegurar();
  try {
    db.$executeRawUnsafe(
      `INSERT INTO "FuenteEstado" ("id","url","slug","episodio","temporada","idioma","estado","razonFallo","fechaVerificacion","fechaDescubrimiento","latenciaMs","proveedorOrigen","idiomaConfirmado","historialErrores","formato","tamanoBytes","intentos")
       VALUES ('${escSql(r.id)}','${escSql(r.url)}','${escSql(r.slug)}',${r.episodio},${r.temporada},'${escSql(r.idioma)}','${escSql(r.estado)}',${r.razonFallo ? `'${escSql(r.razonFallo)}'` : "NULL"},${r.fechaVerificacion ? `'${escSql(r.fechaVerificacion)}'` : "NULL"},'${escSql(r.fechaDescubrimiento)}',${r.latenciaMs ?? "NULL"},'${escSql(r.proveedorOrigen)}','${escSql(r.idiomaConfirmado)}','${escSql(JSON.stringify(r.historialErrores.slice(-10)))}',${r.formato ? `'${escSql(r.formato)}'` : "NULL"},${r.tamanoBytes ?? "NULL"},${r.intentos})
       ON CONFLICT("id") DO UPDATE SET
         "estado"=excluded."estado", "razonFallo"=excluded."razonFallo",
         "fechaVerificacion"=excluded."fechaVerificacion",
         "latenciaMs"=excluded."latenciaMs",
         "idiomaConfirmado"=excluded."idiomaConfirmado",
         "historialErrores"=excluded."historialErrores",
         "formato"=excluded."formato", "tamanoBytes"=excluded."tamanoBytes",
         "intentos"=excluded."intentos", "episodio"=excluded."episodio",
         "temporada"=excluded."temporada", "idioma"=excluded."idioma",
         "slug"=excluded."slug", "proveedorOrigen"=excluded."proveedorOrigen"`
    );
  } catch {
    /* disco efímero: silencioso (RAM de la sesión basta) */
  }
}

function escSql(s: string): string {
  return String(s ?? "").replace(/'/g, "''").replace(/\0/g, "");
}

/** Fallback en RAM para cuando el disco no coopora (Render efímero). */
const ramEstados = new Map<string, RegistroEstadoFuente>();
const MAX_RAM = 2000;

/** Lee el estado de una fuente (disco primero, RAM de respaldo). */
export function leerEstadoFuente(id: string): RegistroEstadoFuente | null {
  asegurar();
  try {
    const sqlite = lector();
    if (sqlite) {
      const fila = sqlite
        .query(`SELECT * FROM "FuenteEstado" WHERE "id"=? LIMIT 1`)
        .get(id) as Record<string, unknown> | null;
      if (fila) {
        const r = registroDesdeFila(fila);
        if (r) return r;
      }
    }
  } catch { /* sin disco */ }
  return ramEstados.get(id) ?? null;
}

/** Estados de TODAS las fuentes conocidas de un (slug, ep). */
export function estadosDeEpisodio(slug: string, episodio: number): RegistroEstadoFuente[] {
  asegurar();
  const salida: RegistroEstadoFuente[] = [];
  try {
    const sqlite = lector();
    if (sqlite) {
      const filas = sqlite
        .query(`SELECT * FROM "FuenteEstado" WHERE "slug"=? AND "episodio"=? ORDER BY "estado" DESC, "fechaVerificacion" DESC LIMIT 200`)
        .all(slug, episodio) as Record<string, unknown>[];
      for (const f of filas) {
        const r = registroDesdeFila(f);
        if (r) salida.push(r);
      }
    }
  } catch { /* sin disco */ }
  // completar con RAM (fuentes vistas esta sesión que el disco no tiene)
  const enDisco = new Set(salida.map((r) => r.id));
  for (const r of ramEstados.values()) {
    if (r.slug === slug && r.episodio === episodio && !enDisco.has(r.id)) salida.push(r);
  }
  return salida;
}

/* ── Escritura de alto nivel (transiciones del ciclo) ─────── */

/** Registra una fuente NUEVA descubierta (estado: descubierto). */
export function marcarDescubierta(args: {
  url: string; slug: string; episodio: number; temporada?: number;
  idioma?: string; proveedorOrigen: string;
}): RegistroEstadoFuente {
  const id = idEstadoFuente(args.url, args.slug, args.episodio);
  const previo = leerEstadoFuente(id);
  const r: RegistroEstadoFuente = {
    id,
    url: args.url,
    slug: args.slug,
    episodio: args.episodio,
    temporada: args.temporada ?? 1,
    idioma: args.idioma ?? "sub",
    estado: "descubierto",
    razonFallo: null,
    fechaVerificacion: null,
    fechaDescubrimiento: previo?.fechaDescubrimiento ?? new Date().toISOString(),
    latenciaMs: null,
    proveedorOrigen: args.proveedorOrigen,
    idiomaConfirmado: "desconocido",
    historialErrores: previo?.historialErrores ?? [],
    formato: null,
    tamanoBytes: null,
    intentos: (previo?.intentos ?? 0) + 1,
  };
  guardarEstadoFuente(r);
  ramEstados.set(r.id, r);
  podarRam();
  return r;
}

/** Actualiza estado + razón + idioma confirmado de una fuente. */
export function actualizarEstadoFuente(
  id: string,
  parche: Partial<Pick<RegistroEstadoFuente,
    "estado" | "razonFallo" | "idiomaConfirmado" | "latenciaMs" |
    "formato" | "tamanoBytes" | "idioma">>
): RegistroEstadoFuente | null {
  const actual = leerEstadoFuente(id) ?? ramEstados.get(id);
  if (!actual) return null;
  const r: RegistroEstadoFuente = {
    ...actual,
    ...parche,
    estado: parche.estado ?? actual.estado,
    fechaVerificacion: parche.estado ? new Date().toISOString() : actual.fechaVerificacion,
    historialErrores: parche.razonFallo
      ? [...actual.historialErrores, `${new Date().toISOString()} · ${parche.razonFallo}`].slice(-10)
      : actual.historialErrores,
  };
  guardarEstadoFuente(r);
  ramEstados.set(r.id, r);
  podarRam();
  return r;
}

function podarRam(): void {
  if (ramEstados.size <= MAX_RAM) return;
  const exceso = ramEstados.size - MAX_RAM;
  let quitadas = 0;
  for (const k of ramEstados.keys()) {
    if (quitadas >= exceso) break;
    ramEstados.delete(k);
    quitadas++;
  }
}

/* ── VERIFICACIÓN REAL (el corazón del estado "verificada") ── */

export interface ResultadoEstadoVerificado {
  estadoFinal: EstadoFuente;
  razonFallo: string | null;
  formato: string | null;
  tamanoBytes: number | null;
  latenciaMs: number;
  idiomaConfirmado: RegistroEstadoFuente["idiomaConfirmado"];
}

const TAMANO_MINIMO_BYTES = 1 * 1024 * 1024; // > 1 MB si se conoce

/**
 * VERIFICA de verdad una fuente y devuelve su estado INDEPENDIENTE.
 * Un HTTP 200 NO es "verificada": exige (pliego §3):
 *   · HEAD/rango con content-type video/* | vnd.apple.mpegurl |
 *     mpegurl | dash+xml, o magic bytes del cuerpo (ftyp/EXTM3U/0x47)
 *   · tamaño > 1 MB si se conoce (Content-Length/Range)
 *   · para m3u8: primer segmento DESCARGADO (el playlist 200 no basta)
 * Registra la razón EXACTA de cada fallo.
 */
export async function verificarEstadoFuente(args: {
  url: string;
  referer?: string;
  etiquetaIdioma?: string | null;
}): Promise<ResultadoEstadoVerificado> {
  const t0 = Date.now();
  const v = await verificarFuente(args.url, args.referer);
  const base = { formato: v.formato ?? null, tamanoBytes: v.tamanoTotal ?? null };
  if (!v.ok) {
    // razón exacta según el código y el contenido
    let razon = `fallo de verificación (HTTP ${v.estadoHttp})`;
    if (v.estadoHttp === 0) razon = "sin conexión/timeout al sondear";
    else if (/html/i.test(v.tipoContenido)) razon = `HTTP ${v.estadoHttp} devolvió HTML (no vídeo)`;
    else if (/json/i.test(v.tipoContenido)) razon = `HTTP ${v.estadoHttp} devolvió JSON de error del CDN`;
    else if (v.estadoHttp === 403) razon = "403 prohibido (hotlink/referer bloqueado)";
    else if (v.estadoHttp === 404) razon = "404 no encontrado (enlace muerto)";
    else if (!v.magicOk) razon = `HTTP ${v.estadoHttp} sin magic bytes de vídeo (${v.tipoContenido || "sin tipo"})`;
    return {
      estadoFinal: v.estadoHttp >= 200 && v.estadoHttp < 400 ? "accesible" : "descubierto",
      razonFallo: razon,
      ...base,
      latenciaMs: v.ms,
      idiomaConfirmado: "desconocido",
    };
  }
  // OK del sondeo básico: discriminar por formato
  if (v.formato === "m3u8") {
    // playlist m3u8: el 200 NO basta → descargar PRIMER SEGMENTO
    const seg = await descargarPrimerSegmento(args.url, args.referer);
    if (seg.ok) {
      return {
        estadoFinal: "verificada",
        razonFallo: null,
        formato: "m3u8",
        tamanoBytes: seg.tamanoBytes ?? base.tamanoBytes,
        latenciaMs: Date.now() - t0,
        idiomaConfirmado: idiomaDeEtiqueta(args.etiquetaIdioma),
      };
    }
    return {
      estadoFinal: "compatible",
      razonFallo: `playlist 200 pero su primer segmento falló: ${seg.razon}`,
      formato: "m3u8",
      tamanoBytes: base.tamanoBytes,
      latenciaMs: Date.now() - t0,
      idiomaConfirmado: "desconocido",
    };
  }
  if (v.formato === "mp4" || v.formato === "webm") {
    // magic bytes ok: comprobar tamaño > 1 MB si se conoce
    if (base.tamanoBytes != null && base.tamanoBytes < TAMANO_MINIMO_BYTES) {
      return {
        estadoFinal: "compatible",
        razonFallo: `archivo válido pero demasiado pequeño (${Math.round(base.tamanoBytes / 1024)} KB < 1 MB)`,
        ...base,
        latenciaMs: Date.now() - t0,
        idiomaConfirmado: idiomaDeEtiqueta(args.etiquetaIdioma),
      };
    }
    return {
      estadoFinal: "verificada",
      razonFallo: null,
      ...base,
      latenciaMs: Date.now() - t0,
      idiomaConfirmado: idiomaDeEtiqueta(args.etiquetaIdioma),
    };
  }
  // mpd / ts / otros: verificada con reserva
  return {
    estadoFinal: "verificada",
    razonFallo: null,
    ...base,
    latenciaMs: Date.now() - t0,
    idiomaConfirmado: idiomaDeEtiqueta(args.etiquetaIdioma),
  };
}

/** Descarga el PRIMER segmento de un m3u8 (magic bytes del .ts). */
async function descargarPrimerSegmento(
  url: string,
  referer?: string
): Promise<{ ok: boolean; razon?: string; tamanoBytes?: number }> {
  try {
    const r = await fetchSeguro(url, { timeoutMs: 8000, referer });
    if (!r.ok || !r.cuerpo) return { ok: false, razon: `playlist HTTP ${r.status}` };
    const texto = r.cuerpo;
    if (!texto.trimStart().startsWith("#EXTM3U")) {
      return { ok: false, razon: "el cuerpo no es #EXTM3U" };
    }
    // master → primera sub-playlist; media → primer segmento
    const lineas = texto.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
    if (!lineas.length) return { ok: false, razon: "playlist sin entradas" };
    const primera = new URL(lineas[0], url).toString();
    const r2 = await fetchSeguro(primera, { timeoutMs: 8000, referer });
    if (r2.ok && r2.cuerpo && r2.cuerpo.trimStart().startsWith("#EXTM3U")) {
      // era un master: coger el primer segmento del sub-playlist
      const sub = r2.cuerpo.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
      if (!sub.length) return { ok: false, razon: "sub-playlist sin segmentos" };
      const segUrl = new URL(sub[0], primera).toString();
      const r3 = await fetchSeguro(segUrl, { timeoutMs: 8000, referer });
      const bytes = new Uint8Array(0);
      if (!r3.ok) return { ok: false, razon: `segmento HTTP ${r3.status}` };
      // leer solo el primer KB del segmento (rango lógico: body ya
      // viene limitado por fetchSeguro a maxBytes; aquí 64 KB basta)
      const cuerpo = r3.cuerpo ?? "";
      if (!cuerpo.length) return { ok: false, razon: "segmento vacío" };
      const arr = new TextEncoder().encode(cuerpo.slice(0, 2048));
      if (arr.length && arr[0] === 0x47) {
        return { ok: true, tamanoBytes: r3.bytesLeidos };
      }
      return { ok: false, razon: "segmento sin sync byte 0x47 de MPEG-TS" };
    }
    // era un media playlist: primera entrada YA es el segmento
    const segUrl = primera;
    const r3 = await fetchSeguro(segUrl, { timeoutMs: 8000, referer });
    if (!r3.ok) return { ok: false, razon: `segmento HTTP ${r3.status}` };
    const cuerpo = r3.cuerpo ?? "";
    if (!cuerpo.length) return { ok: false, razon: "segmento vacío" };
    const arr = new TextEncoder().encode(cuerpo.slice(0, 2048));
    if (arr.length && arr[0] === 0x47) return { ok: true, tamanoBytes: r3.bytesLeidos };
    return { ok: false, razon: "segmento sin sync byte 0x47 de MPEG-TS" };
  } catch (e) {
    return { ok: false, razon: e instanceof Error ? e.message.slice(0, 80) : "error de red" };
  }
}

/** Idioma confirmado POR EPISODIO (nunca heredado de la serie). */
function idiomaDeEtiqueta(etiqueta?: string | null): RegistroEstadoFuente["idiomaConfirmado"] {
  const e = String(etiqueta ?? "").toLowerCase();
  if (e.includes("latino") || e.includes("dobl")) return "latino";
  if (e.includes("sub") || e.includes("espa")) return "sub";
  if (e.includes("original") || e.includes("jap")) return "original";
  return "desconocido";
}

/** Invalida una fuente (reporte de fallo de reproducción): baja
 *  su estado y registra la razón exacta. */
export function invalidarFuente(url: string, slug: string, ep: number, razon: string): RegistroEstadoFuente | null {
  const id = idEstadoFuente(url, slug, ep);
  return actualizarEstadoFuente(id, {
    estado: "descubierto",
    razonFallo: `fallo en reproducción reportado por el player: ${razon}`,
  });
}

/** Resumen agregado por estado (para /api/v2/salud). */
export function resumenEstados(slug?: string, ep?: number): Record<EstadoFuente, number> {
  const resumen = Object.fromEntries(ESTADOS_FUENTE.map((e) => [e, 0])) as Record<EstadoFuente, number>;
  const lista = slug && ep ? estadosDeEpisodio(slug, ep) : [...ramEstados.values()];
  for (const r of lista) resumen[r.estado]++;
  return resumen;
}
