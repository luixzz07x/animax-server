// ─────────────────────────────────────────────────────────────
// ANIMAX · Motor genérico familia DOOPLAY + POOL de candidatos.
//
// Este es el corazón de la "librería de URLs" al estilo Seekee:
// un SOLO motor que entiende la estructura Dooplay (la usan
// pelisplushd.to/.la, pelisplus.*, pelisfree, pelispop, …decenas
// de clones hispanos) y un POOL de dominios candidatos.
//
// Cómo funciona el pool (mirrors del modelo Seekee):
//  · Los dominios del pool arrancan en ESPERA (reanimar:true en
//    fuentes.json): el health-check los sondea cada ciclo.
//  · En cuanto un dominio responde con la firma Dooplay
//    ("Posters-link"), se activa EN CALIENTE y entra a la
//    búsqueda paralela — sin reiniciar nada.
//  · Si un dominio muere (rotación constante en este ecosistema,
//    v. cuevana.nu confiscado por ACE), deja de responder y el
//    health-check lo pasa a "caida"; el resto del pool sigue.
//
// Estructura Dooplay verificada a mano en pelisplushd (2026-11):
//  · Buscar:    /search?s={q} → a.Posters-link[href="/{tipo}/{slug}"]
//               data-title="VER {titulo} Online Gratis HD"
//  · Ficha:     /{tipo}/{slug} (tipo: pelicula|serie|anime|dorama)
//  · Episodios: /{tipo}/{slug}/temporada/{t}/capitulo/{n}
//  · Servidores: div#link_url span[lid][url] + embeds + iframes
// ─────────────────────────────────────────────────────────────
import { obtenerHttp, absoluta } from "../http";
import { cargar, clasificar, nombreServidor, coincideConsulta } from "./motor";
import type {
  AnimeCard,
  AnimeDetalle,
  EpisodioItem,
  Idioma,
  OptsServidores,
  Scraper,
  ServidorVideo,
} from "../types";

export interface DooplayCfg {
  id: string;
  nombre: string;
  baseUrl: string;
  /** Idioma por defecto (los Dooplay hispanos suelen ser latino). */
  idioma?: Idioma;
  /** Ruta de búsqueda (por defecto /search?s=). Algunos usan ?s=. */
  rutaBuscar?: (q: string) => string;
  /** Prefijos de tipo de contenido que maneja el sitio. */
  tipos?: string[];
}

const TIPOS_DEFECTO = ["pelicula", "serie", "anime", "dorama"];

/** "{tipo}--{slug}" → { tipo, slug } */
function desarmar(slugLocal: string): { tipo: string; slug: string } {
  const i = slugLocal.indexOf("--");
  if (i === -1) return { tipo: "anime", slug: slugLocal };
  return { tipo: slugLocal.slice(0, i), slug: slugLocal.slice(i + 2) };
}

function limpiarTitulo(bruto: string): string {
  return bruto
    .replace(/^ver\s+/i, "")
    .replace(/\s+online\s+gratis.*$/i, "")
    .replace(/\s*\(\d{4}\)\s*$/, "")
    .trim();
}

function idiomaDeTipo(tipo: string, base: Idioma, titulo?: string, slug?: string): Idioma {
  // Marcadores explícitos del contenido: si la ficha dice "sub" o
  // "latino/doblado" en el título o slug, se respeta SIEMPRE.
  const texto = `${titulo ?? ""} ${slug ?? ""}`.toLowerCase();
  if (/\bsub(?:titulad[oa]s?)?\b/.test(texto)) return "sub";
  if (/\b(latino|doblado|doblaje|castellano|espa[nñ]ol)\b/.test(texto)) return "latino";
  // FIX 2026-12: los sitios Dooplay hispanos doblan su catálogo al
  // latino, ANIME INCLUIDO. Antes se forzaba tipo="anime" → "sub"
  // y animes con doblaje latino (Dragon Ball, One Piece, Naruto…)
  // aparecían como Sub en la app aunque estuvieran doblados.
  return base;
}

/** Fabrica un scraper Dooplay completo para cualquier dominio del pool. */
export function fabricarDooplay(cfg: DooplayCfg): Scraper {
  const ID = cfg.id;
  const NOMBRE = cfg.nombre;
  const BASE = cfg.baseUrl.replace(/\/$/, "");
  const TIPOS = cfg.tipos || TIPOS_DEFECTO;
  const IDIOMA: Idioma = cfg.idioma || "latino";
  const TIMEOUT = 6000;
  const reTipos = TIPOS.join("|");

  async function buscar(q: string): Promise<AnimeCard[]> {
    const url = cfg.rutaBuscar
      ? cfg.rutaBuscar(q)
      : `${BASE}/search?s=${encodeURIComponent(q)}`;
    const html = await obtenerHttp(url, { timeoutMs: TIMEOUT });
    const $ = cargar(html ?? "");
    if (!$) return [];
    const salida: AnimeCard[] = [];
    const vistos = new Set<string>();

    // Tarjetas Dooplay: a.Posters-link (con data-title) — y fallback
    // genérico: cualquier a[href^="/{tipo}/"] con imagen dentro.
    const selTarjeta = `a.Posters-link, a[class*=Posters], a[href^="/pelicula/"], a[href^="/serie/"], a[href^="/anime/"], a[href^="/dorama/"]`;
    $(selTarjeta).each((_, el) => {
      const a = $(el);
      const href = a.attr("href") || "";
      const m = href.match(new RegExp(`^/(${reTipos})/([a-z0-9-]+)/?$`, "i"));
      if (!m) return;
      const tipo = m[1].toLowerCase();
      const slug = m[2];
      const slugLocal = `${tipo}--${slug}`;
      if (vistos.has(slugLocal)) return;

      const titulo = limpiarTitulo(
        a.attr("data-title") ||
          a.attr("title") ||
          a.find("img").attr("alt") ||
          a.find("h2, h3, .title").first().text() ||
          slug.replace(/-/g, " ")
      );
      if (!titulo) return;
      // Coincidencia real con la consulta (sin separadores)
      if (q && !coincideConsulta(titulo, q)) return;
      vistos.add(slugLocal);

      const img = a.find("img").first();
      const srcset = img.attr("data-srcset") || img.attr("srcset") || "";
      const primera = srcset.split(",")[0]?.trim().split(/\s+/)[0] || "";
      const portada = absoluta(
        img.attr("src") || img.attr("data-src") || primera || "",
        BASE
      );

      salida.push({
        titulo,
        slug: `${ID}~${slugLocal}`,
        portada,
        generos: [],
        idioma: idiomaDeTipo(tipo, IDIOMA, titulo, slug),
        tipo: tipo === "pelicula" ? "pelicula" : undefined,
        fuentes: [
          {
            fuente: ID,
            nombre: NOMBRE,
            slugLocal,
            url: `${BASE}/${tipo}/${slug}`,
            idioma: idiomaDeTipo(tipo, IDIOMA, titulo, slug),
          },
        ],
      });
    });
    return salida.slice(0, 14);
  }

  async function obtenerAnime(slugLocal: string): Promise<AnimeDetalle | null> {
    const { tipo, slug } = desarmar(slugLocal);
    if (!slug) return null;
    const url = `${BASE}/${tipo}/${slug}`;
    const html = await obtenerHttp(url, { timeoutMs: 7000 });
    const $ = cargar(html ?? "");
    if (!$) return null;

    const titulo =
      limpiarTitulo($("h1").first().text().trim() || slug.replace(/-/g, " "));
    if (!titulo) return null;

    const sinopsis =
      limpiarTitulo(
        $('meta[name="description"]').attr("content") ||
          $('meta[property="og:description"]').attr("content") ||
          ""
      ) || undefined;

    const portada = absoluta(
      $(`img[src*="/poster/"]`).first().attr("src") ||
        $("article img, .poster img, img").first().attr("src") ||
        $('meta[property="og:image"]').attr("content") ||
        "",
      BASE
    );

    const generos: string[] = [];
    $('a[href*="/genero/"]').each((_, el) => {
      const g = $(el).text().trim();
      if (g && g.length > 1 && g.length < 28 && !/\d{4}/.test(g)) generos.push(g);
    });

    // Episodios: /{tipo}/{slug}/temporada/{t}/capitulo/{n}
    // v7 · MAPA COMPLETO por temporada: además del número, cada episodio
    // recuerda A QUÉ temporada pertenece (clave para que la ficha y el
    // reproductor sepan que un pack "rent-a-girlfriend" tiene T1..T5).
    const episodios = new Map<number, number>(); // capitulo → temporada mínima
    for (const m of (html ?? "").matchAll(
      new RegExp(
        `href="/(?:${reTipos})/[a-z0-9-]+/temporada/(\\d+)/capitulo/(\\d{1,4})/?"`,
        "gi"
      )
    )) {
      const t = parseInt(m[1]);
      const n = parseInt(m[2]);
      if (n < 1 || n > 5000) continue;
      const previa = episodios.get(n);
      if (previa === undefined || t < previa) episodios.set(n, t);
    }
    const eps: EpisodioItem[] = [...episodios.keys()]
      .sort((a, b) => a - b)
      .map((numero) => ({ numero, temporada: episodios.get(numero) }));

    return {
      titulo,
      slug: `${ID}~${slugLocal}`,
      portada,
      sinopsis,
      generos: [...new Set(generos)].slice(0, 12),
      estado: undefined,
      totalEpisodios: tipo === "pelicula" ? Math.max(1, eps.length) : eps.length,
      idioma: idiomaDeTipo(tipo, IDIOMA, titulo, slug),
      tipo: tipo === "pelicula" ? "pelicula" : undefined,
      fuentes: [{ fuente: ID, nombre: NOMBRE, slugLocal, url, idioma: idiomaDeTipo(tipo, IDIOMA, titulo, slug) }],
      episodios: tipo === "pelicula" && eps.length === 0 ? [{ numero: 1 }] : eps,
    };
  }

  /** Extrae #link_url span[url] + embeds + iframes (patrón Dooplay). */
  function extraerServidoresPagina(html: string | null, tipo: string, slug?: string): ServidorVideo[] {
    if (!html) return [];
    const salida: ServidorVideo[] = [];
    const vistos = new Set<string>();
    const push = (url: string) => {
      if (!/^https?:\/\//.test(url) || vistos.has(url)) return;
      // Ruido: captchas, assets propios, y el video FALSO netfl1xx
      // (placeholder de GitHub que usan los clones peliscueva).
      if (
        /recaptcha|google\.com\/recaptcha|netfl1xx|bandriseman|\/static\//i.test(url) ||
        new URL(url).hostname.replace(/^www\./, "") === new URL(BASE).hostname.replace(/^www\./, "")
      )
        return;
      vistos.add(url);
      salida.push({
        servidor: nombreServidor("", url),
        url,
        tipo: clasificar(url),
        idioma: idiomaDeTipo(tipo, IDIOMA, "", slug) === "latino" ? "latino" : "sub",
        fuente: ID,
        resuelto: false,
      });
    };
    // 1) #link_url span[lid][url] (firma exclusiva Dooplay)
    for (const m of html.matchAll(/<span[^>]*lid="\d+"[^>]*url="(https?:\/\/[^"]+)"/gi)) push(m[1]);
    for (const m of html.matchAll(/url="(https?:\/\/[^"]+)"[^>]*lid="\d+"/gi)) push(m[1]);
    // 2) embeds conocidos en variables JS
    for (const m of html.matchAll(
      /https?:\/\/[a-z0-9][a-z0-9.-]*\.(?:to|com|net|cc|io|xyz|club|vip|wtf|play|stream|live|online|me)\/(?:embed-[a-z0-9]+[a-z0-9.-]*|e\/[a-z0-9]+)\b/gi
    ))
      push(m[0].replace(/\\"/g, ""));
    // 3) iframes reales
    const $ = cargar(html);
    if ($) {
      $("iframe[src]").each((_, el) => {
        const src = $(el).attr("src") || "";
        if (/^https?:\/\//.test(src)) push(src);
      });
    }
    return salida;
  }

  async function obtenerServidores(
    slugLocal: string,
    episodio: number,
    opts?: OptsServidores
  ): Promise<ServidorVideo[]> {
    const { tipo, slug } = desarmar(slugLocal);
    if (!slug) return [];

    // Película: servidores en la MISMA ficha
    if (tipo === "pelicula") {
      const html = await obtenerHttp(`${BASE}/${tipo}/${slug}`, { timeoutMs: TIMEOUT });
      return extraerServidoresPagina(html, tipo, slug);
    }

    // ══ v7 · TEMPORADA EXPLÍCITA (fix «S5E1 → S1E1») ════════════
    // Si el pedido llega con temporada (ficha "… 5th Season"), se abre
    // DIRECTAMENTE la página de ESA temporada — jamás la primera.
    // Antes: el mapeo cogía la temporada MÍNIMA que tuviera el número
    // pedido y Rent a Girlfriend T5E1 servía SIEMPRE la T1E1.
    if (opts?.temporada && opts.temporada > 0) {
      const urlT = `${BASE}/${tipo}/${slug}/temporada/${opts.temporada}/capitulo/${episodio}`;
      const htmlT = await obtenerHttp(urlT, {
        timeoutMs: TIMEOUT,
        referer: `${BASE}/${tipo}/${slug}`,
      });
      const servidores = extraerServidoresPagina(htmlT, tipo, slug);
      // Guarda anti-redirección-fantasma: algunos clones redirigen a la
      // última temporada si la pedida no existe — si el <h1> dice otra
      // temporada distinta, el contenido NO es el pedido → 0 servidores.
      if (servidores.length > 0 && htmlT) {
        const h1 = htmlT.match(/<h1[^>]*>([^<]{0,120})</)?.[1] ?? "";
        const mT = h1.match(/temporada\s*(\d{1,2})/i);
        if (mT && parseInt(mT[1], 10) !== opts.temporada) return [];
      }
      return servidores;
    }

    // Serie/anime SIN temporada explícita: resolver la temporada del
    // episodio pedido (comportamiento clásico para fichas genéricas).
    const detalleHtml = await obtenerHttp(`${BASE}/${tipo}/${slug}`, { timeoutMs: TIMEOUT });
    let temporada = 1;
    if (detalleHtml) {
      let mejor: number | undefined;
      for (const m of detalleHtml.matchAll(
        new RegExp(
          `href="/(?:${reTipos})/[a-z0-9-]+/temporada/(\\d+)/capitulo/(\\d{1,4})/?"`,
          "gi"
        )
      )) {
        const t = parseInt(m[1]);
        const n = parseInt(m[2]);
        if (n === episodio && (mejor === undefined || t < mejor)) mejor = t;
      }
      if (mejor !== undefined) temporada = mejor;
    }
    const urlEp = `${BASE}/${tipo}/${slug}/temporada/${temporada}/capitulo/${episodio}`;
    const html = await obtenerHttp(urlEp, { timeoutMs: TIMEOUT, referer: `${BASE}/${tipo}/${slug}` });
    return extraerServidoresPagina(html, tipo, slug);
  }

  async function obtenerUltimos(): Promise<never[]> {
    return []; // el feed lo alimentan las fuentes anime especializadas
  }

  return {
    id: ID,
    nombre: NOMBRE,
    baseUrl: BASE,
    idioma: IDIOMA,
    soportaTemporada: true, // v7: elige la temporada pedida por URL
    buscar,
    obtenerUltimos,
    obtenerAnime,
    obtenerServidores,
  };
}

// ── POOL DE CANDIDATOS DOOPLAY ───────────────────────────────
// Dominios de la familia (estructura idéntica a pelisplushd).
// Hoy pueden estar muertos/bloqueados; el health-check los sondea
// y CUALQUIERA que reviva se activa solo y entra a la búsqueda
// paralela (firma: "Posters-link"). Añadir dominios = 1 línea.

export interface EntradaPool {
  id: string;
  nombre: string;
  baseUrl: string;
}

const POOL_DOOPLAY: EntradaPool[] = [
  { id: "pelisplusis", nombre: "PelisPlus is", baseUrl: "https://pelisplus.is" },
  { id: "pelisfree", nombre: "PelisFree", baseUrl: "https://pelisfree.cc" },
  { id: "pelispop", nombre: "PelisPop", baseUrl: "https://pelispop.top" },
  { id: "pelis123gratis", nombre: "123PelisGratis", baseUrl: "https://123pelisgratis.com" },
];

/** Scrapers del pool Dooplay listos para registrar (en espera hasta
 *  que el health-check verifique su firma). */
export function scrapersPoolDooplay(): Scraper[] {
  return POOL_DOOPLAY.map((e) => fabricarDooplay({ id: e.id, nombre: e.nombre, baseUrl: e.baseUrl }));
}

/** Scraper Dooplay suelto (para dominios verificados a mano). */
export { fabricarDooplay as fabricarDooplayScraper };
