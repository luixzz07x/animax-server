// ─────────────────────────────────────────────────────────────
// ANIMAX · SUPERPOOL ULTRASHEACH v2 (2026-12)
// ------------------------------------------------------------
// El "megaplugin" en su forma máxima: ~140 dominios NUEVOS que
// se suman al pool existente. Cada dominio entra en ESPERA y se
// auto-activa solo:
//
//  · ULTRARONDA: al buscar, la ronda 2 sondea TODO el pool con
//    timeout largo — el dominio que responda aporta resultados
//    desde esa misma búsqueda.
//  · HEALTH-CHECK: el cron sondea cada dominio (fuentes.json,
//    reanimar:true) y el que responde con su firma de contenido
//    se activa EN CALIENTE para la ronda 1 — para siempre (o
//    hasta que muera, en cuyo caso el resto del pool cubre).
//  · FAILOVER TOTAL: un dominio muerto no rompe NADA: falla en
//    silencio y la carrera sigue con los demás. Así el usuario
//    nunca se queda sin reproducción.
//
// Familias (cada una con su plantilla de scraping):
//  A) DOOPLAY HISPANO  — películas/series/ANIME latino (60)
//  B) CLONES ANIMEFLV  — estructura /anime/{slug}, /{slug}-{n} (25)
//  C) CLONES FENIX     — estructura /anime/{slug}, /ver/{slug}/{n} (12)
//  D) ANIME LATINO     — sitios de doblaje hispano (25)
//  E) ANIME SUB        — subtitulado clásico (18)
// ─────────────────────────────────────────────────────────────
import type { Idioma, Scraper } from "../types";
import { fabricarDooplay } from "./dooplay";
import { fabricarScraper } from "./fabrica";

interface Entrada {
  id: string;
  nombre: string;
  baseUrl: string;
  /** idioma del catálogo: "latino" (doblaje) | "sub" | "dual" */
  idioma: Idioma;
  /** Subcadena que DEBE aparecer en el HTML para activar (health-check). */
  firma: string;
}

/* ══════════════════════════════════════════════════════════════
 * A) FAMILIA DOOPLAY HISPANA (latino)
 * Misma estructura que pelisplushd: /search?s=, /{tipo}/{slug},
 * /{tipo}/{slug}/temporada/{t}/capitulo/{n}, firma "Posters-link".
 * El catálogo completo — anime incluido — está doblado al latino.
 * ══════════════════════════════════════════════════════════════ */
const POOL_DOOPLAY_MASIVO: Entrada[] = [
  // ── espejos pelisplushd ──
  { id: "pelisplushd-to", nombre: "PelisPlusHD to", baseUrl: "https://pelisplushd.to", idioma: "latino", firma: "posters-link" },
  { id: "pelisplushd-nz", nombre: "PelisPlusHD nz", baseUrl: "https://pelisplushd.nz", idioma: "latino", firma: "posters-link" },
  { id: "pelisplushd-icu", nombre: "PelisPlusHD icu", baseUrl: "https://pelisplushd.icu", idioma: "latino", firma: "posters-link" },
  { id: "pelisplushd-life", nombre: "PelisPlusHD life", baseUrl: "https://pelisplushd.life", idioma: "latino", firma: "posters-link" },
  { id: "pelisplushd-fan", nombre: "PelisPlusHD fan", baseUrl: "https://pelisplushd.fan", idioma: "latino", firma: "posters-link" },
  { id: "pelisplushd-pro", nombre: "PelisPlusHD pro", baseUrl: "https://pelisplushd.pro", idioma: "latino", firma: "posters-link" },
  { id: "pelisplushd-wtf", nombre: "PelisPlusHD wtf", baseUrl: "https://pelisplushd.wtf", idioma: "latino", firma: "posters-link" },
  { id: "pelisplushd-fun", nombre: "PelisPlusHD fun", baseUrl: "https://pelisplushd.fun", idioma: "latino", firma: "posters-link" },
  { id: "pelisplushd-gdn", nombre: "PelisPlusHD gdn", baseUrl: "https://pelisplushd.gdn", idioma: "latino", firma: "posters-link" },
  { id: "pelisplushd-red", nombre: "PelisPlusHD red", baseUrl: "https://pelisplushd.red", idioma: "latino", firma: "posters-link" },
  { id: "pelisplushd-link", nombre: "PelisPlusHD link", baseUrl: "https://pelisplushd.link", idioma: "latino", firma: "posters-link" },
  { id: "pelisplushd-de", nombre: "PelisPlusHD de", baseUrl: "https://pelisplushd.de", idioma: "latino", firma: "posters-link" },
  { id: "pelisplushd-be", nombre: "PelisPlusHD be", baseUrl: "https://pelisplushd.be", idioma: "latino", firma: "posters-link" },
  { id: "pelisplushd-fi", nombre: "PelisPlusHD fi", baseUrl: "https://pelisplushd.fi", idioma: "latino", firma: "posters-link" },
  { id: "pelisplushd-digital", nombre: "PelisPlusHD digital", baseUrl: "https://pelisplushd.digital", idioma: "latino", firma: "posters-link" },
  { id: "pelisplushd-global", nombre: "PelisPlusHD global", baseUrl: "https://pelisplushd.global", idioma: "latino", firma: "posters-link" },
  { id: "pelisplushd-lat", nombre: "PelisPlusHD lat", baseUrl: "https://pelisplushd.lat", idioma: "latino", firma: "posters-link" },
  // ── espejos pelisplus ──
  { id: "pelisplus-cc", nombre: "PelisPlus cc", baseUrl: "https://pelisplus.cc", idioma: "latino", firma: "posters-link" },
  { id: "pelisplus-tv", nombre: "PelisPlus tv", baseUrl: "https://pelisplus.tv", idioma: "latino", firma: "posters-link" },
  { id: "pelisplus-me", nombre: "PelisPlus me", baseUrl: "https://pelisplus.me", idioma: "latino", firma: "posters-link" },
  { id: "pelisplus-org", nombre: "PelisPlus org", baseUrl: "https://pelisplus.org", idioma: "latino", firma: "posters-link" },
  { id: "pelisplus-one", nombre: "PelisPlus one", baseUrl: "https://pelisplus.one", idioma: "latino", firma: "posters-link" },
  { id: "pelisplus-digital", nombre: "PelisPlus digital", baseUrl: "https://pelisplus.digital", idioma: "latino", firma: "posters-link" },
  { id: "pelisplus-ch", nombre: "PelisPlus ch", baseUrl: "https://pelisplus.ch", idioma: "latino", firma: "posters-link" },
  // ── espejos pelisfree ──
  { id: "pelisfree-io", nombre: "PelisFree io", baseUrl: "https://pelisfree.io", idioma: "latino", firma: "posters-link" },
  { id: "pelisfree-net", nombre: "PelisFree net", baseUrl: "https://pelisfree.net", idioma: "latino", firma: "posters-link" },
  { id: "pelisfree-to", nombre: "PelisFree to", baseUrl: "https://pelisfree.to", idioma: "latino", firma: "posters-link" },
  // ── espejos pelispop ──
  { id: "pelispop-cc", nombre: "PelisPop cc", baseUrl: "https://pelispop.cc", idioma: "latino", firma: "posters-link" },
  { id: "pelispop-net", nombre: "PelisPop net", baseUrl: "https://pelispop.net", idioma: "latino", firma: "posters-link" },
  { id: "pelispop-io", nombre: "PelisPop io", baseUrl: "https://pelispop.io", idioma: "latino", firma: "posters-link" },
  // ── espejos pelisflix ──
  { id: "pelisflix-nu", nombre: "PelisFlix nu", baseUrl: "https://pelisflix.nu", idioma: "latino", firma: "posters-link" },
  { id: "pelisflix-li", nombre: "PelisFlix li", baseUrl: "https://pelisflix.li", idioma: "latino", firma: "posters-link" },
  { id: "pelisflix-video", nombre: "PelisFlix video", baseUrl: "https://pelisflix.video", idioma: "latino", firma: "posters-link" },
  { id: "pelisflix-art", nombre: "PelisFlix art", baseUrl: "https://pelisflix.art", idioma: "latino", firma: "posters-link" },
  { id: "pelisflix-pw", nombre: "PelisFlix pw", baseUrl: "https://pelisflix.pw", idioma: "latino", firma: "posters-link" },
  // ── familia cuevana ──
  { id: "cuevana3-ch", nombre: "Cuevana3 ch", baseUrl: "https://cuevana3.ch", idioma: "latino", firma: "posters-link" },
  { id: "cuevana8-cc", nombre: "Cuevana8", baseUrl: "https://cuevana8.cc", idioma: "latino", firma: "posters-link" },
  { id: "cuevana44-com", nombre: "Cuevana44", baseUrl: "https://cuevana44.com", idioma: "latino", firma: "posters-link" },
  { id: "cuevana-fun", nombre: "Cuevana fun", baseUrl: "https://cuevana.fun", idioma: "latino", firma: "posters-link" },
  { id: "cuevana-pro", nombre: "Cuevana pro", baseUrl: "https://cuevana.pro", idioma: "latino", firma: "posters-link" },
  { id: "cuevana-city", nombre: "Cuevana city", baseUrl: "https://cuevana.city", idioma: "latino", firma: "posters-link" },
  { id: "cuevana-plus", nombre: "Cuevana plus", baseUrl: "https://cuevana.plus", idioma: "latino", firma: "posters-link" },
  { id: "cuevana3-eu", nombre: "Cuevana3 eu", baseUrl: "https://cuevana3.eu", idioma: "latino", firma: "posters-link" },
  { id: "cuevana3-fan", nombre: "Cuevana3 fan", baseUrl: "https://cuevana3.fan", idioma: "latino", firma: "posters-link" },
  // ── familia plusgo / repelis / 123 ──
  { id: "plusgo-io", nombre: "PlusGo", baseUrl: "https://plusgo.io", idioma: "latino", firma: "posters-link" },
  { id: "plusgo-fun", nombre: "PlusGo fun", baseUrl: "https://plusgo.fun", idioma: "latino", firma: "posters-link" },
  { id: "repelisplus-io", nombre: "RepelisPlus", baseUrl: "https://repelisplus.io", idioma: "latino", firma: "posters-link" },
  { id: "repelis-net", nombre: "Repelis", baseUrl: "https://repelis.net", idioma: "latino", firma: "posters-link" },
  { id: "123pelicula-net", nombre: "123Película net", baseUrl: "https://123pelicula.net", idioma: "latino", firma: "posters-link" },
  { id: "verpelis-net", nombre: "VerPelis", baseUrl: "https://verpelis.net", idioma: "latino", firma: "posters-link" },
  { id: "pelismedia-io", nombre: "PelisMedia", baseUrl: "https://pelismedia.io", idioma: "latino", firma: "posters-link" },
  { id: "pelisgratis-net", nombre: "PelisGratis", baseUrl: "https://pelisgratis.net", idioma: "latino", firma: "posters-link" },
  { id: "pelisun-net", nombre: "PelisUn", baseUrl: "https://pelisun.net", idioma: "latino", firma: "posters-link" },
  { id: "mipeliculafav", nombre: "MiPelículaFavorita", baseUrl: "https://mipeliculafavorita.com", idioma: "latino", firma: "posters-link" },
  { id: "gnula-nu", nombre: "Gnula", baseUrl: "https://gnula.nu", idioma: "latino", firma: "posters-link" },
  { id: "locopelis-com", nombre: "LocoPelis", baseUrl: "https://locopelis.com", idioma: "latino", firma: "posters-link" },
  { id: "pelisflixhd-co", nombre: "PelisFlixHD", baseUrl: "https://pelisflixhd.co", idioma: "latino", firma: "posters-link" },
  { id: "pelisplus1-net", nombre: "PelisPlus1", baseUrl: "https://pelisplus1.net", idioma: "latino", firma: "posters-link" },
  { id: "pelis1080-net", nombre: "Pelis1080", baseUrl: "https://pelis1080.net", idioma: "latino", firma: "posters-link" },
  { id: "latinpelis-net", nombre: "LatinPelis", baseUrl: "https://latinpelis.net", idioma: "latino", firma: "posters-link" },
  { id: "cineplus-hd", nombre: "CinePlusHD", baseUrl: "https://cineplus.video", idioma: "latino", firma: "posters-link" },
  { id: "ver-pelicula", nombre: "VerPelícula", baseUrl: "https://verpelicula.io", idioma: "latino", firma: "posters-link" },
  { id: "pelislatino", nombre: "PelisLatino", baseUrl: "https://pelislatino.net", idioma: "latino", firma: "posters-link" },
];

/* ══════════════════════════════════════════════════════════════
 * B) CLONES ANIMEFLV (sub) — estructura clásica:
 * /?s={q} · /anime/{slug} · /{slug}-{ep}
 * ══════════════════════════════════════════════════════════════ */
const POOL_ANIMEFLV: Entrada[] = [
  { id: "animeflv-cc", nombre: "AnimeFLV cc", baseUrl: "https://animeflv.cc", idioma: "sub", firma: "animeflv" },
  { id: "animeflv-vip", nombre: "AnimeFLV vip", baseUrl: "https://animeflv.vip", idioma: "sub", firma: "animeflv" },
  { id: "animeflv-gg", nombre: "AnimeFLV gg", baseUrl: "https://animeflv.gg", idioma: "sub", firma: "animeflv" },
  { id: "animeflv-tv", nombre: "AnimeFLV tv", baseUrl: "https://animeflv.tv", idioma: "sub", firma: "animeflv" },
  { id: "animeflv-lol", nombre: "AnimeFLV lol", baseUrl: "https://animeflv.lol", idioma: "sub", firma: "animeflv" },
  { id: "animeflv-run", nombre: "AnimeFLV run", baseUrl: "https://animeflv.run", idioma: "sub", firma: "animeflv" },
  { id: "animeflv-fan", nombre: "AnimeFLV fan", baseUrl: "https://animeflv.fan", idioma: "sub", firma: "animeflv" },
  { id: "animeflv-mx", nombre: "AnimeFLV mx", baseUrl: "https://animeflv.mx", idioma: "sub", firma: "animeflv" },
  { id: "animeflv-net", nombre: "AnimeFLV net", baseUrl: "https://animeflv.net", idioma: "sub", firma: "animeflv" },
  { id: "animeflv-one", nombre: "AnimeFLV one", baseUrl: "https://animeflv.one", idioma: "sub", firma: "animeflv" },
  { id: "animeflv-pro", nombre: "AnimeFLV pro", baseUrl: "https://animeflv.pro", idioma: "sub", firma: "animeflv" },
  { id: "animeflv-info", nombre: "AnimeFLV info", baseUrl: "https://animeflv.info", idioma: "sub", firma: "animeflv" },
  { id: "animeflv-wtf", nombre: "AnimeFLV wtf", baseUrl: "https://animeflv.wtf", idioma: "sub", firma: "animeflv" },
  { id: "animeflv-li", nombre: "AnimeFLV li", baseUrl: "https://animeflv.li", idioma: "sub", firma: "animeflv" },
  { id: "animeflv-pe", nombre: "AnimeFLV pe", baseUrl: "https://animeflv.pe", idioma: "sub", firma: "animeflv" },
  { id: "animeflvhd-net", nombre: "AnimeFLVHD", baseUrl: "https://animeflvhd.net", idioma: "sub", firma: "animeflv" },
  { id: "animeflv-ru", nombre: "AnimeFLV ru", baseUrl: "https://animeflv.ru", idioma: "sub", firma: "animeflv" },
  { id: "animeflv-mom", nombre: "AnimeFLV mom", baseUrl: "https://animeflv.mom", idioma: "sub", firma: "animeflv" },
  { id: "animeflv-ink", nombre: "AnimeFLV ink", baseUrl: "https://animeflv.ink", idioma: "sub", firma: "animeflv" },
  { id: "animeflv-xxx", nombre: "AnimeFLV xxx", baseUrl: "https://animeflv.xxx", idioma: "sub", firma: "animeflv" },
  { id: "animeflv-live", nombre: "AnimeFLV live", baseUrl: "https://animeflv.live", idioma: "sub", firma: "animeflv" },
  { id: "animeflv-cx", nombre: "AnimeFLV cx", baseUrl: "https://animeflv.cx", idioma: "sub", firma: "animeflv" },
  { id: "animeflv-ss", nombre: "AnimeFLV ss", baseUrl: "https://animeflv.ss", idioma: "sub", firma: "animeflv" },
  { id: "animeflv-ai", nombre: "AnimeFLV ai", baseUrl: "https://animeflv.ai", idioma: "sub", firma: "animeflv" },
  { id: "animeflv-ds", nombre: "AnimeFLV ds", baseUrl: "https://animeflv.ds", idioma: "sub", firma: "animeflv" },
];

/* ══════════════════════════════════════════════════════════════
 * C) CLONES FENIX (sub) — estructura AnimeFenix:
 * /?s={q} · /anime/{slug} · /ver/{slug}/{ep}
 * ══════════════════════════════════════════════════════════════ */
const POOL_FENIX: Entrada[] = [
  { id: "animefenix-com", nombre: "AnimeFenix com", baseUrl: "https://animefenix.com", idioma: "sub", firma: "animefenix" },
  { id: "animefenix-net", nombre: "AnimeFenix net", baseUrl: "https://animefenix.net", idioma: "sub", firma: "animefenix" },
  { id: "animefenix-cc", nombre: "AnimeFenix cc", baseUrl: "https://animefenix.cc", idioma: "sub", firma: "animefenix" },
  { id: "animefenix-vip", nombre: "AnimeFenix vip", baseUrl: "https://animefenix.vip", idioma: "sub", firma: "animefenix" },
  { id: "animefenix-xyz", nombre: "AnimeFenix xyz", baseUrl: "https://animefenix.xyz", idioma: "sub", firma: "animefenix" },
  { id: "animefenix-co", nombre: "AnimeFenix co", baseUrl: "https://animefenix.co", idioma: "sub", firma: "animefenix" },
  { id: "animefenix-es", nombre: "AnimeFenix es", baseUrl: "https://animefenix.es", idioma: "sub", firma: "animefenix" },
  { id: "animefenix-lol", nombre: "AnimeFenix lol", baseUrl: "https://animefenix.lol", idioma: "sub", firma: "animefenix" },
  { id: "animefenix-mx", nombre: "AnimeFenix mx", baseUrl: "https://animefenix.mx", idioma: "sub", firma: "animefenix" },
  { id: "animefenixhd", nombre: "AnimeFenixHD", baseUrl: "https://animefenixhd.com", idioma: "sub", firma: "animefenix" },
  { id: "animefeno", nombre: "AnimeFeno", baseUrl: "https://animefeno.com", idioma: "sub", firma: "anime" },
  { id: "fenixanime", nombre: "FenixAnime", baseUrl: "https://fenixanime.net", idioma: "sub", firma: "anime" },
];

/* ══════════════════════════════════════════════════════════════
 * D) ANIME LATINO — sitios de doblaje hispano. Estructura flv
 *    clásica pero catálogo doblado: cualquier servidor que
 *    entreguen es AUDIO LATINO.
 * ══════════════════════════════════════════════════════════════ */
const POOL_LATINO: Entrada[] = [
  { id: "animelatino-net", nombre: "AnimeLatino net", baseUrl: "https://animelatino.net", idioma: "latino", firma: "anime" },
  { id: "animelatino-cc", nombre: "AnimeLatino cc", baseUrl: "https://animelatino.cc", idioma: "latino", firma: "anime" },
  { id: "animelatino-hd", nombre: "AnimeLatinoHD tv", baseUrl: "https://animelatinohd.tv", idioma: "latino", firma: "anime" },
  { id: "animelatino1", nombre: "AnimeLatino1", baseUrl: "https://animelatino1.com", idioma: "latino", firma: "anime" },
  { id: "latino-anime", nombre: "LatinoAnime", baseUrl: "https://latinoanime.net", idioma: "latino", firma: "anime" },
  { id: "animedlatino-net", nombre: "AnimeDLatino net", baseUrl: "https://animedlatino.net", idioma: "latino", firma: "anime" },
  { id: "animedlatino-tv", nombre: "AnimeDLatino tv", baseUrl: "https://animedlatino.tv", idioma: "latino", firma: "anime" },
  { id: "animedoblado", nombre: "AnimeDoblado", baseUrl: "https://animedoblado.net", idioma: "latino", firma: "anime" },
  { id: "animedlatino-org", nombre: "AnimeDLatino org", baseUrl: "https://animedlatino.org", idioma: "latino", firma: "anime" },
  { id: "animelat", nombre: "AnimeLat", baseUrl: "https://animelat.com", idioma: "latino", firma: "anime" },
  { id: "animeslatino", nombre: "AnimesLatino", baseUrl: "https://animeslatino.com", idioma: "latino", firma: "anime" },
  { id: "animecastellano", nombre: "AnimeCastellano", baseUrl: "https://animecastellano.net", idioma: "latino", firma: "anime" },
  { id: "animelatino-digital", nombre: "AnimeLatino digital", baseUrl: "https://animelatino.digital", idioma: "latino", firma: "anime" },
  { id: "anime-doblaje", nombre: "AnimeDoblaje", baseUrl: "https://anime-doblaje.com", idioma: "latino", firma: "anime" },
  { id: "otakustv", nombre: "OtakusTV", baseUrl: "https://otakustv.com", idioma: "dual", firma: "otakustv" },
  { id: "animeid-tv", nombre: "AnimeID", baseUrl: "https://animeid.tv", idioma: "sub", firma: "anime" },
  { id: "animeid-ninja", nombre: "AnimeID ninja", baseUrl: "https://animeid.ninja", idioma: "sub", firma: "anime" },
  { id: "tioanime-to", nombre: "TioAnime to", baseUrl: "https://tioanime.to", idioma: "sub", firma: "tioanime" },
  { id: "tioanime-org", nombre: "TioAnime org", baseUrl: "https://tioanime.org", idioma: "sub", firma: "tioanime" },
  { id: "tioanime-cc", nombre: "TioAnime cc", baseUrl: "https://tioanime.cc", idioma: "sub", firma: "tioanime" },
  { id: "monoschinos-com", nombre: "MonosChinos com", baseUrl: "https://monoschinos.com", idioma: "dual", firma: "monoschinos" },
  { id: "monoschinos-tv", nombre: "MonosChinos tv", baseUrl: "https://monoschinos.tv", idioma: "dual", firma: "monoschinos" },
  { id: "monoschinos-net", nombre: "MonosChinos net", baseUrl: "https://monoschinos.net", idioma: "dual", firma: "monoschinos" },
  { id: "jkanime-com", nombre: "JkAnime com", baseUrl: "https://jkanime.com", idioma: "sub", firma: "jkanime" },
  { id: "latanime-com", nombre: "LatAnime com", baseUrl: "https://latanime.com", idioma: "latino", firma: "latanime" },
  { id: "latanime-to", nombre: "LatAnime to", baseUrl: "https://latanime.to", idioma: "latino", firma: "latanime" },
  { id: "latanime-net", nombre: "LatAnime net", baseUrl: "https://latanime.net", idioma: "latino", firma: "latanime" },
  { id: "animemovil-org", nombre: "AnimeMovil org", baseUrl: "https://animemovil.org", idioma: "sub", firma: "animemovil" },
  { id: "animemovil-net", nombre: "AnimeMovil net", baseUrl: "https://animemovil.net", idioma: "sub", firma: "animemovil" },
  { id: "animeblix-net", nombre: "AnimeBlix net", baseUrl: "https://animeblix.net", idioma: "sub", firma: "animeblix" },
];

/* ══════════════════════════════════════════════════════════════
 * E) ANIME SUB VARIADOS — estructura fenix / ver:
 * ══════════════════════════════════════════════════════════════ */
const POOL_SUB: Entrada[] = [
  { id: "animexin", nombre: "AnimeXin", baseUrl: "https://animexin.com", idioma: "sub", firma: "anime" },
  { id: "animexd-net", nombre: "AnimeXD", baseUrl: "https://animexd.net", idioma: "sub", firma: "anime" },
  { id: "animexd-xyz", nombre: "AnimeXD xyz", baseUrl: "https://animexd.xyz", idioma: "sub", firma: "anime" },
  { id: "ankanime", nombre: "AnkAnime", baseUrl: "https://ankanime.com", idioma: "sub", firma: "anime" },
  { id: "animeonlinenl", nombre: "AnimeOnlineNL", baseUrl: "https://animeonline.nl", idioma: "sub", firma: "anime" },
  { id: "anime360", nombre: "Anime360", baseUrl: "https://anime360.to", idioma: "sub", firma: "anime" },
  { id: "animeyout", nombre: "AnimeYouT", baseUrl: "https://animeyout.com", idioma: "sub", firma: "anime" },
  { id: "doramasyon", nombre: "Doramasyon", baseUrl: "https://doramasyon.com", idioma: "sub", firma: "anime" },
  { id: "jkanimes", nombre: "JKanimes", baseUrl: "https://jkanimes.com", idioma: "sub", firma: "anime" },
  { id: "animeflv-tube", nombre: "AnimeFLVTube", baseUrl: "https://animeflvtube.com", idioma: "sub", firma: "anime" },
  { id: "animesupremo", nombre: "AnimeSupremo", baseUrl: "https://animesupremo.com", idioma: "sub", firma: "anime" },
  { id: "animeoni", nombre: "AnimeOni", baseUrl: "https://animeoni.com", idioma: "sub", firma: "anime" },
  { id: "animemovil-tv", nombre: "AnimeMovil tv", baseUrl: "https://animemovil.tv", idioma: "sub", firma: "anime" },
  { id: "vostfree", nombre: "VostFree", baseUrl: "https://vostfree.com", idioma: "sub", firma: "anime" },
  { id: "animecom", nombre: "AnimeCom", baseUrl: "https://animecom.com", idioma: "sub", firma: "anime" },
  { id: "nanime", nombre: "Nanime", baseUrl: "https://nanime.tv", idioma: "sub", firma: "anime" },
  { id: "animemf", nombre: "AnimeMF", baseUrl: "https://animemf.com", idioma: "sub", firma: "anime" },
  { id: "animevost", nombre: "AnimeVost", baseUrl: "https://animevost.org", idioma: "sub", firma: "anime" },
];

/* ── PLANTILLAS ─────────────────────────────────────────────── */

/** Plantilla AnimeFLV: /?s= · /anime/{slug} · /{slug}-{ep} */
function scraperFlv(e: Entrada): Scraper {
  const BASE = e.baseUrl.replace(/\/$/, "");
  return fabricarScraper({
    id: e.id,
    nombre: e.nombre,
    baseUrl: BASE,
    idioma: e.idioma,
    rutaBuscar: (q) => `${BASE}/?s=${encodeURIComponent(q)}`,
    rutaAnime: (slug) => `${BASE}/anime/${slug}`,
    rutaEpisodio: (slug, ep) => `${BASE}/${slug}-${ep}`,
  });
}

/** Plantilla Fenix: /?s= · /anime/{slug} · /ver/{slug}/{ep} */
function scraperFenix(e: Entrada): Scraper {
  const BASE = e.baseUrl.replace(/\/$/, "");
  return fabricarScraper({
    id: e.id,
    nombre: e.nombre,
    baseUrl: BASE,
    idioma: e.idioma,
    rutaBuscar: (q) => `${BASE}/?s=${encodeURIComponent(q)}`,
    rutaAnime: (slug) => `${BASE}/anime/${slug}`,
    rutaEpisodio: (slug, ep) => `${BASE}/ver/${slug}/${ep}`,
  });
}

/** Todos los scrapers del superpool (dedup por id). Entren en
 *  ESPERA: la ultraronda los sondea y el health-check activa en
 *  caliente los que respondan con contenido real. */
export function scrapersSuperpool(): Scraper[] {
  const vistos = new Set<string>();
  const salida: Scraper[] = [];
  const meter = (s: Scraper) => {
    if (!s || vistos.has(s.id)) return;
    vistos.add(s.id);
    salida.push(s);
  };
  // A) DooPlay masivo
  for (const e of POOL_DOOPLAY_MASIVO) meter(fabricarDooplay({ id: e.id, nombre: e.nombre, baseUrl: e.baseUrl, idioma: e.idioma }));
  // B) Clones AnimeFLV
  for (const e of POOL_ANIMEFLV) meter(scraperFlv(e));
  // C) Clones Fenix
  for (const e of POOL_FENIX) meter(scraperFenix(e));
  // D) Anime latino
  for (const e of POOL_LATINO) meter(scraperFlv(e));
  // E) Anime sub variados
  for (const e of POOL_SUB) meter(scraperFenix(e));
  return salida;
}

/** Entradas para sincronizar fuentes.json (firma para el
 *  health-check: la que DEBE aparecer en el HTML para activar). */
export function entradasSuperpool(): Entrada[] {
  return [...POOL_DOOPLAY_MASIVO, ...POOL_ANIMEFLV, ...POOL_FENIX, ...POOL_LATINO, ...POOL_SUB];
}

/** Total de dominios del superpool (para logs). */
export const TOTAL_SUPERPOOL =
  POOL_DOOPLAY_MASIVO.length +
  POOL_ANIMEFLV.length +
  POOL_FENIX.length +
  POOL_LATINO.length +
  POOL_SUB.length;
