// ─────────────────────────────────────────────────────────────
// ANIMAX · Descubrimiento híbrido — "siempre encuentra el anime".
//
// Problema de raíz que resolvió esta fase: el descubrimiento
// dependía 100 % de los scrapers hispanos. Si las fuentes fallan
// (dominio muerto, Cloudflare, HTML cambiado) la búsqueda devolvía
// VACÍO aunque el anime existiera en todos lados.
//
// La solución (la misma idea de Seekee, sin servidores propios):
// el CEREBRO de la búsqueda es AniList (GraphQL público, sin key,
// estable desde hace años) y los scrapers solo responden a
// "¿dónde se puede ver?".
//
//   "re zero" ──┬─► AniList ──► ficha oficial SIEMPRE
//               │   (portada XL, sinopsis ES, géneros, score, año)
//               └─► scrapers ─► fuentes vivas donde verlo
//
// Resultado de la búsqueda:
//   · Cards CON fuentes (disponible: true)   → clic y reproducir.
//   · Cards SOLO-AniList (disponible: false) → ficha oficial; al
//     abrirla se buscan fuentes ON-DEMAND (detalleConFuentes).
// El índice Prisma cachea todo, incluida la sinopsis traducida
// con IA (ver enriquecedor.ts). Este módulo NUNCA lanza.
// ─────────────────────────────────────────────────────────────

import { db } from "@/lib/db";
import { buscarUnificado, detalleUnificado } from "./registro";
import { fusionarPorAniList, deduplicarPeliculas, slugDeduplicado } from "./dedupe";
import { parsearConsulta, coincideDifusa } from "./consulta";
import {
  buscarEnAniList,
  mejorMatch,
  leerFila,
  enriquecerAnime,
  necesitaEnriquecer,
  fusionarConMeta,
  titulosEpisodios,
  traducirGeneros,
  sagaCompleta,
  medioPorId,
  type MedioAniList,
} from "./enriquecedor";
import { limiteDoblajeAsync } from "./doblaje";
import { numeroTemporada } from "./http";
import type { AnimeCard, AnimeDetalle, Idioma, RespuestaAPI } from "./types";
import type { Anime } from "./enriquecedor";

/** Tarjeta de resultado híbrido: AnimeCard + señales de AniList. */
export interface TarjetaHibrida extends AnimeCard {
  /** true = tiene fuentes donde verlo AHORA */
  disponible: boolean;
  /** ID de AniList si se pudo cruzar (cards AniList-only siempre) */
  anilistId?: number;
  /** Puntuación AniList 0-100 */
  puntuacion?: number;
  anio?: number;
  /** Formato AniList: TV, TV_SHORT, MOVIE, OVA, ONA, SPECIAL */
  formato?: string;
}

// ── Normalización local (idéntica a la de alias.ts) ──────────

function normalizar(t: string): string {
  return t
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\(.*?\)|\[.*?\]/g, "")
    .replace(/\b(temporada|season|s)\s*(\d+)\b/g, " $2 ")
    .replace(/\b(tv|ova|ona|especial|movie|pelicula|movie|part)\b/g, " ")
    .replace(/[^a-z0-9\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// ── Caché en memoria (5 min por consulta normalizada) ────────

interface EntradaCache {
  v: RespuestaHibrida;
  exp: number;
}
const cacheHibrido = new Map<string, EntradaCache>();
const TTL_HIBRIDO = 5 * 60 * 1000;

export type RespuestaHibrida = RespuestaAPI<{ resultados: TarjetaHibrida[] }> & {
  fuentesOk: string[];
  fuentesFallidas: string[];
  hibrido: { anilistOk: boolean; totalAniList: number };
};

// ── Utilidades AniList ───────────────────────────────────────

function tituloPrincipal(m: MedioAniList): string {
  return m.title?.romaji || m.title?.english || m.title?.native || `anime-${m.id}`;
}

function formatoATipo(formato: string | null): string | undefined {
  switch (formato) {
    case "MOVIE":
      return "pelicula";
    case "TV_SHORT":
      return "tv";
    case "OVA":
      return "ova";
    case "ONA":
      return "ona";
    case "SPECIAL":
      return "especial";
    case "TV":
      return "anime";
    default:
      return undefined;
  }
}

/** Crea (o refresca en background) la fila `anilist:{id}` con los
 *  metadatos inmediatos. La sinopsis traducida y el resto de
 *  metadatos los completa enriquecerAnime en background. */
async function asegurarFilaAniList(m: MedioAniList): Promise<string> {
  const slug = `anilist:${m.id}`;
  const titulo = tituloPrincipal(m);
  try {
    const previa = (await db.anime.findUnique({ where: { slug } })) as unknown as Anime | null;
    if (!previa) {
      // SIN estadoMeta: la ficha se completa (banner, estudio, año,
      // score, sinopsis ES) en la primera visita al detalle.
      await db.anime.create({
        data: {
          slug,
          titulo,
          generos: traducirGeneros(m.genres).join(","),
          totalEpisodios: m.episodes ?? 0,
          tipo: formatoATipo(m.format) ?? null,
          anilistId: m.id,
          portadaHD: m.coverImage?.extraLarge || m.coverImage?.large || null,
        },
      });
      void enriquecerAnime(slug, titulo); // background, sin bloquear
    } else if (necesitaEnriquecer(previa) || previa.puntuacion == null) {
      void enriquecerAnime(slug, titulo); // background, sin bloquear
    }
  } catch {
    /* silencioso: la fila es solo un cache */
  }
  return slug;
}

// ── BÚSQUEDA HÍBRIDA ─────────────────────────────────────────

/**
 * Busca en AniList (cerebro) + scrapers (dónde verlo) a la vez y
 * fusiona. NUNCA devuelve vacío si AniList conoce el título.
 */
export async function buscarHibrido(q: string, ultra = false): Promise<RespuestaHibrida> {
  const inicio = Date.now();
  const consulta = parsearConsulta(q || "");
  const tituloBusqueda = consulta.titulo || (q || "").trim();
  const clave = `hib:${normalizar(q || "")}`;

  // ULTRASEARCH (ronda 2): ignora la caché L1 de la respuesta híbrida
  // (la re-escribe al final con la fusión profunda) y golpea TODO el
  // pool de fuentes con timeout extendido.
  const enCache = ultra ? undefined : cacheHibrido.get(clave);
  if (enCache && Date.now() < enCache.exp) {
    return { ...enCache.v, cacheado: true, ms: Date.now() - inicio };
  }

  // 1) ANILIST + SCRAPERS EN PARALELO (AniList con el título limpio
  //    del parser; los scrapers con la consulta completa).
  const [anilist, scrapers] = await Promise.all([
    tituloBusqueda.length >= 2 ? buscarEnAniList(tituloBusqueda) : Promise.resolve(null),
    buscarUnificado(q, ultra),
  ]);
  const medios = anilist?.tipo === "ok" ? anilist.medios : [];
  const cardsScrapers = scrapers.data?.resultados ?? [];

  // 2) FILAS DEL ÍNDICE para enriquecer cards de scraper que ya
  //    tengan metadatos cacheados (una sola query a Prisma).
  let filasPorSlug = new Map<string, { sinopsisEs: string | null; portadaHD: string | null; anilistId: number | null; puntuacion: number | null; anio: number | null }>();
  const slugsScrapers = cardsScrapers.map((c) => c.slug);
  if (slugsScrapers.length > 0) {
    try {
      const filas = (await db.anime.findMany({
        where: { slug: { in: slugsScrapers } },
      })) as unknown as {
        slug: string; sinopsisEs: string | null; portadaHD: string | null;
        anilistId: number | null; puntuacion: number | null; anio: number | null;
      }[];
      filasPorSlug = new Map(filas.map((f) => [f.slug, f]));
    } catch {
      /* sin cache no pasa nada */
    }
  }

  // 3) MERGE: enriquecer cards de scraper con su match de AniList
  //    y detectar los medios que NO tienen card (AniList-only).
  //    FUSIÓN SELECTIVA: solo dos tarjetas se fusionan si AniList
  //    las identifica como el MISMO medio con ALTA confianza:
  //    coincidencia EXACTA de título, o una PELÍCULA (los títulos
  //    "Gold"/"Gold: La película"/"Película 13: Gold" de cada fuente
  //    son la misma movie). Un match débil contra una SERIE ("One
  //    Piece: Z" contiene "one piece") NO fusiona — cada película
  //    mantiene su tarjeta y sus fuentes propias.
  const mediosUsados = new Set<number>();
  const idFusionablePorIdx = new Map<number, number>();
  const disponibles: TarjetaHibrida[] = cardsScrapers.map((card, idx) => {
    const medio = mejorMatch(card.titulo, medios);
    const fila = filasPorSlug.get(card.slug);
    if (medio) mediosUsados.add(medio.id);
    const portadaMejor =
      fila?.portadaHD || medio?.coverImage?.extraLarge || medio?.coverImage?.large || card.portada;
    // ¿El match es EXACTO (título normalizado idéntico a alguno de los
    // nombres del medio)? ¿O el medio es una película?
    let idFusion: number | undefined;
    if (medio) {
      const loc = normalizar(card.titulo);
      const nombres = [
        medio.title?.romaji ?? null,
        medio.title?.english ?? null,
        medio.title?.native ?? null,
        ...(Array.isArray(medio.synonyms) ? medio.synonyms : []),
      ].filter((n): n is string => !!n && n.trim().length > 0);
      const exacto = nombres.some((n) => normalizar(n) === loc && loc.length > 0);
      if (exacto || medio.format === "MOVIE") idFusion = medio.id;
    }
    if (idFusion) idFusionablePorIdx.set(idx, idFusion);
    return {
      ...card,
      portada: portadaMejor,
      sinopsis: fila?.sinopsisEs || card.sinopsis,
      puntuacion: medio?.averageScore ?? fila?.puntuacion ?? undefined,
      anio: medio?.seasonYear ?? fila?.anio ?? undefined,
      anilistId: medio?.id ?? fila?.anilistId ?? undefined,
      formato: medio?.format ?? undefined,
      disponible: true,
    };
  });
  // Fusionar SOLO los pares de confianza (mismo idFusion). El resto
  // conserva su tarjeta y recupera su anilistId REAL del match.
  const fusionables: TarjetaHibrida[] = disponibles.map((t, idx) => {
    const id = idFusionablePorIdx.get(idx);
    return id ? { ...t, anilistId: id } : { ...t, anilistId: undefined };
  });
  const fusionadas: TarjetaHibrida[] = fusionarPorAniList(fusionables).map((t) => {
    const orig = disponibles.find((d) => d.slug === t.slug);
    return orig ? { ...t, anilistId: orig.anilistId } : t;
  });
  // 4.5b) ANTI-DUPLICADOS DE PELÍCULAS (clave canónica): "Gold" x3 y
  //  "Stampede"↔"Estampida" se fusionan aunque AniList no las haya
  //  cruzado (el paso 4.5 solo une matches de confianza).
  const finales = deduplicarPeliculas(fusionadas);

  // 4) SOLO-ANILIST: fichas oficiales sin fuente hispana (todavía).
  //    Se guardan en el índice (background) para que el detalle ya
  //    tenga portada/sinopsis cacheadas.
  const soloAniList: TarjetaHibrida[] = [];
  for (const medio of medios) {
    if (mediosUsados.has(medio.id)) continue;
    if (soloAniList.length >= 8) break;
    const slug = await asegurarFilaAniList(medio);
    soloAniList.push({
      titulo: tituloPrincipal(medio),
      slug,
      portada: medio.coverImage?.extraLarge || medio.coverImage?.large || "",
      generos: traducirGeneros(medio.genres),
      estado: medio.averageScore != null ? `Score ${Math.round(medio.averageScore)}` : undefined,
      totalEpisodios: medio.episodes ?? 0,
      idioma: "sub" as Idioma,
      tipo: formatoATipo(medio.format),
      fuentes: [],
      puntuacion: medio.averageScore ?? undefined,
      anio: medio.seasonYear ?? undefined,
      anilistId: medio.id,
      formato: medio.format ?? undefined,
      disponible: false,
    });
  }

  // 5) ORDEN FINAL: reproducibles primero (orden de relevancia del
  //    motor actual), luego fichas AniList por popularidad.
  soloAniList.sort((a, b) => (b.puntuacion ?? 0) - (a.puntuacion ?? 0));
  const resultados = [...finales.slice(0, 16), ...soloAniList].slice(0, 24);

  // 6) Enriquecimiento en background de las cards AniList-only que
  //    aún no tienen sinopsis traducida (la próxima vez ya estarán).
  void Promise.allSettled(
    soloAniList.slice(0, 6).map((t) => enriquecerAnime(t.slug, t.titulo))
  );

  const respuesta: RespuestaHibrida = {
    ok: true,
    data: { resultados },
    fuentesOk: scrapers.fuentesOk ?? [],
    fuentesFallidas: scrapers.fuentesFallidas ?? [],
    hibrido: {
      anilistOk: anilist?.tipo === "ok",
      totalAniList: soloAniList.length,
    },
    ms: Date.now() - inicio,
  };

  if (resultados.length > 0) {
    cacheHibrido.set(clave, { v: respuesta, exp: Date.now() + TTL_HIBRIDO });
    if (cacheHibrido.size > 300) {
      const ahora = Date.now();
      for (const [k, e] of cacheHibrido) if (ahora > e.exp) cacheHibrido.delete(k);
    }
  }
  return respuesta;
}

// ── DETALLE: fichas anilist:{id} + resolución on-demand ──────

function esperar(ms: number): Promise<void> {
  return new Promise((resolver) => setTimeout(resolver, ms));
}

/** Detalle sintético desde la fila AniList cacheada (sin fuentes). */
function detalleDesdeFila(fila: NonNullable<Awaited<ReturnType<typeof leerFila>>>): AnimeDetalle {
  return {
    titulo: fila.titulo,
    slug: fila.slug,
    portada: fila.portadaHD || fila.portada || "",
    sinopsis: fila.sinopsisEs || fila.sinopsis || undefined,
    generos: (fila.generos || "").split(",").map((g) => g.trim()).filter(Boolean),
    estado: fila.estado || undefined,
    totalEpisodios: fila.totalEpisodios,
    idioma: (fila.idioma as Idioma) || "sub",
    tipo: fila.tipo || undefined,
    fuentes: [],
    episodios: [],
    portadaHD: fila.portadaHD || undefined,
    banner: fila.banner || undefined,
    sinopsisEs: fila.sinopsisEs || undefined,
    tituloEn: fila.tituloEn || undefined,
    tituloJp: fila.tituloJp || undefined,
    estudio: fila.estudio || undefined,
    anio: fila.anio ?? undefined,
    puntuacion: fila.puntuacion ?? undefined,
    trailer: fila.trailer || undefined,
  };
}

/** Busca fuentes vivas para un título y devuelve el slug deduplicado
 *  de la mejor card con fuentes (null si ninguna fuente lo tiene).
 *  Match EXACTO primero (evita robarle la ficha a otra temporada),
 *  luego difuso, luego la primera disponible.
 *  v6 · PUNTAJE POR TEMPORADA: si la ficha anilist:{id} pide una
 *  temporada concreta (su título AniList trae "2nd Season"…), las
 *  cards se puntúan por coincidencia de temporada ANTES de aceptar la
 *  primera con fuentes — antes una ficha T3 caía SIEMPRE en la T1
 *  porque era la primera en responder. Casa exacta (2) > pack genérico
 *  (1) > otra temporada (0). */
async function slugConFuentes(titulo: string, timeoutMs: number): Promise<string | null> {
  let r: Awaited<ReturnType<typeof buscarUnificado>> | null = null;
  try {
    r = await Promise.race([
      buscarUnificado(titulo),
      esperar(timeoutMs).then(() => null),
    ]);
  } catch {
    return null;
  }
  const cards = r?.data?.resultados ?? [];
  const conFuentes = cards.filter((c) => (c.fuentes?.length ?? 0) > 0);
  const objetivo = normalizar(titulo);
  const exacta = conFuentes.find((c) => normalizar(c.titulo) === objetivo);
  if (exacta) return exacta.slug;
  const tempPedida = numeroTemporada(titulo);
  if (tempPedida > 0 && conFuentes.length > 0) {
    const puntajeTemp = (t: string): number => {
      const tc = numeroTemporada(t);
      if (tc === tempPedida) return 2; // la temporada pedida
      if (tc === 0) return 1; // pack/genérica (cubre cualquiera)
      return 0; // otra temporada: último recurso
    };
    const mejor = [...conFuentes].sort(
      (a, b) =>
        puntajeTemp(b.titulo) - puntajeTemp(a.titulo) ||
        (coincideDifusa(b.titulo, titulo) ? 1 : 0) - (coincideDifusa(a.titulo, titulo) ? 1 : 0)
    )[0];
    if (mejor && puntajeTemp(mejor.titulo) > 0) return mejor.slug;
  }
  const match =
    conFuentes.find((c) => coincideDifusa(c.titulo, titulo)) || conFuentes[0] || null;
  return match?.slug ?? null;
}

/**
 * Detalle de una ficha `anilist:{id}`: metadatos oficiales +
 * búsqueda ON-DEMAND de fuentes hispanas vivas.
 *   · Si encuentra fuentes → detalle completo de la fuente con los
 *     metadatos AniList fusionados (y el slug ded: real, para que
 *     el reproductor pida los servidores correctos).
 *   · Si no → detalle oficial con fuentes: [] (la UI ofrece
 *     reintentar).
 */
export async function detalleConAniList(slug: string): Promise<RespuestaAPI<AnimeDetalle>> {
  // 1) Asegurar fila: enriquecer máx 2.5s (sigue en background).
  const idNum = parseInt(slug.split(":")[1] ?? "", 10);
  if (!Number.isFinite(idNum)) return { ok: false, error: "slug anilist inválido" };
  let fila = await leerFila(slug);
  if (!fila || necesitaEnriquecer(fila) || fila.puntuacion == null) {
    // Sin fila no hay título: consulta DIRECTA por ID (la búsqueda
    // por texto no puede recuperar un medio por su id).
    let titulo = fila?.titulo ?? "";
    if (!titulo) {
      const medio = await medioPorId(idNum);
      if (medio) {
        titulo = tituloPrincipal(medio);
        await asegurarFilaAniList(medio);
      }
    }
    if (titulo) {
      await Promise.race([enriquecerAnime(slug, titulo), esperar(2500)]);
    }
    fila = (await leerFila(slug)) ?? fila;
  }
  if (!fila) return { ok: false, error: "no se pudo resolver la ficha de AniList" };

  // 2) Fuentes ON-DEMAND: ¿alguna fuente hispana viva lo tiene?
  // v16 · FICHA DE FRANQUICIA PRIMERO: el título de AniList
  // ("Kanojo, Okarishimasu 5th Season") produce el slug ded:#t5
  // que hereda el PACK LATINO curado de la franquicia (T3/T4/T5
  // completas en latino) — la búsqueda viva sola suele resolver
  // una única fuente sub. Así el botón de temporada abre la ficha
  // con TODO el doblaje desde el primer segundo.
  const slugFranquicia = slugDeduplicado(fila.titulo);
  const slugVivo = await slugConFuentes(fila.titulo, 9000);
  const candidatos = [slugFranquicia, slugVivo].filter(
    (x, i, arr): x is string => !!x && x !== slug && arr.indexOf(x) === i
  );
  for (const slugReal of candidatos) {
    const detalle = await detalleUnificado(slugReal);
    if (detalle.ok && detalle.data && (detalle.data.fuentes?.length ?? 0) > 0) {
      const filaMeta = (await leerFila(slugReal)) ?? fila;
      const titulos = titulosEpisodios(slugReal);
      const fusion = fusionarConMeta(detalle.data, filaMeta, titulos);
      // Rellena huecos con los metadatos de la ficha AniList: la
      // portada XL, banner, sinopsis ES, estudio, año y score
      // oficiales SIEMPRE ganan si el ded: no los tenía.
      fusion.portadaHD = fusion.portadaHD || fila.portadaHD || undefined;
      fusion.portada = fusion.portadaHD || fusion.portada;
      fusion.banner = fusion.banner || fila.banner || undefined;
      fusion.sinopsisEs = fusion.sinopsisEs || fila.sinopsisEs || undefined;
      fusion.sinopsis = fusion.sinopsisEs || fusion.sinopsis;
      fusion.estudio = fusion.estudio || fila.estudio || undefined;
      fusion.anio = fusion.anio ?? fila.anio ?? undefined;
      fusion.puntuacion = fusion.puntuacion ?? fila.puntuacion ?? undefined;
      fusion.trailer = fusion.trailer || fila.trailer || undefined;
      fusion.anilistId = fila.anilistId ?? undefined;
      // TEMPORADAS + FRONTERA LATINO: saga completa de AniList (chips
      // navegables en la ficha) y "latino hasta el N" medido.
      fusion.latinoHasta = await limiteDoblajeAsync(fusion.titulo);
      const aid = fusion.anilistId;
      if (aid) {
        // FIX 2026-12: mismo guard del route de anime — si el timeout
        // de 4 s gana la carrera, `ts` es undefined y `.length` reventaba.
        const ts = await Promise.race([sagaCompleta(aid), esperar(4000)]);
        if (Array.isArray(ts) && ts.length > 1) fusion.temporadas = ts;
      }
      return { ok: true, data: fusion };
    }
  }

  // 3) Sin fuentes hoy: ficha oficial honesta.
  const oficial = detalleDesdeFila(fila);
  oficial.latinoHasta = await limiteDoblajeAsync(oficial.titulo);
  if (fila.anilistId != null) {
    // FIX 2026-12: guard del timeout de la carrera (ts puede ser undefined)
    const ts = await Promise.race([sagaCompleta(fila.anilistId), esperar(4000)]);
    if (Array.isArray(ts) && ts.length > 1) oficial.temporadas = ts;
  }
  return { ok: true, data: oficial };
}

/**
 * Fallback on-demand para slugs ded: cuyo detalle scraper falló
 * (fuente muerta) o que nunca tuvo fuentes. Reintenta buscando el
 * título en las fuentes vivas. null si tampoco hay nada.
 */
export async function detalleOnDemand(slug: string): Promise<RespuestaAPI<AnimeDetalle> | null> {
  try {
    const fila = await leerFila(slug);
    if (!fila?.titulo) return null;
    const slugReal = await slugConFuentes(fila.titulo, 9000);
    if (!slugReal || slugReal === slug) return null;
    const detalle = await detalleUnificado(slugReal);
    if (!detalle.ok || !detalle.data || (detalle.data.fuentes?.length ?? 0) === 0) return null;
    const filaMeta = (await leerFila(slugReal)) ?? fila;
    const fusion = fusionarConMeta(detalle.data, filaMeta, titulosEpisodios(slugReal));
    if (!fusion.puntuacion && fila.puntuacion != null) {
      fusion.puntuacion = fila.puntuacion;
      fusion.anio = fusion.anio ?? fila.anio ?? undefined;
    }
    return { ok: true, data: fusion };
  } catch {
    return null;
  }
}
