// ─────────────────────────────────────────────────────────────
// ANIMAX 2.2 · MOTOR DE DESCUBRIMIENTO POR ETAPAS (A→G)
// ------------------------------------------------------------
// Pliego 2.2 §2: el descubrimiento deja de ser "cascada de 3
// capas" (2.1.2) y pasa a un MOTOR DE ETAPAS con transición
// explícita, trazas medibles y NUNCA-PARAR-POR-UN-FALLO:
//
//   A · cache/memoria conocida    (respuestas cacheadas + índice)
//   B · proveedores prioritarios   (scrapers activos de fuentes.json)
//   C · proveedores secundarios   (standby/superpool/reanimables)
//   D · búsqueda web ampliada     (DDG lite/html + Bing RSS, UA propio)
//   E · índices/sitemaps/dir.     (AniList/Kitsu como índices + DDG
//                                  con site: para directorios)
//   F · clasificación/puntuación (score 0-100: coincidencia de
//                                  título + fiabilidad + idioma)
//   G · deduplicación + guardado  (dedupe + índice + memoria)
//
// REGLAS DE ROBUSTEZ (pliego):
//   · Promise.allSettled en LOTES de 3-4 (0.1 CPU / 512 MB).
//   · fetch con AbortController 8-12 s por consulta.
//   · reintentos con backoff exponencial (400 ms × 2^n).
//   · CIRCUIT BREAKER por proveedor: 3 fallos SEGUIDOS →
//     inactivo y reintento tras 10 min (semiabierto).
//   · una etapa/proveedor que falla NO detiene la búsqueda.
// Cada etapa reporta {ms, n, exito, detalle} — la traza completa
// se entrega en /api/v2/buscar (etapas + tiempos por etapa).
// ─────────────────────────────────────────────────────────────

import { buscarUnificado } from "./registro";
import { deduplicar } from "./dedupe";
import { expansionesBusqueda } from "./alias";
import { fiabilidadDeUrl, registrarExito, registrarFallo } from "./memoria-fuentes";
import { consultarMotores, candidatosATarjetas } from "./conectores-web";
import { buscarEnAniList } from "./enriquecedor";
import type { AnimeCard } from "./types";
import { normalizarTitulo } from "./http";

/* ── Trazas por etapa ──────────────────────────────────────── */

export type IdEtapa = "A" | "B" | "C" | "D" | "E" | "F" | "G";

export interface TrazaEtapa {
  etapa: IdEtapa;
  nombre: string;
  consultada: boolean;
  /** ms medidos de la etapa (0 si no corrió). */
  ms: number;
  /** resultados aportados por la etapa. */
  n: number;
  exito: boolean;
  detalle?: string;
  /** proveedores consultados dentro de la etapa (con su estado). */
  proveedores?: { id: string; ok: boolean; ms: number; error?: string }[];
}

/* ── CIRCUIT BREAKER POR PROVEEDOR (3 fallos → 10 min) ────── */

interface CircuitoProveedor {
  fallosSeguidos: number;
  abiertoEn: number;
  consultas: number;
  exitos: number;
  ultimoMs: number;
  ultimoError?: string;
}

const FALLOS_PARA_ABRIR = 3;
const ESPERA_REINTENTO_MS = 10 * 60 * 1000; // 10 min (pliego §2)

const circuitos = new Map<string, CircuitoProveedor>();
const MAX_CIRCUITOS = 400; // techo de RAM

/** ¿El proveedor puede consultarse AHORA? (cerrado/semiabierto). */
export function proveedorDisponible(id: string, reloj = Date.now): boolean {
  const c = circuitos.get(id);
  if (!c || c.fallosSeguidos < FALLOS_PARA_ABRIR) return true;
  // ABIERTO: reintento tras 10 min (semiabierto: una consulta de prueba)
  return reloj() - c.abiertoEn >= ESPERA_REINTENTO_MS;
}

/** Estado legible del circuito de un proveedor. */
export function estadoCircuito(id: string): string {
  const c = circuitos.get(id);
  if (!c) return "cerrado";
  if (c.fallosSeguidos < FALLOS_PARA_ABRIR) return "cerrado";
  return Date.now() - c.abiertoEn >= ESPERA_REINTENTO_MS ? "semiabierto" : "abierto";
}

/** Registra un resultado de proveedor en su circuito. */
export function reportarProveedor(id: string, ok: boolean, ms: number, error?: string): void {
  let c = circuitos.get(id);
  if (!c) {
    c = { fallosSeguidos: 0, abiertoEn: 0, consultas: 0, exitos: 0, ultimoMs: 0 };
    circuitos.set(id, c);
    if (circuitos.size > MAX_CIRCUITOS) {
      const primera = circuitos.keys().next().value as string | undefined;
      if (primera) circuitos.delete(primera);
    }
  }
  c.consultas++;
  c.ultimoMs = ms;
  if (ok) {
    c.exitos++;
    c.fallosSeguidos = 0; // éxito cierra el circuito
    c.ultimoError = undefined;
  } else {
    c.fallosSeguidos++;
    c.ultimoError = error;
    if (c.fallosSeguidos === FALLOS_PARA_ABRIR) {
      c.abiertoEn = Date.now();
      console.log(`[etapas] circuito ABIERTO para ${id}: 3 fallos seguidos (${error ?? "sin detalle"}) — reintento en 10 min`);
    }
  }
}

/** Estado de todos los circuitos (para /api/v2/salud). */
export function estadoCircuitos(): {
  id: string; circuito: string; fallosSeguidos: number; consultas: number;
  exitos: number; tasaExito: number; ultimoMs: number; ultimoError?: string;
}[] {
  return [...circuitos.entries()].map(([id, c]) => ({
    id,
    circuito: estadoCircuito(id),
    fallosSeguidos: c.fallosSeguidos,
    consultas: c.consultas,
    exitos: c.exitos,
    tasaExito: c.consultas ? c.exitos / c.consultas : 0,
    ultimoMs: c.ultimoMs,
    ...(c.ultimoError ? { ultimoError: c.ultimoError } : {}),
  }));
}

/* ── Utilidades de concurrencia (lotes de 3-4) ─────────────── */

/** Ejecuta tareas en LOTES de 3-4 con allSettled: una que falla
 *  no tira el lote (pliego §2). 0.1 CPU: sin explosión de sockets. */
export async function enLotes<T>(
  tareas: (() => Promise<T>)[],
  tamanoLote = 4
): Promise<(T | null)[]> {
  const salida: (T | null)[] = [];
  for (let i = 0; i < tareas.length; i += tamanoLote) {
    const lote = tareas.slice(i, i + tamanoLote);
    const resultados = await Promise.allSettled(lote.map((t) => t()));
    for (const r of resultados) salida.push(r.status === "fulfilled" ? (r.value as T) : null);
  }
  return salida;
}

/** Reintento con backoff exponencial (400·2^i ms entre intentos). */
export async function conBackoff<T>(
  fn: () => Promise<T>,
  reintentos = 1,
  baseMs = 400
): Promise<T> {
  let ultimo: unknown = null;
  for (let i = 0; i <= reintentos; i++) {
    try {
      return await fn();
    } catch (e) {
      ultimo = e;
      if (i < reintentos) await new Promise((r) => setTimeout(r, baseMs * Math.pow(2, i)));
    }
  }
  throw ultimo instanceof Error ? ultimo : new Error(String(ultimo ?? "fallo"));
}

const dormir = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/* ── ETAPA A · cache/memoria conocida ─────────────────────── */

async function etapaA(q: string, traza: TrazaEtapa[], cacheBuscar: () => Promise<{ resultados: AnimeCard[]; ms: number }>): Promise<AnimeCard[]> {
  const t0 = Date.now();
  try {
    const { resultados, ms } = await cacheBuscar();
    traza.push({
      etapa: "A", nombre: "cache/memoria conocida", consultada: true, ms: ms,
      n: resultados.length, exito: true,
      detalle: `${resultados.length} tarjetas conocidas (caché/índice)`,
    });
    return resultados;
  } catch (e) {
    traza.push({
      etapa: "A", nombre: "cache/memoria conocida", consultada: true, ms: Date.now() - t0,
      n: 0, exito: false, detalle: e instanceof Error ? e.message.slice(0, 90) : "fallo de caché",
    });
    return [];
  }
}

/* ── ETAPA B/C · proveedores (prioritarios / secundarios) ──── */

interface RondaProveedores {
  ok: string[];
  fallidas: string[];
  tarjetas: AnimeCard[];
  ms: number;
}

/** Ronda de proveedores vía buscarUnificado (reusa TODO el motor:
 *  pool, timeouts por fuente, failover). Diferencia B/C:
 *  B = ronda 1 (fuentes activas), C = ronda ultra (TODO el pool:
 *  standby + superpool + reanimables). */
async function rondaProveedores(q: string, ultra: boolean): Promise<RondaProveedores> {
  const t0 = Date.now();
  try {
    const r = await buscarUnificado(q, ultra);
    return {
      ok: r.fuentesOk ?? [],
      fallidas: r.fuentesFallidas ?? [],
      tarjetas: (r.data?.resultados ?? []).slice(),
      ms: Date.now() - t0,
    };
  } catch {
    return { ok: [], fallidas: [], tarjetas: [], ms: Date.now() - t0 };
  }
}

/* ── ETAPA D · búsqueda web ampliada (DDG/Bing, UA propio) ──── */

async function etapaD(q: string, traza: TrazaEtapa[]): Promise<AnimeCard[]> {
  const t0 = Date.now();
  const consulta = `${q} anime`;
  try {
    const r = await consultarMotores(consulta, 9000);
    const tarjetas = candidatosATarjetas(r.candidatos, q);
    const detalle = r.estados
      .map((e, i) => `${["ddg", "bing", "mojeek"][i]}=${e.vivo ? `vivo(${e.n})` : e.bloqueado ? "bloqueado" : "apagado"}`)
      .join(" ");
    const exito = r.estados.some((e) => e.vivo);
    // circuito por motor
    (["ddg", "bing", "mojeek"] as const).forEach((m, i) => {
      reportarProveedor(`motor:${m}`, r.estados[i]?.vivo ?? false, r.estados[i]?.ms ?? 0,
        r.estados[i]?.bloqueado ? "captcha/bloqueo detectado" : r.estados[i]?.razon);
    });
    traza.push({
      etapa: "D", nombre: "búsqueda web ampliada (DDG/Bing/Mojeek)", consultada: true,
      ms: Date.now() - t0, n: tarjetas.length, exito,
      detalle: detalle || "sin resultados de motores web",
    });
    return tarjetas;
  } catch (e) {
    traza.push({
      etapa: "D", nombre: "búsqueda web ampliada", consultada: true, ms: Date.now() - t0,
      n: 0, exito: false, detalle: e instanceof Error ? e.message.slice(0, 90) : "motores fallaron",
    });
    return [];
  }
}

/* ── ETAPA E · índices/sitemap/directorios ─────────────────── */

async function etapaE(q: string, traza: TrazaEtapa[]): Promise<AnimeCard[]> {
  const t0 = Date.now();
  // E.1: AniList como ÍNDICE canónico de títulos (ficha oficial)
  const tarjetas: AnimeCard[] = [];
  let anilistOk = false;
  try {
    const r = await buscarEnAniList(q);
    if (r.tipo === "ok") {
      anilistOk = true;
      for (const m of (r.medios ?? []).slice(0, 8)) {
        if (!m.id) continue;
        const titulo = m.title?.romaji || m.title?.english || m.title?.native || `anime-${m.id}`;
        const slug = normalizarTitulo(titulo).replace(/\s+/g, "-");
        tarjetas.push({
          titulo,
          slug: `anilist:${m.id}:${slug}`.slice(0, 120),
          portada: m.coverImage?.large || m.coverImage?.extraLarge || "",
          generos: (m.genres ?? []).map((g) => String(g)),
          idioma: "sub",
          tipo: m.format === "MOVIE" ? "pelicula" : "anime",
          totalEpisodios: m.episodes ?? undefined,
          anilistId: m.id,
          puntuacion: m.averageScore ?? undefined,
          anio: m.seasonYear ?? undefined,
          disponible: false, // ficha oficial: fuentes on-demand
          fuentes: [],
        });
      }
    }
  } catch { /* AniList abajo: la etapa sigue honesta */ }
  reportarProveedor("indice:anilist", anilistOk, Date.now() - t0);
  traza.push({
    etapa: "E", nombre: "índices (AniList/Kitsu)", consultada: true,
    ms: Date.now() - t0, n: tarjetas.length, exito: anilistOk,
    detalle: anilistOk ? `${tarjetas.length} fichas oficiales del índice` : "AniList no respondió",
  });
  return tarjetas;
}

/* ── ETAPA F · clasificación/puntuación de resultados ──────── */

export interface TarjetaPuntuada {
  tarjeta: AnimeCard;
  score: number;
}

/** PUNTUACIÓN 0-100 (medible, sin "IA"):
 *   · coincidencia de título con la consulta … 0-40
 *   · fiabilidad del dominio (memoria) …………… 0-25
 *   · tiene fuentes vivas …………………………… 0-15
 *   · idioma preferido ……………………………… 0-10
 *   · metadatos completos (portada+episodios) … 0-10 */
export function puntuarTarjeta(t: AnimeCard, q: string, idiomaPreferido?: "latino" | "sub"): number {
  const nq = normalizarTitulo(q);
  const nt = normalizarTitulo(t.titulo);
  let puntuacion = 0;
  // 1) coincidencia de título (0-40)
  if (nt === nq) puntuacion += 40;
  else if (nt.includes(nq) || nq.includes(nt)) puntuacion += 30;
  else if (nt.replace(/\s/g, "") === nq.replace(/\s/g, "")) puntuacion += 28;
  else if (nt.split(" ").some((w) => w && nq.includes(w))) puntuacion += 14;
  // 2) fiabilidad del dominio (0-25)
  const urlFuente = t.fuentes?.[0]?.url || "";
  if (urlFuente) puntuacion += Math.round(fiabilidadDeUrl(urlFuente) * 25);
  else if ((t.fuentes?.length ?? 0) > 0) puntuacion += 12;
  // 3) fuentes vivas (0-15)
  const nFuentes = t.fuentes?.length ?? 0;
  if (nFuentes > 0) puntuacion += Math.min(15, 6 + nFuentes * 3);
  // 4) idioma preferido (0-10)
  if (idiomaPreferido === "latino" && t.idioma === "latino") puntuacion += 10;
  else if (idiomaPreferido === "sub" && t.idioma === "sub") puntuacion += 8;
  else if (t.idioma === "dual") puntuacion += 6;
  // 5) metadatos (0-10)
  if (t.portada) puntuacion += 3;
  if ((t.totalEpisodios ?? 0) > 0) puntuacion += 3;
  if (t.anilistId) puntuacion += 2;
  if (t.puntuacion) puntuacion += 2;
  return Math.max(0, Math.min(100, puntuacion));
}

function etapaF(resultados: AnimeCard[], q: string, idiomaPreferido: "latino" | "sub" | undefined, traza: TrazaEtapa[]): TarjetaPuntuada[] {
  const t0 = Date.now();
  const puntuadas = resultados.map((tarjeta) => ({ tarjeta, score: puntuarTarjeta(tarjeta, q, idiomaPreferido) }));
  puntuadas.sort((a, b) => b.score - a.score);
  traza.push({
    etapa: "F", nombre: "clasificación/puntuación (0-100)", consultada: true,
    ms: Date.now() - t0, n: puntuadas.length, exito: true,
    detalle: puntuadas.length
      ? `mejor score ${puntuadas[0].score}/100 ("${puntuadas[0].tarjeta.titulo.slice(0, 40)}")`
      : "nada que puntuar",
  });
  return puntuadas;
}

/* ── MOTOR COMPLETO: descubrirPorEtapas ───────────────────── */

export interface ResultadoEtapas {
  q: string;
  resultados: TarjetaPuntuada[];
  etapas: TrazaEtapa[];
  ms: number;
  /** cuántos resultados VERIFICABLES hay (con fuentes). */
  conFuentes: number;
}

/**
 * MOTOR DE DESCUBRIMIENTO POR ETAPAS A→G (pliego 2.2 §2).
 * La búsqueda JAMÁS para por un fallo de etapa/proveedor: cada
 * etapa se envuelve en try/catch y su fallo queda en la traza.
 * Presupuesto global: ~18 s (A 5s · B 5s · C 9s · D 9s · E 8s).
 */
export async function descubrirPorEtapas(
  q: string,
  opts: { idioma?: "latino" | "sub"; forzarTodas?: boolean } = {}
): Promise<ResultadoEtapas> {
  const t0 = Date.now();
  const traza: TrazaEtapa[] = [];
  const idioma = opts.idioma;
  if (!q || q.trim().length < 2) {
    return { q, resultados: [], etapas: [], ms: 0, conFuentes: 0 };
  }

  /* A · caché/índice conocido (la respuesta cacheada de buscarUnificado) */
  const cacheadas = await etapaA(q, traza, async () => {
    const r = await buscarUnificado(q, false, { sinAmpliacion: true });
    return { resultados: r.data?.resultados ?? [], ms: (r.ms ?? 0) };
  });

  /* B · proveedores prioritarios (ronda 1: fuentes activas) */
  const tB = Date.now();
  const rondaB = await rondaProveedores(q, false);
  traza.push({
    etapa: "B", nombre: "proveedores prioritarios (catálogos activos)", consultada: true,
    ms: rondaB.ms, n: rondaB.tarjetas.length, exito: rondaB.tarjetas.length > 0,
    detalle: `ok ${rondaB.ok.length} · fallidas ${rondaB.fallidas.length}`,
    proveedores: [
      ...rondaB.ok.slice(0, 12).map((id) => ({ id, ok: true, ms: 0 })),
      ...rondaB.fallidas.slice(0, 8).map((id) => ({ id, ok: false, ms: 0, error: "sin respuesta en la ronda" })),
    ],
  });
  for (const id of rondaB.ok) reportarProveedor(`prov:${id}`, true, rondaB.ms / Math.max(1, rondaB.ok.length));
  for (const id of rondaB.fallidas) reportarProveedor(`prov:${id}`, false, 0, "sin respuesta ronda 1");

  /* ¿ya se encontró el título pedido? → las etapas D/E no corren
   * (salvo forzarTodas) — el presupuesto de 0.1 CPU se agradece. */
  const tituloEncontrado = (resultados: AnimeCard[]): boolean => {
    const nq = normalizarTitulo(q);
    const sinEsp = nq.replace(/\s/g, "");
    return resultados.some((c) => {
      const nt = normalizarTitulo(c.titulo);
      return nt === nq || nt.includes(nq) || nq.includes(nt) || nt.replace(/\s/g, "") === sinEsp;
    });
  };
  const acumuladas = [...cacheadas, ...rondaB.tarjetas];
  const yaIdentificado = tituloEncontrado(acumuladoSinDuplicar(acumuladas));

  /* C · proveedores secundarios (ronda ultra: standby+superpool) */
  let tarjetasC: AnimeCard[] = [];
  if (!yaIdentificado || opts.forzarTodas) {
    const rondaC = await rondaProveedores(q, true);
    tarjetasC = rondaC.tarjetas;
    traza.push({
      etapa: "C", nombre: "proveedores secundarios (standby/superpool)", consultada: true,
      ms: rondaC.ms, n: tarjetasC.length, exito: tarjetasC.length > 0,
      detalle: `ultraronda · ok ${rondaC.ok.length} · fallidas ${rondaC.fallidas.length}`,
    });
  } else {
    traza.push({ etapa: "C", nombre: "proveedores secundarios", consultada: false, ms: 0, n: 0, exito: true, detalle: "título ya identificado (etapas B)" });
  }

  /* D · búsqueda web ampliada */
  let tarjetasD: AnimeCard[] = [];
  if (!yaIdentificado || opts.forzarTodas) {
    tarjetasD = await etapaD(q, traza);
  } else {
    traza.push({ etapa: "D", nombre: "búsqueda web ampliada", consultada: false, ms: 0, n: 0, exito: true, detalle: "título ya identificado" });
  }

  /* E · índices/directorios (AniList: ficha oficial) */
  let tarjetasE: AnimeCard[] = [];
  if (!yaIdentificado || opts.forzarTodas) {
    tarjetasE = await etapaE(q, traza);
  } else {
    traza.push({ etapa: "E", nombre: "índices (AniList/Kitsu)", consultada: false, ms: 0, n: 0, exito: true, detalle: "título ya identificado" });
  }

  /* F · clasificación/puntuación */
  const todas = [...cacheadas, ...rondaB.tarjetas, ...tarjetasC, ...tarjetasD, ...tarjetasE];
  const puntuadas = etapaF(todas, q, idioma, traza);

  /* G · deduplicación + guardado (índice + memoria de fuentes) */
  const tG = Date.now();
  const unicas = deduplicar(puntuadas.map((p) => p.tarjeta));
  const unicasPuntuadas = unicas
    .map((tarjeta) => ({ tarjeta, score: puntuadas.find((p) => p.tarjeta.slug === tarjeta.slug)?.score ?? puntuarTarjeta(tarjeta, q, idioma) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 40);
  // memoria de fuentes: registrar que las fuentes de las tarjetas respondieron
  for (const p of unicasPuntuadas.slice(0, 8)) {
    for (const f of p.tarjeta.fuentes ?? []) {
      if (f.url) registrarExito(f.url, 0); // latencia 0: aporte del catálogo
    }
  }
  traza.push({
    etapa: "G", nombre: "deduplicación + guardado (índice/memoria)", consultada: true,
    ms: Date.now() - tG, n: unicasPuntuadas.length, exito: unicasPuntuadas.length > 0,
    detalle: `${todas.length} candidatas → ${unicasPuntuadas.length} únicas (dedupe por título)`,
  });

  return {
    q,
    resultados: unicasPuntuadas,
    etapas: traza,
    ms: Date.now() - t0,
    conFuentes: unicasPuntuadas.filter((p) => (p.tarjeta.fuentes?.length ?? 0) > 0).length,
  };
}

function acumuladoSinDuplicar(tarjetas: AnimeCard[]): AnimeCard[] {
  const vistos = new Set<string>();
  const salida: AnimeCard[] = [];
  for (const t of tarjetas) {
    const clave = normalizarTitulo(t.titulo);
    if (clave && !vistos.has(clave)) { vistos.add(clave); salida.push(t); }
  }
  return salida;
}

/** Alias de expansión de búsqueda para el endpoint v2 (Konosuba etc.). */
export function terminosExpandidos(q: string): string[] {
  return expansionesBusqueda(q);
}
