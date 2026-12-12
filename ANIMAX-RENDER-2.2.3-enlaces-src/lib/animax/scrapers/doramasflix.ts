// ANIMAX · Doramasflix (doramasflix.co) — FASE "BUSCA Y ENCUENTRA TODO".
// Fuente verificada el 2026-11-18 con curl desde el sandbox:
//  · Home y fichas responden 200 SIN Cloudflare (solo su API interna la tiene).
//  · /doramas/{slug} → ficha con 16 episodios linkeados como /capitulos/{slug}-{T}x{E}
//  · /peliculas/{slug} → ficha de película
//  · /capitulos/{slug}-1x1 → página del episodio (los iframes los monta su app
//    Next: la extracción de servers se hace con extraerServidoresGenericos).
//  · Catálogo: /doramas y /peliculas (24 tarjetas por página en el HTML) — la
//    búsqueda por texto vive detrás de CF, así que aquí se busca por SLUG
//    directo (slugDeTitulo), como el fallback por slug del registro anime.
// Tipos cubiertos: doramas, minidramas (series cortas), películas y series.
import { obtenerHttp, normalizarTitulo } from "../http";
import { cargar, detectarTipo, extraerServidoresGenericos, nombreServidor } from "./motor";
import type { AnimeCard, AnimeDetalle, EpisodioItem, Scraper, ServidorVideo } from "../types";

const ID = "doramasflix";
const NOMBRE = "Doramasflix";
const BASE = "https://doramasflix.co";
const TIMEOUT = 9000;

function slugDeTitulo(titulo: string): string {
  return normalizarTitulo(titulo).replace(/\s+/g, "-");
}

/** Busca el dorama/película por slug directo en los 3 tipos de ficha. */
async function buscar(q: string): Promise<AnimeCard[]> {
  const slug = slugDeTitulo(q);
  if (!slug || slug.length < 3) return [];
  const candidatos: { ruta: string; tipo: string }[] = [
    { ruta: `/doramas/${slug}`, tipo: "dorama" },
    { ruta: `/peliculas/${slug}`, tipo: "pelicula" },
    { ruta: `/series/${slug}`, tipo: "serie" },
  ];
  const tarjetas: AnimeCard[] = [];
  // La ficha existe si trae <title> con "Ver … online" y links de capítulos
  for (const c of candidatos) {
    const html = await obtenerHttp(`${BASE}${c.ruta}`, {
      timeoutMs: TIMEOUT,
      referer: BASE,
      reintentos: 0,
    });
    // la SPA de "no encontrada" responde 200 SIN <title>Ver…>: se rechaza.
    // Fichas válidas: /capitulos/ (doramas/series) o título extraíble
    // (películas: no listan episodios pero traen "Ver película X online").
    if (!html || !/<title>Ver (?:dorama|película|serie)/i.test(html)) continue;
    const titulo = extraerTitulo(html);
    if (!titulo) continue;
    const eps = extraerEpisodiosDeHtml(html);
    tarjetas.push({
      titulo,
      slug: `${ID}~${slug}|${c.tipo}`,
      portada: extraerPortada(html),
      generos: [],
      idioma: "sub",
      tipo: c.tipo,
      totalEpisodios: eps.length,
      fuentes: [{ fuente: ID, nombre: NOMBRE, slugLocal: `${slug}|${c.tipo}`, url: `${BASE}${c.ruta}`, idioma: "sub" }],
    });
    if (tarjetas.length >= 3) break;
  }
  return tarjetas;
}

function extraerTitulo(html: string): string | undefined {
  const m = html.match(/<title>Ver (?:dorama|película|serie) ([^|<]+?) online/i);
  return m ? m[1].trim() : undefined;
}

function extraerPortada(html: string): string {
  const m =
    html.match(/<meta property="og:image" content="([^"]+)"/) ||
    html.match(/https:\/\/image\.tmdb\.org\/t\/p\/[^"\\]+\.jpg/);
  return m ? m[1] || m[0] : "";
}

/** Episodios de la ficha: /capitulos/{slug}-1x5 → nº 5 (con temporada 1). */
function extraerEpisodiosDeHtml(html: string): EpisodioItem[] {
  const vistos = new Set<number>();
  for (const m of html.matchAll(/\/capitulos\/[a-z0-9\-]+-(\d+)x(\d+)/g)) {
    const n = parseInt(m[2], 10);
    if (n > 0) vistos.add(n);
  }
  return [...vistos].sort((a, b) => a - b).map((numero) => ({ numero }));
}

async function obtenerAnime(slugLocal: string): Promise<AnimeDetalle | null> {
  // slugLocal llega como "{slug}|{tipo}" (o "{slug}" a secas → dorama)
  const [slug, tipoRaw] = slugLocal.split("|");
  const tipo = tipoRaw || "dorama";
  const ruta = tipo === "pelicula" ? `/peliculas/${slug}` : tipo === "serie" ? `/series/${slug}` : `/doramas/${slug}`;
  const html = await obtenerHttp(`${BASE}${ruta}`, { timeoutMs: TIMEOUT, referer: BASE });
  if (!html || html.length < 5000) return null;
  const titulo = extraerTitulo(html);
  if (!titulo) return null;
  const episodios = extraerEpisodiosDeHtml(html);
  const sinopsis = html.match(/<meta name="description" content="([^"]{20,300})"/)?.[1];
  const generos: string[] = [];
  const $ = cargar(html);
  if ($) {
    $("a[href^='/generos/'], a[href^='/genero/']").each((_, el) => {
      const g = $(el).text().trim();
      if (g && g.length < 24 && !generos.includes(g)) generos.push(g);
    });
  }
  const estadoMatch = html.match(/"status":\s*"(emision|finished|pausa)"/);
  const estado =
    estadoMatch?.[1] === "finished" ? "Finalizado" : estadoMatch?.[1] === "emision" ? "En emisión" : undefined;
  return {
    titulo,
    slug: `${ID}~${slugLocal}`,
    portada: extraerPortada(html),
    sinopsis,
    generos: generos.slice(0, 8),
    estado,
    totalEpisodios: episodios.length || (tipo === "pelicula" ? 1 : 0),
    idioma: "sub",
    tipo,
    fuentes: [{ fuente: ID, nombre: NOMBRE, slugLocal, url: `${BASE}${ruta}`, idioma: "sub" }],
    episodios,
  };
}

async function obtenerServidores(slugLocal: string, episodio: number): Promise<ServidorVideo[]> {
  const [slug, tipoRaw] = slugLocal.split("|");
  const tipo = tipoRaw || "dorama";
  let urlEp: string;
  if (tipo === "pelicula") {
    urlEp = `${BASE}/ver/${slug}`;
  } else {
    // Temporada 1 por defecto (los doramas de la fuente usan 1x{E})
    urlEp = `${BASE}/capitulos/${slug}-1x${episodio}`;
  }
  const html = await obtenerHttp(urlEp, { timeoutMs: TIMEOUT, referer: `${BASE}/${tipo === "pelicula" ? "peliculas" : tipo === "serie" ? "series" : "doramas"}/${slug}` });
  if (!html) return [];
  const servers = extraerServidoresGenericos(html, BASE);
  for (const s of servers) {
    s.fuente = ID;
    if (!s.servidor) s.servidor = nombreServidor("", s.url);
  }
  return servers;
}

const scraper: Scraper = {
  id: ID,
  nombre: NOMBRE,
  baseUrl: BASE,
  idioma: "sub",
  buscar,
  obtenerUltimos: async () => {
    // Últimos del home: fichas en el carrusel principal
    const html = await obtenerHttp(BASE, { timeoutMs: TIMEOUT });
    if (!html) return [];
    const $ = cargar(html);
    const salida: import("../types").EpisodioFeed[] = [];
    if ($) {
      $("a[href^='/doramas/']").each((_, el) => {
        const href = $(el).attr("href") || "";
        const m = href.match(/^\/doramas\/([a-z0-9\-]+)$/);
        if (!m) return;
        const t = $(el).text().trim();
        if (!t || t.length < 3) return;
        salida.push({
          titulo: t,
          slug: `${ID}~${m[1]}|dorama`,
          portada: extraerPortada(html.slice(Math.max(0, html.indexOf(href) - 2000), html.indexOf(href) + 2000)),
          numero: 1,
          idioma: "sub",
          tipo: "dorama",
          fuente: ID,
          nombreFuente: NOMBRE,
        });
      });
    }
    return salida.slice(0, 20);
  },
  obtenerAnime,
  obtenerServidores,
};

export default scraper;
