// ─────────────────────────────────────────────────────────────
// ANIMAX · Semilla AniList Top-100 (IDEA B del plan TURBO).
//
// El truco de los plugins "encuentra-lo-todo": el catálogo NUNCA
// está vacío. Aunque TODAS las fuentes hispanas caigan a la vez
// (Cloudflare, dominio muerto…), el índice ya contiene las 100
// series más populares de AniList como fichas oficiales — la
// búsqueda TURBO las encuentra en < 1 ms y la ficha resuelve
// fuentes vivas on-demand al abrirla.
//
// Se ejecuta UNA vez al boot (y luego cada 24 h desde el cron):
//  · GET graphql.anilist.co · Page(perPage:50) · sortBy POPULARITY
//  · Upsert de filas "anilist:{id}" (no toca las ded: existentes)
//  · turboUpsertTarjeta() las mete al índice RAM al instante
// ─────────────────────────────────────────────────────────────

import { db } from "@/lib/db";
import { turboUpsertTarjeta, turboListo } from "./turbo";
import type { AnimeCard, Idioma } from "./types";

const URL_ANILIST = "https://graphql.anilist.co";

const QUERY_TOP = `query {
  Page(page: 1, perPage: 50) {
    media(type: ANIME, sort: POPULARITY_DESC, isAdult: false) {
      id
      title { romaji english }
      coverImage { extraLarge large }
      averageScore
      seasonYear
      episodes
      format
      genres
    }
  }
}`;

const g = globalThis as unknown as { __animaxSemilla?: { en: number; total: number } };

function formatoATipo(formato: string | null): string | undefined {
  switch (formato) {
    case "MOVIE":
      return "pelicula";
    case "TV":
      return "anime";
    default:
      return undefined;
  }
}

/** Descarga el Top-50 popular de AniList y lo siembra en el índice.
 *  Fire-and-forget: nunca bloquea el boot ni el cron. */
export async function sembrarTopAniList(): Promise<{ sembrados: number; ms: number }> {
  const t0 = Date.now();
  if (g.__animaxSemilla && Date.now() - g.__animaxSemilla.en < 12 * 3600_000) {
    return { sembrados: g.__animaxSemilla.total, ms: 0 }; // ya sembrado hoy
  }
  try {
    const controlador = new AbortController();
    const temporizador = setTimeout(() => controlador.abort(), 10_000);
    const res = await fetch(URL_ANILIST, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query: QUERY_TOP }),
      signal: controlador.signal,
    });
    clearTimeout(temporizador);
    if (!res.ok) return { sembrados: 0, ms: Date.now() - t0 };
    const json = (await res.json()) as {
      data?: {
        Page?: {
          media?: {
            id: number;
            title?: { romaji?: string | null; english?: string | null } | null;
            coverImage?: { extraLarge?: string | null; large?: string | null } | null;
            averageScore?: number | null;
            seasonYear?: number | null;
            episodes?: number | null;
            format?: string | null;
            genres?: string[] | null;
          }[];
        };
      };
    };
    const medios = json.data?.Page?.media ?? [];
    let sembrados = 0;
    for (const m of medios) {
      if (!m?.id) continue;
      const titulo = m.title?.romaji || m.title?.english || `anime-${m.id}`;
      const slug = `anilist:${m.id}`;
      try {
        const existente = await db.anime.findUnique({ where: { slug } });
        if (!existente) {
          await db.anime.create({
            data: {
              slug,
              titulo,
              generos: (m.genres ?? []).map((g) => g.toLowerCase()).join(","),
              totalEpisodios: m.episodes ?? 0,
              tipo: formatoATipo(m.format ?? null) ?? null,
              anilistId: m.id,
              portadaHD: m.coverImage?.extraLarge || m.coverImage?.large || null,
              puntuacion: m.averageScore ?? null,
              anio: m.seasonYear ?? null,
            },
          });
        }
        // entra al índice RAM al instante (sin fuentes: ficha oficial)
        if (turboListo()) {
          const card: AnimeCard = {
            titulo,
            slug,
            portada: m.coverImage?.extraLarge || m.coverImage?.large || "",
            generos: (m.genres ?? []).map((x) => x.toLowerCase()),
            estado: m.averageScore != null ? `Score ${Math.round(m.averageScore)}` : undefined,
            totalEpisodios: m.episodes ?? 0,
            idioma: "sub" as Idioma,
            tipo: formatoATipo(m.format ?? null),
            fuentes: [],
            disponible: false,
            anilistId: m.id,
            puntuacion: m.averageScore ?? undefined,
            anio: m.seasonYear ?? undefined,
          };
          turboUpsertTarjeta(card);
        }
        sembrados++;
      } catch {
        /* fila best-effort */
      }
    }
    g.__animaxSemilla = { en: Date.now(), total: sembrados };
    console.log(`[turbo-semilla] Top AniList: ${sembrados} fichas oficiales sembradas en ${Date.now() - t0} ms`);
    return { sembrados, ms: Date.now() - t0 };
  } catch {
    return { sembrados: 0, ms: Date.now() - t0 };
  }
}
