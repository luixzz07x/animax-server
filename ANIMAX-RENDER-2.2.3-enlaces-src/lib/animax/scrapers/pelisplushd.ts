// ─────────────────────────────────────────────────────────────
// ANIMAX · PelisPlusHD (pelisplushd.to) — PELÍCULAS, SERIES y
// ANIME en español latino. Rellena el hueco de Cuevana/123Pelis
// que usa Seekee, PERO accesible desde cualquier servidor (sin
// Cloudflare agresivo).
//
// Estructura verificada a mano (2026-11-20):
//  · Buscar:    /search?s={q}
//               Tarjetas: a.Posters-link[href="/{tipo}/{slug}"]
//               data-title="VER {titulo} Online Gratis HD"
//               img.Posters-img con /poster/{slug}-thumb.jpg
//  · Ficha:     /{tipo}/{slug}  (tipo: pelicula|serie|anime|dorama)
//               Título h1.m-b-5, sinopsis meta[name=description],
//               portada /poster/{slug}-thumb.jpg, géneros /genero/
//  · Episodios: /{tipo}/{slug}/temporada/{t}/capitulo/{n}
//  · Servidores: #link_url span[lid][url] (upstream, uqload,
//               pelistop…) + iframes (streamsb) en películas.
//
// slugLocal con tipo embebido SIN "~" ni "/": "{tipo}--{slug}"
// (el separador global es "~" y las rutas API usan un solo
// segmento → "pelicula--one-piece-film-red").
// ─────────────────────────────────────────────────────────────
import { obtenerHttp, absoluta } from "../http";
import { cargar, clasificar, coincideConsulta, nombreServidor } from "./motor";
import type {
  AnimeCard,
  AnimeDetalle,
  EpisodioItem,
  Idioma,
  Scraper,
  ServidorVideo,
} from "../types";

const ID = "pelisplushd";
const NOMBRE = "PelisPlus";
const BASE = "https://pelisplushd.la";
const TIMEOUT = 7000;

/** "{tipo}--{slug}" → ["pelicula", "one-piece-film-red"] */
function desarmar(slugLocal: string): { tipo: string; slug: string } {
  const i = slugLocal.indexOf("--");
  if (i === -1) return { tipo: "anime", slug: slugLocal };
  return { tipo: slugLocal.slice(0, i), slug: slugLocal.slice(i + 2) };
}

function armar(tipo: string, slug: string): string {
  return `${tipo}--${slug}`;
}

/** Limpia "VER X Online Gratis HD" → "X" */
function limpiarTitulo(bruto: string): string {
  return bruto
    .replace(/^ver\s+/i, "")
    .replace(/\s+online\s+gratis.*$/i, "")
    .replace(/\s*\(\d{4}\)\s*$/, "")
    .trim();
}

/** "Anime One Piece:Riqueza…" → "Riqueza…" (quita el prefijo del meta) */
function limpiarSinopsis(bruto: string): string {
  return bruto
    .replace(/^(?:anime|pelicula|película|serie|dorama)\s+[^:]{0,90}:\s*/i, "")
    .trim();
}

function idiomaDe(tipo: string, titulo?: string, slug?: string): Idioma {
  // Marcadores explícitos de la ficha (algunos traen "-sub" o "latino")
  const texto = `${titulo ?? ""} ${slug ?? ""}`.toLowerCase();
  if (/\bsub(?:titulad[oa]s?)?\b/.test(texto)) return "sub";
  // FIX 2026-12: PelisPlus dobla su catálogo al latino, ANIME INCLUIDO
  // (antes: tipo "anime" → "sub" y Dragon Ball / One Piece / Naruto
  // aparecían como Sub en la app pese a tener doblaje latino).
  return "latino";
}

/* ── BUSCAR ─────────────────────────────────────────────────── */
async function buscar(q: string): Promise<AnimeCard[]> {
  const html = await obtenerHttp(`${BASE}/search?s=${encodeURIComponent(q)}`, {
    timeoutMs: TIMEOUT,
  });
  const $ = cargar(html ?? "");
  if (!$) return [];
  const salida: AnimeCard[] = [];
  const vistos = new Set<string>();
  const titulosVistos = new Set<string>();

  $("a.Posters-link").each((_, el) => {
    const a = $(el);
    const href = a.attr("href") || "";
    const m = href.match(/^\/(pelicula|serie|anime|dorama)\/([a-z0-9-]+)\/?$/i);
    if (!m) return;
    const tipo = m[1].toLowerCase();
    const slug = m[2];
    const slugLocal = armar(tipo, slug);
    if (vistos.has(slugLocal)) return;

    // Título: data-title="VER … Online Gratis HD" → limpio
    const titulo = limpiarTitulo(a.attr("data-title") || a.find("img").attr("alt") || slug.replace(/-/g, " "));
    // Coincidencia real con la consulta (sin separadores: "Rent-A-Girlfriend"
    // casa con "rent a girlfriend")
    if (!coincideConsulta(titulo, q)) return;
    // Dedupe adicional por título normalizado (el sitio repone re-subidas
    // tipo "one-piece-film-red-2" con el MISMO título visible)
    const claveTitulo = titulo.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "");
    if (titulosVistos.has(claveTitulo)) return;
    titulosVistos.add(claveTitulo);

    // Portada: src / data-srcset (primer URL) / srcset
    const img = a.find("img").first();
    const srcset =
      img.attr("data-srcset") || img.attr("srcset") || "";
    const primera = srcset.split(",")[0]?.trim().split(/\s+/)[0] || "";
    const portada = absoluta(img.attr("src") || primera || `/poster/${slug}-thumb.jpg`, BASE);

    vistos.add(slugLocal);
    salida.push({
      titulo,
      slug: `${ID}~${slugLocal}`,
      portada,
      generos: [],
      idioma: idiomaDe(tipo, titulo, slug),
      tipo: tipo === "pelicula" ? "pelicula" : undefined,
      fuentes: [
        {
          fuente: ID,
          nombre: NOMBRE,
          slugLocal,
          url: `${BASE}/${tipo}/${slug}`,
          idioma: idiomaDe(tipo, titulo, slug),
        },
      ],
    });
  });
  return salida.slice(0, 14);
}

/* ── FICHA ──────────────────────────────────────────────────── */
async function obtenerAnime(slugLocal: string): Promise<AnimeDetalle | null> {
  const { tipo, slug } = desarmar(slugLocal);
  if (!slug) return null;
  const url = `${BASE}/${tipo}/${slug}`;
  const html = await obtenerHttp(url, { timeoutMs: TIMEOUT });
  const $ = cargar(html ?? "");
  if (!$) return null;

  const titulo =
    limpiarTitulo($("h1.m-b-5").first().text().trim() || $("h1").first().text().trim() || slug.replace(/-/g, " "));
  if (!titulo) return null;

  const sinopsisBruta =
    $('meta[name="description"]').attr("content") ||
    $('meta[property="og:description"]').attr("content") ||
    "";
  const sinopsis = limpiarSinopsis(sinopsisBruta) || undefined;

  const portada = absoluta($(`img[src*="/poster/"]`).first().attr("src") || `/poster/${slug}-thumb.jpg`, BASE);

  const generos: string[] = [];
  $('a[href*="/genero/"]').each((_, el) => {
    const g = $(el).text().trim();
    if (g && g.length > 1 && g.length < 28 && !/\d{4}/.test(g)) generos.push(g);
  });

  // Episodios: /{tipo}/{slug}/temporada/{t}/capitulo/{n}
  // v7 · mapa con temporada por episodio (packs multi-temporada)
  const episodios = new Map<number, number>(); // capitulo → temporada mínima
  for (const m of (html ?? "").matchAll(
    /href="\/(?:pelicula|serie|anime|dorama)\/[a-z0-9-]+\/temporada\/(\d+)\/capitulo\/(\d{1,4})\/?"/gi
  )) {
    const t = parseInt(m[1]);
    const n = parseInt(m[2]);
    if (n < 1 || n > 5000) continue;
    const previa = episodios.get(n);
    if (previa === undefined || t < previa) episodios.set(n, t);
  }
  const eps: EpisodioItem[] = [...episodios.keys()].sort((a, b) => a - b).map((numero) => ({ numero, temporada: episodios.get(numero) }));

  return {
    titulo,
    slug: `${ID}~${slugLocal}`,
    portada,
    sinopsis,
    generos: [...new Set(generos)].slice(0, 12),
    estado: undefined,
    // Una película se reproduce como "episodio 1" (ella misma)
    totalEpisodios: tipo === "pelicula" ? Math.max(1, eps.length) : eps.length,
    idioma: idiomaDe(tipo, titulo, slug),
    tipo: tipo === "pelicula" ? "pelicula" : undefined,
    fuentes: [{ fuente: ID, nombre: NOMBRE, slugLocal, url, idioma: idiomaDe(tipo, titulo, slug) }],
    episodios: tipo === "pelicula" && eps.length === 0 ? [{ numero: 1 }] : eps,
  };
}

/* ── SERVIDORES ─────────────────────────────────────────────── */
/** Extrae #link_url span[url] + iframes reales de una página ya descargada. */
function extraerServidoresPagina(html: string | null, urlPagina: string, tipo: string, slug?: string): ServidorVideo[] {
  if (!html) return [];
  const salida: ServidorVideo[] = [];
  const vistos = new Set<string>();
  const push = (url: string) => {
    if (!/^https?:\/\//.test(url) || vistos.has(url)) return;
    // Ruido: captchas, player genérico vacío, el propio sitio
    if (/recaptcha|google\.com\/recaptcha|\/static\/|pelisplushd\.to\//i.test(url)) return;
    vistos.add(url);
    salida.push({
      servidor: nombreServidor("", url),
      url,
      tipo: clasificar(url),
      idioma: idiomaDe(tipo, "", slug) === "sub" ? "sub" : "latino",
      fuente: ID,
      resuelto: false,
    });
  };
  // 1) #link_url span[lid][url] (patrón exclusivo de PelisPlus)
  for (const m of html.matchAll(/<span[^>]*lid="\d+"[^>]*url="(https?:\/\/[^"]+)"/gi)) push(m[1]);
  for (const m of html.matchAll(/url="(https?:\/\/[^"]+)"[^>]*lid="\d+"/gi)) push(m[1]);
  // 2) embeds conocidos en variables JS (streamwish.to/e/…, upstream,
  //    uqload… — las películas los cargan así, sin iframe visible)
  for (const m of html.matchAll(
    /https?:\/\/[a-z0-9][a-z0-9.-]*\.(?:to|com|net|cc|io|xyz|club|vip|wtf|play|stream|live|online|me)\/(?:embed-[a-z0-9]+[a-z0-9.-]*|e\/[a-z0-9]+)\b/gi
  )) {
    push(m[0].replace(/\\"/g, ""));
  }
  // 3) iframes con reproductor real
  const $ = cargar(html);
  if ($) {
    $("iframe[src]").each((_, el) => {
      const src = $(el).attr("src") || "";
      if (/^https?:\/\//.test(src) && !/^\s*$/.test(src)) push(src);
    });
  }
  void urlPagina;
  return salida;
}

async function obtenerServidores(
  slugLocal: string,
  episodio: number,
  opts?: { temporada?: number }
): Promise<ServidorVideo[]> {
  const { tipo, slug } = desarmar(slugLocal);
  if (!slug) return [];

  // Película: los servidores viven en la MISMA ficha
  if (tipo === "pelicula") {
    const html = await obtenerHttp(`${BASE}/${tipo}/${slug}`, { timeoutMs: TIMEOUT });
    return extraerServidoresPagina(html, `${BASE}/${tipo}/${slug}`, tipo, slug);
  }

  // ══ v7 · TEMPORADA EXPLÍCITA (fix «S5E1 → S1E1») ════════════
  // Ficha de temporada concreta ("… 5th Season"): se abre DIRECTO la
  // página de esa temporada. Antes el mapeo cogía la temporada MÍNIMA
  // (Rent a Girlfriend T5E1 servía SIEMPRE la T1E1).
  if (opts?.temporada && opts.temporada > 0) {
    const urlT = `${BASE}/${tipo}/${slug}/temporada/${opts.temporada}/capitulo/${episodio}`;
    const htmlT = await obtenerHttp(urlT, { timeoutMs: TIMEOUT, referer: `${BASE}/${tipo}/${slug}` });
    const servidores = extraerServidoresPagina(htmlT, urlT, tipo, slug);
    // Guarda anti-redirección-fantasma: si el <h1> dice otra temporada,
    // el sitio redirigió y el contenido NO es el pedido → 0 servidores.
    if (servidores.length > 0 && htmlT) {
      const h1 = htmlT.match(/<h1[^>]*>([^<]{0,120})</)?.[1] ?? "";
      const mT = h1.match(/temporada\s*(\d{1,2})/i);
      if (mT && parseInt(mT[1], 10) !== opts.temporada) return [];
    }
    return servidores;
  }

  // Serie/anime genérica: resolver la temporada del episodio pedido
  // (comportamiento clásico — fichas sin temporada concreta)
  const detalleHtml = await obtenerHttp(`${BASE}/${tipo}/${slug}`, { timeoutMs: TIMEOUT });
  let temporada = 1;
  if (detalleHtml) {
    let mejor: number | undefined;
    for (const m of detalleHtml.matchAll(
      /href="\/(?:pelicula|serie|anime|dorama)\/[a-z0-9-]+\/temporada\/(\d+)\/capitulo\/(\d{1,4})\/?"/gi
    )) {
      const t = parseInt(m[1]);
      const n = parseInt(m[2]);
      if (n === episodio && (mejor === undefined || t < mejor)) mejor = t;
    }
    if (mejor !== undefined) temporada = mejor;
  }
  const urlEp = `${BASE}/${tipo}/${slug}/temporada/${temporada}/capitulo/${episodio}`;
  const html = await obtenerHttp(urlEp, { timeoutMs: TIMEOUT, referer: `${BASE}/${tipo}/${slug}` });
  return extraerServidoresPagina(html, urlEp, tipo, slug);
}

/* ── ÚLTIMOS (los estrenos no alimentan el feed de episodios) ── */
async function obtenerUltimos(): Promise<never[]> {
  return [];
}

const scraper: Scraper = {
  id: ID,
  nombre: NOMBRE,
  baseUrl: BASE,
  idioma: "latino",
  soportaTemporada: true, // v7: elige la temporada pedida por URL
  buscar,
  obtenerUltimos,
  obtenerAnime,
  obtenerServidores,
};

export default scraper;
