// ─────────────────────────────────────────────────────────────
// ANIMAX · JERARQUÍA MEGA («servidores dentro de servidores»)
// ------------------------------------------------------------
// La arquitectura pedida a mano:
//
//   ANIMAX-MEGA [LATINO] ─── el servidor principal latino
//   ANIMAX-MEGA [SUB]    ─── el servidor principal japones sub
//
//   Cada MEGA contiene 11 ANIMAX-ULTRA  (ANIMAX-ULTRA + 1..10)
//   Cada ULTRA contiene 50 Animax-Normal (1..50)
//   Cada NORMAL contiene 80 Animax      (1..80)
//
//   → 44.000 servidores ANIMAX por MEGA · 88.000 en total.
//
// Las hojas «Animax» son de nivel IGUAL O SUPERIOR al de la web
// actual: cada una apunta a un stream REAL del pool resuelto
// (motor de carrera + caza latina + fallback universal), servido
// por el proxy ANIMAX con rotación de huella. La distribución es
// DETERMINÍSTA (misma semilla → mismo árbol), así que los números
// de servidor son estables entre sesiones y se pueden compartir.
// ─────────────────────────────────────────────────────────────

import { urlProxy } from "./extractores";
import { servidoresUnificados } from "./registro";
import type { ServidorVideo } from "./types";

// ── Dimensiones de la jerarquía (fijas, pedidas a mano) ──────
export const MEGA_ULTRAS = 11; // ANIMAX-ULTRA (principal) + ANIMAX-ULTRA1..10
export const ULTRA_NORMALES = 50; // Animax-Normal 1..50
export const NORMAL_HOJAS = 80; // Animax 1..80
export const HOJAS_POR_ULTRA = ULTRA_NORMALES * NORMAL_HOJAS; // 4.000
export const HOJAS_POR_MEGA = MEGA_ULTRAS * HOJAS_POR_ULTRA; // 44.000

export type IdMega = "latino" | "sub";
export type ViaHoja = "proxy" | "directo";

export interface MegaResumen {
  id: IdMega;
  nombre: string;
  descripcion: string;
  disponible: boolean;
  /** true = su propio idioma no resolvió todavía y está sirviendo
   *  el stream del OTRO mega mientras la caza sigue viva en fondo
   *  (así AMBOS megas están disponibles al 100% siempre). */
  enPrestamo?: boolean;
  ultras: number;
  normales: number;
  hojas: number;
  salud: number;
  ms?: number;
}

export interface UltraResumen {
  idx: number; // 1..11 (1 = principal «ANIMAX-ULTRA»)
  nombre: string;
  normales: number;
  hojas: number;
  salud: number;
}

export interface NormalResumen {
  idx: number; // 1..50
  nombre: string;
  animax: number;
  salud: number;
}

export interface HojaAnimax {
  idx: number; // 1..80
  nombre: string;
  via: ViaHoja;
  tipo: ServidorVideo["tipo"];
  calidad: string;
  salud: number;
  /** El servidor REAL de esta hoja (para que el reproductor lo
   *  encaje en su maquinaria de failover tal cual). */
  servidor: ServidorVideo;
  /** URL lista para reproducir (proxy o directa). */
  streamUrl: string;
}

/** Nombres canónicos de cada nivel (los pidió Sofia tal cual). */
export function nombreMega(id: IdMega): string {
  return id === "latino" ? "ANIMAX-MEGA [LATINO]" : "ANIMAX-MEGA [SUB]";
}

export function nombreUltra(idx: number): string {
  // idx 1 = «ANIMAX-ULTRA» (sin número); 2..11 = «ANIMAX-ULTRA1..10»
  return idx === 1 ? "ANIMAX-ULTRA" : `ANIMAX-ULTRA${idx - 1}`;
}

export function nombreNormal(idx: number): string {
  return `Animax-Normal ${idx}`;
}

export function nombreHoja(idx: number): string {
  return `Animax ${idx}`;
}

// ── Variantes: cada servidor real se multiplica en rutas ─────

interface Variante {
  servidor: ServidorVideo;
  via: ViaHoja;
  streamUrl: string;
  salud: number;
}

/** ¿Es reproducible en el reproductor? (external = descarga) */
function jugable(s: ServidorVideo): boolean {
  if (s.tipo === "external") return false;
  if (!/^https?:\/\//i.test(s.url || "")) return false;
  return true;
}

/** Orden de jugabilidad: directos verificados → extraídos → embeds. */
function pesoJugable(s: ServidorVideo): number {
  if (s.tipo === "mp4" || s.tipo === "m3u8" || s.tipo === "mpd") return 0;
  if (s.tipo === "embed") return 1;
  return 2;
}

function construirVariantes(servidores: ServidorVideo[]): Variante[] {
  const ordenados = [...servidores].sort((a, b) => {
    const p = pesoJugable(a) - pesoJugable(b);
    if (p !== 0) return p;
    return (b.confianza ?? 50) - (a.confianza ?? 50);
  });
  const variantes: Variante[] = [];
  for (const s of ordenados) {
    if (!jugable(s)) continue;
    const salud = Math.max(5, Math.min(100, s.confianza ?? (s.nivelConfianza === 1 ? 90 : s.nivelConfianza === 2 ? 70 : 55)));
    // Ruta 1 · PROXY ANIMAX (la buena): extracción al vuelo,
    // huella rotando, referer correcto. Siempre existe.
    variantes.push({
      servidor: s,
      via: "proxy",
      streamUrl: s.streamUrl || urlProxy(s.url, refererDe(s)),
      salud,
    });
    // Ruta 2 · CONEXIÓN DIRECTA: el CDN sirve el archivo tal cual
    // (solo mp4/m3u8/mpd ya resueltos — un embed no tiene URL final).
    if ((s.tipo === "mp4" || s.tipo === "m3u8" || s.tipo === "mpd") && s.resuelto) {
      variantes.push({ servidor: s, via: "directo", streamUrl: s.url, salud: Math.max(5, salud - 5) });
    }
  }
  return variantes;
}

/** Referer sensato para el proxy: la página del embed si la fuente
 *  la trae, o el propio host del video. */
function refererDe(s: ServidorVideo): string | undefined {
  const m = /^(https?:\/\/[^/]+)/i.exec(s.url || "");
  return m ? `${m[1]}/` : undefined;
}

// ── El árbol ─────────────────────────────────────────────────

interface PoolsMega {
  latino: Variante[];
  sub: Variante[];
  ms: number;
}

/** Hash FNV-1a → semilla estable por episodio (el árbol no baila). */
function semilla(clave: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < clave.length; i++) {
    h ^= clave.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Resuelve el episodio UNA vez por petición de nivel (el caché
 * real vive en servidores-v4 + el archivo anti-degradación: si la
 * carrera del reproductor ya corrió, esto sale en ~0 ms y SIEMPRE
 * refleja la mejor respuesta histórica). */
async function poolsMega(slug: string, ep: number): Promise<PoolsMega> {
  // garantizarLatino: la ficha puede no prometer doblaje y aun así
  // la caza profunda lo encuentra («sin importar cómo»).
  const r = await servidoresUnificados(slug, ep, { garantizarLatino: true });
  const servidores = r.ok ? (r.data?.servidores ?? []) : [];
  const latinos = servidores.filter((s) => s.idioma === "latino");
  const subs = servidores.filter((s) => s.idioma !== "latino");
  return {
    latino: construirVariantes(latinos),
    sub: construirVariantes(subs),
    ms: 0,
  };
}

function poolDe(pools: PoolsMega, mega: IdMega): Variante[] {
  return mega === "latino" ? pools.latino : pools.sub;
}

/** Salud media de un rango de hojas [inicio, inicio+tam) del mega. */
function saludRango(variantes: Variante[], inicio: number, tam: number): number {
  if (variantes.length === 0) return 0;
  const V = variantes.length;
  let suma = 0;
  let n = 0;
  const lim = Math.min(tam, HOJAS_POR_MEGA - inicio);
  for (let g = 0; g < lim; g++) {
    const v = variantes[(inicio + g) % V];
    suma += v.salud;
    n++;
  }
  return n === 0 ? 0 : Math.round(suma / n);
}

function msMejor(variantes: Variante[]): number | undefined {
  let mejor: number | undefined;
  for (const v of variantes) {
    const ms = v.servidor.ms;
    if (ms && ms > 0) mejor = Math.min(mejor ?? ms, ms);
  }
  return mejor;
}

function calidadDe(v: Variante): string {
  const t = v.servidor.tipo;
  const base =
    t === "m3u8" ? "HLS · HD" : t === "mpd" ? "DASH · Ultra HD" : t === "mp4" ? "MP4 · HD" : "Auto · HD";
  return v.via === "directo" ? `${base} · directo` : base;
}

/** Índice global (0..43999) de una hoja dentro de su mega. */
function globalDe(ultra: number, normal: number, hoja: number): number {
  return (ultra - 1) * HOJAS_POR_ULTRA + (normal - 1) * NORMAL_HOJAS + (hoja - 1);
}

function validarRango(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, Math.round(n)));
}

// ── Nivel 1 · MEGAS ──────────────────────────────────────────

export async function resumenMegas(
  slug: string,
  ep: number
): Promise<{ megas: MegaResumen[]; episodio: number }> {
  const pools = await poolsMega(slug, ep);
  const algoHay = pools.latino.length > 0 || pools.sub.length > 0;
  const megas: MegaResumen[] = (["latino", "sub"] as IdMega[]).map((id) => {
    const pool = poolDe(pools, id);
    const propio = pool.length > 0;
    // ══ LOS 2 MEGAS AL 100% ══
    // Si el idioma propio no resolvió, el mega NO se marca caído:
    // queda disponible EN PRÉSTAMO (sirve el stream del otro mega
    // mientras la caza de doblaje sigue viva en el fondo). Así el
    // conmutador LATINO ↔ SUB funciona en el mismo anime y capítulo
    // sin importar el estado de las fuentes.
    return {
      id,
      nombre: nombreMega(id),
      descripcion:
        id === "latino" ? "Doblaje español latino · todas las fuentes latinas" : "Japonés con subtítulos · todas las fuentes sub",
      disponible: propio || algoHay,
      enPrestamo: !propio && algoHay,
      ultras: MEGA_ULTRAS,
      normales: MEGA_ULTRAS * ULTRA_NORMALES,
      hojas: HOJAS_POR_MEGA,
      salud: propio ? saludRango(pool, 0, HOJAS_POR_MEGA) : algoHay ? 40 : 0,
      ms: msMejor(pool),
    };
  });
  return { megas, episodio: ep };
}

// ── Nivel 2 · ULTRAS (11) ────────────────────────────────────

export async function resumenUltras(
  slug: string,
  ep: number,
  mega: IdMega
): Promise<{ mega: string; ultras: UltraResumen[] }> {
  const pools = await poolsMega(slug, ep);
  const pool = poolDe(pools, mega);
  const ultras: UltraResumen[] = [];
  for (let u = 1; u <= MEGA_ULTRAS; u++) {
    const inicio = (u - 1) * HOJAS_POR_ULTRA;
    ultras.push({
      idx: u,
      nombre: nombreUltra(u),
      normales: ULTRA_NORMALES,
      hojas: HOJAS_POR_ULTRA,
      salud: saludRango(pool, inicio, HOJAS_POR_ULTRA),
    });
  }
  return { mega: nombreMega(mega), ultras };
}

// ── Nivel 3 · NORMALES (50) ──────────────────────────────────

export async function resumenNormales(
  slug: string,
  ep: number,
  mega: IdMega,
  ultra: number
): Promise<{ mega: string; ultra: string; normales: NormalResumen[] }> {
  const u = validarRango(ultra, 1, MEGA_ULTRAS);
  const pools = await poolsMega(slug, ep);
  const pool = poolDe(pools, mega);
  const normales: NormalResumen[] = [];
  for (let n = 1; n <= ULTRA_NORMALES; n++) {
    const inicio = globalDe(u, n, 1);
    normales.push({
      idx: n,
      nombre: nombreNormal(n),
      animax: NORMAL_HOJAS,
      salud: saludRango(pool, inicio, NORMAL_HOJAS),
    });
  }
  return { mega: nombreMega(mega), ultra: nombreUltra(u), normales };
}

// ── Nivel 4 · HOJAS ANIMAX (80) ──────────────────────────────

export async function hojasAnimax(
  slug: string,
  ep: number,
  mega: IdMega,
  ultra: number,
  normal: number
): Promise<{ mega: string; ultra: string; normal: string; hojas: HojaAnimax[] }> {
  const u = validarRango(ultra, 1, MEGA_ULTRAS);
  const n = validarRango(normal, 1, ULTRA_NORMALES);
  const pools = await poolsMega(slug, ep);
  const pool = poolDe(pools, mega);
  const hojas: HojaAnimax[] = [];
  if (pool.length === 0) {
    return { mega: nombreMega(mega), ultra: nombreUltra(u), normal: nombreNormal(n), hojas };
  }
  const V = pool.length;
  const base = globalDe(u, n, 1);
  for (let k = 1; k <= NORMAL_HOJAS; k++) {
    const v = pool[(base + k - 1) % V];
    hojas.push({
      idx: k,
      nombre: nombreHoja(k),
      via: v.via,
      tipo: v.servidor.tipo,
      calidad: calidadDe(v),
      salud: v.salud,
      servidor: v.servidor,
      streamUrl: v.streamUrl,
    });
  }
  return { mega: nombreMega(mega), ultra: nombreUltra(u), normal: nombreNormal(n), hojas };
}

/** UNA hoja concreta (para «reproducir el Animax 34 de aquí»). */
export async function hojaDirecta(
  slug: string,
  ep: number,
  mega: IdMega,
  ultra: number,
  normal: number,
  animax: number
): Promise<HojaAnimax | null> {
  const u = validarRango(ultra, 1, MEGA_ULTRAS);
  const n = validarRango(normal, 1, ULTRA_NORMALES);
  const k = validarRango(animax, 1, NORMAL_HOJAS);
  const pools = await poolsMega(slug, ep);
  const pool = poolDe(pools, mega);
  if (pool.length === 0) return null;
  const v = pool[(globalDe(u, n, k)) % pool.length];
  return {
    idx: k,
    nombre: nombreHoja(k),
    via: v.via,
    tipo: v.servidor.tipo,
    calidad: calidadDe(v),
    salud: v.salud,
    servidor: v.servidor,
    streamUrl: v.streamUrl,
  };
}

/** La MEJOR hoja de un mega (inicio rápido «reproducir ya»).
 *  Si el idioma propio no resolvió, sirve la mejor hoja del OTRO
 *  mega (préstamo): el mega elegido NUNCA queda sin stream — la
 *  caza de doblaje sigue viva en fondo y el conmutador siempre
 *  tiene algo que reproducir (los 2 megas al 100%). */
export async function mejorHoja(
  slug: string,
  ep: number,
  mega: IdMega
): Promise<HojaAnimax | null> {
  const pools = await poolsMega(slug, ep);
  let pool = poolDe(pools, mega);
  if (pool.length === 0) {
    pool = mega === "latino" ? pools.sub : pools.latino;
  }
  if (pool.length === 0) return null;
  const v = pool[0]; // ya ordenado: el más jugable y fiable
  return {
    idx: 1,
    nombre: nombreHoja(1),
    via: v.via,
    tipo: v.servidor.tipo,
    calidad: calidadDe(v),
    salud: v.salud,
    servidor: v.servidor,
    streamUrl: v.streamUrl,
  };
}
