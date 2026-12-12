// ─────────────────────────────────────────────────────────────
// ANIMAX · Red hermana de PelisPlus: PELISFLIX2 + CUEVANA3.NOW
// Descubiertas siguiendo los enlaces del pie de pelisplushd.la
// (la propia red se enlaza entre sí). Verificado 2026-11-20:
//
//  · pelisflix2.co — /search?s={q}
//      tarjetas: a[href="/{tipo}/{slug}"] > h2.Title + img.imglazy
//      data-src (CDN cnddim.xyz)
//      fichas: /pelicula|serie/{slug}/
//      temporadas: /temporada/{slug}-{t}/
//      episodios: /episodio/{slug}-{t}x{n}/
//
//  · www2.cuevana3.now — /?s={q} (WordPress clásico)
//      tarjetas: a[href="/{id}/{slug}"] (id numérico) > h2.Title
//      fichas: /{id}/{slug} (películas; los iframes del reproductor
//      viven en data-src con src vacío: vidara.to, waaw.to,
//      streamtape…)
//
// Rellenan el catálogo de películas/series LATINO accesible desde
// cualquier servidor (las Cuevanas/123Pelis de Seekee están
// bloqueadas para IPs de datacenter; éstas son sus primas públicas
// de la misma red y con el mismo tipo de catálogo).
// ─────────────────────────────────────────────────────────────
import { obtenerHttp, absoluta } from "../http";
import { cargar, clasificar, nombreServidor } from "./motor";
import type {
  AnimeCard,
  AnimeDetalle,
  EpisodioItem,
  Idioma,
  Scraper,
  ServidorVideo,
} from "../types";

const TIMEOUT = 8000;

/** Extrae reproductores de una página de esta red:
 *  iframes (src O data-src — cuevana3 usa data-src con src=""),
 *  span[url] de PelisPlus, **data-url BASE64** (la firma moderna de
 *  pelisflix: cada botón de idioma lleva su reproductor cifrado) y
 *  embeds sueltos en JS. Ignora imágenes, posters, captchas, trailers
 *  de YouTube y el propio sitio.
 * v8 · IDIOMA POR SECCIÓN: la página agrupa los botones bajo títulos
 *  "LATINO" / "SUBTITULADO" / "ESPAÑOL" — se rastrea la última
 *  cabecera vista para etiquetar cada servidor con su idioma REAL. */
function extraerServidoresPagina(html: string | null, base: string): ServidorVideo[] {
  if (!html) return [];
  const salida: ServidorVideo[] = [];
  const vistos = new Set<string>();
  const ruido =
    /\.(jpe?g|png|webp|gif)(\?|#|$)|\/poster\/|cnddim\.|recaptcha|google\.com\/recaptcha|youtube\.com\/embed|youtube-nocookie|dailymotion\.com\/embed\/video\/trailer/i;
  let idiomaSeccion: "latino" | "sub" = "latino";
  const push = (urlBruta: string, idioma?: "latino" | "sub") => {
    const url = urlBruta.replace(/\\"/g, "").trim();
    if (!/^https?:\/\//.test(url) || vistos.has(url)) return;
    if (ruido.test(url)) return;
    try {
      const u = new URL(url);
      if (u.hostname.replace(/^www\./, "") === new URL(base).hostname.replace(/^www\./, "")) return;
    } catch {
      return;
    }
    vistos.add(url);
    salida.push({
      servidor: nombreServidor("", url),
      url,
      tipo: clasificar(url),
      idioma: idioma ?? idiomaSeccion,
      fuente: "",
      resuelto: false,
    });
  };
  // 0) CABECERAS DE IDIOMA: <span>LATINO…</span> / <span>SUBTITULADO…</span>
  // marcan la sección activa para los data-url/urls que vengan después.
  const reSeccion =
    />\s*(LATINO|ESPA[ÑN]OL(?:\s+LATINO)?|CASTELLANO|SUBTITULADO|SUB\s*ESPA[ÑN]OL|SUB)\s*(?:<|\b)/gi;
  // 1) span[url] (patrón PelisPlus de la misma red) — CON la sección
  // de idioma que toque (barrido conjunto: cabeceras y urls en orden).
  const reUrl = /url="(https?:\/\/[^"]+)"/gi;
  let mUrl: RegExpExecArray | null;
  let mSec: RegExpExecArray | null;
  while (true) {
    mSec = reSeccion.exec(html);
    mUrl = reUrl.exec(html);
    if (!mUrl && !mSec) break;
    if (mSec && (!mUrl || mSec.index < mUrl.index)) {
      const t = mSec[1].toUpperCase();
      idiomaSeccion = /^SUB/.test(t) ? "sub" : "latino";
      continue;
    }
    if (mUrl) push(mUrl[1]);
  }
  // 2) data-url BASE64 (firma moderna de pelisflix): cada botón de
  //    reproductor lleva "data-url="{base64 del embed}" — y hereda la
  //    última cabecera de idioma vista en el HTML.
  idiomaSeccion = "latino";
  const reSeccion2 =
    />\s*(LATINO|ESPA[ÑN]OL(?:\s+LATINO)?|CASTELLANO|SUBTITULADO|SUB\s*ESPA[ÑN]OL|SUB)\s*(?:<|\b)/gi;
  const reB64 = /data-url="([A-Za-z0-9+/=]{24,})"/g;
  let mB64: RegExpExecArray | null;
  while (true) {
    mSec = reSeccion2.exec(html);
    mB64 = reB64.exec(html);
    if (!mB64 && !mSec) break;
    if (mSec && (!mB64 || mSec.index < mB64.index)) {
      const t = mSec[1].toUpperCase();
      idiomaSeccion = /^SUB/.test(t) ? "sub" : "latino";
      continue;
    }
    if (mB64) {
      try {
        const dec = Buffer.from(mB64[1], "base64").toString("utf-8");
        if (/^https?:\/\//.test(dec)) push(dec);
      } catch {
        /* base64 roto: se ignora */
      }
    }
  }
  // 2) iframes: src y data-src (cuevana3 lleva el reproductor en data-src)
  const $ = cargar(html);
  if ($) {
    $("iframe").each((_, el) => {
      const src = $(el).attr("src") || "";
      const dataSrc = $(el).attr("data-src") || $(el).attr("data-lazy-src") || "";
      if (/^https?:\/\//.test(src)) push(src);
      if (/^https?:\/\//.test(dataSrc)) push(dataSrc);
    });
  }
  // 3) embeds en variables JS (embed-xxx / e/xxx de hosts conocidos)
  for (const m of html.matchAll(
    /https?:\/\/[a-z0-9][a-z0-9.-]*\.(?:to|com|net|cc|io|xyz|club|vip|wtf|play|stream|live|online|me|ru|nz)\/(?:embed-[a-z0-9]+[a-z0-9.-]*|e\/[a-z0-9]+|f\/[a-zA-Z0-9]+)\b/gi
  )) {
    push(m[0]);
  }
  return salida;
}

function desarmar(slugLocal: string): { tipo: string; slug: string } {
  const i = slugLocal.indexOf("--");
  if (i === -1) return { tipo: "pelicula", slug: slugLocal };
  return { tipo: slugLocal.slice(0, i), slug: slugLocal.slice(i + 2) };
}

/** Limpia prefijos de ficha: "Serie Dragon Ball…" / "Ver X Online…" → "X" */
function limpiarTituloFicha(bruto: string): string {
  return bruto
    .replace(/^(?:serie|película|pelicula|dorama|anime|ver|category)\s+/i, "")
    .replace(/\s+online\s+(?:gratis|completo)?.*$/i, "")
    .replace(/\s+capitulo\s+completo.*$/i, "")
    .trim();
}

/* ══════════════════ PELISFLIX2 (pelisflix2.co) ══════════════ */

const PF_BASE = "https://pelisflix2.co";
const PF_ID = "pelisflix";
const PF_NOMBRE = "PelisFlix";

async function pfBuscar(q: string): Promise<AnimeCard[]> {
  const html = await obtenerHttp(`${PF_BASE}/search?s=${encodeURIComponent(q)}`, {
    timeoutMs: TIMEOUT,
  });
  const $ = cargar(html ?? "");
  if (!$) return [];
  const salida: AnimeCard[] = [];
  const vistos = new Set<string>();
  const qn = q.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

  $("a[href]").each((_, el) => {
    const a = $(el);
    const href = a.attr("href") || "";
    const m = href.match(/^\/(pelicula|serie|anime)\/([a-z0-9-]+)\/?$/i);
    if (!m) return;
    const tipo = m[1].toLowerCase();
    const slug = m[2];
    const slugLocal = `${tipo}--${slug}`;
    if (vistos.has(slugLocal)) return;

    const titulo = (a.find("h2.Title").first().text() || a.find("h2").first().text() || slug.replace(/-/g, " ")).trim();
    const tn = titulo.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    if (!tn.includes(qn)) return;

    const img = a.find("img").first();
    const portada = absoluta(
      img.attr("data-src") || img.attr("data-lazy-src") || img.attr("src") || "",
      PF_BASE
    );

    vistos.add(slugLocal);
    salida.push({
      titulo,
      slug: `${PF_ID}~${slugLocal}`,
      portada,
      generos: [],
      idioma: "latino",
      tipo: tipo === "pelicula" ? "pelicula" : undefined,
      fuentes: [
        {
          fuente: PF_ID,
          nombre: PF_NOMBRE,
          slugLocal,
          url: `${PF_BASE}/${tipo}/${slug}/`,
          idioma: "latino",
        },
      ],
    });
  });
  return salida.slice(0, 14);
}

/** Mapa episodio GLOBAL → temporada (+ episodio RELATIVO de esa
 *  temporada) recorriendo las páginas de temporada.
 * v8 · FIX CRÍTICO (Rent a Girlfriend T3-T5):
 *  · Los href de temporada ahora son ABSOLUTOS (apuntan a
 *    pelisflix1.team/gold) → el regex antiguo (relativo) no veía NINGUNA
 *    temporada y todo el catálogo multi-temporada colapsaba a 12 eps
 *    de la T1 con la numeración equivocada.
 *  · Los episodios son RELATIVOS a cada temporada (3x1, 3x2…) → se
 *    ACUMULAN en numeración global (S1: 1-12, S2: 13-24, S3: 25-36)
 *    igual que peliscueva. Así el ep global 25 resuelve 3x1. */
async function pfEpisodios(
  slug: string
): Promise<{
  eps: EpisodioItem[];
  mapaGlobal: Map<number, { t: number; relativo: number }>;
}> {
  const html = await obtenerHttp(`${PF_BASE}/serie/${slug}/`, { timeoutMs: TIMEOUT });
  const temporadas = new Set<number>();
  // v8: href relativo O absoloto (https://pelisflix1.team/temporada/…)
  for (const m of (html ?? "").matchAll(
    /href="(?:https?:\/\/[^"\/]*)?\/temporada\/[a-z0-9-]+-(\d+)\/?"/gi
  )) {
    const t = parseInt(m[1]);
    if (t > 0 && t < 50) temporadas.add(t);
  }
  const mapaGlobal = new Map<number, { t: number; relativo: number }>();
  let offset = 0;
  for (const t of [...temporadas].sort((a, b) => a - b).slice(0, 12)) {
    const thtml = await obtenerHttp(`${PF_BASE}/temporada/${slug}-${t}/`, { timeoutMs: TIMEOUT });
    const relativos = new Set<number>();
    for (const m of (thtml ?? "").matchAll(
      /href="(?:https?:\/\/[^"\/]*)?\/episodio\/[a-z0-9-]+-\d+x(\d{1,4})\/?"/gi
    )) {
      const n = parseInt(m[1]);
      if (n < 1 || n > 5000) continue;
      relativos.add(n);
    }
    for (const rel of [...relativos].sort((a, b) => a - b)) {
      mapaGlobal.set(offset + rel, { t, relativo: rel });
    }
    offset += relativos.size;
  }
  const eps = [...mapaGlobal.keys()].sort((a, b) => a - b).map((numero) => ({ numero }));
  return { eps, mapaGlobal };
}

async function pfObtenerAnime(slugLocal: string): Promise<AnimeDetalle | null> {
  const { tipo, slug } = desarmar(slugLocal);
  if (!slug) return null;
  const url = `${PF_BASE}/${tipo}/${slug}/`;
  const html = await obtenerHttp(url, { timeoutMs: TIMEOUT });
  const $ = cargar(html ?? "");
  if (!$) return null;

  const titulo = limpiarTituloFicha(
    $("h1").first().text() ||
      $("h2.Title").first().text() ||
      slug.replace(/-/g, " ")
  );
  if (!titulo) return null;

  const sinopsis =
    $('meta[name="description"]').attr("content") ||
    $('meta[property="og:description"]').attr("content") ||
    undefined;
  const portada = absoluta(
    $("img[data-src]").first().attr("data-src") ||
      $("img[src]").first().attr("src") ||
      "",
    PF_BASE
  );

  const generos: string[] = [];
  $('a[href*="/genero/"], a[href*="/genre/"]').each((_, el) => {
    const g = $(el).text().trim();
    if (g && g.length > 1 && g.length < 28 && !/\d{4}/.test(g)) generos.push(g);
  });

  let eps: EpisodioItem[] = [];
  if (tipo !== "pelicula") {
    eps = (await pfEpisodios(slug)).eps;
  }
  // Sin temporadas detectadas (serie de 1 T o regex sin match): la
  // ficha lista sus propios eps /episodio/{slug}-{t}x{n}/ — se toman
  // de la página principal como numeración 1..N (comportamiento v7).
  if (eps.length === 0 && tipo !== "pelicula") {
    const propios = new Set<number>();
    for (const m of (html ?? "").matchAll(
      /href="(?:https?:\/\/[^"\/]*)?\/episodio\/[a-z0-9-]+-(\d+)x(\d{1,4})\/?"/gi
    )) {
      const n = parseInt(m[2]);
      if (n > 0 && n < 5000) propios.add(n);
    }
    eps = [...propios].sort((a, b) => a - b).map((numero) => ({ numero }));
  }

  return {
    titulo,
    slug: `${PF_ID}~${slugLocal}`,
    portada,
    sinopsis,
    generos: [...new Set(generos)].slice(0, 12),
    estado: undefined,
    totalEpisodios: tipo === "pelicula" ? 1 : eps.length,
    idioma: "latino",
    tipo: tipo === "pelicula" ? "pelicula" : undefined,
    fuentes: [{ fuente: PF_ID, nombre: PF_NOMBRE, slugLocal, url, idioma: "latino" }],
    episodios: eps.length ? eps : [{ numero: 1 }],
  };
}

async function pfObtenerServidores(
  slugLocal: string,
  episodio: number,
  opts?: { temporada?: number }
): Promise<ServidorVideo[]> {
  const { tipo, slug } = desarmar(slugLocal);
  if (!slug) return [];
  if (tipo === "pelicula") {
    const html = await obtenerHttp(`${PF_BASE}/pelicula/${slug}/`, { timeoutMs: TIMEOUT });
    return extraerServidoresPagina(html, PF_BASE);
  }
  // ══ v7 · TEMPORADA EXPLÍCITA (fix «S5E1 → S1E1»): la ficha pidió una
  // temporada concreta → URL directa de ESA temporada, jamás la primera
  // que tenga el número (el sesgo "primera temporada" servía la T1).
  if (opts?.temporada && opts.temporada > 0) {
    const urlT = `${PF_BASE}/episodio/${slug}-${opts.temporada}x${episodio}/`;
    const htmlT = await obtenerHttp(urlT, {
      timeoutMs: TIMEOUT,
      referer: `${PF_BASE}/serie/${slug}/`,
    });
    return extraerServidoresPagina(htmlT, PF_BASE);
  }
  // v8 · NUMERACIÓN GLOBAL: el episodio pedido es el GLOBAL de la
  // serie fusionada (1-12 T1, 13-24 T2, 25-36 T3…) → se traduce a su
  // (temporada, relativo) real. Antes el ep 25 no estaba en el mapa
  // (colisionaban los relativos de cada temporada) y caía a T1 → 404
  // → 0 servidores (exactamente el bug de Rent a Girlfriend T3).
  const { mapaGlobal } = await pfEpisodios(slug);
  const destino = mapaGlobal.get(episodio);
  if (!destino) {
    // fuera de mapa: podría ser un episodio aún no listado — se
    // intenta la última temporada conocida con el relativo resultante.
    let ultimaT = 1;
    for (const v of mapaGlobal.values()) ultimaT = Math.max(ultimaT, v.t);
    const epsT = [...mapaGlobal.values()].filter((v) => v.t === ultimaT).length;
    const relativo = episodio - ([...mapaGlobal.keys()].length - epsT);
    if (relativo < 1) return [];
    const urlFallback = `${PF_BASE}/episodio/${slug}-${ultimaT}x${relativo}/`;
    const htmlF = await obtenerHttp(urlFallback, {
      timeoutMs: TIMEOUT,
      referer: `${PF_BASE}/serie/${slug}/`,
    });
    return extraerServidoresPagina(htmlF, PF_BASE);
  }
  const urlEp = `${PF_BASE}/episodio/${slug}-${destino.t}x${destino.relativo}/`;
  const html = await obtenerHttp(urlEp, {
    timeoutMs: TIMEOUT,
    referer: `${PF_BASE}/serie/${slug}/`,
  });
  return extraerServidoresPagina(html, PF_BASE);
}

const pelisflix: Scraper = {
  id: PF_ID,
  nombre: PF_NOMBRE,
  baseUrl: PF_BASE,
  idioma: "latino",
  soportaTemporada: true, // v7: URL directa /episodio/{slug}-{t}x{e}
  buscar: pfBuscar,
  obtenerUltimos: async () => [],
  obtenerAnime: pfObtenerAnime,
  obtenerServidores: pfObtenerServidores,
};

/* ═══════════════ CUEVANA3.NOW (www2.cuevana3.now) ═══════════ */

const CV_BASE = "https://www2.cuevana3.now";
const CV_ID = "cuevana3now";
const CV_NOMBRE = "Cuevana3";

async function cvBuscar(q: string): Promise<AnimeCard[]> {
  const html = await obtenerHttp(`${CV_BASE}/?s=${encodeURIComponent(q)}`, {
    timeoutMs: TIMEOUT,
  });
  const $ = cargar(html ?? "");
  if (!$) return [];
  const salida: AnimeCard[] = [];
  const vistos = new Set<string>();
  const qn = q.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

  $("a[href]").each((_, el) => {
    const a = $(el);
    const href = a.attr("href") || "";
    // /{idNumerico}/{slug} (HTML sin comillas → cheerio lo normaliza)
    const m = href.match(/^\/?(\d{2,7})\/([a-z0-9-]{4,})\/?$/i);
    if (!m) return;
    const id = m[1];
    const slug = m[2];
    const slugLocal = `pelicula--${id}-${slug}`;
    if (vistos.has(slugLocal)) return;

    const titulo = (a.find("h2.Title").first().text() || a.find("h2").first().text() || "").trim();
    if (!titulo) return;
    const tn = titulo.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    if (!tn.includes(qn)) return;

    const img = a.find("img").first();
    const src = img.attr("data-src") || img.attr("data-lazy-src") || img.attr("src") || "";
    const portada = absoluta(src, CV_BASE);

    vistos.add(slugLocal);
    salida.push({
      titulo,
      slug: `${CV_ID}~${slugLocal}`,
      portada,
      generos: [],
      idioma: "latino",
      tipo: "pelicula",
      fuentes: [
        {
          fuente: CV_ID,
          nombre: CV_NOMBRE,
          slugLocal,
          url: `${CV_BASE}/${id}/${slug}`,
          idioma: "latino",
        },
      ],
    });
  });
  return salida.slice(0, 14);
}

async function cvObtenerAnime(slugLocal: string): Promise<AnimeDetalle | null> {
  const { slug } = desarmar(slugLocal);
  if (!slug) return null;
  // slug = "{id}-{slug original}"
  const guion = slug.indexOf("-");
  if (guion === -1) return null;
  const id = slug.slice(0, guion);
  const resto = slug.slice(guion + 1);
  if (!/^\d+$/.test(id)) return null;
  const url = `${CV_BASE}/${id}/${resto}`;
  const html = await obtenerHttp(url, { timeoutMs: TIMEOUT });
  const $ = cargar(html ?? "");
  if (!$) return null;

  const titulo = limpiarTituloFicha($("h1").first().text() || $("h2.Title").first().text() || resto.replace(/-/g, " "));
  if (!titulo) return null;

  const sinopsis =
    $('meta[name="description"]').attr("content") ||
    $('meta[property="og:description"]').attr("content") ||
    undefined;
  const portada = absoluta(`/poster/${resto}-thumb.jpg`, CV_BASE);

  const generos: string[] = [];
  $('a[href*="/genero/"], a[href*="/genre/"]').each((_, el) => {
    const g = $(el).text().trim();
    if (g && g.length > 1 && g.length < 28 && !/\d{4}/.test(g)) generos.push(g);
  });

  return {
    titulo,
    slug: `${CV_ID}~${slugLocal}`,
    portada,
    sinopsis,
    generos: [...new Set(generos)].slice(0, 12),
    estado: undefined,
    totalEpisodios: 1,
    idioma: "latino",
    tipo: "pelicula",
    fuentes: [{ fuente: CV_ID, nombre: CV_NOMBRE, slugLocal, url, idioma: "latino" }],
    episodios: [{ numero: 1 }],
  };
}

async function cvObtenerServidores(slugLocal: string, episodio: number): Promise<ServidorVideo[]> {
  void episodio; // películas: el episodio es la propia ficha
  const { slug } = desarmar(slugLocal);
  if (!slug) return [];
  const guion = slug.indexOf("-");
  if (guion === -1) return [];
  const id = slug.slice(0, guion);
  const resto = slug.slice(guion + 1);
  const html = await obtenerHttp(`${CV_BASE}/${id}/${resto}`, { timeoutMs: TIMEOUT });
  return extraerServidoresPagina(html, CV_BASE);
}

const cuevana3now: Scraper = {
  id: CV_ID,
  nombre: CV_NOMBRE,
  baseUrl: CV_BASE,
  idioma: "latino",
  buscar: cvBuscar,
  obtenerUltimos: async () => [],
  obtenerAnime: cvObtenerAnime,
  obtenerServidores: cvObtenerServidores,
};

export { pelisflix, cuevana3now };
