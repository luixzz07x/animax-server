// ─────────────────────────────────────────────────────────────
// ANIMAX · Motor familia PELISCUEVA (tema WordPress peliscueva).
//
// Dominios verificados de las capturas del usuario (2026-11-20):
//  · cuevana3s.art   → búsqueda ?s= FUNCIONA (rent-a-girlfriend,
//                       one piece…) — espejo A
//  · cuevanaa3.org   → MISMO catálogo (IDs de serie idénticos:
//                       /serie/111110/one-piece/) — espejo B
//
// Ambos son clones del mismo instalador: al activar los dos, la
// deduplicación los fusiona en una entrada con 2 fuentes (si un
// espejo cae, el otro sirve) — exactamente el modelo Seekee de
// "juntar todas las Cuevanas donde esté ese anime".
//
// Estructura verificada a mano:
//  · Buscar:    /?s={q} → li.TPostMv a[href^="/serie/{id}/{slug}/"]
//               título en .Title / img[alt], portada img[data-src]
//               (proxy i0.wp.com → themoviedb)
//  · Serie:     /serie/{postId}/{slug}/
//               temporadas: option value="/serie/{id}-{t}/{slug}/"
//               episodios:  a href="/serie/{id}-{t}-{e}/{slug}/"
//  · Película:  /peliculas/{slug}-{pID}S/
//  · Play:      …/play/ → <video><source> NETFL1XX FALSO
//               (placeholder de GitHub: se filtra SIEMPRE; la
//               reproducción real llega por las demás fuentes
//               vía dedupe + fallback universal por título).
//
// Numeración PLANA acumulada: S1E1..S1n → 1..n, S2E1.. → n+1…
// (así One Piece de 3 "temporadas" se ve como 1..N continuo).
// ─────────────────────────────────────────────────────────────
import { obtenerHttp, absoluta } from "../http";
import { cargar, extraerServidoresGenericos, nombreServidor, coincideConsulta } from "./motor";
import type {
  AnimeCard,
  AnimeDetalle,
  EpisodioFeed,
  EpisodioItem,
  Idioma,
  Scraper,
  ServidorVideo,
} from "../types";

export interface PeliscuevaCfg {
  id: string;
  nombre: string;
  baseUrl: string;
}

/** Máximo de páginas de temporada que se descargan por ficha. */
const MAX_TEMPORADAS_FETCH = 6;

interface TemporadaEpisodios {
  t: number;
  eps: number[];
}

/** slugLocal → partes. "serie--111110--one-piece" | "pelicula--slug-full" */
function desarmar(slugLocal: string): { clase: "serie" | "pelicula"; id?: string; slug: string; full: string } {
  const partes = slugLocal.split("--");
  if (partes[0] === "pelicula" && partes.length >= 2) {
    return { clase: "pelicula", slug: partes.slice(1).join("--"), full: partes.slice(1).join("--") };
  }
  if (partes[0] === "serie" && partes.length >= 3) {
    return { clase: "serie", id: partes[1], slug: partes.slice(2).join("--"), full: `${partes[1]}/${partes.slice(2).join("--")}` };
  }
  return { clase: "serie", slug: slugLocal, full: slugLocal };
}

/** "Ver Rent-A-Girlfriend Online gratis - Cuevana 3" → "Rent-A-Girlfriend" */
function limpiarTitulo(bruto: string): string {
  return bruto
    .replace(/^ver\s+/i, "")
    .replace(/\s+online\s+gratis.*$/i, "")
    .replace(/\s*-\s*cuevana.*$/i, "")
    .replace(/\s*\(\d{4}\)\s*$/, "")
    .trim();
}

/** ¿Video falso del placeholder netfl1xx? (peliscueva lo usa en todo) */
function esFake(url: string): boolean {
  return /netfl1xx|bandriseman|raw\.githubusercontent\.com\/bandriseman/i.test(url);
}

/** Descarga una página y extrae: temporadas (select) + episodios por t. */
async function paginaSerie(
  baseUrl: string,
  postId: string,
  slug: string,
  ruta: string // "", "-1", …
): Promise<{ html: string | null; temporadas: number[]; eps: TemporadaEpisodios[]; titulo?: string; sinopsis?: string; portada?: string }> {
  const url = `${baseUrl}/serie/${postId}${ruta}/${slug}/`;
  const html = await obtenerHttp(url, { timeoutMs: 7000 });
  if (!html) return { html: null, temporadas: [], eps: [] };
  const $ = cargar(html);
  if (!$) return { html, temporadas: [], eps: [] };

  // Temporadas: option value="/serie/{id}-{t}/{slug}/"
  const temporadas: number[] = [];
  $("option[value]").each((_, el) => {
    const m = ($(el).attr("value") || "").match(new RegExp(`/serie/${postId}-(\\d+)/`));
    if (m) temporadas.push(parseInt(m[1]));
  });

  // Episodios de ESTA página: a href="/serie/{id}-{t}-{e}/{slug}/"
  const eps = new Map<number, Set<number>>();
  for (const m of html.matchAll(new RegExp(`href="/serie/${postId}-(\\d+)-(\\d{1,4})/[a-z0-9-]*/?"`, "gi"))) {
    const t = parseInt(m[1]);
    const e = parseInt(m[2]);
    if (e < 1 || e > 5000) continue;
    if (!eps.has(t)) eps.set(t, new Set());
    eps.get(t)!.add(e);
  }
  return {
    html,
    temporadas: [...new Set(temporadas)].sort((a, b) => a - b),
    eps: [...eps.entries()].map(([t, s]) => ({ t, eps: [...s].sort((a, b) => a - b) })),
  };
}

/** Fabrica el scraper peliscueva para un dominio (espejo). */
export function fabricarPeliscueva(cfg: PeliscuevaCfg): Scraper {
  const ID = cfg.id;
  const NOMBRE = cfg.nombre;
  const BASE = cfg.baseUrl.replace(/\/$/, "");

  /* ── BUSCAR ─────────────────────────────────────────── */
  async function buscar(q: string): Promise<AnimeCard[]> {
    const html = await obtenerHttp(`${BASE}/?s=${encodeURIComponent(q)}`, { timeoutMs: 6000 });
    const $ = cargar(html ?? "");
    if (!$) return [];
    const salida: AnimeCard[] = [];
    const vistos = new Set<string>();

    const considerar = (
      slugLocal: string,
      titulo: string,
      portada: string,
      clase: "serie" | "pelicula",
      url: string
    ) => {
      if (vistos.has(slugLocal) || !titulo) return;
      // Coincidencia real con la consulta (sin separadores: "Rent-A-Girlfriend"
      // casa con "rent a girlfriend")
      if (q && !coincideConsulta(titulo, q)) return;
      vistos.add(slugLocal);
      // FIX 2026-12: Cuevana3s/A3 son sitios de DOBLAJE latino: series y
      // anime incluidos (antes: serie → "sub" y el doblaje se perdía).
      // Marcadores explícitos del contenido se respetan SIEMPRE.
      const texto = `${titulo} ${slugLocal}`.toLowerCase();
      const idioma: Idioma = /\bsub(?:titulad[oa]s?)?\b/.test(texto)
        ? "sub"
        : "latino";
      salida.push({
        titulo,
        slug: `${ID}~${slugLocal}`,
        portada,
        generos: [],
        idioma,
        tipo: clase === "pelicula" ? "pelicula" : undefined,
        fuentes: [{ fuente: ID, nombre: NOMBRE, slugLocal, url, idioma }],
      });
    };

    // Series: a[href^="/serie/{id}/{slug}/"] (tarjetas TPostMv)
    $(`a[href^="/serie/"]`).each((_, el) => {
      const a = $(el);
      const href = a.attr("href") || "";
      const m = href.match(/^\/serie\/(\d+)\/([a-z0-9-]+)\/?$/i);
      if (!m) return;
      const postId = m[1];
      const slug = m[2];
      const titulo =
        a.find(".Title").first().text().trim() ||
        a.find("h2, h3").first().text().trim() ||
        a.find("img").first().attr("alt") ||
        slug.replace(/-/g, " ");
      const img = a.find("img").first();
      const portada = absoluta(img.attr("data-src") || img.attr("src") || "", BASE);
      considerar(`serie--${postId}--${slug}`, limpiarTitulo(titulo), portada, "serie", `${BASE}/serie/${postId}/${slug}/`);
    });

    // Películas: a[href^="/peliculas/{slug}"]
    $(`a[href^="/peliculas/"]`).each((_, el) => {
      const a = $(el);
      const href = a.attr("href") || "";
      const m = href.match(/^\/peliculas\/([a-z0-9-]+)\/?$/i);
      if (!m) return;
      const slug = m[1];
      const titulo =
        a.find(".Title").first().text().trim() ||
        a.find("img").first().attr("alt") ||
        slug.replace(/-p\d+S?$/i, "").replace(/-/g, " ");
      const img = a.find("img").first();
      const portada = absoluta(img.attr("data-src") || img.attr("src") || "", BASE);
      considerar(`pelicula--${slug}`, limpiarTitulo(titulo), portada, "pelicula", `${BASE}/peliculas/${slug}/`);
    });

    return salida.slice(0, 14);
  }

  /* ── FICHA ──────────────────────────────────────────── */
  async function obtenerAnime(slugLocal: string): Promise<AnimeDetalle | null> {
    const { clase, id, slug, full } = desarmar(slugLocal);
    if (clase === "pelicula") {
      const html = await obtenerHttp(`${BASE}/peliculas/${slug}/`, { timeoutMs: 7000 });
      const $ = cargar(html ?? "");
      if (!$) return null;
      const titulo = limpiarTitulo(
        $('meta[property="og:title"]').attr("content") ||
          $("title").text() ||
          $("h1, h2.Title, .Title").first().text() ||
          slug.replace(/-p\d+S?$/i, "").replace(/-/g, " ")
      );
      if (!titulo) return null;
      const portada = absoluta(
        $('meta[property="og:image"]').attr("content") ||
          $("img[data-src*=themoviedb], img[src*=themoviedb]").first().attr("data-src") ||
          $("img[data-src*=themoviedb], img[src*=themoviedb]").first().attr("src") ||
          "",
        BASE
      );
      const sinopsis =
        limpiarTitulo($('meta[name="description"]').attr("content") || $('meta[property="og:description"]').attr("content") || "") || undefined;
      return {
        titulo,
        slug: `${ID}~${slugLocal}`,
        portada,
        sinopsis,
        generos: [],
        totalEpisodios: 1,
        idioma: "latino",
        tipo: "pelicula",
        fuentes: [{ fuente: ID, nombre: NOMBRE, slugLocal, url: `${BASE}/peliculas/${slug}/`, idioma: "latino" }],
        episodios: [{ numero: 1 }],
      };
    }

    // Serie
    if (!id || !slug) return null;
    const principal = await paginaSerie(BASE, id, slug, "");
    if (!principal.html) return null;
    const $ = cargar(principal.html)!;

    const titulo = limpiarTitulo(
      $('meta[property="og:title"]').attr("content") ||
        $("title").text() ||
        $(".Title").first().text() ||
        slug.replace(/-/g, " ")
    );
    if (!titulo) return null;
    const portada = absoluta(
      $('meta[property="og:image"]').attr("content") ||
        $("img[data-src*=themoviedb], img[src*=themoviedb]").first().attr("data-src") ||
        $("img[data-src*=themoviedb], img[src*=themoviedb]").first().attr("src") ||
        "",
      BASE
    );
    const sinopsis =
      limpiarTitulo(
        $('meta[name="description"]').attr("content") ||
          $('meta[property="og:description"]').attr("content") ||
          $(".Description p").first().text() ||
          ""
      ) || undefined;

    // Episodios por temporada: página principal + temporadas extra
    const porTemporada = new Map<number, number[]>(principal.eps.map((x) => [x.t, x.eps]));
    const temporadas = principal.temporadas.length
      ? principal.temporadas
      : [...porTemporada.keys()].sort((a, b) => a - b);
    const pendientes = temporadas
      .filter((t) => !porTemporada.has(t))
      .slice(0, MAX_TEMPORADAS_FETCH);
    if (pendientes.length) {
      const extra = await Promise.all(
        pendientes.map((t) => paginaSerie(BASE, id, slug, `-${t}`))
      );
      for (const pag of extra) {
        for (const te of pag.eps) {
          porTemporada.set(te.t, [...new Set([...(porTemporada.get(te.t) || []), ...te.eps])].sort((a, b) => a - b));
        }
      }
    }

    // Numeración PLANA acumulada (S1E1..S1n → 1..n; S2E1 → n+1…)
    const episodios: EpisodioItem[] = [];
    let offset = 0;
    for (const t of [...porTemporada.keys()].sort((a, b) => a - b)) {
      const eps = porTemporada.get(t) || [];
      for (const e of eps) episodios.push({ numero: offset + e });
      offset += eps.length;
    }

    return {
      titulo,
      slug: `${ID}~${slugLocal}`,
      portada,
      sinopsis,
      generos: [],
      totalEpisodios: episodios.length,
      // FIX 2026-12: el catálogo de estas cuevanas está doblado al latino
      // (series y anime incluidos); solo los slugs que dicen "sub" son sub.
      idioma: /\bsub(?:titulad[oa]s?)?\b/.test(`${slugLocal} ${slug}`) ? "sub" : "latino",
      fuentes: [
        {
          fuente: ID,
          nombre: NOMBRE,
          slugLocal,
          url: `${BASE}/serie/${full}/`,
          idioma: /\bsub(?:titulad[oa]s?)?\b/.test(`${slugLocal} ${slug}`) ? "sub" : "latino",
        },
      ],
      episodios,
    };
  }

  /* ── SERVIDORES ─────────────────────────────────────── */
  /** Extrae iframes/embeds de la página de episodio Y de su /play/. */
  async function servidoresDePaginas(urls: string[], slugActual: string): Promise<ServidorVideo[]> {
    const salida: ServidorVideo[] = [];
    const vistos = new Set<string>();
    const paginas = await Promise.all(
      urls.map((u) => obtenerHttp(u, { timeoutMs: 7000 }).catch(() => null))
    );
    for (const html of paginas) {
      if (!html) continue;
      for (const s of extraerServidoresGenericos(html, BASE)) {
        if (esFake(s.url) || vistos.has(s.url)) continue;
        vistos.add(s.url);
        // FIX 2026-12: los servidores de cuevana son de doblaje latino
        // (salvo fichas con marcador "sub" explícito en el slug).
        salida.push({
          ...s,
          servidor: s.servidor || nombreServidor("", s.url),
          fuente: ID,
          idioma: s.idioma ?? (/\bsub(?:titulad[oa]s?)?\b/i.test(slugActual) ? "sub" : "latino"),
        });
      }
    }
    return salida;
  }

  async function obtenerServidores(
    slugLocal: string,
    episodio: number,
    opts?: { temporada?: number }
  ): Promise<ServidorVideo[]> {
    const { clase, id, slug } = desarmar(slugLocal);

    if (clase === "pelicula") {
      const ficha = `${BASE}/peliculas/${slug}/`;
      return servidoresDePaginas([ficha, `${ficha}play/`], slug);
    }

    if (!id || !slug) return [];
    // Resolver (t, e) del episodio plano: recomputar el mapa acumulado
    const principal = await paginaSerie(BASE, id, slug, "");
    if (!principal.html) return [];
    const porTemporada = new Map<number, number[]>(principal.eps.map((x) => [x.t, x.eps]));
    const temporadas = principal.temporadas.length
      ? principal.temporadas
      : [...porTemporada.keys()].sort((a, b) => a - b);
    const pendientes = temporadas.filter((t) => !porTemporada.has(t)).slice(0, MAX_TEMPORADAS_FETCH);
    if (pendientes.length) {
      const extra = await Promise.all(pendientes.map((t) => paginaSerie(BASE, id, slug, `-${t}`)));
      for (const pag of extra) {
        for (const te of pag.eps) {
          porTemporada.set(te.t, [...new Set([...(porTemporada.get(te.t) || []), ...te.eps])].sort((a, b) => a - b));
        }
      }
    }
    // ══ v7 · TEMPORADA EXPLÍCITA (fix «S5E1 → S1E1»): la ficha pidió
    // una temporada concreta → episodio RELATIVO a ESA temporada,
    // jamás el número plano del pack (que caía en la T1).
    if (opts?.temporada && opts.temporada > 0) {
      const eps = porTemporada.get(opts.temporada) || [];
      if (episodio >= 1 && episodio <= eps.length) {
        const urlEp = `${BASE}/serie/${id}-${opts.temporada}-${episodio}/${slug}/`;
        return servidoresDePaginas([urlEp, `${urlEp}play/`], slug);
      }
      return [];
    }
    // Caminar temporadas en orden hasta ubicar el episodio plano
    let offset = 0;
    for (const t of [...porTemporada.keys()].sort((a, b) => a - b)) {
      const eps = porTemporada.get(t) || [];
      const relativo = episodio - offset;
      if (relativo >= 1 && relativo <= eps.length) {
        const urlEp = `${BASE}/serie/${id}-${t}-${relativo}/${slug}/`;
        return servidoresDePaginas([urlEp, `${urlEp}play/`], slug);
      }
      offset += eps.length;
    }
    return [];
  }

  /* ── ÚLTIMOS (no alimentan el feed de episodios) ────── */
  async function obtenerUltimos(): Promise<EpisodioFeed[]> {
    return [];
  }

  return {
    id: ID,
    nombre: NOMBRE,
    baseUrl: BASE,
    idioma: "latino",
    soportaTemporada: true, // v7: episodio relativo a la temporada pedida
    buscar,
    obtenerUltimos,
    obtenerAnime,
    obtenerServidores,
  };
}

// ── INSTANCIAS (espejos del mismo catálogo: los dos activos,
//    la deduplicación los fusiona por título) ────────────────
export const cuevana3s: Scraper = fabricarPeliscueva({
  id: "cuevana3s",
  nombre: "Cuevana3s",
  baseUrl: "https://cuevana3s.art",
});

export const cuevanaa3: Scraper = fabricarPeliscueva({
  id: "cuevanaa3",
  nombre: "CuevanaA3",
  baseUrl: "https://cuevanaa3.org",
});
