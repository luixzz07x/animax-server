// ─────────────────────────────────────────────────────────────
// ANIMAX · Índice de animes en SQLite/Prisma.
// Se alimenta de forma oportunista: cada búsqueda / últimos /
// detalle indexa lo scrapeado (fire-and-forget, nunca bloquea).
// Sirve para: catálogos /latino /sub /genero y para resolver
// el slug deduplicado "ded:{titulo}" → todas sus fuentes.
// ─────────────────────────────────────────────────────────────

import { db } from "@/lib/db";
import type { AnimeCard, AnimeDetalle, AnimeFuenteRef, Idioma } from "./types";
import { slugDeduplicado, mejorIdioma, limpiarTitulo, esTituloBasura } from "./dedupe";
import { numeroTemporada, sinMarcadorTemporada } from "./http";
import { turboUpsertTarjeta } from "./turbo";

export interface EntradaIndice {
  slug: string;
  titulo: string;
  portada: string | null;
  sinopsis: string | null;
  generos: string[];
  estado: string | null;
  totalEpisodios: number;
  idioma: Idioma;
  tipo?: string;
  fuentes: AnimeFuenteRef[];
  /** ID de AniList si la fila fue enriquecida (para anti-duplicados) */
  anilistId?: number | null;
}

function idiomaDe(s: string): Idioma {
  if (s === "latino" || s === "sub" || s === "dual") return s;
  return "sub";
}

/** Normaliza el "tipo" (pelicula / ova / tv). NOTA: el tipo se guarda
 *  codificado dentro de la columna "generos" ("pelicula") para que el
 *  índice funcione incluso con clientes Prisma desactualizados en caliente. */
export function normalizarTipo(t?: string | null): string | undefined {
  if (!t) return undefined;
  const n = t.toLowerCase();
  if (/pelicula|movie|película|film\b/.test(n)) return "pelicula";
  if (/ova/.test(n)) return "ova";
  if (/ona|especial/.test(n)) return "especial";
  return n.length < 20 ? n : undefined;
}

/** Indexa (upsert) una tarjeta de anime. Nunca lanza. */
export async function indexarAnime(tarjeta: AnimeCard): Promise<void> {
  try {
    // TÍTULOS BASURA: se limpian antes de tocar el índice ("Frieren ⭐
    // 0.0 (0) 📅 Finalizado Ver Anime" → "Frieren"); si tras limpiar no
    // queda título útil, la tarjeta fantasma NO se indexa.
    const tituloLimpio = limpiarTitulo(tarjeta.titulo || "");
    if (!tituloLimpio) return;
    const tarjetaConTitulo: AnimeCard = { ...tarjeta, titulo: tituloLimpio };
    // v7 · COHERENCIA slug↔título: un slug "ded:xxx" SIN sufijo #tN
    // jamás guarda un título CON temporada ("… 2nd Season") — sería la
    // ficha de OTRA temporada colgada del slug genérico (bug heredado:
    // "ded:kanojo okarishimasu" quedó con el título de la T2 y servía
    // contenido de la T2 al pedir la T1). Manda el SLUG: el título se
    // normaliza al marcador de temporada QUE PROMETE el slug.
    let tarjetaLimpia: AnimeCard = tarjetaConTitulo;
    if (tarjetaLimpia.slug.startsWith("ded:")) {
      const tempSlug = parseInt(/#t(\d+)$/.exec(tarjetaLimpia.slug)?.[1] ?? "0", 10);
      const tempTitulo = numeroTemporada(tarjetaLimpia.titulo);
      if (tempTitulo !== tempSlug) {
        const base = sinMarcadorTemporada(tarjetaLimpia.titulo) || tarjetaLimpia.titulo;
        tarjetaLimpia =
          tempSlug > 0
            ? { ...tarjetaLimpia, titulo: `${base} ${tempSlug}` }
            : { ...tarjetaLimpia, titulo: base };
      }
    }
    // TURBO: el índice RAM se entera EN EL MISMO INSTANTE (0 consultas,
    // 0 latencia) — la próxima búsqueda ya encuentra esta tarjeta.
    turboUpsertTarjeta(tarjetaLimpia);
    const slug = tarjetaLimpia.slug.startsWith("ded:") ? tarjetaLimpia.slug : slugDeduplicado(tarjetaLimpia.titulo);
    // El tipo "pelicula" se codifica como género para que el índice
    // funcione sin migraciones en caliente (ver normalizarTipo).
    const tipo = normalizarTipo(tarjetaLimpia.tipo);
    const generos = [...new Set((tarjetaLimpia.generos || []).map((g) => g.trim()).filter(Boolean))];
    if (tipo === "pelicula" && !generos.some((g) => g.toLowerCase() === "pelicula")) {
      generos.push("pelicula");
    }
    const anime = await db.anime.upsert({
      where: { slug },
      create: {
        slug,
        titulo: tarjetaLimpia.titulo,
        portada: tarjetaLimpia.portada || null,
        sinopsis: tarjetaLimpia.sinopsis || null,
        generos: generos.join(","),
        estado: tarjetaLimpia.estado || null,
        totalEpisodios: tarjetaLimpia.totalEpisodios ?? 0,
        idioma: tarjetaLimpia.idioma,
        // v2.1.2 · memoria persistente: el anilistId de la tarjeta
        // (capa B lo conoce) se guarda → el detalle NO re-resuelve
        // por título y el rate-limit de AniList deja de mordernos.
        anilistId: (tarjetaLimpia as { anilistId?: number }).anilistId ?? null,
      },
      update: {
        titulo: tarjetaLimpia.titulo,
        portada: tarjetaLimpia.portada || undefined,
        sinopsis: tarjetaLimpia.sinopsis || undefined,
        estado: tarjetaLimpia.estado || undefined,
        totalEpisodios: Math.max(tarjetaLimpia.totalEpisodios ?? 0, 0) || undefined,
        idioma: tarjetaLimpia.idioma,
        // solo se ACTUALIZA si la tarjeta trae uno mejor (nunca se baja)
        ...( (tarjetaLimpia as { anilistId?: number }).anilistId
          ? { anilistId: (tarjetaLimpia as { anilistId?: number }).anilistId }
          : {}),
        ...(tipo === "pelicula" ? { generos: generos.join(",") } : {}),
      },
    });
    for (const f of tarjetaLimpia.fuentes) {
      await db.animeFuente.upsert({
        where: {
          animeId_fuente_slugLocal: {
            animeId: anime.id,
            fuente: f.fuente,
            slugLocal: f.slugLocal,
          },
        },
        create: {
          animeId: anime.id,
          fuente: f.fuente,
          slugLocal: f.slugLocal,
          url: f.url || null,
          idioma: f.idioma,
        },
        update: { url: f.url || null, idioma: f.idioma },
      });
    }
    // El idioma del anime = MEJOR idioma entre TODAS sus fuentes conocidas
    // (latino si alguna fuente del grupo latino lo lleva). Esto corrige el
    // bug del idioma sobreescrito por la última fuente indexada.
    const fuentes = (await db.animeFuente.findMany({ where: { animeId: anime.id } })) as unknown as {
      fuente: string;
      idioma: string;
    }[];
    if (fuentes.length > 0) {
      const mejor = mejorIdioma(
        fuentes.map((f) => ({ fuente: f.fuente, idioma: idiomaDe(f.idioma) }))
      );
      if (mejor !== anime.idioma) {
        await db.anime.update({ where: { id: anime.id }, data: { idioma: mejor } });
      }
    }
  } catch {
    /* silencioso: el índice es best-effort */
  }
}

/** Indexa en lote sin bloquear. */
export function indexarTarjetas(tarjetas: AnimeCard[]): void {
  void (async () => {
    for (const t of tarjetas) await indexarAnime(t);
  })();
}

/** Tipo de una fila del índice: columna tipo + código "pelicula" en géneros. */
function tipoDe(a: { tipo: string | null; generos: string }): string | undefined {
  if (a.tipo) return a.tipo;
  return a.generos.toLowerCase().includes("pelicula") ? "pelicula" : undefined;
}

/** Busca en el índice por slug deduplicado. */
export async function leerIndice(slug: string): Promise<EntradaIndice | null> {
  try {
    const a = (await db.anime.findUnique({
      where: { slug },
      include: { fuentes: true },
    })) as unknown as
      | {
          slug: string; titulo: string; portada: string | null; sinopsis: string | null;
          generos: string | null; estado: string | null; totalEpisodios: number | null;
          idioma: string; tipo: string | null; anilistId: number | null;
          fuentes: { fuente: string; slugLocal: string; url: string | null; idioma: string }[];
        }
      | null;
    if (!a) return null;
    const fuentes = a.fuentes.map((f) => ({
      fuente: f.fuente,
      nombre: f.fuente,
      slugLocal: f.slugLocal,
      url: f.url || undefined,
      idioma: idiomaDe(f.idioma),
    }));
    return {
      slug: a.slug,
      titulo: a.titulo,
      portada: a.portada,
      sinopsis: a.sinopsis,
      generos: a.generos ? a.generos.split(",").filter(Boolean) : [],
      estado: a.estado,
      totalEpisodios: a.totalEpisodios,
      idioma: mejorIdioma(fuentes),
      tipo: tipoDe({ tipo: a.tipo, generos: a.generos || "" }),
      fuentes,
      anilistId: a.anilistId,
    };
  } catch {
    return null;
  }
}

/** Catálogo del índice: filtra por idioma y/o género y/o tipo.
 *  FILTRO DE DISPONIBILIDAD: nunca devuelve entradas sin episodios y sin
 *  fuente viva — una entrada sin episodios solo se muestra si fue tocada
 *  recientemente (apareció en el feed o en una búsqueda viva), si no se
 *  considera caduca (fuente muerta / anime no disponible). */
export async function catalogoIndice(op: {
  idioma?: Idioma;
  genero?: string;
  tipo?: string;
  limite?: number;
}): Promise<EntradaIndice[]> {
  try {
    const ahora = Date.now();
    const margenVida = new Date(ahora - 72 * 3600 * 1000); // 72 h
    const idiomas =
      op.idioma === "latino"
        ? ["latino", "dual"]
        : op.idioma === "sub"
          ? ["sub", "dual"]
          : undefined;
    const filtrado = await db.anime.findMany({
      where: {
        ...(idiomas ? { idioma: { in: idiomas } } : {}),
        ...(op.genero ? { generos: { contains: op.genero } } : {}),
        // El filtro de tipo (p.ej. "pelicula") va codificado en géneros
        ...(op.tipo ? { generos: { contains: op.tipo } } : {}),
        fuentes: { some: {} }, // al menos una fuente registrada
        OR: [{ totalEpisodios: { gt: 0 } }, { actualizado: { gte: margenVida } }],
      },
      include: { fuentes: true },
      orderBy: [{ actualizado: "desc" }],
      take: op.limite ?? 60,
    }) as unknown as {
      slug: string; titulo: string; portada: string | null; sinopsis: string | null;
      generos: string | null; estado: string | null; totalEpisodios: number | null;
      idioma: string; tipo: string | null; anilistId: number | null;
      fuentes: { fuente: string; slugLocal: string; url: string | null; idioma: string }[];
    }[];
    return filtrado
      .filter((a) => !esTituloBasura(a.titulo)) // defensa anti-tarjetas fantasma
      .map((a) => {
      const fuentes = a.fuentes.map((f) => ({
        fuente: f.fuente,
        nombre: f.fuente,
        slugLocal: f.slugLocal,
        url: f.url || undefined,
        idioma: idiomaDe(f.idioma),
      }));
      return {
        slug: a.slug,
        titulo: a.titulo,
        portada: a.portada,
        sinopsis: a.sinopsis,
        generos: a.generos ? a.generos.split(",").filter(Boolean) : [],
        estado: a.estado,
        totalEpisodios: a.totalEpisodios,
        idioma: mejorIdioma(fuentes),
        tipo: tipoDe({ tipo: a.tipo, generos: a.generos || "" }),
        fuentes,
        anilistId: a.anilistId,
      };
    });
  } catch {
    return [];
  }
}

/** Géneros disponibles con conteo (para /api/v1/generos). */
export async function generosIndice(): Promise<{ nombre: string; total: number }[]> {
  try {
    const todos = (await db.anime.findMany()) as unknown as { generos: string | null }[];
    const conteo = new Map<string, number>();
    for (const a of todos) {
      for (const g of (a.generos || "").split(",")) {
        const g2 = g.trim();
        if (g2) conteo.set(g2, (conteo.get(g2) || 0) + 1);
      }
    }
    return [...conteo.entries()]
      .map(([nombre, total]) => ({ nombre, total }))
      .sort((a, b) => b.total - a.total);
  } catch {
    return [];
  }
}

/** Registra episodios recientes (job cron cada 10 min). */
export async function registrarEpisodios(
  episodios: { titulo: string; slug: string; portada?: string; numero: number; fuente: string; idioma: Idioma }[]
): Promise<void> {
  try {
    for (const e of episodios) {
      await db.episodioReciente.upsert({
        where: {
          slug_numero_fuente: { slug: e.slug, numero: e.numero, fuente: e.fuente },
        },
        create: {
          titulo: e.titulo,
          slug: e.slug,
          portada: e.portada || null,
          numero: e.numero,
          fuente: e.fuente,
          idioma: e.idioma,
        },
        update: { registrado: new Date(), portada: e.portada || null },
      });
    }
    // Poda: conserva solo las últimas 300 filas
    await db.$executeRawUnsafe(
      "DELETE FROM EpisodioReciente WHERE id NOT IN (SELECT id FROM EpisodioReciente ORDER BY registrado DESC LIMIT 300)"
    );
  } catch {
    /* silencioso */
  }
}

/** Índice → tarjeta para respuesta de API. */
export function entradaATarjeta(e: EntradaIndice): AnimeCard {
  return {
    titulo: e.titulo,
    slug: e.slug,
    portada: e.portada || "",
    sinopsis: e.sinopsis || undefined,
    generos: e.generos,
    estado: e.estado || undefined,
    totalEpisodios: e.totalEpisodios,
    idioma: mejorIdioma(e.fuentes),
    tipo: e.tipo,
    fuentes: e.fuentes,
    anilistId: e.anilistId ?? undefined,
  };
}

/** Merge de un detalle scrapeado con el índice (por si hay más fuentes). */
export async function enriquecerConIndice(detalle: AnimeDetalle): Promise<AnimeDetalle> {
  const entrada = await leerIndice(slugDeduplicado(detalle.titulo));
  if (!entrada) return detalle;
  const existentes = new Set(detalle.fuentes.map((f) => `${f.fuente}:${f.slugLocal}`));
  const extra = entrada.fuentes.filter((f) => !existentes.has(`${f.fuente}:${f.slugLocal}`));
  return {
    ...detalle,
    generos: detalle.generos.length ? detalle.generos : entrada.generos,
    sinopsis: detalle.sinopsis || entrada.sinopsis || undefined,
    fuentes: [...detalle.fuentes, ...extra],
  };
}
