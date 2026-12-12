// ─────────────────────────────────────────────────────────────
// ANIMAX · MOTOR DE CARRERA v3 — "EL PRIMER FRAME GANA"
// (agregador unificado: 1 sola puerta para TODOS los servidores)
//
// La idea: todos los servidores de todas las fuentes compiten en
// UNA carrera simultánea y el PRIMERO que muestra un frame de video
// REAL va directo al reproductor. Todo lo demás son respaldos.
//
//  · SALIDA ESCALONADA por ELO: los servidores que históricamente
//    ganan salen primero (0 ms); los lentos entran +250/+500/+800.
//  · HEDGED REQUEST: si a los 1.5 s nadie mostró frame, se suelta
//    TODO el pool restante al instante (carrera desempatada).
//  · "Frame real" = m3u8 (playlist + primer segmento descargado)
//    o mp4 (GET Range 0-1024 con bytes de verdad, sin text/html).
//  · El ganador responde YA; el resto sigue en background llenando
//    la lista de respaldos YA VALIDADOS para el caché.
//  · CACHE MULTINIVEL: RAM → SQLite → re-carrera. La 2ª visita al
//    mismo episodio sale en ~0 ms del caché (caliente).
//  · CACHE NEGATIVO: un embed que falla 2 carreras seguidas no
//    vuelve a correr durante 45 min (no se reintentan enlaces
//    muertos — una de las mayores fuentes de lentitud).
//  · APRENDIZAJE ELO persistido (tabla ServidorElo): victorias
//    suben el ELO (más cuanto más rápido el frame), derrotas lo
//    bajan. Sobrevive reinicios y despliegues de Render.
//  · DELEGACIÓN al AGREGADOR externo (AGREGADOR_URL o mini-servicio
//    local :3033): extrae con huella TLS distinta (curl) donde
//    undici recibe 403, y compite en paralelo con la vía local.
//  · PRECALENTAMIENTO: mientras ves el ep 3, el 2 y el 4 ya
//    corrieron su carrera — el cambio de episodio es instantáneo.
//
// Flujo de la puerta única:
//   resolverConCarrera(slug, ep)
//     1. ¿caché? → respuesta caliente al instante
//     2. servidoresUnificados (caché propio) → pool
//     3. filtrar castigados/externos → ordenar por ELO
//     4. carrera escalonada + hedge + agregador
//     5. primer frame validado → respuesta; resto en background
// ─────────────────────────────────────────────────────────────

import { Agent, fetch as undiciFetch } from "undici";
import { createRequire } from "module";
import { extraerDirecto, esPlaceholder, urlProxy, type Directo } from "./extractores";
import { servidoresUnificados } from "./registro";
import { conCache, obtener as cacheObtener, guardar as cacheGuardar, obtenerPersistido } from "./cache";
import { aprenderHosts } from "./hosts";
import { siguienteUA } from "./http";
import type { ServidorVideo } from "./types";
// v1.1.0 · VERIFICACIÓN REAL: nadie se corona ganador sin que su
// URL responda con bytes de VÍDEO de verdad (magic bytes). La
// regla de oro del dueño: no inventar enlaces ni afirmar que un
// vídeo funciona sin comprobarlo.
import { verificarFuente, type ResultadoVerificacion } from "./verificacion";
import { incrResolucion } from "./estadisticas";

import type { ModeloCliente } from "@/lib/db";
type PrismaClient = { servidorElo: ModeloCliente };
/* ── Prisma a prueba de regenerado en caliente ─────────────────
 * El dev server puede arrancar ANTES de que `prisma generate`
 * reescriba el cliente al añadir ServidorElo: el bundle cacheado
 * en memoria se quedaría sin el modelo para siempre. Se carga el
 * cliente DIRECTO desde disco (require nativo + purga de caché),
 * igual que salud.ts. En producción coincide con el import. */
let prismaCarrera: PrismaClient | null = null;

async function prisma(): Promise<PrismaClient> {
  if (prismaCarrera) return prismaCarrera;
  try {
    const req = createRequire(process.cwd() + "/package.json");
    for (const k of Object.keys(req.cache)) {
      if (k.includes(".prisma/client") || k.includes("@prisma/client")) delete req.cache[k];
    }
    const mod = req("@prisma/client") as {
      PrismaClient: new (o?: { log?: string[] }) => PrismaClient;
    };
    prismaCarrera = new mod.PrismaClient({ log: ["error"] });
  } catch {
    const { db } = await import("@/lib/db");
    prismaCarrera = db as unknown as PrismaClient;
  }
  return prismaCarrera;
}

/* ═══════════════════════════════════════════════════════════
 * TIPOS PÚBLICOS
 * ═══════════════════════════════════════════════════════════ */

/** Respuesta de la puerta única: lo que consume el reproductor. */
export interface RespuestaCarrera {
  ok: boolean;
  episodio: number;
  /** El primero que mostró un frame real (nivel 1, verificado). */
  ganador: ServidorVideo | null;
  /** Llegaron después del ganador, YA VALIDADOS (nivel 1). */
  respaldos: ServidorVideo[];
  /** Duración total de la carrera en ms. */
  ms: number;
  /** Latencia del frame del ganador en ms. */
  msGanador: number | null;
  /** true = salió del caché multinivel (RAM o SQLite). */
  caliente: boolean;
  /** Total de servidores candidatos (antes de filtrar muertos). */
  participantes: number;
  /** Los que realmente corrieron (tras filtro de castigo). */
  corriendo: number;
  /** true = el frame lo validó el agregador externo. */
  viaAgregador: boolean;
  /** Momento en que se guardó en caché (para el refresco proactivo). */
  guardadoEn: number;
  /** v9 · Conteo de candidatos por idioma (toggle honesto del player). */
  idiomas?: { latino: number; sub: number };
  error?: string;
}

/* ═══════════════════════════════════════════════════════════
 * TUNING DE LA CARRERA
 * ═══════════════════════════════════════════════════════════ */

/** Si nadie ganó a este punto, se suelta todo el pool (hedge). */
const RELOJ_HEDGE_MS = 1500;
/** Presupuesto total de la carrera antes de responder sin ganador. */
const PRESUPUESTO_CARRERA_MS = 6500;
/** v9 · GARANTÍA LATINO: ventana en la que una llegada del OTRO
 *  idioma NO gana aunque valide primero — se aparca. Si el idioma
 *  preferido no valida dentro de la ventana, el primero aparcado se
 *  libera como ganador. Así "app marca latino pero reproduce
 *  japonés" es imposible cuando hay latinos vivos. */
const GRACIA_IDIOMA_MS = 5500;
/** Tope por participante (extracción + validación del frame). */
const TOPE_PARTICIPANTE_MS = 7000;
/** Tope de una validación de frame individual. */
const TOPE_VALIDACION_MS = 3500;
/** Respaldos que se devuelven al reproductor. */
const MAX_RESPALDOS = 6;
/** Un embed necesita 2 carreras fallidas seguidas para el castigo. */
const FALLOS_PARA_CASTIGO = 2;
/** Duración del castigo del cache negativo. */
const CASTIGO_MS = 45 * 60 * 1000;
/** Refresco proactivo: a las 3 h de las 4 h de TTL se re-corre. */
const REFRESCO_PROACTIVO_MS = 3 * 3600 * 1000;

function dormir(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/* ═══════════════════════════════════════════════════════════
 * HTTP DE CARRERA · keep-alive + timeouts cortos
 * (conexiones persistentes con los CDNs: sin handshake TLS
 *  por validación — 300-800 ms ahorrados por intento)
 *
 * FIX CRÍTICO: se usa el fetch del PAQUETE undici con su Agent
 * (mismo patrón que http.ts). El fetch GLOBAL de Node NO acepta
 * un Agent de undici npm → "fetch failed" instantáneo en cada
 * validación (así perdía todas las carreras el nivel 1).
 * ═══════════════════════════════════════════════════════════ */

const agenteCarrera = new Agent({
  connections: 64,
  keepAliveTimeout: 30_000,
  keepAliveMaxTimeout: 60_000,
  headersTimeout: 8_000,
  bodyTimeout: 8_000,
});

type InitConAgente = RequestInit & { dispatcher?: unknown };

/** Fetch de la carrera: keep-alive, timeout duro, NUNCA lanza. */
async function fetchCarrera(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response | null> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const opts: InitConAgente = { ...init, signal: ctrl.signal, dispatcher: agenteCarrera };
    return (await undiciFetch(
      url,
      opts as unknown as Parameters<typeof undiciFetch>[1]
    )) as unknown as Response;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

/* ═══════════════════════════════════════════════════════════
 * VALIDADOR DE PRIMER FRAME REAL (v1.1.0 · con magic bytes)
 * m3u8 → playlist (#EXTM3U) + primer segmento con bytes de verdad
 * mp4  → sondeo Range 0-1024 con "ftyp" en los bytes 4..8
 *        (un JSON de error de vidcache con HTTP 200 YA NO PASA)
 * mpd  → manifiesto DASH con "<MPD" en el cuerpo
 * webm → magic EBML 0x1A45DFA3
 * Todo el sondeo pesado vive en verificacion.ts (cacheado 10 min
 * por URL y alimentando la memoria de fuentes).
 * ═══════════════════════════════════════════════════════════ */

/** GET de texto (playlists) con headers de navegador.
 *  v2.0.2: exportada para playback.ts (traer manifiestos HLS/DASH). */
export async function traerTexto(
  url: string,
  referer?: string,
  timeoutMs = TOPE_VALIDACION_MS
): Promise<string | null> {
  const res = await fetchCarrera(
    url,
    {
      redirect: "follow",
      headers: {
        "User-Agent": siguienteUA(),
        Accept: "*/*",
        ...(referer ? { Referer: referer } : {}),
      },
    },
    timeoutMs
  );
  if (!res || (!res.ok && res.status !== 206)) return null;
  const ct = res.headers.get("content-type") || "";
  if (/text\/html/i.test(ct)) return null; // página de error, no playlist
  try {
    return await res.text();
  } catch {
    return null;
  }
}

/** Sonda Range 0-1024 con VALIDACIÓN POR MAGIC BYTES: ¿el CDN
 *  sirve bytes de video de verdad? (v1.1.0: delega en
 *  verificacion.ts — un JSON `{"error":…}` con HTTP 200 es
 *  página de error, NO vídeo, y queda descalificado). */
async function rangoOk(url: string, referer?: string): Promise<boolean> {
  const v = await verificarFuente(url, referer);
  return v.ok;
}

/** ¿El link sirve un FRAME DE VIDEO real? Devuelve latencia ms +
 *  resultado de la verificación, o null si no se pudo confirmar
 *  NINGÚN byte de video. */
export async function validarPrimerFrame(
  d: Directo
): Promise<{ ms: number; verif: ResultadoVerificacion } | null> {
  const t0 = Date.now();
  try {
    if (d.tipo === "m3u8") {
      // 1) playlist principal
      let playlist = await traerTexto(d.url, d.referer);
      if (!playlist || !playlist.startsWith("#EXTM3U")) return null;
      let baseUrl = d.url;
      let linea = primeraLinea(playlist);
      if (!linea) return null;
      // 2) master playlist → bajar a la variante real
      if (/\.m3u8(\?|$)/i.test(linea)) {
        const urlVariante = new URL(linea, baseUrl).toString();
        const variante = await traerTexto(urlVariante, d.referer);
        if (!variante || !variante.startsWith("#EXTM3U")) return null;
        baseUrl = urlVariante;
        linea = primeraLinea(variante);
        if (!linea) return null;
      }
      // 3) PRIMER SEGMENTO con bytes de verdad (el playlist puede
      //    responder 200 aunque los .ts estén bloqueados por CF)
      const urlSeg = new URL(linea, baseUrl).toString();
      const vSeg = await verificarFuente(urlSeg, d.referer);
      if (!vSeg.ok) return null;
      return {
        ms: Date.now() - t0,
        verif: {
          ok: true,
          estadoHttp: vSeg.estadoHttp,
          tipoContenido: "application/vnd.apple.mpegurl",
          formato: "m3u8",
          magicOk: true,
          tamanoTotal: null,
          ms: Date.now() - t0,
        },
      };
    }
    // v10 · DASH: el manifiesto .mpd responde XML → dash.js lo reproduce
    if (d.tipo === "mpd") {
      const v = await verificarFuente(d.url, d.referer);
      if (!v.ok || v.formato !== "mpd") return null;
      return { ms: Date.now() - t0, verif: v };
    }
    // mp4/webm: sondeo Range con magic bytes (un solo request)
    const v = await verificarFuente(d.url, d.referer);
    if (!v.ok || (v.formato !== "mp4" && v.formato !== "webm" && v.contenedor !== "ts")) return null;
    return { ms: Date.now() - t0, verif: v };
  } catch {
    return null;
  }
}

function primeraLinea(playlist: string): string | null {
  const linea = playlist
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith("#"));
  return linea || null;
}

/** Recupera el referer original de una streamUrl del proxy
 *  (/api/v1/stream?url=…&ref=…): los niveles 1-2 ya extraídos lo
 *  llevan codificado y el CDN lo sigue exigiendo. */
function refDeStreamUrl(streamUrl?: string): string | undefined {
  if (!streamUrl || !streamUrl.startsWith("/")) return undefined;
  try {
    const u = new URL(streamUrl, "http://animax.local");
    return u.searchParams.get("ref") || undefined;
  } catch {
    return undefined;
  }
}

/** v1.1.0 · Referer que usará el REPRODUCTOR para un servidor:
 *  el `ref` codificado en su streamUrl y, si no trae, el ORIGIN
 *  de la URL de vídeo — exactamente lo que hace el proxy
 *  /api/v1/stream (`Referer: ref || new URL(destino).origin`).
 *  Sondear con otro referer distinto falsearía el resultado. */
function refererDeServidor(s: ServidorVideo): string | undefined {
  const ref = refDeStreamUrl(s.streamUrl);
  if (ref) return ref;
  try {
    if (/^https?:\/\//.test(s.url || "")) return new URL(s.url).origin;
  } catch {
    /* URL rara */
  }
  return undefined;
}

/* ═══════════════════════════════════════════════════════════
 * APRENDIZAJE ELO (persistido en ServidorElo)
 * ═══════════════════════════════════════════════════════════ */

interface EloRam {
  elo: number;
  victorias: number;
  derrotas: number;
  msPromedio: number;
  sucio: boolean;
}

const eloRam = new Map<string, EloRam>();
let eloCargado = false;

async function cargarElo(): Promise<void> {
  if (eloCargado) return;
  eloCargado = true;
  try {
    const p = await prisma();
    const filas = (await p.servidorElo.findMany({ take: 5000 })) as unknown as {
      clave: string; elo: number; victorias: number; derrotas: number; msPromedio: number;
    }[];
    for (const f of filas) {
      eloRam.set(f.clave, {
        elo: f.elo,
        victorias: f.victorias,
        derrotas: f.derrotas,
        msPromedio: f.msPromedio,
        sucio: false,
      });
    }
  } catch {
    /* sin BD (o cliente recién regenerado): modo solo-RAM */
  }
}

function eloDe(clave: string): number {
  return eloRam.get(clave)?.elo ?? 1500;
}

/** Victoria: +6..+24 según la rapidez del frame (factor 1 = ganador,
 *  0.25 = respaldo que llegó después). */
function registrarVictoria(clave: string, ms: number, factor = 1): void {
  const e = eloRam.get(clave) ?? {
    elo: 1500,
    victorias: 0,
    derrotas: 0,
    msPromedio: 0,
    sucio: false,
  };
  const ganancia = Math.max(6, Math.min(24, 24 - ms / 150)) * factor;
  e.elo = Math.min(3000, e.elo + ganancia);
  e.victorias += 1;
  e.msPromedio = Math.round(e.msPromedio === 0 ? ms : 0.7 * e.msPromedio + 0.3 * ms);
  e.sucio = true;
  eloRam.set(clave, e);
  programarFlushElo();
}

/** Derrota: -12 fijo (no castigamos más: un 403 puntual de CF no
 *  convierte al servidor en malo, solo en perdedor de HOY). */
function registrarDerrota(clave: string): void {
  const e = eloRam.get(clave) ?? {
    elo: 1500,
    victorias: 0,
    derrotas: 0,
    msPromedio: 0,
    sucio: false,
  };
  e.elo = Math.max(500, e.elo - 12);
  e.derrotas += 1;
  e.sucio = true;
  eloRam.set(clave, e);
  programarFlushElo();
}

/** Flush por lotes cada 10 s: una carrera con 30 participantes NO
 *  escribe 30 filas — se agrupan las sucias en una transacción. */
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function programarFlushElo(): void {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushElo();
  }, 10_000);
  flushTimer.unref?.();
}

async function flushElo(): Promise<void> {
  const sucios = [...eloRam.entries()].filter(([, e]) => e.sucio);
  if (sucios.length === 0) return;
  for (const [, e] of sucios) e.sucio = false;
  try {
    const p = await prisma();
    for (const [clave, e] of sucios) {
      await p.servidorElo.upsert({
          where: { clave },
          create: {
            clave,
            elo: e.elo,
            victorias: e.victorias,
            derrotas: e.derrotas,
            msPromedio: e.msPromedio,
          },
          update: {
            elo: e.elo,
            victorias: e.victorias,
            derrotas: e.derrotas,
            msPromedio: e.msPromedio,
          },
      });
    }
  } catch {
    /* sin BD: el aprendizaje sigue vivo en RAM */
  }
}

/* ═══════════════════════════════════════════════════════════
 * CACHE NEGATIVO (embeds muertos)
 * ═══════════════════════════════════════════════════════════ */

const negRam = new Map<string, number>();
const fallosSeguidos = new Map<string, number>();

async function estaCastigado(url: string): Promise<boolean> {
  const exp = negRam.get(url);
  if (exp !== undefined) {
    if (Date.now() < exp) return true;
    negRam.delete(url);
  }
  try {
    const l2 = await obtenerPersistido<{ exp: number }>("carreraNeg", url);
    if (l2 && l2.exp > Date.now()) {
      negRam.set(url, l2.exp);
      return true;
    }
  } catch {
    /* sin BD */
  }
  return false;
}

function anotarFalloEmbed(url: string): void {
  const n = (fallosSeguidos.get(url) ?? 0) + 1;
  if (n >= FALLOS_PARA_CASTIGO) {
    fallosSeguidos.delete(url);
    const exp = Date.now() + CASTIGO_MS;
    negRam.set(url, exp);
    cacheGuardar("carreraNeg", url, { exp });
    return;
  }
  fallosSeguidos.set(url, n);
}

/** 2.2 · POST /api/v2/fallo: castigo DIRECTO del enlace caído durante
 *  la reproducción — entra al cache negativo de la carrera al instante
 *  (la próxima re-resolución competirá con OTRAS fuentes, no la misma
 *  que el player acaba de reportar como rota). */
export function castigoCarreraNegativo(url: string): void {
  fallosSeguidos.delete(url);
  const exp = Date.now() + CASTIGO_MS;
  negRam.set(url, exp);
  cacheGuardar("carreraNeg", url, { exp });
}

function anotarExitoEmbed(url: string): void {
  fallosSeguidos.delete(url);
}

/* ═══════════════════════════════════════════════════════════
 * AGREGADOR EXTERNO (2º servidor · opcional)
 * En Render: AGREGADOR_URL=https://<agregador>.onrender.com
 * En desarrollo: autodetección del mini-servicio local :3033.
 * ═══════════════════════════════════════════════════════════ */

const AGREGADOR_URL = (process.env.AGREGADOR_URL || "").replace(/\/+$/, "");

function urlAgregador(): string {
  return AGREGADOR_URL || "http://127.0.0.1:3033";
}

const agregadorEstado = { activo: false, verificado: 0 };

async function agregadorActivo(): Promise<boolean> {
  if (AGREGADOR_URL) return true; // configurado explícito: confiar
  if (Date.now() - agregadorEstado.verificado < 5 * 60 * 1000) {
    return agregadorEstado.activo;
  }
  agregadorEstado.verificado = Date.now();
  try {
    const res = await fetchCarrera(`${urlAgregador()}/salud`, {}, 500);
    agregadorEstado.activo = Boolean(res?.ok);
  } catch {
    agregadorEstado.activo = false;
  }
  return agregadorEstado.activo;
}

interface RespuestaAgregador {
  ok: boolean;
  url: string;
  tipo: "mp4" | "m3u8";
  referer?: string;
  ms: number;
}

/** El agregador extrae Y valida el frame él solo (huella curl):
 *  si su CDN le responde donde undici recibe 403, gana la carrera. */
async function extraerViaAgregador(
  embed: string
): Promise<{ directo: Directo; ms: number } | null> {
  try {
    const res = await fetchCarrera(
      `${urlAgregador()}/resolver?embed=${encodeURIComponent(embed)}`,
      { headers: { Accept: "application/json" } },
      6500
    );
    if (!res || !res.ok) return null;
    const data = (await res.json()) as RespuestaAgregador;
    if (!data?.ok || !data?.url || esPlaceholder(data.url)) return null;
    return {
      directo: { url: data.url, tipo: data.tipo, referer: data.referer },
      ms: Math.max(1, Math.round(data.ms)),
    };
  } catch {
    return null;
  }
}

/* ═══════════════════════════════════════════════════════════
 * LA CARRERA
 * ═══════════════════════════════════════════════════════════ */

interface Participante {
  servidor: ServidorVideo;
  clave: string;
  elo: number;
  retrasoMs: number;
}

interface Llegada {
  participante: Participante;
  directo: Directo;
  /** latencia de la validación del frame */
  ms: number;
  /** desde el disparo de la carrera hasta la llegada */
  totalMs: number;
  viaAgregador: boolean;
  /** v1.1.0 · Resultado de la verificación con magic bytes. */
  verif: ResultadoVerificacion;
}

const carrerasEnVuelo = new Map<string, Promise<RespuestaCarrera>>();

export function claveCarrera(slug: string, episodio: number, idioma?: string): string {
  // v9 · El idioma forma parte de la clave: un ganador SUB cacheado
  // no puede saltarse la garantía latino de una petición posterior.
  return `${slug}#${episodio}${idioma ? `@${idioma}` : ""}`;
}

/** Convierte una llegada en ServidorVideo nivel 1 (verificado).
 *  v1.1.0 · Añade los campos de VERIFICACIÓN REAL: verificado,
 *  formato, tamanoTotal, msVerificacion y comprobado (ISO). */
function aServidor(l: Llegada): ServidorVideo {
  return {
    ...l.participante.servidor,
    tipo: l.directo.tipo,
    url: l.directo.url,
    streamUrl: urlProxy(l.directo.url, l.directo.referer),
    resuelto: true,
    nivelConfianza: 1,
    ms: l.ms,
    estado: "ok",
    confianza: Math.max(l.participante.servidor.confianza ?? 55, 90),
    verificado: true,
    formato: l.verif.formato === "desconocido" && l.verif.contenedor === "ts" ? "ts" : l.verif.formato,
    ...(l.verif.tamanoTotal != null ? { tamanoTotal: l.verif.tamanoTotal } : {}),
    msVerificacion: l.verif.ms,
    comprobado: new Date().toISOString(),
  };
}

/** Corre UN participante: extrae (si hace falta) + valida el frame.
 *  El agregador compite en paralelo con la vía local cuando está. */
async function correrParticipante(
  p: Participante,
  usarAgregador: boolean
): Promise<Llegada | null> {
  const inicio = Date.now();
  const s = p.servidor;
  try {
    let directo: Directo | null = null;
    let ms = -1;
    let via = false;
    let verif: ResultadoVerificacion | null = null;

    if (s.resuelto && (s.tipo === "mp4" || s.tipo === "m3u8")) {
      // NIVEL 1-2: link directo conocido → SOLO validar el frame
      // (el referer viaja codificado dentro de streamUrl; si no,
      // el mismo ORIGIN que usaría el proxy — nunca otro)
      directo = {
        url: s.url,
        tipo: s.tipo,
        referer: refererDeServidor(s),
      };
      const v = await validarPrimerFrame(directo);
      if (v === null) directo = null;
      else {
        ms = v.ms;
        verif = v.verif;
      }
    } else {
      // NIVEL 3 (embed sin extraer): extraer Y validar. El agregador
      // (si existe) corre en paralelo: el primero que valida gana.
      const NUNCA = new Promise<null>(() => {});
      const caminos: Promise<{ directo: Directo; ms: number; via: boolean; verif: ResultadoVerificacion } | null>[] = [
        (async () => {
          try {
            const d = await extraerDirecto(s.url);
            if (!d || esPlaceholder(d.url)) return null;
            aprenderHosts([d.url]);
            const v = await validarPrimerFrame(d);
            if (v === null) return null;
            return { directo: d, ms: v.ms, via: false, verif: v.verif };
          } catch {
            return null;
          }
        })(),
      ];
      if (usarAgregador) {
        caminos.push(
          (async () => {
            const r = await extraerViaAgregador(s.url);
            if (!r) return null;
            // v1.1.0 · El agregador trae link extraído PERO sin magic
            // bytes: se verifica igual que a la vía local antes de
            // contar como llegada válida (regla de oro del dueño).
            const v = await validarPrimerFrame(r.directo);
            if (v === null) return null;
            return { directo: r.directo, ms: v.ms, via: true, verif: v.verif };
          })()
        );
      }
      const ganado = await Promise.race([
        ...caminos.map((c) => c.then((v) => (v === null ? NUNCA : v))),
        dormir(TOPE_PARTICIPANTE_MS).then(() => null),
      ]);
      if (ganado) {
        directo = ganado.directo;
        ms = ganado.ms;
        via = ganado.via;
        verif = ganado.verif;
      }
    }

    if (!directo || ms < 0 || !verif) {
      registrarDerrota(p.clave);
      anotarFalloEmbed(s.url);
      return null;
    }
    anotarExitoEmbed(s.url);
    return {
      participante: p,
      directo,
      ms,
      totalMs: Date.now() - inicio,
      viaAgregador: via,
      verif,
    };
  } catch {
    registrarDerrota(p.clave);
    return null;
  }
}

/** PUERTA ÚNICA: todos los servidores en una carrera, el primer
 *  frame validado gana y responde; el resto sigue en background. */
export async function resolverConCarrera(
  slug: string,
  episodio: number,
  prefIdioma: "latino" | "sub" = "latino"
): Promise<RespuestaCarrera> {
  const clave = claveCarrera(slug, episodio, prefIdioma);
  const enVuelo = carrerasEnVuelo.get(clave);
  if (enVuelo) return enVuelo;
  const tarea = correrCarrera(slug, episodio, prefIdioma, clave);
  carrerasEnVuelo.set(clave, tarea);
  try {
    const r = await tarea;
    incrResolucion(r.ms); // v1.1.0 · estadísticas del motor
    return r;
  } finally {
    carrerasEnVuelo.delete(clave);
  }
}

/* ═══════════════════════════════════════════════════════════
 * v1.1.0 · VERIFICACIÓN DE CANDIDATOS EN LOTES
 * Para las promociones (idioma preferido sin corona todavía):
 *  sondea 4 candidatos en paralelo (Promise.allSettled) y sigue
 *  por lotes (máx 3) dentro de un presupuesto de ~8 s. NADIE es
 *  ganador sin pasar la verificación de magic bytes.
 * ═══════════════════════════════════════════════════════════ */

const PRESUPUESTO_VERIFICACION_MS = 8000;
const CANDIDATOS_POR_LOTE = 4;
const MAX_LOTES_VERIFICACION = 3;

/** Verifica UN ServidorVideo (embed → extraer y luego verificar).
 *  Devuelve el servidor PROMOVIDO a verificado:true o null.
 *  El sondeo usa el MISMO referer que usará el reproductor
 *  (refererDeServidor): otro referer falsearía el resultado. */
async function verificarServidor(s: ServidorVideo): Promise<ServidorVideo | null> {
  try {
    let url = s.url;
    let tipo: "mp4" | "m3u8" | "mpd" = s.tipo === "m3u8" || s.tipo === "mpd" ? s.tipo : "mp4";
    let referer = refererDeServidor(s);
    let streamUrl = s.streamUrl;
    if (s.tipo === "embed") {
      const d = await extraerDirecto(s.url);
      if (!d || esPlaceholder(d.url)) {
        anotarFalloEmbed(s.url);
        return null;
      }
      aprenderHosts([d.url]);
      url = d.url;
      tipo = d.tipo;
      referer = d.referer ?? referer;
      streamUrl = urlProxy(d.url, d.referer);
    }
    const v = await validarPrimerFrame({ url, tipo, referer });
    if (!v) {
      anotarFalloEmbed(s.url);
      return null;
    }
    anotarExitoEmbed(s.url);
    return {
      ...s,
      tipo,
      url,
      streamUrl: streamUrl || urlProxy(url, referer),
      resuelto: true,
      nivelConfianza: 1,
      estado: "ok",
      ms: v.ms,
      verificado: true,
      formato: v.verif.formato === "desconocido" && v.verif.contenedor === "ts" ? "ts" : v.verif.formato,
      ...(v.verif.tamanoTotal != null ? { tamanoTotal: v.verif.tamanoTotal } : {}),
      msVerificacion: v.verif.ms,
      comprobado: new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

/** Verifica un pool por LOTES (4 en paralelo, máx 3 lotes,
 *  ~8 s): devuelve { verificado, fallados } — el primero que
 *  pasa la verificación gana; los fallados quedan marcados
 *  (estado/caido) para que el reproductor no los intente. */
async function verificarPorLotes(
  pool: ServidorVideo[]
): Promise<{ verificado: ServidorVideo | null; fallados: ServidorVideo[] }> {
  const t0 = Date.now();
  const pendientes = [...pool];
  const fallados: ServidorVideo[] = [];
  for (let lote = 0; lote < MAX_LOTES_VERIFICACION && pendientes.length > 0; lote++) {
    if (Date.now() - t0 > PRESUPUESTO_VERIFICACION_MS) break;
    const grupo = pendientes.splice(0, CANDIDATOS_POR_LOTE);
    const resultados = await Promise.allSettled(grupo.map((s) => verificarServidor(s)));
    for (let i = 0; i < resultados.length; i++) {
      const rr = resultados[i];
      if (rr.status === "fulfilled" && rr.value) {
        return { verificado: rr.value, fallados };
      }
      fallados.push({ ...grupo[i], estado: "muerto", caido: true, verificado: false });
    }
  }
  return { verificado: null, fallados };
}

async function correrCarrera(
  slug: string,
  episodio: number,
  prefIdioma: "latino" | "sub",
  clave: string
): Promise<RespuestaCarrera> {
  void cargarElo();
  const t0 = Date.now();

  /* 1) CACHE MULTINIVEL: RAM → SQLite (restaurar tras reinicio).
   *  v1.1.0 · espacio de nombres NUEVO (carrera-v5): los ganadores
   *  cacheados por la versión anterior podían ser enlaces muertos
   *  coronados sin magic bytes — NO se sirven jamás. */
  let cacheado = cacheObtener<RespuestaCarrera>("carrera-v5", clave);
  if (!cacheado) {
    try {
      const hitL2 = await obtenerPersistido<RespuestaCarrera>("carrera-v5", clave);
      if (hitL2 && hitL2.ok && hitL2.ganador && hitL2.ganador.verificado === true) {
        cacheado = hitL2;
        cacheGuardar("carrera-v5", clave, hitL2);
      }
    } catch {
      /* sin BD */
    }
  }
  if (cacheado && cacheado.ok && cacheado.ganador && cacheado.ganador.verificado === true) {
    // refresco proactivo: casi caducado → re-carrera en background
    if (Date.now() - cacheado.guardadoEn > REFRESCO_PROACTIVO_MS) {
      void recorrerEnFondo(slug, episodio, prefIdioma);
    }
    return { ...cacheado, caliente: true };
  }

  /* 2) POOL: la lista clásica (cacheada por servidoresUnificados).
   *  Los niveles 1-2 ya traen link directo (solo validación); los
   *  nivel 3 son embeds crudos (extracción + validación). */
  const r = await servidoresUnificados(slug, episodio, {
    // v9.1 · El idioma preferido del usuario dispara la CAZA LATINO
    // PROFUNDA aunque el índice no tenga fuentes latinas del anime.
    garantizarLatino: prefIdioma === "latino",
  });
  const sinResultado: RespuestaCarrera = {
    ok: false,
    episodio,
    ganador: null,
    respaldos: [],
    ms: Date.now() - t0,
    msGanador: null,
    caliente: false,
    participantes: 0,
    corriendo: 0,
    viaAgregador: false,
    guardadoEn: 0,
    error: r.ok ? "sin servidores" : r.error || "anime no encontrado",
  };
  if (!r.ok || !r.data || r.data.servidores.length === 0) return sinResultado;

  const candidatos = r.data.servidores.filter(
    (s) =>
      s.tipo !== "external" &&
      /^https?:\/\//.test(s.url || "") && // URLs relativas basura (novideo.mp4): fuera
      (s.nivelConfianza ?? 3) < 4
  );

  /* 3) FILTRO DE VIVOS: quitar castigados del cache negativo
   *  2.2: castigo aplica a CUALQUIER tipo (embed o enlace directo
   *  mp4/m3u8) — POST /api/v2/fallo marca enlaces directos caídos
   *  durante la reproducción y deben salir de la carrera. */
  const vivos: Participante[] = [];
  for (const s of candidatos) {
    if (await estaCastigado(s.url)) continue;
    vivos.push({
      servidor: s,
      clave: `${s.fuente}:${s.servidor}`,
      elo: eloDe(`${s.fuente}:${s.servidor}`),
      retrasoMs: 0,
    });
  }
  if (vivos.length === 0) {
    return { ...sinResultado, participantes: candidatos.length, error: "todos los servidores castigados" };
  }

  /* 4) PARRILLA DE SALIDA: idioma preferido → ELO → confianza.
   *  Escalonado: top-4 a 0 ms, +250, +500, resto +800. */
  vivos.sort((a, b) => {
    const ia = a.servidor.idioma === prefIdioma ? 0 : 1;
    const ib = b.servidor.idioma === prefIdioma ? 0 : 1;
    if (ia !== ib) return ia - ib;
    if (b.elo !== a.elo) return b.elo - a.elo;
    return (a.servidor.nivelConfianza ?? 3) - (b.servidor.nivelConfianza ?? 3);
  });
  vivos.forEach((p, i) => {
    p.retrasoMs = i < 4 ? 0 : i < 8 ? 250 : i < 12 ? 500 : 800;
  });

  /* v9 · Conteo por idioma para el toggle honesto del reproductor. */
  const nPreferidos = vivos.filter((p) => p.servidor.idioma === prefIdioma).length;
  const idiomas: { latino: number; sub: number } =
    prefIdioma === "latino"
      ? { latino: nPreferidos, sub: vivos.length - nPreferidos }
      : { latino: vivos.length - nPreferidos, sub: nPreferidos };
  const hayPreferidos = nPreferidos > 0;

  /* 5) LA CARRERA propiamente dicha */
  const usarAgregador = await agregadorActivo();
  let hedgeDisparado = false;
  const hedgePromesa = new Promise<void>((res) => {
    setTimeout(() => {
      hedgeDisparado = true;
      res();
    }, RELOJ_HEDGE_MS);
  });

  const ganadorRef: { actual: Llegada | null } = { actual: null };
  const respaldosAhora: Llegada[] = [];
  /* v9 · GARANTÍA LATINO: llegadas del OTRO idioma dentro de la
   *  ventana de gracia se APARCAN (validadas pero no ganan). */
  const llegadasAparcadas: Llegada[] = [];
  let anunciarGanador: (l: Llegada) => void = () => {};
  const promesaGanador = new Promise<Llegada>((res) => {
    anunciarGanador = res;
  });
  const tCarrera = Date.now();

  const tareas = vivos.map(async (p) => {
    // salida escalonada (o HEDGE: si nadie ganó, todos YA)
    if (p.retrasoMs > 0 && !hedgeDisparado) {
      await Promise.race([dormir(p.retrasoMs), hedgePromesa]);
    }
    const l = await correrParticipante(p, usarAgregador);
    if (l) {
      const esPreferido = l.participante.servidor.idioma === prefIdioma;
      if (
        !esPreferido &&
        hayPreferidos &&
        !ganadorRef.actual &&
        Date.now() - tCarrera < GRACIA_IDIOMA_MS
      ) {
        // Ventana de gracia abierta: aparcar (no gana todavía)
        llegadasAparcadas.push(l);
      } else if (!ganadorRef.actual) {
        ganadorRef.actual = l;
        anunciarGanador(l);
      } else {
        respaldosAhora.push(l);
      }
    }
    return l;
  });

  /* v9 · LIBERADOR: al cerrar la ventana de gracia sin ganador
   *  preferido, la llegada aparcada más rápida se libera YA. */
  const liberador = hayPreferidos
    ? dormir(GRACIA_IDIOMA_MS).then(() => {
        if (!ganadorRef.actual && llegadasAparcadas.length > 0) {
          llegadasAparcadas.sort((a, b) => a.totalMs - b.totalMs);
          const liberada = llegadasAparcadas.shift();
          if (liberada) {
            ganadorRef.actual = liberada;
            anunciarGanador(liberada);
          }
        }
      })
    : Promise.resolve();

  // La gracia SOLO alarga el presupuesto si hay del OTRO idioma que
  // aparcar (pool mixto). Si TODO el pool es del idioma preferido,
  // el reproductor recibe antes los respaldos para su sonda.
  const hayOtrosIdioma = vivos.length > nPreferidos;
  const ganadorLlegada = await Promise.race([
    promesaGanador,
    dormir(
      PRESUPUESTO_CARRERA_MS + (hayPreferidos && hayOtrosIdioma ? GRACIA_IDIOMA_MS : 0)
    ).then(() => null),
  ]);
  void liberador;

  /* 6a) HAY GANADOR → respuesta YA; el resto sigue en background
   *     llenando respaldos y el caché para la próxima visita. */
  if (ganadorLlegada) {
    /* v9.2+v1.1.0 · PROMOCIÓN FINAL DEL IDIOMA PREFERIDO (SOLO SI
     * VERIFICA): ganó un servidor del OTRO idioma (validado tras
     * la ventana de gracia) y el pool TIENE candidatos del idioma
     * preferido con link directo → se verifica al mejor y SOLO si
     * responde con vídeo real (magic bytes) va PRIMERO como
     * ganador; el validado de la carrera queda de respaldo
     * inmediato. Si el preferido NO pasa la verificación NO se
     * corona: manda el ganador verificado de la carrera. Regla de
     * oro: nunca un ganador sin verificado:true. */
    let ganadorVideo = aServidor(ganadorLlegada);
    const respaldosLista: ServidorVideo[] = [...respaldosAhora, ...llegadasAparcadas]
      .sort((a, b) => a.totalMs - b.totalMs)
      .map(aServidor);
    const ganoPreferido = ganadorLlegada.participante.servidor.idioma === prefIdioma;
    if (!ganoPreferido && hayPreferidos) {
      const preferidosPool = r.data.servidores
        .filter(
          (s) =>
            s.idioma === prefIdioma &&
            s.tipo !== "external" &&
            /^https?:\/\//.test(s.url || "") &&
            (s.nivelConfianza ?? 3) <= 2
        )
        .sort((a, b) => {
          const na = a.nivelConfianza ?? 3;
          const nb = b.nivelConfianza ?? 3;
          if (na !== nb) return na - nb;
          return (a.ms ?? 9999) - (b.ms ?? 9999);
        });
      if (preferidosPool.length > 0) {
        const { verificado: preferidoOk } = await verificarPorLotes(
          preferidosPool.slice(0, CANDIDATOS_POR_LOTE)
        );
        if (preferidoOk) {
          ganadorVideo = preferidoOk;
          respaldosLista.unshift(aServidor(ganadorLlegada));
          console.log(
            `[carrera] ${slug}#${episodio} promocion-final: ${preferidoOk.servidor} (${prefIdioma}) VERIFICADO gana sobre el ${ganadorLlegada.participante.servidor.idioma} validado`
          );
        } else {
          console.log(
            `[carrera] ${slug}#${episodio} promocion-final cancelada: el ${prefIdioma} no pasó la verificación — gana el validado de la carrera`
          );
        }
      }
    }
    const respuesta: RespuestaCarrera = {
      ok: true,
      episodio,
      ganador: ganadorVideo,
      respaldos: respaldosLista.slice(0, MAX_RESPALDOS),
      ms: Date.now() - t0,
      msGanador: ganadorLlegada.ms,
      caliente: false,
      participantes: candidatos.length,
      corriendo: vivos.length,
      viaAgregador: ganadorLlegada.viaAgregador,
      guardadoEn: Date.now(),
      idiomas,
    };
    registrarVictoria(ganadorLlegada.participante.clave, ganadorLlegada.ms);
    cacheGuardar("carrera-v5", clave, respuesta);

    // background: esperar al resto y guardar la carrera COMPLETA
    void (async () => {
      try {
        const todas = await Promise.allSettled(tareas);
        const llegadas = todas
          .map((t) => (t.status === "fulfilled" ? t.value : null))
          .filter((l): l is Llegada => l !== null)
          .sort((a, b) => a.totalMs - b.totalMs);
        if (llegadas.length === 0) return;
        const g = llegadas[0];
        registrarVictoria(g.participante.clave, g.ms);
        for (const l of llegadas.slice(1, MAX_RESPALDOS + 1)) {
          registrarVictoria(l.participante.clave, l.ms, 0.25);
        }
        const completa: RespuestaCarrera = {
          ...respuesta,
          ganador: aServidor(g),
          respaldos: llegadas.slice(1, MAX_RESPALDOS + 1).map(aServidor),
          ms: g.totalMs,
          msGanador: g.ms,
          viaAgregador: g.viaAgregador,
          guardadoEn: Date.now(),
          idiomas,
        };
        cacheGuardar("carrera-v5", clave, completa);
      } catch {
        /* la carrera de fondo es best-effort */
      }
    })();

    return respuesta;
  }

  /* 6b) NADIE VALIDÓ A TIEMPO. v1.1.0 · ÚLTIMA GARANTÍA LATINO
   *     PERO HONESTA: si el idioma preferido tiene candidatos en
   *     el pool, se verifica al mejor EN LOTES (4 en paralelo,
   *     máx 3 lotes, ~8 s). El primero que responde con vídeo
   *     REAL (magic bytes) es el ganador verificado. Si NINGUNO
   *     pasa la verificación → ok:false honesto: fuente muerta
   *     es fuente muerta (regla de oro del dueño) y el cliente
   *     usa su hoja manual de reintento con los respaldos. */
  if (prefIdioma === "latino" && hayPreferidos) {
    const latinosPool = r.data.servidores
      .filter(
        (s) =>
          s.idioma === "latino" &&
          s.tipo !== "external" &&
          /^https?:\/\//.test(s.url || "") &&
          (s.nivelConfianza ?? 3) < 4
      )
      .sort((a, b) => {
        const na = a.nivelConfianza ?? 3;
        const nb = b.nivelConfianza ?? 3;
        if (na !== nb) return na - nb;
        return (a.ms ?? 9999) - (b.ms ?? 9999);
      });
    if (latinosPool.length > 0) {
      const { verificado: latinoOk } = await verificarPorLotes(latinosPool);
      if (latinoOk) {
        console.log(
          `[carrera] ${slug}#${episodio} promocion-latino: ${latinoOk.servidor} VERIFICADO (${latinoOk.formato}) — el doblaje responde y va primero`
        );
        const respuestaPromo: RespuestaCarrera = {
          ok: true,
          episodio,
          ganador: latinoOk,
          respaldos: [
            ...latinosPool
              .filter((s) => !(s.servidor === latinoOk.servidor && s.url === latinoOk.url))
              .slice(0, 3)
              .map((s) => ({ ...s, verificado: false })),
            ...r.data.servidores
              .filter((s) => s.idioma !== "latino" && (s.nivelConfianza ?? 3) <= 2 && s.streamUrl)
              .map((s) => ({ ...s, verificado: false })),
          ].slice(0, MAX_RESPALDOS),
          ms: Date.now() - t0,
          msGanador: latinoOk.msVerificacion ?? null,
          caliente: false,
          participantes: candidatos.length,
          corriendo: vivos.length,
          viaAgregador: false,
          guardadoEn: Date.now(),
          idiomas,
        };
        cacheGuardar("carrera-v5", clave, respuestaPromo);
        return respuestaPromo;
      }
      console.log(
        `[carrera] ${slug}#${episodio} promocion-latino IMPOSIBLE: lotes de latinos verificados sin NINGÚN vídeo real — respuesta honesta`
      );
    }
  }

  /* 6c) De verdad NADA pasó la verificación: ok:false HONESTO.
   *     Los respaldos (sin verificar, marcados verificado:false)
   *     quedan para la hoja manual de reintento del reproductor.
   *     NUNCA un ganador muerto coronado como válido. */
  return {
    ok: false,
    episodio,
    ganador: null,
    respaldos: r.data.servidores
      .filter((s) => (s.nivelConfianza ?? 3) <= 2 && s.streamUrl)
      .slice(0, 12)
      .map((s) => ({ ...s, verificado: false })),
    ms: Date.now() - t0,
    msGanador: null,
    caliente: false,
    participantes: candidatos.length,
    corriendo: vivos.length,
    viaAgregador: false,
    guardadoEn: 0,
    idiomas,
    error: "ninguna fuente respondió con vídeo válido",
  };
}

/** Re-carrera en background (refresco proactivo del caché). */
async function recorrerEnFondo(
  slug: string,
  episodio: number,
  prefIdioma: "latino" | "sub"
): Promise<void> {
  try {
    const clave = claveCarrera(slug, episodio, prefIdioma);
    // invalidar SOLO RAM+L2 de este resultado y volver a correr
    const { invalidar } = await import("./cache");
    invalidar("carrera-v5", clave);
    await resolverConCarrera(slug, episodio, prefIdioma);
  } catch {
    /* best-effort */
  }
}

/* ═══════════════════════════════════════════════════════════
 * PRECALENTAMIENTO (mientras ves el ep N, corren el N±1)
 * ═══════════════════════════════════════════════════════════ */

export function precalentarCarrera(
  slug: string,
  episodios: number[],
  idioma: "latino" | "sub" = "latino"
): void {
  for (const ep of episodios) {
    if (ep < 1) continue;
    // fire-and-forget: la carrera llena el caché por su cuenta
    void resolverConCarrera(slug, ep, idioma).catch(() => undefined);
  }
}

/* ═══════════════════════════════════════════════════════════
 * ESTADO (para /api/v1/carrera/estado y el panel del usuario)
 * ═══════════════════════════════════════════════════════════ */

export function estadoCarrera() {
  const top = [...eloRam.entries()]
    .map(([clave, e]) => ({
      clave,
      elo: Math.round(e.elo),
      victorias: e.victorias,
      derrotas: e.derrotas,
      msPromedio: e.msPromedio,
    }))
    .sort((a, b) => b.elo - a.elo)
    .slice(0, 15);
  return {
    carrerasEnVuelo: [...carrerasEnVuelo.keys()],
    castigados: negRam.size,
    servidoresAprendidos: eloRam.size,
    agregador: {
      url: urlAgregador(),
      activo: AGREGADOR_URL ? true : agregadorEstado.activo,
      configurado: Boolean(AGREGADOR_URL),
    },
    eloTop: top,
  };
}

/** Expone conCache para que el precalentamiento del endpoint
 *  reutilice la deduplicación en vuelo si hace falta. */
export { conCache };
