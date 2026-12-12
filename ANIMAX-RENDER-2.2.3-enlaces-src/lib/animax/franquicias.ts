// ─────────────────────────────────────────────────────────────
// ANIMAX · FRANQUICIAS — universos completos en español.
// One Piece (serie 891 eps LATINO + TODAS las películas), Naruto
// completo (220 + 500 + Boruto 293 + películas), Rent a Girlfriend
// (S1-S5, S1+S2 en latino), Dragon Ball…
//
// v3 · REFS DIRECTAS: cada entrada puede declarar fuentes concretas
// (fuente + slug) medidas en vivo. Se piden sus fichas EN DIRECTO
// (sin depender del buscador de la fuente) y se fusionan: así
// "One Piece" siempre trae los 891 eps de latanime + 574 de
// monoschinos, y las películas ya no se pierden. La búsqueda viva
// sigue como enriquecimiento y fallback.
// ─────────────────────────────────────────────────────────────

import { conCache } from "./cache";
import { leerIndice, indexarAnime } from "./indice";
import { buscarUnificado, scrapersActivos, nombreFuente } from "./registro";
import { slugDeduplicado, mejorIdioma } from "./dedupe";
import { normalizarTitulo, numeroTemporada } from "./http";
import type { AnimeCard, AnimeDetalle, AnimeFuenteRef, Idioma, RespuestaAPI } from "./types";

export interface EntradaFranquicia {
  titulo: string;
  slug: string;
  portada?: string;
  idioma: Idioma;
  totalEpisodios?: number;
  tipo?: "serie" | "pelicula";
  disponible: boolean;
}

export interface Franquicia {
  id: string;
  nombre: string;
  descripcion: string;
  entradas: EntradaFranquicia[];
}

interface RefDirecta {
  fuente: string;
  slug: string;
  idioma: Idioma;
  /** v4 · Desfase de episodios (pack multi-temporada): la fuente
   *  lista ESTA temporada como los eps N+1..N+M de su pack (latanime
   *  "kanojo-okarishimasu-latino": T1=1-12, T2=13-24). El scraper
   *  recibe episodio+offset y la lista de eps se recorta/renumera.
   *  v12 · OFFSET NEGATIVO: la ficha usa numeración GLOBAL (1-60 de
   *  toda la serie) y la ref apunta a UNA temporada con numeración
   *  propia (pelisflix T3 = global 25-36 → offset -24: el ep global
   *  25 pide el 3x1 de esa fuente). */
  offset?: number;
  /** v12 · Temporada explícita para fuentes con subpáginas por
   *  temporada (pelisflix /temporada/{slug}-{t}/, dooplay…). */
  temporada?: number;
}

interface DefEntrada {
  titulo: string;
  alternativas?: string[];
  esPelicula?: boolean;
  /** Fuentes concretas medidas en vivo (se piden directamente). */
  refs?: RefDirecta[];
  /** Slug de FUENTE ("monoschinos~…") para navegar directo a esa ficha.
   *  Necesario en TEMPORADAS: el normalizador de slugs borra el número
   *  de temporada ("… Season 5" → "…"), así que sin esto todas las
   *  temporadas colapsarían en la ficha de la S1. */
  slugDirecto?: string;
  /** v12 · TOTAL REAL de episodios de la serie fusionada: las fuentes
   *  mienten (cuevana declara 198 para Rent a Girlfriend — 138 eps
   *  fantasma que nadie tiene). Cuando está definido, MANDA sobre lo
   *  que diga cualquier fuente. */
  totalEpisodios?: number;

  /** v2.1.1 · REPARTO EXPLÍCITO de temporadas sobre la numeración
   *  GLOBAL (dato curado y medible). Cuando existe, MANDA sobre
   *  cualquier deducción por offsets. */
  repartoTemporadas?: { temporada: number; desde: number; hasta: number }[];
}

interface DefFranquicia {
  id: string;
  nombre: string;
  descripcion: string;
  entradas: DefEntrada[];
}

/* ── Universos definidos (series + temporadas + películas) ──
 * REFS medidas en vivo el 2026-11-18:
 *  · latanime: one-piece-latino (891), naruto-latino (220),
 *    naruto-shippuden-latino (500), boruto-naruto-next-generations-latino
 *    (293), kanojo-okarishimasu-latino (S1+S2 = 24), películas OP (1 c/u)
 *  · monoschinos: one-piece-latino (574+), kanojo S1-S5 (12 c/u),
 *    las 15 películas de One Piece */

const LAT = (slug: string): RefDirecta => ({ fuente: "latanime", slug, idioma: "latino" });
const MONO = (slug: string): RefDirecta => ({ fuente: "monoschinos", slug, idioma: "dual" });
const SUB = (fuente: string, slug: string): RefDirecta => ({ fuente, slug, idioma: "sub" });

const FRANQUICIAS: DefFranquicia[] = [
  {
    id: "one-piece",
    nombre: "One Piece",
    descripcion:
      "La saga COMPLETA de los sombrero de paja: la serie con 891 episodios doblados al latino (+ sub hasta el último), TODAS sus películas (Film Red, Gold, Z, Stampede, Strong World y las clásicas 1-9) y sus especiales.",
    entradas: [
      {
        titulo: "One Piece",
        refs: [
          LAT("one-piece-latino"),
          MONO("one-piece-latino"),
          // v4 · cobertura SUB total: las semillas latinas declaran 891
          // (latanime) / 574 (monoschinos-latino) pero la serie sigue
          // EMITIÉNDOSE con 1100+; animeflv/tioanime/monoschinos suben
          // el total de la fusión (y AniList lo corrige en la ficha).
          SUB("animeflv", "one-piece"),
          SUB("tioanime", "one-piece"),
          MONO("one-piece"),
        ],
      },
      { titulo: "One Piece Film: Red", alternativas: ["One Piece Film Red"], esPelicula: true, refs: [LAT("one-piece-film-red-latino"), MONO("one-piece-film-red")] },
      { titulo: "One Piece Film: Gold", alternativas: ["One Piece Film Gold"], esPelicula: true, refs: [LAT("one-piece-film-gold-latino")] },
      { titulo: "One Piece: Stampede", alternativas: ["One Piece Stampede", "One Piece Película 14: Stampede"], esPelicula: true, refs: [LAT("one-piece-stampede-latino")] },
      { titulo: "One Piece Film: Z", alternativas: ["One Piece Film Z"], esPelicula: true, refs: [LAT("one-piece-film-z-latino")] },
      { titulo: "One Piece 3D2Y", esPelicula: true, refs: [LAT("one-piece-3d2y-latino")] },
      { titulo: "One Piece: Adventure of Nebulandia", esPelicula: true, refs: [LAT("one-piece-adventure-of-nebulandia-latino")] },
      { titulo: "One Piece: Heart of Gold", esPelicula: true, refs: [LAT("one-piece-heart-of-gold-latino")] },
      { titulo: "One Piece Film: Strong World", alternativas: ["One Piece Strong World"], esPelicula: true, refs: [MONO("one-piece-film-strong-world")] },
      { titulo: "One Piece Película 1: The Movie", alternativas: ["One Piece Movie 1"], esPelicula: true, refs: [MONO("one-piece-pelicula-1-the-movie")] },
      { titulo: "One Piece Película 2: Clockwork Island Adventure", esPelicula: true, refs: [MONO("one-piece-pelicula-2-clockwork-island-adventure")] },
      { titulo: "One Piece Película 3: Chopper y el reino de los animales", esPelicula: true, refs: [MONO("one-piece-pelicula-3-chinjuu-jima-no-chopper-oukoku")] },
      { titulo: "One Piece Película 4: Dead End", esPelicula: true, refs: [MONO("one-piece-pelicula-4-dead-end-no-bouken")] },
      { titulo: "One Piece Película 5: La maldición de la espada sagrada", esPelicula: true, refs: [MONO("one-piece-pelicula-5-the-curse-of-the-sacred-sword")] },
      { titulo: "One Piece Película 6: Baron Omatsuri", esPelicula: true, refs: [MONO("one-piece-pelicula-6-baron-omatsuri-and-the-secret-island")] },
      { titulo: "One Piece Película 7: El castillo mecánico de Karakuri", esPelicula: true, refs: [MONO("one-piece-pelicula-7-karakurijou-no-mecha-kyohei")] },
      { titulo: "One Piece Película 8: Aventura en Alabasta", esPelicula: true, refs: [MONO("one-piece-pelicula-8-the-desert-princess-and-the-pirates-adventures-in-alabasta")] },
      { titulo: "One Piece Película 9: Episodio de Chopper", esPelicula: true, refs: [MONO("one-piece-pelicula-9-episode-of-chopper-plus-bloom-in-the-winter-miracle-sakura")] },
      { titulo: "One Piece: Heroines", esPelicula: true, refs: [MONO("one-piece-heroines")] },
      { titulo: "One Piece Especiales", esPelicula: true, refs: [MONO("one-piece-especiales")] },
    ],
  },
  {
    id: "naruto",
    nombre: "Naruto",
    descripcion:
      "TODOS los Naruto: la serie clásica (220 eps en latino), Shippuden COMPLETO (500 eps en latino), Boruto (293 eps) y las películas (The Last en latino, Blood Prison, Road to Ninja y más).",
    entradas: [
      { titulo: "Naruto", refs: [LAT("naruto-latino"), MONO("naruto-latino")] },
      { titulo: "Naruto Shippuden", alternativas: ["Naruto: Shippuden", "Naruto Shippuuden"], refs: [LAT("naruto-shippuden-latino"), MONO("naruto-shippuden-latino")] },
      { titulo: "Boruto: Naruto Next Generations", alternativas: ["Boruto"], refs: [LAT("boruto-naruto-next-generations-latino"), MONO("boruto-naruto-next-generations-latino")] },
      { titulo: "The Last: Naruto the Movie", alternativas: ["Naruto: The Last Movie"], esPelicula: true, refs: [LAT("the-last-naruto-the-movie-latino")] },
      { titulo: "Naruto Películas (Latino)", alternativas: ["Naruto Latino Peliculas"], esPelicula: true, refs: [MONO("naruto-latino-peliculas")], slugDirecto: "monoschinos~naruto-latino-peliculas" },
      { titulo: "Naruto Shippuden Películas (Latino)", alternativas: ["Naruto Shippuden Latino Películas"], esPelicula: true, refs: [MONO("naruto-shippuden-latino-peliculas")], slugDirecto: "monoschinos~naruto-shippuden-latino-peliculas" },
      { titulo: "Boruto: Naruto the Movie", esPelicula: true, refs: [MONO("boruto-naruto-the-movie-latino")] },
      { titulo: "Naruto the Movie: Blood Prison", esPelicula: true, refs: [MONO("naruto-shippuden-blood-prison")] },
      { titulo: "Road to Ninja: Naruto the Movie", esPelicula: true, refs: [MONO("naruto-shippuuden-movie-6-road-to-ninja")] },
      { titulo: "Naruto Shippuden the Movie", esPelicula: true, refs: [MONO("naruto-shippuden-pelicula")] },
      { titulo: "Naruto Shippuden: Bonds", esPelicula: true, refs: [MONO("naruto-shippuden-movie-2-bonds")] },
      { titulo: "Naruto Shippuden: The Lost Tower", esPelicula: true, refs: [MONO("naruto-shippuden-movie-4-the-lost-tower")] },
    ],
  },
  {
    id: "rent-a-girlfriend",
    nombre: "Rent a Girlfriend",
    descripcion:
      "Kanojo, Okarishimasu COMPLETA: las 5 temporadas del romance de Kazuya y Chizuru con doblaje al español latino (T1+T2 en el pack de 24 eps de LatAnime; T3 en PelisFlix Latino; T4 y T5 con caza latina en vivo en todo Internet).",
    entradas: [
      {
        // v12 · SERIE PRINCIPAL (slug ded:rentagirlfriend — la ficha que
        // abre el usuario desde el buscador): TODAS las temporadas con
        // numeración global 1-60. Cada ref sabe qué tramo le toca:
        //   eps 1-24  → latanime pack T1+T2 (latino, directo)
        //   eps 25-36 → pelisflix T3 (latino, temporada 3, offset -24)
        //   eps 37-48 → tioanime T4 (sub, offset -36) + BTI caza latina
        //   eps 49-60 → tioanime T5 (sub, offset -48) + BTI caza latina
        titulo: "Rent a Girlfriend",
        alternativas: ["Rent-a-Girlfriend", "Kanojo, Okarishimasu"],
        totalEpisodios: 60,
        repartoTemporadas: [
          { temporada: 1, desde: 1, hasta: 12 },
          { temporada: 2, desde: 13, hasta: 24 },
          { temporada: 3, desde: 25, hasta: 36 },
          { temporada: 4, desde: 37, hasta: 48 },
          { temporada: 5, desde: 49, hasta: 60 },
        ],
        refs: [
          LAT("kanojo-okarishimasu-latino"),
          MONO("kanojo-okarishimasu"),
          { fuente: "pelisflix", slug: "serie--kanojo-okarishimasu", idioma: "latino", offset: -24, temporada: 3 },
          // v15 · TEMPORADAS LATINAS DIRECTAS (medido en vivo: latanime
          // publica T3/T4/T5 como fichas dedicadas "-sN-latino", 7-8
          // servidores c/u): el usuario las ve AL INSTANTE, sin esperar
          // la caza de 25 s. Numeración global → local con offset.
          { fuente: "latanime", slug: "kanojo-okarishimasu-s3-latino", idioma: "latino", offset: -24, temporada: 3 },
          { fuente: "latanime", slug: "kanojo-okarishimasu-s4-latino", idioma: "latino", offset: -36, temporada: 4 },
          { fuente: "latanime", slug: "kanojo-okarishimasu-s5-latino", idioma: "latino", offset: -48, temporada: 5 },
          { fuente: "tioanime", slug: "kanojo-okarishimasu-4th-season", idioma: "sub", offset: -36 },
          { fuente: "tioanime", slug: "kanojo-okarishimasu-5th-season", idioma: "sub", offset: -48 },
          SUB("tioanime", "kanojo-okarishimasu"),
        ],
        slugDirecto: "latanime~kanojo-okarishimasu-latino",
      },
      {
        titulo: "Rent a Girlfriend · T1 y T2 (Latino)",
        alternativas: ["Kanojo, Okarishimasu"],
        refs: [LAT("kanojo-okarishimasu-latino"), MONO("kanojo-okarishimasu")],
        slugDirecto: "latanime~kanojo-okarishimasu-latino",
      },
      {
        titulo: "Rent a Girlfriend · Temporada 2",
        alternativas: ["Kanojo, Okarishimasu 2nd Season"],
        refs: [
          MONO("kanojo-okarishimasu-2nd-season"),
          // v4 · PACK LATINO CON OFFSET: latanime sirve T1+T2 en una sola
          // ficha (T2 = eps 13-24) → la T2 pide el episodio N+12 al pack
          // y así TODA la temporada queda doblada, no solo la parte sub.
          { fuente: "latanime", slug: "kanojo-okarishimasu-latino", idioma: "latino", offset: 12 },
          // v5 · sub de respaldo: si el pack latino falla, tioanime
          // tiene la T2 completa (sus slugs están medidos en vivo).
          SUB("tioanime", "kanojo-okarishimasu-2nd-season"),
        ],
        slugDirecto: "monoschinos~kanojo-okarishimasu-2nd-season",
      },
      {
        titulo: "Rent a Girlfriend · Temporada 3",
        alternativas: ["Kanojo, Okarishimasu 3rd Season"],
        refs: [
          // v15 · FICHA LATINA DEDICADA (medido en vivo): latanime
          // "kanojo-okarishimasu-s3-latino" (7 servidores) + la clásica
          // de PelisFlix como respaldo.
          LAT("kanojo-okarishimasu-s3-latino"),
          { fuente: "pelisflix", slug: "serie--kanojo-okarishimasu", idioma: "latino", temporada: 3 },
          MONO("kanojo-okarishimasu-3rd-season"),
          SUB("tioanime", "kanojo-okarishimasu-3rd-season"),
        ],
        slugDirecto: "latanime~kanojo-okarishimasu-s3-latino",
      },
      {
        titulo: "Rent a Girlfriend · Temporada 4",
        alternativas: ["Kanojo, Okarishimasu 4th Season"],
        refs: [
          // v15 · FICHA LATINA DEDICADA (medido en vivo): latanime
          // tiene la T4 completa doblada en "kanojo-okarishimasu-s4-latino"
          // (8 servidores: mp4upload, filemoon, voe…).
          LAT("kanojo-okarishimasu-s4-latino"),
          SUB("tioanime", "kanojo-okarishimasu-4th-season"),
          MONO("kanojo-okarishimasu-4th-season"),
        ],
        slugDirecto: "latanime~kanojo-okarishimasu-s4-latino",
      },
      {
        titulo: "Rent a Girlfriend · Temporada 5",
        alternativas: ["Kanojo, Okarishimasu 5th Season"],
        refs: [
          // v15 · FICHA LATINA DEDICADA (medido en vivo): latanime
          // tiene la T5 completa doblada en "kanojo-okarishimasu-s5-latino".
          LAT("kanojo-okarishimasu-s5-latino"),
          SUB("tioanime", "kanojo-okarishimasu-5th-season"),
          MONO("kanojo-okarishimasu-5th-season"),
        ],
        slugDirecto: "latanime~kanojo-okarishimasu-s5-latino",
      },
    ],
  },
  {
    id: "dragon-ball",
    nombre: "Dragon Ball",
    descripcion:
      "Todo el universo Dragon Ball: clásico (153 eps latino), Z (291), Super (131), GT, Daima y las películas modernas (Broly en latino, Super Hero) — en latino y subtitulado.",
    entradas: [
      { titulo: "Dragon Ball", refs: [LAT("dragon-ball-latino")] },
      { titulo: "Dragon Ball Z" },
      { titulo: "Dragon Ball Super", refs: [LAT("dragon-ball-super-latino")] },
      { titulo: "Dragon Ball GT" },
      { titulo: "Dragon Ball Daima", refs: [LAT("dragon-ball-daima-latino")] },
      { titulo: "Dragon Ball Super: Broly", esPelicula: true, refs: [LAT("dragon-ball-super-broly-latino")] },
      { titulo: "Dragon Ball Super: Beerus", esPelicula: true, refs: [LAT("dragon-ball-super-beerus-latino")] },
      { titulo: "Dragon Ball Super: Super Hero", esPelicula: true },
    ],
  },
];

/* ── Resolución de una entrada ── */

function entradaDesdeIndice(def: DefEntrada, entrada: {
  portada: string | null;
  totalEpisodios: number;
  tipo?: string | null;
  fuentes: { fuente: string; idioma: Idioma }[];
}): EntradaFranquicia {
  return {
    titulo: def.titulo,
    slug: def.slugDirecto ?? slugDeduplicado(def.titulo),
    portada: entrada.portada || undefined,
    idioma: mejorIdioma(entrada.fuentes),
    totalEpisodios: entrada.totalEpisodios > 0 ? entrada.totalEpisodios : undefined,
    tipo: def.esPelicula ? "pelicula" : "serie",
    disponible: entrada.fuentes.length > 0,
  };
}

function entradaDesdeTarjeta(def: DefEntrada, card: AnimeCard): EntradaFranquicia {
  return {
    titulo: def.titulo,
    slug: def.slugDirecto ?? slugDeduplicado(def.titulo),
    portada: card.portada || undefined,
    idioma: mejorIdioma(card.fuentes),
    totalEpisodios: card.totalEpisodios && card.totalEpisodios > 0 ? card.totalEpisodios : undefined,
    tipo: def.esPelicula ? "pelicula" : "serie",
    disponible: card.fuentes.length > 0,
  };
}

/** v3 · REFS DIRECTAS: pide la ficha a cada fuente declarada (en paralelo)
 *  y fusiona episodios + portada + idioma. Devuelve la tarjeta indexable
 *  (todas las refs ganadoras) o null si ninguna respondió.
 *  v4 · OFFSET: las refs con `offset` apuntan a un PACK multi-temporada;
 *  sus episodios N+1.. (la parte de ESTA temporada) se recortan y
 *  renumeran a 1..M y la ref conserva el offset para que el
 *  reproductor pida el episodio ajustado al scraper. */
async function resolverPorRefs(def: DefEntrada): Promise<AnimeCard | null> {
  if (!def.refs || def.refs.length === 0) return null;
  const scrapers = scrapersActivos();
  const detalles: AnimeDetalle[] = [];
  const offsets = new Map<string, number>(); // "fuente:slug" → offset
  await Promise.all(
    def.refs.map(async (ref) => {
      const scraper = scrapers.find((s) => s.id === ref.fuente);
      if (!scraper) return;
      try {
        const d = await scraper.obtenerAnime(ref.slug);
        if (!d || d.episodios.length === 0) return;
        if (ref.offset && ref.offset > 0) {
          offsets.set(`${ref.fuente}:${ref.slug}`, ref.offset);
          const recortados = d.episodios
            .filter((e) => e.numero > ref.offset!)
            .map((e) => ({ ...e, numero: e.numero - ref.offset! }));
          if (recortados.length > 0) {
            d.episodios = recortados;
            d.totalEpisodios = Math.max(
              d.totalEpisodios && d.totalEpisodios > ref.offset!
                ? d.totalEpisodios - ref.offset!
                : 0,
              recortados.length
            );
          }
        } else if (ref.offset && ref.offset < 0) {
          // v12 · OFFSET NEGATIVO (numeración global de la ficha): los
          // eps de ESTA fuente se trasladan a su tramo global (T4 local
          // 1-12 → global 37-48 con offset -36).
          offsets.set(`${ref.fuente}:${ref.slug}`, ref.offset);
          d.episodios = d.episodios.map((e) => ({
            ...e,
            numero: e.numero + ref.offset!,
          }));
        }
        detalles.push(d);
      } catch {
        /* failover silencioso */
      }
    })
  );
  if (detalles.length === 0) return null;
  // Orden: primero latino (más eps doblados), luego el resto
  detalles.sort((a, b) => {
    const pa = a.idioma === "latino" ? 0 : a.idioma === "dual" ? 1 : 2;
    const pb = b.idioma === "latino" ? 0 : b.idioma === "dual" ? 1 : 2;
    if (pa !== pb) return pa - pb;
    return (b.totalEpisodios ?? b.episodios.length) - (a.totalEpisodios ?? a.episodios.length);
  });
  const base = detalles[0];
  const fuentes = detalles.flatMap((d) =>
    d.fuentes.map((f) => ({
      fuente: f.fuente,
      nombre: f.nombre || nombreFuente(f.fuente),
      slugLocal: f.slugLocal,
      url: f.url,
      idioma: f.idioma,
      // v4 · el offset viaja con la ref hasta el reproductor
      offset: offsets.get(`${f.fuente}:${f.slugLocal}`) ?? undefined,
    }))
  );
  const maxEps = Math.max(...detalles.map((d) => d.totalEpisodios ?? d.episodios.length ?? 0));
  return {
    titulo: def.titulo,
    slug: slugDeduplicado(def.titulo),
    portada: base.portada || detalles.find((d) => d.portada)?.portada || "",
    generos: base.generos ?? [],
    idioma: mejorIdioma(fuentes),
    tipo: def.esPelicula ? "pelicula" : base.tipo,
    fuentes,
    // v12 · TOTAL CURADO: si la franquicia declara el total REAL, manda
    // sobre el máximo de las fuentes (que mienten: cuevana y sus 198).
    totalEpisodios: def.totalEpisodios ?? (maxEps > 0 ? maxEps : undefined),
  };
}

/** v5 · REFS DIRECTAS PARA UNA CLAVE CUALQUIERA: dado un slug (ded:…,
 *  fuente~slug o el slugDirecto de una entrada) devuelve las refs de
 *  TODAS las entradas de franquicia que casan (por título, alternativas
 *  o slugDirecto). Así "ded:kanojo okarishimasu#t2" recibe el pack
 *  latino con offset aunque el índice solo tenga a tioanime — las refs
 *  curadas NO dependen de que la búsqueda viva las haya encontrado.
 * v12 · TEMPORADA viaja con la ref (pelisflix T3 por subpágina). */
export function refsDirectasPara(slug: string): AnimeFuenteRef[] {
  const salida: AnimeFuenteRef[] = [];
  const vistos = new Set<string>();
  for (const def of FRANQUICIAS) {
    for (const e of def.entradas) {
      if (!e.refs || e.refs.length === 0) continue;
      const claves = new Set<string>();
      claves.add(slugDeduplicado(e.titulo));
      for (const alt of e.alternativas ?? []) claves.add(slugDeduplicado(alt));
      if (e.slugDirecto) claves.add(e.slugDirecto);
      if (!claves.has(slug)) continue;
      for (const r of e.refs) {
        const k = `${r.fuente}:${r.slug}:${r.temporada ?? ""}:${r.offset ?? ""}`;
        if (vistos.has(k)) continue;
        vistos.add(k);
        salida.push({
          fuente: r.fuente,
          nombre: nombreFuente(r.fuente),
          slugLocal: r.slug,
          idioma: r.idioma,
          offset: r.offset,
          temporada: r.temporada,
        });
      }
    }
  }
  return salida;
}

/** v2.1.1 · REPARTO POR TEMPORADA de una serie fusionada (tramos
 *  globales: T1=1-12, T2=13-24…). Orden de prioridad:
 *   1. reparto EXPLÍCITO curado de la entrada (manda);
 *   2. deducción por entradas de temporada con offset negativo
 *      (global N+1..N+M), solo si todos los tramos encajan sin
 *      solaparse y dentro del total declarado;
 *   3. vacío — ante la duda NO se inventan fronteras.
 *  El detalle usa esto para etiquetar cada episodio con su temporada. */
export function repartoTemporadasPara(slug: string): { temporada: number; desde: number; hasta: number }[] {
  for (const def of FRANQUICIAS) {
    for (const e of def.entradas) {
      if (e.esPelicula) continue;
      const claves = new Set<string>([slugDeduplicado(e.titulo)]);
      for (const alt of e.alternativas ?? []) claves.add(slugDeduplicado(alt));
      if (!claves.has(slug)) continue;
      if (e.repartoTemporadas && e.repartoTemporadas.length > 0) {
        return e.repartoTemporadas.map((r) => ({ ...r }));
      }
      const tramos: { temporada: number; desde: number; hasta: number }[] = [];
      for (const otra of def.entradas) {
        if (otra.esPelicula) continue;
        const tn = numeroTemporada(otra.titulo);
        const conOffset = otra.refs?.find((r) => typeof r.offset === "number" && r.offset < 0);
        if (tn > 0 && conOffset && otra.totalEpisodios) {
          tramos.push({
            temporada: tn,
            desde: -conOffset.offset + 1,
            hasta: -conOffset.offset + otra.totalEpisodios,
          });
        }
      }
      tramos.sort((a, b) => a.temporada - b.temporada);
      let coherente = tramos.length > 0;
      for (let i = 1; i < tramos.length && coherente; i++) {
        if (tramos[i].desde <= tramos[i - 1].hasta) coherente = false;
      }
      if (coherente && tramos.length && e.totalEpisodios && tramos[tramos.length - 1].hasta <= e.totalEpisodios) {
        return tramos;
      }
      return [];
    }
  }
  return [];
}

/** v12 · TOTAL REAL de episodios declarado por la franquicia para un
 * slug (ded:…). Las fuentes mienten (198 eps fantasma de cuevana en
 * Rent a Girlfriend); el total curado MANDA en la fusión del detalle. */
export function totalFranquiciaPara(slug: string): number | undefined {
  for (const def of FRANQUICIAS) {
    for (const e of def.entradas) {
      if (e.totalEpisodios && e.totalEpisodios > 0) {
        const claves = new Set<string>([slugDeduplicado(e.titulo)]);
        for (const alt of e.alternativas ?? []) claves.add(slugDeduplicado(alt));
        if (claves.has(slug)) return e.totalEpisodios;
      }
    }
  }
  return undefined;
}

/** Búsqueda viva con coincidencia RELAJADA: exacta primero, luego
 *  containment mutuo; las películas priorizan entradas tipo pelicula. */
async function buscarEntrada(def: DefEntrada): Promise<AnimeCard | null> {
  const consultas = [def.titulo, ...(def.alternativas ?? [])];
  for (const q of consultas) {
    let res: RespuestaAPI<{ resultados: AnimeCard[] }>;
    try {
      res = await buscarUnificado(q);
    } catch {
      continue;
    }
    const candidatos = (res.data?.resultados ?? []).filter((c) => c.fuentes.length > 0);
    if (candidatos.length === 0) continue;

    const clave = normalizarTitulo(q);
    // 1) coincidencia exacta
    const exacta = candidatos.find((c) => normalizarTitulo(c.titulo) === clave);
    if (exacta) return exacta;

    // 2) películas: entradas de tipo pelicula cuyo título contenga la clave
    if (def.esPelicula) {
      const peli = candidatos.find(
        (c) =>
          (c.tipo === "pelicula" || /pelicula|movie|film/i.test(c.tipo ?? "")) &&
          (normalizarTitulo(c.titulo).includes(clave) || clave.includes(normalizarTitulo(c.titulo)))
      );
      if (peli) return peli;
    }

    // 3) containment mutuo (títulos de fuente con sufijos "latino", "sub"…)
    const parcial = candidatos.find(
      (c) =>
        normalizarTitulo(c.titulo).includes(clave) || clave.includes(normalizarTitulo(c.titulo))
    );
    if (parcial) return parcial;
  }
  return null;
}

async function conConcurrencia<T, R>(
  items: T[],
  limite: number,
  fn: (item: T, posicion: number) => Promise<R>
): Promise<R[]> {
  const salida: R[] = [];
  let i = 0;
  const trabajadores = Array.from({ length: Math.min(limite, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      salida[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(trabajadores);
  return salida;
}

/** GET /api/v1/franquicias — universos resueltos (refs directas +
 *  índice + búsqueda viva, caché 6 h). v4: refs con OFFSET (pack
 *  latino T1+T2 en la ficha de la T2) y One Piece con refs sub. */
export async function franquiciasUnificadas(): Promise<
  RespuestaAPI<{ franquicias: Franquicia[] }>
> {
  const data = await conCache("curados", "franquicias:v4", async () => {
    const salida: Franquicia[] = new Array(FRANQUICIAS.length);

    // v3.1: las franquicias se resuelven en PARALELO (2 a la vez);
    // los semáforos de los scrapers (latanime 3, monoschinos 1)
    // limitan la presión real sobre cada sitio.
    await conConcurrencia(FRANQUICIAS, 2, async (def, posicion) => {
      const entradas: EntradaFranquicia[] = new Array(def.entradas.length);
      const pendientes: { idx: number; def: DefEntrada }[] = [];

      for (let idx = 0; idx < def.entradas.length; idx++) {
        const defEntrada = def.entradas[idx];
        // v3: con REFS DIRECTAS no se mira el índice (puede estar pobre):
        // se resuelve en vivo y siempre con las fuentes garantizadas.
        if (defEntrada.refs && defEntrada.refs.length > 0) {
          pendientes.push({ idx, def: defEntrada });
          continue;
        }
        const indice = await leerIndice(slugDeduplicado(defEntrada.titulo));
        if (indice && indice.fuentes.length > 0) {
          entradas[idx] = entradaDesdeIndice(defEntrada, indice);
        } else {
          pendientes.push({ idx, def: defEntrada });
        }
      }

      await conConcurrencia(pendientes, 4, async ({ idx, def: defEntrada }) => {
        // 1) refs directas (One Piece 891 latino, películas, S5…)
        const porRefs = await resolverPorRefs(defEntrada);
        let ganadora: AnimeCard | null = porRefs;
        // 2) búsqueda viva SOLO si las refs no alcanzaron (las refs ya
        //    garantizan las fuentes principales; el índice del detalle
        //    fusionará las demás cuando el usuario abra la ficha)
        if (!ganadora) {
          try {
            ganadora = await buscarEntrada(defEntrada);
          } catch {
            ganadora = null;
          }
        }
        if (ganadora) {
          entradas[idx] = entradaDesdeTarjeta(defEntrada, ganadora);
          void indexarAnime({
            ...ganadora,
            titulo: defEntrada.titulo,
            slug: slugDeduplicado(defEntrada.titulo),
          });
        } else {
          entradas[idx] = {
            titulo: defEntrada.titulo,
            slug: slugDeduplicado(defEntrada.titulo),
            idioma: "latino",
            tipo: defEntrada.esPelicula ? "pelicula" : "serie",
            disponible: false,
          };
        }
      });

      salida[posicion] = {
        id: def.id,
        nombre: def.nombre,
        descripcion: def.descripcion,
        entradas: entradas.filter((e): e is EntradaFranquicia => Boolean(e)),
      };
    });

    return { franquicias: salida.filter(Boolean) };
  });

  return { ok: true, data };
}

/** Calentamiento en background. Tras la build, pre-resuelve también los
 *  SERVIDORES del episodio 1 de cada entrada (el POST de monoschinos
 *  tarda 2-12 s: así el primer "Reproducir" de cada temporada/película
 *  sale del caché local al instante). */
export function calentarFranquicias(): void {
  void franquiciasUnificadas()
    .then((r) => {
      const scrapers = scrapersActivos();
      const tareas: Promise<unknown>[] = [];
      for (const f of r.data?.franquicias ?? []) {
        for (const e of f.entradas) {
          if (!e.disponible) continue;
          for (const def of FRANQUICIAS) {
            if (def.id !== f.id) continue;
            const defEntrada = def.entradas.find((d) => d.titulo === e.titulo);
            for (const ref of defEntrada?.refs ?? []) {
              const scraper = scrapers.find((s) => s.id === ref.fuente);
              if (scraper) {
                // v4 · OFFSET: los packs se calientan en el episodio 1 DE SU
                // TEMPORADA (1 + offset) — no en el 1 del pack (la T1).
                tareas.push(
                  scraper
                    .obtenerServidores(ref.slug, 1 + (ref.offset ?? 0))
                    .catch(() => undefined)
                );
              }
            }
          }
        }
      }
      // en background; los semáforos/colas internos serializan la presión
      void Promise.all(tareas).catch(() => undefined);
    })
    .catch(() => {
      /* silencioso */
    });
}
