// ─────────────────────────────────────────────────────────────
// ANIMAX 2.0.2 · MULTIMEDIA — clasificación de formatos y recursos
// ------------------------------------------------------------
// Capa nueva del PLAYBACK RESOLUTION ENGINE: dado un enlace (su
// magic-bytes detectado por verificacion.ts, MIME del origen,
// códecs/resolución/duración parseables del playlist/manifiesto)
// produce la ficha estructurada que consume ANIMAX APK (Media3):
//
//   · TipoRecurso: DIRECT_FILE · HLS_STREAM · DASH_STREAM ·
//     EMBED · WEB_PAGE · UNKNOWN · INVALID
//   · Formato + MIME canónico + códecs + resolución + duración
//   · Compatibilidad Media3 explícita (nunca asumida)
//   · Idioma de AUDIO separado del de SUBTÍTULOS (idiomas.ts)
//
// REGLA DE ORO: HTTP 200 NO es vídeo. La clasificación parte de
// magic bytes/estructura, no del Content-Type (que miente).
// ─────────────────────────────────────────────────────────────

import type { FormatoVideo, ResultadoVerificacion } from "./verificacion";
import { tipoVideoValido } from "./formato";

/** Tipo de recurso multimedia según el pliego 2.0.2 (§5). */
export type TipoRecurso =
  | "DIRECT_FILE"
  | "HLS_STREAM"
  | "DASH_STREAM"
  | "EMBED"
  | "WEB_PAGE"
  | "UNKNOWN"
  | "INVALID";

/** Formato de contenedor/flujo (§5: MP4, HLS, DASH, WebM, otros). */
export type FormatoMultimedia =
  | "mp4"
  | "hls"
  | "dash"
  | "webm"
  | "mkv"
  | "ts"
  | "audio"
  | "otro";

/** ¿Qué puede reproducir Media3/ExoPlayer de fábrica? (§5 §7)
 *  MATCH = formato soportado nativamente por la APK
 *  PROXY = soportado a través del proxy /api/v1/stream
 *  NO = el reproductor lo rechaza (página, JSON, octet-stream raro) */
export type CompatibilidadMedia3 = "MATCH" | "PROXY" | "NO";

/** Ficha multimedia completa de UN enlace (§5 §7 §8 del pliego). */
export interface FichaMultimedia {
  tipoRecurso: TipoRecurso;
  formato: FormatoMultimedia;
  /** MIME canónico que la APK debe usar al reproducir. */
  mimeType: string;
  /** Códecs identificados en el manifiesto (p. ej. avc1.64001f). */
  codecs?: string[];
  /** Resolución declarada (mayor variante HLS / representación DASH). */
  resolucion?: string;
  /** Duración total declarada del manifiesto en segundos (si es VOD). */
  duracionS?: number;
  /** Bitrate máximo declarado en bps (calidad estimada). */
  bitrateBps?: number;
  compatibilidadMedia3: CompatibilidadMedia3;
  /** true = clasificado con magic bytes/estructura REAL, no por
   *  Content-Type ni por la extensión de la URL. */
  verificadoEstructura: boolean;
  /** Tamaño total del archivo si se conoció (bytes). */
  tamanoBytes?: number | null;
}

/** ── Clasificación PURA (determinista, testeable sin red) ───── */

/** Traduce el formato detectado por magic bytes a TipoRecurso. */
export function tipoRecursoDeFormato(
  formato: FormatoVideo,
  contenedor?: "ts"
): TipoRecurso {
  switch (formato) {
    case "mp4":
    case "webm":
      return "DIRECT_FILE";
    case "m3u8":
      return "HLS_STREAM";
    case "mpd":
      return "DASH_STREAM";
    default:
      // segmento .ts suelto: pieza de HLS, no recurso reproducible solo
      return contenedor === "ts" ? "UNKNOWN" : "UNKNOWN";
  }
}

/** MIME canónico por formato (independiente del CDN). */
export function mimeDeFormato(f: FormatoMultimedia): string {
  switch (f) {
    case "mp4":
      return "video/mp4";
    case "hls":
      return "application/vnd.apple.mpegurl";
    case "dash":
      return "application/dash+xml";
    case "webm":
      return "video/webm";
    case "mkv":
      return "video/x-matroska";
    case "ts":
      return "video/mp2t";
    case "audio":
      return "audio/mpeg";
    default:
      return "application/octet-stream";
  }
}

/** Compatibilidad con Media3/ExoPlayer por formato (§5 §7):
 *  MP4/WebM/HLS/DASH = MATCH (nativo); MKV/TS = PROXY (vía
 *  /api/v1/stream con Content-Type corregido); audio = MATCH. */
export function compatibilidadMedia3(f: FormatoMultimedia): CompatibilidadMedia3 {
  switch (f) {
    case "mp4":
    case "webm":
    case "hls":
    case "dash":
    case "audio":
      return "MATCH";
    case "mkv":
    case "ts":
    case "otro":
      return "PROXY";
    default:
      return "NO";
  }
}

/** FormatoMultimedia desde el magic-byte FormatoVideo. */
export function formatoMultimediaDe(
  formato: FormatoVideo,
  contenedor?: "ts"
): FormatoMultimedia {
  if (formato === "m3u8") return "hls";
  if (formato === "mpd") return "dash";
  if (formato === "mp4") return "mp4";
  if (formato === "webm") return "webm";
  if (contenedor === "ts") return "ts";
  return "otro";
}

/** Clasifica una URL SOLO por su apariencia (nivel pre-validación,
 *  para EMBED/WEB_PAGE y para ordenar candidatos): NUNCA afirma
 *  que el recurso existe — solo qué PARECE ser. */
export function clasificarPorApariencia(url: string): {
  tipoRecurso: TipoRecurso;
  formato: FormatoMultimedia;
  mimeType: string;
} {
  const u = (url || "").split("?")[0].toLowerCase();
  if (/\.m3u8$/.test(u) || /\/m3u8\//.test(u)) {
    return { tipoRecurso: "HLS_STREAM", formato: "hls", mimeType: mimeDeFormato("hls") };
  }
  if (/\.mpd$/.test(u)) {
    return { tipoRecurso: "DASH_STREAM", formato: "dash", mimeType: mimeDeFormato("dash") };
  }
  if (/\.(mp4|m4v|mov)$/.test(u)) {
    return { tipoRecurso: "DIRECT_FILE", formato: "mp4", mimeType: mimeDeFormato("mp4") };
  }
  if (/\.webm$/.test(u)) {
    return { tipoRecurso: "DIRECT_FILE", formato: "webm", mimeType: mimeDeFormato("webm") };
  }
  if (/\.mkv$/.test(u)) {
    return { tipoRecurso: "DIRECT_FILE", formato: "mkv", mimeType: mimeDeFormato("mkv") };
  }
  if (/\.(ts|m2ts)$/.test(u)) {
    return { tipoRecurso: "DIRECT_FILE", formato: "ts", mimeType: mimeDeFormato("ts") };
  }
  if (/\.(mp3|m4a)$/.test(u)) {
    return { tipoRecurso: "DIRECT_FILE", formato: "audio", mimeType: mimeDeFormato("audio") };
  }
  if (/\/(embed|player|watch|video|iframe)\b/i.test(url) || /\/embed\//i.test(url)) {
    return { tipoRecurso: "EMBED", formato: "otro", mimeType: "text/html" };
  }
  if (/^https?:\/\/[^/]+\/?$/i.test(url)) {
    return { tipoRecurso: "WEB_PAGE", formato: "otro", mimeType: "text/html" };
  }
  return { tipoRecurso: "UNKNOWN", formato: "otro", mimeType: "" };
}

/** ── Parseo de manifiestos (ligero, solo cabeceras útiles) ──── */

export interface InfoManifiesto {
  codecs?: string[];
  resolucion?: string;
  duracionS?: number;
  bitrateBps?: number;
}

/** Extrae códecs/resolución/duración de un playlist HLS (texto).
 *  Máxima variante = la de mayor BANDWIDTH. Duración = suma de
 *  EXTINF. Nada de descargas: texto ya traído. */
export function infoDePlaylistHLS(playlist: string): InfoManifiesto {
  const info: InfoManifiesto = {};
  if (!playlist.includes("#EXTM3U")) return info;
  const lineas = playlist.split("\n").map((l) => l.trim());
  let mejorBw = 0;
  let duracion = 0;
  for (const l of lineas) {
    const mBw = l.match(/^#EXT-X-STREAM-INF:[^\n]*BANDWIDTH=(\d+)/i);
    if (mBw) {
      const bw = parseInt(mBw[1], 10);
      const mRes = l.match(/RESOLUTION=(\d+x\d+)/i);
      const mCod = l.match(/CODECS="([^"]+)"/i) || l.match(/CODECS=([^\s,]+)/i);
      if (bw >= mejorBw) {
        mejorBw = bw;
        info.bitrateBps = bw;
        if (mRes) info.resolucion = mRes[1];
        if (mCod) info.codecs = mCod[1].split(",").map((c) => c.trim()).filter(Boolean);
      }
    }
    const mInf = l.match(/^#EXTINF:([\d.]+)/i);
    if (mInf) duracion += parseFloat(mInf[1]);
  }
  if (duracion > 0) info.duracionS = Math.round(duracion);
  return info;
}

/** Extrae códecs/resolución de un manifiesto MPD (XML texto). */
export function infoDeManifiestoDASH(xml: string): InfoManifiesto {
  const info: InfoManifiesto = {};
  if (!xml.includes("<MPD")) return info;
  const mDur = xml.match(/mediaPresentationDuration="PT([\d.]+)S?"/i);
  if (mDur) {
    const s = parseFloat(mDur[1]);
    if (Number.isFinite(s) && s > 0) info.duracionS = Math.round(s);
  }
  // resolución: SOLO pares reales width= Y height= en el MISMO
  // Representation (un bandwidth="5000000" NO es un width).
  let mejorArea = 0;
  for (const m of xml.matchAll(/<Representation[^>]*\swidth="(\d+)"[^>]*\sheight="(\d+)"/g)) {
    const w = parseInt(m[1], 10);
    const h = parseInt(m[2], 10);
    if (w > 0 && h > 0 && w * h > mejorArea) {
      mejorArea = w * h;
      info.resolucion = `${w}x${h}`;
    }
  }
  const mBand = (xml.match(/bandwidth="(\d+)"/g) || [])
    .map((x) => parseInt(x.replace(/\D/g, ""), 10));
  if (mBand.length) info.bitrateBps = Math.max(...mBand);
  const codecs = new Set<string>();
  for (const m of xml.matchAll(/codecs="([^"]+)"/g)) {
    for (const c of m[1].split(",")) {
      const t = c.trim();
      if (t) codecs.add(t);
    }
  }
  if (codecs.size) info.codecs = [...codecs].slice(0, 6);
  return info;
}

/** ── Ficha completa desde la verificación real (§5) ─────────── */

/**
 * Construye la FichaMultimedia definitiva a partir del resultado
 * de verificación por magic bytes (estructura REAL) y, si hay,
 * la info parseada del manifiesto (HLS/DASH).
 */
export function fichaDesdeVerificacion(
  verif: ResultadoVerificacion,
  infoManifiesto?: InfoManifiesto
): FichaMultimedia {
  const formato = formatoMultimediaDe(verif.formato, verif.contenedor);
  const tipoRecurso = tipoRecursoDeFormato(verif.formato, verif.contenedor);
  const ficha: FichaMultimedia = {
    tipoRecurso,
    formato,
    mimeType: mimeDeFormato(formato),
    compatibilidadMedia3: compatibilidadMedia3(formato),
    verificadoEstructura: verif.magicOk,
    tamanoBytes: verif.tamanoTotal,
  };
  if (infoManifiesto) {
    if (infoManifiesto.codecs?.length) ficha.codecs = infoManifiesto.codecs;
    if (infoManifiesto.resolucion) ficha.resolucion = infoManifiesto.resolucion;
    if (infoManifiesto.duracionS != null) ficha.duracionS = infoManifiesto.duracionS;
    if (infoManifiesto.bitrateBps != null) ficha.bitrateBps = infoManifiesto.bitrateBps;
  }
  return ficha;
}

/** Ficha "no válida": lo que respondió el origen NO es vídeo. */
export function fichaInvalida(mimeTypeOrigen?: string): FichaMultimedia {
  return {
    tipoRecurso: "INVALID",
    formato: "otro",
    mimeType: mimeTypeOrigen || "",
    compatibilidadMedia3: "NO",
    verificadoEstructura: false,
    tamanoBytes: null,
  };
}

/** MIME correcto para servir por el proxy (delega en formato.ts,
 *  la implementación compartida ya probada). */
export function mimeTypeParaProxy(url: string, ctOrigen: string | null): string {
  return tipoVideoValido(url, ctOrigen);
}
