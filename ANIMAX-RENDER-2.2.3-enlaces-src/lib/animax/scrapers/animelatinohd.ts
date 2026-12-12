// ANIMAX · AnimeLatinoHD (animelatinohd.net) — audio latino.
// Dominio vivo 2026-11-20: .net (el .com da 403).
// Listado principal en /latinos (catálogo doblado).
import { fabricarScraper } from "./fabrica";
import type { Scraper } from "../types";

const scraper: Scraper = fabricarScraper({
  id: "animelatinohd",
  nombre: "AnimeLatinoHD",
  baseUrl: "https://animelatinohd.net",
  idioma: "latino",
  rutaBuscar: (q) => `https://animelatinohd.net/latinos?q=${encodeURIComponent(q)}`,
  rutaUltimos: "https://animelatinohd.net/",
  rutaAnime: (slug) => `https://animelatinohd.net/latino/${slug}`,
  rutaEpisodio: (slug, ep) => `https://animelatinohd.net/ver/${slug}/${ep}`,
  selectores: { tarjeta: "article, .card, .anime", imagen: "img", enlace: "a" },
});

export default scraper;
