// ─────────────────────────────────────────────────────────────
// ANIMAX 2.1.2 · CONECTORES WEB REALES (capa C del descubrimiento)
// ------------------------------------------------------------
// ANTES (2.1): la capa C hacía el HTTP y DESCARTABA el HTML —
// n:0 siempre. El "motor" era un probe de orgánicos, no un conector.
//
// AHORA: cada conector ejecuta la consulta, PARSEA los resultados
// (enlaces reales con título), normaliza, filtra irrelevantes,
// detecta CAPTCHA/bloqueo y devuelve CANDIDATOS estructurados.
// La disponibilidad y latencia se registran POR CONECTOR en
// estadoSesion (RAM) + memoria-fuentes (persistido JSON).
//
// Detección de bloqueos (por motor, evidencia en el HTML):
//   · DDG lite  → "anomaly" / "challenge" / sin enlaces externos
//   · Bing RSS  → feed vacío / <title> con "captcha"
//   · Mojeek    → "robot" / "unusual traffic" / 0 resultados
// Un motor bloqueado NO detiene nada: el bucle continúa con el
// siguiente proveedor (regla del pliego 2.1.2 §2).
// ─────────────────────────────────────────────────────────────
import { obtenerHttp } from "./http";
import { registrarExito, registrarFallo } from "./memoria-fuentes";
import type { AnimeCard } from "./types";

/** Candidato descubierto por un motor web: enlace + señales. */
export interface CandidatoWeb {
  url: string;
  dominio: string;
  /** texto del enlace o fragmento del título de la página. */
  etiqueta: string;
  /** motor que lo encontró. */
  motor: "bing" | "ddg" | "mojeek";
}

/** Estado de un motor tras una consulta real. */
export interface EstadoMotor {
  vivo: boolean;
  /** bloqueo detectado por evidencia en el HTML (captcha/anomaly). */
  bloqueado: boolean;
  razon?: string;
  ms: number;
  n: number;
}

/** Páginas que NO son fichas de anime: descartadas siempre. */
const DOMINIOS_NEGATIVOS =
  /(facebook|instagram|twitter|x\.com|wikipedia|wikia|fandom|amazon|mercadolibre|reddit|quora|pinterest|myanimelist|anilist|kitsu|imdb|rottentomatoes|letterboxd|tiktok|gstatic|google\.|bing\.com|bing\.net|mojeek|duckduckgo|yandex|yahoo|justwatch|primevideo|crunchyroll|netflix|hulu|disneyplus|betaseries|youtube\.com|\.gov|\.edu|openings|manga|news|blogspot|wordpress\.com|tumblr|vk\.com|patreon|discord|twitch|steampowered|playstation|xbox|appstore|apps\.apple|play\.google)/i;

/** Señales de ficha de anime en el ENLACE o su etiqueta. */
const SENALES_POSITIVAS =
  /(ver|watch|online|episodio|episode|stream|temporada|season|anime|capitulo|capítulo|sub-?esp|latino|dobl|ova|pelicula|peliculas|serie|series)/i;

/** Marcas de CAPTCHA/bloqueo en el HTML (evidencia, no suposición). */
const MARCAS_CAPTCHA =
  /(anomaly|challenge|captcha|are you a robot|unusual traffic|attention required|access denied|denied request|verify you are human|robot check|sorry, we need)/i;

/** Normaliza etiqueta: entidades HTML básicas + espacios. */
function limpiarEtiqueta(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function dominioDe(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** ¿Un candidato parece una ficha de anime reproducible/vista?
 *  Requisitos del pliego: enlace + etiqueta con señal positiva y
 *  dominio no-irrelevante. */
export function esCandidatoValido(url: string, etiqueta: string): boolean {
  if (!/^https?:\/\//.test(url)) return false;
  if (DOMINIOS_NEGATIVOS.test(url)) return false;
  if (dominioDe(url) === "") return false;
  const texto = `${url} ${etiqueta}`;
  return SENALES_POSITIVAS.test(texto);
}

// ── Parsers por motor (HTML real → candidatos) ───────────────

/** DuckDuckGo Lite: enlaces envueltos en uddg=<encoded> + <a class=result-link>. */
function parsearDDGLite(html: string, motor: "ddg"): CandidatoWeb[] {
  const salida: CandidatoWeb[] = [];
  const vistos = new Set<string>();
  const push = (url: string, etiqueta: string): void => {
    const et = limpiarEtiqueta(etiqueta);
    if (!esCandidatoValido(url, et)) return;
    if (vistos.has(url)) return;
    vistos.add(url);
    salida.push({ url, dominio: dominioDe(url), etiqueta: et, motor });
  };
  // patrón lite: <a href="...uddg=ENCODED..." class="result-link">ETIQUETA</a>
  const reEnlace =
    /<a[^>]+href="([^"]*uddg=([^"&]+)[^"]*)"[^>]*class="result-link[^"]*"[^>]*>([\s\S]{0,160}?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = reEnlace.exec(html))) {
    try {
      push(decodeURIComponent(m[2]), m[3]);
    } catch {
      /* enlace roto */
    }
  }
  // fallback: cualquier uddg= del HTML (etiqueta vacía: solo URL)
  for (const mm of html.matchAll(/[?&]uddg=([^&"']+)/g)) {
    try {
      push(decodeURIComponent(mm[1]), "");
    } catch {
      /* enlace roto */
    }
  }
  return salida.slice(0, 24);
}

/** Bing RSS (format=rss): <item><title>…</title><link>…</link>. */
function parsearBingRss(html: string): CandidatoWeb[] {
  const salida: CandidatoWeb[] = [];
  const vistos = new Set<string>();
  let m: RegExpExecArray | null;
  const reItem = /<item>([\s\S]*?)<\/item>/gi;
  while ((m = reItem.exec(html)) && salida.length < 24) {
    const item = m[1];
    const titulo = item.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ?? "";
    const link = item.match(/<link>([\s\S]*?)<\/link>/i)?.[1] ?? "";
    const et = limpiarEtiqueta(titulo);
    if (link && !vistos.has(link) && esCandidatoValido(link, et)) {
      vistos.add(link);
      salida.push({ url: link, dominio: dominioDe(link), etiqueta: et, motor: "bing" });
    }
  }
  return salida;
}

/** Mojeek HTML: <a class="ob" href="URL">ETIQUETA</a> (results ob). */
function parsearMojeek(html: string): CandidatoWeb[] {
  const salida: CandidatoWeb[] = [];
  const vistos = new Set<string>();
  const push = (url: string, etiqueta: string): void => {
    const et = limpiarEtiqueta(etiqueta);
    if (!esCandidatoValido(url, et)) return;
    if (vistos.has(url)) return;
    vistos.add(url);
    salida.push({ url, dominio: dominioDe(url), etiqueta: et, motor: "mojeek" });
  };
  // <a ... class="ob" ... href="https://...">
  for (const m of html.matchAll(
    /<a[^>]*class="[^"]*ob[^"]*"[^>]*href="(https?:\/\/[^"]+)"[^>]*>([\s\S]{0,160}?)<\/a>/gi
  )) {
    push(m[1], m[2]);
  }
  // fallback genérico: enlaces externos con señal de anime
  for (const m of html.matchAll(/href="(https?:\/\/[^"]+)"/gi)) {
    if (salida.length >= 24) break;
    push(m[1], "");
  }
  return salida.slice(0, 24);
}

// ── Conectores: consulta REAL + parseo + estado ─────────────

interface MotorCfg {
  id: "bing" | "ddg" | "mojeek";
  dominio: string;
  /** URL de consulta construida con el término. */
  url: (q: string) => string;
  parser: (html: string) => CandidatoWeb[];
  /** señal de bloqueo específica del motor. */
  bloqueo?: (html: string) => boolean;
}

const MOTORES: MotorCfg[] = [
  {
    id: "ddg",
    dominio: "lite.duckduckgo.com",
    url: (q) => `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(q)}`,
    parser: (h) => parsearDDGLite(h, "ddg"),
    bloqueo: (h) => /anomaly|challenge|captcha|no results/i.test(h) && !/[?&]uddg=/.test(h),
  },
  {
    id: "bing",
    dominio: "www.bing.com",
    url: (q) => `https://www.bing.com/search?format=rss&q=${encodeURIComponent(q)}&count=20`,
    parser: parsearBingRss,
    bloqueo: (h) => !/<item>/i.test(h) && /captcha|challenge|blocked/i.test(h),
  },
  {
    id: "mojeek",
    dominio: "www.mojeek.com",
    url: (q) => `https://www.mojeek.com/search?q=${encodeURIComponent(q)}`,
    parser: parsearMojeek,
    bloqueo: (h) => /robot|unusual traffic|captcha|are you human/i.test(h) && !/class="ob"/.test(h),
  },
];

/** Resultado de consultar UN motor (real, con estado). */
export async function consultarMotor(
  motorId: "bing" | "ddg" | "mojeek",
  q: string,
  timeoutMs = 6000
): Promise<{ candidatos: CandidatoWeb[]; estado: EstadoMotor }> {
  const cfg = MOTORES.find((m) => m.id === motorId);
  if (!cfg) return { candidatos: [], estado: { vivo: false, bloqueado: false, ms: 0, n: 0 } };
  const t0 = Date.now();
  try {
    const html = await obtenerHttp(cfg.url(q), { timeoutMs });
    const ms = Date.now() - t0;
    if (!html) {
      registrarFallo(`https://${cfg.dominio}`);
      return { candidatos: [], estado: { vivo: false, bloqueado: false, razon: "sin respuesta", ms, n: 0 } };
    }
    // CAPTCHA/bloqueo: evidencia en el HTML de ESTA respuesta
    if (cfg.bloqueo?.(html) || MARCAS_CAPTCHA.test(html.slice(0, 4000))) {
      registrarFallo(`https://${cfg.dominio}`);
      return {
        candidatos: [],
        estado: { vivo: false, bloqueado: true, razon: "captcha/bloqueo detectado", ms, n: 0 },
      };
    }
    const candidatos = cfg.parser(html);
    registrarExito(`https://${cfg.dominio}`, 200);
    return { candidatos, estado: { vivo: true, bloqueado: false, ms, n: candidatos.length } };
  } catch {
    const ms = Date.now() - t0;
    registrarFallo(`https://${cfg.dominio}`);
    return { candidatos: [], estado: { vivo: false, bloqueado: false, razon: "timeout/red", ms, n: 0 } };
  }
}

/** Consulta los 3 motores en PARALELO: uno bloqueado no detiene nada.
 *  Devuelve candidatos deduplicados por URL y el estado de cada motor
 *  (para /api/v1/red: qué responde, con qué latencia y cuántos
 *  resultados REALES devolvió — ya no "n:0"). */
export async function consultarMotores(
  q: string,
  timeoutMs = 6000
): Promise<{ candidatos: CandidatoWeb[]; estados: EstadoMotor[] }> {
  const [ddg, bing, mojeek] = await Promise.all([
    consultarMotor("ddg", q, timeoutMs),
    consultarMotor("bing", q, timeoutMs),
    consultarMotor("mojeek", q, timeoutMs),
  ]);
  const porUrl = new Map<string, CandidatoWeb>();
  for (const c of [...ddg.candidatos, ...bing.candidatos, ...mojeek.candidatos]) {
    if (!porUrl.has(c.url)) porUrl.set(c.url, c);
  }
  const estados = [ddg.estado, bing.estado, mojeek.estado];
  return { candidatos: [...porUrl.values()].slice(0, 30), estados };
}

// ── Candidatos web → tarjetas AnimeCard ─────────────────────

/** Título limpio del candidato: etiqueta del enlace (si trae texto)
 *  o último segmento del dominio+path (slug hispano legible). */
function tituloDeCandidato(c: CandidatoWeb, q: string): string {
  if (c.etiqueta.length >= 4 && /[a-záéíóúñ]/i.test(c.etiqueta)) {
    // la etiqueta suele ser "Título ... - Sitio": se queda el título
    const sinSufijo = c.etiqueta.split(/\s[-–|·]\s/)[0];
    return limpiarEtiqueta(sinSufijo || c.etiqueta);
  }
  // de la URL: /ver-anime-de-titulo/ → "anime de titulo"
  const path = new URL(c.url).pathname.replace(/\.html?$/, "");
  const segmento = path.split("/").filter(Boolean).pop() ?? "";
  return limpiarEtiqueta(segmento.replace(/-/g, " ").trim() || q);
}

/**
 * Conectores web REALES → tarjetas "descubierto:" con el enlace de
 * origen. Estas tarjetas NO prometen video (no se ha resuelto nada
 * todavía): al abrirlas, servidoresUnificados sigue la URL y sus
 * extractores ya saben resolver embeds/mp4/m3u8 genéricos. El APK
 * ve la ficha y puede pedir fuentes; si el dominio no tiene nada,
 * la ficha no sale en el detalle (no se miente).
 */
export function candidatosATarjetas(
  candidatos: CandidatoWeb[],
  q: string
): AnimeCard[] {
  const salida: AnimeCard[] = [];
  const vistos = new Set<string>();
  for (const c of candidatos) {
    const titulo = tituloDeCandidato(c, q);
    if (!titulo || titulo.length < 3) continue;
    const clave = `${c.dominio}:${normalizarClave(titulo)}`;
    if (vistos.has(clave)) continue;
    vistos.add(clave);
    salida.push({
      titulo,
      slug: `web:${c.dominio}:${normalizarClave(titulo)}`.slice(0, 120),
      portada: "",
      generos: [],
      idioma: "sub",
      // sin fuentes indexadas: el reproductor resolverá on-demand
      fuentes: [
        {
          fuente: "web",
          nombre: c.motor === "ddg" ? "DuckDuckGo" : c.motor === "bing" ? "Bing" : "Mojeek",
          slugLocal: c.url,
          url: c.url,
          idioma: "sub",
        },
      ],
      // descubierto por motor web: hasta que servidoresUnificados
      // sondee la página no hay evidencia de vídeo — no se promete.
      disponible: false,
    });
  }
  return salida.slice(0, 12);
}

function normalizarClave(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
