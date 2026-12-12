// ─────────────────────────────────────────────────────────────
// ANIMAX 2.0.2 · VALIDACIÓN DE 7 NIVELES (playback)
// ------------------------------------------------------------
// Pliego §6: HTTP 200 ≠ reproducción. Cada enlace pasa por una
// tubería de niveles y acaba en UN estado final:
//
//   N1 URL        → sintaxis de la dirección
//   N2 CONEXIÓN   → el recurso responde (timeout/DNS/TLS/HTTP)
//   N3 IDENTIFIC. → la respuesta es del tipo esperado (magic bytes
//                   vs HTML/JSON de error con 200)
//   N4 FORMATO    → mp4/hls/dash/webm/ts identificado
//   N5 DISPONIB.  → no vencido (token expirado, 403 de CDN...)
//   N6 COMPATIB.  → reproducible por ANIMAX APK (Media3)
//   N7 ESTADO     → PLAYABLE_VERIFIED · ACCESSIBLE_NOT_VERIFIED
//                   TEMPORARILY_UNAVAILABLE · EXPIRED ·
//                   UNSUPPORTED_FORMAT · INVALID ·
//                   ACCESS_RESTRICTED
//
// N2-N4 se hacen con el sondeo Range 0-1024 por magic bytes
// (verificacion.ts, ya probado). Ligero: NUNCA descarga el vídeo
// completo. Los niveles son PUROS y testeables: el sondeo real
// solo rellena la entrada.
// ─────────────────────────────────────────────────────────────

import type { ResultadoVerificacion } from "./verificacion";
import {
  fichaDesdeVerificacion,
  clasificarPorApariencia,
  compatibilidadMedia3,
  type FichaMultimedia,
  type TipoRecurso,
} from "./multimedia";
import { clasificarIdioma, type ClasificacionIdioma } from "./idiomas";

/** Estado final del enlace (§6 nivel 7 / §8 "validation"). */
export type EstadoValidacion =
  | "PLAYABLE_VERIFIED"
  | "ACCESSIBLE_NOT_VERIFIED"
  | "TEMPORARILY_UNAVAILABLE"
  | "EXPIRED"
  | "UNSUPPORTED_FORMAT"
  | "INVALID"
  | "ACCESS_RESTRICTED";

/** Nivel de la tubería donde se detuvo la validación. */
export type NivelParada =
  | "N1_URL"
  | "N2_CONEXION"
  | "N3_IDENTIFICACION"
  | "N4_FORMATO"
  | "N5_DISPONIBILIDAD"
  | "N6_COMPATIBILIDAD"
  | "N7_ESTADO";

/** Entrada de la validación: todo lo que los niveles conocen. */
export interface EntradaValidacion {
  url: string;
  /** URL del embed/origen si la url venía de resolver uno. */
  urlEmbed?: string;
  /** Etiqueta de idioma de la fuente (latino/sub/dual...). */
  etiquetaIdioma?: string | null;
  /** Sondeo Range 0-1024 YA hecho (magic bytes). */
  verificacion?: ResultadoVerificacion | null;
  /** Info del manifiesto (HLS/DASH) si ya se trajo el texto. */
  infoManifiesto?: { codecs?: string[]; resolucion?: string; duracionS?: number; bitrateBps?: number };
  /** Playlist HLS traído (para pistas de audio/subtítulos). */
  playlist?: string | null;
  /** Si el recurso lleva expiración conocida (Expires, token). */
  caducaEnMs?: number | null;
}

/** Resultado completo de la validación de 7 niveles. */
export interface ResultadoValidacion {
  estado: EstadoValidacion;
  nivelParada: NivelParada;
  playable: boolean;
  url: string;
  ficha: FichaMultimedia;
  idioma: ClasificacionIdioma;
  /** Razón técnica legible (para el informe y la APK). */
  detalle: string;
  /** true = el estado final fue computado con sondeo REAL
   *  (magic bytes) — no inferido por apariencia. */
  conSondeo: boolean;
}

/* ── NIVEL 1 — URL ─────────────────────────────────────────── */

export function nivel1UrlValida(url: string): boolean {
  if (!url || typeof url !== "string") return false;
  if (!/^https?:\/\//i.test(url)) return false;
  try {
    const u = new URL(url);
    if (!u.hostname || !u.hostname.includes(".")) return false;
    if (/\s/.test(url)) return false;
    return true;
  } catch {
    return false;
  }
}

/* ── NIVEL 2/3/4 — conexión, identificación y formato ────────
 * Se computan JUNTOS sobre el sondeo real (ResultadoVerificacion):
 *   · estadoHttp 0          → N2 (no conecta)
 *   · 4xx/5xx                → N2/N5 según el código
 *   · 200/206 sin magicOk    → N3 (HTML/JSON con 200: página ≠ vídeo)
 *   · magicOk + formato      → N4 cubierto
 */

/* ── NIVEL 5 — disponibilidad (vencimiento) ─────────────────── */

/** ¿El enlace está vencido? Expira pronto o el CDN lo dijo. */
export function nivel5Vencido(
  caducaEnMs?: number | null,
  ahora = Date.now()
): boolean {
  if (caducaEnMs == null) return false;
  return ahora >= caducaEnMs;
}

/** Clasifica el estado HTTP de cara a N2/N5. */
export function clasificarHttp(estadoHttp: number): {
  nivel: NivelParada;
  estado: EstadoValidacion;
} {
  if (estadoHttp === 0) return { nivel: "N2_CONEXION", estado: "TEMPORARILY_UNAVAILABLE" };
  if (estadoHttp === 403 || estadoHttp === 401)
    return { nivel: "N5_DISPONIBILIDAD", estado: "ACCESS_RESTRICTED" };
  if (estadoHttp === 410) return { nivel: "N5_DISPONIBILIDAD", estado: "EXPIRED" };
  if (estadoHttp === 429 || estadoHttp === 503)
    return { nivel: "N5_DISPONIBILIDAD", estado: "TEMPORARILY_UNAVAILABLE" };
  if (estadoHttp >= 400 || estadoHttp >= 500)
    return { nivel: "N5_DISPONIBILIDAD", estado: "EXPIRED" };
  return { nivel: "N7_ESTADO", estado: "PLAYABLE_VERIFIED" };
}

/* ── NIVEL 6 — compatibilidad con la APK (Media3) ──────────── */

/** Formatos que Media3/ExoPlayer reproduce de fábrica. */
export function nivel6Compatible(ficha: FichaMultimedia): boolean {
  if (ficha.tipoRecurso === "EMBED" || ficha.tipoRecurso === "WEB_PAGE") return false;
  if (ficha.tipoRecurso === "UNKNOWN" || ficha.tipoRecurso === "INVALID") return false;
  return compatibilidadMedia3(ficha.formato) !== "NO";
}

/* ── LA TUBERÍA COMPLETA (§6) ──────────────────────────────── */

/**
 * Ejecuta los 7 niveles sobre la entrada y produce el estado
 * final. PURA: el sondeo ya viene en `entrada.verificacion`.
 * Es la pieza determinista testeable del Playback Engine.
 */
export function validarEnlace(entrada: EntradaValidacion): ResultadoValidacion {
  const { url } = entrada;

  // ── N1 URL ──
  if (!nivel1UrlValida(url)) {
    return {
      estado: "INVALID",
      nivelParada: "N1_URL",
      playable: false,
      url,
      ficha: clasificarPorApariencia(url) as unknown as FichaMultimedia,
      idioma: clasificarIdioma(entrada.etiquetaIdioma, url),
      detalle: "N1: URL mal formada o no http(s)",
      conSondeo: false,
    };
  }

  const apar = clasificarPorApariencia(url);
  const idioma = clasificarIdioma(entrada.etiquetaIdioma, url, entrada.playlist ?? undefined);

  // Sin sondeo disponible → clasificación por apariencia + honestidad:
  // solo EMBED/WEB_PAGE/UNKNOWN se reportan sin verificar.
  if (!entrada.verificacion) {
    // N3 exige sondeo para no confundir página con vídeo (§6):
    // lo más honesto sin sondeo es ACCESSIBLE_NOT_VERIFIED si al
    // menos parece un recurso de reproducción, INVALID si es página.
    const esRecursoAparente =
      apar.tipoRecurso === "DIRECT_FILE" ||
      apar.tipoRecurso === "HLS_STREAM" ||
      apar.tipoRecurso === "DASH_STREAM";
    const estado: EstadoValidacion = esRecursoAparente
      ? "ACCESSIBLE_NOT_VERIFIED"
      : apar.tipoRecurso === "WEB_PAGE"
        ? "INVALID"
        : "ACCESSIBLE_NOT_VERIFIED";
    const ficha: FichaMultimedia = {
      tipoRecurso: apar.tipoRecurso,
      formato: apar.formato,
      mimeType: apar.mimeType,
      compatibilidadMedia3: compatibilidadMedia3(apar.formato),
      verificadoEstructura: false,
      tamanoBytes: null,
    };
    return {
      estado,
      nivelParada: esRecursoAparente ? "N3_IDENTIFICACION" : "N3_IDENTIFICACION",
      playable: false,
      url,
      ficha,
      idioma,
      detalle: "N3: sin sondeo de magic bytes — no se afirma reproducción (200 ≠ vídeo)",
      conSondeo: false,
    };
  }

  const v = entrada.verificacion;

  // ── N2 CONEXIÓN + N5 por HTTP ──
  const clasifHttp = clasificarHttp(v.estadoHttp);
  if (clasifHttp.estado !== "PLAYABLE_VERIFIED" && v.estadoHttp !== 200 && v.estadoHttp !== 206) {
    // ficha inválida (no vídeo) con el MIME que respondió
    const ficha = fichaInvalidaDesde(v, apar.tipoRecurso);
    return {
      estado: clasifHttp.estado,
      nivelParada: clasifHttp.nivel,
      playable: false,
      url,
      ficha,
      idioma,
      detalle: `N${clasifHttp.nivel}: HTTP ${v.estadoHttp} (${v.ms}ms)`,
      conSondeo: true,
    };
  }

  // ── N3 IDENTIFICACIÓN: magic bytes (200 puede ser HTML) ──
  if (!v.magicOk) {
    const esEmbed = apar.tipoRecurso === "EMBED";
    return {
      estado: "INVALID",
      nivelParada: "N3_IDENTIFICACION",
      playable: false,
      url,
      ficha: {
        tipoRecurso: esEmbed ? "EMBED" : "WEB_PAGE",
        formato: "otro",
        mimeType: v.tipoContenido || "text/html",
        compatibilidadMedia3: "NO",
        verificadoEstructura: false,
        tamanoBytes: null,
      },
      idioma,
      detalle: `N3: HTTP ${v.estadoHttp} respondió ${v.tipoContenido || "texto"} sin magic bytes de vídeo — página/JSON, no reproducción`,
      conSondeo: true,
    };
  }

  // ── N4 FORMATO + ficha completa con manifiesto ──
  const ficha = fichaDesdeVerificacion(v, entrada.infoManifiesto);

  // ── N5 DISPONIBILIDAD: vencimiento ──
  if (nivel5Vencido(entrada.caducaEnMs)) {
    return {
      estado: "EXPIRED",
      nivelParada: "N5_DISPONIBILIDAD",
      playable: false,
      url,
      ficha,
      idioma,
      detalle: "N5: el enlace venció (expiración conocida)",
      conSondeo: true,
    };
  }

  // ── N6 COMPATIBILIDAD con Media3 ──
  if (!nivel6Compatible(ficha)) {
    return {
      estado: "UNSUPPORTED_FORMAT",
      nivelParada: "N6_COMPATIBILIDAD",
      playable: false,
      url,
      ficha,
      idioma,
      detalle: `N6: ${ficha.tipoRecurso}/${ficha.formato} no reproducible por Media3 directamente`,
      conSondeo: true,
    };
  }

  // ── N7 ESTADO FINAL: verificado de verdad ──
  const playable = v.ok && ficha.verificadoEstructura;
  return {
    estado: playable ? "PLAYABLE_VERIFIED" : "ACCESSIBLE_NOT_VERIFIED",
    nivelParada: "N7_ESTADO",
    playable,
    url,
    ficha,
    idioma,
    detalle: `N7: ${ficha.tipoRecurso} ${ficha.formato} verificado por magic bytes (${v.ms}ms)`,
    conSondeo: true,
  };
}

function fichaInvalidaDesde(
  v: ResultadoVerificacion,
  tipoAparente: TipoRecurso
): FichaMultimedia {
  return {
    tipoRecurso: tipoAparente === "EMBED" ? "EMBED" : "INVALID",
    formato: "otro",
    mimeType: v.tipoContenido || "",
    compatibilidadMedia3: "NO",
    verificadoEstructura: false,
    tamanoBytes: null,
  };
}

/** Helper: estado honesto a partir de un sondeo directo. */
export function validarConSondeo(
  url: string,
  verificacion: ResultadoVerificacion | null,
  etiquetaIdioma?: string | null
): ResultadoValidacion {
  return validarEnlace({
    url,
    etiquetaIdioma,
    verificacion,
  });
}
