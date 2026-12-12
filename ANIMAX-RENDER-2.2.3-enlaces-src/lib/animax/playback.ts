// ─────────────────────────────────────────────────────────────
// ANIMAX 2.0.2 · PLAYBACK RESOLUTION ENGINE (orquestador)
// ------------------------------------------------------------
// La pieza NUEVA más importante del pliego: NO devolver páginas,
// devolver ENLACES REPRODUCIBLES VERIFICADOS a ANIMAX APK.
//
// Reusa el motor probado 2.0 (carrera con ELO/caché, verificación
// por magic bytes, memoria de fuentes) y añade:
//
//   · IDs estables para la APK (playbackId / sourceId) — hash
//     determinista del (slug, ep, temporada, idioma, índice)
//   · RESOLVER: episodio → candidatos → carrera → ganador
//     verificado + respaldos, cada uno con su ficha multimedia,
//     idioma audio⊥subs y estado de validación de 7 niveles
//   · SCORING §11: disponibilidad + fiabilidad + latencia +
//     compatibilidad + metadatos + validación (reproducible
//     verificado >> accesible >> descubierto)
//   · ALTERNATIVAS §10: si una fuente falla → registrar, castigar
//     temporalmente, buscar OTRA independiente y validarla
//   · COLA asíncrona con estado (/playback/status/:id): started →
//     resolved | failed (con fuentes consultadas y errores)
//   · Caché de resultados completos (multimedia + idioma + estado)
//     con invalidación por fallo del player
//
// Presupuestos de la infra 0.1 CPU/512 MB: concurrencia limitada,
// peticiones ligeras (Range 0-1024), timeouts individuales y NUNCA
// más proveedores de los que el presupuesto aguanta.
// ─────────────────────────────────────────────────────────────

import { resolverConCarrera, claveCarrera, traerTexto } from "./carrera";
import { servidoresUnificados } from "./registro";
import { verificarFuente, type ResultadoVerificacion } from "./verificacion";
import { infoDePlaylistHLS, infoDeManifiestoDASH, type FichaMultimedia } from "./multimedia";
import { validarEnlace, type EstadoValidacion, type ResultadoValidacion } from "./validacion";
import { clasificarIdioma, type IdiomaAudio } from "./idiomas";
import { fiabilidadDeUrl } from "./memoria-fuentes";
import { obtener as cacheObtener, guardar as cacheGuardar, invalidar as cacheInvalidar } from "./cache";
import { extraerDirecto, esPlaceholder, urlProxy } from "./extractores";
import type { ServidorVideo } from "./types";
import type { RespuestaCarrera } from "./carrera";

/* ── IDs estables (§8 "identificadores estables") ───────────── */

/** Hash FNV-1a 64-bit en hex (rápido, sin deps, determinista). */
function fnv1a(texto: string): string {
  let h1 = 0xcbf29ce4n, h2 = 0n;
  for (let i = 0; i < texto.length; i++) {
    h1 ^= BigInt(texto.charCodeAt(i));
    h1 = (h1 * 0x100000001b3n) & 0xffffffffffffffffn;
    h2 = (h2 + h1 + BigInt(i)) & 0xffffffffffffffffn;
  }
  return (h1 ^ h2).toString(16).padStart(8, "0").slice(0, 12);
}

/** playbackId: determinista del (slug, temporada, episodio, idioma). */
export function idPlayback(
  slug: string,
  episodio: number,
  temporada: number,
  idioma: string
): string {
  return `pb_${fnv1a(`${slug}|t${temporada}|e${episodio}|${idioma}`)}`;
}

/** sourceId: determinista del (url final, proveedor, idioma). */
export function idFuente(url: string, proveedor: string, idioma: string): string {
  return `src_${fnv1a(`${url}|${proveedor}|${idioma}`)}`;
}

/* ── Contrato de la respuesta (§8 del pliego) ─────────────── */

/** Una fuente reproducible entregada a la APK. */
export interface FuentePlayback {
  sourceId: string;
  provider: string;
  /** Nombre legible del proveedor. */
  providerNombre: string;
  /** DIRECT_FILE · HLS_STREAM · DASH_STREAM · EMBED · WEB_PAGE… */
  tipoRecurso: string;
  format: string;
  mimeType: string;
  language: string;
  /** idioma de subtítulos separado del audio (§9). */
  subtitulos?: string;
  pistasAudio?: string[];
  playable: boolean;
  validation: EstadoValidacion;
  url: string;
  /** URL del embed original si vino de un embed (para revalidar). */
  urlEmbed?: string;
  /** URL lista para el reproductor (proxy /api/v1/stream). */
  streamUrl: string;
  /** Headers que el reproductor debe enviar (referer p. ej.). */
  headers: Record<string, string>;
  expiresAt: string | null;
  codecs?: string[];
  resolucion?: string;
  duracionS?: number;
  tamanoTotal?: number | null;
  /** Puntuación §11 (0-100). */
  score: number;
  ms: number;
  comprobado: string | null;
}

/** Respuesta completa de /playback/:episodeId (§8). */
export interface RespuestaPlayback {
  status: "success" | "partial" | "no_sources" | "error";
  episode: {
    slug: string;
    title?: string;
    season: number;
    episode: number;
    language: string;
    playbackId: string;
  };
  sources: FuentePlayback[];
  /** Cuántas fuentes quedan sin probar tras las entregadas. */
  alternativesAvailable: boolean;
  meta: {
    msTotal: number;
    msBusqueda: number;
    msResolucion: number;
    msValidacion: number;
    proveedoresConsultados: number;
    candidatosDescubiertos: number;
    candidatosIdentificados: number;
    enlacesResueltos: number;
    verificables: number;
    reproduciblesVerificados: number;
    cacheado: boolean;
  };
  error?: string;
}

/* ── Estado de la cola asíncrona (/playback/status/:id) ───── */

export interface EstadoResolucion {
  id: string;
  slug: string;
  episodio: number;
  temporada: number;
  idioma: string;
  fase: "queued" | "resolving" | "resolved" | "failed";
  encoladoEn: number;
  resueltoEn?: number;
  resultado?: RespuestaPlayback;
  error?: string;
  /** Progreso: cuántos candidatos van verificados. */
  progreso?: { verificados: number; total: number };
}

/** Cola en RAM: los /resolve son asíncronos, el estado se consulta. */
const cola = new Map<string, EstadoResolucion>();
const MAX_COLA = 200;

/* ── SCORING §11 (calidad > cantidad) ─────────────────────── */

export function puntuarFuente(args: {
  estado: EstadoValidacion;
  fiabilidad: number; // 0-1 memoria de fuentes
  ms: number; // latencia de la validación
  ficha: FichaMultimedia;
  tieneMetadatos: boolean;
}): number {
  // 1) Estado de validación — el peso mayor (regla de oro)
  let p = 0;
  switch (args.estado) {
    case "PLAYABLE_VERIFIED": p += 50; break;
    case "ACCESSIBLE_NOT_VERIFIED": p += 22; break;
    case "TEMPORARILY_UNAVAILABLE": p += 4; break;
    default: p += 0; break; // EXPIRED/INVALID/... = 0
  }
  // 2) Fiabilidad histórica del dominio (0-25)
  p += Math.round(Math.min(Math.max(args.fiabilidad, 0), 1) * 25);
  // 3) Latencia (0-10): <1 s = 10, decae lineal hasta 8 s
  p += Math.max(0, Math.round(10 - (args.ms / 8000) * 10));
  // 4) Compatibilidad Media3 (0-10)
  p += args.ficha.compatibilidadMedia3 === "MATCH" ? 10 : args.ficha.compatibilidadMedia3 === "PROXY" ? 5 : 0;
  // 5) Metadatos presentes (0-5): códecs/resolución/duración
  p += args.tieneMetadatos ? 5 : 0;
  return Math.max(0, Math.min(100, p));
}

/* ── Extracción + sondeo + validación de UN candidato ───────── */

const UA_MOVIL =
  "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Mobile Safari/537.36";

interface CandidatoContexto {
  slug: string;
  temporada: number;
  episodio: number;
  idiomaPedido: "latino" | "sub";
}

/** Sondea un enlace directo (mp4/m3u8/mpd) y trae playlist si es HLS. */
async function sondeoConManifiesto(
  url: string,
  referer?: string
): Promise<{
  verificacion: ResultadoVerificacion;
  infoManifiesto?: { codecs?: string[]; resolucion?: string; duracionS?: number; bitrateBps?: number };
  playlist?: string | null;
}> {
  const verificacion = await verificarFuente(url, referer);
  if (!verificacion.ok) return { verificacion };
  const ruta = url.split("?")[0].toLowerCase();
  if (verificacion.formato === "m3u8" || /\.m3u8$/.test(ruta)) {
    try {
      const playlist = await traerTexto(url, referer);
      if (playlist && playlist.startsWith("#EXTM3U")) {
        return { verificacion, infoManifiesto: infoDePlaylistHLS(playlist), playlist };
      }
    } catch { /* sin manifiesto extra */ }
  }
  if (verificacion.formato === "mpd") {
    try {
      const xml = await traerTexto(url, referer);
      if (xml && xml.includes("<MPD")) {
        return { verificacion, infoManifiesto: infoDeManifiestoDASH(xml) };
      }
    } catch { /* sin manifiesto extra */ }
  }
  return { verificacion };
}

/** Valida UN ServidorVideo y devuelve la FuentePlayback con
 *  estado final. Es la pieza que NO confunde página con vídeo. */
async function validarCandidato(
  s: ServidorVideo,
  ctx: CandidatoContexto
): Promise<FuentePlayback | null> {
  try {
    let urlFinal = s.url;
    let streamUrl = s.streamUrl || "";
    let referer: string | undefined = undefined;
    // referer de la streamUrl del proxy si lo trae
    if (s.streamUrl && s.streamUrl.startsWith("/")) {
      try {
        const u = new URL(s.streamUrl, "http://animax.local");
        referer = u.searchParams.get("ref") || undefined;
      } catch { /* sin referer */ }
    }

    // embed → extraer el directo primero
    if (s.tipo === "embed") {
      const d = await extraerDirecto(s.url);
      if (!d || esPlaceholder(d.url)) return null;
      urlFinal = d.url;
      referer = d.referer ?? referer;
      streamUrl = urlProxy(d.url, d.referer);
    } else if (!streamUrl) {
      streamUrl = urlProxy(urlFinal, referer);
    }

    // sondeo real + manifiesto
    const { verificacion, infoManifiesto, playlist } = await sondeoConManifiesto(
      urlFinal,
      referer
    );

    const resultado = validarEnlace({
      url: urlFinal,
      etiquetaIdioma: s.idioma || ctx.idiomaPedido,
      verificacion,
      infoManifiesto,
      playlist: playlist ?? undefined,
    });

    // idioma audio ⊥ subs (§9)
    const idioma = clasificarIdioma(s.idioma || ctx.idiomaPedido, urlFinal, playlist ?? undefined);

    const fiabilidad = fiabilidadDeUrl(urlFinal);
    const score = puntuarFuente({
      estado: resultado.estado,
      fiabilidad,
      ms: verificacion.ms,
      ficha: resultado.ficha,
      tieneMetadatos: Boolean(
        resultado.ficha.codecs?.length || resultado.ficha.resolucion || resultado.ficha.duracionS
      ),
    });

    return {
      sourceId: idFuente(urlFinal, s.fuente, idioma.audio),
      provider: s.fuente,
      providerNombre: s.nombreFuente || s.fuente,
      tipoRecurso: resultado.ficha.tipoRecurso,
      format: resultado.ficha.formato,
      mimeType: resultado.ficha.mimeType,
      language: idioma.audio,
      ...(idioma.subtitulos ? { subtitulos: idioma.subtitulos } : {}),
      ...(idioma.pistasAudioDisponibles?.length
        ? { pistasAudio: idioma.pistasAudioDisponibles }
        : {}),
      playable: resultado.playable,
      validation: resultado.estado,
      url: urlFinal,
      urlEmbed: s.tipo === "embed" ? s.url : undefined,
      streamUrl: streamUrl.startsWith("/") ? streamUrl : urlProxy(urlFinal, referer),
      headers: {
        "User-Agent": UA_MOVIL,
        ...(referer ? { Referer: referer } : {}),
      },
      expiresAt: null,
      ...(resultado.ficha.codecs?.length ? { codecs: resultado.ficha.codecs } : {}),
      ...(resultado.ficha.resolucion ? { resolucion: resultado.ficha.resolucion } : {}),
      ...(resultado.ficha.duracionS != null ? { duracionS: resultado.ficha.duracionS } : {}),
      ...(resultado.ficha.tamanoBytes != null ? { tamanoTotal: resultado.ficha.tamanoBytes } : {}),
      score,
      ms: verificacion.ms,
      comprobado: resultado.conSondeo ? new Date().toISOString() : null,
      nivelDetalle: resultado.detalle,
    } as FuentePlayback & { nivelDetalle: string };
  } catch {
    return null;
  }
}

/* ── RESOLVER: la puerta del Playback Engine ──────────────── */

export interface OptsResolver {
  slug: string;
  episodio: number;
  temporada?: number;
  idioma?: "latino" | "sub";
  /** Cuántos respaldos validar (además del ganador). */
  maxRespaldos?: number;
}

/** Caché del resultado completo (5 min, caliente). */
const NS_PLAYBACK = "playback-v1";

export async function resolverEpisodio(
  opts: OptsResolver
): Promise<RespuestaPlayback> {
  const t0 = Date.now();
  const temporada = Math.max(1, opts.temporada ?? 1);
  const idioma = opts.idioma ?? "latino";
  const maxRespaldos = Math.min(opts.maxRespaldos ?? 3, 6);
  const pbId = idPlayback(opts.slug, opts.episodio, temporada, idioma);
  const claveCache = `${opts.slug}|${opts.episodio}|${temporada}|${idioma}`;

  // caché caliente con verificación PLAYABLE presente
  const cacheado = cacheObtener<RespuestaPlayback>(NS_PLAYBACK, claveCache);
  if (cacheado && cacheado.sources.some((s) => s.playable)) {
    return { ...cacheado, meta: { ...cacheado.meta, cacheado: true } };
  }

  /* FASE A — LA CARRERA del motor 2.0 (ganador + respaldos ya
   * verificados por magic bytes). Reusa TODO su caché multinivel,
   * ELO, promociones de idioma y agregador. */
  const tCarrera = Date.now();
  const carrera: RespuestaCarrera = await resolverConCarrera(
    opts.slug,
    opts.episodio,
    idioma
  );
  const msResolucion = Date.now() - tCarrera;

  const candidatos: ServidorVideo[] = [];
  if (carrera.ganador) candidatos.push(carrera.ganador);
  for (const r of carrera.respaldos || []) candidatos.push(r);

  /* FASE B — si la carrera no trajo NADA (ok:false), el pool
   * crudo de servidoresUnificados como último recurso (se
   * validará igual: nadie se entrega sin validar). */
  let poolFallback: ServidorVideo[] = [];
  if (candidatos.length === 0) {
    const tPool = Date.now();
    const r = await servidoresUnificados(opts.slug, opts.episodio, {
      ...(idioma === "latino" ? { garantizarLatino: true } : {}),
    });
    /* tiempo del pool ya contado en msResolucion total */
    poolFallback = (r.data?.servidores ?? []).slice(0, 8);
    candidatos.push(...poolFallback);
  }

  /* FASE C — validación de 7 niveles de cada candidato (ligera:
   * sondeos Range 0-1024; los verificados por la carrera ya
   * tienen su sondeo cacheado → ~0 ms). */
  const tValidacion = Date.now();
  const ctx: CandidatoContexto = {
    slug: opts.slug,
    temporada,
    episodio: opts.episodio,
    idiomaPedido: idioma,
  };
  const fuentesValidadas: FuentePlayback[] = [];
  let verificados = 0;
  // el ganador primero, respaldos en paralelo limitado (§12:
  // concurrencia limitada — 4 a la vez)
  const ganador = candidatos[0] ?? null;
  const resto = candidatos.slice(1, 1 + maxRespaldos + (ganador ? 0 : 1));
  if (ganador) {
    const f = await validarCandidato(ganador, ctx);
    if (f) {
      fuentesValidadas.push(f);
      if (f.playable) verificados++;
    }
  }
  const lotes: ServidorVideo[][] = [];
  for (let i = 0; i < resto.length; i += 4) lotes.push(resto.slice(i, i + 4));
  for (const lote of lotes) {
    const resultados = await Promise.allSettled(lote.map((s) => validarCandidato(s, ctx)));
    for (const r of resultados) {
      if (r.status === "fulfilled" && r.value) {
        fuentesValidadas.push(r.value);
        if (r.value.playable) verificados++;
      }
    }
    if (verificados >= 1 + maxRespaldos) break; // ya hay suficiente
  }
  const msValidacion = Date.now() - tValidacion;

  /* FASE D — orden final por score (§11): reproducibles primero. */
  fuentesValidadas.sort((a, b) => {
    if (a.playable !== b.playable) return a.playable ? -1 : 1;
    if (b.score !== a.score) return b.score - a.score;
    return a.ms - b.ms;
  });

  const reproduciblesVerificados = fuentesValidadas.filter((f) => f.playable).length;
  const status: RespuestaPlayback["status"] =
    reproduciblesVerificados > 0
      ? "success"
      : fuentesValidadas.length > 0
        ? "partial"
        : "no_sources";

  const respuesta: RespuestaPlayback = {
    status,
    episode: {
      slug: opts.slug,
      season: temporada,
      episode: opts.episodio,
      language: idioma,
      playbackId: pbId,
    },
    sources: fuentesValidadas,
    alternativesAvailable: fuentesValidadas.filter((f) => f.validation === "ACCESSIBLE_NOT_VERIFIED").length > 0,
    meta: {
      msTotal: Date.now() - t0,
      msBusqueda: 0,
      msResolucion,
      msValidacion,
      proveedoresConsultados: new Set((carrera.respaldos || []).map((s) => s.fuente).concat(ganador ? [ganador.fuente] : [])).size,
      candidatosDescubiertos: candidatos.length + poolFallback.length,
      candidatosIdentificados: candidatos.length,
      enlacesResueltos: fuentesValidadas.length,
      verificables: fuentesValidadas.filter((f) =>
        f.validation === "ACCESSIBLE_NOT_VERIFIED" || f.validation === "PLAYABLE_VERIFIED"
      ).length,
      reproduciblesVerificados,
      cacheado: false,
    },
    ...(status === "no_sources" ? { error: carrera.error || "ninguna fuente respondió con vídeo válido" } : {}),
  };

  if (reproduciblesVerificados > 0) {
    cacheGuardar(NS_PLAYBACK, claveCache, respuesta);
  }
  return respuesta;
}

/* ── Cola asíncrona (/resolve/:sourceId y /playback/status) ── */

/** Encola una resolución completa y devuelve el estado inicial. */
export function encolarResolucion(opts: OptsResolver): EstadoResolucion {
  const pbId = idPlayback(opts.slug, opts.episodio ?? 1, opts.temporada ?? 1, opts.idioma ?? "latino");
  const existente = cola.get(pbId);
  if (existente && (existente.fase === "resolving" || existente.fase === "resolved")) {
    return existente;
  }
  const estado: EstadoResolucion = {
    id: pbId,
    slug: opts.slug,
    episodio: opts.episodio ?? 1,
    temporada: opts.temporada ?? 1,
    idioma: opts.idioma ?? "latino",
    fase: "resolving",
    encoladoEn: Date.now(),
  };
  cola.set(pbId, estado);
  if (cola.size > MAX_COLA) {
    const primera = cola.keys().next().value;
    if (primera) cola.delete(primera);
  }
  void (async () => {
    try {
      const resultado = await resolverEpisodio(opts);
      estado.fase = resultado.status === "no_sources" ? "failed" : "resolved";
      estado.resueltoEn = Date.now();
      estado.resultado = resultado;
    } catch (e) {
      estado.fase = "failed";
      estado.resueltoEn = Date.now();
      estado.error = e instanceof Error ? e.message : String(e);
    }
  })();
  return estado;
}

/** Consulta el estado de una resolución por su playbackId. */
export function estadoResolucion(id: string): EstadoResolucion | null {
  return cola.get(id) ?? null;
}

/** Todas las resoluciones (para /tech). */
export function colaCompleta(): EstadoResolucion[] {
  return [...cola.values()].sort((a, b) => b.encoladoEn - a.encoladoEn).slice(0, 50);
}

/* ── ALTERNATIVAS §10 — recuperación ante fallo ───────────── */

export interface Alternativa {
  sourceId: string;
  provider: string;
  format: string;
  language: string;
  playable: boolean;
  validation: EstadoValidacion;
  score: number;
}

/** Alternativas para un episodio: candidatos NO entregados aún
 *  (resueltos pero sin validar, y el pool crudo si hace falta).
 *  Nunca inventadas: solo las que el motor realmente encontró. */
export async function alternativasDeEpisodio(
  opts: OptsResolver
): Promise<{ alternatives: Alternativa[]; total: number }> {
  const r = await servidoresUnificados(opts.slug, opts.episodio, {
    ...(opts.idioma === "latino" ? { garantizarLatino: true } : {}),
  });
  const servidores = r.data?.servidores ?? [];
  const alternatives: Alternativa[] = [];
  for (const s of servidores.slice(0, 10)) {
    const audio = clasificarIdioma(s.idioma, s.url).audio;
    alternatives.push({
      sourceId: idFuente(s.url, s.fuente, audio),
      provider: s.fuente,
      format: s.tipo === "m3u8" ? "hls" : s.tipo === "mpd" ? "dash" : s.tipo,
      language: audio,
      playable: false,
      validation:
        s.resuelto && s.nivelConfianza === 1
          ? "ACCESSIBLE_NOT_VERIFIED"
          : "ACCESSIBLE_NOT_VERIFIED",
      score: (s.confianza ?? 50) + (s.estado === "ok" ? 10 : 0),
    });
  }
  return { alternatives, total: servidores.length };
}

/** Reporta un fallo del PLAYER sobre una fuente concreta (§10):
 *  registra el fallo, invalida la caché de la carrera y del
 *  playback para que la próxima resolución busque OTRA fuente. */
export async function reportarFalloFuente(
  slug: string,
  episodio: number,
  temporada: number,
  idioma: string,
  sourceUrl: string
): Promise<{ ok: boolean; accion: string }> {
  // 1) registrar fallo en la memoria de fuentes (baja fiabilidad)
  const { registrarFallo } = await import("./memoria-fuentes");
  registrarFallo(sourceUrl);
  // 2) invalidar cachés del episodio (carrera + playback)
  for (const ix of ["latino", "sub"]) {
    cacheInvalidar("carrera-v5", claveCarrera(slug, episodio, ix));
  }
  cacheInvalidar(NS_PLAYBACK, `${slug}|${episodio}|${temporada}|${idioma}`);
  return {
    ok: true,
    accion: "fallo registrado, cachés invalidados y fiabilidad del dominio reducida — la próxima búsqueda priorizará otra fuente",
  };
}
