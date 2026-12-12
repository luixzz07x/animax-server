// ─────────────────────────────────────────────────────────────
// ANIMAX · LatAnime (latanime.org) — LATINO real verificado.
// Estructura medida en vivo (2026-11-18):
//  · home: feed de últimos caps  /ver/{slug}-episodio-{n}
//  · ficha:  /anime/{slug}       (p. ej. one-piece-latino) — og:meta con
//    título, descripción e imagen; géneros /genero/{g}; eps -episodio-{n}
//  · cap:    /ver/{slug}-episodio-{n} — servidores en
//    <a class="play-video repro-item cap" data-player="{BASE64 URL}">nombre</a>
//    (dsvplay, savefiles, mega, mixdrop, voe, mp4upload, byse…)
//  · /buscar está tras Cloudflare interactivo: la búsqueda se hace por
//    SONDEO de slug directo ({titulo}, {titulo}-latino, {titulo}-castellano).
// Medido: One Piece 891 eps en latino, Naruto 220, Dragon Ball 153.
// ─────────────────────────────────────────────────────────────

import { obtenerHttp, normalizarTitulo } from "../http";
import { cargar } from "./motor";
import type {
  AnimeCard,
  AnimeDetalle,
  EpisodioFeed,
  EpisodioItem,
  Scraper,
  ServidorVideo,
} from "../types";

const ID = "latanime";
const NOMBRE = "LatAnime";
const BASE = "https://latanime.org";
const TIMEOUT = 9000;

// ── SEMÁFORO (máx. 3 simultáneas) ────────────────────────────
// LatAnime responde bien a peticiones individuales pero se pone
// lento (y corta conexiones) cuando llegan 10+ en paralelo (p.ej.
// el calentamiento de franquicies pidiendo 13 fichas a la vez).
// Un semáforo simple mantiene el throughput sin saturar.
let activas = 0;
const esperando: (() => void)[] = [];
async function conSemafaro<T>(fn: () => Promise<T>): Promise<T> {
  while (activas >= 4) {
    await new Promise<void>((r) => esperando.push(r));
  }
  activas++;
  try {
    return await fn();
  } finally {
    activas--;
    const sig = esperando.shift();
    if (sig) sig();
  }
}

/** GET de latanime con semáforo. */
function obtenerLat(url: string, op: { timeoutMs: number; referer?: string }): Promise<string | null> {
  return conSemafaro(() => obtenerHttp(url, op));
}

/** Portada de una tarjeta/fragmento: primera imagen absoluta de latanime. */
function extraerPortada(fragmento: string): string {
  const m =
    fragmento.match(/(https:\/\/latanime\.org\/(?:thumbs|assets)\/[^"'\s]+\.(?:jpg|png|webp))/i) ||
    fragmento.match(/(https:\/\/[^"'\s]+\.(?:jpg|png|webp))/i);
  return m ? m[1] : "";
}

/** Nombre de servidor a partir del texto del botón o de la URL. */
function nombreDe(textoBoton: string, url: string): string {
  const t = textoBoton.trim().toLowerCase();
  if (t && t.length > 1 && t.length < 18) return t;
  try {
    return new URL(url).hostname.replace(/^www\./, "").split(".")[0];
  } catch {
    return "servidor";
  }
}

/** ¿La URL es de un embed reproductible? (mega es external: se permite
 *  como tal y la UI lo avisa). */
function clasificarServidor(url: string): ServidorVideo["tipo"] {
  if (/mega\.nz|fichier|transfer\.sh/i.test(url)) return "external";
  if (/\.(m3u8|mp4)(\?|$)/i.test(url)) return "mp4";
  return "embed";
}

/** Título presentable: limpia "latino/castellano/capitulo N" del feed. */
function tituloPresentable(t: string): string {
  return t
    .replace(/\s*[-–—]\s*latino|castellano/gi, "")
    .replace(/\s+(latino|castellano)\s*$/i, "")
    .replace(/\s+capitulo\s+\d{1,4}\s*$/i, "")
    .replace(/peliculas\s+latinas?\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

// ── FEED de últimos episodios (home) ─────────────────────────

async function obtenerUltimos(): Promise<EpisodioFeed[]> {
  const html = await obtenerLat(`${BASE}/`, { timeoutMs: TIMEOUT });
  if (!html) return [];
  const salida: EpisodioFeed[] = [];
  const vistos = new Set<string>();
  for (const m of html.matchAll(
    /href="(https:\/\/latanime\.org\/ver\/([a-z0-9\-]+)-episodio-(\d+))"([\s\S]{0,900}?)<\/a>/g
  )) {
    const [, urlCap, slugLocal, epStr, bloque] = m;
    const numero = parseInt(epStr, 10);
    const clave = `${slugLocal}#${numero}`;
    if (!numero || vistos.has(clave)) continue;
    vistos.add(clave);
    // Título real: el <h2> de la tarjeta es "Episodio N - Título"; si no,
    // el slug. La portada real está en data-src (src es capblank.png).
    const h2 = bloque.match(/<h2[^>]*>\s*([^<]{3,80})</);
    const titulo = (h2 ? h2[1] : slugLocal)
      .replace(/^episodio\s+\d+\s*[-–]\s*/i, "")
      .replace(/-episodio-\d+/g, "")
      .replace(/-/g, " ")
      .trim();
    // portada: data-src (lazy) primero; también vale el thumb de episodio
    // (assets/img/serie/episodio/…, imagen real del cap). src=capblank.png
    // y bannerN.jpg son placeholders → se excluyen.
    const dataSrc = bloque.match(/data-src="(https:\/\/latanime\.org\/[^"]+)"/);
    const src = bloque.match(/<img[^>]+src="(https:\/\/latanime\.org\/[^"]+)"/);
    const bruta = dataSrc ? dataSrc[1] : src ? src[1] : "";
    const portada = /capblank|\/img\/banner|\/img\/web\.jpg/.test(bruta) ? "" : bruta.split("?")[0];
    salida.push({
      titulo: tituloPresentable(titulo).slice(0, 70),
      slug: `${ID}~${slugLocal}`,
      portada,
      numero,
      idioma: "latino",
      fuente: ID,
      nombreFuente: NOMBRE,
    });
    if (salida.length >= 25) break;
  }
  return salida;
}

// ── FICHA por slug ───────────────────────────────────────────
// v2: también PELÍCULAS — las fichas de película son cortas (~17 KB)
// y tienen un único episodio; el mínimo antiguo de 20 KB las ocultaba
// (Film Red, Film Gold, Stampede, Film Z, 3D2Y… todas son así).

function tituloDeFicha(html: string, slugLocal: string): string {
  const og = html.match(/property="og:title" content="([^"]+)"/);
  if (og) {
    return og[1]
      .replace(/\s*[—–-]\s*Latanime\s*$/i, "")
      .replace(/\s+(latino|castellano|sub\s?español)$/i, "")
      .trim();
  }
  const t = html.match(/<title>([^<]+)<\/title>/);
  return (t ? t[1] : slugLocal.replace(/-/g, " "))
    .replace(/\s*[—–-]\s*Latanime\s*$/i, "")
    .trim();
}

async function obtenerAnime(slugLocal: string): Promise<AnimeDetalle | null> {
  const html = await obtenerLat(`${BASE}/anime/${slugLocal}`, { timeoutMs: TIMEOUT });
  if (!html || html.length < 11000) return null;
  const titulo = tituloPresentable(tituloDeFicha(html, slugLocal));
  const sinopsis =
    html.match(/name="description" content="([^"]{40,600})"/)?.[1] ||
    html.match(/property="og:description" content="([^"]{40,600})"/)?.[1] ||
    undefined;
  const portada =
    html.match(/property="og:image" content="([^"]+)"/)?.[1] ||
    html.match(new RegExp(`src="(https://latanime\\.org/assets/img/serie/imagen/${slugLocal}[^"]+)"`))?.[1] ||
    "";
  const generos = [
    ...new Set([...html.matchAll(/\/genero\/([a-z0-9\-]+)/g)].map((m) => m[1].replace(/-/g, " "))),
  ].slice(0, 12);
  // episodios: links -episodio-{n} (la ficha lista todos)
  const nums = new Set<number>();
  for (const m of html.matchAll(/-episodio-(\d{1,4})(?:["/?]|$)/g)) {
    const n = parseInt(m[1], 10);
    if (n > 0 && n < 5000) nums.add(n);
  }
  // total declarado (si aparece "N episodios")
  const totalDecl = html.match(/(\d{1,4})\s*episodios?/i);
  let totalEpisodios = nums.size;
  if (totalDecl) totalEpisodios = Math.max(totalEpisodios, parseInt(totalDecl[1], 10));
  const episodios: EpisodioItem[] = [...nums]
    .sort((a, b) => a - b)
    .map((numero) => ({ numero, idioma: "latino" as const }));
  // Película/feature: 1 episodio (o pocos) con slug de película → tipo pelicula
  const esPelicula =
    episodios.length <= 2 &&
    /pelicul|movie|film|especial|3d2y|episode-of|red|gold|stampede|z\b/i.test(slugLocal);
  return {
    titulo,
    slug: `${ID}~${slugLocal}`,
    portada,
    sinopsis: sinopsis?.replace(/&quot;/g, '"').replace(/&amp;/g, "&"),
    generos,
    estado: /en\s+emisi/i.test(html) ? "En emisión" : undefined,
    totalEpisodios,
    idioma: "latino",
    tipo: esPelicula ? ("pelicula" as const) : "anime",
    fuentes: [
      { fuente: ID, nombre: NOMBRE, slugLocal, url: `${BASE}/anime/${slugLocal}`, idioma: "latino" },
    ],
    episodios,
  };
}

// ── SERVIDORES de un episodio (data-player BASE64) ────────────

async function obtenerServidores(slugLocal: string, episodio: number): Promise<ServidorVideo[]> {
  const html = await obtenerLat(`${BASE}/ver/${slugLocal}-episodio-${episodio}`, {
    timeoutMs: TIMEOUT,
    referer: `${BASE}/anime/${slugLocal}`,
  });
  if (!html) return [];
  const salida: ServidorVideo[] = [];
  const vistos = new Set<string>();
  for (const m of html.matchAll(/data-player="([^"]+)"[^>]*>\s*([a-z0-9]+)\s*</gi)) {
    let url: string;
    try {
      url = Buffer.from(m[1], "base64").toString("utf-8");
    } catch {
      continue;
    }
    if (!/^https?:\/\//.test(url) || vistos.has(url)) continue;
    vistos.add(url);
    salida.push({
      servidor: nombreDe(m[2], url),
      url,
      tipo: clasificarServidor(url),
      idioma: "latino",
      fuente: ID,
      resuelto: false,
    });
  }
  return salida;
}

// ── BÚSQUEDA por sondeo de slug ──────────────────────────────
// /buscar está tras Cloudflare interactivo, pero las fichas responden:
// se prueba {titulo}-latino / {titulo} / {titulo}-castellano y cualquier
// sufijo de idioma que exista se cuenta como coincidencia.

function slugsCandidatos(q: string): string[] {
  const base = normalizarTitulo(q).replace(/\s+/g, "-");
  if (!base) return [];
  // solo sondas RÁPIDAS: -latino y -castellano responden en ~300ms;
  // el slug pelado y -sub-espanol tardan ~4s en fallar y se omiten
  return [`${base}-latino`, `${base}-castellano`];
}

async function buscar(q: string): Promise<AnimeCard[]> {
  const candidatos = slugsCandidatos(q).slice(0, 3);
  // sondas en PARALELO con timeout corto (3.5s): la ficha buena responde
  // antes; se parsea solo si llega completa dentro del plazo.
  const paginas = await Promise.all(
    candidatos.map((slugLocal) =>
      obtenerLat(`${BASE}/anime/${slugLocal}`, { timeoutMs: 3500 })
        .then((html) => ({ slugLocal, html }))
        .catch(() => ({ slugLocal, html: null as string | null }))
    )
  );
  const salida: AnimeCard[] = [];
  const vistos = new Set<string>(); // una tarjeta por título (latino≈castellano)
  const qn = normalizarTitulo(q);
  for (const { slugLocal, html } of paginas) {
    if (!html || html.length < 11000) continue;
    const titulo = tituloPresentable(tituloDeFicha(html, slugLocal));
    const tn = normalizarTitulo(titulo);
    if (!qn || !tn || !(tn.includes(qn) || qn.includes(tn))) continue;
    if (vistos.has(tn)) continue; // "-latino" y "-castellano" son el mismo anime
    vistos.add(tn);
    const portada = html.match(/property="og:image" content="([^"]+)"/)?.[1] || "";
    const totalDecl = html.match(/(\d{1,4})\s*episodios?/i);
    const epsDetectadas = new Set<number>();
    for (const m of html.matchAll(/-episodio-(\d{1,4})(?:["/?]|$)/g)) epsDetectadas.add(+m[1]);
    const esPelicula = epsDetectadas.size <= 2 && /pelicul|movie|film|especial|3d2y|episode-of|red|gold|stampede/i.test(slugLocal);
    salida.push({
      titulo,
      slug: `${ID}~${slugLocal}`,
      portada,
      generos: [],
      idioma: "latino",
      tipo: esPelicula ? ("pelicula" as const) : "anime",
      fuentes: [
        { fuente: ID, nombre: NOMBRE, slugLocal, url: `${BASE}/anime/${slugLocal}`, idioma: "latino" },
      ],
      totalEpisodios: totalDecl ? parseInt(totalDecl[1], 10) : undefined,
    });
    if (salida.length >= 4) break;
  }
  return salida;
}

const scraper: Scraper = {
  id: ID,
  nombre: NOMBRE,
  baseUrl: BASE,
  idioma: "latino",
  buscar,
  obtenerUltimos,
  obtenerAnime,
  obtenerServidores,
};

export default scraper;
