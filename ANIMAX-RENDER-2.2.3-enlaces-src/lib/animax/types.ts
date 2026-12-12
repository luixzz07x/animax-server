// ─────────────────────────────────────────────────────────────
// ANIMAX · Tipos unificados (contrato de datos de TODAS las fuentes)
// ─────────────────────────────────────────────────────────────

export type Idioma = "latino" | "sub" | "dual";

/** Tarjeta de anime (resultados de búsqueda, carruseles, catálogos) */
export interface AnimeCard {
  titulo: string;
  /** Slug global: `ded:{tituloNormalizado}` para entradas deduplicadas,
   *  o `{fuenteId}~{slugLocal}` para una entrada de una sola fuente. */
  slug: string;
  portada: string;
  sinopsis?: string;
  generos: string[];
  estado?: string;
  totalEpisodios?: number;
  /** Idioma(s) disponible(s) tras deduplicar */
  idioma: Idioma;
  /** Fuentes donde existe este anime (1 si no está duplicado) */
  fuentes: AnimeFuenteRef[];
  episodioReciente?: number;
  tipo?: string;
  /* ── Híbrido AniList (fase "siempre encuentra el anime") ── */
  /** false = ficha oficial sin fuente hispana todavía (al abrirla
   *  el backend busca fuentes vivas on-demand). */
  disponible?: boolean;
  anilistId?: number;
  /** Puntuación AniList 0-100 */
  puntuacion?: number;
  anio?: number;
  formato?: string;
}

/** Referencia a una fuente concreta dentro de un anime deduplicado */
export interface AnimeFuenteRef {
  fuente: string;
  nombre: string;
  slugLocal: string;
  url?: string;
  idioma: Idioma;
  /** Desfase de episodios (pack multi-temporada): la fuente lista esta
   *  temporada como eps N+1..N+M del pack → pidiéndole el episodio
   *  N+numero obtiene el numero de ESTA ficha. P. ej. el pack latino de
   *  "kanojo-okarishimasu-latino" (T1=1-12, T2=13-24) en la ficha T2
   *  lleva offset 12. */
  offset?: number;
  /** TEMPORADA pedida por el usuario (fichas "… 5th Season"): las
   *  fuentes multi-temporada (Dooplay, PelisFlix, Cuevana…) la usan
   *  para elegir la página de temporada CORRECTA en vez de servir
   *  siempre la primera (bug "S5E1 → S1E1"). */
  temporada?: number;
}

/** Episodio en la lista de un anime */
export interface EpisodioItem {
  numero: number;
  titulo?: string;
  fecha?: string;
  /** idioma disponible de ESTE episodio (latino/sub/dual) — fase
   *  reproducción total: One Piece 1-877 latino, 878+ solo sub */
  idioma?: Idioma;
  /** temporada a la que pertenece este episodio dentro de un pack
   *  multi-temporada (fuentes que listan todas las temporadas) */
  temporada?: number;
}

/** Entrada de temporada/franquicia de un anime (relaciones AniList). */
export interface TemporadaRef {
  /** ID de AniList (para abrir la ficha `anilist:{id}`) */
  anilistId: number;
  titulo: string;
  /** TV · TV_SHORT · MOVIE · OVA · ONA · SPECIAL */
  formato?: string;
  anio?: number;
  totalEpisodios?: number;
  /** true = es la ficha actualmente abierta */
  actual?: boolean;
  /** true = PREQUEL/SEQUEL (temporada de la serie); false = película/especial */
  esTemporada?: boolean;
}

/** Detalle completo del anime (GET /api/v1/anime/{slug}) */
export interface AnimeDetalle {
  titulo: string;
  slug: string;
  portada: string;
  sinopsis?: string;
  generos: string[];
  estado?: string;
  totalEpisodios: number;
  idioma: Idioma;
  tipo?: string;
  fuentes: AnimeFuenteRef[];
  episodios: EpisodioItem[];

  /* ── Metadatos enriquecidos (AniList + IA, opcionales) ── */
  /** ID de AniList (para enlaces, follow-ups y cache) */
  anilistId?: number;
  /** Portada XL oficial (prioritaria sobre la de la fuente) */
  portadaHD?: string;
  /** Banner horizontal de la ficha */
  banner?: string;
  /** Sinopsis en español (traducida por IA si hizo falta) */
  sinopsisEs?: string;
  tituloEn?: string;
  tituloJp?: string;
  estudio?: string;
  anio?: number;
  /** Puntuación 0-100 (AniList) */
  puntuacion?: number;
  /** URL de YouTube del tráiler */
  trailer?: string;
  /** Temporadas y películas de la misma saga (relaciones AniList) */
  temporadas?: TemporadaRef[];
  /** Último episodio con doblaje latino conocido (frontera medida) */
  latinoHasta?: number;
}

/** Episodio del feed de "últimos" (portada /ultimos) */
export interface EpisodioFeed {
  titulo: string;
  slug: string;
  portada: string;
  numero: number;
  idioma: Idioma;
  fuente: string;
  nombreFuente: string;
  fecha?: string;
  /** anime | dorama | pelicula | serie | minidrama (fase encuentra-todo) */
  tipo?: string;
}

/** Servidor de video de un episodio (GET /api/v1/servidores/{slug}/{ep}) */
export interface ServidorVideo {
  servidor: string;
  /** mp4 | m3u8 | mpd (DASH) | embed (requiere extractor) | external (descarga) */
  tipo: "mp4" | "m3u8" | "mpd" | "embed" | "external";
  /** URL original (embed o directa) */
  url: string;
  /** URL lista para el reproductor (a través del proxy, ya resuelta) */
  streamUrl?: string;
  /** true si ya se extrajo el link directo */
  resuelto: boolean;
  idioma?: "latino" | "sub";
  /** Latencia de verificación en ms (link comprobado antes de ofrecerse) */
  ms?: number;
  /** Nivel de confianza del link: 1 = verificado · 2 = extraído sin
   *  verificar (CF puede bloquear la sonda del servidor, no al usuario) ·
   *  3 = embed sin extraer (el proxy lo resuelve al vuelo) */
  nivelConfianza?: number;
  fuente: string;
  /** Nombre legible de la fuente de la que viene (fallback universal) */
  nombreFuente?: string;
  /* ── Fiabilidad (sistema "siempre reproduce") ── */
  /** Tasa de éxito histórico 0-100 del servidor (ranking dinámico) */
  confianza?: number;
  /** "ok" = verificado vivo · "lento" = respondió pero tarda · "muerto" = sin respuesta */
  estado?: "ok" | "lento" | "muerto";
  /* ── v1.1.0+ verificación real (asignados por la carrera) ── */
  /** true = pasó la verificación por magic bytes (nadie gana sin ella). */
  verificado?: boolean;
  /** true = el servidor se marcó caído en esta carrera. */
  caido?: boolean;
  /** Formato detectado por magic bytes: mp4|m3u8|mpd|webm|ts. */
  formato?: string;
  /** Latencia del sondeo de verificación en ms. */
  msVerificacion?: number;
  /** Tamaño total del vídeo en bytes (Content-Range/Length). */
  tamanoTotal?: number;
  /** Momento ISO de la última comprobación real. */
  comprobado?: string;
}

/** Opciones de obtención de servidores (conscientes de temporada). */
export interface OptsServidores {
  /** temporada pedida por el usuario (fichas "… 5th Season"): las
   *  fuentes multi-temporada DEBEN usarla para elegir la temporada
   *  correcta — nunca servir la T1 cuando se pidió la T5. */
  temporada?: number;
}

/** Interfaz OBLIGATORIA de cada módulo scraper */
export interface Scraper {
  id: string;
  nombre: string;
  baseUrl: string;
  idioma: Idioma;
  /** true = este scraper SABE elegir la temporada pedida (opts.
   *  temporada). Las fichas de temporada concreta solo aceptan refs
   *  genéricas de fuentes con esta capacidad — las demás servirían
   *  contenido de la T1 (bug "temporada equivocada"). */
  soportaTemporada?: boolean;
  buscar(q: string): Promise<AnimeCard[]>;
  obtenerUltimos(): Promise<EpisodioFeed[]>;
  obtenerAnime(slugLocal: string): Promise<AnimeDetalle | null>;
  obtenerServidores(
    slugLocal: string,
    episodio: number,
    opts?: OptsServidores
  ): Promise<ServidorVideo[]>;
}

export interface RespuestaAPI<T> {
  ok: boolean;
  data?: T;
  error?: string;
  fuentesOk?: string[];
  fuentesFallidas?: string[];
  ms?: number;
  cacheado?: boolean;
}
