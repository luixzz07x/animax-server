// ─────────────────────────────────────────────────────────────
// ANIMAX 1.1.0 · BÚSQUEDA FEDERADA (indexadores en paralelo)
// ------------------------------------------------------------
// Consulta los indexadores modulares EN PARALELO (Promise.all-
// Settled con presupuesto TOTAL de 12 s), reutiliza dedupe.ts
// para duplicados/equivalentes y puntúa/ordera con un sistema
// EXPLÍCITO, MEDIBLE Y DOCUMENTADO (prohibido llamarlo IA):
//
//   score = coincidenciaTitulo   (0-40)
//         + fiabilidadFuente     (0-25 · memoria-fuentes, def. 12.5)
//         + disponibilidadComprobada (0-15 · verificado 15 / sin 5)
//         + idiomaPreferido      (0-10)
//         + frescura             (0-10 · <1h 10 · <24h 7 · >7d 2)
//   máx 100
//
// La búsqueda clásica (buscarUnificado de registro.ts) MANTIENE
// su contrato exacto: la federada solo entra por /api/v1/buscar
// con ?federada=1 (decisión conservadora documentada en API.md).
// ─────────────────────────────────────────────────────────────

import { normalizarTitulo } from "./http";
import { deduplicar } from "./dedupe";
import { fiabilidadDe } from "./memoria-fuentes";
import type { AnimeCard, Idioma } from "./types";
import { obtenerIndexadores } from "./indexadores/registro";
import type { ResultadoWeb } from "./indexadores/web";

export const PRESUPUESTO_FEDERADA_MS = 12_000;

export interface OpcionesFederada {
  /** Idioma preferido para puntuar (default "latino"). */
  idioma?: "latino" | "sub";
  /** Incluir el enjambre (alternativas) — PESADO, off por defecto. */
  red?: boolean;
  /** Incluir la carrera (enlaces) — pesado, off por defecto. */
  enlaces?: boolean;
  /** Incluir resultados web DuckDuckGo (on por defecto). */
  web?: boolean;
  /** Máximo de tarjetas a devolver. */
  limite?: number;
}

export interface DesgloseScore {
  coincidencia: number;
  fiabilidad: number;
  disponibilidad: number;
  idioma: number;
  frescura: number;
  total: number;
}

export interface TarjetaPuntuada extends AnimeCard {
  score: number;
  scoreDesglose: Omit<DesgloseScore, "total">;
}

export interface ConsultaIndexador {
  id: string;
  ok: boolean;
  ms: number;
  resultados: number;
  error?: string;
}

export interface RespuestaFederada {
  ok: boolean;
  q: string;
  resultados: TarjetaPuntuada[];
  web: ResultadoWeb[];
  doblaje: { titulo: string; latinoHasta: number | null } | null;
  consultados: ConsultaIndexador[];
  presupuestoMs: number;
  ms: number;
}

/* ═══════════════════════════════════════════════════════════
 * FACTORES DE PUNTUACIÓN (uno por responsable, con comentario)
 * ═══════════════════════════════════════════════════════════ */

/** FACTOR 1 · coincidenciaTitulo (0-40).
 *  40 = título EXACTO tras normalizar · 25 = uno contiene al
 *  otro (≥4 chars) · 10-20 = solape parcial de tokens
 *  (10 + 10·proporción de tokens compartidos) · 0 = nada. */
export function factorCoincidencia(q: string, titulo: string): number {
  const qn = normalizarTitulo(q || "");
  const tn = normalizarTitulo(titulo || "");
  if (!qn || !tn) return 0;
  if (tn === qn) return 40;
  if ((qn.length >= 4 && tn.includes(qn)) || (tn.length >= 4 && qn.includes(tn))) return 25;
  // PARCIAL: proporción de tokens de la consulta presentes en el título
  const tokensQ = qn.split(" ").filter((t) => t.length >= 2);
  if (tokensQ.length === 0) return 0;
  const setT = new Set(tn.split(" "));
  const compartidos = tokensQ.filter((t) => setT.has(t)).length;
  const ratio = compartidos / tokensQ.length;
  if (ratio <= 0) return 0;
  return Math.round(10 + 10 * ratio);
}

/** FACTOR 2 · fiabilidadFuente (0-25).
 *  Media de fiabilidadDe(dominio)·25 sobre los dominios de las
 *  fuentes de la tarjeta. Sin dominios conocidos → 12.5 (neutro:
 *  ni premiamos ni castigamos al desconocido). */
export function factorFiabilidad(dominios: string[]): number {
  const validos = dominios.filter(Boolean);
  if (validos.length === 0) return 12.5;
  const suma = validos.reduce((a, d) => a + fiabilidadDe(d), 0);
  return Math.round((suma / validos.length) * 25 * 10) / 10;
}

/** FACTOR 3 · disponibilidadComprobada (0-15).
 *  15 = la tarjeta tiene FUENTES reales que respondieron a la
 *  búsqueda (disponibilidad comprobada) · 5 = ficha solo-
 *  metadatos (disponible:false, AniList sin fuente hispana) ·
 *  8 = estado desconocido. */
export function factorDisponibilidad(card: AnimeCard): number {
  if (card.fuentes && card.fuentes.length > 0) return 15;
  if (card.disponible === false) return 5;
  return 8;
}

/** FACTOR 4 · idiomaPreferido (0-10).
 *  Coincide con el preferido → 10 · dual → 6 (pref latino) o 5
 *  (pref sub) · otro idioma → 0. */
export function factorIdioma(idioma: Idioma | undefined, pref: "latino" | "sub"): number {
  if (!idioma) return 0;
  if (idioma === pref) return 10;
  if (idioma === "dual") return pref === "latino" ? 6 : 5;
  return 0;
}

/** FACTOR 5 · frescura (0-10) del resultado.
 *  Visto hace <1h → 10 · <24h → 7 · >7 días → 2 · desconocido
 *  (null) → 7 (se asume del día: la búsqueda es en vivo). */
export function factorFrescura(vistoEnMs: number | null, ahora = Date.now()): number {
  if (vistoEnMs === null || !Number.isFinite(vistoEnMs)) return 7;
  const edad = ahora - vistoEnMs;
  if (edad < 3600 * 1000) return 10;
  if (edad < 24 * 3600 * 1000) return 7;
  if (edad > 7 * 24 * 3600 * 1000) return 2;
  return 5; // entre 24h y 7d
}

/** Puntuación COMPLETA de una tarjeta (máx 100) con desglose. */
export function puntuarResultado(
  q: string,
  card: AnimeCard,
  ctx: { idiomaPref: "latino" | "sub"; vistoEnMs?: number | null; ahora?: number } = {
    idiomaPref: "latino",
  }
): DesgloseScore {
  const dominios = (card.fuentes ?? [])
    .map((f) => {
      try {
        return f.url ? new URL(f.url).hostname.replace(/^www\./, "") : "";
      } catch {
        return "";
      }
    })
    .filter(Boolean);
  const coincidencia = factorCoincidencia(q, card.titulo);
  const fiabilidad = factorFiabilidad(dominios);
  const disponibilidad = factorDisponibilidad(card);
  const idioma = factorIdioma(card.idioma, ctx.idiomaPref ?? "latino");
  const frescura = factorFrescura(ctx.vistoEnMs ?? null, ctx.ahora ?? Date.now());
  return {
    coincidencia,
    fiabilidad,
    disponibilidad,
    idioma,
    frescura,
    total: Math.round((coincidencia + fiabilidad + disponibilidad + idioma + frescura) * 10) / 10,
  };
}

/* ═══════════════════════════════════════════════════════════
 * LA BÚSQUEDA FEDERADA
 * ═══════════════════════════════════════════════════════════ */

function dormir(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Respuesta en formato COMPATIBLE con buscarUnificado (para el
 *  parámetro ?federada=1 de /api/v1/buscar) + campos añadidos. */
export async function busquedaFederada(
  q: string,
  opts: OpcionesFederada = {}
): Promise<RespuestaFederada> {
  const t0 = Date.now();
  const consulta = (q || "").trim();
  if (consulta.length < 2) {
    return {
      ok: true,
      q: consulta,
      resultados: [],
      web: [],
      doblaje: null,
      consultados: [],
      presupuestoMs: PRESUPUESTO_FEDERADA_MS,
      ms: 0,
    };
  }

  // Qué indexadores participan: los que implementan buscar() por
  // TÍTULO. Los pesados (alternativas/enlaces) solo con opt-in.
  const idiomPref = opts.idioma === "sub" ? "sub" : "latino";
  const incluirWeb = opts.web !== false;
  const desean: string[] = ["catalogo", "subtitulos"];
  if (incluirWeb) desean.push("web");
  if (opts.red) desean.push("alternativas");
  if (opts.enlaces) desean.push("enlaces");

  const participantes = obtenerIndexadores().filter(
    (ix) => desean.includes(ix.id) && ix.habilitado && typeof ix.buscar === "function"
  );

  const deadline = t0 + PRESUPUESTO_FEDERADA_MS;
  const consultados: ConsultaIndexador[] = [];
  const salidas = new Map<string, unknown[]>();

  const tareas = participantes.map(async (ix) => {
    const inicio = Date.now();
    try {
      const r = (await Promise.race([
        ix.buscar!(consulta, { idioma: idiomPref }),
        dormir(deadline - Date.now()).then(() => null),
      ])) as { resultados: unknown[] } | null;
      if (!r) {
        consultados.push({ id: ix.id, ok: false, ms: Date.now() - inicio, resultados: 0, error: "presupuesto agotado" });
        return;
      }
      salidas.set(ix.id, r.resultados ?? []);
      consultados.push({ id: ix.id, ok: true, ms: Date.now() - inicio, resultados: (r.resultados ?? []).length });
    } catch (e) {
      consultados.push({
        id: ix.id,
        ok: false,
        ms: Date.now() - inicio,
        resultados: 0,
        error: (e instanceof Error ? e.message : String(e)).slice(0, 120),
      });
    }
  });
  await Promise.allSettled(tareas);

  const tarjetas: AnimeCard[] = [];
  let web: ResultadoWeb[] = [];
  let doblaje: RespuestaFederada["doblaje"] = null;

  // catálogo → tarjetas anime (salida del indexador, ya en memoria)
  for (const item of salidas.get("catalogo") ?? []) {
    const c = item as AnimeCard;
    if (c && c.titulo && Array.isArray(c.fuentes)) tarjetas.push(c);
  }
  web = (salidas.get("web") ?? []) as ResultadoWeb[];
  const d = (salidas.get("subtitulos") ?? [])[0] as
    | { titulo: string; latinoHasta: number | null }
    | undefined;
  if (d) doblaje = { titulo: d.titulo, latinoHasta: d.latinoHasta };

  // DEDUPE (reutiliza dedupe.ts: equivalentes y duplicados) + SCORE
  const dedup = deduplicar(tarjetas);
  const ahora = Date.now();
  const puntuadas: TarjetaPuntuada[] = dedup.map((t) => {
    const d = puntuarResultado(consulta, t, { idiomaPref: idiomPref, vistoEnMs: ahora, ahora });
    return { ...t, score: d.total, scoreDesglose: { coincidencia: d.coincidencia, fiabilidad: d.fiabilidad, disponibilidad: d.disponibilidad, idioma: d.idioma, frescura: d.frescura } };
  });
  puntuadas.sort((a, b) => b.score - a.score);

  return {
    ok: true,
    q: consulta,
    resultados: puntuadas.slice(0, Math.max(1, opts.limite ?? 40)),
    web: web.slice(0, 12),
    doblaje,
    consultados,
    presupuestoMs: PRESUPUESTO_FEDERADA_MS,
    ms: Date.now() - t0,
  };
}
