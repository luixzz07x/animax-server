// ─────────────────────────────────────────────────────────────
// ANIMAX · Consulta inteligente — FASE "BUSCA Y ENCUENTRA TODO".
// Convierte lenguaje natural en una consulta estructurada:
//   "quiero ver one piece capitulo 891 en latino 1999"
//     → titulo: "one piece", episodio: 891, idioma: "latino", año: 1999
//   "dorama crash landing on you subtitulado"
//     → titulo: "crash landing on you", tipo: "dorama", idioma: "sub"
// También expandida a alias romaji (alias.ts) y con coincidencia difusa
// (Levenshtein ligero) para tolerar errores de tipeo.
// ─────────────────────────────────────────────────────────────

import { expansionesBusqueda } from "./alias";

/** Normalización de título SIN importar http.ts (que usa child_process
 *  y rompe el bundle del cliente). Copia local idéntica. */
function normalizarTitulo(t: string): string {
  return t
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\(.*?\)|\[.*?\]/g, "")
    .replace(/\b(temporada|season|s)\s*(\d+)\b/g, " $2 ")
    .replace(/\b(tv|ova|ona|especial|movie|pelicula|movie|part)\b/g, " ")
    .replace(/[^a-z0-9\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export interface Consulta {
  /** Título limpio para buscar en fuentes */
  titulo: string;
  /** Episodio pedido ("capitulo 5", "ep 12", "1x3") */
  episodio?: number;
  /** Temporada (doramas/series) */
  temporada?: number;
  idioma?: "latino" | "sub" | "dual" | "español";
  tipo?: "anime" | "dorama" | "pelicula" | "serie" | "minidrama";
  año?: number;
  /** Palabras de relleno detectadas y quitadas (para depurar) */
  ruido: string[];
}

const PALABRAS_RUIDO = [
  "quiero ver", "quiero", "ver", "mirar", "watch", "dame", "ensename",
  "muestrame", "busca", "buscar", "encuentra", "encontrar", "ponme", "pon",
  "please", "por favor", "gracias", "hoy", "ahora", "online", "en linea",
  "gratis", "hd", "completo", "completos", "todo", "todos", "subtitulado",
  "subtitulada", "sub", "sub espanol", "espanol", "castellano", "latino",
  "doblado", "audio latino", "en latino", "la covacha", "porfa", "xd",
  // palabras de tipo + artículos: se limpian para dejar solo el título
  "el", "la", "los", "las", "un", "una", "de", "del", "en",
  "dorama", "kdrama", "pelicula", "peli", "peliculas", "serie", "series",
  "anime", "manga", "movie", "film", "temporada", "season", "episodio",
  "capitulo", "minidrama", "mini drama",
];

const REG_EP = /\b(?:cap(?:itulo)?s?|ep(?:isodio)?s?|eps?)\s*[:#]?\s*(\d{1,4})\b/i;
const REG_TEMP_EP = /\b(\d{1,2})x(\d{1,3})\b/;
const REG_ANIO = /\b(19[89]\d|20[0-3]\d)\b/;

/** Extrae intención, limpia ruido y devuelve la consulta estructurada. */
export function parsearConsulta(q: string): Consulta {
  let texto = " " + q.trim() + " ";
  const ruido: string[] = [];

  // 1) 1x3 → temporada + episodio (doramas/series)
  const mTE = texto.match(REG_TEMP_EP);
  let temporada: number | undefined;
  let episodio: number | undefined;
  if (mTE) {
    temporada = parseInt(mTE[1], 10);
    episodio = parseInt(mTE[2], 10);
    texto = texto.replace(mTE[0], " ");
  }

  // 2) capitulo/ep 5
  const mEp = texto.match(REG_EP);
  if (mEp && episodio == null) {
    episodio = parseInt(mEp[1], 10);
    texto = texto.replace(mEp[0], " ");
  }

  // 3) idioma
  let idioma: Consulta["idioma"];
  if (/\blatino|doblado|dobla\b/i.test(texto)) idioma = "latino";
  else if (/\bsub\b|subtitulad|vose/i.test(texto)) idioma = "sub";
  else if (/\bespanol|castellano\b/i.test(texto) && !/sub/i.test(texto)) idioma = "español";

  // 4) tipo de contenido (la palabra de tipo también se marca como ruido
  //    para no ensuciar el título: "el dorama crash landing on you" →
  //    "crash landing on you")
  let tipo: Consulta["tipo"];
  if (/\bdorama|kdrama|dorama coreano|asiatica|chino|taiwan|thai\b/i.test(texto)) tipo = "dorama";
  else if (/\bminidrama|mini drama|short drama|microdrama\b/i.test(texto)) tipo = "minidrama";
  else if (/\bpelicula|peli|movie|film\b/i.test(texto)) tipo = "pelicula";
  else if (/\bserie|temporada|season|episodio\b/i.test(texto) && !/\banime|manga\b/i.test(texto)) tipo = "serie";
  if (/\banime|manga\b/i.test(texto)) tipo = "anime";

  // 5) año
  const mAnio = texto.match(REG_ANIO);
  let año: number | undefined;
  if (mAnio) {
    año = parseInt(mAnio[1], 10);
    texto = texto.replace(mAnio[0], " ");
  }

  // 6) ruido: palabras de relleno (se marcan y se quitan)
  let titulo = texto;
  for (const w of PALABRAS_RUIDO) {
    const re = new RegExp(`\\b${w}\\b`, "gi");
    if (re.test(titulo)) {
      ruido.push(w);
      titulo = titulo.replace(re, " ");
    }
  }

  const tituloLimpio = normalizarTitulo(titulo)
    .replace(/\s+/g, " ")
    .trim();

  return { titulo: tituloLimpio || q.trim(), episodio, temporada, idioma, tipo, año, ruido };
}

/** Todos los términos a buscar en las fuentes: la consulta limpia + alias. */
export function terminosDeBusqueda(q: string): string[] {
  const c = parsearConsulta(q);
  if (!c.titulo) return [q.trim()];
  return expansionesBusqueda(c.titulo).filter(Boolean);
}

/** Distancia Levenshtein (máx. tolerado por longitud). */
function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    prev = cur;
  }
  return prev[n];
}

/** ¿El título candidato coincide con la consulta aunque haya errores
 *  de tipeo? ("crash landin on you" == "crash landing on you"). */
export function coincideDifusa(titulo: string, consulta: string): boolean {
  const a = normalizarTitulo(titulo);
  const b = normalizarTitulo(consulta);
  if (!a || !b) return false;
  if (a === b || a.includes(b) || b.includes(a)) return true;
  // tolerancia: 1 error por cada 6 caracteres
  const max = Math.max(1, Math.floor(Math.max(a.length, b.length) / 6));
  return levenshtein(a, b) <= max;
}

/** Score de relevancia de una tarjeta frente a la consulta completa
 *  (tipo + idioma + coincidencia difusa del título). */
export function puntuarPorConsulta(t: { titulo: string; tipo?: string; idioma?: string }, c: Consulta): number {
  let p = 0;
  if (coincideDifusa(t.titulo, c.titulo)) p += 60;
  if (c.tipo && (t.tipo || "").toLowerCase() === c.tipo) p += 25;
  if (c.idioma === "latino" && t.idioma === "latino") p += 20;
  else if (c.idioma === "latino" && t.idioma === "dual") p += 12;
  else if (c.idioma === "sub" && t.idioma === "sub") p += 8;
  if (c.año && /String(c.año)/.test(t.titulo)) p += 5;
  return p;
}
