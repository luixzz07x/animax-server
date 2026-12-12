// ─────────────────────────────────────────────────────────────
// ANIMAX · Las 4 fuentes descubiertas analizando Seekee (nov
// 2026, capturas del usuario). Verificado ese día:
//
//   latino.solo-latino.com  → anime DOBLADO latino (joya: marca
//                             "E1-E822 doblado, E823+ subtitulado")
//   es.cuevana4br.com       → películas/series/anime
//   ver.123pelicula.com     → películas/series/anime
//   ww20.321moviesfree.com  → películas/series (ojo: prefijos
//                             wwNN rotativos)
//
// IMPORTANTE · Por qué están en "standby": las 4 usan Cloudflare
// en modo agresivo que BLOQUEA IPs de datacenter (403 incluso
// con navegador real). Funcionan desde IPs residenciales (como
// el teléfono donde corre Seekee). Por eso aquí van con
// activo:false + reanimar:true en fuentes.json: el health-check
// las sondea cada ciclo y, en cuanto ANIMAX corra en un servidor
// con IP limpia (Render/VPS/casa), SE ACTIVAN SOLAS y entran a
// la búsqueda paralela. Nunca ensucian resultados mientras están
// dormidas.
//
// Los selectores son los genéricos del motor (familia WordPress
// /?s= + iframes). Cuando estén vivas se puede afinar cada una
// con sus selectores exactos.
// ─────────────────────────────────────────────────────────────
import { fabricarScraper } from "./fabrica";
import type { Scraper } from "../types";

/** solo-latino.com — anime latino (doblaje prioritario). */
export const sololatino: Scraper = fabricarScraper({
  id: "sololatino",
  nombre: "SoloLatino",
  baseUrl: "https://latino.solo-latino.com",
  idioma: "latino",
  rutaBuscar: (q) => `https://latino.solo-latino.com/?s=${encodeURIComponent(q)}`,
  rutaUltimos: "https://latino.solo-latino.com/",
  rutaAnime: (slug) => `https://latino.solo-latino.com/anime/${slug}`,
  rutaEpisodio: (slug, ep) => `https://latino.solo-latino.com/anime/${slug}/${ep}`,
  selectores: { tarjeta: "article, .item, .card", imagen: "img", enlace: "a" },
});

/** es.cuevana4br.com — películas/series/anime (familia Cuevana). */
export const cuevana4br: Scraper = fabricarScraper({
  id: "cuevana4br",
  nombre: "Cuevana",
  baseUrl: "https://es.cuevana4br.com",
  idioma: "latino",
  rutaBuscar: (q) => `https://es.cuevana4br.com/?s=${encodeURIComponent(q)}`,
  rutaUltimos: "https://es.cuevana4br.com/",
  rutaAnime: (slug) => `https://es.cuevana4br.com/${slug}`,
  rutaEpisodio: (slug, ep) => `https://es.cuevana4br.com/${slug}/${ep}`,
  selectores: { tarjeta: "article, .item, .card", imagen: "img", enlace: "a" },
});

/** ver.123pelicula.com — películas/series/anime. */
export const pelicula123: Scraper = fabricarScraper({
  id: "pelicula123",
  nombre: "123Película",
  baseUrl: "https://ver.123pelicula.com",
  idioma: "latino",
  rutaBuscar: (q) => `https://ver.123pelicula.com/?s=${encodeURIComponent(q)}`,
  rutaUltimos: "https://ver.123pelicula.com/",
  rutaAnime: (slug) => `https://ver.123pelicula.com/${slug}`,
  rutaEpisodio: (slug, ep) => `https://ver.123pelicula.com/${slug}/${ep}`,
  selectores: { tarjeta: "article, .item, .card", imagen: "img", enlace: "a" },
});

/** ww20.321moviesfree.com — películas/series (prefijo wwNN rotativo). */
export const movies321: Scraper = fabricarScraper({
  id: "movies321",
  nombre: "321Movies",
  baseUrl: "https://ww20.321moviesfree.com",
  idioma: "latino",
  rutaBuscar: (q) => `https://ww20.321moviesfree.com/?s=${encodeURIComponent(q)}`,
  rutaUltimos: "https://ww20.321moviesfree.com/",
  rutaAnime: (slug) => `https://ww20.321moviesfree.com/${slug}`,
  rutaEpisodio: (slug, ep) => `https://ww20.321moviesfree.com/${slug}/${ep}`,
  selectores: { tarjeta: "article, .item, .card", imagen: "img", enlace: "a" },
});
