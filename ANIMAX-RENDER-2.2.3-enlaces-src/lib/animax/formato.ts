// ─────────────────────────────────────────────────────────────
// ANIMAX 1.1.0 · FORMATOS DE VÍDEO (compartido por las 2 capas)
// ------------------------------------------------------------
// Una ÚNICA implementación de `tipoVideoValido` usada por:
//   · src/app/api/v1/stream/route.ts (proxy de Next.js)
//   · servidor-render/index.ts (proxy del servidor Bun :3040)
//
// FIX CRÍTICO v1.1.0: muchos CDNs (mp4upload, vidcache…) responden
// «application/octet-stream». Chromium RECHAZA reproducir eso en
// <video> → el reproductor marcaba la fuente como fallida y
// cambiaba de servidor eternamente. Aquí se corrige por extensión
// de la URL antes de responder al cliente.
// ─────────────────────────────────────────────────────────────

/** Devuelve el Content-Type de vídeo VÁLIDO para una URL de stream.
 *  `destino` = URL original del vídeo · `ctOrigen` = Content-Type
 *  que respondió el CDN (puede ser null/vacío/octet-stream). */
export function tipoVideoValido(destino: string, ctOrigen: string | null | undefined): string {
  const ct = (ctOrigen || "").toLowerCase();
  const ruta = destino.split("?")[0].toLowerCase();
  if (/mpegurl/.test(ct) || /\.m3u8$/.test(ruta)) return "application/vnd.apple.mpegurl";
  if (/dash\+xml/.test(ct) || /\.mpd$/.test(ruta)) return "application/dash+xml";
  if (/^video\//.test(ct) && !/octet-stream/.test(ct)) return ctOrigen || "video/mp4";
  if (/\.ts$/.test(ruta)) return "video/mp2t";
  if (/\.m4s$/.test(ruta)) return "video/iso.segment";
  if (/\.(mp4|m4v|mov)$/.test(ruta)) return "video/mp4";
  if (/\.(webm)$/.test(ruta)) return "video/webm";
  if (/\.(mkv)$/.test(ruta)) return "video/x-matroska";
  if (/\.(mp3)$/.test(ruta)) return "audio/mpeg";
  if (/\.(m4a)$/.test(ruta)) return "audio/mp4";
  // octet-stream con ruta sin extensión conocida: si venía de un
  // rango de <video> lo más seguro es mp4 (embeds extraídos).
  if (/octet-stream/.test(ct) || !ct) return "video/mp4";
  return ctOrigen || "video/mp4";
}

/** ¿La extensión de la URL es de un manifiesto/playlist HLS? */
export function esUrlM3u8(url: string): boolean {
  return /\.m3u8(\?|$)/i.test(url) || /\/m3u8\//i.test(url);
}

/** ¿La extensión de la URL es un manifiesto DASH? */
export function esUrlMpd(url: string): boolean {
  return /\.mpd(\?|$)/i.test(url) || /\/manifest\.mpd/i.test(url);
}
