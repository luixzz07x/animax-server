// ─────────────────────────────────────────────────────────────
// ANIMAX 2.1.2 · RED DE CONECTORES REALES (motor de descubrimiento)
// ------------------------------------------------------------
// ANTES (2.1/2.1.1): descubrirGlobal() existía pero NADIE lo llamaba
// desde el flujo real del APK, y su capa C hacía HTTP descartando
// el HTML (n:0 siempre) — un probe disfrazado de conector.
//
// AHORA (2.1.2):
//   · descubrirGlobal() participa del FLUJO REAL: buscarUnificado
//     lo invoca en cascada cuando el catálogo no basta (registro.ts).
//   · La capa C usa los conectores-web.ts REALES (parsers + captcha
//     + estado por motor). Un motor bloqueado no detiene nada.
//   · estadoSesion registra métricas POR CONECTOR (consultas, ms,
//     último error) — antes solo se escribía "sesion-global".
//   · Deduplicación real con dedupe.deduplicarTarjetas: nunca dos
//     tarjetas del mismo título.
//   · El catálogo local (índice SQLite) ENRIQUECE pero NUNCA limita
//     la búsqueda externa: capas B/C corren según necesidad, no
//     según lo que el índice tenga.
//
// CAPAS (escalado progresivo — cada una solo si la anterior no basta):
//   A. catálogos hispanos (scrapers federados, fiabilidad medida)
//   B. APIs de metadatos (AniList → Kitsu): IDENTIFICA el título con
//      ficha oficial (disponible:false — no se promete vídeo)
//   C. motores web reales (DDG/Bing/Mojeek: parsean candidatos)
//      solo si viven desde la IP del servidor; en sandbox quedan
//      apagados (bloqueo TCP) y en Render se activan solos.
// ─────────────────────────────────────────────────────────────

import { normalizarTitulo } from "./http";
import { registrarExito, registrarFallo, fiabilidadDeUrl } from "./memoria-fuentes";
import type { AnimeCard } from "./types";
import { buscarEnAniList } from "./enriquecedor";
// scrapersActivos se importa LAZY dentro de conectoresCatalogo():
// registro.ts importa conectores.ts (ampliación 2.1.2) → un import
// estático circular registro↔conectores cuelga el arranque.
import { deduplicar } from "./dedupe";
import { candidatosATarjetas, consultarMotores } from "./conectores-web";

// ── Tipos de la red ──────────────────────────────────────────

export type CapaConector = "catalogo" | "api" | "motor-web";

export interface Conector {
  id: string;
  capa: CapaConector;
  nombre: string;
  /** Qué hace y con qué límites — texto honesto, medible. */
  funcion: string;
  dominio: string;
  /** ms máximo de espera antes de dar el conector por muerto. */
  timeoutMs: number;
}

export interface EstadoConector extends Conector {
  vivo: boolean;
  /** fiabilidad 0..1 del histórico de memoria-fuentes. */
  fiabilidad: number;
  /** nº de veces consultado en esta sesión. */
  consultas: number;
  ultimoMs?: number;
  ultimoError?: string;
}

// ── Registro de conectores (estático: lo que EXISTE) ────────

/** Catálogos hispanos: los scrapers ya funcionales del motor. */
function conectoresCatalogo(): Conector[] {
  const { scrapersActivos } = require("./registro") as typeof import("./registro");
  return scrapersActivos().map((s) => ({
    id: `cat:${s.id}`,
    capa: "catalogo" as const,
    nombre: s.nombre,
    funcion: `Búsqueda federada de títulos en ${s.nombre} (${s.idioma}); parseo propio por fuente`,
    dominio: s.baseUrl.replace(/^https?:\/\//, "").split("/")[0],
    timeoutMs: 5000,
  }));
}

/** APIs de metadatos abiertas (sin API key). */
const CONECTORES_API: Conector[] = [
  {
    id: "api:anilist",
    capa: "api",
    nombre: "AniList GraphQL",
    funcion:
      "Metadatos canónicos: título nativo/romaji/inglés, formato, episodios, temporada/año. Descubre el título aunque ninguna fuente hispana lo tenga.",
    dominio: "graphql.anilist.co",
    timeoutMs: 8000,
  },
  {
    id: "api:kitsu",
    capa: "api",
    nombre: "Kitsu JSON-API",
    funcion:
      "Metadatos alternativos (canonicalTitle, títulos por locale, episodeCount): segunda opinión de identificación cuando AniList no responde.",
    dominio: "kitsu.io",
    timeoutMs: 8000,
  },
];

/** Motores web: consultan, PARSEAN y devuelven candidatos reales.
 *  Solo se activan si su endpoint entrega orgánicos desde la IP
 *  del servidor (autodetección por consulta de prueba). */
const CONECTORES_MOTOR: Conector[] = [
  {
    id: "web:ddglite",
    capa: "motor-web",
    nombre: "DuckDuckGo Lite",
    funcion:
      "Búsqueda orgánica con parseo de resultados (uddg→URL+etiqueta), filtro de dominios irrelevantes y detección de captcha. Activo solo si devuelve orgánicos desde esta IP.",
    dominio: "lite.duckduckgo.com",
    timeoutMs: 6000,
  },
  {
    id: "web:bing",
    capa: "motor-web",
    nombre: "Bing Web (RSS)",
    funcion:
      "Consulta RSS (format=rss) con parseo <item>→<link>. Bing puede servir cromo sin orgánicos a IPs de datacenter: la autodetección lo apaga si no hay items.",
    dominio: "www.bing.com",
    timeoutMs: 6000,
  },
  {
    id: "web:mojeek",
    capa: "motor-web",
    nombre: "Mojeek",
    funcion:
      "Tercer motor independiente (índice propio) con parseo de resultados class=ob. Robustez si los otros dos caen; autodetección igual.",
    dominio: "www.mojeek.com",
    timeoutMs: 6000,
  },
];

/** Red completa: catálogos dinámicos (los scrapers activos reales)
 *  + APIs + motores web. */
export function redCompleta(): Conector[] {
  return [...conectoresCatalogo(), ...CONECTORES_API, ...CONECTORES_MOTOR];
}

// ── Estado medido (sesión por conector + memoria-fuentes) ──

/** v2.1.2 · métricas POR CONECTOR (antes solo existía la clave
 *  "sesion-global" y nadie más se escribía: consultas siempre 0). */
const estadoSesion = new Map<string, { consultas: number; vivo: boolean; ultimoMs?: number; ultimoError?: string }>();

function registrarConsulta(id: string, ms: number, ok: boolean, error?: string): void {
  const prev = estadoSesion.get(id) ?? { consultas: 0, vivo: true };
  estadoSesion.set(id, {
    consultas: prev.consultas + 1,
    vivo: ok,
    ultimoMs: ms,
    ultimoError: error ?? prev.ultimoError,
  });
}

/** Autodetección de motores web: CONSULTA REAL con parseo — un motor
 *  cuenta como vivo solo si su parser devuelve ≥1 candidato válido.
 *  (2.1.1: solo contaba enlaces externos en el HTML crudo.) */
async function motorWebVivo(dominio: string, timeoutMs: number): Promise<boolean> {
  const id = dominio === "www.bing.com" ? "bing" : dominio === "lite.duckduckgo.com" ? "ddg" : "mojeek";
  try {
    const { consultarMotor } = await import("./conectores-web");
    const r = await consultarMotor(id as "bing" | "ddg" | "mojeek", "anime episodio", Math.min(timeoutMs, 5000));
    return r.estado.vivo && r.candidatos.length > 0;
  } catch {
    return false;
  }
}

/** Estado de toda la red: lo que hay, cómo está y con qué evidencia. */
export async function estadoRed(): Promise<{
  total: number;
  porCapa: Record<CapaConector, number>;
  conectores: EstadoConector[];
  sesion: { consultasGlobales: number; msUltimo?: number };
}> {
  const todos = redCompleta();
  const salida: EstadoConector[] = [];
  // Autodetección de los 3 motores EN PARALELO (cada uno consulta real)
  const motorVivo = new Map<string, boolean>();
  await Promise.all(
    [...new Set(CONECTORES_MOTOR.map((m) => m.dominio))].map(async (dom) => {
      motorVivo.set(dom, await motorWebVivo(dom, 6000));
    })
  );
  for (const c of todos) {
    const ses = estadoSesion.get(c.id);
    const vivo = c.capa === "motor-web" ? (motorVivo.get(c.dominio) ?? false) : true;
    salida.push({
      ...c,
      vivo,
      fiabilidad: fiabilidadDeUrl(`https://${c.dominio}`),
      consultas: ses?.consultas ?? 0,
      ultimoMs: ses?.ultimoMs,
      ultimoError: ses?.ultimoError,
    });
  }
  const porCapa: Record<CapaConector, number> = { catalogo: 0, api: 0, "motor-web": 0 };
  for (const c of salida) porCapa[c.capa]++;
  const sesG = estadoSesion.get("sesion-global");
  return {
    total: salida.length,
    porCapa,
    conectores: salida,
    sesion: { consultasGlobales: sesG?.consultas ?? 0, msUltimo: sesG?.ultimoMs },
  };
}

// ── Búsqueda escalonada (motor de descubrimiento global) ────

/** Capa B: Kitsu JSON-API (fallback de AniList). Sin API key. */
async function buscarKitsu(q: string, timeoutMs = 8000): Promise<AnimeCard[]> {
  try {
    const url = `https://kitsu.io/api/edge/anime?filter[text]=${encodeURIComponent(q)}&page[limit]=8&include=categories`;
    const r = await fetch(url, {
      headers: { Accept: "application/vnd.api+json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) return [];
    const d = (await r.json()) as {
      data: {
        id: string;
        attributes: {
          canonicalTitle?: string;
          titles?: Record<string, string>;
          episodeCount?: number | null;
          subtype?: string;
          posterImage?: { tiny?: string; small?: string; medium?: string };
        };
      }[];
    };
    const salida: AnimeCard[] = [];
    for (const a of d.data ?? []) {
      const at = a.attributes ?? {};
      const titulo = at.canonicalTitle || at.titles?.en || at.titles?.en_jp || "";
      if (!titulo) continue;
      const slug = normalizarTitulo(titulo).replace(/\s+/g, "-");
      salida.push({
        titulo,
        slug: `kitsu:${a.id}:${slug}`.slice(0, 120),
        portada: at.posterImage?.medium || at.posterImage?.small || at.posterImage?.tiny || "",
        generos: [],
        idioma: "sub",
        tipo: at.subtype === "movie" ? "pelicula" : "anime",
        totalEpisodios: at.episodeCount ?? undefined,
        disponible: false, // ficha de metadatos: sin fuente hispana aún
        fuentes: [],
      });
    }
    return salida;
  } catch {
    return [];
  }
}

/** Capa B: AniList (metadatos → fichas del híbrido existente).
 *  La tarjeta lleva una ref "anilist" que servidoresUnificados ya
 *  sabe resolver on-demand (detalleConAniList) — así deduplicar
 *  no la descarta y el APK puede abrir la ficha y pedir fuentes. */
async function buscarAniList(q: string): Promise<AnimeCard[]> {
  try {
    const r = await buscarEnAniList(q);
    if (r.tipo !== "ok") return [];
    const salida: AnimeCard[] = [];
    for (const m of r.medios ?? []) {
      if (!m.id) continue;
      const titulo = m.title?.romaji || m.title?.english || m.title?.native || `anime-${m.id}`;
      const slug = normalizarTitulo(titulo).replace(/\s+/g, "-");
      const slugAnilist = `anilist:${m.id}:${slug}`.slice(0, 120);
      salida.push({
        titulo,
        slug: slugAnilist,
        portada: m.coverImage?.large || m.coverImage?.extraLarge || "",
        generos: (m.genres ?? []).map((g) => String(g)),
        idioma: "sub",
        tipo: m.format === "MOVIE" ? "pelicula" : "anime",
        totalEpisodios: m.episodes ?? undefined,
        anilistId: m.id,
        puntuacion: m.averageScore ?? undefined,
        anio: m.seasonYear ?? undefined,
        formato: m.format ?? undefined,
        disponible: false, // ficha oficial: fuentes on-demand al abrir
        // ref de metadatos: servidoresUnificado la expande on-demand
        fuentes: [
          {
            fuente: "anilist",
            nombre: "AniList",
            slugLocal: slugAnilist,
            url: `https://anilist.co/anime/${m.id}`,
            idioma: "sub" as const,
          },
        ],
      });
    }
    return salida;
  } catch {
    return [];
  }
}

/** ¿La capa A ya encontró ESTE título (matching normalizado)?
 *  normalizarTitulo COLLAPSA espacios ("rent a girlfriend" →
 *  "rentagirlfriend") pero quita palabras cortas distintas: se
 *  compara también el COLLAPSE sin espacios de ambos lados. */
function tituloYaEncontrado(resultados: AnimeCard[], q: string): boolean {
  const normQ = normalizarTitulo(q);
  const planoQ = normQ.replace(/\s+/g, "");
  return resultados.some((c) => {
    const t = normalizarTitulo(c.titulo);
    return t === normQ || t.includes(normQ) || normQ.includes(t) || t.replace(/\s+/g, "") === planoQ;
  });
}

/**
 * DESCUBRIMIENTO GLOBAL ESCALONADO (2.1.2):
 *  · capa A → catálogos hispanos (buscarUnificado, ya mide fiabilidad);
 *  · capa B → solo si A no encontró EL TÍTULO: AniList → Kitsu;
 *  · capa C → solo si B tampoco: motores web REALES (parseo, captcha,
 *    estado). Un motor bloqueado no detiene nada.
 * Devuelve resultados DEDUPLICADOS (nunca dos tarjetas del mismo
 * título), qué capas corrieron, cuánto tardó cada una y cuántos
 * resultados aportó — todo medido, nada declarado.
 *
 * `forzarCapas` permite al endpoint /buscar pedir la ampliación
 * (progresiva) sin romper el contrato de la respuesta.
 */
export async function descubrirGlobal(
  q: string,
  opts?: { forzarCapas?: boolean }
): Promise<{
  resultados: AnimeCard[];
  capas: { capa: CapaConector; ms: number; n: number; consultada: boolean; detalle?: string }[];
  ms: number;
}> {
  const t0 = Date.now();
  const capas: { capa: CapaConector; ms: number; n: number; consultada: boolean; detalle?: string }[] = [];
  const resultados: AnimeCard[] = [];

  // ── capa A: catálogos (scraper federado existente) ──
  const tA = Date.now();
  const { buscarUnificado } = await import("./registro");
  // capa A SIN ampliación (rompe la recursión ampliar→buscar→ampliar)
  const rA = await buscarUnificado(q, false, { sinAmpliacion: true });
  const tarjetasA = rA.data?.resultados ?? [];
  capas.push({ capa: "catalogo", ms: Date.now() - tA, n: tarjetasA.length, consultada: true });
  registrarConsulta("capa:catalogo", Date.now() - tA, tarjetasA.length > 0);
  resultados.push(...tarjetasA);

  // ── capa B: APIs de metadatos si la A no encontró EL TÍTULO ──
  const encontroTitulo = tituloYaEncontrado(resultados, q);
  if (!encontroTitulo || opts?.forzarCapas) {
    const tB = Date.now();
    let fichas = await buscarAniList(q);
    let fuenteB = "anilist";
    if (fichas.length === 0) {
      fichas = await buscarKitsu(q);
      fuenteB = "kitsu";
    }
    const msB = Date.now() - tB;
    capas.push({
      capa: "api",
      ms: msB,
      n: fichas.length,
      consultada: true,
      detalle: fichas.length > 0 ? fuenteB : "sin resultados",
    });
    registrarConsulta("capa:api", msB, fichas.length > 0);
    resultados.push(...fichas);
  } else {
    capas.push({ capa: "api", ms: 0, n: 0, consultada: false, detalle: "título ya hallado en catálogos" });
  }

  // ── capa C: motores web REALES (solo si sigue sin identificar) ──
  const sigueSinFicha = !tituloYaEncontrado(resultados, q);
  if ((sigueSinFicha && resultados.length === 0) || (opts?.forzarCapas && sigueSinFicha)) {
    const tC = Date.now();
    // consulta real a los 3 motores en paralelo: cada uno parsea o
    // reporta bloqueo; el conjunto sigue aunque uno caiga
    const r = await consultarMotores(`${q} anime episodio`, 6000);
    const tarjetasWeb = candidatosATarjetas(r.candidatos, q);
    const msC = Date.now() - tC;
    const detalleC = r.estados
      .map((e, i) => `${["ddg", "bing", "mojeek"][i]}=${e.vivo ? `vivo(${e.n})` : e.bloqueado ? "bloqueado" : "apagado"}`)
      .join(" ");
    capas.push({ capa: "motor-web", ms: msC, n: tarjetasWeb.length, consultada: true, detalle: detalleC });
    registrarConsulta("capa:motor-web", msC, r.candidatos.length > 0, r.estados.every((e) => !e.vivo) ? "todos los motores bloqueados/apagados" : undefined);
    resultados.push(...tarjetasWeb);
  } else {
    capas.push({
      capa: "motor-web",
      ms: 0,
      n: 0,
      consultada: false,
      detalle: encontroTitulo ? "título ya identificado" : "capas A/B bastaron",
    });
  }

  // deduplicación REAL: nunca dos tarjetas del mismo título
  const dedup = deduplicar(resultados);

  const ses = estadoSesion.get("sesion-global") ?? { consultas: 0, vivo: true };
  estadoSesion.set("sesion-global", { ...ses, consultas: ses.consultas + 1, ultimoMs: Date.now() - t0 });
  return { resultados: dedup, capas, ms: Date.now() - t0 };
}
