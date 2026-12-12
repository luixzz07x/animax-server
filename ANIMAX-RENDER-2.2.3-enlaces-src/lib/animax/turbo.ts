// ─────────────────────────────────────────────────────────────
// ANIMAX · MOTOR TURBO — Índice invertido 100 % en RAM.
//
// El desafío: buscar y reproducir en < 30 ms como los plugins
// "encuentra-lo-todo". La clave (misma que Megaplugin/Seekee):
// NUNCA tocar red ni disco en el camino caliente. Aquí TODO el
// catálogo (títulos, géneros, fuentes, portadas) vive en Maps de
// RAM y la consulta es pura aritmética sobre enteros:
//
//   · Índice de TOKENS      — palabra → docs ("frieren" → [12,587])
//   · Índice de PREFIJOS    — "frie" → docs (autocompletado 0 ms)
//   · Índice de TRIGRAMAS   — tolerancia a errores ("freren" ✓)
//   · Distancia de Levenshtein acotada para verificación final
//   · Ranking estilo BM25 simplificado + señales propias
//     (nº de fuentes, idioma latino, popularidad AniList, frescura)
//
// Arranque: instrumentation.ts precarga TODO el índice al boot
// (797 animes ≈ 40 ms; 100 000 ≈ 2 s). Refresco incremental cada
// 60 s + invalidación en caliente desde indexarAnime() → el índice
// RAM siempre refleja a la DB sin tocarla para buscar.
// ─────────────────────────────────────────────────────────────

import { db } from "@/lib/db";
import { normalizarTitulo, numeroTemporada, sinMarcadorTemporada } from "./http";
import { esTituloBasura, limpiarTitulo, mejorIdioma, slugDeduplicado } from "./dedupe";
import type { AnimeCard, AnimeFuenteRef, Idioma } from "./types";

/* ═══════════════════════════════════════════════════════════
 * TIPOS DEL DOCUMENTO TURBO
 * ═══════════════════════════════════════════════════════════ */

export interface DocTurbo {
  /** posición en docs[] (estable durante la vida del índice) */
  i: number;
  slug: string;
  titulo: string;
  tituloNorm: string;
  /** tokens del título normalizado (sin stopwords) */
  tokens: string[];
  portada: string;
  portadaHD: string | null;
  sinopsis: string | null;
  sinopsisEs: string | null;
  generos: string[];
  estado: string | null;
  totalEpisodios: number;
  idioma: Idioma;
  tipo: string | null;
  anilistId: number | null;
  puntuacion: number | null;
  anio: number | null;
  anioNum: number;
  fuentes: AnimeFuenteRef[];
  actualizado: number;
  /** trigramas del título (para jaccard de errores tipográficos) */
  trigramaSet: string[];
}

export interface ResultadoTurbo extends AnimeCard {
  disponible: boolean;
  anilistId?: number;
  puntuacion?: number;
  anio?: number;
  /** ms que tardó la consulta (transparencia del motor) */
  msMotor: number;
}

interface EstadoTurbo {
  docs: DocTurbo[];
  porSlug: Map<string, number>;
  indiceTokens: Map<string, Set<number>>;
  indicePrefijo: Map<string, Set<number>>;
  indiceTrigramas: Map<string, Set<number>>;
  /** señales de frescura/popularidad para el ranking */
  listo: boolean;
  calentando: boolean;
  bootMs: number;
  docsCount: number;
  fuentesCount: number;
  tokensCount: number;
  trigramasCount: number;
  ultimaSync: Date;
  ultimaConsultaMs: number;
  consultasTotales: number;
  /** presupuesto de CPU por consulta: jamás exceder 25 ms */
  hitsInstantaneos: number;
  refrescos: number;
}

/* Singleton global: sobrevive a HMR de Next dev */
const g = globalThis as unknown as { __animaxTurbo?: EstadoTurbo };

function estado(): EstadoTurbo {
  if (!g.__animaxTurbo) {
    g.__animaxTurbo = {
      docs: [],
      porSlug: new Map(),
      indiceTokens: new Map(),
      indicePrefijo: new Map(),
      indiceTrigramas: new Map(),
      listo: false,
      calentando: false,
      bootMs: 0,
      docsCount: 0,
      fuentesCount: 0,
      tokensCount: 0,
      trigramasCount: 0,
      ultimaSync: new Date(0),
      ultimaConsultaMs: 0,
      consultasTotales: 0,
      hitsInstantaneos: 0,
      refrescos: 0,
    };
  }
  return g.__animaxTurbo;
}

/* ═══════════════════════════════════════════════════════════
 * TOKENIZACIÓN (idéntica semántica a normalizarTitulo)
 * ═══════════════════════════════════════════════════════════ */

const STOPWORDS = new Set([
  "the", "a", "an", "of", "no", "wa", "wo", "ni", "de", "la", "el",
  "los", "las", "en", "y", "o", "to", "ga", "da", "na",
]);

function tokenizar(tituloNorm: string): string[] {
  const crudos = tituloNorm.split(/[\s\-_:,.·!?;']+/).filter(Boolean);
  const out: string[] = [];
  for (const t of crudos) {
    if (t.length < 2 || STOPWORDS.has(t)) continue;
    out.push(t);
  }
  return out;
}

function trigramas(s: string): string[] {
  const limpio = ` ${s} `;
  const out: string[] = [];
  for (let i = 0; i + 3 <= limpio.length; i++) out.push(limpio.slice(i, i + 3));
  return out;
}

/** Prefijos crecientes de un token: "frieren" → fri, frie, frien, friere… */
function prefijosDe(token: string): string[] {
  const out: string[] = [];
  const max = Math.min(token.length, 7);
  for (let l = 3; l <= max; l++) out.push(token.slice(0, l));
  return out;
}

/* ═══════════════════════════════════════════════════════════
 * CONSTRUCCIÓN / ACTUALIZACIÓN DEL ÍNDICE
 * ═══════════════════════════════════════════════════════════ */

function añadirDocAIndices(e: EstadoTurbo, d: DocTurbo): void {
  for (const t of d.tokens) {
    let s = e.indiceTokens.get(t);
    if (!s) {
      s = new Set();
      e.indiceTokens.set(t, s);
    }
    s.add(d.i);
    for (const p of prefijosDe(t)) {
      let sp = e.indicePrefijo.get(p);
      if (!sp) {
        sp = new Set();
        e.indicePrefijo.set(p, sp);
      }
      sp.add(d.i);
    }
  }
  for (const tg of d.trigramaSet) {
    let s = e.indiceTrigramas.get(tg);
    if (!s) {
      s = new Set();
      e.indiceTrigramas.set(tg, s);
    }
    s.add(d.i);
  }
}

function quitarDocDeIndices(e: EstadoTurbo, d: DocTurbo): void {
  for (const t of d.tokens) {
    e.indiceTokens.get(t)?.delete(d.i);
    for (const p of prefijosDe(t)) e.indicePrefijo.get(p)?.delete(d.i);
  }
  for (const tg of d.trigramaSet) e.indiceTrigramas.get(tg)?.delete(d.i);
}

export type FilaIndice = {
  slug: string;
  titulo: string;
  portada: string | null;
  portadaHD: string | null;
  sinopsis: string | null;
  sinopsisEs: string | null;
  generos: string;
  estado: string | null;
  totalEpisodios: number;
  idioma: string;
  tipo: string | null;
  anilistId: number | null;
  puntuacion: number | null;
  anio: number | null;
  actualizado: Date;
  fuentes: { fuente: string; slugLocal: string; url: string | null; idioma: string }[];
};

function docDesdeFila(
  fila: FilaIndice,
  i: number
): DocTurbo {
  const tituloLimpio = limpiarTitulo(fila.titulo || "") || fila.titulo;
  const tituloNorm = normalizarTitulo(tituloLimpio);
  const fuentes: AnimeFuenteRef[] = fila.fuentes.map((f) => ({
    fuente: f.fuente,
    nombre: f.fuente,
    slugLocal: f.slugLocal,
    url: f.url || undefined,
    idioma: (f.idioma === "latino" || f.idioma === "dual" ? f.idioma : "sub") as Idioma,
  }));
  const generos = fila.generos ? fila.generos.split(",").map((x) => x.trim()).filter(Boolean) : [];
  return {
    i,
    slug: fila.slug,
    titulo: tituloLimpio,
    tituloNorm,
    tokens: tokenizar(tituloNorm),
    portada: fila.portadaHD || fila.portada || "",
    portadaHD: fila.portadaHD,
    sinopsis: fila.sinopsis,
    sinopsisEs: fila.sinopsisEs,
    generos,
    estado: fila.estado,
    totalEpisodios: fila.totalEpisodios,
    idioma: (fila.idioma === "latino" || fila.idioma === "dual" ? fila.idioma : "sub") as Idioma,
    tipo: fila.tipo,
    anilistId: fila.anilistId,
    puntuacion: fila.puntuacion,
    anio: fila.anio,
    anioNum: fila.anio ?? 0,
    fuentes,
    actualizado: fila.actualizado.getTime(),
    trigramaSet: trigramas(tituloNorm),
  };
}

/** Precarga completa del índice desde SQLite a RAM.
 *  797 docs ≈ 40 ms · 100 000 docs ≈ 2 s. Solo al arrancar. */
export async function calentarTurbo(): Promise<{ docs: number; fuentes: number; ms: number }> {
  const e = estado();
  if (e.calentando) return { docs: e.docsCount, fuentes: e.fuentesCount, ms: e.bootMs };
  e.calentando = true;
  const t0 = Date.now();
  try {
    const filas = (await db.anime.findMany({
      include: { fuentes: true },
      orderBy: { actualizado: "desc" },
    })) as unknown as FilaIndice[];
    // reconstrucción atómica: se construye aparte y se intercambia
    const nuevo: EstadoTurbo = {
      ...e,
      docs: [],
      porSlug: new Map(),
      indiceTokens: new Map(),
      indicePrefijo: new Map(),
      indiceTrigramas: new Map(),
    };
    let fuentes = 0;
    for (const fila of filas) {
      if (esTituloBasura(fila.titulo)) continue;
      const d = docDesdeFila(fila, nuevo.docs.length);
      nuevo.docs.push(d);
      nuevo.porSlug.set(d.slug, d.i);
      añadirDocAIndices(nuevo, d);
      fuentes += d.fuentes.length;
    }
    nuevo.docsCount = nuevo.docs.length;
    nuevo.fuentesCount = fuentes;
    nuevo.tokensCount = nuevo.indiceTokens.size;
    nuevo.trigramasCount = nuevo.indiceTrigramas.size;
    nuevo.bootMs = Date.now() - t0;
    nuevo.ultimaSync = new Date();
    nuevo.listo = true;
    nuevo.refrescos++;
    g.__animaxTurbo = nuevo;
    console.log(
      `[turbo] índice caliente: ${nuevo.docsCount} animes · ${fuentes} fuentes · ` +
        `${nuevo.tokensCount} tokens · ${nuevo.trigramasCount} trigramas · ${nuevo.bootMs} ms`
    );
    return { docs: nuevo.docsCount, fuentes, ms: nuevo.bootMs };
  } catch (err) {
    console.log("[turbo] calentamiento falló:", (err as Error).message);
    return { docs: 0, fuentes: 0, ms: 0 };
  } finally {
    e.calentando = false;
  }
}

/** Refresco INCREMENTAL: solo filas tocadas desde la última sync.
 *  Lo llama el job de 10 min y el interval de 60 s. */
export async function refrescarTurbo(): Promise<{ cambiados: number; ms: number }> {
  const e = estado();
  if (!e.listo) {
    await calentarTurbo();
    return { cambiados: 0, ms: 0 };
  }
  const t0 = Date.now();
  try {
    const desde = e.ultimaSync;
    const filas = (await db.anime.findMany({
      where: { actualizado: { gt: desde } },
      include: { fuentes: true },
    })) as unknown as FilaIndice[];
    let cambiados = 0;
    for (const fila of filas) {
      if (esTituloBasura(fila.titulo)) continue;
      const previo = e.porSlug.get(fila.slug);
      if (previo !== undefined) {
        const viejo = e.docs[previo];
        quitarDocDeIndices(e, viejo);
        const nuevoDoc = docDesdeFila(fila, previo);
        e.docs[previo] = nuevoDoc;
        añadirDocAIndices(e, nuevoDoc);
      } else {
        const d = docDesdeFila(fila, e.docs.length);
        e.docs.push(d);
        e.porSlug.set(d.slug, d.i);
        añadirDocAIndices(e, d);
        e.docsCount++;
      }
      cambiados++;
    }
    if (cambiados > 0) {
      e.fuentesCount = e.docs.reduce((n, d) => n + d.fuentes.length, 0);
      e.tokensCount = e.indiceTokens.size;
      e.trigramasCount = e.indiceTrigramas.size;
    }
    e.ultimaSync = new Date();
    e.refrescos++;
    return { cambiados, ms: Date.now() - t0 };
  } catch {
    return { cambiados: 0, ms: Date.now() - t0 };
  }
}

/** Invalidación EN CALIENTE desde indexarAnime(): el doc entra a
 *  RAM en el mismo instante en que se escribe a la DB. 0 consultas. */
export function turboUpsertTarjeta(tarjeta: AnimeCard): void {
  try {
    const e = estado();
    if (!e.listo) return;
    const tituloLimpio = limpiarTitulo(tarjeta.titulo || "");
    if (!tituloLimpio || esTituloBasura(tituloLimpio)) return;
    const slug =
      tarjeta.slug && tarjeta.slug.startsWith("ded:")
        ? tarjeta.slug
        : slugDeduplicado(tituloLimpio);
    const previo = e.porSlug.get(slug);
    if (previo !== undefined) {
      const d = e.docs[previo];
      quitarDocDeIndices(e, d);
      // merge de fuentes nuevas
      const existentes = new Set(d.fuentes.map((f) => `${f.fuente}:${f.slugLocal}`));
      for (const f of tarjeta.fuentes) {
        if (!existentes.has(`${f.fuente}:${f.slugLocal}`)) d.fuentes.push(f);
      }
      d.titulo = tituloLimpio;
      d.tituloNorm = normalizarTitulo(tituloLimpio);
      d.tokens = tokenizar(d.tituloNorm);
      d.trigramaSet = trigramas(d.tituloNorm);
      d.portada = d.portadaHD || tarjeta.portada || d.portada;
      d.sinopsis = tarjeta.sinopsis || d.sinopsis;
      d.generos = tarjeta.generos?.length ? tarjeta.generos : d.generos;
      d.estado = tarjeta.estado || d.estado;
      d.totalEpisodios = Math.max(d.totalEpisodios, tarjeta.totalEpisodios ?? 0);
      d.idioma = mejorIdioma(d.fuentes);
      d.tipo = d.tipo || tarjeta.tipo || null;
      d.actualizado = Date.now();
      añadirDocAIndices(e, d);
    } else {
      const d: DocTurbo = {
        i: e.docs.length,
        slug,
        titulo: tituloLimpio,
        tituloNorm: normalizarTitulo(tituloLimpio),
        tokens: tokenizar(normalizarTitulo(tituloLimpio)),
        portada: tarjeta.portada || "",
        portadaHD: null,
        sinopsis: tarjeta.sinopsis || null,
        sinopsisEs: null,
        generos: tarjeta.generos || [],
        estado: tarjeta.estado || null,
        totalEpisodios: tarjeta.totalEpisodios ?? 0,
        idioma: tarjeta.idioma,
        tipo: tarjeta.tipo || null,
        anilistId: tarjeta.anilistId ?? null,
        puntuacion: null,
        anio: tarjeta.anio ?? null,
        anioNum: tarjeta.anio ?? 0,
        fuentes: [...tarjeta.fuentes],
        actualizado: Date.now(),
        trigramaSet: trigramas(normalizarTitulo(tituloLimpio)),
      };
      e.docs.push(d);
      e.porSlug.set(d.slug, d.i);
      añadirDocAIndices(e, d);
      e.docsCount++;
    }
  } catch {
    /* el índice RAM es best-effort: la DB manda */
  }
}

export function turboListo(): boolean {
  return estado().listo;
}

/* ═══════════════════════════════════════════════════════════
 * LECTURA INSTANTÁNEA (reemplaza queries a Prisma en caliente)
 * ═══════════════════════════════════════════════════════════ */

/** Fuentes de un anime por slug — 0 ms (antes: leerIndice → SQLite). */
export function fuentesTurbo(slug: string): { refs: AnimeFuenteRef[]; titulo: string } | null {
  const e = estado();
  const i = e.porSlug.get(slug);
  if (i === undefined) return null;
  const d = e.docs[i];
  return { refs: d.fuentes, titulo: d.titulo };
}

/** Doc completo por slug (para el detalle turbo). */
export function docTurbo(slug: string): DocTurbo | null {
  const e = estado();
  const i = e.porSlug.get(slug);
  return i === undefined ? null : e.docs[i];
}

/* ═══════════════════════════════════════════════════════════
 * MOTOR DE BÚSQUEDA — el corazón de los < 30 ms
 * ═══════════════════════════════════════════════════════════ */

/** Levenshtein acotado: devuelve 99 si supera maxDist (barato). */
function levenshteinAcotado(a: string, b: string, maxDist: number): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > maxDist) return 99;
  const va = Array.from(a);
  const vb = Array.from(b);
  let prev = new Array(vb.length + 1);
  let cur = new Array(vb.length + 1);
  for (let j = 0; j <= vb.length; j++) prev[j] = j;
  for (let i = 1; i <= va.length; i++) {
    cur[0] = i;
    let filaMin = cur[0];
    for (let j = 1; j <= vb.length; j++) {
      const costo = va[i - 1] === vb[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + costo);
      if (cur[j] < filaMin) filaMin = cur[j];
    }
    if (filaMin > maxDist) return 99; // poda: ya imposible
    const tmp = prev;
    prev = cur;
    cur = tmp;
  }
  return prev[vb.length];
}

export interface OpcionesBusquedaTurbo {
  idioma?: Idioma;
  tipo?: string;
  genero?: string;
  limite?: number;
  /** incluir fichas sin fuentes (anilist:) en los resultados */
  incluirSinFuentes?: boolean;
}

/** BÚSQUEDA TURBO. Pura RAM: tokens + prefijos + trigramas +
 *  Levenshtein acotado + ranking. Nunca toca red ni disco. */
export function buscarTurbo(q: string, op: OpcionesBusquedaTurbo = {}): {
  resultados: ResultadoTurbo[];
  ms: number;
  estrategia: string;
} {
  const t0 = Date.now();
  const e = estado();
  const qn = normalizarTitulo(q || "").trim();
  const limite = op.limite ?? 24;
  if (!qn || qn.length < 2 || e.docs.length === 0) {
    return { resultados: [], ms: Date.now() - t0, estrategia: "vacío" };
  }

  const qTokens = tokenizar(qn);
  const candidatos = new Map<number, number>(); // docIdx → puntaje base
  let estrategia = "token";

  /* 1 · COINCIDENCIA EXACTA Y DIRECTA SOBRE TÍTULO NORMALIZADO */
  for (let i = 0; i < e.docs.length; i++) {
    const tn = e.docs[i].tituloNorm;
    if (!tn) continue;
    if (tn === qn) candidatos.set(i, 1000);
    else if (tn.startsWith(qn)) candidatos.set(i, (candidatos.get(i) ?? 0) + 500);
    else if (qn.length >= 3 && tn.includes(qn)) candidatos.set(i, (candidatos.get(i) ?? 0) + 300);
  }

  /* 2 · TOKENS (AND primero): docs que contienen TODAS las palabras */
  if (qTokens.length > 0) {
    const setsPorToken: Set<number>[] = [];
    for (const t of qTokens) {
      const exactos = e.indiceTokens.get(t);
      if (exactos && exactos.size > 0) {
        setsPorToken.push(exactos);
        continue;
      }
      // token desconocido → probar como PREFIJO ("frie" → "frieren")
      const porPrefijo = e.indicePrefijo.get(t.slice(0, Math.min(t.length, 7)));
      if (porPrefijo && porPrefijo.size > 0) {
        setsPorToken.push(porPrefijo);
        continue;
      }
      setsPorToken.push(new Set());
    }
    // intersección AND
    if (setsPorToken.every((s) => s.size > 0)) {
      let base = setsPorToken[0];
      for (let k = 1; k < setsPorToken.length; k++) {
        let otro = setsPorToken[k];
        if (base.size > otro.size) {
          const tmp = base;
          base = otro;
          otro = tmp;
        }
        const interseccion = new Set<number>();
        for (const i of base) if (otro.has(i)) interseccion.add(i);
        base = interseccion;
      }
      for (const i of base) {
        // 60 por token cubierto + bonus por rareza (token corto = más común)
        const puntos = qTokens.reduce((n, t) => n + 60 + Math.min(t.length, 8), 0);
        candidatos.set(i, (candidatos.get(i) ?? 0) + puntos);
      }
    } else if (qTokens.length > 1) {
      // OR parcial: al menos la mitad de los tokens
      const conteo = new Map<number, number>();
      for (const s of setsPorToken) {
        for (const i of s) conteo.set(i, (conteo.get(i) ?? 0) + 1);
      }
      const umbral = Math.ceil(qTokens.length / 2);
      for (const [i, n] of conteo) {
        if (n >= umbral) candidatos.set(i, (candidatos.get(i) ?? 0) + n * 40);
      }
    }
  }

  /* 3 · ERRORES TIPOGRÁFICOS (trigramas + Levenshtein) si faltan resultados */
  if (candidatos.size < 8 && qn.length >= 4) {
    estrategia = candidatos.size > 0 ? "token+fuzzy" : "fuzzy";
    const qTrigramas = trigramas(qn);
    const qSet = new Set(qTrigramas);
    const solapes = new Map<number, number>();
    for (const tg of qTrigramas) {
      const docs = e.indiceTrigramas.get(tg);
      if (!docs) continue;
      for (const i of docs) solapes.set(i, (solapes.get(i) ?? 0) + 1);
    }
    const minSolape = Math.max(2, Math.floor(qTrigramas.length * 0.45));
    const verificaciones: { i: number; solape: number }[] = [];
    for (const [i, solape] of solapes) {
      if (solape >= minSolape) verificaciones.push({ i, solape });
    }
    verificaciones.sort((a, b) => b.solape - a.solape);
    const maxDist = qn.length >= 7 ? 2 : 1;
    for (const { i, solape } of verificaciones.slice(0, 200)) {
      const d = e.docs[i];
      const dist = levenshteinAcotado(qn, d.tituloNorm, maxDist);
      if (dist <= maxDist) {
        candidatos.set(i, (candidatos.get(i) ?? 0) + 220 - dist * 40);
      } else if (d.tokens.length > 0) {
        // ¿algún token individual está a 1-2 ediciones? ("freren" → "frieren")
        for (const t of qTokens) {
          if (d.tokens.some((dt) => levenshteinAcotado(t, dt, maxDist) <= maxDist)) {
            candidatos.set(i, (candidatos.get(i) ?? 0) + 90 + solape);
            break;
          }
        }
      }
      if (Date.now() - t0 > 20) break; // presupuesto: jamás pasar de 20 ms aquí
    }
  }

  /* 4 · RANKING FINAL con señales de calidad del catálogo */
  const ahora = Date.now();
  const puntuados: { d: DocTurbo; p: number }[] = [];
  for (const [i, base] of candidatos) {
    const d = e.docs[i];
    // filtros
    if (op.idioma === "latino" && d.idioma === "sub") continue;
    if (op.idioma === "sub" && d.idioma === "latino") continue;
    if (op.tipo && d.tipo !== op.tipo && !d.generos.some((g) => g.toLowerCase() === op.tipo)) continue;
    if (op.genero && !d.generos.some((g) => g.toLowerCase() === op.genero!.toLowerCase())) continue;
    const disponible = d.fuentes.length > 0;
    if (!disponible && !op.incluirSinFuentes) continue;
    let p = base;
    p += Math.min(d.fuentes.length, 8) * 6; // multi-fuente = robusto
    p += d.idioma === "latino" ? 24 : d.idioma === "dual" ? 14 : 0; // prioridad latino (UX ANIMAX)
    p += (d.puntuacion ?? 0) * 0.4; // popularidad AniList
    if (d.totalEpisodios > 0) p += 8;
    if (!disponible) p -= 120; // fichas oficiales sin fuentes van detrás
    const horas = (ahora - d.actualizado) / 3_600_000;
    if (horas < 24) p += 10 - Math.min(horas, 10); // frescura
    puntuados.push({ d, p });
  }
  puntuados.sort((a, b) => b.p - a.p);

  const resultados: ResultadoTurbo[] = puntuados.slice(0, limite).map(({ d }) => ({
    titulo: d.titulo,
    slug: d.slug,
    portada: d.portada,
    sinopsis: d.sinopsisEs || d.sinopsis || undefined,
    generos: d.generos,
    estado: d.estado || undefined,
    totalEpisodios: d.totalEpisodios,
    idioma: mejorIdioma(d.fuentes),
    tipo: d.tipo || undefined,
    fuentes: d.fuentes,
    disponible: d.fuentes.length > 0,
    anilistId: d.anilistId ?? undefined,
    puntuacion: d.puntuacion ?? undefined,
    anio: d.anio ?? undefined,
    msMotor: 0,
  }));

  const ms = Date.now() - t0;
  e.ultimaConsultaMs = ms;
  e.consultasTotales++;
  return { resultados, ms, estrategia };
}

/** SUGERENCIAS INSTANTÁNEAS para el dropdown del header (prefijos). */
export function sugerenciasTurbo(q: string, limite = 8): {
  sugerencias: { titulo: string; slug: string; portada: string; idioma: Idioma; totalEpisodios: number }[];
  ms: number;
} {
  const t0 = Date.now();
  const e = estado();
  const qn = normalizarTitulo(q || "").trim();
  if (!qn || qn.length < 2 || e.docs.length === 0) return { sugerencias: [], ms: Date.now() - t0 };
  const { resultados } = buscarTurbo(q, { limite, incluirSinFuentes: false });
  return {
    sugerencias: resultados.map((r) => ({
      titulo: r.titulo,
      slug: r.slug,
      portada: r.portada,
      idioma: r.idioma,
      totalEpisodios: r.totalEpisodios ?? 0,
    })),
    ms: Date.now() - t0,
  };
}

/** Catálogo TURBO: filtros por idioma/tipo/género SIN texto. 0 ms. */
export function catalogoTurbo(op: OpcionesBusquedaTurbo = {}): { resultados: ResultadoTurbo[]; ms: number } {
  const t0 = Date.now();
  const e = estado();
  const limite = op.limite ?? 60;
  const ahora = Date.now();
  const margen72h = ahora - 72 * 3_600_000;
  const candidatas = e.docs
    .filter((d) => {
      if (op.idioma === "latino" && d.idioma === "sub") return false;
      if (op.idioma === "sub" && d.idioma === "latino") return false;
      if (op.tipo && d.tipo !== op.tipo && !d.generos.some((g) => g.toLowerCase() === op.tipo)) return false;
      if (op.genero && !d.generos.some((g) => g.toLowerCase() === op.genero!.toLowerCase())) return false;
      if (d.fuentes.length === 0) return false;
      // regla de disponibilidad del índice: sin episodios solo si es reciente
      if (d.totalEpisodios === 0 && d.actualizado < margen72h) return false;
      return true;
    })
    .sort((a, b) => b.actualizado - a.actualizado)
    .slice(0, limite);
  return {
    resultados: candidatas.map((d) => ({
      titulo: d.titulo,
      slug: d.slug,
      portada: d.portada,
      sinopsis: d.sinopsisEs || d.sinopsis || undefined,
      generos: d.generos,
      estado: d.estado || undefined,
      totalEpisodios: d.totalEpisodios,
      idioma: mejorIdioma(d.fuentes),
      tipo: d.tipo || undefined,
      fuentes: d.fuentes,
      disponible: true,
      anilistId: d.anilistId ?? undefined,
      puntuacion: d.puntuacion ?? undefined,
      anio: d.anio ?? undefined,
      msMotor: 0,
    })),
    ms: Date.now() - t0,
  };
}

/** Géneros con conteo desde RAM (antes: findMany de TODA la tabla). */
export function generosTurbo(): { nombre: string; total: number }[] {
  const e = estado();
  const conteo = new Map<string, number>();
  for (const d of e.docs) {
    if (d.fuentes.length === 0) continue;
    for (const g of d.generos) {
      const g2 = g.trim();
      if (g2) conteo.set(g2, (conteo.get(g2) || 0) + 1);
    }
  }
  return [...conteo.entries()]
    .map(([nombre, total]) => ({ nombre, total }))
    .sort((a, b) => b.total - a.total);
}

/** Estado del motor para /api/v1/turbo/estado (transparencia total). */
export function estadisticasTurbo() {
  const e = estado();
  return {
    listo: e.listo,
    bootMs: e.bootMs,
    docs: e.docsCount,
    fuentes: e.fuentesCount,
    tokens: e.tokensCount,
    trigramas: e.trigramasCount,
    prefijos: e.indicePrefijo.size,
    ultimaSync: e.ultimaSync.toISOString(),
    ultimaConsultaMs: e.ultimaConsultaMs,
    consultasTotales: e.consultasTotales,
    refrescos: e.refrescos,
    ramEstimadaMb: Math.round((e.docsCount * 2.4 + e.trigramasCount * 0.06 + e.tokensCount * 0.05) * 10) / 10,
  };
}
