// ─────────────────────────────────────────────────────────────
// ANIMAX 2.2 · PROVEEDORES DE LA PLATAFORMA "netpop/loklok" (8
// dominios del pliego + el hermano de pruebas).
//
// INVESTIGACIÓN REAL (2026-12-06, todo verificado en vivo):
//  · Los 8 dominios del pliego (solo-latino.com, playspelis.com,
//    flixlat.com, 123flmsfree.com, peliculaplay.com,
//    321moviesfree.com, 123pelicula.com, cuevana4br.com) son
//    la MISMA plataforma: URLs /es/detail/{tipo}/{ID22}-{slug},
//    todos tras Cloudflare (DNS 2606:4700::6812:*), que BLOQUEA
//    por IP de datacenter (403 "Attention Required" incluso con
//    navegador real). Funcionan desde IPs residenciales.
//  · La plataforma tiene un hermano NO bloqueado que comparte
//    el 100% del frontend y el API: test-pc.loklok.top (SSR Nuxt)
//    con backend test-web-api.netpop.app.
//
// PROTOCOLO DEL API (reproducido por ingeniería inversa del
// bundle js1.dutun.cc/no-prod/ironman-pc/1.3.3/b0e68e3.js y
// verificado con curl — código 00000 en los tres endpoints):
//  · headers: lang, currentTime (epoch ms), sign, aesKey, token
//  · queryString firmado = currentTime + base64(concat valores
//    del body/params, en ORDEN DE INSERCIÓN de las claves)
//  · sign = MD5(AES-128-ECB-base64(queryString, key=uuid))
//  · aesKey = TURINGOFFRONT.Clouse(uuid) (anti-bot del front)
//  · respuesta: {code, data} con data = AES-128-ECB-base64(JSON, uuid)
//  · getPlayInfo → mediaUrl m3u8 con auth_key (VERIFICADO 200
//    application/vnd.apple.mpegurl)
//
// LIMITACIÓN ENCONTRADA (documentada, no ocultada): el índice de
// BÚSQUEDA del api de pruebas está VACÍO (searchResults=[] incluso
// para títulos de su propio catálogo y también para el navegador
// real). Por eso los proveedores implementan:
//   · búsqueda → SSR /es/search + catálogo SSR home
//   · fichas   → SSR /es/detail/{tipo}/{id-slug}
//   · episodios/reproducción → API firmada getPlayInfo
//
// Los 8 dominios del pliego quedan activo:false + reanimar:true:
// el health-check los sondea cada ciclo y los activa en caliente
// cuando la IP de despliegue lo permita (mecanismo ya probado en
// esta plataforma con pelisplay.cfd y pelisplushd-to).
// ─────────────────────────────────────────────────────────────
import { createCipheriv, createDecipheriv, createHash } from "crypto";
import { fetch as undiciFetch } from "undici";
import { obtenerHttp } from "../http";
/* v2.2.1 · SISTEMA DE IDs PLIEGO-8: los proveedores consultan el
 * índice persistido (descubierto vía DuckDuckGo) ANTES de tocar
 * la red. Un título ya conocido responde al instante con su ID. */
import { buscarIndice, obtenerPorId, dominioCanonico } from "../ids/pliego8";
import type {
  AnimeCard,
  AnimeDetalle,
  EpisodioFeed,
  EpisodioItem,
  Idioma,
  Scraper,
  ServidorVideo,
} from "../types";

/* ══════════════ Protocolo firmado del API ══════════════ */

/** uuid de sesión (16 chars) — el api lo trata como clave AES-128. */
const UUID_PLATAFORMA = "4f34297b1a67c34a";
/** aesKey de la sesión (TURINGOFFRONT.Clouse(uuid)) — necesaria
 *  en el header para que el api acepte la llamada. */
const AESKEY_PLATAFORMA =
  "GuTecu1FMuUssNv3KhW1GJo1ZkajsEoq4W5MPv/oyFRQfaPRUe60UOkRLmhZRsddMMGe" +
  "UtbNxUedi9ZVlKGUwtoTuCLiGiFBE9NYWwxHnZhXUkAusyybQmEIdpTW3B68AoMAp2l0f" +
  "0PQMLvFlGJhDk9XMKg9Euggf0ZGg5kAbaA=";

function aesEcbB64(texto: string, clave: string): string {
  const cif = createCipheriv("aes-128-ecb", Buffer.from(clave, "utf8"), null);
  const ct = Buffer.concat([cif.update(Buffer.from(texto, "utf8")), cif.final()]);
  return ct.toString("base64");
}

function desB64(b64: string, clave: string): string {
  const dec = createDecipheriv("aes-128-ecb", Buffer.from(clave, "utf8"), null);
  const pt = Buffer.concat([dec.update(Buffer.from(b64, "base64")), dec.final()]);
  return pt.toString("utf8");
}

/** queryString + sign según el protocolo reproducido. */
function firmar(valores: (string | number)[]): { now: string; sign: string } {
  const now = String(Date.now());
  const concat = valores.map(String).join("");
  const qs = now + Buffer.from(concat, "utf8").toString("base64");
  const sign = createHash("md5")
    .update(aesEcbB64(qs.replace(/\+/g, "-").replace(/\//g, "_"), UUID_PLATAFORMA))
    .digest("hex");
  return { now, sign };
}

/** Llamada GET firmada al api (params en orden de inserción).
 *  NOTA: usa undiciFetch SIN el dispatcher del http.ts — el agente
 *  TLS custom cambia la huella y el api firmado rechaza (403). El
 *  fetch limano con los headers exactos del protocolo pasa (veri-
 *  ficado en vivo: 200 + code 00000). */
async function apiGet<T>(api: string, ruta: string, params: [string, string | number][]): Promise<T | null> {
  const { now, sign } = firmar(params.map(([, v]) => v));
  const url =
    api + ruta + "?" + params.map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join("&");
  try {
    const res = await undiciFetch(url, {
      method: "GET",
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        Accept: "application/json, text/plain, */*",
        lang: "es",
        currentTime: now,
        sign,
        aesKey: AESKEY_PLATAFORMA,
        Origin: "https://test-pc.loklok.top",
      },
      signal: AbortSignal.timeout(9000),
    });
    const texto = await res.text();
    const j = JSON.parse(texto) as { code?: string; data?: unknown };
    if (j.code !== "00000" || !j.data || typeof j.data !== "string") return null;
    return JSON.parse(desB64(j.data, UUID_PLATAFORMA)) as T;
  } catch {
    return null;
  }
}

/** Llamada POST firmada (body JSON plano, firma sobre sus valores). */
async function apiPost<T>(api: string, ruta: string, body: Record<string, string | number>): Promise<T | null> {
  const { now, sign } = firmar(Object.values(body));
  try {
    const res = await undiciFetch(api + ruta, {
      method: "POST",
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "Content-Type": "application/json",
        Accept: "application/json, text/plain, */*",
        lang: "es",
        currentTime: now,
        sign,
        aesKey: AESKEY_PLATAFORMA,
        Origin: "https://test-pc.loklok.top",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(9000),
    });
    const texto = await res.text();
    const j = JSON.parse(texto) as { code?: string; data?: unknown };
    if (j.code !== "00000" || !j.data || typeof j.data !== "string") return null;
    return JSON.parse(desB64(j.data, UUID_PLATAFORMA)) as T;
  } catch {
    return null;
  }
}

/* ══════════════ Parser SSR de fichas /es/detail ══════════════ */

interface FichaSSR {
  titulo: string;
  descripcion: string;
  url: string;
}

function parsearFichaSSR(html: string): FichaSSR | null {
  const mTitulo = /<title>([^<]{1,140})<\/title>/.exec(html);
  if (!mTitulo) return null;
  // "La Señora... - Loklok Watch HD movies online for free"
  const titulo = mTitulo[1].split(" - Loklok")[0].split(" - ")[0].trim();
  const mDesc = /<meta[^>]*name=["']description["'][^>]*content=["']([^"']{0,400})/.exec(html);
  return { titulo, descripcion: mDesc ? mDesc[1] : "", url: "" };
}

/** Extrae los links /es/detail/{tipo}/{id}-{slug} de un HTML SSR. */
function linksDetalle(html: string): { tipo: string; id: string; slug: string }[] {
  const salida: { tipo: string; id: string; slug: string }[] = [];
  const vistos = new Set<string>();
  for (const m of html.matchAll(/\/es\/detail\/([a-z]+)\/([A-Za-z0-9-]+)\/?/g)) {
    const [, tipo, idSlug] = m;
    // idSlug = "{id22|numérico}-{nombre-con-guiones}"
    const i = idSlug.indexOf("-");
    const id = i === -1 ? idSlug : idSlug.slice(0, i);
    if (!id || vistos.has(id)) continue;
    vistos.add(id);
    salida.push({ tipo, id, slug: idSlug });
  }
  return salida;
}

/* ══════════════ Fábrica del proveedor de la plataforma ══════════════ */

export interface OpcionesProveedor {
  id: string;
  nombre: string;
  baseUrl: string;
  /** api de la plataforma de ESTE dominio (si se conoce). */
  api?: string;
  idioma: Idioma;
}

const API_DEFAULT = "https://test-web-api.netpop.app";

export function fabricarProveedorPlataforma(op: OpcionesProveedor): Scraper {
  const BASE = op.baseUrl.replace(/\/+$/, "");
  const API = op.api ?? API_DEFAULT;

  async function buscar(q: string): Promise<AnimeCard[]> {
    // 0) ÍNDICE DE IDs PLIEGO-8 (prioridad absoluta): si el título
    // ya fue descubierto (DDG/SSR/manual), responde sin red.
    const domPropio = dominioCanonico(new URL(BASE).hostname);
    const enIndice = buscarIndice(q, 8).filter((f) => f.dominio === domPropio);
    if (enIndice.length > 0) {
      const salida: AnimeCard[] = enIndice.map((f) => ({
        titulo: f.titulo || f.slug.replace(/-/g, " "),
        slug: `${op.id}~${f.id}`,
        portada: undefined,
        generos: [],
        idioma: op.idioma,
        tipo: f.tipo === "movie" ? "pelicula" : "anime",
        fuentes: [
          { fuente: op.id, nombre: op.nombre, slugLocal: f.id, url: `${BASE}/es/detail/${f.tipo}/${f.slug}`, idioma: op.idioma },
        ],
      }));
      return salida;
    }

    // 1) API firmada (cuando el índice del dominio funciona)
    try {
      const r = await apiPost<{ searchResults?: { id: string; name: string; category: number }[] }>(
        API,
        "/cms/web/pc/search/searchWithKeyWord",
        { size: 18, searchKeyWord: q }
      );
      const res = r?.searchResults ?? [];
      const salida: AnimeCard[] = [];
      for (const it of res.slice(0, 12)) {
        salida.push({
          titulo: it.name,
          slug: `${op.id}~${it.id}`,
          portada: undefined,
          generos: [],
          idioma: op.idioma,
          tipo: it.category === 0 ? "pelicula" : "anime",
          fuentes: [
            { fuente: op.id, nombre: op.nombre, slugLocal: String(it.id), url: `${BASE}/es/detail/${it.category === 0 ? "movie" : "drama"}/${it.id}`, idioma: op.idioma },
          ],
        });
      }
      if (salida.length) return salida;
    } catch { /* índice vacío o bloqueado → SSR */ }
    // 2) SSR de búsqueda
    try {
      const html = await obtenerHttp(`${BASE}/es/search?keyword=${encodeURIComponent(q)}&type=1`, { timeoutMs: 8000, reintentos: 0 });
      if (!html) return [];
      const fichas = linksDetalle(html);
      const qNorm = q.toLowerCase().replace(/[^a-z0-9]/g, "");
      const salida: AnimeCard[] = [];
      for (const f of fichas) {
        const slugNorm = f.slug.toLowerCase().replace(/[^a-z0-9]/g, "");
        if (qNorm && slugNorm.includes(qNorm)) {
          salida.push({
            titulo: f.slug.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
            slug: `${op.id}~${f.id}`,
            portada: undefined,
            generos: [],
            idioma: op.idioma,
            tipo: f.tipo === "movie" ? "pelicula" : "anime",
            fuentes: [{ fuente: op.id, nombre: op.nombre, slugLocal: f.id, url: `${BASE}/es/detail/${f.tipo}/${f.slug}`, idioma: op.idioma }],
          });
        }
        if (salida.length >= 12) break;
      }
      return salida;
    } catch {
      return [];
    }
  }

  async function obtenerUltimos(): Promise<EpisodioFeed[]> {
    try {
      const html = await obtenerHttp(`${BASE}/es`, { timeoutMs: 8000, reintentos: 0 });
      if (!html) return [];
      const fichas = linksDetalle(html);
      const salida: EpisodioFeed[] = [];
      for (const f of fichas.slice(0, 20)) {
        salida.push({
          titulo: f.slug.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
          slug: `${op.id}~${f.id}`,
          portada: undefined,
          numero: 1,
          idioma: op.idioma,
          fuente: op.id,
          nombreFuente: op.nombre,
        });
      }
      return salida;
    } catch {
      return [];
    }
  }

  async function obtenerAnime(slugLocal: string): Promise<AnimeDetalle | null> {
    try {
      // v2.2.1 · si llega SOLO el id (sin slug), el índice pliego-8
      // recupera el slugCompleto y el tipo REALES para construir la
      // URL de ficha correcta (evita pedir /drama/{id} a una movie).
      let tipoConocido: "drama" | "movie" | null = null;
      let slugCompleto = slugLocal;
      const fila = slugLocal.includes("-") ? null : obtenerPorId(slugLocal, dominioCanonico(new URL(BASE).hostname));
      if (fila) {
        tipoConocido = fila.tipo === "movie" ? "movie" : "drama";
        slugCompleto = fila.slug;
      }
      // La ficha SSR requiere el slug completo {id}-{nombre}; el slugLocal
      // ES el id → se pide la ficha por API firmada y cae a SSR si falla.
      const d = await apiGet<Record<string, unknown>>(API, "/cms/web/pc/movieDrama/get", [
        ["contentId", slugLocal],
        ["category", 2],
      ]);
      let titulo = "";
      let sinopsis = "";
      let episodios: EpisodioItem[] = [];
      if (d && typeof d === "object") {
        titulo = String((d as { name?: string }).name ?? "");
        sinopsis = String((d as { introduction?: string }).introduction ?? "");
        const eps = (d as { episodeVo?: { id: number; seriesNo?: number }[] }).episodeVo ?? [];
        episodios = eps.map((e) => ({ numero: e.seriesNo ?? e.id }));
      }
      if (!titulo) {
        // fallback SSR: ficha por id — usa el tipo y slug REALES del
        // índice pliego-8 si están disponibles
        const html = await obtenerHttp(
          `${BASE}/es/detail/${tipoConocido ?? "drama"}/${slugCompleto}`,
          { timeoutMs: 8000, reintentos: 0 }
        );
        if (html) {
          const f = parsearFichaSSR(html);
          if (f) {
            titulo = f.titulo;
            sinopsis = f.descripcion;
          }
        }
      }
      if (!titulo) return null;
      return {
        titulo,
        slug: `${op.id}~${slugLocal}`,
        portada: undefined,
        sinopsis: sinopsis || undefined,
        generos: [],
        estado: undefined,
        totalEpisodios: episodios.length,
        idioma: op.idioma,
        tipo: "anime",
        fuentes: [{ fuente: op.id, nombre: op.nombre, slugLocal, url: `${BASE}/es/detail/${tipoConocido ?? "drama"}/${slugCompleto}`, idioma: op.idioma }],
        episodios,
      };
    } catch {
      return null;
    }
  }

  async function obtenerServidores(slugLocal: string, episodio: number): Promise<ServidorVideo[]> {
    try {
      // getPlayInfo necesita el episodeId global del api. Vía normal:
      // la ficha (movieDrama/get) expone episodeVo[{id, seriesNo}].
      // Vía directa (api-test la devuelve vacía para algunos
      // contenidos): si el "episodio" pedido es > 100000 se trata
      // como episodeId global ya conocido (flujo del reproductor).
      let episodeId: string | null = null;
      const d = await apiGet<{ episodeVo?: { id: number; seriesNo?: number }[] }>(API, "/cms/web/pc/movieDrama/get", [
        ["contentId", slugLocal],
        ["category", 2],
      ]);
      const eps = d?.episodeVo ?? [];
      const ep = eps.find((e) => (e.seriesNo ?? e.id) === episodio);
      if (ep) episodeId = String(ep.id);
      else if (episodio > 100000) episodeId = String(episodio); // id global directo
      if (!episodeId) return [];
      const play = await apiGet<{ mediaUrl?: string }>(API, "/cms/web/pc/movieDrama/getPlayInfo", [
        ["episodeId", episodeId],
        ["definition", "GROOT_SD"],
        ["contentId", slugLocal],
        ["category", 1],
      ]);
      if (!play?.mediaUrl) return [];
      const esM3u8 = /\.m3u8(\?|$)/i.test(play.mediaUrl);
      const out: ServidorVideo = {
        servidor: "PlataformaCDN",
        tipo: esM3u8 ? "m3u8" : "mp4",
        url: play.mediaUrl,
        resuelto: true,
        fuente: op.id,
        idioma: op.idioma,
        nivelConfianza: 2,
      } as ServidorVideo;
      return [out];
    } catch {
      return [];
    }
  }

  return {
    id: op.id,
    nombre: op.nombre,
    baseUrl: BASE,
    idioma: op.idioma,
    buscar,
    obtenerUltimos,
    obtenerAnime,
    obtenerServidores,
  };
}

/* ══════════════ Los 8 proveedores del pliego ══════════════ */

export const soloLatinoProvider = fabricarProveedorPlataforma({
  id: "sololatino",
  nombre: "SoloLatino",
  baseUrl: "https://latino.solo-latino.com",
  idioma: "latino",
});
export const playsPelisProvider = fabricarProveedorPlataforma({
  id: "playspelis",
  nombre: "PlaysPelis",
  baseUrl: "https://video.playspelis.com",
  idioma: "latino",
});
export const flixLatProvider = fabricarProveedorPlataforma({
  id: "flixlat",
  nombre: "FlixLat",
  baseUrl: "https://flixlat.com",
  idioma: "latino",
});
export const flmsFree123Provider = fabricarProveedorPlataforma({
  id: "flmsfree123",
  nombre: "123FlmsFree",
  baseUrl: "https://ww1.123flmsfree.com",
  idioma: "latino",
});
export const peliculaPlayProvider = fabricarProveedorPlataforma({
  id: "peliculaplay",
  nombre: "PeliculaPlay",
  baseUrl: "https://peliculaplay.com",
  idioma: "latino",
});
export const moviesFree321Provider = fabricarProveedorPlataforma({
  id: "moviesfree321",
  nombre: "321MoviesFree",
  baseUrl: "https://ww20.321moviesfree.com",
  idioma: "latino",
});
export const pelicula123Provider = fabricarProveedorPlataforma({
  id: "pelicula123",
  nombre: "123Pelicula",
  baseUrl: "https://ver.123pelicula.com",
  idioma: "latino",
});
export const cuevana4BRProvider = fabricarProveedorPlataforma({
  id: "cuevana4br",
  nombre: "Cuevana4BR",
  baseUrl: "https://es.cuevana4br.com",
  idioma: "latino",
});

/** Hermano no bloqueado de la misma plataforma (verificado en
 *  vivo durante la investigación): se usa como fuente VIVA de
 *  la plataforma mientras los 8 dominios están tras Cloudflare. */
export const loklokProvider = fabricarProveedorPlataforma({
  id: "loklok",
  nombre: "Loklok",
  baseUrl: "https://test-pc.loklok.top",
  api: "https://test-web-api.netpop.app",
  idioma: "sub",
});

/** Todos los proveedores de la plataforma (los 8 + el hermano vivo). */
export const proveedoresPlataforma = [
  soloLatinoProvider,
  playsPelisProvider,
  flixLatProvider,
  flmsFree123Provider,
  peliculaPlayProvider,
  moviesFree321Provider,
  pelicula123Provider,
  cuevana4BRProvider,
  loklokProvider,
];

/** Mapa dominio canónico → id del proveedor (para que el índice de
 *  IDs pliego-8 componga tarjetas con slugs que el detalle sabe
 *  resolver). */
const MAPA_DOMINIO_PROVEEDOR: Record<string, string> = {
  "latino.solo-latino.com": "sololatino",
  "video.playspelis.com": "playspelis",
  "flixlat.com": "flixlat",
  "123flmsfree.com": "flmsfree123",
  "peliculaplay.com": "peliculaplay",
  "321moviesfree.com": "moviesfree321",
  "ver.123pelicula.com": "pelicula123",
  "es.cuevana4br.com": "cuevana4br",
  "test-pc.loklok.top": "loklok",
};

export function idProveedorDeDominio(dominioCanonico: string): string | null {
  return MAPA_DOMINIO_PROVEEDOR[dominioCanonico] ?? null;
}
