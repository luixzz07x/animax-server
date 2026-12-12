// ─────────────────────────────────────────────────────────────
// ANIMAX · MonosChinos v2 (monoschinos.st) — LA FUENTE MÁS
// COMPLETA DEL AGREGADOR (medida en vivo 2026-11-18):
//  · buscar:    /directorio?buscar={q} (SSR, enlaces relativos ./anime/)
//  · ficha:     /anime/{slug} — og:meta + data-i / data-u / data-e
//  · episodios: POST /ajax_pagination {acc:episodes,i,u,p} (50 por página)
//  · cap:       /ver/{slug}/{n} — data-encrypt → POST /ajax_pagination
//               {acc:opt,i} → botones con data-player (BASE64 de la URL)
//  · home:      últimos caps en <a href="/ver/{slug}/{n}" title="Ver {t}
//               capitulo {n}"> con <span class="episode">N</span>
// Incluye TODO: Kanojo Okarishimasu S1-S5, One Piece latino (574+),
// las 15 películas de One Piece, Naruto completo…
// El POST del reproductor es LENTO (~10-25 s): se cachea por episodio.
// ─────────────────────────────────────────────────────────────

import { obtenerHttp, postHttp } from "../http";
import type {
  AnimeCard,
  AnimeDetalle,
  EpisodioFeed,
  EpisodioItem,
  Scraper,
  ServidorVideo,
} from "../types";

const ID = "monoschinos";
const NOMBRE = "MonosChinos";
const BASE = "https://monoschinos.st";
const AJAX = `${BASE}/ajax_pagination`;
const TIMEOUT_GET = 9000;
const TIMEOUT_POST = 26000; // el endpoint de servidores es lento
const CACHE_SRV = new Map<string, { t: number; srv: ServidorVideo[] }>();
const TTL_SRV = 45 * 60 * 1000;

// ── COLA SECUENCIAL ───────────────────────────────────────────
// MonosChinos BLOQUEA las peticiones en paralelo (devuelve vacío/
// corta la conexión cuando llegan 2+ a la vez — medido en vivo).
// Todas las peticiones de este scraper pasan por una cola global.
// La pausa solo aplica ENTRE peticiones: si la cola estuvo quieta
// más de PAUSA_MS, la siguiente sale al instante (la búsqueda no
// paga penalización cuando va sola).
let colaMonos: Promise<unknown> = Promise.resolve();
let ultimaPeticion = 0;
const PAUSA_MS = 400;
function enCola<T>(fn: () => Promise<T>): Promise<T> {
  const tarea = colaMonos.then(async () => {
    const espera = ultimaPeticion + PAUSA_MS - Date.now();
    if (espera > 0) await new Promise((r) => setTimeout(r, espera));
    ultimaPeticion = Date.now();
    try {
      return await fn();
    } finally {
      ultimaPeticion = Date.now();
    }
  });
  colaMonos = tarea.catch(() => undefined);
  return tarea;
}

/** Limpia el título de la ficha (sufijos del sitio). */
function tituloLimpio(t: string): string {
  return t
    .replace(/\s*[|–—-]\s*(Ver\s+)?Anime[^|]*$/i, "")
    .replace(/\s+Online\s+Gratis$/i, "")
    .replace(/\s*[|–—]\s*MonosChinos.*$/i, "")
    .trim();
}

/** ¿La URL es de un embed reproductible? */
function clasificar(url: string): ServidorVideo["tipo"] {
  if (/mega\.nz|fichier|transfer\.sh|1fichier/i.test(url)) return "external";
  if (/\.(m3u8|mp4)(\?|$)/i.test(url)) return "mp4";
  return "embed";
}

/** Nombre de servidor legible desde el texto del botón o la URL. */
function nombreDe(texto: string, url: string): string {
  const t = texto.trim().toLowerCase().replace(/\s+\d+$/, "");
  if (t && t.length > 1 && t.length < 16) return t;
  try {
    return new URL(url).hostname.replace(/^www\./, "").split(".")[0];
  } catch {
    return "servidor";
  }
}

/** Idioma declarado por la ETIQUETA del botón del servidor (texto
 *  visible + atributos title/aria-label/class del propio botón).
 *  MonosChinos marca cada servidor con su audio: "Mega LAT",
 *  "streamwish Latino", "YourUpload (Castellano)", "Doodstream SUB"…
 *  v2 · FIX «Rent a Girlfriend todo en sub»: antes SOLO se miraba el
 *  slug de la ficha ("-latino/-castellano/-doblado") y los botones de
 *  fichas sin esa marca caían a "sub" aunque fueran el doblaje. La
 *  etiqueta del botón MANDA; sin etiqueta se mantiene el fallback del
 *  slug y, en última instancia, el registro decide por grupo. */
function idiomaDeBoton(etiqueta: string, slugLocal: string): "latino" | "sub" | undefined {
  const t = (etiqueta || "").toLowerCase();
  if (t) {
    const esSub = /(?:^|[^a-z])(subs?|subtitulad[oa]?)(?:$|[^a-z])/.test(t);
    const esLat =
      /(?:^|[^a-z])(lat|latino|latinos?)(?:$|[^a-z])/.test(t) ||
      /castellano|doblado|doblaje|espanol|español/.test(t);
    if (esLat && !esSub) return "latino";
    if (esSub) return "sub";
    if (esLat) return "latino";
  }
  // EXCEPCIÓN histórica: fichas "…-latino" / "…-castellano" → pack latino
  if (/-(latino|castellano|doblado)(\/|$)/i.test(slugLocal)) return "latino";
  return undefined;
}

// ── BÚSQUEDA: /directorio?buscar= ────────────────────────────

async function buscar(q: string): Promise<AnimeCard[]> {
  const html = await enCola(() =>
    obtenerHttp(`${BASE}/directorio?buscar=${encodeURIComponent(q)}`, {
      timeoutMs: TIMEOUT_GET,
      referer: `${BASE}/directorio`,
      curl: false,
      reintentos: 1,
    })
  );
  if (!html) return [];
  const salida: AnimeCard[] = [];
  const vistos = new Set<string>();
  const qn = q.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  for (const m of html.matchAll(
    /<a href="(?:\.\/|https:\/\/monoschinos\.net\/)anime\/([a-z0-9\-]+)"[^>]*title="([^"]+)"/gi
  )) {
    const slugLocal = m[1];
    if (vistos.has(slugLocal) || slugLocal.length < 3) continue;
    const titulo = tituloLimpio(m[2].replace(/^Ver\s+Anime\s+/i, ""));
    const tn = titulo.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    if (!qn || !tn.includes(qn)) continue;
    vistos.add(slugLocal);
    salida.push({
      titulo,
      slug: `${ID}~${slugLocal}`,
      portada: `${BASE}/cdn/img/anime/${slugLocal}.webp`,
      generos: [],
      idioma: "dual",
      tipo: /pelicul|movie|film|especial/i.test(slugLocal)
        ? "pelicula"
        : /ova|ona|especial/i.test(slugLocal)
          ? "ova"
          : "anime",
      fuentes: [
        { fuente: ID, nombre: NOMBRE, slugLocal, url: `${BASE}/anime/${slugLocal}`, idioma: "dual" },
      ],
    });
    if (salida.length >= 14) break;
  }
  return salida;
}

// ── ÚLTIMOS EPISODIOS (home) ─────────────────────────────────

async function obtenerUltimos(): Promise<EpisodioFeed[]> {
  const html = await enCola(() =>
    obtenerHttp(`${BASE}/`, { timeoutMs: TIMEOUT_GET, curl: false, reintentos: 1 })
  );
  if (!html) return [];
  const salida: EpisodioFeed[] = [];
  const vistos = new Set<string>();
  for (const m of html.matchAll(
    /<a href="https:\/\/monoschinos\.net\/ver\/([a-z0-9\-]+)\/(\d{1,4})"[^>]*title="Ver\s+([^"]+?)\s+capitulo\s+\d+/gi
  )) {
    const [, slugLocal, epStr, titulo] = m;
    const numero = parseInt(epStr, 10);
    const clave = `${slugLocal}#${numero}`;
    if (!numero || vistos.has(clave)) continue;
    vistos.add(clave);
    salida.push({
      titulo: tituloLimpio(titulo),
      slug: `${ID}~${slugLocal}`,
      portada: `${BASE}/cdn/img/portada/${slugLocal}.webp`,
      numero,
      idioma: "dual",
      fuente: ID,
      nombreFuente: NOMBRE,
    });
    if (salida.length >= 20) break;
  }
  return salida;
}

// ── FICHA: /anime/{slug} + episodios por AJAX ────────────────

async function obtenerAnime(slugLocal: string): Promise<AnimeDetalle | null> {
  const html = await enCola(() =>
    obtenerHttp(`${BASE}/anime/${slugLocal}`, {
      timeoutMs: TIMEOUT_GET,
      referer: `${BASE}/directorio`,
      reintentos: 1,
    })
  );
  if (!html || html.length < 9000) return null;
  const ogTitulo =
    html.match(/property="og:title" content="([^"]+)"/)?.[1] ||
    html.match(/<title>([^<]+)<\/title>/)?.[1] ||
    slugLocal.replace(/-/g, " ");
  const titulo = tituloLimpio(ogTitulo);
  const sinopsis =
    html.match(/property="og:description" content="([^"]{40,900})"/)?.[1] || undefined;
  const portada =
    html.match(/property="og:image" content="([^"]+)"/)?.[1] ||
    `${BASE}/cdn/img/anime/${slugLocal}.webp`;
  const generos = [
    ...new Set(
      [...html.matchAll(/href="[^"]*\/(genero|genero\/[a-z]+)\?g=([a-z0-9\-]+)"[^>]*>([^<]{2,26})</gi)].map(
        (m) => m[3].trim()
      )
    ),
  ].slice(0, 12);
  const estado = /en\s*emisi/i.test(html) ? "En emisión" : /finalizado/i.test(html) ? "Finalizado" : undefined;
  const tipoPagina = />(?:TV|Anime)</.test(html)
    ? "anime"
    : /pelicul|movie|film/i.test(slugLocal)
      ? "pelicula"
      : "anime";

  // data-i / data-u / data-e → episodios por AJAX (50 por página).
  // v2: máximo 2 páginas — el TOTAL lo da data-e y el registro rellena
  // 1..total automáticamente (reproducción universal); pedir 12 páginas
  // para One Piece (574 eps) bloquearía la cola del sitio.
  const dataI = html.match(/data-i="([^"]+)"/)?.[1];
  const dataU = html.match(/data-u="([^"]+)"/)?.[1];
  const dataE = html.match(/data-e="([^"]+)"/)?.[1];
  const totalDecl = dataE ? parseInt(dataE, 10) : 0;
  const nums = new Set<number>();
  if (dataI && dataU) {
    const maxPaginas = 2;
    for (let p = 1; p <= maxPaginas; p++) {
      const bloque = await enCola(() =>
        postHttp(AJAX, { acc: "episodes", i: dataI, u: dataU, p: String(p) }, {
          timeoutMs: 14000,
          referer: `${BASE}/anime/${slugLocal}`,
          reintentos: 0,
        })
      );
      if (!bloque) break;
      const encontrados = [...bloque.matchAll(/\/ver\/[a-z0-9\-]+\/(\d{1,4})["/?]/g)].map((m) =>
        parseInt(m[1], 10)
      );
      if (encontrados.length === 0) break;
      for (const n of encontrados) if (n > 0 && n < 5000) nums.add(n);
      if (encontrados.length < 40) break; // última página
    }
  }
  const total = Math.max(nums.size, totalDecl, 0);
  const episodios: EpisodioItem[] =
    total > 0
      ? Array.from({ length: total }, (_, i) => ({ numero: i + 1 }))
      : [];
  if (episodios.length === 0) return null;

  return {
    titulo,
    slug: `${ID}~${slugLocal}`,
    portada,
    sinopsis: sinopsis?.replace(/&quot;/g, '"').replace(/&amp;/g, "&"),
    generos,
    estado,
    totalEpisodios: total,
    idioma: "dual",
    tipo: tipoPagina,
    fuentes: [
      { fuente: ID, nombre: NOMBRE, slugLocal, url: `${BASE}/anime/${slugLocal}`, idioma: "dual" },
    ],
    episodios,
  };
}

// ── SERVIDORES: /ver/{slug}/{n} + data-encrypt + AJAX ────────

async function obtenerServidores(slugLocal: string, episodio: number): Promise<ServidorVideo[]> {
  const clave = `${slugLocal}#${episodio}`;
  const cache = CACHE_SRV.get(clave);
  if (cache && Date.now() - cache.t < TTL_SRV) return cache.srv;

  const html = await enCola(() =>
    obtenerHttp(`${BASE}/ver/${slugLocal}/${episodio}`, {
      timeoutMs: TIMEOUT_GET,
      referer: `${BASE}/anime/${slugLocal}`,
      reintentos: 1,
    })
  );
  if (!html) return [];
  const enc = html.match(/data-encrypt="([^"]+)"/)?.[1];
  if (!enc) return [];
  const bloque = await enCola(() =>
    postHttp(AJAX, `acc=opt&i=${enc}`, {
      timeoutMs: TIMEOUT_POST,
      referer: `${BASE}/ver/${slugLocal}/${episodio}`,
      reintentos: 1,
    })
  );
  if (!bloque) return [];
  const salida: ServidorVideo[] = [];
  const vistos = new Set<string>();
  // v2: se captura también el chunk de ATRIBUTOS del botón (title,
  // aria-label, class…) junto al texto visible — la etiqueta de idioma
  // ("LAT", "Sub") puede vivir en cualquiera de los dos.
  for (const m of bloque.matchAll(/data-player="([^"]+)"([^>]*)>\s*([^<]+?)\s*</g)) {
    let url: string;
    try {
      url = Buffer.from(m[1], "base64").toString("utf-8");
    } catch {
      continue;
    }
    if (!/^https?:\/\//.test(url) || vistos.has(url)) continue;
    vistos.add(url);
    salida.push({
      servidor: nombreDe(m[3], url),
      url,
      tipo: clasificar(url),
      // MonosChinos es fuente dual: el idioma concreto por episodio lo
      // declara la ETIQUETA del botón (v2, ver idiomaDeBoton) y, si no,
      // el registro (marcarIdiomaServidores) según el grupo de la fuente.
      idioma: idiomaDeBoton(`${m[2]} ${m[3]}`, slugLocal),
      fuente: ID,
      resuelto: false,
    });
  }
  if (salida.length) CACHE_SRV.set(clave, { t: Date.now(), srv: salida });
  return salida;
}

const scraper: Scraper = {
  id: ID,
  nombre: NOMBRE,
  baseUrl: BASE,
  idioma: "dual",
  buscar,
  obtenerUltimos,
  obtenerAnime,
  obtenerServidores,
};

export default scraper;
