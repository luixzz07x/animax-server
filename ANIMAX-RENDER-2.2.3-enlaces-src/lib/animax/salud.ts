// ─────────────────────────────────────────────────────────────
// ANIMAX · Sistema de salud "SIEMPRE REPRODUCE":
//  - Health-check periódico de cada fuente activa (latencia medida)
//  - Descubrimiento de ESPEJOS cuando un dominio cae (TLDs
//    alternativos con/sin www, descartando parkeos de dominio)
//  - Reescritura transparente de URLs al dominio vivo (el mapa
//    vive en http.ts para evitar dependencias circulares)
//  - Stats de fiabilidad por servidor de video ("fuente:servidor"):
//    éxitos/fallos/ms → confianza 0-100 → ranking dinámico
//  TODO NUNCA lanza: cualquier error se traga y se sigue sirviendo
//  (failover silencioso, mismo estilo que el resto de la librería).
// ─────────────────────────────────────────────────────────────

import { createRequire } from "module";
import tuning from "./fuentes.json";
import { obtenerHttp, reescrirUrl, actualizarDominiosVivos, dominioDe } from "./http";
import { activarFuente, fuenteActivada } from "./reanimacion";
import { entradasSuperpool, TOTAL_SUPERPOOL } from "./scrapers/superpool";
import type { ServidorVideo } from "./types";

interface FuenteCfg {
  id: string;
  nombre: string;
  baseUrl: string;
  idioma: string;
  grupo: string;
  activo: boolean;
  verificado?: boolean;
  /** En espera: se sondea y se activa en caliente si responde. */
  reanimar?: boolean;
  /** Firma de contenido (subcadena case-insensitive) que DEBE aparecer
   *  en el HTML para dar la fuente por viva. Evita colar páginas de
   *  parkeo, placeholders "Success!" y dominios capturados por otros
   *  sitios (p. ej. jkanime.cc → blog de apps iOS). */
  firma?: string;
}

const CFG = tuning as unknown as { fuentes: FuenteCfg[]; tuning: Record<string, number> };

/** Confianza neutral cuando no hay estadísticas del servidor. */
const CONFIANZA_NEUTRA = 55;

// ── CLIENTE PRISMA A PRUEBA DE REGENERADO EN CALIENTE ────────
// El dev server arranca ANTES de que `prisma generate` reescriba el
// cliente cuando se añaden modelos: el bundle cacheado en memoria se
// queda con el cliente VIEJO (sin FuenteViva/ServidorStats) aunque el
// disco ya tenga el nuevo. Se carga DIRECTO desde disco con require
// nativo (fuera del caché del bundler) para usar SIEMPRE el cliente
// generado actual. En producción el require y el import coinciden.

import type { ModeloCliente } from "@/lib/db";
interface FilaFuenteViva {
  fuente: string;
  baseUrl: string;
  estado: string;
  ultimoOk?: string | null;
  latenciaMs?: number | null;
  verificada?: string | Date | null;
  error?: string | null;
}
interface FilaServidorStats {
  clave: string;
  exitos: number;
  fallos: number;
  msPromedio?: number | null;
  ultimoExito?: string | Date | null;
  ultimoFallo?: string | Date | null;
  [k: string]: unknown;
}
type PrismaClient = {
  fuenteViva: ModeloCliente;
  servidorStats: ModeloCliente;
};
let clienteSalud: PrismaClient | null = null;

async function prisma(): Promise<PrismaClient> {
  if (clienteSalud) return clienteSalud;
  try {
    // Camino A: require nativo desde la raíz del proyecto → el cliente
    // tal cual está en disco ahora mismo (con TODOS los modelos).
    const req = createRequire(process.cwd() + "/package.json");
    // PURGA del caché nativo: si el server arrancó con un cliente
    // generado ANTES de añadir los modelos, el require devolvería esa
    // copia vieja para siempre. Se expulsan las entradas cacheadas de
    // @prisma/client/.prisma/client y el require lee del DISCO.
    for (const k of Object.keys(req.cache)) {
      if (k.includes(".prisma/client") || k.includes("@prisma/client")) delete req.cache[k];
    }
    const mod = req("@prisma/client") as {
      PrismaClient: new (o?: { log?: string[] }) => PrismaClient;
    };
    clienteSalud = new mod.PrismaClient({ log: ["error"] });
  } catch {
    // Camino B (este servidor standalone): el ADAPTADOR local
    // (lib/db.ts) — @prisma/client no existe aquí y el import
    // dinámico lanzaría ModuleNotFound en runtime.
    const { db } = await import("@/lib/db");
    clienteSalud = db as unknown as PrismaClient;
  }
  return clienteSalud;
}

// ── MAPA DE DOMINIOS VIVOS (FuenteViva → reescritura HTTP) ────

/** Reconstruye el mapa dominioOriginal→dominioVivo comparando el
 *  baseUrl de fuentes.json con el baseUrl VIVO de FuenteViva. Solo
 *  entran fuentes cuyo estado NO sea "caida" (un espejo muerto no
 *  sirve de nada: mejor dejar que el dominio original se recupere). */
async function recargarMapaDominios(): Promise<void> {
  try {
    const p = await prisma();
    const vivas = (await p.fuenteViva.findMany()) as unknown as FilaFuenteViva[];
    const mapa: Record<string, string> = {};
    for (const f of CFG.fuentes) {
      if (f.activo === false) continue;
      const viva = vivas.find((v) => v.fuente === f.id);
      if (!viva || (viva.estado !== "ok" && viva.estado !== "lenta")) continue;
      const original = dominioDe(f.baseUrl);
      const vivo = dominioDe(viva.baseUrl);
      if (original && vivo && original !== vivo) mapa[original] = vivo;
    }
    actualizarDominiosVivos(mapa);
  } catch {
    /* sin BD: se conserva el mapa en memoria */
  }
}

// Carga inicial del mapa al importar el módulo (fire-and-forget: si
// la primera petición llega antes de terminar, simplemente todavía
// no reescribe — igual que hoy). Tras cada verificación se recarga.
void recargarMapaDominios();

// ── VERIFICACIÓN DE FUENTES ──────────────────────────────────

/** Upsert de una fila FuenteViva. Nunca lanza. */
async function upsertFuenteViva(
  fuente: string,
  baseUrl: string,
  estado: "ok" | "lenta" | "caida" | "espera",
  latenciaMs: number,
  error: string | null
): Promise<void> {
  try {
    const p = await prisma();
    await p.fuenteViva.upsert({
      where: { fuente },
      create: { fuente, baseUrl, estado, latenciaMs, verificada: new Date(), error },
      update: { baseUrl, estado, latenciaMs, verificada: new Date(), error },
    });
  } catch {
    /* sin BD: la verificación es best-effort */
  }
}


/** Sonda una URL para el health-check: primero fetch nativo (ligero)
 *  y si no devuelve HTML reintenta vía curl (algunos sitios rechazan
 *  el TLS de undici — pelisplushd.to: fetch→null, curl→109 KB).
 *  Devuelve el HTML o null. NUNCA lanza. */
async function sonda(url: string, timeoutMs: number): Promise<string | null> {
  try {
    const ligero = await obtenerHttp(url, { timeoutMs, curl: false, reintentos: 0 });
    if (ligero && ligero.length > 50) return ligero;
  } catch {
    /* a curl */
  }
  try {
    return await obtenerHttp(url, { timeoutMs: Math.max(timeoutMs, 8000), reintentos: 0 });
  } catch {
    return null;
  }
}

/** Verifica UNA fuente por orden de candidatos:
 *  1) URL EFECTIVA (config reescrita al dominio vivo conocido)
 *  2) última baseUrl viva guardada en BD
 *  3) la baseUrl ORIGINAL del config (por si el mapa quedó envenenado
 *     con un espejo falso — caso pelisplushd.tv)
 *  4) descubrimiento de espejo con FIRMA de contenido.
 *  Todas las comprobaciones exigen la firma cuando está definida. */
async function verificarUnaFuente(id: string, baseUrlCfg: string, firma?: string): Promise<void> {
  try {
    const urlEfectiva = reescrirUrl(baseUrlCfg);
    const candidatos = [urlEfectiva];
    // Última viva en BD distinta de la efectiva
    const p = await prisma();
    const viva = await p.fuenteViva
      .findUnique({ where: { fuente: id } })
      .catch(() => null);
    if (viva?.baseUrl && viva.baseUrl !== urlEfectiva) candidatos.push(viva.baseUrl);
    // La original del config (por si el mapa apunta a un espejo falso)
    if (baseUrlCfg !== urlEfectiva && !candidatos.includes(baseUrlCfg)) candidatos.push(baseUrlCfg);

    for (const url of candidatos) {
      const inicio = Date.now();
      const html = await sonda(url, 6000);
      const ms = Date.now() - inicio;
      if (cumpleFirma(html ?? "", firma) && !esParqueo(html ?? "")) {
        // OK (>4s = "lenta": sigue viva pero penaliza la experiencia)
        await upsertFuenteViva(id, url, ms > 4000 ? "lenta" : "ok", ms, null);
        return;
      }
    }
    // Nada responde con firma válida → buscar espejo
    await descubrirEspejo(id, baseUrlCfg, firma);
  } catch {
    /* nunca lanza */
  }
}

let verificacionEnVuelo: Promise<void> | null = null;

/** Verifica TODAS las fuentes activas de fuentes.json en paralelo y
 *  recarga el mapa de dominios vivos. La llama el cron de 10 min y
 *  el POST /api/v1/salud. Si ya hay una verificación en marcha se
 *  comparte (nunca dos barridos simultáneos). NUNCA lanza. */
export function verificarFuentes(): Promise<void> {
  if (verificacionEnVuelo) return verificacionEnVuelo;
  verificacionEnVuelo = (async () => {
    try {
      const activas = CFG.fuentes.filter((f) => f.activo !== false);
      await Promise.all(activas.map((f) => verificarUnaFuente(f.id, f.baseUrl, f.firma)));
      // ── Reanimación: sondeo ligero de fuentes en espera ──
      const enEspera = CFG.fuentes.filter((f) => f.activo === false && f.reanimar === true);
      if (enEspera.length) {
        await Promise.all(enEspera.map((f) => sondearFuenteEnEspera(f.id, f.baseUrl, f.firma)));
      }
      // ── SUPERPOOL: sondeo escalonado de los dominios nuevos ──
      // (lotes rotatorios: cada ciclo avanza sobre el pool completo;
      //  el dominio que responde con su firma se activa EN CALIENTE)
      await sondearSuperpool();
    } catch {
      /* nunca lanza */
    } finally {
      verificacionEnVuelo = null;
      // Mapa fresco tras cada verificación (dominios vivos nuevos)
      await recargarMapaDominios();
    }
  })();
  return verificacionEnVuelo;
}

/** Sonda una fuente en espera (reanimar: true): si el dominio ya
 *  responde (IP limpia, espejo nuevo, protección retirada…) se
 *  activa en caliente y entra a la búsqueda paralela. */
async function sondearFuenteEnEspera(id: string, baseUrl: string, firma?: string): Promise<void> {
  try {
    if (fuenteActivada(id)) return; // ya despierta
    const url = reescrirUrl(baseUrl);
    const inicio = Date.now();
    const html = await sonda(url, 6000);
    const ms = Date.now() - inicio;
    // Contenido real: firma + ni parkeo ni interstitial de Cloudflare
    if (
      cumpleFirma(html ?? "", firma) &&
      !esParqueo(html ?? "") &&
      !/attention required|just a moment|cf-error/i.test((html ?? "").slice(0, 4000))
    ) {
      activarFuente(id);
      await upsertFuenteViva(id, url, "ok", ms, null);
    } else {
      // Sigue dormida: estado "espera" para que el panel no la
      // confunda con una fuente caída de verdad.
      await upsertFuenteViva(id, url, "espera", ms, "bloqueada desde esta IP (Cloudflare)");
    }
  } catch {
    /* sigue en espera, nunca lanza */
  }
}

// ── SUPERPOOL: sondeo escalonado de dominios nuevos ───────────

/** Lote del superpool a sondear en este ciclo (rotación circular:
 *  con 30 por ciclo, TODO el pool de ~140 dominios se cubre en
 *  menos de 1 hora; los ya activados se saltan). */
let cursorSuperpool = 0;
const LOTE_SUPERPOOL = 30;

async function sondearSuperpool(): Promise<void> {
  try {
    const entradas = entradasSuperpool();
    if (entradas.length === 0) return;
    const lote: typeof entradas = [];
    for (let i = 0; i < Math.min(LOTE_SUPERPOOL, entradas.length); i++) {
      lote.push(entradas[(cursorSuperpool + i) % entradas.length]);
    }
    cursorSuperpool = (cursorSuperpool + lote.length) % entradas.length;
    let despertadas = 0;
    await Promise.all(
      lote.map(async (e) => {
        if (fuenteActivada(e.id)) return; // ya despierta
        try {
          const url = reescrirUrl(e.baseUrl);
          const html = await sonda(url, 6000);
          if (
            cumpleFirma(html ?? "", e.firma) &&
            !esParqueo(html ?? "") &&
            (html ?? "").length > 2048 &&
            !/attention required|just a moment|cf-error/i.test((html ?? "").slice(0, 4000))
          ) {
            activarFuente(e.id);
            despertadas++;
            // Solo se persiste la ACTIVADA: los dominios dormidos no
            // ensucian la tabla FuenteViva (rotación constante).
            await upsertFuenteViva(e.id, url, "ok", 0, null).catch(() => undefined);
          }
        } catch {
          /* sigue dormida */
        }
      })
    );
    if (despertadas > 0) {
      console.log(
        `[superpool] ${despertadas} fuente(s) nueva(s) activadas en caliente (pool total: ${TOTAL_SUPERPOOL})`
      );
    }
  } catch {
    /* nunca lanza */
  }
}

// ── DESCUBRIMIENTO DE ESPEJOS (TLDs alternativos) ─────────────

const TLDS_ALTERNATIVOS = [
  "com", "net", "tv", "st", "cc", "io", "to",
  "xyz", "org", "club", "pro", "video", "play", "wtf", "life",
];

/** ¿Parece una página de parkeo/venta de dominio o un placeholder
 *  de hosting? Esas responden 200 con HTML pero NO son la fuente
 *  (no dejarlas colar como espejo). Casos reales vistos: mercados
 *  de dominios, "Success!" de Apache, LNMP chino, nginx default. */
function esParqueo(html: string): boolean {
  return /domain for sale|buy this domain|parkingcrew|sedoparking|afternic|this domain is available|parked domain|dan\.com|domain marketplace/i.test(
    html.slice(0, 8000)
  ) || /<title>\s*(success!|welcome to nginx|apache2 [a-z ]*default page|it works!|\s*)\s*<\/title>/i.test(
    html.slice(0, 8000)
  ) || /lnmp\u4e00\u952e\u5b89\u88c5|licess/i.test(html.slice(0, 4000));
}

/** ¿El HTML corresponde de verdad a la fuente? Con firma definida la
 *  exige (case-insensitive); sin firma basta HTML razonable. */
function cumpleFirma(html: string, firma?: string): boolean {
  if (!html) return false;
  if (html.length <= 50) return false;
  if (firma) {
    const re = new RegExp(firma.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    if (!re.test(html)) return false;
  }
  return true;
}

/** Busca un espejo vivo del dominio de la fuente: genera variantes
 *  con TLDs alternativos (con y sin www.) y las sonda TODAS en
 *  paralelo (5 s por petición, ligeras: sin reintentos ni curl). La
 *  primera variante que devuelve HTML > 2 KB y no es un parkeo se
 *  guarda como nueva baseUrl viva y entra al mapa de reescritura.
 *  Presupuesto: máximo ~12 variantes por fuente. */
async function descubrirEspejo(id: string, baseUrl: string, firma?: string): Promise<void> {
  try {
    const dominio = dominioDe(baseUrl).replace(/^www\./, "");
    if (!dominio || !dominio.includes(".")) return;
    const punto = dominio.lastIndexOf(".");
    const nombre = dominio.slice(0, punto);
    const tldActual = dominio.slice(punto + 1);
    if (!nombre) return;
    // Candidatos: el dominio ORIGINAL primero (por si el mapa estaba
    // envenenado con un espejo falso) y luego variantes con TLDs
    // alternativos, con y sin www. Máx 12 peticiones ligeras.
    const candidatos: string[] = [];
    const agregar = (host: string) => {
      if (candidatos.length < 12) candidatos.push(host);
    };
    agregar(dominio);
    for (const tld of TLDS_ALTERNATIVOS) {
      if (tld === tldActual) continue;
      agregar(`${nombre}.${tld}`);
      agregar(`www.${nombre}.${tld}`);
    }
    const sondeos = await Promise.all(
      candidatos.map(async (host) => {
        const url = `https://${host}/`;
        const html = await sonda(url, 5000);
        return { url, html: html ?? "" };
      })
    );
    // Primera válida en ORDEN DE PRIORIDAD (no de llegada): firma de
    // contenido + >2 KB + no parkeo. La FIRMA es lo que de verdad
    // separa un espejo del sitio de un parásito cualquiera.
    const vivo = sondeos.find(
      (s) => s.html.length > 2048 && !esParqueo(s.html) && cumpleFirma(s.html, firma)
    );
    if (vivo) {
      console.log(`[salud] espejo vivo para ${id}: ${vivo.url}`);
      await upsertFuenteViva(id, vivo.url, "ok", 0, null);
      return;
    }
    console.log(`[salud] ${id} caída: ningún espejo con firma válida (${candidatos.length} probados)`);
    await upsertFuenteViva(
      id,
      baseUrl,
      "caida",
      0,
      `sin espejo con firma válida entre ${candidatos.length} candidatos`
    );
  } catch {
    /* nunca lanza */
  }
}

// ── STATS DE FIABILIDAD POR SERVIDOR ──────────────────────────

/** Registra un ÉXITO de "fuente:servidor" (p. ej. "tioanime:mp4upload").
 *  ms opcional de la verificación → media móvil (70% histórico +
 *  30% muestra). Nunca lanza. */
export async function registrarExitoServidor(clave: string, ms?: number): Promise<void> {
  try {
    const p = await prisma();
    const prev = await p.servidorStats.findUnique({ where: { clave } }).catch(() => null);
    const msPromedio =
      ms && ms > 0
        ? Math.round(prev?.msPromedio ? prev.msPromedio * 0.7 + ms * 0.3 : ms)
        : (prev?.msPromedio ?? 0);
    await p.servidorStats.upsert({
      where: { clave },
      create: { clave, exitos: 1, msPromedio, ultimoExito: new Date() },
      update: { exitos: { increment: 1 }, msPromedio, ultimoExito: new Date() },
    });
  } catch {
    /* sin BD: el ranking degrada a neutral */
  }
}

/** Registra un FALLO de "fuente:servidor" (reproductor del usuario
 *  o verificación). Nunca lanza. */
export async function registrarFalloServidor(clave: string): Promise<void> {
  try {
    const p = await prisma();
    await p.servidorStats.upsert({
      where: { clave },
      create: { clave, fallos: 1, ultimoFallo: new Date() },
      update: { fallos: { increment: 1 }, ultimoFallo: new Date() },
    });
  } catch {
    /* sin BD: el ranking degrada a neutral */
  }
}

/** Confianza 0-100 de un servidor: tasa de éxito PONDERADA POR
 *  ANTIGÜEDAD (solo cuentan stats de los últimos 7 días; semi-vida
 *  de 3,5 días). Sin datos → 55 neutral. Nunca lanza. */
export async function confianzaDe(clave: string): Promise<number> {
  try {
    const p = await prisma();
    const s = await p.servidorStats.findUnique({ where: { clave } }).catch(() => null);
    if (!s) return CONFIANZA_NEUTRA;
    const ahora = Date.now();
    const hace7d = ahora - 7 * 24 * 3600 * 1000;
    const tExito = s.ultimoExito ? s.ultimoExito.getTime() : 0;
    const tFallo = s.ultimoFallo ? s.ultimoFallo.getTime() : 0;
    if (tExito < hace7d && tFallo < hace7d) return CONFIANZA_NEUTRA; // sin datos recientes
    // Peso exponencial por antigüedad: lo de esta semana manda, lo
    // viejo se evapora (0.5^(días/3.5) ≈ nada a los 7 días).
    const dias = (t: number) => Math.max(0, (ahora - t) / (24 * 3600 * 1000));
    const pesoExito = s.exitos * Math.pow(0.5, dias(tExito) / 3.5);
    const pesoFallo = s.fallos * Math.pow(0.5, dias(tFallo) / 3.5);
    const total = pesoExito + pesoFallo;
    if (total <= 0) return CONFIANZA_NEUTRA;
    return Math.round((pesoExito / total) * 100);
  } catch {
    return CONFIANZA_NEUTRA;
  }
}

/** Etiqueta cada servidor con su confianza (0-100) y estado, y los
 *  ORDENA por fiabilidad:
 *   1. confianza < 15 (crónicamente rotos) al final del TODO
 *   2. nivelConfianza 1 (verificados) antes que 2 y 3
 *   3. dentro de cada nivel, confianza DESC
 *   4. estable: los empates conservan el orden previo (idioma/host/ms)
 *  Estados: nivel 1 → "ok" · nivel 2 → "ok"/"lento" si confianza<40 ·
 *  nivel 3 (embed sin extraer) → sin estado. Devuelve COPIA ordenada.
 *  Nunca lanza. */
export async function etiquetarServidores(servidores: ServidorVideo[]): Promise<ServidorVideo[]> {
  try {
    if (!servidores || servidores.length === 0) return servidores ?? [];
    const conConfianza = await Promise.all(
      servidores.map(async (s) => {
        const clave = `${s.fuente}:${s.servidor}`;
        const confianza = await confianzaDe(clave);
        const nivel = s.nivelConfianza ?? 3;
        let estado: ServidorVideo["estado"];
        if (nivel === 1) estado = "ok";
        else if (nivel === 2) estado = confianza < 40 ? "lento" : "ok";
        // nivel 3 (embed puro, el proxy lo resuelve al vuelo): sin estado
        return { ...s, confianza, estado } satisfies ServidorVideo;
      })
    );
    return conConfianza
      .map((s, i) => ({ s, i }))
      .sort((a, b) => {
        // 1) Los crónicamente rotos (confianza < 15) al final
        const rotoA = (a.s.confianza ?? CONFIANZA_NEUTRA) < 15 ? 1 : 0;
        const rotoB = (b.s.confianza ?? CONFIANZA_NEUTRA) < 15 ? 1 : 0;
        if (rotoA !== rotoB) return rotoA - rotoB;
        // 2) Verificados (nivel 1) primero, luego extraídos (2), luego embeds (3)
        const na = a.s.nivelConfianza ?? 3;
        const nb = b.s.nivelConfianza ?? 3;
        if (na !== nb) return na - nb;
        // 3) Dentro de cada grupo: confianza DESC
        const ca = a.s.confianza ?? CONFIANZA_NEUTRA;
        const cb = b.s.confianza ?? CONFIANZA_NEUTRA;
        if (ca !== cb) return cb - ca;
        // 4) Estable: conserva el orden previo (idioma/host/latencia)
        return a.i - b.i;
      })
      .map((x) => x.s);
  } catch {
    return servidores; // ante cualquier error: sin tocar la lista
  }
}

// ── RESUMEN DE SALUD (GET /api/v1/salud) ──────────────────────

export interface FuenteSalud {
  fuente: string;
  baseUrl: string;
  estado: string;
  latenciaMs: number;
  verificada: string;
  error: string | null;
}

export interface ServidorSalud {
  clave: string;
  exitos: number;
  fallos: number;
  msPromedio: number;
  confianza: number;
  ultimoExito: string | null;
  ultimoFallo: string | null;
}

export interface ResumenSalud {
  verificada: string;
  fuentes: FuenteSalud[];
  caidas: number;
  servidoresTop: ServidorSalud[];
  totalServidores: number;
}

/** Foto del sistema: fuentes vivas (de FuenteViva), cuántas caídas
 *  y el TOP 15 de servidores por fiabilidad. Nunca lanza. */
export async function estadoSalud(): Promise<ResumenSalud> {
  try {
    const p = await prisma();
    const vivas = (await p.fuenteViva.findMany({ orderBy: { fuente: "asc" } })) as unknown as FilaFuenteViva[];
    const stats = (await p.servidorStats.findMany({ take: 500 })) as unknown as FilaServidorStats[];
    const conConfianza = await Promise.all(
      stats.map(async (s) => ({ ...s, confianza: await confianzaDe(s.clave) }))
    );
    conConfianza.sort((a, b) => b.confianza - a.confianza || b.exitos - a.exitos);
    return {
      verificada: new Date().toISOString(),
      fuentes: vivas.map((v) => ({
        fuente: v.fuente,
        baseUrl: v.baseUrl,
        estado: v.estado,
        latenciaMs: v.latenciaMs,
        verificada: v.verificada instanceof Date ? v.verificada.toISOString() : String(v.verificada ?? ""),
        error: v.error ?? null,
      })),
      caidas: vivas.filter((v) => v.estado === "caida").length,
      servidoresTop: conConfianza.slice(0, 15).map((s) => ({
        clave: s.clave,
        exitos: s.exitos,
        fallos: s.fallos,
        msPromedio: s.msPromedio,
        confianza: s.confianza,
        ultimoExito: s.ultimoExito ? (s.ultimoExito instanceof Date ? s.ultimoExito.toISOString() : String(s.ultimoExito)) : null,
        ultimoFallo: s.ultimoFallo ? (s.ultimoFallo instanceof Date ? s.ultimoFallo.toISOString() : String(s.ultimoFallo)) : null,
      })),
      totalServidores: stats.length,
    };
  } catch {
    return {
      verificada: new Date().toISOString(),
      fuentes: [],
      caidas: 0,
      servidoresTop: [],
      totalServidores: 0,
    };
  }
}
