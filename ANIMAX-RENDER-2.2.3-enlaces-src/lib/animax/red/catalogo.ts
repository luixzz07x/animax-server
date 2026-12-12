// ─────────────────────────────────────────────────────────────
// ANIMAX · CATÁLOGO RED MEGA (2000+ dominios candidatos)
// ------------------------------------------------------------
// La MINA de dominios de la red ANIMAX. A diferencia del
// superpool (scrapers/superpool.ts, que ya scrapea en caliente),
// este módulo es DATO PURO (sin imports): ~2500 dominios
// CANDIDATOS (≈1420 latinos + ≈1090 subs) que el daemon de la
// red sondea por lotes con su FIRMA de contenido — la subcadena
// que DEBE aparecer en el HTML del sitio para darlo por vivo y
// activarlo en caliente.
//
//  · GENERACIÓN: nada se escribe a mano. Se definen FAMILIAS
//    (raiz de dominio × TLDs plausibles) y se expanden con
//    .flatMap — una familia nueva = 1 línea.
//  · v2 (2026-12 · EXPANSIÓN 651 → 2500): TLDs extendidos en las
//    familias existentes (8-14 por familia, mezcla del ecosistema:
//    .com .net .tv .cc .io .pro .xyz .live .wiki .tube .video
//    .digital .online .site .icu .rest .cfd .sbs .lat .ch .eu .mx
//    .cl .ar .es .vip .club .fun .store .top .art .info .me…) y
//    ~100 familias NUEVAS (anime sub, anime latino, pelis/dooplay
//    hispanas) con raices reales/plausibles del ecosistema.
//  · ROTACIÓN: el ecosistema hispano muere y revive sin parar
//    (v. cuevana.nu confiscado por ACE). Un dominio caído hoy
//    puede responder mañana: por eso se sondean TLDs "raros".
//  · SIN DOBLE SONDEO: ningún dominio repite los que ya viven
//    en superpool.ts / dooplay.ts (lista YA_EN_POOL abajo).
//  · PLANTILLA = HEURÍSTICA: dooplay (/search?s=, fichas
//    /{tipo}/{slug}) · flv (/?s=, /anime/{slug}, /{slug}-{ep})
//    · fenix (/?s=, /anime/{slug}, /ver/{slug}/{ep}). Si la
//    plantilla no casa con el HTML real, el motor genérico
//    falla en silencio y no rompe nada: la FIRMA es la que
//    valida el sitio de verdad.
//
// Bloques:
//  A) DOOPLAY HISPANO — pelis/series/doramas con catálogo
//     doblado al latino, ANIME INCLUIDO (≈1080 entradas).
//  B) ANIME SUB — subtitulado clásico, estructura flv/fenix
//     (≈1090 entradas).
//  C) ANIME LATINO — doblaje hispano, estructura flv
//     (≈340 entradas).
// ─────────────────────────────────────────────────────────────

/** Plantilla de scraping que entiende el motor genérico de la red. */
export type PlantillaRed = "dooplay" | "flv" | "fenix";

/** Idioma del catálogo del sitio (espejo local de types.Idioma). */
export type IdiomaRed = "latino" | "sub" | "dual";

export interface EntradaRed {
  /** id único con prefijo "red:" (p. ej. "red:animeyt-org") */
  id: string;
  /** dominio sin esquema ni www (p. ej. "animeyt.org") */
  dominio: string;
  /** nombre legible (p. ej. "AnimeYT org") */
  nombre: string;
  /** familia del sitio (p. ej. "animeyt", "cuevana", "pelisplus") */
  familia: string;
  /** baseUrl con https (p. ej. "https://animeyt.org") */
  baseUrl: string;
  idioma: IdiomaRed;
  /** plantilla de scraping: "dooplay" (/search?s=, fichas /{tipo}/{slug}) · "flv" (/?s=, /anime/{slug}, /{slug}-{ep}) · "fenix" (/?s=, /anime/{slug}, /ver/{slug}/{ep}) */
  plantilla: PlantillaRed;
  /** subcadena que DEBE aparecer en el HTML del sitio para validarlo */
  firma: string;
}

/** Definición compacta de una familia de sitios (raiz × TLDs). */
interface Familia {
  /** raiz del dominio, sin punto (p. ej. "animeyt") */
  raiz: string;
  /** marca legible (p. ej. "AnimeYT"; el TLD se pega al expandir) */
  nombre: string;
  idioma: IdiomaRed;
  plantilla: PlantillaRed;
  /** firma de contenido, SIEMPRE en minúsculas (comparación case-insensitive) */
  firma: string;
  /** TLDs plausibles de la familia (se expanden a dominios) */
  tlds: string[];
}

const FAMILIAS: Familia[] = [
  /* ══ A) DOOPLAY HISPANO (latino) — firma "posters-link" ═══ */

  // ── ecosistema cuevana (el rey de los clones hispanos) ──
  { raiz: "cuevana2", nombre: "Cuevana2", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "ch", "pro", "eu", "xyz", "live", "club", "art"] },
  { raiz: "cuevana5", nombre: "Cuevana5", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "ch", "pro", "xyz", "me", "fun", "icu", "info"] },
  { raiz: "cuevana8", nombre: "Cuevana8", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "ch", "pro", "xyz", "live", "wiki", "top", "store"] },
  { raiz: "cuevana10", nombre: "Cuevana10", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "ch", "pro", "eu", "vip", "art", "rest"] },
  { raiz: "cuevana44", nombre: "Cuevana44", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["net", "cc", "ch", "pro", "eu", "xyz", "site", "rest", "cfd"] }, // .com ya está en superpool
  { raiz: "cuevana8k", nombre: "Cuevana8K", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "pro", "io", "store", "fun", "digital", "top"] },
  { raiz: "cuevanahd", nombre: "CuevanaHD", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "ch", "pro", "xyz", "tube", "online", "wiki"] },
  { raiz: "cuevanaplay", nombre: "CuevanaPlay", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "ch", "pro", "xyz", "live", "video", "art"] },
  { raiz: "cuevanax", nombre: "CuevanaX", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "pro", "xyz", "me", "club", "cfd", "sbs"] },
  { raiz: "cuevana3s", nombre: "Cuevana3S", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "ch", "pro", "art", "fun", "info", "icu"] },
  { raiz: "cuevana3t", nombre: "Cuevana3T", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "ch", "pro", "sbs", "lat", "top", "me"] },
  { raiz: "cuevana2k", nombre: "Cuevana2K", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "pro", "io", "xyz", "rest", "es", "fun"] },
  { raiz: "vercuevana", nombre: "VerCuevana", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "ch", "pro", "live", "store", "icu", "club"] },
  { raiz: "cuevanaapp", nombre: "CuevanaApp", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "pro", "xyz", "fun", "eu", "wiki", "art"] },
  { raiz: "cuevanafit", nombre: "CuevanaFit", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "pro", "me", "site", "art", "tv", "info", "live"] },
  { raiz: "cuevana88", nombre: "Cuevana88", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "ch", "pro", "xyz", "live", "io", "eu"] },
  { raiz: "cuevana12", nombre: "Cuevana12", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "ch", "pro", "eu", "fun", "art", "me"] },
  { raiz: "cuevana20", nombre: "Cuevana20", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "ch", "pro", "me", "top", "sbs", "icu"] },
  { raiz: "cuevana24", nombre: "Cuevana24", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "ch", "pro", "es", "club", "info", "store"] },

  // ── pelisplus y derivados (raices nuevas, sin chocar con superpool) ──
  { raiz: "pelisplus2", nombre: "PelisPlus2", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "ch", "pro", "live", "mx", "io", "fun"] },
  { raiz: "pelisplus3", nombre: "PelisPlus3", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "ch", "pro", "vip", "club", "art", "info"] },
  { raiz: "pelisplushd1", nombre: "PelisPlusHD1", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "pro", "xyz", "icu", "wiki", "top", "tube"] },
  { raiz: "pelisplus1", nombre: "PelisPlus1", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "cc", "ch", "pro", "tv", "eu", "online", "me", "fun"] }, // .net ya está en superpool
  { raiz: "pelisplus4", nombre: "PelisPlus4", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "ch", "pro", "eu", "fun", "art", "site"] },

  // ── pelis variadas ──
  { raiz: "pelis2", nombre: "Pelis2", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "pro", "site", "rest", "digital", "art", "store"] },
  { raiz: "pelis28", nombre: "Pelis28", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "pro", "live", "tube", "info", "fun", "icu"] },
  { raiz: "pelisxd", nombre: "PelisXD", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "io", "xyz", "club", "tv", "eu", "me"] },
  { raiz: "pelishd", nombre: "PelisHD", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "pro", "live", "me", "video", "sbs", "wiki"] },
  { raiz: "pelis24", nombre: "Pelis24", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "pro", "ch", "store", "top", "art", "fun"] },
  { raiz: "pelisvip", nombre: "PelisVIP", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "pro", "io", "vip", "cfd", "fun", "info"] },
  { raiz: "pelis42", nombre: "Pelis42", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "io", "eu", "mx", "wiki", "online", "club"] },
  { raiz: "pelismx", nombre: "PelisMX", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "mx", "cl", "lat", "ar", "info", "es"] },
  { raiz: "pelisvita", nombre: "PelisVita", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "pro", "live", "site", "rest", "icu", "me"] },
  { raiz: "mirapelis", nombre: "MiraPelis", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "io", "ch", "tv", "club", "fun", "art"] },
  { raiz: "mirapeliculas", nombre: "MiraPeliculas", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "io", "pro", "online", "me", "art", "info"] },
  { raiz: "verpeliculas", nombre: "VerPeliculas", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "live", "digital", "es", "info", "club"] },
  { raiz: "verpeliculasonline", nombre: "VerPeliculasOnline", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "online", "site", "top", "pro", "me", "es"] },
  { raiz: "descargarpeliculas", nombre: "DescargarPeliculas", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "pro", "org", "store", "wiki", "live", "info", "io"] },
  { raiz: "peliculasgratis", nombre: "PeliculasGratis", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "io", "fun", "sbs", "xyz", "es"] },
  { raiz: "peliculasonline", nombre: "PeliculasOnline", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "online", "me", "club", "art", "site"] },
  { raiz: "peliculashd", nombre: "PeliculasHD", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "pro", "live", "tube", "video", "rest", "wiki"] },
  { raiz: "peliculaslat", nombre: "PeliculasLat", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "pro", "lat", "cl", "es", "mx"] },
  { raiz: "pelislatinas", nombre: "PelisLatinas", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "io", "lat", "mx", "ar", "cl"] },

  // ── cine (algunas marcas con firma propia) ──
  { raiz: "cinecalidad", nombre: "CineCalidad", idioma: "latino", plantilla: "dooplay", firma: "cinecalidad", tlds: ["com", "net", "pro", "live", "io", "art", "info", "xyz", "ch"] },
  { raiz: "cinetux", nombre: "CineTux", idioma: "latino", plantilla: "dooplay", firma: "cinetux", tlds: ["com", "net", "cc", "tv", "live", "fun", "eu", "pro", "me"] },
  { raiz: "pelisflixhd", nombre: "PelisFlixHD", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["net", "cc", "ch", "pro", "xyz", "io", "me", "vip", "es"] }, // .co ya está en superpool
  { raiz: "pelis1080p", nombre: "Pelis1080p", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "io", "tube", "video", "wiki", "xyz", "top"] },
  { raiz: "latinpelis", nombre: "LatinPelis", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "cc", "ch", "pro", "io", "lat", "mx", "cl", "ar"] }, // .net ya está en superpool
  { raiz: "cineplus", nombre: "CinePlus", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "ch", "io", "art", "store", "fun", "site"] }, // .video ya está en superpool
  { raiz: "cineonline", nombre: "CineOnline", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "online", "site", "eu", "me", "es"] },
  { raiz: "cinehd", nombre: "CineHD", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "pro", "io", "tube", "live", "top", "art"] },
  { raiz: "hdfull", nombre: "HDFull", idioma: "latino", plantilla: "dooplay", firma: "hdfull", tlds: ["com", "net", "cc", "io", "org", "xyz", "art", "live", "info"] },
  { raiz: "cinetflix", nombre: "CineTflix", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "io", "live", "me", "fun", "es"] },
  { raiz: "cineteca", nombre: "Cineteca", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "pro", "art", "info", "es", "mx"] },
  { raiz: "cinemalat", nombre: "CinemaLat", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "io", "lat", "mx", "cl", "art"] },
  { raiz: "verpeliculashd", nombre: "VerPeliculasHD", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "pro", "tube", "video", "live", "es"] },

  // ── repelis / gnula / 123 / marcas derivadas ──
  { raiz: "repelisplus", nombre: "RepelisPlus", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "ch", "tv", "club", "fun", "es", "info"] }, // .io ya está en superpool
  { raiz: "repelishd", nombre: "RepelisHD", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "pro", "io", "me", "wiki", "top", "art"] },
  { raiz: "repelis24", nombre: "Repelis24", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "io", "xyz", "info", "sbs", "art", "fun"] },
  { raiz: "gnula1", nombre: "Gnula1", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "live", "rest", "eu", "pro", "es"] },
  { raiz: "gnulas", nombre: "Gnulas", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "io", "es", "club", "cfd", "fun", "art"] },
  { raiz: "gnula2", nombre: "Gnula2", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "io", "live", "es", "top", "me"] },
  { raiz: "plusgohd", nombre: "PlusGoHD", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "ch", "pro", "me", "video", "live", "io"] },
  { raiz: "123peliculas", nombre: "123Peliculas", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "io", "tv", "site", "online", "fun", "es"] },
  { raiz: "123moviesonline", nombre: "123MoviesOnline", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "online", "store", "top", "xyz", "me", "art"] },
  { raiz: "verpelis1", nombre: "VerPelis1", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "io", "club", "art", "pro", "es"] },
  { raiz: "verpelishd", nombre: "VerPelisHD", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "pro", "tube", "wiki", "art", "info"] },
  { raiz: "verpelis2", nombre: "VerPelis2", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "io", "eu", "fun", "me", "club"] },
  { raiz: "pelismedia1", nombre: "PelisMedia1", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "io", "live", "wiki", "es", "fun", "art"] },
  { raiz: "pelisgratis1", nombre: "PelisGratis1", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "io", "pro", "site", "info", "tv", "me"] },
  { raiz: "pelisun1", nombre: "PelisUn1", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "io", "me", "xyz", "fun", "es", "icu"] },
  { raiz: "mipeliculafavorita1", nombre: "MiPeliculaFavorita1", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "io", "live", "art", "es", "club"] },
  { raiz: "locopelis1", nombre: "LocoPelis1", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "io", "ch", "pro", "fun", "club", "es"] },
  { raiz: "locopelis2", nombre: "LocoPelis2", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "io", "ch", "pro", "store", "xyz", "me"] },
  { raiz: "pelismundo", nombre: "PelisMundo", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "io", "pro", "online", "eu", "es"] },
  { raiz: "pelisplanet", nombre: "PelisPlanet", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "io", "xyz", "site", "art", "info"] },
  { raiz: "pelisfull", nombre: "PelisFull", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "io", "live", "fun", "top", "es"] },
  { raiz: "pelisflix2", nombre: "PelisFlix2", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "io", "me", "vip", "cfd", "art"] },
  { raiz: "pelisencasa", nombre: "PelisEnCasa", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "pro", "online", "es", "info", "me"] },
  { raiz: "pelisnow", nombre: "PelisNow", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "io", "xyz", "rest", "store", "fun"] },
  { raiz: "pelishoy", nombre: "PelisHoy", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "io", "live", "me", "club", "es"] },
  { raiz: "pelisfree2", nombre: "PelisFree2", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "io", "site", "sbs", "icu", "art"] },

  // ── doramas dooplay (catálogo subtitulado/doblado hispano) ──
  { raiz: "kokorodramas", nombre: "KokoroDramas", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "io", "live", "info", "me", "art"] },
  { raiz: "dramasis", nombre: "Dramasis", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "io", "ch", "art", "store", "es"] },
  { raiz: "doramasflixs", nombre: "DoramasFlixs", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "io", "pro", "online", "es", "eu"] },
  { raiz: "doramaslatinos", nombre: "DoramasLatinos", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "io", "lat", "mx", "cl", "es"] },

  // ── series ──
  { raiz: "seriesflix", nombre: "SeriesFlix", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "io", "ch", "eu", "fun", "art"] },
  { raiz: "seriesly", nombre: "SeriesLy", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "io", "live", "art", "me", "info"] },
  { raiz: "seriesonline", nombre: "SeriesOnline", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "io", "online", "site", "xyz", "es"] },
  { raiz: "seriesenhd", nombre: "SeriesEnHD", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "io", "tube", "pro", "top", "wiki"] },
  { raiz: "seriespapaya", nombre: "SeriesPapaya", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "io", "ch", "club", "info", "fun"] },
  { raiz: "seriesmetro", nombre: "SeriesMetro", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "io", "live", "wiki", "fun", "art"] },
  { raiz: "serieslatinas", nombre: "SeriesLatinas", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "io", "lat", "es", "mx", "cl"] },

  // ── doramas puros ──
  { raiz: "doramasgo", nombre: "DoramasGo", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "co", "mx", "cl", "ar", "lat", "es"] },
  { raiz: "doramasyt", nombre: "DoramasYT", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "co", "mx", "eu", "es", "me"] },

  // ── novelas ──
  { raiz: "novelashd", nombre: "NovelasHD", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "live", "art", "me", "info", "es"] },
  { raiz: "telenovelasonline", nombre: "TelenovelasOnline", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "cc", "tv", "online", "site", "es", "top", "mx"] },

  /* ══ B) ANIME SUB (subtitulado) — estructura flv/fenix ═══ */

  // ── marcas anime genéricas (firma "anime") ──
  { raiz: "animeyt", nombre: "AnimeYT", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "org", "tv", "cc", "io", "xyz", "mx", "live", "art", "es"] },
  { raiz: "animeflash", nombre: "AnimeFlash", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "xyz", "info", "club", "fun", "es"] },
  { raiz: "animeon", nombre: "AnimeOn", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "me", "site", "wiki", "art", "es"] },
  { raiz: "animehd2", nombre: "AnimeHD2", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "cc", "io", "tv", "tube", "video", "live", "top", "xyz"] },
  { raiz: "anime999", nombre: "Anime999", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "cc", "io", "xyz", "me", "fun", "store", "icu", "art"] },
  { raiz: "animesonline", nombre: "AnimesOnline", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "cc", "tv", "io", "online", "es", "eu", "info", "me"] },
  { raiz: "animesonlinehd", nombre: "AnimesOnlineHD", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "cc", "io", "tv", "tube", "video", "art", "wiki", "top"] },
  { raiz: "animeshd", nombre: "AnimesHD", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "cc", "io", "tv", "xyz", "fun", "top", "sbs", "art"] },
  { raiz: "animeondemand", nombre: "AnimeOnDemand", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "cc", "io", "tv", "me", "site", "store", "vip", "es"] },
  { raiz: "animeorg", nombre: "AnimeOrg", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "org", "io", "tv", "es", "eu", "info", "art", "me"] },
  { raiz: "animeflix", nombre: "AnimeFlix", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "cc", "io", "tv", "xyz", "live", "me", "fun", "art"] },
  { raiz: "animepix", nombre: "AnimePix", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "cc", "io", "tv", "xyz", "art", "club", "info", "es"] },
  { raiz: "animevost", nombre: "AnimeVost", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "io", "cc", "es", "eu", "me", "fun", "art"] }, // .org ya está en superpool
  { raiz: "animevo", nombre: "AnimeVo", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "cc", "io", "tv", "xyz", "wiki", "top", "rest", "es"] },
  { raiz: "animeszone", nombre: "AnimesZone", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "cc", "tv", "io", "xyz", "art", "es", "info", "eu"] },
  { raiz: "animex2", nombre: "AnimeX2", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "cc", "io", "tv", "me", "fun", "club", "store", "es"] },
  { raiz: "anime3d", nombre: "Anime3D", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "cc", "io", "tv", "xyz", "site", "art", "cfd", "me"] },

  // ── derivados animeflv (firma "animeflv") ──
  { raiz: "animeflvhd", nombre: "AnimeFLVHD", idioma: "sub", plantilla: "flv", firma: "animeflv", tlds: ["com", "cc", "io", "xyz", "tv", "me", "fun", "wiki", "sbs", "art"] }, // .net ya está en superpool
  { raiz: "animeflv1", nombre: "AnimeFLV1", idioma: "sub", plantilla: "flv", firma: "animeflv", tlds: ["com", "net", "cc", "io", "tv", "xyz", "live", "art", "info", "es"] },
  { raiz: "animeflvpro", nombre: "AnimeFLVPro", idioma: "sub", plantilla: "flv", firma: "animeflv", tlds: ["com", "net", "cc", "pro", "io", "tv", "me", "site", "vip", "es"] },
  { raiz: "animeflvplus", nombre: "AnimeFLVPlus", idioma: "sub", plantilla: "flv", firma: "animeflv", tlds: ["com", "net", "cc", "io", "tv", "xyz", "fun", "club", "top", "art"] },

  // ── más anime sub ──
  { raiz: "animetv", nombre: "AnimeTV", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "cc", "tv", "io", "es", "eu", "me", "art", "xyz"] },
  { raiz: "animegratis1", nombre: "AnimeGratis1", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "es", "art", "fun", "info", "me"] },
  { raiz: "animegratis", nombre: "AnimeGratis", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["online", "com", "net", "tv", "cc", "io", "es", "eu", "me", "site"] },
  { raiz: "animetual", nombre: "Animetual", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "xyz", "live", "wiki", "store", "es"] },
  { raiz: "animelandia", nombre: "Animelandia", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "es", "mx", "art", "club", "info"] },
  { raiz: "animeleo", nombre: "AnimeLeo", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "xyz", "me", "fun", "top", "art"] },
  { raiz: "animeslis", nombre: "AnimesLis", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "es", "eu", "info", "art", "me"] },
  { raiz: "animetotal", nombre: "AnimeTotal", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "xyz", "live", "me", "sbs", "es"] },
  { raiz: "animesprojeto", nombre: "AnimesProjeto", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "me", "site", "store", "info", "art"] },
  { raiz: "animerick", nombre: "AnimeRick", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "xyz", "art", "club", "wiki", "es"] },
  { raiz: "animeteca", nombre: "Animeteca", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "es", "eu", "art", "info", "me"] },
  { raiz: "animeblogger", nombre: "AnimeBlogger", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "me", "site", "fun", "rest", "es"] },
  { raiz: "anime-japanese", nombre: "AnimeJapanese", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "es", "eu", "art", "store", "info"] },

  // ── v2 · nuevas marcas anime sub (raices reales/plausibles) ──
  { raiz: "animesyon", nombre: "AnimesYon", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "xyz", "live", "me", "art", "es"] },
  { raiz: "animebit", nombre: "AnimeBit", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "es", "eu", "fun", "info", "art"] },
  { raiz: "animecloud", nombre: "AnimeCloud", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "xyz", "wiki", "store", "top", "me"] },
  { raiz: "animedao", nombre: "AnimeDao", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "me", "site", "art", "club", "es"] },
  { raiz: "animedias", nombre: "AnimeDias", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "es", "eu", "art", "info", "me"] },
  { raiz: "animehd", nombre: "AnimeHD", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "tube", "video", "live", "wiki", "xyz"] },
  { raiz: "animehub", nombre: "AnimeHub", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "xyz", "me", "fun", "vip", "art"] },
  { raiz: "animekage", nombre: "AnimeKage", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "xyz", "art", "club", "rest", "es"] },
  { raiz: "animelab", nombre: "AnimeLab", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "es", "eu", "me", "info", "art"] },
  { raiz: "animeland", nombre: "AnimeLand", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "xyz", "live", "fun", "top", "me"] },
  { raiz: "animemundo", nombre: "AnimeMundo", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "es", "mx", "art", "store", "me"] },
  { raiz: "animenova", nombre: "AnimeNova", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "xyz", "me", "site", "cfd", "art"] },
  { raiz: "animeone", nombre: "AnimeOne", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "es", "eu", "fun", "wiki", "me"] },
  { raiz: "animesama", nombre: "AnimeSama", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "xyz", "art", "info", "sbs", "es"] },
  { raiz: "animestream", nombre: "AnimeStream", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "live", "me", "fun", "top", "es"] },
  { raiz: "animeux", nombre: "AnimeUX", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "es", "eu", "art", "club", "me"] },
  { raiz: "animevideo", nombre: "AnimeVideo", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "tube", "video", "xyz", "store", "art"] },
  { raiz: "animeviz", nombre: "AnimeViz", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "me", "site", "fun", "icu", "es"] },
  { raiz: "animeyo", nombre: "AnimeYo", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "xyz", "live", "es", "info", "me"] },
  { raiz: "animezone", nombre: "AnimeZone", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "es", "eu", "me", "art", "xyz"] },
  { raiz: "animix", nombre: "AniMix", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "xyz", "fun", "club", "rest", "to"] },
  { raiz: "animeworld", nombre: "AnimeWorld", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "es", "eu", "art", "info", "me"] },
  { raiz: "animehdvn", nombre: "AnimeHDVN", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "tube", "video", "wiki", "top", "xyz"] },
  { raiz: "animeplus", nombre: "AnimePlus", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "me", "site", "store", "vip", "es"] },
  { raiz: "aniflix", nombre: "AniFlix", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "xyz", "live", "me", "fun", "art"] },
  { raiz: "anistream", nombre: "AniStream", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "es", "eu", "art", "top", "me"] },
  { raiz: "aniverse", nombre: "AniVerse", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "xyz", "club", "info", "sbs", "art"] },
  { raiz: "subanime", nombre: "SubAnime", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "es", "eu", "me", "art", "info"] },
  { raiz: "fansubanime", nombre: "FansubAnime", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "xyz", "live", "fun", "store", "es"] },
  { raiz: "freeanime", nombre: "FreeAnime", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "me", "site", "art", "cfd", "es"] },
  { raiz: "hachanime", nombre: "HachAnime", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "es", "eu", "wiki", "info", "me"] },
  { raiz: "hyperanime", nombre: "HyperAnime", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "xyz", "me", "fun", "top", "art"] },
  { raiz: "kimetsuanime", nombre: "KimetsuAnime", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "es", "art", "club", "rest", "xyz"] },
  { raiz: "mangaanime", nombre: "MangaAnime", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "xyz", "live", "info", "sbs", "es"] },
  { raiz: "miraanime", nombre: "MiraAnime", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "es", "eu", "me", "art", "info"] },
  { raiz: "nakanime", nombre: "NakAnime", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "xyz", "fun", "store", "icu", "me"] },
  { raiz: "nobleanime", nombre: "NobleAnime", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "es", "eu", "art", "info", "me"] },
  { raiz: "okanime", nombre: "OkAnime", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "me", "site", "vip", "wiki", "es"] },
  { raiz: "otakanime", nombre: "OtakAnime", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "xyz", "live", "fun", "top", "art"] },
  { raiz: "otakuanime", nombre: "OtakuAnime", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "es", "eu", "me", "art", "info"] },
  { raiz: "sakuraanime", nombre: "SakuraAnime", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "xyz", "club", "info", "rest", "es"] },
  { raiz: "senpaianime", nombre: "SenpaiAnime", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "es", "art", "store", "sbs", "me"] },
  { raiz: "shinanime", nombre: "ShinAnime", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "xyz", "me", "fun", "cfd", "art"] },
  { raiz: "streamanime", nombre: "StreamAnime", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "live", "eu", "art", "top", "es"] },
  { raiz: "tanoshianime", nombre: "TanoshiAnime", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "es", "me", "wiki", "info", "art"] },
  { raiz: "urbananime", nombre: "UrbanAnime", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "xyz", "club", "fun", "icu", "me"] },
  { raiz: "veranimesub", nombre: "VerAnimeSub", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "es", "eu", "me", "site", "art"] },
  { raiz: "animeultima", nombre: "AnimeUltima", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "xyz", "live", "art", "info", "me"] },
  { raiz: "animefire", nombre: "AnimeFire", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "es", "eu", "fun", "top", "art"] },
  { raiz: "animeshouse", nombre: "AnimesHouse", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "me", "site", "store", "wiki", "es"] },
  { raiz: "animension", nombre: "AniMension", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "xyz", "live", "me", "art", "es"] },
  { raiz: "animesgen", nombre: "AnimesGen", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "es", "eu", "fun", "info", "me"] },
  { raiz: "animebakaa", nombre: "AnimeBakaa", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "xyz", "club", "top", "sbs", "art"] },

  // ── marcas con firma propia (estructura flv) ──
  { raiz: "shuu1", nombre: "Shuu1", idioma: "sub", plantilla: "flv", firma: "shuu", tlds: ["tv", "com", "net", "io", "cc", "xyz", "live", "art", "info", "es"] },
  { raiz: "animexin", nombre: "AnimeXin", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["net", "cc", "io", "xyz", "tv", "me", "fun", "wiki", "top", "es"] }, // .com ya está en superpool
  { raiz: "animexin1", nombre: "AnimeXin1", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "cc", "io", "tv", "xyz", "art", "es", "info", "me"] },
  { raiz: "animemovil1", nombre: "AnimeMovil1", idioma: "sub", plantilla: "flv", firma: "animemovil", tlds: ["com", "net", "org", "io", "tv", "cc", "me", "fun", "vip", "es"] },
  { raiz: "animeonline1", nombre: "AnimeOnline1", idioma: "sub", plantilla: "flv", firma: "animeonline", tlds: ["ninja", "com", "net", "cc", "io", "tv", "xyz", "es", "eu", "me"] },
  { raiz: "animeonlinehd", nombre: "AnimeOnlineHD", idioma: "sub", plantilla: "flv", firma: "animeonline", tlds: ["com", "net", "cc", "io", "tv", "tube", "video", "live", "art", "es"] },
  { raiz: "animeid1", nombre: "AnimeID1", idioma: "sub", plantilla: "flv", firma: "animeid", tlds: ["tv", "com", "net", "io", "cc", "xyz", "me", "fun", "wiki", "art"] },
  { raiz: "animeidhd", nombre: "AnimeIDHD", idioma: "sub", plantilla: "flv", firma: "animeid", tlds: ["tv", "com", "net", "io", "cc", "tube", "video", "art", "top", "xyz"] },
  { raiz: "otaku1", nombre: "Otaku1", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "es", "eu", "info", "club", "me"] },
  { raiz: "otakuanimehd", nombre: "OtakuAnimeHD", idioma: "sub", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "tube", "video", "xyz", "art", "es"] },

  // ── clones con estructura fenix (/ver/{slug}/{ep}) ──
  { raiz: "jkanime1", nombre: "JkAnime1", idioma: "sub", plantilla: "fenix", firma: "jkanime", tlds: ["com", "net", "io", "tv", "cc", "es", "eu", "me", "fun", "art"] },
  { raiz: "jkanimeshd", nombre: "JkAnimesHD", idioma: "sub", plantilla: "fenix", firma: "jkanime", tlds: ["com", "net", "pro", "io", "tv", "cc", "xyz", "art", "info", "es"] },
  { raiz: "jkanimepro", nombre: "JkAnimePro", idioma: "sub", plantilla: "fenix", firma: "jkanime", tlds: ["com", "net", "io", "tv", "cc", "me", "site", "store", "top", "es"] },
  { raiz: "tioanime1", nombre: "TioAnime1", idioma: "sub", plantilla: "fenix", firma: "tioanime", tlds: ["com", "net", "io", "pro", "tv", "cc", "es", "eu", "fun", "me"] },
  { raiz: "tioanimehd", nombre: "TioAnimeHD", idioma: "sub", plantilla: "fenix", firma: "tioanime", tlds: ["com", "net", "io", "tv", "cc", "tube", "video", "xyz", "art", "es"] },
  { raiz: "tioanimepro", nombre: "TioAnimePro", idioma: "sub", plantilla: "fenix", firma: "tioanime", tlds: ["com", "net", "io", "tv", "cc", "me", "site", "vip", "wiki", "es"] },
  { raiz: "animefenix1", nombre: "AnimeFenix1", idioma: "sub", plantilla: "fenix", firma: "animefenix", tlds: ["com", "net", "io", "tv", "cc", "xyz", "live", "es", "info", "me"] },
  { raiz: "animefenix2", nombre: "AnimeFenix2", idioma: "sub", plantilla: "fenix", firma: "animefenix", tlds: ["com", "net", "io", "tv", "cc", "xyz", "es", "me", "art", "info"] },
  { raiz: "fenixstream", nombre: "FenixStream", idioma: "sub", plantilla: "fenix", firma: "anime", tlds: ["com", "net", "cc", "io", "tv", "xyz", "me", "fun", "art", "es"] },
  { raiz: "vostfree", nombre: "VostFree", idioma: "sub", plantilla: "fenix", firma: "anime", tlds: ["net", "cc", "io", "tv", "xyz", "es", "eu", "me", "fun", "art"] }, // .com ya está en superpool
  { raiz: "vostfree1", nombre: "VostFree1", idioma: "sub", plantilla: "fenix", firma: "anime", tlds: ["com", "net", "cc", "io", "tv", "xyz", "live", "art", "info", "es"] },
  { raiz: "animeblix1", nombre: "AnimeBlix1", idioma: "sub", plantilla: "fenix", firma: "animeblix", tlds: ["com", "net", "io", "cc", "tv", "xyz", "me", "fun", "es", "art"] }, // animeblix.net ya está en superpool

  /* ══ C) ANIME LATINO (doblaje hispano) — estructura flv ══ */

  // ── variantes "anime latino" ──
  { raiz: "anime-latino", nombre: "Anime Latino", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "pro", "es", "live", "me"] },
  { raiz: "animelatino2", nombre: "AnimeLatino2", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "me", "art", "fun", "es"] },
  { raiz: "animelatinohd1", nombre: "AnimeLatinoHD1", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "cc", "io", "tube", "video", "xyz", "top", "art"] },
  { raiz: "animelatinohq", nombre: "AnimeLatinoHQ", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "pro", "es", "club", "me"] },
  { raiz: "animelatinoonline", nombre: "AnimeLatinoOnline", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "online", "site", "es", "me", "art"] },
  { raiz: "animelatinofree", nombre: "AnimeLatinoFree", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "live", "fun", "sbs", "es"] },
  { raiz: "anime-latino-hd", nombre: "Anime Latino HD", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "pro", "tv", "cc", "tube", "wiki", "info", "es"] },
  { raiz: "animelatinoesp", nombre: "AnimeLatinoEsp", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "es", "eu", "art", "store", "me"] },
  { raiz: "animeendolatino", nombre: "AnimeEnDoLatino", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "xyz", "me", "vip", "es"] },
  { raiz: "animedolatino", nombre: "AnimeDoLatino", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "pro", "mx", "cl", "es"] },
  { raiz: "animedlatino1", nombre: "AnimeDLatino1", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "io", "cc", "tv", "lat", "es", "fun", "me"] }, // animedlatino.* ya está en superpool
  { raiz: "animedlatinohd", nombre: "AnimeDLatinoHD", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "tube", "video", "live", "top", "es"] },
  { raiz: "animelatinohd", nombre: "AnimeLatinoHD", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["es", "com", "net", "cc", "pro", "io", "wiki", "art", "xyz"] }, // .tv ya está en superpool; espejo .es histórico
  { raiz: "animelatinohd2", nombre: "AnimeLatinoHD2", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "tube", "wiki", "fun", "es"] },

  // ── doblaje / castellano ──
  { raiz: "animedobladofree", nombre: "AnimeDobladoFree", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "me", "site", "rest", "es"] },
  { raiz: "animedobladohd", nombre: "AnimeDobladoHD", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "cc", "io", "tube", "video", "xyz", "cfd", "es"] },
  { raiz: "animedoblaje", nombre: "AnimeDoblaje", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "es", "info", "club", "me"] },
  { raiz: "animeendoblado", nombre: "AnimeEnDoblado", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "pro", "live", "fun", "top", "es"] },
  { raiz: "animecastellano1", nombre: "AnimeCastellano1", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "es", "eu", "me", "art"] }, // animecastellano.net ya está
  { raiz: "animecastellanohd", nombre: "AnimeCastellanoHD", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "tube", "video", "art", "store", "es"] },
  { raiz: "animedual", nombre: "AnimeDual", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "xyz", "club", "sbs", "me"] },
  { raiz: "animelat1", nombre: "AnimeLat1", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "es", "mx", "info", "me"] }, // animelat.com ya está

  // ── más variantes latino ──
  { raiz: "animelatinoz", nombre: "AnimeLatinoZ", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "me", "fun", "vip", "es"] },
  { raiz: "animelatinohdz", nombre: "AnimeLatinoHDZ", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "cc", "io", "tube", "video", "wiki", "top", "es"] },
  { raiz: "veranimelatino", nombre: "VerAnimeLatino", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "pro", "live", "lat", "es", "me"] },
  { raiz: "animeflv-latino", nombre: "AnimeFLV Latino", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "xyz", "es", "fun", "me"] },
  { raiz: "animeflvlatino", nombre: "AnimeFLVLatino", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "me", "site", "art", "es"] },
  { raiz: "animeenlatino", nombre: "AnimeEnLatino", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "pro", "online", "mx", "cl", "es"] },
  { raiz: "animeplatino", nombre: "AnimePlatino", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "vip", "store", "info", "me"] },
  { raiz: "animeplatino2", nombre: "AnimePlatino2", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "fun", "sbs", "icu", "es"] },
  { raiz: "animelatinoxb", nombre: "AnimeLatinoXB", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "xyz", "club", "rest", "me"] },
  { raiz: "animelatino777", nombre: "AnimeLatino777", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "me", "art", "top", "es"] },
  { raiz: "latanimes", nombre: "LatAnimes", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "es", "eu", "fun", "me"] }, // latanime.* ya está en superpool
  { raiz: "animelatino3d", nombre: "AnimeLatino3D", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "xyz", "store", "wiki", "es"] },
  { raiz: "animegratislatino", nombre: "AnimeGratisLatino", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "pro", "live", "me", "info", "es"] },
  { raiz: "animeyunolatino", nombre: "AnimeYunoLatino", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "art", "club", "cfd", "es"] },

  // ── doblaje explícito ──
  { raiz: "doblaje-anime", nombre: "Doblaje Anime", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "es", "site", "top", "me"] }, // anime-doblaje.com ya está
  { raiz: "doblajelatino", nombre: "DoblajeLatino", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "lat", "mx", "es", "me"] },
  { raiz: "animedoblado1", nombre: "AnimeDoblado1", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "io", "cc", "me", "fun", "store", "es"] }, // animedoblado.net ya está
  { raiz: "anime-doblado-hd", nombre: "Anime Doblado HD", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "pro", "tv", "cc", "tube", "video", "wiki", "es"] },
  { raiz: "animehual", nombre: "AnimeHual", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "tv", "net", "cc", "io", "es", "live", "art", "me"] },
  { raiz: "animeyt-latino", nombre: "AnimeYT Latino", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "io", "xyz", "me", "es", "art"] },
  { raiz: "veranimedoblado", nombre: "VerAnimeDoblado", idioma: "latino", plantilla: "flv", firma: "anime", tlds: ["com", "net", "tv", "cc", "pro", "online", "info", "sbs", "es"] },

  // ── v2 · nuevas marcas anime latino (raices reales/plausibles) ──
  { raiz: "veranime", nombre: "VerAnime", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "tv", "cc", "io", "pro", "live", "xyz", "es", "me"] },
  { raiz: "animedobla", nombre: "AnimeDobla", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "tv", "cc", "me", "site", "fun", "art", "es", "mx"] },
  { raiz: "dobladoanime", nombre: "DobladoAnime", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "tv", "cc", "pro", "online", "store", "info", "es", "me"] },
  { raiz: "animehdlatino", nombre: "AnimeHDLatino", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "tv", "cc", "io", "tube", "video", "live", "es", "mx"] },
  { raiz: "animelat", nombre: "AnimeLat", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "tv", "cc", "pro", "me", "es", "mx", "cl", "lat"] }, // animelat.com ya está en superpool
  { raiz: "anime-es", nombre: "Anime ES", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "tv", "cc", "io", "es", "eu", "art", "me", "info"] },
  { raiz: "animees", nombre: "AnimeES", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "tv", "cc", "io", "es", "info", "club", "me", "art"] },
  { raiz: "animelation", nombre: "AnimeLation", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "tv", "cc", "pro", "xyz", "fun", "me", "es", "art"] },
  { raiz: "doblajeanime", nombre: "DoblajeAnime", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "tv", "cc", "io", "site", "top", "rest", "es", "me"] },
  { raiz: "seriesanime", nombre: "SeriesAnime", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "tv", "cc", "io", "live", "online", "eu", "es", "mx"] },
  { raiz: "animeseries", nombre: "AnimeSeries", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "tv", "cc", "pro", "ch", "art", "store", "es", "me"] },
  { raiz: "animeonlinelat", nombre: "AnimeOnlineLat", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "tv", "cc", "online", "site", "me", "es", "lat", "mx"] },
  { raiz: "veranimeslatino", nombre: "VerAnimesLatino", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "tv", "cc", "pro", "lat", "mx", "cl", "es", "ar"] },
  { raiz: "animelatinofans", nombre: "AnimeLatinoFans", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "tv", "cc", "io", "club", "info", "sbs", "es", "me"] },
  { raiz: "otakulatino", nombre: "OtakuLatino", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "tv", "cc", "io", "live", "es", "fun", "me", "art"] },
  { raiz: "animefulllat", nombre: "AnimeFullLat", idioma: "latino", plantilla: "dooplay", firma: "posters-link", tlds: ["com", "net", "tv", "cc", "pro", "xyz", "vip", "art", "es", "me"] },
];

/** Dominios que YA viven en superpool.ts (+ pool de dooplay.ts):
 *  el catálogo red JAMÁS los repite — sondearlos otra vez sería
 *  gastar el doble de sondas en el mismo sitio. Red de seguridad
 *  además de la exclusión manual por familia/TLD. */
const YA_EN_POOL: ReadonlySet<string> = new Set([
  // pelisplushd / pelisplus / pelisfree / pelispop / pelisflix
  "pelisplushd.to", "pelisplushd.nz", "pelisplushd.icu", "pelisplushd.life", "pelisplushd.fan",
  "pelisplushd.pro", "pelisplushd.wtf", "pelisplushd.fun", "pelisplushd.gdn", "pelisplushd.red",
  "pelisplushd.link", "pelisplushd.de", "pelisplushd.be", "pelisplushd.fi", "pelisplushd.digital",
  "pelisplushd.global", "pelisplushd.lat", "pelisplus.cc", "pelisplus.tv", "pelisplus.me",
  "pelisplus.org", "pelisplus.one", "pelisplus.digital", "pelisplus.ch", "pelisplus.is",
  "pelisfree.io", "pelisfree.net", "pelisfree.to", "pelisfree.cc", "pelispop.cc",
  "pelispop.net", "pelispop.io", "pelispop.top", "pelisflix.nu", "pelisflix.li",
  "pelisflix.video", "pelisflix.art", "pelisflix.pw",
  // dooplay hispano variado
  "cuevana3.ch", "cuevana3.eu", "cuevana3.fan", "cuevana8.cc", "cuevana44.com",
  "cuevana.fun", "cuevana.pro", "cuevana.city", "cuevana.plus", "plusgo.io",
  "plusgo.fun", "repelisplus.io", "repelis.net", "123pelicula.net", "verpelis.net",
  "pelismedia.io", "pelisgratis.net", "pelisun.net", "mipeliculafavorita.com", "gnula.nu",
  "locopelis.com", "pelisflixhd.co", "pelisplus1.net", "pelis1080.net", "latinpelis.net",
  "cineplus.video", "verpelicula.io", "pelislatino.net", "123pelisgratis.com",
  // clones animeflv
  "animeflv.cc", "animeflv.vip", "animeflv.gg", "animeflv.tv", "animeflv.lol",
  "animeflv.run", "animeflv.fan", "animeflv.mx", "animeflv.net", "animeflv.one",
  "animeflv.pro", "animeflv.info", "animeflv.wtf", "animeflv.li", "animeflv.pe",
  "animeflv.ru", "animeflv.mom", "animeflv.ink", "animeflv.xxx", "animeflv.live",
  "animeflv.cx", "animeflv.ss", "animeflv.ai", "animeflv.ds", "animeflvhd.net",
  // clones fenix
  "animefenix.com", "animefenix.net", "animefenix.cc", "animefenix.vip", "animefenix.xyz",
  "animefenix.co", "animefenix.es", "animefenix.lol", "animefenix.mx", "animefenixhd.com",
  "animefeno.com", "fenixanime.net",
  // anime latino + sub variados
  "animelatino.net", "animelatino.cc", "animelatinohd.tv", "animelatino1.com", "latinoanime.net",
  "animedlatino.net", "animedlatino.tv", "animedlatino.org", "animedoblado.net", "animelat.com",
  "animeslatino.com", "animecastellano.net", "animelatino.digital", "anime-doblaje.com", "otakustv.com",
  "animeid.tv", "animeid.ninja", "tioanime.to", "tioanime.org", "tioanime.cc",
  "monoschinos.com", "monoschinos.tv", "monoschinos.net", "jkanime.com", "latanime.com",
  "latanime.to", "latanime.net", "animemovil.org", "animemovil.net", "animemovil.tv",
  "animeblix.net", "animexin.com", "animexd.net", "animexd.xyz", "ankanime.com",
  "animeonline.nl", "anime360.to", "animeyout.com", "doramasion.com", "jkanimes.com",
  "animeflvtube.com", "animesupremo.com", "animeoni.com", "vostfree.com", "animecom.com",
  "nanime.tv", "animemf.com", "animevost.org",
]);

/** "animeyt.org" → "red:animeyt-org" (id único por dominio). */
function idDe(dominio: string): string {
  return `red:${dominio.replace(/\./g, "-")}`;
}

/** Clave de familia: raiz sin separadores ("anime-latino" → "animelatino"). */
function claveDe(raiz: string): string {
  return raiz.replace(/[^a-z0-9]/g, "");
}

/** Expande una familia × sus TLDs → entradas de catálogo. */
function expandir(f: Familia): EntradaRed[] {
  const familia = claveDe(f.raiz);
  return f.tlds.map((tld) => {
    const dominio = `${f.raiz}.${tld}`;
    return {
      id: idDe(dominio),
      dominio,
      nombre: `${f.nombre} ${tld}`,
      familia,
      baseUrl: `https://${dominio}`,
      idioma: f.idioma,
      plantilla: f.plantilla,
      firma: f.firma,
    };
  });
}

/** El catálogo: FAMILIAS × TLDs, sin los dominios que ya viven en el
 *  pool actual (YA_EN_POOL) ni duplicados (dedup por dominio — el
 *  id deriva del dominio, así que también sale único). */
export const CATALOGO_RED: EntradaRed[] = (() => {
  const vistos = new Set<string>();
  const salida: EntradaRed[] = [];
  for (const entrada of FAMILIAS.flatMap(expandir)) {
    if (YA_EN_POOL.has(entrada.dominio)) continue; // ya sondeado en superpool
    if (vistos.has(entrada.dominio)) continue; // dedup interno
    vistos.add(entrada.dominio);
    salida.push(entrada);
  }
  return salida;
})();

/** Total de dominios candidatos del catálogo (para logs y panel). */
export const TOTAL_CATALOGO: number = CATALOGO_RED.length;

/** Nombres de familia únicos del catálogo (para el panel de la UI). */
export const FAMILIAS_RED: string[] = [...new Set(CATALOGO_RED.map((e) => e.familia))];

/** Conteo de entradas por familia (para el panel de la UI). */
export function entradasPorFamilia(): Record<string, number> {
  const conteo: Record<string, number> = {};
  for (const e of CATALOGO_RED) {
    conteo[e.familia] = (conteo[e.familia] ?? 0) + 1;
  }
  return conteo;
}
