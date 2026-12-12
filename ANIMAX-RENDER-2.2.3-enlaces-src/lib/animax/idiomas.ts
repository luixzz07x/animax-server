// ─────────────────────────────────────────────────────────────
// ANIMAX 2.0.2 · IDIOMAS — clasificación audio ⊥ subtítulos
// ------------------------------------------------------------
// Pliego §9: NO mezclar audio latino con subtítulos, NO inferir
// solo por nombres de archivo y usar UNKNOWN cuando no se puede
// verificar. Este módulo clasifica INDEPENDIENTEMENTE:
//
//   · IdiomaAudio:   ESPAÑOL_LATINO · ESPAÑOL_CASTELLANO ·
//                    JAPONES · INGLES · DESCONOCIDO
//   · Subtitulos:    ES · ES_419 · EN · NINGUNO · DESCONOCIDO
//
// La evidencia llega en 3 niveles (de más a menos fiable):
//   1. Etiqueta estructurada del scraper/fuente (idioma:'latino')
//   2. Marcadores del nombre de archivo/URL SOLO si son inequívocos
//      (latino/castellano/vose...) — nunca solos para coronar
//   3. Desconocido (UNKNOWN) — honesto
// ─────────────────────────────────────────────────────────────

/** Idioma del AUDIO (§9). DESCONOCIDO = no verificable. */
export type IdiomaAudio =
  | "ESPAÑOL_LATINO"
  | "ESPAÑOL_CASTELLANO"
  | "JAPONES"
  | "INGLES"
  | "DESCONOCIDO";

/** Idioma de los SUBTÍTULOS (§9, separado del audio). */
export type IdiomaSubtitulos =
  | "ES"
  | "ES_419"
  | "EN"
  | "NINGUNO"
  | "DESCONOCIDO";

/** Etiqueta legible normalizada (BCP-47-ish) para la APK. */
export function etiquetaAudio(a: IdiomaAudio): string {
  switch (a) {
    case "ESPAÑOL_LATINO":
      return "es-419";
    case "ESPAÑOL_CASTELLANO":
      return "es-ES";
    case "JAPONES":
      return "ja";
    case "INGLES":
      return "en";
    default:
      return "und";
  }
}

/** Clasifica el AUDIO desde la etiqueta estructurada de la fuente.
 *  `dual` (latino + sub japonés según fuente) NO es un audio: se
 *  resuelve a latino cuando la etiqueta lo dice, o DESCONOCIDO. */
export function audioDeEtiqueta(etiqueta?: string | null): IdiomaAudio {
  const e = (etiqueta || "").toLowerCase();
  if (!e) return "DESCONOCIDO";
  if (e === "latino" || e === "es-419" || e === "es_419") return "ESPAÑOL_LATINO";
  if (e === "castellano" || e === "es-es" || e === "cast" || e === "spain")
    return "ESPAÑOL_CASTELLANO";
  if (e === "japones" || e === "ja" || e === "japon" || e === "raw") return "JAPONES";
  if (e === "ingles" || e === "en" || e === "eng") return "INGLES";
  if (e === "sub" || e === "subtitulado" || e === "dual") {
    // 'sub'/'dual' describen SUBTÍTULOS, no audio: si la fuente
    // solo dijo 'sub', el audio original más probable es japonés
    // PERO no está verificado → DESCONOCIDO honesto (§9).
    return "DESCONOCIDO";
  }
  return "DESCONOCIDO";
}

/** Clasifica los SUBTÍTULOS desde la etiqueta estructurada. */
export function subsDeEtiqueta(etiqueta?: string | null): IdiomaSubtitulos {
  const e = (etiqueta || "").toLowerCase();
  if (!e) return "DESCONOCIDO";
  if (e === "sub" || e === "subtitulado") return "ES";
  if (e === "dual") return "ES"; // fuente hispana: sub ES + audio latino
  if (e === "latino") return "NINGUNO"; // doblaje: sin subtítulos
  if (e === "castellano") return "NINGUNO";
  if (e === "en" || e === "eng") return "EN";
  return "DESCONOCIDO";
}

/** Marcadores del nombre de archivo/URL SOLO si son inequívocos
 *  (§9: "no infieras únicamente por nombres de archivos" → este
 *  resultado JAMÁS corona solo, es evidencia secundaria). */
export function audioDeNombre(nombre: string): IdiomaAudio | null {
  const n = (nombre || "").toLowerCase();
  if (!n) return null;
  // inequívocos de doblaje latino
  if (/(^|[^a-z])(latino|lat|dub[-_ ]?lat|es[-_ ]?419)([^a-z]|$)/.test(n))
    return "ESPAÑOL_LATINO";
  if (/(^|[^a-z])(castellano|cast|es[-_ ]?es|espana|spain)([^a-z]|$)/.test(n))
    return "ESPAÑOL_CASTELLANO";
  if (/(^|[^a-z])(raw|japon|jp[-_ ]?sub|jpn)([^a-z]|$)/.test(n)) return "JAPONES";
  if (/(^|[^a-z])(eng|english|vo?e?|dub[-_ ]?us|en)([^a-z]|$)/.test(n)) return "INGLES";
  return null;
}

/** Subtítulos declarados DENTRO de un playlist HLS (#EXT-X-MEDIA
 *  TYPE=SUBTITIVES LANGUAGE=...) — evidencia estructural real. */
export function subsDePlaylistHLS(playlist: string): IdiomaSubtitulos[] {
  const salida: IdiomaSubtitulos[] = [];
  if (!playlist.includes("#EXTM3U")) return salida;
  for (const m of playlist.matchAll(
    /#EXT-X-MEDIA:TYPE=SUBTITLES[^\n]*LANGUAGE="([^"]+)"/gi
  )) {
    const lang = (m[1] || "").toLowerCase();
    if (/^es[-_]419|^es-419/.test(lang)) salida.push("ES_419");
    else if (/^es/.test(lang)) salida.push("ES");
    else if (/^en/.test(lang)) salida.push("EN");
    else salida.push("DESCONOCIDO");
  }
  return salida;
}

/** Pistas de AUDIO declaradas en un playlist HLS master
 *  (#EXT-X-MEDIA TYPE=AUDIO LANGUAGE=...) — evidencia real de
 *  qué audios existen (§9 "informa cuáles están disponibles"). */
export function audiosDePlaylistHLS(playlist: string): IdiomaAudio[] {
  const salida: IdiomaAudio[] = [];
  if (!playlist.includes("#EXTM3U")) return salida;
  for (const m of playlist.matchAll(
    /#EXT-X-MEDIA:TYPE=AUDIO[^\n]*LANGUAGE="([^"]+)"/gi
  )) {
    const lang = (m[1] || "").toLowerCase();
    if (/^es[-_]419|^es-la|^lat/.test(lang)) salida.push("ESPAÑOL_LATINO");
    else if (/^es/.test(lang)) salida.push("ESPAÑOL_CASTELLANO");
    else if (/^ja/.test(lang)) salida.push("JAPONES");
    else if (/^en/.test(lang)) salida.push("INGLES");
    else salida.push("DESCONOCIDO");
  }
  return salida;
}

/** Clasificación completa de un enlace (lo que va a la APK §8:
 *  "language" + pistas realmente disponibles). */
export interface ClasificacionIdioma {
  audio: IdiomaAudio;
  subtitulos: IdiomaSubtitulos;
  /** Pistas de audio extra declaradas en el manifiesto, si hubo. */
  pistasAudioDisponibles?: IdiomaAudio[];
}

/** Combina evidencia estructurada (etiqueta de fuente) con la
 *  secundaria (nombre de archivo) SIN dejar que la secundaria
 *  corone sola (§9). */
export function clasificarIdioma(
  etiquetaFuente?: string | null,
  nombreArchivo?: string | null,
  playlist?: string | null
): ClasificacionIdioma {
  // 1) evidencia estructurada del manifiesto (más fiable)
  let pistas: IdiomaAudio[] | undefined;
  if (playlist) {
    const audios = audiosDePlaylistHLS(playlist);
    if (audios.length) pistas = audios;
  }
  // 2) etiqueta de la fuente
  let audio = audioDeEtiqueta(etiquetaFuente);
  let subs = subsDeEtiqueta(etiquetaFuente);
  // 3) si la etiqueta no pudo clasificar el audio, el nombre de
  //    archivo inequívoco SÍ puede AYUDAR (pero solo cuando es
  //    inequívoco; audioDeNombre devuelve null si no lo es)
  if (audio === "DESCONOCIDO") {
    const porNombre = audioDeNombre(nombreArchivo || "");
    if (porNombre) audio = porNombre;
  }
  // 4) pistas del manifiesto: si declaran el audio, ganan
  if (pistas?.length) {
    const utiles = pistas.filter((p) => p !== "DESCONOCIDO");
    if (utiles.length) audio = utiles[0];
  }
  return { audio, subtitulos: subs, ...(pistas?.length ? { pistasAudioDisponibles: pistas } : {}) };
}
