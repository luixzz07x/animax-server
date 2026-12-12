// ─────────────────────────────────────────────────────────────
// ANIMAX · PUENTE RED ↔ APP (la "red viva" de fuentes)
// ------------------------------------------------------------
// El daemon descubridor (mini-services/red · puerto 3034) barre
// el catálogo mega (src/lib/animax/red/catalogo.ts · 2000+ domi-
// nios) + los dominios que COSECHA de los enlaces de los sitios
// vivos, valida cada dominio por su firma de contenido y
// persiste los vivos en db/red-nodos.json.
//
// ESTE módulo es el puente: lee ese archivo (caché por mtime),
// fabrica un Scraper por cada dominio vivo con su plantilla
// (dooplay | flv | fenix) y los ofrece a registro.ts para que
// entren a la búsqueda paralela EN CALIENTE — sin reiniciar.
//
// Además aprende los dominios vivos en la whitelist de hosts
// (db/hosts-aprendidos.json) para que el proxy de streaming
// pueda resolver los embeds que sirvan desde su propio dominio.
// ─────────────────────────────────────────────────────────────

import fs from "fs";
import path from "path";
import { fabricarDooplay } from "../scrapers/dooplay";
import { fabricarScraper } from "../scrapers/fabrica";
import { aprenderHosts } from "../hosts";
import { entradasSuperpool } from "../scrapers/superpool";
import type { Scraper, Idioma } from "../types";
import { CATALOGO_RED, TOTAL_CATALOGO } from "./catalogo";
import fuentesJson from "../fuentes.json";

/* ── Estructura del archivo del daemon (subconjunto usado) ── */

interface NodoVivo {
  id: string;
  dominio: string;
  baseUrl: string;
  nombre: string;
  familia: string;
  idioma: "latino" | "sub" | "dual";
  plantilla: "dooplay" | "flv" | "fenix";
  firma: string;
  estado: "vivo" | "lento";
  latenciaMs: number;
  verificadoEn: number;
  descubiertoPor: "catalogo" | "enlaces";
}

interface EstadoRedArchivo {
  vivos?: NodoVivo[];
  stats?: {
    barridos?: number;
    sondadosTotal?: number;
    vivosTotales?: number;
    descubiertosEnlaces?: number;
    ultimoBarrido?: number;
    arrancadoEn?: number;
  };
  actualizado?: number;
}

const ARCHIVO = path.join(process.cwd(), "db", "red-nodos.json");

/* ── Hosts ya cubiertos por fuentes.json + superpool (no duplicar) ── */

function hostsConocidos(): Set<string> {
  const set = new Set<string>();
  try {
    const fuentes = fuentesJson as { fuentes?: { baseUrl?: string }[] };
    for (const f of fuentes.fuentes ?? []) {
      try {
        if (f.baseUrl) set.add(new URL(f.baseUrl).hostname.replace(/^www\./, ""));
      } catch { /* baseUrl rara */ }
    }
  } catch { /* sin config */ }
  for (const e of entradasSuperpool()) {
    try {
      set.add(new URL(e.baseUrl).hostname.replace(/^www\./, ""));
    } catch { /* baseUrl rara */ }
  }
  return set;
}

/* ── Lectura con caché por mtime (re-leída al cambiar el archivo) ── */

let cache: { vivos: NodoVivo[]; stats: EstadoRedArchivo["stats"]; actualizado: number } | null = null;
let mtimeCache = 0;
let hostsEnsenados = new Set<string>();

function leerRed(): { vivos: NodoVivo[]; stats: EstadoRedArchivo["stats"]; actualizado: number } {
  try {
    const st = fs.statSync(ARCHIVO);
    if (cache && st.mtimeMs === mtimeCache) return cache;
    mtimeCache = st.mtimeMs;
    const datos = JSON.parse(fs.readFileSync(ARCHIVO, "utf8")) as EstadoRedArchivo;
    const vivos = (datos.vivos ?? []).filter(
      (v) => v && typeof v.dominio === "string" && /^https?:\/\//.test(v.baseUrl ?? "")
    );
    cache = { vivos, stats: datos.stats ?? {}, actualizado: datos.actualizado ?? 0 };
    // Aprende dominios NUEVOS en la whitelist del proxy de streaming
    const nuevos: string[] = [];
    for (const v of vivos) {
      if (!hostsEnsenados.has(v.dominio)) {
        hostsEnsenados.add(v.dominio);
        nuevos.push(v.baseUrl);
      }
    }
    if (nuevos.length > 0) aprenderHosts(nuevos);
    return cache;
  } catch {
    return { vivos: [], stats: {}, actualizado: 0 };
  }
}

/* ── Fabricación de scrapers por plantilla ── */

function idiomaValido(i: NodoVivo["idioma"]): Idioma {
  return i === "latino" || i === "sub" || i === "dual" ? i : "sub";
}

function scraperDe(v: NodoVivo): Scraper | null {
  const BASE = v.baseUrl.replace(/\/$/, "");
  try {
    if (v.plantilla === "dooplay") {
      return fabricarDooplay({ id: v.id, nombre: v.nombre, baseUrl: BASE, idioma: idiomaValido(v.idioma) });
    }
    const esFenix = v.plantilla === "fenix";
    return fabricarScraper({
      id: v.id,
      nombre: v.nombre,
      baseUrl: BASE,
      idioma: idiomaValido(v.idioma),
      rutaBuscar: (q) => `${BASE}/?s=${encodeURIComponent(q)}`,
      rutaAnime: (slug) => `${BASE}/anime/${slug}`,
      rutaEpisodio: (slug, ep) =>
        esFenix ? `${BASE}/ver/${slug}/${ep}` : `${BASE}/${slug}-${ep}`,
    });
  } catch {
    return null;
  }
}

/* ══════════════════════════════════════════════════════════════
 * API PÚBLICA DEL PUENTE
 * ══════════════════════════════════════════════════════════════ */

/** Máximo de fuentes de la red que entran a cada búsqueda paralela:
 *  el resto queda de reserva (la ultraronda las rota). */
const MAX_RED_POR_BUSQUEDA = 40;

/** Scrapers de los dominios VIVOS de la red (ordenados por salud:
 *  vivos antes que lentos, menor latencia primero). `limit` recorta
 *  la lista para no saturar la búsqueda paralela. */
export function scrapersRed(limit = MAX_RED_POR_BUSQUEDA): Scraper[] {
  const { vivos } = leerRed();
  if (vivos.length === 0) return [];
  const conocidos = hostsConocidos();
  const ordenados = [...vivos].sort((a, b) => {
    if (a.estado !== b.estado) return a.estado === "vivo" ? -1 : 1;
    if (a.latenciaMs !== b.latenciaMs) return a.latenciaMs - b.latenciaMs;
    return b.verificadoEn - a.verificadoEn;
  });
  const salida: Scraper[] = [];
  const vistos = new Set<string>();
  for (const v of ordenados) {
    if (salida.length >= limit) break;
    if (conocidos.has(v.dominio)) continue; // ya cubierto por fuentes/superpool
    if (vistos.has(v.id)) continue;
    vistos.add(v.id);
    const s = scraperDe(v);
    if (s) salida.push(s);
  }
  return salida;
}

/** Nombres legibles id → nombre de los vivos (para NOMBRES). */
export function nombresRed(): Record<string, string> {
  const { vivos } = leerRed();
  return Object.fromEntries(vivos.map((v) => [v.id, v.nombre] as [string, string]));
}

/** Dominios VIVOS de la red (vivos + lentos, minúsculas). Lo usa
 *  registro.ts para PODAR de MODULOS los scrapers de la red cuyo
 *  dominio ya no aparece en red-nodos.json (caído/ausente). */
export function dominiosVivosRed(): Set<string> {
  const { vivos } = leerRed();
  return new Set(vivos.map((v) => v.dominio.toLowerCase()));
}

/** Estado resumido para el panel de Ajustes y /api/v1/red. */
export function estadoRed(): {
  catalogo: number;
  vivos: number;
  latinos: number;
  subs: number;
  duales: number;
  descubiertos: number;
  lento: number;
  actualizado: number;
  familias: number;
  barridos: number;
  sondadosTotal: number;
  topVivos: { dominio: string; nombre: string; idioma: string; latenciaMs: number; estado: string; descubiertoPor: string }[];
} {
  const { vivos, stats, actualizado } = leerRed();
  const familias = new Set(vivos.map((v) => v.familia));
  return {
    catalogo: TOTAL_CATALOGO,
    vivos: vivos.length,
    latinos: vivos.filter((v) => v.idioma === "latino").length,
    subs: vivos.filter((v) => v.idioma === "sub").length,
    duales: vivos.filter((v) => v.idioma === "dual").length,
    descubiertos: stats?.descubiertosEnlaces ?? 0,
    lento: vivos.filter((v) => v.estado === "lento").length,
    actualizado,
    familias: familias.size,
    barridos: stats?.barridos ?? 0,
    sondadosTotal: stats?.sondadosTotal ?? 0,
    topVivos: vivos
      .sort((a, b) => a.latenciaMs - b.latenciaMs)
      .slice(0, 24)
      .map((v) => ({
        dominio: v.dominio,
        nombre: v.nombre,
        idioma: v.idioma,
        latenciaMs: v.latenciaMs,
        estado: v.estado,
        descubiertoPor: v.descubiertoPor,
      })),
  };
}

/** Total del catálogo candidato (para logs/UI). */
export const TOTAL_RED_CATALOGO = TOTAL_CATALOGO;

/** Dispara un barrido extra del daemon (best-effort, 3 s de espera). */
export async function barrirRed(lote = 60): Promise<{ ok: boolean; nuevosVivos?: number; vivos?: number }> {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 12_000);
    try {
      const r = await fetch(`http://127.0.0.1:3034/barrido?lote=${lote}`, {
        signal: ctrl.signal,
      });
      const j = (await r.json()) as { ok?: boolean; nuevosVivos?: number; vivos?: number };
      return { ok: Boolean(j.ok), nuevosVivos: j.nuevosVivos, vivos: j.vivos };
    } finally {
      clearTimeout(t);
    }
  } catch {
    return { ok: false };
  }
}
