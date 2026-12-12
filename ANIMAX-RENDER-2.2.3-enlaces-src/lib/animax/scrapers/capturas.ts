// ─────────────────────────────────────────────────────────────
// ANIMAX · Candidatos standby de las capturas del usuario.
//
// Dominios encontrados por el usuario (Google "cuevana", nov-2026)
// que responden 200 pero con estructuras aún no verificadas a fondo
// desde este servidor (algunas bloquean la búsqueda a IPs de
// datacenter — en una IP limpia funcionan, v. pelisplay.cfd donde
// el usuario vio Superman en latino/castellano/VOSE).
//
// Todos van con activo:false + reanimar:true en fuentes.json:
// el health-check los sondea cada ciclo y, donde pueda leerlos,
// los activa en caliente. La búsqueda del motor genérico filtra
// por coincidencia de título → nunca ensucian resultados.
// ─────────────────────────────────────────────────────────────
import { fabricarScraper } from "./fabrica";
import type { Scraper } from "../types";

/** pelisplay.cfd — tema torofilm (el usuario vio Superman aquí con
 *  opciones LATINO/CASTELLANO/VOSE). Películas /pelicula/{slug}. */
export const pelisplay: Scraper = fabricarScraper({
  id: "pelisplay",
  nombre: "Pelisplay",
  baseUrl: "https://pelisplay.cfd",
  idioma: "latino",
  rutaBuscar: (q) => `https://pelisplay.cfd/?s=${encodeURIComponent(q)}`,
  rutaUltimos: "https://pelisplay.cfd/",
  rutaAnime: (slug) => `https://pelisplay.cfd/pelicula/${slug}`,
  rutaEpisodio: (slug, ep) => `https://pelisplay.cfd/pelicula/${slug}/${ep}`,
  selectores: { tarjeta: "article, .item, .card, li", imagen: "img", enlace: "a" },
});

/** sololatino.net — animes/series/películas latino (petición explícita
 *  del usuario para 2.2: "agrega también la página de Sololatino.net
 *  como fuente").
 *
 *  Estructura REAL verificada vía buscadores (rutas /serie/{slug} y
 *  /serie/{slug}/temporada-{t}/episodio-{n}); detrás de Cloudflare
 *  "Just a moment" desde IPs de datacenter → reanimar:true: el
 *  health-check lo sondea cada ciclo y lo activa en caliente donde la
 *  IP lo permita. La extracción de servidores usa el escáner genérico
 *  (data-src base64, iframes, vars JS, .m3u8/.mp4) — el mismo que ya
 *  resuelve streamwish/streamtape/dood en el resto de la red. */
export const sololatinonet: Scraper = fabricarScraper({
  id: "sololatinonet",
  nombre: "SoloLatino.net",
  baseUrl: "https://sololatino.net",
  idioma: "latino",
  rutaBuscar: (q) => `https://sololatino.net/?s=${encodeURIComponent(q)}`,
  rutaUltimos: "https://sololatino.net/animes",
  rutaAnime: (slug) => `https://sololatino.net/serie/${slug}`,
  rutaEpisodio: (slug, ep) => `https://sololatino.net/serie/${slug}/temporada-1/episodio-${ep}`,
  rutaEpisodioT: (slug, t, ep) => `https://sololatino.net/serie/${slug}/temporada-${t}/episodio-${ep}`,
  selectores: { tarjeta: "article, .item, .card, li", imagen: "img", enlace: "a" },
});

/** cuevana3t.pro — "Películas Gratis, Series y Anime" (búsqueda
 *  /explorar?s= verificada 200; contenido no crackeado a fondo). */
export const cuevana3t: Scraper = fabricarScraper({
  id: "cuevana3t",
  nombre: "Cuevana3T",
  baseUrl: "https://cuevana3t.pro",
  idioma: "latino",
  rutaBuscar: (q) => `https://cuevana3t.pro/explorar?s=${encodeURIComponent(q)}`,
  rutaUltimos: "https://cuevana3t.pro/",
  rutaAnime: (slug) => `https://cuevana3t.pro/${slug}`,
  rutaEpisodio: (slug, ep) => `https://cuevana3t.pro/${slug}/${ep}`,
  selectores: { tarjeta: "article, .item, .card, li", imagen: "img", enlace: "a" },
});
