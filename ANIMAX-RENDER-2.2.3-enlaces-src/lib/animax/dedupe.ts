// ─────────────────────────────────────────────────────────────
// ANIMAX · Deduplicación multi-fuente.
// "Jujutsu Kaisen" en 6 fuentes → UNA tarjeta con 6 referencias.
// Clave: título normalizado (sin acentos/puntuación/season-suffix).
// v4 · CLAVE CANÓNICA DE PELÍCULA: la misma movie con distinto título
//  en cada fuente ("One Piece Gold" / "One Piece Gold: La película" /
//  "One Piece Película 13: Gold" / "Stampede"↔"Estampida") se fusiona
//  en UNA tarjeta, SIN tocar series (una película nunca absorbe a la
//  serie madre ni viceversa).
// ─────────────────────────────────────────────────────────────

import tuningJson from "./fuentes.json";
import { normalizarTitulo, numeroTemporada, sinMarcadorTemporada } from "./http";
import { aliasExacto } from "./alias";
import { entradasSuperpool } from "./scrapers/superpool";
import type { AnimeCard, AnimeFuenteRef, EpisodioFeed, Idioma } from "./types";

const CFG = tuningJson as unknown as {
  fuentes: { id: string; grupo: string }[];
};

/** Grupo de idioma de cada fuente según fuentes.json:
 *  "latino" (solo latino) · "dual" (latino+sub) · "sub" (solo sub).
 *  SUPERPOOL: los dominios nuevos también aportan su grupo (si no,
 *  un sitio latino del pool caería a "sub" por defecto). */
const GRUPO: Record<string, string> = Object.fromEntries([
  ...CFG.fuentes.map((f) => [f.id, f.grupo] as [string, string]),
  ...entradasSuperpool().map((e) => [e.id, e.idioma] as [string, string]),
]);

/** Clave de deduplicación CONSCIENTE DE TEMPORADAS (v5).
 *  FIX «Rent a Girlfriend»: normalizarTitulo borra «… 2»/«… 3rd
 *  Season»/«… Temporada 2», así que TODAS las temporadas caían en la
 *  MISMA clave y el usuario siempre acababa en otra temporada distinta
 *  a la que eligió. Ahora la temporada EXPLÍCITA del título forma parte
 *  de la clave: «Rent a Girlfriend 2» = «Rent a Girlfriend 2nd Season»
  * = «Rent a Girlfriend Temporada 2» (mismísima ficha, se fusionan entre
 *  fuentes) pero NUNCA se fusiona con «Rent a Girlfriend» (T1) ni con
 *  la T3. Packs («T1 y T2») quedan sin marca (0) y se fusionan con la
 *  ficha genérica, como siempre. */
export function claveDeduplicada(titulo: string): string {
  const base = normalizarTitulo(titulo);
  if (!base) return "";
  const t = numeroTemporada(titulo);
  return t > 0 ? `${base}#t${t}` : base;
}

export function slugDeduplicado(titulo: string): string {
  return `ded:${claveDeduplicada(titulo)}`;
}

/** Grupo de fuentes.json de una fuente ("latino" | "dual" | "sub"). */
export function grupoDeFuente(idFuente: string): string {
  return GRUPO[idFuente] || "sub";
}

/** Idioma efectivo de una referencia de fuente: combina lo que declara el
 *  scraper con el GRUPO de fuentes.json (animeflv/tioanime/monoschinos son
 *  grupo "dual" = llevan latino Y sub; los grupos "latino" y "peliculas"
 *  llevan doblaje — FIX: antes "peliculas" caía a "sub"). */
export function idiomaEfectivoRef(f: { fuente: string; idioma: Idioma }): Idioma {
  const grupo = GRUPO[f.fuente];
  if (f.idioma === "latino") return "latino";
  if (f.idioma === "dual" || grupo === "dual") return "dual";
  if (grupo === "latino" || grupo === "peliculas") return "latino";
  return "sub";
}

/** Mejor idioma de un anime a partir de sus fuentes: "latino" si alguna
 *  fuente del grupo latino lo lleva, "dual" si además hay sub, si no "sub".
 *  Esto corrige el bug del idioma tomado de la primera/última fuente. */
export function mejorIdioma(refs: { fuente: string; idioma: Idioma }[]): Idioma {
  let tieneLatino = false;
  let tieneSub = false;
  for (const f of refs) {
    const efi = idiomaEfectivoRef(f);
    if (efi === "latino") tieneLatino = true;
    else if (efi === "dual") {
      tieneLatino = true;
      tieneSub = true;
    } else tieneSub = true;
  }
  if (tieneLatino && tieneSub) return "dual";
  if (tieneLatino) return "latino";
  return "sub";
}

/** Deduplica una lista de tarjetas provenientes de varias fuentes. */
/** ¿La ficha A (la guardada) es preferible a la B (la nueva)? Se usa al
 *  fusionar variantes del mismo título: la temporada real ("-2016" o sin
 *  sufijo) debe imponerse a "ona"/"especial"/"recap". */
function esFichaPreferible(actual: string, nueva: string): boolean {
  const menor = /(^|[-_])(ona|especial|recap|recapitulo|oav|pelicula)([-_]|$)/i.test(actual);
  const real = /(^|[-_])(19|20)\d{2}([-_]|$)/.test(nueva) || !/(^|[-_])(ona|especial|recap|recapitulo|oav)([-_]|$)/i.test(nueva);
  return !menor || !real;
}

/** Fusiona `nueva` dentro de `base` (fuentes unidas, mejor idioma y
 *  metadatos rellenados). La primera fuente de base decide la ficha. */
function fusionarEn(base: AnimeCard, nueva: AnimeCard): void {
  const existentes = new Set(base.fuentes.map((f) => `${f.fuente}:${f.slugLocal}`));
  for (const f of nueva.fuentes) {
    if (!existentes.has(`${f.fuente}:${f.slugLocal}`)) {
      base.fuentes.push(f);
      existentes.add(`${f.fuente}:${f.slugLocal}`);
    }
  }
  base.idioma = mejorIdioma(base.fuentes);
  base.tipo = base.tipo || nueva.tipo;
  base.sinopsis = base.sinopsis || nueva.sinopsis;
  base.generos = base.generos.length ? base.generos : nueva.generos;
  base.estado = base.estado || nueva.estado;
  base.totalEpisodios = Math.max(base.totalEpisodios ?? 0, nueva.totalEpisodios ?? 0) || undefined;
  base.portada = base.portada || nueva.portada;
  base.episodioReciente = Math.max(base.episodioReciente ?? 0, nueva.episodioReciente ?? 0) || undefined;
  base.anio = base.anio ?? nueva.anio;
  base.puntuacion = base.puntuacion ?? nueva.puntuacion;
  base.formato = base.formato ?? nueva.formato;
  base.disponible = base.disponible || nueva.disponible;
  if (!esFichaPreferible(base.fuentes[0]?.slugLocal ?? "", nueva.fuentes[0]?.slugLocal ?? "")) {
    const [mejor, ...resto] = base.fuentes;
    const otros = base.fuentes.slice(1).filter(
      (f) => `${f.fuente}:${f.slugLocal}` !== `${mejor.fuente}:${mejor.slugLocal}`
    );
    base.fuentes = [mejor, ...otros];
  }
}

// ── CLAVE CANÓNICA DE PELÍCULA (anti-duplicados v4) ─────────

/** Clave de película: título normalizado SIN decoradores que las webs
 *  hispanas añaden a las movies: "la película", "película 13", "movie",
 *  artículos sueltos al final ("One Piece Gold la"), y números cortos
 *  sueltos ("One Piece 13 Gold" → "one piece gold"). */
function clavePelicula(titulo: string): string {
  let c = normalizarTitulo(titulo)
    // "pelicula 13" / "movie 14" / "film 3" con número pegado
    .replace(/\b(pelicula|movie|film)\s*\d{1,2}\b/g, " ")
    // números cortos sueltos (13, 14…) — solo de 1-2 dígitos y no pegados
    // a letras ("3d2y" NO se toca)
    .replace(/\b\d{1,2}\b/g, " ");
  // artículo final suelto tras quitar "película" ("one piece gold la")
  c = c.replace(/\s+(la|el|los|las|the|a|del|de|un|una)\s*$/g, " ");
  c = c.replace(/\s+/g, " ").trim();
  // FIX v5: si el número de película era el IDENTIFICADOR (estaba al
  // final del título: "Detective Conan Movie 2"), se conserva como
  // marcador — antes se borraba y la Movie 2 se fusionaba con la 3.
  if (c) {
    const t = (titulo || "").toLowerCase();
    const m = t.match(/\b(pelicula|movie|film)\s*(\d{1,2})\s*$/);
    if (m) c = `${c} #m${parseInt(m[2], 10)}`;
  }
  return c;
}

/** ¿Es una PELÍCULA/ESPECIAL (o una ficha con pocos episodios)? Solo las
 *  fichas peli-like participan en la fusión por clave canónica — así una
 *  película jamás absorbe a la serie madre (eps > 3 = serie). */
function esFichaPeliLike(t: AnimeCard): boolean {
  if (t.tipo === "pelicula" || t.formato === "MOVIE" || t.formato === "SPECIAL" || t.formato === "OVA") return true;
  return (t.totalEpisodios ?? 0) <= 3;
}

/** Grupo canónico de una ficha peli-like: su clave de película (y su
 *  variante SIN ESPACIOS — "Rent-a-Girlfriend" normaliza a "rentagirlfriend")
 *  + las claves de su ANILLO DE ALIAS EXACTO. Solo alias EXACTOS — nunca
 *  por substring, para que las películas de una franquicia no hereden el
 *  alias de la serie y se fusionen TODAS entre sí. */
function grupoCanonicoPeli(titulo: string): string[] {
  const claves = new Set<string>();
  // v5: las claves canónicas heredan la TEMPORADA del título para que
  // "Rent a Girlfriend 2" (en) se fusione con "Kanojo, Okarishimasu 2"
  // (romaji) PERO no con las demás temporadas de la franquicia.
  const temp = numeroTemporada(titulo);
  const marca = temp > 0 ? ` #t${temp}` : "";
  const base = temp > 0 ? sinMarcadorTemporada(titulo) || titulo : titulo;
  const añadir = (s: string): void => {
    const c = clavePelicula(s);
    if (!c) return;
    const cT = temp > 0 ? `${c}${marca}` : c;
    if (cT && cT.length >= 4) claves.add(cT);
    const ns = cT.replace(/\s+/g, "");
    if (ns && ns.length >= 4) claves.add(ns);
  };
  añadir(base);
  // Anillo directo + anillo de los miembros del anillo (prof. 2)
  const anillo1 = aliasExacto(base);
  for (const miembro of [base, ...anillo1]) añadir(miembro);
  for (const miembro of anillo1) {
    for (const anillo2 of aliasExacto(miembro)) añadir(anillo2);
  }
  return [...claves];
}

/** PASO ANTI-DUPLICADOS de películas: fusiona fichas PELI-LIKE de la
 *  misma película ("Film: Gold" = "Gold: La película" = "Película 13:
 *  Gold"; "Stampede" = "Estampida"). Los grupos se UNEN si comparten
 *  cualquier clave canónica (union-find), y el dueño del grupo final es
 *  la ficha con MÁS FUENTES. Las series (eps > 3) jamás participan. */
export function deduplicarPeliculas<T extends AnimeCard>(tarjetas: T[]): T[] {
  const orden = [...tarjetas];
  const peli = orden
    .map((t, idx) => ({ t: (t as unknown) as AnimeCard, idx }))
    // Participan las PELÍCULAS/especiales (protege a las series) y
    // también las fichas con ANILLO DE ALIAS EXACTO ("Kanojo S1 y S2"
    // ↔ "Rent a Girlfriend T1 y T2" — mismo contenido, distinto título
    // según la fuente/franquicia que lo indexó). v5: el alias se busca
    // sobre el título SIN marcador de temporada.
    .filter(
      ({ t }) =>
        esFichaPeliLike(t) || aliasExacto(sinMarcadorTemporada(t.titulo)).length > 0
    );
  if (peli.length < 2) return orden;

  // 1) Grupo inicial por canon = min(claves del grupo).
  const grupos = new Map<string, { t: AnimeCard; idx: number }[]>();
  for (const p of peli) {
    const claves = grupoCanonicoPeli(p.t.titulo);
    if (claves.length === 0) continue;
    const canon = [...claves].sort()[0];
    const arr = grupos.get(canon) ?? [];
    arr.push(p);
    grupos.set(canon, arr);
  }

  // 2) UNION-FIND: grupos que comparten ALGUNA clave se unen.
  const padre = new Map<string, string>();
  for (const canon of grupos.keys()) padre.set(canon, canon);
  const find = (x: string): string => {
    let r = x;
    while (padre.get(r) !== r) r = padre.get(r) as string;
    return r;
  };
  const claveAGrupos = new Map<string, Set<string>>();
  for (const [canon, miembros] of grupos) {
    for (const m of miembros) {
      for (const clave of grupoCanonicoPeli(m.t.titulo)) {
        const s = claveAGrupos.get(clave) ?? new Set<string>();
        s.add(canon);
        claveAGrupos.set(clave, s);
      }
    }
  }
  for (const canons of claveAGrupos.values()) {
    const arr = [...canons];
    for (let i = 1; i < arr.length; i++) {
      const ra = find(arr[0]);
      const rb = find(arr[i]);
      if (ra !== rb) padre.set(rb, ra);
    }
  }

  // 3) Reagrupar por raíz y fusionar (dueño = más fuentes).
  const raices = new Map<string, { t: AnimeCard; idx: number }[]>();
  for (const [canon, miembros] of grupos) {
    const raiz = find(canon);
    const arr = raices.get(raiz) ?? [];
    arr.push(...miembros);
    raices.set(raiz, arr);
  }
  const idxMuertos = new Set<number>();
  for (const miembros of raices.values()) {
    if (miembros.length < 2) continue;
    const dueño = [...miembros].sort((a, b) => b.t.fuentes.length - a.t.fuentes.length)[0];
    for (const m of miembros) {
      if (m.idx === dueño.idx || idxMuertos.has(m.idx) || idxMuertos.has(dueño.idx)) continue;
      fusionarEn(dueño.t, m.t);
      idxMuertos.add(m.idx);
    }
  }
  return orden.filter((_, idx) => !idxMuertos.has(idx));
}

// ── TÍTULOS BASURA (mueble de las webs mal parseado) ────────
// Algunas fuentes scrapean el mobiliario de la página como si fuera el
// título: "X ⭐ 0.0 (0) 📅 Finalizado Ver Anime", "Próximamente",
// "3Finalizado", "Actualizado hasta el ep. 6"… Son tarjetas-ghost que
// DUPLICAN animes reales y ensucian catálogo/tendencias/búsqueda.

const PATRONES_BASURA: RegExp[] = [
  /actualizado hasta/i,
  /^pr[oó]ximamente$/i,
  /^ver (anime|online|m[aá]s|ahora)$/i,
  /^subiendo$/i,
  /^(\d+\s*)?(finalizado|en emisi[oó]n)$/i,
  /^en emisi[oó]n$/i,
];

/** ¿Es un título-mueble sin valor (tarjeta fantasma)? */
export function esTituloBasura(titulo: string): boolean {
  const t = (titulo || "").trim();
  if (t.length < 3) return true;
  if (!/[a-záéíóúñà-ÿ぀-ヿ一-龯]/i.test(t)) return true; // sin letras
  if (PATRONES_BASURA.some((p) => p.test(t))) return true;
  // "X ⭐ 0.0 (0) 📅 Finalizado Ver Anime" → el mueble pegado tras ⭐/score
  if (/[\u2190-\u21ff\u2b00-\u2bff\u{1f000}-\u{1faff}]|\b\d\.\d \(\d\)/u.test(t)) return true;
  return false;
}

/** Limpia un título con mueble pegado: "Frieren ⭐ 0.0 (0) 📅 Finalizado
 *  Ver Anime" → "Frieren". Devuelve "" si tras limpiar no queda nada. */
export function limpiarTitulo(titulo: string): string {
  let t = (titulo || "").trim();
  // corta en el primer marcador de mueble
  const cortes = [
    t.search(/[\u2190-\u21ff\u2b00-\u2bff\u{1f000}-\u{1faff}]/u),
    t.search(/\b\d\.\d \(\d\)/),
    t.search(/\s+(Ver Anime|Ver Online|Actualizado hasta)\b/i),
  ].filter((i) => i > 0);
  if (cortes.length > 0) t = t.slice(0, Math.min(...cortes)).trim();
  // sufijos sueltos del corte ("… 00", "… Finalizado")
  t = t
    .replace(/\s+00\s*$/g, "")
    .replace(/\s+(finalizado|en emisi[oó]n)\s*$/gi, "")
    .trim();
  return esTituloBasura(t) ? "" : t;
}

export function deduplicar(tarjetas: AnimeCard[]): AnimeCard[] {
  const mapa = new Map<string, AnimeCard>();
  for (const bruto of tarjetas) {
    // TÍTULOS BASURA: se limpian ("Frieren ⭐ 0.0…" → "Frieren") y si
    // tras limpiar no queda título útil, la tarjeta se descarta.
    const limpio = limpiarTitulo(bruto.titulo || "");
    if (!limpio) continue;
    const t: AnimeCard = limpio === bruto.titulo ? bruto : { ...bruto, titulo: limpio };
    if (!t.titulo || !t.fuentes?.length) continue;
    // v5 · clave CONSCIENTE DE TEMPORADA: cada temporada es una ficha
    // independiente (fix «siempre me manda a otro Rent a Girlfriend»).
    const clave = claveDeduplicada(t.titulo);
    if (!clave) continue;
    const prev = mapa.get(clave);
    if (!prev) {
      mapa.set(clave, {
        ...t,
        slug: slugDeduplicado(t.titulo),
        idioma: t.idioma,
        fuentes: [...t.fuentes],
      });
      continue;
    }
    // Fusionar fuentes (sin duplicar la misma fuente+slugLocal)
    const existentes = new Set(prev.fuentes.map((f) => `${f.fuente}:${f.slugLocal}`));
    for (const f of t.fuentes) {
      if (!existentes.has(`${f.fuente}:${f.slugLocal}`)) {
        prev.fuentes.push(f);
        existentes.add(`${f.fuente}:${f.slugLocal}`);
      }
    }
    // FASE REPRODUCCIÓN TOTAL: si la nueva entrada es la TEMPORADA REAL
    // (slugLocal con año p. ej. "-2016" o sin sufijo) y la guardada es una
    // variante menor ("ona", "especial", "recap"), la real va PRIMERO — la
    // primera fuente decide de qué ficha se piden episodios/servidores.
    if (!esFichaPreferible(prev.fuentes[0]?.slugLocal ?? "", t.fuentes[0]?.slugLocal ?? "")) {
      const [mejor] = t.fuentes;
      const resto = prev.fuentes.filter((f) => `${f.fuente}:${f.slugLocal}` !== `${mejor.fuente}:${mejor.slugLocal}`);
      prev.fuentes = [mejor, ...resto];
    }
    prev.idioma = mejorIdioma(prev.fuentes);
    prev.tipo = prev.tipo || t.tipo;
    prev.sinopsis = prev.sinopsis || t.sinopsis;
    prev.generos = prev.generos.length ? prev.generos : t.generos;
    prev.estado = prev.estado || t.estado;
    prev.totalEpisodios = Math.max(prev.totalEpisodios ?? 0, t.totalEpisodios ?? 0);
    prev.portada = prev.portada || t.portada;
    prev.episodioReciente = Math.max(prev.episodioReciente ?? 0, t.episodioReciente ?? 0);
  }
  // PASO 2 · anti-duplicados de películas ("Gold" x3, "Stampede"↔
  // "Estampida"…): clave canónica con protección de series.
  return deduplicarPeliculas([...mapa.values()]);
}

/** Ordena resultados por relevancia de la búsqueda (incluye las fuentes).
 *  `alias` = términos equivalentes (p. ej. "kanojo okarishimasu" cuando
 *  el usuario buscó "rent a girlfriend"): la coincidencia con cualquiera
 *  de ellos puntúa igual que la original. */
export function ordenarPorRelevancia(
  q: string,
  tarjetas: AnimeCard[],
  alias: string[] = []
): AnimeCard[] {
  const qn = normalizarTitulo(q);
  const claves = [qn, ...alias.map(normalizarTitulo)].filter(Boolean);
  const puntuar = (t: AnimeCard): number => {
    const tn = normalizarTitulo(t.titulo);
    let p = 0;
    for (const c of claves) {
      if (tn === c) {
        p += 100;
        break;
      }
      if (tn.startsWith(c)) {
        p = Math.max(p, 60);
        break;
      }
      if (tn.includes(c)) p = Math.max(p, 30);
    }
    p += Math.min(t.fuentes.length, 6) * 2; // más fuentes = más relevante
    // PRIORIDAD LATINO: lo doblado/dual siempre por delante del sub puro
    if (t.idioma === "latino") p += 30;
    else if (t.idioma === "dual") p += 18;
    return p;
  };
  return [...tarjetas].sort((a, b) => puntuar(b) - puntuar(a));
}

/** Ordena tarjetas con PRIORIDAD LATINO (latino > dual > sub) y, dentro de
 *  cada grupo, mantiene el orden relativo previo (estable). */
export function ordenarPorIdioma<T extends { idioma: Idioma }>(lista: T[]): T[] {
  const pref = (i: Idioma) => (i === "latino" ? 0 : i === "dual" ? 1 : 2);
  return [...lista].sort((a, b) => pref(a.idioma) - pref(b.idioma));
}

/** Deduplica también el feed de episodios (mismo anime en 2 fuentes) y
 *  ordena LATINO primero (dentro de cada grupo mantiene el orden original).
 *  v2: si el mismo anime+episodio aparece en una fuente SUB y en otra
 *  LATINO, GANA la latino (antes se quedaba la primera que llegara). */
export function deduplicarFeed(feed: EpisodioFeed[]): EpisodioFeed[] {
  const mapa = new Map<string, EpisodioFeed>();
  const pref = (i: Idioma) => (i === "latino" ? 0 : i === "dual" ? 1 : 2);
  for (const e of feed) {
    // v5: el feed también distingue temporadas (S2 ep 5 ≠ S1 ep 5).
    const clave = `${claveDeduplicada(e.titulo)}#${e.numero}`;
    const prev = mapa.get(clave);
    if (!prev) {
      mapa.set(clave, e);
    } else if (pref(e.idioma as Idioma) < pref(prev.idioma as Idioma)) {
      mapa.set(clave, e); // la variante latina sustituye a la sub
    }
  }
  return ordenarPorIdioma([...mapa.values()]);
}

/** FUSIÓN POR ANILIST ID — la misma película/franquicia con distinto
 *  título en cada fuente ("One Piece Film: Gold" vs "One Piece Gold:
 *  La película" vs "One Piece Película 13: Gold") comparte anilistId
 *  tras cruzar con AniList: se fusionan en UNA tarjeta con todas las
 *  fuentes. Los sin anilistId se conservan tal cual. Orden original. */
export function fusionarPorAniList<T extends AnimeCard>(tarjetas: T[]): T[] {
  const salida: (T | null)[] = [...tarjetas];
  const dueño = new Map<number, number>(); // anilistId → índice del principal
  for (let i = 0; i < salida.length; i++) {
    const t = salida[i];
    const id = t?.anilistId;
    if (!id) continue;
    const j = dueño.get(id);
    if (j === undefined) {
      dueño.set(id, i);
      continue;
    }
    // Fusionar la tarjeta i DENTRO de la principal j
    const main = salida[j] as T;
    const existentes = new Set(main.fuentes.map((f) => `${f.fuente}:${f.slugLocal}`));
    for (const f of t.fuentes) {
      if (!existentes.has(`${f.fuente}:${f.slugLocal}`)) {
        main.fuentes.push(f);
        existentes.add(`${f.fuente}:${f.slugLocal}`);
      }
    }
    main.idioma = mejorIdioma(main.fuentes);
    main.portada = main.portada || t.portada;
    main.sinopsis = main.sinopsis || t.sinopsis;
    main.generos = main.generos.length ? main.generos : t.generos;
    main.estado = main.estado || t.estado;
    main.tipo = main.tipo || t.tipo;
    main.anio = main.anio ?? t.anio;
    main.puntuacion = main.puntuacion ?? t.puntuacion;
    main.formato = main.formato ?? t.formato;
    main.totalEpisodios = Math.max(main.totalEpisodios ?? 0, t.totalEpisodios ?? 0) || undefined;
    main.episodioReciente =
      Math.max(main.episodioReciente ?? 0, t.episodioReciente ?? 0) || undefined;
    salida[i] = null;
  }
  return salida.filter((t): t is T => t !== null);
}

export function refFuente(nombre: string, ref: AnimeFuenteRef): string {
  return `${nombre}·${ref.fuente}`;
}
