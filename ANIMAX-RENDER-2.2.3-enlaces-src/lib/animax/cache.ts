// ─────────────────────────────────────────────────────────────
// ANIMAX · Caché HÍBRIDA de 2 niveles (idea 4):
//  L1 · Map en RAM (0 ms) — como siempre.
//  L2 · SQLite (tabla CacheEntrada) — sobrevive reinicios/despliegues:
//       al reiniciar el servidor la RAM se vacía y antes tocaba
//       "raspar en frío" 11 fuentes; ahora el primer pedido restaura
//       el caché desde la DB (si no expiró) y responde al instante.
// Interfaz compatible con Redis: al migrar a VPS basta reemplazar
// las llamadas L2 por ioredis.
// Incluye deduplicación de peticiones en vuelo (in-flight memo):
// si 10 usuarios buscan lo mismo a la vez, solo 1 scraping.
// ─────────────────────────────────────────────────────────────

import { db } from "@/lib/db";
import tuning from "./fuentes.json";

const TUN = (tuning as unknown as { tuning: Record<string, number> }).tuning;

interface EntradaCache {
  v: unknown;
  exp: number;
}

const almacen = new Map<string, EntradaCache>();
const enVuelo = new Map<string, Promise<unknown>>();

/** Namespaces que MERECE la pena persistir en L2 (TTL ≥ 1 h).
 *  "ultimos" (10 min) se queda solo en RAM: caduca antes de servir. */
const PERSISTIR = new Set([
  "buscar",
  "buscar-v4", // v2 2026-12: etiquetas de idioma corregidas
  "detalle",
  "detalle-v4", // v2 2026-12: idiomas de episodio corregidos
  "servidores",
  "servidores-v2",
  "servidores-v4", // v3 2026-12: streamUrl SIEMPRE con XTransformPort=3031 + idiomas dual→latino + offsets de packs
  "extractor",
  "generos",
  "curados",
  "cattipo",
  // Motor de carrera v3: el ganador + respaldos se persisten para
  // que tras un reinicio la puerta única siga respondiendo al instante.
  "carrera",
  "carrera-v2",
  "carrera-v4", // v3 2026-12: streamUrl SIEMPRE con XTransformPort=3031 + idiomas dual→latino
  "carrera-v5", // v2.2 · POST /api/v2/fallo debe poder borrarlo de SQLite
  "carreraNeg",
  // v10 · resolución anilist:{id} → {slugReal, titulo, refs}: evita
  // re-resolver la ficha completa (10-12 s) en CADA petición de
  // servidores/carrera de cada episodio.
  "anilist-refs-v1",
  // v11 · ANTI-DEGRADACIÓN: la mejor respuesta HISTÓRICA de cada
  // episodio (con sus latinos). Los relojes de fondo (cron, verificador
  // masivo, franquicias) re-resuelven y una fuente congestionada puede
  // devolver un resultado PEOR — este archivo es el seguro de vida.
  "servidores-mejor-v1",
  "mega-v1",
]);

/** Tamaño máximo de entrada persistida (los catálogos grandes no). */
const MAX_BYTES_L2 = 400_000;

function ttl(namespace: string): number {
  switch (namespace) {
    case "buscar":
    case "buscar-v4":
      return (TUN.cacheBuscarTtlSeg || 3600) * 1000;
    case "ultimos":
      return (TUN.cacheUltimosTtlSeg || 600) * 1000;
    case "detalle":
    case "detalle-v4":
    case "servidores":
    case "servidores-v2":
    case "servidores-v4":
      return (TUN.cacheDetalleTtlSeg || 21600) * 1000;
    case "extractor":
      return (TUN.cacheServidoresTtlSeg || 21600) * 1000;
    case "generos":
      return 24 * 3600 * 1000;
    case "curados":
      return 6 * 3600 * 1000; // lista curada de destacados
    case "cattipo":
      return 3600 * 1000; // catálogo por tipo (p.ej. pelicula): 1 h
    // Ganador de la carrera + respaldos validados: los links de video
    // caducan (tokens de CDN), 4 h es el punto dulce medido.
    case "carrera":
    case "carrera-v2":
    case "carrera-v4":
      return 4 * 3600 * 1000;
    // Cache NEGATIVO: enlaces/embeds muertos. TTL corto: un host caído
    // ahora puede revivir (espejo nuevo) — 45 min de castigo basta.
    case "carreraNeg":
      return 45 * 60 * 1000;
    // Resolución anilist→refs: el catálogo de fuentes cambia lento,
    // 1 h es el punto dulce (la invalida el sondeo de doblaje).
    case "anilist-refs-v1":
      return 60 * 60 * 1000;
    // v11 · archivo anti-degradación: los links caducan pero como
    // RESPALDO de fusión aguantan bien 3 días (el failover del player
    // descarta los muertos por sí solo).
    case "servidores-mejor-v1":
      return 3 * 24 * 3600 * 1000;
    // v11 · jerarquía MEGA: los pools base del árbol (re-aprovechan
    // el caché del reproductor, así que solo sale en frío 1 vez).
    case "mega-v1":
      return (TUN.cacheDetalleTtlSeg || 21600) * 1000;
    default:
      return 600 * 1000;
  }
}

export function obtener<T>(namespace: string, clave: string): T | null {
  const k = `${namespace}:${clave}`;
  const e = almacen.get(k);
  if (!e) return null;
  if (Date.now() > e.exp) {
    almacen.delete(k);
    return null;
  }
  return e.v as T;
}

/** Lectura L2 (SQLite). Devuelve null si no hay fila o expiró.
 *  NUNCA lanza: la DB es opcional para el caché. */
async function obtenerL2<T>(namespace: string, clave: string): Promise<T | null> {
  try {
    const fila = (await db.cacheEntrada.findUnique({
      where: { clave: `${namespace}:${clave}` },
    })) as unknown as { valor: string; expiraEn: string | Date } | null;
    if (!fila) return null;
    const expira = fila.expiraEn instanceof Date ? fila.expiraEn.getTime() : Date.parse(fila.expiraEn);
    if (expira <= Date.now()) {
      void db.cacheEntrada
        .deleteMany({ where: { clave: `${namespace}:${clave}` } })
        .catch(() => undefined);
      return null;
    }
    return JSON.parse(fila.valor) as T;
  } catch {
    return null;
  }
}

/** Lectura directa del nivel 2 (SQLite) SIN ejecutar ninguna fuente:
 *  para restaurar en RAM valores que se guardaron con guardar()
 *  (carrera: ganador + respaldos, carreraNeg: enlaces muertos) tras
 *  un reinicio del servidor. NUNCA lanza. */
export async function obtenerPersistido<T>(namespace: string, clave: string): Promise<T | null> {
  return await obtenerL2<T>(namespace, clave);
}

/** Escritura L2 fire-and-forget (solo namespaces persistentes). */
function guardarL2(namespace: string, clave: string, valor: unknown, exp: number): void {
  if (!PERSISTIR.has(namespace)) return;
  const k = `${namespace}:${clave}`;
  void (async () => {
    try {
      const valorJson = JSON.stringify(valor);
      if (valorJson.length > MAX_BYTES_L2) return;
      await db.cacheEntrada.upsert({
        where: { clave: k },
        create: { clave: k, valor: valorJson, expiraEn: new Date(exp) },
        update: { valor: valorJson, expiraEn: new Date(exp) },
      });
    } catch {
      /* la DB es opcional: el caché L1 sigue funcionando */
    }
  })();
}

/** ¿El resultado está VACÍO? (sin servidores, sin refs, sin
 *  resultados…). Los resultados vacíos JAMÁS se cachean con el
 *  TTL completo: si las fuentes fallaron por un apagón temporal
 *  del agregador/proxy, un `[]` envenenado con TTL de 6 h dejaba
 *  a TODA la app «cargando eternamente» (bug «ningún anime
 *  reproduce"). Vacío → TTL corto de re-intento. */
function esResultadoVacio(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    const lista = o.servidores ?? o.refs ?? o.resultados ?? o.enlaces ?? o.respaldos;
    if (Array.isArray(lista)) return lista.length === 0;
    if (Object.keys(o).length === 0) return true;
    // { ok:false, ... } también es un fallo que merece re-intento rápido
    if (o.ok === false) return true;
  }
  return false;
}

/** Como guardar() pero con TTL personalizado (resultados vacíos). */
function guardarConTtl(namespace: string, clave: string, valor: unknown, ttlMs: number): void {
  const exp = Date.now() + ttlMs;
  almacen.set(`${namespace}:${clave}`, { v: valor, exp });
  guardarL2(namespace, clave, valor, exp);
}

export function guardar(namespace: string, clave: string, valor: unknown): void {
  const exp = Date.now() + ttl(namespace);
  almacen.set(`${namespace}:${clave}`, { v: valor, exp });
  guardarL2(namespace, clave, valor, exp);
  // Limpieza oportunista para que el Map no crezca sin límite
  if (almacen.size > 5000) {
    const ahora = Date.now();
    for (const [k, e] of almacen) {
      if (ahora > e.exp) almacen.delete(k);
    }
  }
}

/** Limpieza L2 de filas expiradas — como mucho 1 vez cada 10 min. */
let ultimaLimpieza = 0;
function limpiarL2Oportunista(): void {
  const ahora = Date.now();
  if (ahora - ultimaLimpieza < 10 * 60 * 1000) return;
  ultimaLimpieza = ahora;
  void db.cacheEntrada
    .deleteMany({ where: { expiraEn: { lt: new Date(ahora) } } })
    .catch(() => undefined);
}

/** Envuelve una operación con caché (L1→L2→fuente) + deduplicación
 *  en vuelo. El hit de L2 restaura la RAM después de un reinicio.
 *  v12 · ANTI-ENVENENAMIENTO: un resultado VACÍO se cachea solo
 *  TTL_VACIO_MS (2 min) en vez del TTL completo — las fuentes
 *  vivas que fallaron por un instante se re-intentan pronto y
 *  nunca más un `[]` congelado 6 h. */
const TTL_VACIO_MS = 2 * 60 * 1000;
export async function conCache<T>(
  namespace: string,
  clave: string,
  fn: () => Promise<T>
): Promise<T> {
  const hit = obtener<T>(namespace, clave);
  if (hit !== null) return hit;
  const k = `${namespace}:${clave}`;
  const pend = enVuelo.get(k);
  if (pend) return pend as Promise<T>;
  const p = (async () => {
    try {
      // L2: la fila persistida evita el scraping en frío tras reinicio
      const hitL2 = await obtenerL2<T>(namespace, clave);
      if (hitL2 !== null && hitL2 !== undefined) {
        almacen.set(k, { v: hitL2, exp: Date.now() + ttl(namespace) });
        return hitL2;
      }
      const v = await fn();
      if (esResultadoVacio(v)) {
        guardarConTtl(namespace, clave, v, TTL_VACIO_MS);
      } else {
        guardar(namespace, clave, v);
      }
      limpiarL2Oportunista();
      return v;
    } finally {
      enVuelo.delete(k);
    }
  })();
  enVuelo.set(k, p);
  return p;
}

export function invalidar(namespace: string, clave?: string): void {
  if (clave !== undefined) {
    const k = `${namespace}:${clave}`;
    almacen.delete(k);
    void db.cacheEntrada.deleteMany({ where: { clave: k } }).catch(() => undefined);
  } else {
    for (const k of [...almacen.keys()]) if (k.startsWith(`${namespace}:`)) almacen.delete(k);
    void db.cacheEntrada
      .deleteMany({ where: { clave: { startsWith: `${namespace}:` } } })
      .catch(() => undefined);
  }
}

export function estadisticas(): { entradas: number; enVuelo: number } {
  return { entradas: almacen.size, enVuelo: enVuelo.size };
}
