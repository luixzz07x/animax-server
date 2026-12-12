// ─────────────────────────────────────────────────────────────
// ANIMAX · Enriquecedor de fichas (AniList + traducción IA).
//
// El problema: cada web hispana scrapea portadas pequeñas y
// sinopsis a veces vacías o directamente en inglés. Este módulo
// cruza cada ficha con AniList (GraphQL público, sin key) para
// guardar en la fila del índice: portada XL oficial, banner,
// estudio, año, puntuación, tráiler y una SINOPSIS EN ESPAÑOL
// (la original del scraper si ya era español; traducida con IA
// si no). Todo failover silencioso: este módulo NUNCA lanza.
//
//  - Match estricto por título (romaji/english/native/synonyms):
//    si nadie matchea → estadoMeta="sin_resultado" (no se fuerza).
//  - Frescura: ok=30d · sin_resultado=7d · error=1d · traducción
//    pendiente (sinopsisEs null con anilistId) = reintento 1d.
//  - Rate-limit: máx 20 llamadas/min a AniList + cooldown global
//    de 60s ante HTTP 429. Si se salta, reintenta en la próxima
//    visita (sin tocar la fila).
//  - Deduplicación en vuelo por slug (10 vistas = 1 consulta).
//  - z-ai-web-dev-sdk SOLO en backend (nunca en cliente).
// ─────────────────────────────────────────────────────────────

interface ClienteZAI {
  chat: {
    completions: {
      create(args: {
        messages: { role: string; content: string }[];
        thinking?: { type: string };
      }): Promise<{ choices: { message?: { content?: string } }[] }>;
    };
  };
}
const ZAI: { create: () => Promise<ClienteZAI | null> } = {
  create: async () => {
    throw new Error("IA desactivada en este servidor");
  },
};
import { db } from "@/lib/db";
/** Anime de Prisma: aquí solo sus campos usados (adaptador local).
 *  En el repo Next.js venía de @prisma/client; este servidor usa el
 *  adaptador SQLite (lib/db.ts) que devuelve filas sin tipos. */
export interface Anime {
  slug: string;
  titulo: string;
  portada?: string | null;
  sinopsis?: string | null;
  estado?: string | null;
  anilistId?: number | null;
  sinopsisEs?: string | null;
  portadaHD?: string | null;
  banner?: string | null;
  estadoMeta?: string | null;
  enriquecidoEn?: Date | null;
  puntuacion?: number | null;
  anio?: number | null;
  formato?: string | null;
  titulos?: Record<number, string> | null;
  generos?: string | null;
  tituloEn?: string | null;
  tituloJp?: string | null;
  estudio?: string | null;
  trailer?: string | null;
  totalEpisodios?: number | null;
  idioma?: string | null;
  tipo?: string | null;
}
import type { AnimeDetalle, EpisodioItem, TemporadaRef } from "./types";

const DIA = 24 * 3600 * 1000;

// ── Normalización de títulos ─────────────────────────────────
// Copia client-safe de la de alias.ts (NO se importa de http.ts
// porque ese módulo usa child_process).

function normalizarTitulo(t: string): string {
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

// ── AniList (GraphQL público, sin key) ───────────────────────

const URL_ANILIST = "https://graphql.anilist.co";

const QUERY_ANILIST = `query($q: String) { Page(page:1, perPage:6){ media(search:$q, type:ANIME){ id title{romaji english native} synonyms description(asHtml:false) coverImage{extraLarge large} bannerImage averageScore seasonYear episodes format genres studios(isMain:true){nodes{name}} trailer{id site} streamingEpisodes{title} } } }`;

const QUERY_ANILIST_ID = `query($id: Int) { Media(id: $id){ id title{romaji english native} synonyms description(asHtml:false) coverImage{extraLarge large} bannerImage averageScore seasonYear episodes format genres studios(isMain:true){nodes{name}} trailer{id site} streamingEpisodes{title} } }`;

/** Candidato tal como lo devuelve AniList (solo lo que se usa). */
export interface MedioAniList {
  id: number;
  title: { romaji: string | null; english: string | null; native: string | null } | null;
  synonyms: string[] | null;
  description: string | null;
  coverImage: { extraLarge: string | null; large: string | null } | null;
  bannerImage: string | null;
  averageScore: number | null;
  seasonYear: number | null;
  episodes: number | null;
  format: string | null;
  genres: string[] | null;
  studios: { nodes: { name: string }[] } | null;
  trailer: { id: string | null; site: string | null } | null;
  streamingEpisodes: { title: string | null }[] | null;
}

/** Resultado de la consulta:
 *   · "salto"  = rate-limit local o 429 → NO toca la fila,
 *     reintenta en la próxima visita.
 *   · "error"  = red/timeout/5xx → cooldown 1d vía estadoMeta.
 *   · "ok"     = respuesta válida (aunque venga vacía). */
export type RespuestaAniList =
  | { tipo: "ok"; medios: MedioAniList[] }
  | { tipo: "salto" }
  | { tipo: "error" };

/** Rate-limit: máx 20 llamadas/min en memoria + cooldown global
 *  de 60s cuando AniList responde 429. */
let llamadasRecientes: number[] = [];
let cooldown429Hasta = 0;

export async function buscarEnAniList(q: string): Promise<RespuestaAniList> {
  const ahora = Date.now();
  llamadasRecientes = llamadasRecientes.filter((t) => t > ahora - 60_000);
  if (llamadasRecientes.length >= 20 || ahora < cooldown429Hasta) return { tipo: "salto" };
  llamadasRecientes.push(ahora);

  const controlador = new AbortController();
  const temporizador = setTimeout(() => controlador.abort(), 8_000);
  try {
    const res = await fetch(URL_ANILIST, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query: QUERY_ANILIST, variables: { q } }),
      signal: controlador.signal,
    });
    if (res.status === 429) {
      cooldown429Hasta = Date.now() + 60_000;
      return { tipo: "salto" };
    }
    if (!res.ok) return { tipo: "error" };
    const json = (await res.json()) as {
      data?: { Page?: { media?: MedioAniList[] } };
      errors?: unknown[];
    };
    if (json.errors?.length && !json.data?.Page) return { tipo: "error" };
    const medios = (json.data?.Page?.media ?? []).filter(
      (m): m is MedioAniList => !!m && typeof m.id === "number"
    );
    return { tipo: "ok", medios };
  } catch {
    return { tipo: "error" };
  } finally {
    clearTimeout(temporizador);
  }
}

/** Consulta DIRECTA por ID (la búsqueda por texto "anime 21" NO
 *  devuelve el medio 21 — esta sí). null si falla o hay rate-limit. */
export async function medioPorId(id: number): Promise<MedioAniList | null> {
  const ahora = Date.now();
  llamadasRecientes = llamadasRecientes.filter((t) => t > ahora - 60_000);
  if (llamadasRecientes.length >= 20 || ahora < cooldown429Hasta) return null;
  llamadasRecientes.push(ahora);

  const controlador = new AbortController();
  const temporizador = setTimeout(() => controlador.abort(), 8_000);
  try {
    const res = await fetch(URL_ANILIST, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query: QUERY_ANILIST_ID, variables: { id } }),
      signal: controlador.signal,
    });
    if (res.status === 429) {
      cooldown429Hasta = Date.now() + 60_000;
      return null;
    }
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: { Media?: MedioAniList } };
    const medio = json.data?.Media;
    return medio && typeof medio.id === "number" ? medio : null;
  } catch {
    return null;
  } finally {
    clearTimeout(temporizador);
  }
}

// ── Match de calidad (estricto: no se fuerzan coincidencias) ──

/** Puntúa un candidato contra el título local (normalizados):
 *   · 100 = igualdad exacta contra romaji/english/native/synonyms.
 *   · 60/70 = inclusión (uno contiene al otro) con el lado corto
 *     ≥ 6 chars; 70 si el candidato tiene puntuación AniList.
 *  Umbral de aceptación: ≥ 60. Empates → mayor popularidad. */
export function mejorMatch(tituloLocal: string, medios: MedioAniList[]): MedioAniList | null {
  const loc = normalizarTitulo(tituloLocal);
  if (!loc) return null;
  let mejor: { m: MedioAniList; puntos: number } | null = null;
  for (const m of medios) {
    const nombres = [
      m.title?.romaji ?? null,
      m.title?.english ?? null,
      m.title?.native ?? null,
      ...(Array.isArray(m.synonyms) ? m.synonyms : []),
    ].filter((n): n is string => !!n && n.trim().length > 0);
    let puntos = 0;
    for (const n of nombres) {
      const nn = normalizarTitulo(n);
      if (!nn) continue;
      if (nn === loc) {
        puntos = 100;
        break;
      }
      if (
        puntos < 60 &&
        (nn.includes(loc) || loc.includes(nn)) &&
        Math.min(nn.length, loc.length) >= 6
      ) {
        puntos = 60 + (m.averageScore != null ? 10 : 0);
      }
    }
    if (puntos === 0) continue;
    if (
      !mejor ||
      puntos > mejor.puntos ||
      (puntos === mejor.puntos && (m.averageScore ?? 0) > (mejor.m.averageScore ?? 0))
    ) {
      mejor = { m, puntos };
    }
  }
  return mejor && mejor.puntos >= 60 ? mejor.m : null;
}

// ── Sinopsis en español ──────────────────────────────────────

/** ¿El texto parece español? Acentos (á é í ó ú ñ ¿) O ≥3 de las
 *  palabras típicas del castellano. Sin señal clara → false (mejor
 *  traducir de más que colar una sinopsis inglesa). */
const ACENTO_ES = /[áéíóúñü¿¡]/i;
const PALABRAS_ES = [
  "el", "la", "los", "las", "un", "una",
  "con", "por", "para", "su", "sobre", "cuando", "quien",
];

function pareceEspanol(texto: string): boolean {
  if (!texto || texto.length < 12) return false;
  if (ACENTO_ES.test(texto)) return true;
  const limpio =
    " " + texto.toLowerCase().replace(/[^a-zñ\s]/g, " ").replace(/\s+/g, " ") + " ";
  return PALABRAS_ES.filter((w) => limpio.includes(` ${w} `)).length >= 3;
}

/** Limpia la descripción de AniList: <br>→\n, quita etiquetas y
 *  entidades HTML, recorta a 1800 chars. */
export function limpiarDescripcion(desc: string | null | undefined): string | null {
  if (!desc) return null;
  const t = desc
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/?(i|b|em|strong)>/gi, "")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/\r/g, "")
    .trim();
  const recortado = t.length > 1800 ? t.slice(0, 1800).trim() : t;
  return recortado || null;
}

// ── Géneros AniList → español (mapa determinista) ────────────

const GENEROS_ES: Record<string, string> = {
  Action: "Acción",
  Adventure: "Aventura",
  Comedy: "Comedia",
  Drama: "Drama",
  Ecchi: "Ecchi",
  Fantasy: "Fantasía",
  Horror: "Horror",
  "Mahou Shoujo": "Chica Mágica",
  Mecha: "Mecha",
  Music: "Música",
  Mystery: "Misterio",
  Psychological: "Psicológico",
  Romance: "Romance",
  "Sci-Fi": "Ciencia Ficción",
  "Slice of Life": "Recuento de la vida",
  Sports: "Deportes",
  Supernatural: "Sobrenatural",
  Thriller: "Suspense",
};

/** Traduce la lista de géneros de AniList al español (los
 *  desconocidos se conservan tal cual). */
export function traducirGeneros(gs: string[] | null | undefined): string[] {
  if (!gs?.length) return [];
  return gs.map((g) => GENEROS_ES[g] ?? g);
}

// ── Traducción IA (z-ai-web-dev-sdk, SOLO backend) ───────────

let zaiInstancia: Awaited<ReturnType<typeof ZAI.create>> | null = null;

async function zai() {
  if (!zaiInstancia) zaiInstancia = await ZAI.create();
  return zaiInstancia;
}

/** Traduce una sinopsis al español latino neutro. null si la IA
 *  falla o tarda >20s (se reintenta al día siguiente). Nunca lanza. */
async function traducirSinopsis(texto: string): Promise<string | null> {
  try {
    const controlador = new Promise<never>((_, rechazar) =>
      setTimeout(() => rechazar(new Error("timeout-traduccion")), 20_000)
    );
    const completion = await Promise.race([
      zai().then((z) => {
        if (!z) throw new Error("IA desactivada");
        return z.chat.completions.create({
          messages: [
            {
              role: "user",
              content:
                "Traduce la siguiente sinopsis de anime al español latino neutro, con tono natural de catálogo de streaming. No añadas información, no comentes, no uses comillas alrededor. Devuelve SOLO la traducción:\n\n" +
                texto,
            },
          ],
          thinking: { type: "disabled" },
        });
      }),
      controlador,
    ]);
    const salida = (completion.choices[0]?.message?.content ?? "").trim();
    if (salida.length < 10) return null;
    // por si la IA envolvió la respuesta en comillas
    return salida.replace(/^["'“»]+/, "").replace(/["'”«]+$/, "").trim() || null;
  } catch {
    return null;
  }
}

// ── Títulos de episodio (streamingEpisodes de AniList) ───────
// No hay campo en BD para títulos por episodio: viven en caché en
// memoria (TTL 1h) y el route los fusiona en los EpisodioItem que
// vengan sin título.

interface EntradaTitulos {
  v: Record<number, string>;
  exp: number;
}
const cacheTitulos = new Map<string, EntradaTitulos>();
const TTL_TITULOS = 3600 * 1000;

/** "Episode 12 - Título" → { 12: "Título" } */
function parsearTitulosStream(medio: MedioAniList): Record<number, string> {
  const salida: Record<number, string> = {};
  for (const e of medio.streamingEpisodes ?? []) {
    const bruto = e?.title?.trim();
    if (!bruto) continue;
    const m = bruto.match(/^(?:episodio|episode)\s*(\d+)\s*[-–—:]\s*(.+)$/i);
    if (!m) continue;
    const n = parseInt(m[1], 10);
    const titulo = m[2].trim();
    if (n > 0 && titulo && !(n in salida)) salida[n] = titulo;
  }
  return salida;
}

function guardarTitulos(slug: string, titulos: Record<number, string>): void {
  if (Object.keys(titulos).length === 0) return;
  cacheTitulos.set(slug, { v: titulos, exp: Date.now() + TTL_TITULOS });
  // poda oportunista para que el Map no crezca sin límite
  if (cacheTitulos.size > 500) {
    const ahora = Date.now();
    for (const [k, e] of cacheTitulos) if (ahora > e.exp) cacheTitulos.delete(k);
  }
}

/** Títulos de episodio en caché para este slug ({} si no hay). */
export function titulosEpisodios(slug: string): Record<number, string> {
  const e = cacheTitulos.get(slug);
  if (!e) return {};
  if (Date.now() > e.exp) {
    cacheTitulos.delete(slug);
    return {};
  }
  return e.v;
}

// ── Frescura y fila del índice ───────────────────────────────

/** ¿Vale la pena volver a consultar AniList para esta fila?
 *  · estadoMeta "ok" → fresco 30 días (si falta la sinopsis y ya
 *    hay anilistId: reintento diario de la traducción).
 *  · "sin_resultado" → 7 días de descanso.
 *  · "error" → 1 día de cooldown.
 *  · nunca enriquecido (null) → siempre true. */
export function necesitaEnriquecer(fila: Anime | null): boolean {
  if (!fila) return true;
  const hace = Date.now() - (fila.enriquecidoEn?.getTime() ?? 0);
  switch (fila.estadoMeta) {
    case "ok":
      if (fila.anilistId !== null && !fila.sinopsisEs) return hace > 1 * DIA;
      return hace > 30 * DIA;
    case "sin_resultado":
      return hace > 7 * DIA;
    case "error":
      return hace > 1 * DIA;
    default:
      return true;
  }
}

/** Lee la fila del índice por slug (null si no existe o falla). */
export async function leerFila(slug: string): Promise<Anime | null> {
  if (!slug) return null;
  try {
    return (await db.anime.findUnique({ where: { slug } })) as unknown as Anime | null;
  } catch {
    return null;
  }
}

/** Marca solo el estado (sin tocar el resto de la fila). */
async function marcarEstado(
  slug: string,
  estadoMeta: "ok" | "sin_resultado" | "error"
): Promise<void> {
  try {
    await db.anime.update({
      where: { slug },
      data: { estadoMeta, enriquecidoEn: new Date() },
    });
  } catch {
    /* silencioso: la fila mínima puede no existir aún */
  }
}

// ── Pipeline principal ───────────────────────────────────────

/** Promesas en vuelo por slug: 10 vistas simultáneas del mismo
 *  anime disparan 1 sola consulta AniList. */
const enVuelo = new Map<string, Promise<boolean>>();

/**
 * Enriquece (o reintenta) la ficha de un anime con metadatos de
 * AniList + sinopsis en español. NUNCA lanza.
 * @returns true si la fila quedó con metadatos válidos (o ya los
 *          tenía frescos); false si no se pudo ahora mismo.
 */
export async function enriquecerAnime(slug: string, titulo: string): Promise<boolean> {
  if (!slug) return false;
  const previa = enVuelo.get(slug);
  if (previa) return previa;

  const tarea = (async (): Promise<boolean> => {
    try {
      // 1) Fila mínima (indexarAnime también crea filas: upsert
      //    por slug para no duplicar nunca).
      const tituloFila =
        (titulo || "").trim() || slug.replace(/^ded:/, "").replace(/[-~]/g, " ").trim();
      if (!tituloFila) return false;
      let fila = (await db.anime.findUnique({ where: { slug } })) as unknown as Anime | null;
      if (!fila) {
        fila = (await db.anime.upsert({
          where: { slug },
          create: { slug, titulo: tituloFila },
          update: {},
        })) as unknown as Anime;
      }

      // 2) Frescura: nada que hacer si está reciente.
      if (!necesitaEnriquecer(fila)) return fila.estadoMeta === "ok";

      // 3) Consulta AniList + match estricto por título.
      const consulta = (titulo || fila.titulo || tituloFila).trim();
      const res = await buscarEnAniList(consulta);
      if (res.tipo === "salto") return false; // rate-limit: próxima visita
      if (res.tipo === "error") {
        await marcarEstado(slug, "error"); // cooldown 1 día
        return false;
      }
      const medio = mejorMatch(consulta, res.medios);
      if (!medio) {
        await marcarEstado(slug, "sin_resultado"); // descanso 7 días
        return false;
      }

      // Títulos de episodio (Crunchyroll vía AniList) → caché 1h.
      guardarTitulos(slug, parsearTitulosStream(medio));

      // 4) Sinopsis en español: se conserva la existente; si no
      //    hay, la del scraper SI parece español; si no, se usa
      //    la de AniList (traducida si hace falta). Si la IA
      //    falla queda null → reintento diario.
      let sinopsisEs: string | null = fila.sinopsisEs ?? null;
      if (!sinopsisEs) {
        const local = (fila.sinopsis ?? "").trim();
        if (local && pareceEspanol(local)) {
          sinopsisEs = local; // el scraper ya la tenía en español
        } else {
          const desc = limpiarDescripcion(medio.description);
          if (desc) {
            // por si AniList ya la trae en español (sin IA)
            sinopsisEs = pareceEspanol(desc) ? desc : await traducirSinopsis(desc);
          }
        }
      }

      // 5) Guardar TODOS los metadatos.
      await db.anime.update({
        where: { slug },
        data: {
          anilistId: medio.id,
          portadaHD: medio.coverImage?.extraLarge || medio.coverImage?.large || null,
          banner: medio.bannerImage || null,
          tituloEn: medio.title?.english || null,
          tituloJp: medio.title?.native || null,
          estudio: medio.studios?.nodes?.[0]?.name || null,
          anio: medio.seasonYear ?? null,
          puntuacion: medio.averageScore ?? null,
          trailer:
            medio.trailer?.site === "youtube" && medio.trailer?.id
              ? `https://www.youtube.com/watch?v=${medio.trailer.id}`
              : null,
          sinopsisEs,
          // Géneros AniList traducidos SOLO si la fila no traía ya
          // los del scraper hispano (prioridad a la fuente local).
          ...(fila.generos ? {} : { generos: traducirGeneros(medio.genres).join(",") }),
          estadoMeta: "ok",
          enriquecidoEn: new Date(),
        },
      });
      return true;
    } catch {
      return false; // failover silencioso: nunca lanza
    }
  })();

  enVuelo.set(slug, tarea);
  try {
    return await tarea;
  } finally {
    enVuelo.delete(slug);
  }
}

// ── Fusión detalle + metadatos (merge puro, sin IO) ──────────

/** Mezcla el detalle scrapeado con la fila enriquecida: la
 *  portada HD y la sinopsis española tienen PRIORIDAD, el resto
 *  de metadatos se añaden como campos opcionales, y los títulos
 *  de episodio solo RELLENAN huecos (nunca sobrescriben).
 *  v6 · TOTAL OFICIAL + RELLENO: AniList sabe el nº real de
 *  episodios del medio (fila.totalEpisodios > 0) y puede ser MAYOR
 *  que lo que declaró la fuente que respondió a tiempo (One Piece:
 *  1100+ frente a 891/574). El total SUBE hasta el oficial (nunca
 *  baja) y, como esta fusión corre DESPUÉS del relleno 1..max del
 *  registro, los números nuevos se generan AQUÍ — la API de
 *  servidores resuelve cualquier episodio ≤ total por título/slug
 *  (reproducción universal). */
export function fusionarConMeta(
  detalle: AnimeDetalle,
  fila: Anime | null,
  titulos?: Record<number, string>
): AnimeDetalle {
  const fusion: AnimeDetalle = {
    ...detalle,
    portada: fila?.portadaHD || detalle.portada,
    sinopsis: fila?.sinopsisEs || detalle.sinopsis,
    portadaHD: fila?.portadaHD || undefined,
    banner: fila?.banner || undefined,
    sinopsisEs: fila?.sinopsisEs || undefined,
    tituloEn: fila?.tituloEn || undefined,
    tituloJp: fila?.tituloJp || undefined,
    estudio: fila?.estudio || undefined,
    anio: fila?.anio ?? undefined,
    puntuacion: fila?.puntuacion ?? undefined,
    trailer: fila?.trailer || undefined,
  };
  // v6 · el total del medio (meta AniList) solo SUBE el de la ficha
  const metaEpisodios = fila?.totalEpisodios ?? 0;
  if (metaEpisodios > 0) {
    fusion.totalEpisodios = Math.max(detalle.totalEpisodios ?? 0, metaEpisodios);
  }
  if (titulos && Object.keys(titulos).length > 0) {
    // GUARDA: algunos constructores (fallback del índice) pueden entregar
    // fichas sin la lista de episodios — nunca debe lanzar.
    fusion.episodios = (detalle.episodios ?? []).map((e) =>
      !e.titulo && titulos[e.numero] ? { ...e, titulo: titulos[e.numero] } : e
    );
  }
  // v6 · RELLENO 1..total: si el total subió (meta AniList o fusión),
  // se añaden SOLO los números que faltan (se conservan títulos/idiomas
  // de los episodios ya listados) y se reordena la lista.
  const totalFinal = fusion.totalEpisodios ?? 0;
  const eps = fusion.episodios ?? [];
  if (totalFinal > 0 && totalFinal > eps.length) {
    const numeros = new Set(eps.map((e) => e.numero));
    const extra: EpisodioItem[] = [];
    for (let n = 1; n <= totalFinal; n++) {
      if (!numeros.has(n)) extra.push({ numero: n });
    }
    if (extra.length > 0) {
      fusion.episodios = [...eps, ...extra].sort((a, b) => a.numero - b.numero);
    }
  }
  return fusion;
}

// ── Temporadas / franquicia (relaciones AniList) ─────────────
// Cada ficha con anilistId puede listar su SAGA COMPLETA: temporadas
// (PREQUEL/SEQUEL) y películas/especiales. La UI pinta "Temporadas"
// como chips navegables — el usuario siempre sabe qué temporada ve.

interface RelacionAniList {
  id: number;
  title: { romaji: string | null; english: string | null; native: string | null } | null;
  format: string | null;
  seasonYear: number | null;
  episodes: number | null;
  averageScore: number | null;
}

const QUERY_RELACIONES = `query($id: Int) { Media(id: $id) { id title { romaji english native } relations { edges { relationType } nodes { id title { romaji english native } format seasonYear episodes averageScore } } } }`;

/** Resultado bruto de relaciones de un medio (caché 6 h en memoria). */
interface CacheRelaciones {
  v: {
    id: number;
    titulo?: string;
    relaciones: {
      id: number;
      titulo: string;
      formato: string | null;
      anio: number | null;
      episodios: number | null;
      puntuacion: number | null;
      tipo: string;
    }[];
  } | null;
  exp: number;
}
const cacheRelaciones = new Map<number, CacheRelaciones>();
const TTL_RELACIONES = 6 * 3600 * 1000;

/** Temporadas + películas de la saga de un anilistId.
 *  Devuelve la lista ORDENADA (temporadas cronológicas primero,
 *  películas después) con `actual` marcado. Falla → []. */
export async function temporadasDe(
  anilistId: number
): Promise<TemporadaRef[]> {
  const cache = cacheRelaciones.get(anilistId);
  if (cache && Date.now() < cache.exp) {
    return construirTemporadas(anilistId, cache.v);
  }

  // Rate-limit compartido con el resto de consultas AniList.
  const ahora = Date.now();
  llamadasRecientes = llamadasRecientes.filter((t) => t > ahora - 60_000);
  if (llamadasRecientes.length >= 20 || ahora < cooldown429Hasta) {
    return construirTemporadas(anilistId, null);
  }
  llamadasRecientes.push(ahora);

  const controlador = new AbortController();
  const temporizador = setTimeout(() => controlador.abort(), 8_000);
  let resultado: NonNullable<CacheRelaciones["v"]> | null = null;
  try {
    const res = await fetch(URL_ANILIST, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query: QUERY_RELACIONES, variables: { id: anilistId } }),
      signal: controlador.signal,
    });
    if (res.status === 429) {
      cooldown429Hasta = Date.now() + 60_000;
    } else if (res.ok) {
      const json = (await res.json()) as {
        data?: {
          Media?: {
            id: number;
            title?: { romaji?: string; english?: string; native?: string };
            relations?: {
              edges?: { relationType: string }[];
              nodes?: RelacionAniList[];
            };
          };
        };
      };
      const media = json.data?.Media;
      if (media?.relations?.nodes?.length) {
        const edges = media.relations.edges ?? [];
        resultado = {
          id: media.id,
          titulo:
            media.title?.romaji || media.title?.english || media.title?.native || undefined,
          relaciones: media.relations.nodes
            // edges y nodes van en PARALELO: el tipo se empareja ANTES de filtrar
            .map((n, i) => ({ n, tipo: edges[i]?.relationType ?? "" }))
            .filter(({ n }) => !!n && typeof n.id === "number")
            .map(({ n, tipo }) => ({
              id: n.id,
              titulo:
                n.title?.romaji || n.title?.english || n.title?.native || `anime-${n.id}`,
              formato: n.format ?? null,
              anio: n.seasonYear ?? null,
              episodios: n.episodes ?? null,
              puntuacion: n.averageScore ?? null,
              tipo,
            })),
        };
      }
    }
  } catch {
    /* failover silencioso */
  } finally {
    clearTimeout(temporizador);
  }

  if (resultado) {
    cacheRelaciones.set(anilistId, { v: resultado, exp: Date.now() + TTL_RELACIONES });
    if (cacheRelaciones.size > 400) {
      const limpio = Date.now();
      for (const [k, e] of cacheRelaciones) if (limpio > e.exp) cacheRelaciones.delete(k);
    }
  }
  return construirTemporadas(anilistId, resultado);
}

/** SAGA COMPLETA: camina la cadena PREQUEL↔SEQUEL hasta 8 saltos para
 *  listar TODAS las temporadas (S1→S5) de una vez, no solo la anterior y
 *  la siguiente. Cada salto usa la caché de relaciones (6 h) — la saga
 *  entera se paga con 1 consulta AniList por temporada, solo la primera
 *  vez. Máx 8 llamadas; respeta el rate-limit global. */
export async function sagaCompleta(anilistId: number): Promise<TemporadaRef[]> {
  const vistos = new Set<number>([anilistId]);
  const collected: TemporadaRef[] = [];
  // Anillo inicial (incluye la ficha ACTUAL + películas del medio).
  const inicial = await temporadasDe(anilistId);
  const cola: number[] = [];
  const propia = inicial.find((t) => t.actual) ?? null;
  for (const t of inicial) {
    if (t.actual) continue;
    if (vistos.has(t.anilistId)) continue;
    vistos.add(t.anilistId);
    collected.push(t);
    if (t.esTemporada) cola.push(t.anilistId);
  }
  // BFS por la cadena de temporadas (PREQUEL/SEQUEL de cada una).
  let saltos = 0;
  while (cola.length > 0 && saltos < 8) {
    const id = cola.shift() as number;
    saltos++;
    const anillo = await temporadasDe(id);
    for (const t of anillo) {
      if (t.actual) continue;
      if (vistos.has(t.anilistId)) continue;
      vistos.add(t.anilistId);
      collected.push(t);
      if (t.esTemporada) cola.push(t.anilistId);
    }
  }
  // Orden final: temporadas cronológicas, películas después.
  collected.sort((a, b) => {
    const ta = a.esTemporada ? 0 : 1;
    const tb = b.esTemporada ? 0 : 1;
    if (ta !== tb) return ta - tb;
    return (a.anio ?? 9999) - (b.anio ?? 9999);
  });
  return [propia ?? { anilistId, titulo: "", actual: true, esTemporada: true }, ...collected];
}

/** Construye la lista final de TemporadaRef desde las relaciones crudas
 *  (o [] si no hay datos). Nunca lanza.
 *  Clasificación:
 *   · TEMPORADA: PREQUEL/SEQUEL/MAIN/PARENT (series: la saga S1→S5).
 *   · PELÍCULA/ESPECIAL: SUMMARY, SIDE_STORY, ALTERNATIVE, PREQUEL-ONA…
 *   · IGNORADAS: ADAPTATION/CHARACTER/OTHER/SPIN_OFF (mangas, anuncios,
 *     crossovers — basura para la UI). */
function construirTemporadas(
  anilistIdActual: number,
  datos: NonNullable<CacheRelaciones["v"]> | null
): TemporadaRef[] {
  if (!datos) return [];
  const TIPOS_TEMPORADA = new Set(["PREQUEL", "SEQUEL", "MAIN", "PARENT"]);
  const TIPOS_VALIDOS = new Set([
    "PREQUEL", "SEQUEL", "MAIN", "PARENT", "SIDE_STORY", "ALTERNATIVE", "SUMMARY",
  ]);
  const FORMATOS_TEMPORADA = new Set(["TV", "TV_SHORT", "ONA"]);
  const salidas: TemporadaRef[] = [];
  const vistos = new Set<number>([datos.id]);
  for (const r of datos.relaciones) {
    if (vistos.has(r.id)) continue;
    if (!TIPOS_VALIDOS.has(r.tipo)) continue;
    const esTemporada = TIPOS_TEMPORADA.has(r.tipo) && FORMATOS_TEMPORADA.has(r.formato ?? "");
    salidas.push({
      anilistId: r.id,
      titulo: r.titulo,
      formato: r.formato ?? undefined,
      anio: r.anio ?? undefined,
      totalEpisodios: r.episodios ?? undefined,
      esTemporada,
    });
    vistos.add(r.id);
  }
  // Orden: temporadas por año; películas/especiales por año después.
  salidas.sort((a, b) => {
    const ta = a.esTemporada ? 0 : 1;
    const tb = b.esTemporada ? 0 : 1;
    if (ta !== tb) return ta - tb;
    return (a.anio ?? 9999) - (b.anio ?? 9999);
  });
  // La ficha abierta SIEMPRE va primera (chip resaltado en la UI).
  const actual: TemporadaRef = {
    anilistId: datos.id,
    titulo: datos.titulo || "",
    actual: true,
    esTemporada: true,
  };
  return [actual, ...salidas];
}
