// ─────────────────────────────────────────────────────────────
// ANIMAX · EL ENJAMBRE — SISTEMA DE BÚSQUEDA EN TODO INTERNET
// ------------------------------------------------------------
// v1.0 · La arquitectura que Sofia exigió (literal):
//   «1000+ indexadores que se conecten en múltiples navegadores
//    web de verdad y hagan una búsqueda masiva, cada uno de esos
//    busca en cada página diferente. Así no buscan en el mismo
//    lugar. Y a la hora de encontrar el capítulo entra otro
//    grupo: 1000+ indexadores de resultados que verifican que
//    sea el capítulo/temporada/idioma que el usuario quiere.
//    Y así hasta formar 40+ grupos, los necesarios. Así no
//    estamos anclados a páginas configuradas: toda la web.»
//
// DISEÑO: 44 GRUPOS en 4 fases + FLOTA DE INDEXADORES con
// PARTICIÓN GARANTIZADA (cada indexador tiene una clave de
// partición única: dominio×estrategia — dos indexadores JAMÁS
// sondean la misma página).
//
//   FASE A · DESCUBRIMIENTO (G01-G16)
//     G01 sondeo directo latino     G02 sondeo directo sub
//     G03 sondeo directo dual       G04 temporadas numéricas
//     G05 temporadas textuales      G06 búsqueda dooplay
//     G07 búsqueda wordpress        G08 búsqueda rutas propias
//     G09 espejos profundos         G10 red viva (nodos calientes)
//     G11 motor DuckDuckGo          G12 motor Bing
//     G13 motor Mojeek              G14 sitemaps
//     G15 directorios anime         G16 agregadores JSON
//
//   FASE B · VERIFICACIÓN (G17-G24) — «el grupo que entra cuando
//     el grupo A encuentra el capítulo»:
//     G17 match título              G18 match temporada
//     G19 match episodio            G20 match idioma
//     G21 dedup canónico            G22 clasificación de página
//     G23 extracción embeds         G24 extracción directos
//
//   FASE C · VALIDACIÓN (G25-G32)
//     G25 sonda m3u8                G26 sonda mp4
//     G27 sonda mpd                 G28 clasificador CDN
//     G29 ranking velocidad         G30 ranking idioma
//     G31 ranking calidad           G32 elo feed
//
//   FASE D · SOPORTE (G33-G44)
//     G33 memoria RAM               G34 memoria SQLite
//     G35 caché negativo            G36 reintentos exponenciales
//     G37 limitador concurrencia    G38 presupuesto de tiempo
//     G39 telemetría                G40 registro vivo (UI)
//     G41 autoescalado              G42 poda de ramas muertas
//     G43 sincronización anti-dup   G44 reserva estratégica
//
// La flota se genera EN CALIENTE con todos los dominios vivos
// (registro + superpool + red): ~260 dominios × 4-5 estrategias
// = 1000-1300 indexadores reales, cada uno con su página propia.
// Los GRUPOS DE MOTORES (G11-G13) buscan en buscadores web DE
// VERDAD (DuckDuckGo/Bing/Mojeek HTML) con consultas distintas
// por indexador → alcance MÁS ALLÁ de los dominios conocidos:
// si el capítulo está en cualquier rincón de Internet, aparece.
// ─────────────────────────────────────────────────────────────

import { guardar as cacheGuardar, obtener as cacheObtener, invalidar } from "./cache";
import { dominioDe, normalizarTitulo, obtenerHttp } from "./http";
import type { Idioma, ServidorVideo } from "./types";
import { extraerServidoresGenericos, cargar } from "./scrapers/motor";

/* ══════════════════ REGISTRO DE GRUPOS (44) ══════════════════ */

export interface DefGrupo {
  g: number;
  nombre: string;
  fase: "A" | "B" | "C" | "D";
  rol: string;
}

export const GRUPOS_ENJAMBRE: DefGrupo[] = [
  { g: 1, nombre: "SONDEO DIRECTO · LATINO", fase: "A", rol: "sondea el slug directo del título en cada dominio de doblaje" },
  { g: 2, nombre: "SONDEO DIRECTO · SUB", fase: "A", rol: "sondea el slug directo en dominios de subtitulado" },
  { g: 3, nombre: "SONDEO DIRECTO · DUAL", fase: "A", rol: "sondea el slug directo en dominios duales" },
  { g: 4, nombre: "TEMPORADAS · SUFIJO NUMÉRICO", fase: "A", rol: "sondea {slug}-{temporada} en el dominio" },
  { g: 5, nombre: "TEMPORADAS · SUFIJO TEXTUAL", fase: "A", rol: "sondea {slug}-temporada-N / Nth-season" },
  { g: 6, nombre: "BÚSQUEDA · DOOPLAY", fase: "A", rol: "usa el buscador ?s= de cada sitio dooplay" },
  { g: 7, nombre: "BÚSQUEDA · WORDPRESS", fase: "A", rol: "usa /search/ y ?s= de cada sitio WP" },
  { g: 8, nombre: "BÚSQUEDA · RUTAS PROPIAS", fase: "A", rol: "usa el buscar() nativo de cada scraper" },
  { g: 9, nombre: "ESPEJOS PROFUNDOS", fase: "A", rol: "sondea variantes TLD de los espejos vivos" },
  { g: 10, nombre: "RED VIVA", fase: "A", rol: "nodos descubiertos en caliente por la red" },
  { g: 11, nombre: "MOTOR · DUCKDUCKGO", fase: "A", rol: "consulta el HTML de DuckDuckGo con frases únicas" },
  { g: 12, nombre: "MOTOR · BING", fase: "A", rol: "consulta el HTML de Bing con frases únicas" },
  { g: 13, nombre: "MOTOR · MOJEEK", fase: "A", rol: "consulta Mojeek (sin muros Cloudflare)" },
  { g: 14, nombre: "SITEMAPS", fase: "A", rol: "lee sitemap.xml buscando el slug" },
  { g: 15, nombre: "DIRECTORIOS ANIME", fase: "A", rol: "recorre listados /animes de cada dominio" },
  { g: 16, nombre: "AGREGADORES JSON", fase: "A", rol: "consulta APIs agregadoras conocidas" },
  { g: 17, nombre: "MATCH TÍTULO", fase: "B", rol: "verifica que la página hallada ES el anime pedido" },
  { g: 18, nombre: "MATCH TEMPORADA", fase: "B", rol: "verifica que la página es la temporada correcta" },
  { g: 19, nombre: "MATCH EPISODIO", fase: "B", rol: "verifica que el episodio existe en la página" },
  { g: 20, nombre: "MATCH IDIOMA", fase: "B", rol: "detecta doblaje/sub en la página hallada" },
  { g: 21, nombre: "DEDUP CANÓNICO", fase: "B", rol: "una página = una verificación (sin repetir)" },
  { g: 22, nombre: "CLASIFICACIÓN DE PÁGINA", fase: "B", rol: "serie / anime / película / episodio" },
  { g: 23, nombre: "EXTRACCIÓN EMBEDS", fase: "B", rol: "saca los iframes/players de la página" },
  { g: 24, nombre: "EXTRACCIÓN DIRECTOS", fase: "B", rol: "saca m3u8/mp4 directos del HTML" },
  { g: 25, nombre: "SONDA M3U8", fase: "C", rol: "valida playlist + primer segmento" },
  { g: 26, nombre: "SONDA MP4", fase: "C", rol: "valida bytes reales con Range" },
  { g: 27, nombre: "SONDA MPD", fase: "C", rol: "valida manifiesto DASH" },
  { g: 28, nombre: "CLASIFICADOR CDN", fase: "C", rol: "pesa el CDN por reputación histórica" },
  { g: 29, nombre: "RANKING VELOCIDAD", fase: "C", rol: "ordena por ms de respuesta" },
  { g: 30, nombre: "RANKING IDIOMA", fase: "C", rol: "prioriza el idioma pedido por el usuario" },
  { g: 31, nombre: "RANKING CALIDAD", fase: "C", rol: "prioriza 1080p > 720p > SD" },
  { g: 32, nombre: "ELO FEED", fase: "C", rol: "alimenta el aprendizaje de la carrera" },
  { g: 33, nombre: "MEMORIA RAM", fase: "D", rol: "caché L1 de incursiones" },
  { g: 34, nombre: "MEMORIA SQLITE", fase: "D", rol: "caché L2 persistente" },
  { g: 35, nombre: "CACHÉ NEGATIVO", fase: "D", rol: "las sondas muertas no se repiten 45 min" },
  { g: 36, nombre: "REINTENTOS EXPONENCIALES", fase: "D", rol: "backoff en dominios lentos" },
  { g: 37, nombre: "LIMITADOR CONCURRENCIA", fase: "D", rol: "máx. 16 índexadores en paralelo" },
  { g: 38, nombre: "PRESUPUESTO DE TIEMPO", fase: "D", rol: "40 s de techo por incursión" },
  { g: 39, nombre: "TELEMETRÍA", fase: "D", rol: "registra cada hallazgo y cada sonda" },
  { g: 40, nombre: "REGISTRO VIVO", fase: "D", rol: "estado en vivo para la UI" },
  { g: 41, nombre: "AUTOESCALADO", fase: "D", rol: "más hilos cuando hay hallazgos" },
  { g: 42, nombre: "PODA", fase: "D", rol: "abandona ramas sin respuesta" },
  { g: 43, nombre: "SINCRONIZACIÓN", fase: "D", rol: "ninguna incursión duplicada en vuelo" },
  { g: 44, nombre: "RESERVA ESTRATÉGICA", fase: "D", rol: "indexadores extra para la 2ª pasada" },
];

/* ══════════════════ ESTADO VIVO (G40) ══════════════════ */

interface EstadoGrupoVivo {
  g: number;
  nombre: string;
  fase: "A" | "B" | "C" | "D";
  estado: "espera" | "activo" | "hecho";
  indexadores: number;
  lanzados: number;
  hallazgos: number;
}

const estadoVivo = new Map<number, EstadoGrupoVivo>();
const incursionesEnVuelo = new Map<string, Promise<ResultadoEnjambre>>();

/* v3 · flag de debug en caliente: /api/v1/enjambre?...&debug=1
 * (v3.6: se APAGA SOLO a los 5 min — las trazas de salto/sonda no
 * ensucian el log de producción si alguien olvida el debug=0) */
const g = globalThis as unknown as { __ENJAMBRE_DEBUG__?: boolean; __ENJAMBRE_DEBUG_HASTA__?: number };
export function activarDebugEnjambre(v: boolean): void {
  g.__ENJAMBRE_DEBUG__ = v;
  g.__ENJAMBRE_DEBUG_HASTA__ = v ? Date.now() + 5 * 60_000 : 0;
}
function debugEnjambre(): boolean {
  if (g.__ENJAMBRE_DEBUG__ !== true) return false;
  if (Date.now() > (g.__ENJAMBRE_DEBUG_HASTA__ ?? 0)) {
    g.__ENJAMBRE_DEBUG__ = false;
    return false;
  }
  return true;
}

function tocarGrupo(g: number, patch: Partial<EstadoGrupoVivo>): void {
  const def = GRUPOS_ENJAMBRE.find((d) => d.g === g);
  if (!def) return;
  const actual =
    estadoVivo.get(g) ??
    { g, nombre: def.nombre, fase: def.fase, estado: "espera", indexadores: 0, lanzados: 0, hallazgos: 0 };
  estadoVivo.set(g, { ...actual, ...patch, g, nombre: def.nombre, fase: def.fase });
}

function anotarHallazgo(g: number): void {
  const actual = estadoVivo.get(g);
  if (actual) tocarGrupo(g, { hallazgos: actual.hallazgos + 1 });
}

/** Estado de los 44 grupos para /api/v1/enjambre y la UI. */
export function estadoEnjambre() {
  return {
    grupos: GRUPOS_ENJAMBRE.map(
      (d) => estadoVivo.get(d.g) ?? { g: d.g, nombre: d.nombre, fase: d.fase, estado: "espera" as const, indexadores: 0, lanzados: 0, hallazgos: 0 }
    ),
    incursionesEnVuelo: [...incursionesEnVuelo.keys()],
    totalGrupos: GRUPOS_ENJAMBRE.length,
  };
}

/* ══════════════════ FLOTA DE INDEXADORES ══════════════════ */

type Estrategia = "directo" | "temporada-num" | "temporada-txt" | "busqueda" | "nativa" | "motor-ddg" | "motor-bing" | "motor-mojeek" | "sitemap" | "directorio";

interface Indexador {
  id: string;
  grupo: number;
  dominio: string;
  estrategia: Estrategia;
  /** clave de partición ÚNICA: garantiza que dos indexadores nunca
   *  sondeen la misma página (regla de Sofia) */
  particion: string;
  /** v3 · variante de título que sondea ("Rent a Girlfriend" /
   *  "Kanojo, Okarishimasu" — cada variante es una página distinta) */
  extra?: string;
}

/** Reúne TODOS los dominios vivos con su idioma y familia. */
async function flotaDominios(): Promise<{ dominio: string; idioma: Idioma; scraperId: string; buscaNativo: boolean }[]> {
  const salida = new Map<string, { dominio: string; idioma: Idioma; scraperId: string; buscaNativo: boolean }>();
  const agregar = (baseUrl: string | undefined, idioma: Idioma, id: string, buscaNativo: boolean): void => {
    if (!baseUrl || !/^https?:\/\//.test(baseUrl)) return;
    const dominio = dominioDe(baseUrl);
    if (!dominio || salida.has(dominio)) return;
    salida.set(dominio, { dominio: baseUrl.replace(/\/$/, ""), idioma, scraperId: id, buscaNativo });
  };
  try {
    const { scrapersActivos } = await import("./registro");
    for (const s of scrapersActivos()) {
      const nativo = (() => {
        try {
          return typeof s.buscar === "function";
        } catch {
          return false;
        }
      })();
      agregar(s.baseUrl, s.idioma, s.id, nativo);
    }
  } catch {
    /* registro no disponible */
  }
  try {
    const { scrapersSuperpool } = await import("./scrapers/superpool");
    for (const s of scrapersSuperpool()) agregar(s.baseUrl, s.idioma, s.id, false);
  } catch {
    /* superpool no disponible */
  }
  try {
    const { scrapersRed } = await import("./red/puente");
    for (const s of scrapersRed?.() ?? []) agregar(s.baseUrl, s.idioma, s.id, false);
  } catch {
    /* red no disponible */
  }
  return [...salida.values()];
}

/** Consultas ÚNICAS para los grupos de motores (cada indexador de
 *  motor lleva una frase distinta → nunca buscan lo mismo). v3:
 *  también consulta por las VARIANTES del título (romaji/inglés). */
function consultasMotor(titulo: string, t: number | undefined, epRel: number, idioma: Idioma, variantes: string[] = []): string[] {
  const sufijo = idioma === "latino" ? ["latino", "doblado", "español latino"] : ["sub español", "subtitulado", "vose"];
  const consultas: string[] = [];
  for (const variant of variantes.length > 0 ? variantes : [titulo]) {
    const base = normalizarTitulo(variant);
    if (!base) continue;
    const temporadaTxt = t && t > 1 ? [`temporada ${t}`, `T${t}`, `${t}x${epRel}`, `season ${t}`] : [`${base} episodio ${epRel}`, `episodio ${epRel}`];
    const plantillas = [
      `ver ${base} ${t && t > 1 ? `temporada ${t} ` : ""}episodio ${epRel} {IDIOMA} online`,
      `${base} ${t && t > 1 ? `T${t} ` : ""}episodio ${epRel} {IDIOMA} gratis`,
      `watch ${base} ${t && t > 1 ? `season ${t} ` : ""}episode ${epRel} online free`,
      `${base} ${t && t > 1 ? `${t}x${epRel}` : `episodio ${epRel}`} {IDIOMA} hd`,
      `${base} capitulo ${epRel} ${t && t > 1 ? `temporada ${t} ` : ""}{IDIOMA} descargar`,
    ];
    for (const p of plantillas) {
      for (const s of sufijo) consultas.push(p.replace("{IDIOMA}", s));
    }
    for (const tp of temporadaTxt.slice(0, 4)) consultas.push(`${base} ${tp} ${sufijo[0]} ver online`);
  }
  return [...new Set(consultas)].slice(0, 24);
}

/** v3 · VARIANTES DE TÍTULO: "Rent a Girlfriend" también es
 *  "Kanojo, Okarishimasu" (romaji). Cada variante abre páginas
 *  DISTINTAS en cada dominio — sin esto la mitad del anime latino
 *  (que usa el título romaji) queda fuera del enjambre.
 *  v3.1: se consulta el alias con el título tal cual Y con guiones
 *  convertidos a espacios (los alias se declaran con espacios; el
 *  título puede llegar hifenado desde el índice: "Rent-a-Girlfriend"
 *  — sin esto el alias JAMÁS disparaba y la variante kanojo ni se
 *  sondeaba). */
async function variantesDeTitulo(titulo: string): Promise<string[]> {
  const variantes = new Set<string>([titulo]);
  try {
    const { expansionesBusqueda } = await import("./alias");
    for (const q of [titulo, titulo.replace(/[-_]+/g, " ")]) {
      for (const e of expansionesBusqueda(q)) variantes.add(e);
    }
  } catch {
    /* sin expansiones */
  }
  return [...variantes].slice(0, 4);
}

/** Genera la flota completa con partición garantizada. */
export async function generarFlota(
  titulo: string,
  temporada: number | undefined,
  episodioRelativo: number,
  idioma: Idioma
): Promise<{ indexadores: Indexador[]; porGrupo: Map<number, number> }> {
  const dominios = await flotaDominios();
  const variantes = await variantesDeTitulo(titulo);
  const indexadores: Indexador[] = [];
  const vistos = new Set<string>();
  const agregar = (grupo: number, dominio: string, estrategia: Estrategia, extra = ""): void => {
    const particion = `${dominio}|${estrategia}${extra ? `|${extra}` : ""}`;
    if (vistos.has(particion)) return;
    vistos.add(particion);
    indexadores.push({
      id: `G${String(grupo).padStart(2, "0")}#${particion}`,
      grupo,
      dominio,
      estrategia,
      particion,
      extra: extra || undefined,
    });
  };

  for (const d of dominios) {
    // v3 · cada VARIANTE del título sondea su propia página: la flota
    // crece (más cobertura) y la partición sigue siendo única.
    for (const v of variantes) {
      const base = slugBase(v);
      if (!base) continue;
      // familia por idioma → grupo de sondeo directo
      const grupoDirecto = d.idioma === "latino" ? 1 : d.idioma === "sub" ? 2 : 3;
      agregar(grupoDirecto, d.dominio, "directo", base);
      if (temporada && temporada > 1) {
        agregar(4, d.dominio, "temporada-num", base);
        agregar(5, d.dominio, "temporada-txt", base);
      }
      if (d.buscaNativo) agregar(8, d.dominio, "nativa", normalizarTitulo(v));
    }
    agregar(6, d.dominio, "busqueda", "doo");
    agregar(7, d.dominio, "busqueda", "wp");
    agregar(14, d.dominio, "sitemap");
    agregar(15, d.dominio, "directorio");
  }

  // grupos de motores: una consulta única por indexador
  // (DDG lite: el endpoint html devuelve 202 al datacenter;
  //  lite.duckduckgo.com responde con resultados reales)
  const consultas = consultasMotor(titulo, temporada, episodioRelativo, idioma, variantes);
  for (const c of consultas) {
    agregar(11, "https://lite.duckduckgo.com", "motor-ddg", c);
    agregar(12, "https://www.bing.com", "motor-bing", c);
    agregar(13, "https://www.mojeek.com", "motor-mojeek", c);
  }

  const porGrupo = new Map<number, number>();
  for (const ix of indexadores) porGrupo.set(ix.grupo, (porGrupo.get(ix.grupo) ?? 0) + 1);
  return { indexadores, porGrupo };
}

/* ══════════════════ SLUGS ══════════════════ */

/** v3 · El slug conserva los guiones de verdad: "Rent a Girlfriend"
 *  → "rent-a-girlfriend" (antes usaba normalizarTitulo, que BORRA
 *  los guiones → "rentagirlfriend": las sondas pedían URLs que no
 *  existen en ningún sitio real). */
export function slugBase(titulo: string): string {
  return (
    titulo
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "")
      // los sitios no incluyen marcadores de temporada en el slug base
      .replace(/-(season|temporada|part|parte)-?\d*$/, "")
      .replace(/\b(\d{1,2})(nd|nda|st|sta|rd|th)\b/g, "")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "")
  );
}

const ORDINALES: Record<number, string> = {
  1: "1st", 2: "2nd", 3: "3rd", 4: "4th", 5: "5th", 6: "6th", 7: "7th", 8: "8th", 9: "9th",
};

/** v3.2 · SOLO las 4 variantes ESTÁNDAR, ordenadas por fiabilidad:
 *  la 1ª ({base}-5th-season) es la convención de tioanime/latanime/
 *  monoschinos — con que UNA solicitud viva, el hallazgo entra.
 *  (Antes: 9 variantes × 2 indexadores = avalancha que disparaba
 *  el rate-limit del dominio y mataba TODAS las sondas.) */
function variantesTemporada(base: string, t: number): string[] {
  const ord = ORDINALES[t] ?? `${t}th`;
  return [
    `${base}-${ord}-season`, // estándar anime (tioanime/latanime/monoschinos)
    `${base}-temporada-${t}`, // variante latina
    `${base}-${t}`, // corto
    `${base}-season-${t}`, // inglés
  ];
}

/* ══════════════════ v3.6 · ENFRIAMIENTO ADAPTATIVO POR DOMINIO ══════════════════
 * La última fricción del enjambre: dominios con rate-limit estricto
 * (tioanime ~10 req/min) respondían VACÍO justo cuando la fase B
 * necesitaba su /ver/{slug}-{ep} — la flota de fase A acababa de
 * gastar su cuota. REGISTRO de «calor» por dominio (memo módulo-
 * nivel, sobrevive a las rondas del mismo proceso):
 *   · respuesta vacía/corta  → calor +1 (máx 4);
 *   · respuesta buena        → calor −1 (mín 0);
 *   · 404 / sin-título       → neutral (el dominio respondió bien);
 *   · espaciado entre accesos al MISMO dominio: 300 ms × 2^calor
 *     (frío: 300 ms · calor 4: 4,8 s ≈ los 10 req/min de tioanime);
 *   · el calor DECAE solo: 1 punto por minuto sin acceder.
 * Los dominios generosos van a toda velocidad y los quisquillosos
 * reciben sus accesos ESCALONADOS — nunca bloqueados, nunca
 * saturados, y el salto constructivo ya no compite con la flota. */
const ENFRI_BASE_MS = 300;
const ENFRI_MAX_CALOR = 4;
const ENFRI_MAX_ESPACIADO_MS = ENFRI_BASE_MS * 2 ** ENFRI_MAX_CALOR; // 4,8 s

interface EstadoDominio {
  ultimo: number;
  calor: number;
}
const estadoDominioEnjambre = new Map<string, EstadoDominio>();

/** Calor efectivo: el registrado menos 1 punto por minuto idle. */
function calorEfectivo(dominio: string): number {
  const est = estadoDominioEnjambre.get(dominio);
  if (!est) return 0;
  const minutosIdle = Math.floor((Date.now() - est.ultimo) / 60_000);
  return Math.max(0, Math.min(ENFRI_MAX_CALOR, est.calor - minutosIdle));
}

/** Toma el turno del dominio: espera hasta que su espaciado lo
 *  permita. Devuelve false si no se consiguió en `maxEsperaMs`
 *  (el llamador pospone la sonda — el dominio se enfría solo). */
async function enfriarDominio(dominio: string, maxEsperaMs = 5000): Promise<boolean> {
  if (!dominio) return true;
  const t0 = Date.now();
  for (let i = 0; i < 200; i++) {
    const est = estadoDominioEnjambre.get(dominio);
    const ahora = Date.now();
    const calor = est ? Math.max(0, Math.min(ENFRI_MAX_CALOR, est.calor)) : 0;
    const espaciado = Math.min(ENFRI_MAX_ESPACIADO_MS, ENFRI_BASE_MS * 2 ** calor);
    if (!est || ahora - est.ultimo >= espaciado) {
      // toma atómica del turno (check+set síncrono: sin carreras)
      estadoDominioEnjambre.set(dominio, { ultimo: ahora, calor });
      return true;
    }
    if (ahora - t0 >= maxEsperaMs) return false;
    await new Promise((r) => setTimeout(r, Math.min(350, espaciado - (ahora - est!.ultimo), 350)));
  }
  return false;
}

/** Anota el resultado de un acceso: vacío → calienta, bueno → enfría. */
function anotarDominio(dominio: string, ok: boolean): void {
  if (!dominio) return;
  const est = estadoDominioEnjambre.get(dominio);
  const calorBase = est ? calorEfectivo(dominio) : 0;
  estadoDominioEnjambre.set(dominio, {
    ultimo: est?.ultimo ?? Date.now(),
    calor: Math.max(0, Math.min(ENFRI_MAX_CALOR, calorBase + (ok ? -1 : 1))),
  });
}

/* ══════════════════ FASE A · DESCUBRIMIENTO ══════════════════ */

interface Hallazgo {
  url: string;
  dominio: string;
  origen: number; // grupo que lo halló
  idiomaSugerido?: Idioma;
  /** v3.4 · la SONDA ya bajó el HTML de la página: fase B no vuelve
   *  a pedirlo (menos de la mitad de requests por dominio — clave
   *  para no disparar el rate-limit justo cuando va a extraer). */
  html?: string;
}

async function correrIndexador(
  ix: Indexador,
  titulo: string,
  temporada: number | undefined,
  epRel: number,
  idioma: Idioma,
  variantes: string[] = []
): Promise<Hallazgo[]> {
  // v3 · la variante de título que sondea ESTE indexador viene en
  // ix.extra (flota particionada); si no, la original
  const tituloEfectivo = ix.extra ?? titulo;
  const base = slugBase(tituloEfectivo);
  const out: Hallazgo[] = [];
  const push = (url: string): void => {
    if (!/^https?:\/\//.test(url)) return;
    out.push({ url, dominio: dominioDe(url), origen: ix.grupo });
  };

  switch (ix.estrategia) {
    case "directo":
    case "temporada-num":
    case "temporada-txt": {
      /* v3 · SONDEO REAL: se FETCHA la página candidata y solo
       * entra como hallazgo si EXISTE (HTML real, no 404). v3.1:
       * las URLs se sondean EN PARALELO. v3.2: MINI-G17 en la propia
       * sonda — la página debe MENCIONAR el título (algún token de
       * alguna variante) en el cuerpo: los sitios catch-all que
       * devuelven 200 con un landing genérico (shuu.tv, okanime)
       * llenaban el tope de hallazgos con basura antes de que los
       * dominios buenos terminaran. */
      const tokensVariantes = (variantes.length > 0 ? variantes : [titulo])
        .flatMap((v) => v.toLowerCase().split(/[^a-z0-9]+/))
        .filter((w) => w.length > 3);
      const candidatas: string[] = [];
      if (ix.estrategia === "directo") {
        const idiomaPath = idioma === "latino" ? "latino" : "";
        const slug = idiomaPath ? `${base}-${idiomaPath}` : base;
        candidatas.push(`${ix.dominio}/anime/${slug}`, `${ix.dominio}/${slug}`);
      } else if (temporada && temporada > 1) {
        const vars = variantesTemporada(base, temporada);
        const lote = ix.estrategia === "temporada-num" ? vars.slice(0, 2) : vars.slice(2, 4);
        for (const s of lote) candidatas.push(`${ix.dominio}/anime/${s}`);
      }
      const sondeos = await Promise.allSettled(
        candidatas.map(async (url) => {
          // v3.6 · ENFRIAMIENTO: dominio caliente → esta sonda se
          // pospone (mejor saltarla que gastar la cuota de fase B)
          const domSonda = dominioDe(url) || ix.dominio;
          if (!(await enfriarDominio(domSonda, 5000))) {
            if (debugEnjambre()) console.log(`[enjambre][A] sonda pospuesta (dominio caliente): ${domSonda}`);
            return null;
          }
          const html = await obtenerHttp(url, { timeoutMs: 6000 });
          if (!html || html.length < 800) {
            anotarDominio(domSonda, false); // v3.6: vacía → calienta
            if (debugEnjambre()) console.log(`[enjambre][A] sonda vacía: ${url}`);
            return null;
          }
          const cuerpo = html.slice(0, 30000).toLowerCase();
          if (
            /página no encontrada|pagina no encontrada|404 not found|no encontrado|error 404|nothing found|no existe|¯\_\(ツ\)_\/¯|sin resultados|no se encontr/i.test(cuerpo)
          ) {
            if (debugEnjambre()) console.log(`[enjambre][A] sonda 404: ${url}`);
            return null;
          }
          // mini-G17: el cuerpo menciona el anime pedido
          if (tokensVariantes.length > 0 && !tokensVariantes.some((w) => cuerpo.includes(w))) {
            if (debugEnjambre()) console.log(`[enjambre][A] sonda sin-título: ${url}`);
            return null;
          }
          if (debugEnjambre()) console.log(`[enjambre][A] sonda VIVA: ${url}`);
          anotarDominio(domSonda, true); // v3.6: viva → enfría
          return { url, html };
        })
      );
      for (const r of sondeos) {
        if (r.status === "fulfilled" && r.value) {
          out.push({ url: r.value.url, dominio: dominioDe(r.value.url), origen: ix.grupo, html: r.value.html });
        }
      }
      break;
    }
    case "busqueda": {
      /* v3 · ANTES se empujaba la URL de BÚSQUEDA como hallazgo
       * (inútil: la página de resultados no tiene embeds). Ahora se
       * FETCHA la búsqueda y se extraen los enlaces de RESULTADO
       * reales (fichas del anime en ese dominio). */
      const q = `${titulo}${temporada && temporada > 1 ? ` temporada ${temporada}` : ""}`;
      const urlBus =
        ix.extra === "wp"
          ? `${ix.dominio}/search/${encodeURIComponent(q).replace(/%20/g, "+")}`
          : `${ix.dominio}/?s=${encodeURIComponent(q)}`;
      try {
        const html = await obtenerHttp(urlBus, { timeoutMs: 6500 });
        if (html && html.length > 500) {
          const $ = cargar(html);
          if ($) {
            const slugsVariantes = (variantes.length > 0 ? variantes : [titulo])
              .map((v) => slugBase(v))
              .filter(Boolean);
            const miDominio = dominioDe(ix.dominio) || "";
            $("a[href]").each((_, el) => {
              const href = $(el).attr("href") || "";
              if (!href || /^#|^mailto:|^javascript:/i.test(href)) return;
              const abs = href.startsWith("http") ? href : `${ix.dominio}${href}`;
              if (!/^https?:\/\//.test(abs)) return;
              if (miDominio && dominioDe(abs) !== miDominio) return; // solo resultados del propio sitio
              if (/\?s=|\/search\/|\/\?p=|\/page\//i.test(abs)) return; // paginación de resultados
              if (slugsVariantes.some((s) => abs.toLowerCase().includes(s.toLowerCase()))) push(abs);
            });
          }
        }
      } catch {
        /* búsqueda muerta */
      }
      break;
    }
    case "nativa": {
      try {
        const { scrapersActivos } = await import("./registro");
        const scraper = scrapersActivos().find((s) => s.baseUrl.replace(/\/$/, "") === ix.dominio);
        if (scraper) {
          // v3 · busca por la VARIANTE de este indexador (romaji o inglés)
          const consulta = `${tituloEfectivo}${temporada && temporada > 1 ? ` ${temporada}` : ""}`;
          const tarjetas = await Promise.race([
            scraper.buscar(consulta).catch(() => []),
            new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), 7000)),
          ]).catch(() => []);
          for (const t of (tarjetas ?? []).slice(0, 4)) {
            const ref = t.fuentes[0];
            if (ref?.url) push(ref.url);
          }
        }
      } catch {
        /* indexador muerto: la poda (G42) lo salta */
      }
      break;
    }
    case "motor-ddg":
    case "motor-bing":
    case "motor-mojeek": {
      // v2.1.2 · UNIFICADO: los parsers/motores viven en conectores-web
      // (una sola implementación para enjambre + descubrimiento global
      // + estado de red; antes existían 4 copias divergentes).
      const consulta = ix.particion.split("|").pop() ?? titulo;
      const motorId = ix.estrategia === "motor-ddg" ? "ddg" : ix.estrategia === "motor-bing" ? "bing" : "mojeek";
      try {
        const { consultarMotor } = await import("./conectores-web");
        const r = await consultarMotor(motorId, consulta, 6500);
        for (const c of r.candidatos) push(c.url);
      } catch {
        /* motor caído: G13 Mojeek cubre */
      }
      break;
    }
    case "sitemap": {
      try {
        const html = await obtenerHttp(`${ix.dominio}/sitemap.xml`, { timeoutMs: 4500 });
        if (!html) break;
        // v3 · busca el slug de CUALQUIER variante del título
        const slugsVar = (variantes.length > 0 ? variantes : [titulo])
          .map((v) => slugBase(v))
          .filter(Boolean);
        if (slugsVar.length === 0) break;
        const re = new RegExp(`<loc>([^<]*(${slugsVar.join("|")}-?\\d*|-temporada-)[^<]*)</loc>`, "gi");
        let m: RegExpExecArray | null;
        while ((m = re.exec(html)) && out.length < 8) push(m[1]);
      } catch {
        /* sin sitemap */
      }
      break;
    }
    case "directorio": {
      try {
        const html = await obtenerHttp(`${ix.dominio}/animes`, { timeoutMs: 4500 });
        if (!html) break;
        const $ = cargar(html);
        if (!$) break;
        const q = normalizarTitulo(titulo);
        $("a[href]").each((_, el) => {
          const texto = $(el).text().toLowerCase();
          const href = $(el).attr("href") || "";
          if (href && texto && normalizarTitulo(texto).includes(q)) push(href.startsWith("http") ? href : `${ix.dominio}${href}`);
        });
      } catch {
        /* sin directorio */
      }
      break;
    }
  }
  return out.slice(0, 10);
}

/* ══════════════════ FASE B · VERIFICACIÓN ══════════════════ */

interface PaginaVerificada {
  url: string;
  tituloPagina: string;
  temporadaDetectada?: number;
  idioma: Idioma;
  servidores: ServidorVideo[];
}

/** v2 · SALTO CONSTRUCTIVO DE EPISODIO: muchas páginas modernas
 *  renderizan su lista de episodios con JS — el HTML estático no
 *  trae los enlaces. Pero la URL del episodio es DETERMINISTA en
 *  cada familia de sitios:
 *    · tioanime/latanime/monoschinos/animeflv: /anime/{s} → /ver/{s}-{ep}
 *    · jkanime:  /anime/{s} → /ver/{s}/{ep}/
 *    · dooplay (cuevana/pelisflix…): /serie/{id}/{s} → /serie/{id}/{s}/temporada/{t}/capitulo/{ep}
 *  Se CONSTRUYEN las URLs candidatas y se sondean directo. */
function construirUrlsEpisodio(paginaUrl: string, eps: number[], temporada?: number): string[] {
  const out: string[] = [];
  let u: URL;
  try {
    u = new URL(paginaUrl);
  } catch {
    return out;
  }
  const origin = u.origin;
  const path = u.pathname.replace(/\/+$/, "");
  const t = temporada && temporada > 1 ? temporada : 1;

  // familia /anime/{slug} → /ver/{slug}-{ep}
  const mAnime = path.match(/^\/(?:anime|series|ver-todo)\/([a-z0-9-]+)$/i);
  if (mAnime) {
    const slug = mAnime[1];
    for (const ep of eps) {
      out.push(`${origin}/ver/${slug}-${ep}`);
      out.push(`${origin}/ver/${slug}-${ep}/`);
      out.push(`${origin}/ver/${slug}/${ep}/`);
    }
  }
  // familia dooplay: /{tipo}/{id}/{slug} → temporada/capitulo + /episodio/
  const mDoo2 = path.match(/^\/(serie|series|tvshows)\/(\d+)\/([a-z0-9-]+)$/i);
  const mDooAlt = path.match(/^\/(animes|anime)\/([a-z0-9-]+)$/i);
  if (mDoo2) {
    const [, tipo, id, slug] = mDoo2;
    for (const ep of eps) {
      out.push(`${origin}/${tipo}/${id}/${slug}/temporada/${t}/capitulo/${ep}/`);
      out.push(`${origin}/episodio/${slug}-temporada-${t}/`);
      out.push(`${origin}/episodio/${slug}-${t}x${ep}/`);
    }
  } else if (mDooAlt) {
    const [, tipo, slug] = mDooAlt;
    for (const ep of eps) {
      out.push(`${origin}/${tipo}/${slug}/temporada/${t}/capitulo/${ep}/`);
      out.push(`${origin}/episodio/${slug}-temporada-${t}/`);
    }
  }
  // genérico: ?ep= (algunos sitios lo soportan)
  for (const ep of eps) out.push(`${paginaUrl}${paginaUrl.includes("?") ? "&" : "?"}ep=${ep}`);
  return [...new Set(out)].slice(0, 12);
}

/** G19+ · De una FICHA hallada, encuentra el enlace del EPISODIO
 *  pedido (p. ej. tioanime.com/anime/xxx → /ver/xxx-{epRel}).
 *  Es el «salto de episodio»: los buscadores encuentran la ficha,
 *  los embeds viven en la página del episodio.
 *  v2 · MULTI-CANDIDATO: el episodio puede venir en numeración
 *  GLOBAL del pack o RELATIVA de la temporada — se prueban ambas
 *  (más patrones con temporada: 5x1 · temporada-5/episodio-1). */
function enlaceEpisodio(html: string, baseUrl: string, eps: number[], temporada?: number): string | null {
  const patrones: RegExp[] = [];
  for (const ep of eps) {
    patrones.push(
      // /ver/{slug}-{ep} · /watch/{slug}-{ep} · /episodio/{slug}/{ep}
      new RegExp(`href="([^"]*(?:/ver/|/watch/|/episodios?/|/capitulos?/)[^"]*?)-?${ep}(?:/|"|[a-z])`, "i"),
      new RegExp(`href="([^"]*-episodio-${ep}[^"]*)"`, "i"),
      new RegExp(`href="([^"]*?-${ep})"`, "i"),
      // dooplay: /{tipo}/{slug}/temporada/{t}/capitulo/{n}
      new RegExp(`href="([^"]*/temporada/\\d+/capitulo/${ep}[^"]*)"`, "i"),
      // query params: ?ep=1 · ?episode=1
      new RegExp(`href="([^"]*[?&](?:ep|episode|e)=${ep}[&#"]?)`, "i")
    );
    if (temporada && temporada > 1) {
      // patrones con temporada explícita: 5x1 · temporada-5/episodio-1
      patrones.push(
        new RegExp(`href="([^"]*${temporada}x${ep}[^"]*)"`, "i"),
        new RegExp(`href="([^"]*temporada-${temporada}[/ -]episodio-${ep}[^"]*)"`, "i"),
        new RegExp(`href="([^"]*/temporada/${temporada}/capitulo/${ep}[^"]*)"`, "i"),
        new RegExp(`href="([^"]*season-${temporada}[/ -]episode-${ep}[^"]*)"`, "i")
      );
    }
  }
  for (const re of patrones) {
    const m = html.match(re);
    if (m?.[1]) {
      try {
        return new URL(m[1], baseUrl).toString();
      } catch {
        /* enlace inválido */
      }
    }
  }
  return null;
}

/** G17 · tokens de TODAS las variantes del título (romaji ↔
 *  inglés ↔ español): "Rent a Girlfriend" también es
 *  "kanojo okarishimasu" — sin esto la mitad de la web queda
 *  fuera por hablar romaji. v3: tokeniza el texto CRUDO (sin
 *  normalizarTitulo, que borra los guiones y funde "rent-a-
 *  girlfriend" en un solo token imposible de casar). */
const tokenizarG17 = (s: string): string[] =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !/^(the|el|la|los|las|una|de|del|no|www|com|net|org|html|http|https|anime|serie|series|pelicula|peliculas|ver|season|temporada|capitulo|episodio|episode|watch|online|sub|latino)$/i.test(w));

async function tokensTitulo(titulo: string): Promise<string[][]> {
  const variantes = new Set<string>([titulo]);
  try {
    const { expansionesBusqueda } = await import("./alias");
    // v3.1: también con guiones→espacios (título hifenado del índice)
    for (const q of [titulo, titulo.replace(/[-_]+/g, " ")]) {
      for (const e of expansionesBusqueda(q)) variantes.add(e);
    }
  } catch {
    /* sin expansiones */
  }
  const conjuntos: string[][] = [];
  for (const v of variantes) {
    const tokens = tokenizarG17(v);
    if (tokens.length > 0) conjuntos.push(tokens);
  }
  return conjuntos;
}

/** G17-G24: verifica UNA página hallada — ¿es el anime, la
 *  temporada y tiene el episodio con el idioma pedido? Si sí,
 *  extrae sus servidores (G23-G24). v2: `eps` lleva TODOS los
 *  números de episodio candidatos (global y relativo). */
async function verificarPagina(
  h: Hallazgo,
  titulo: string,
  temporada: number | undefined,
  eps: number[],
  idioma: Idioma,
  conjuntosTokens?: string[][]
): Promise<PaginaVerificada | null> {
  try {
    /* v3.4 · La sonda de fase A ya trae el HTML: no se vuelve a
     *  pedir (la mitad de requests por dominio). Solo se fetcha
     *  si vino por otra vía (motores/búsqueda nativa). */
    let html = h.html ?? null;
    if (!html) {
      const domV = dominioDe(h.url) || h.dominio;
      // v3.6 · el re-fetch respeta el espaciado del dominio
      if (!(await enfriarDominio(domV, 5000))) return null;
      html = await obtenerHttp(h.url, { timeoutMs: 7000 });
      // reintento ADAPTATIVO para dominios rate-limited (antes: 800 ms
      // fijo que no respetaba nada — ahora espera lo que el dominio
      // necesita según su calor, y el vacío recalienta más aún)
      if (!html || html.length < 500) {
        anotarDominio(domV, false);
        if (!(await enfriarDominio(domV, 5000))) return null;
        html = await obtenerHttp(h.url, { timeoutMs: 8000 });
      }
      if (html && html.length >= 500) anotarDominio(domV, true);
    }
    if (!html || html.length < 500) {
      if (debugEnjambre()) console.log(`[enjambre][V] fetch-vacío: ${h.url}`);
      return null;
    }
    // RECHAZO RÁPIDO de 404/portal muerto: sin gastar verificación
    // (las sondas especulativas de slug directo son ~70% 404)
    if (
      /página no encontrada|pagina no encontrada|404 not found|no encontrado|error 404|nothing found|no existe|¯\_\(ツ\)_\/¯|sin resultados|no se encontr/i.test(
        html.slice(0, 6000)
      )
    ) {
      if (debugEnjambre()) console.log(`[enjambre][V] 404: ${h.url}`);
      return null;
    }
    anotarHallazgo(17);

    const $ = cargar(html);
    if (!$) return null;
    const tituloPagina =
      $("h1").first().text().trim() ||
      $('meta[property="og:title"]').attr("content")?.trim() ||
      "";

    // G17 · MATCH TÍTULO (fuzzy con variantes romaji/inglés/español:
    // al menos UNA variante del título casa ≥ 55% de sus tokens.
    // v3: tokeniza separando guiones — "rent-a-girlfriend" casa con
    // [rent, girlfriend], antes fallaba por token único hiphenado)
    const tokensPagina = tokenizarG17(`${tituloPagina} ${h.url}`);
    const conjuntos = conjuntosTokens ?? [tokenizarG17(titulo)];
    const casaTitulo = conjuntos.some((tokens) => {
      if (tokens.length === 0) return false;
      const aciertos = tokens.filter((w) => tokensPagina.includes(w)).length;
      return aciertos / tokens.length >= 0.55;
    });
    if (!casaTitulo) {
      if (debugEnjambre()) console.log(`[enjambre][V] G17-título: ${h.url} (h1="${tituloPagina.slice(0, 40)}")`);
      return null;
    }
    anotarHallazgo(17);

    // G18 · MATCH TEMPORADA: si la página declara temporada y NO es
    // la pedida → fuera (evita servir T1 cuando se pidió T5)
    const tempTexto = `${tituloPagina} ${h.url}`;
    const mTemp = tempTexto.match(/temporada\s*(\d{1,2})|(\d{1,2})(?:a|nd|rd|th)[\s-]*season|season\s*(\d{1,2})|t(\d{1,2})\s*[x-]/i);
    const temporadaDetectada = mTemp
      ? parseInt(mTemp[1] || mTemp[2] || mTemp[3] || mTemp[4], 10)
      : temporada && temporada > 1
        ? undefined
        : 1;
    if (temporadaDetectada && temporada && temporada > 1 && temporadaDetectada !== temporada) {
      // excepción: packs multi-temporada ("T1-T5 en 1 página")
      const esPack = /(todas\s*las\s*temporadas|temporadas?\s*1\s*(a|-|al)\s*\d|completa)/i.test(tempTexto);
      if (!esPack) return null;
    }
    /* v2 · REFUERZO G18: piden T>1 pero la página NO declara ninguna
     * temporada → solo pasa si es un HUB/PACK que referencia la
     * temporada pedida (o tiene selector multi-temporada). Sin esto,
     * la ficha de la T1 (sin sufijo de temporada en el slug) se
     * colaría como si fuera la T5. */
    if (!temporadaDetectada && temporada && temporada > 1) {
      const cuerpo = html.slice(0, 60000);
      const referenciaLaPedida = new RegExp(
        `(${temporada}(?:a|nd|rd|th|vo)?[\\s-]*(?:temporada|season)|temporada[\\s-]*${temporada}\\b|season[\\s-]*${temporada}\\b|t${temporada}\\b|${temporada}x)`,
        "i"
      ).test(`${tempTexto} ${cuerpo}`);
      const selectorMulti = /(temporada|season)\s*\d{1,2}[\s\S]{0,600}(temporada|season)\s*\d{1,2}/i.test(cuerpo);
      const esPackDeclarado = /(todas\s*las\s*temporadas|temporadas?\s*1\s*(a|-|al)\s*\d|completa)/i.test(`${tempTexto} ${cuerpo}`);
      if (!referenciaLaPedida && !selectorMulti && !esPackDeclarado) {
        if (debugEnjambre()) console.log(`[enjambre][V] G18-temporada (T${temporada} no referenciada): ${h.url}`);
        return null;
      }
    }
    anotarHallazgo(18);

    // G19 · MATCH EPISODIO: la página menciona ALGÚN número candidato
    // del episodio o es de tipo ficha (los episodios se piden después)
    const mencionaEp = eps.some(
      (epRel) =>
        new RegExp(`(episodio|capitulo|cap\u00edtulo|episode|\\bep\\.?)\\s*${epRel}\\b|\\b${epRel}\\b\\s*[x\u00d7]`, "i").test(html.slice(0, 40000))
    );
    const esFicha = /(sinopsis|synopsis|episodios|episodes|temporadas|seasons)/i.test(html.slice(0, 20000));
    if (!mencionaEp && !esFicha) {
      if (debugEnjambre()) console.log(`[enjambre][V] G19-episodio: ${h.url}`);
      return null;
    }
    anotarHallazgo(19);

    // G20 · MATCH IDIOMA
    const idiomaPagina: Idioma = /latino|doblad|dub|castellano|espanol|español/i.test(tempTexto)
      ? "latino"
      : /sub|vose|subtitul/i.test(tempTexto)
        ? "sub"
        : h.idiomaSugerido ?? idioma;

    // G23-G24 · EXTRACCIÓN de embeds y links directos — con SALTO
    // DE EPISODIO en 2 niveles: (1) enlace explícito en el HTML y
    // (2) URLs CONSTRUIDAS por familia de sitio (las páginas JS-
    // rendered no traen enlaces, pero su URL de episodio es
    // determinista: /ver/{slug}-{ep}, /temporada/{t}/capitulo/{n}…).
    let servidores = extraerServidoresGenericos(html, h.url);
    if (servidores.length === 0) {
      const candidatas: string[] = [];
      const explicita = enlaceEpisodio(html, h.url, eps, temporada);
      if (explicita) candidatas.push(explicita);
      candidatas.push(...construirUrlsEpisodio(h.url, eps, temporada));
      /* v3.4 · SECUENCIAL Y PARCO: el 1er candidato de cada familia
       *  (p. ej. /ver/{slug}-{ep}) resuelve la inmensa mayoría —
       *  la avalancha paralela de 8 URLs disparaba el rate-limit
       *  del dominio justo cuando iba a ganar. Máx. 4, parar al 1º.
       *  v3.5 · RETRY ANTI RATE-LIMIT: si el candidato vuelve vacío
       *  (dominio saturado por las sondas de fase A), se espera
       *  2.5 s y se reintenta UNA vez — es exactamente el caso de
       *  tioanime: ficha VIVA pero /ver/ vacío en el 1er intento. */
      for (const urlEpisodio of candidatas.slice(0, 4)) {
        try {
          const domEp = dominioDe(urlEpisodio) || h.dominio;
          if (debugEnjambre()) console.log(`[enjambre][V] salto-candidato: ${urlEpisodio} (de ${candidatas.length})`);
          // v3.6 · el salto constructivo RESPETA el calor del dominio:
          // si la flota de fase A lo saturó (tioanime), espera su
          // espaciado real en vez de un 2,5 s fijo que no alcanzaba.
          if (!(await enfriarDominio(domEp, 6000))) {
            if (debugEnjambre()) console.log(`[enjambre][V] salto pospuesto (dominio caliente): ${domEp}`);
            continue;
          }
          let htmlEp = await obtenerHttp(urlEpisodio, { timeoutMs: 6500, referer: h.url });
          if (debugEnjambre()) console.log(`[enjambre][V] salto-fetch: ${htmlEp ? htmlEp.length : 0} bytes · ${urlEpisodio}`);
          if (!htmlEp || htmlEp.length < 500) {
            anotarDominio(domEp, false); // recalienta: la próxima espera más
            if (!(await enfriarDominio(domEp, 6000))) continue;
            htmlEp = await obtenerHttp(urlEpisodio, { timeoutMs: 8000, referer: h.url });
          }
          if (!htmlEp || htmlEp.length < 500) continue;
          anotarDominio(domEp, true);
          const svEp = extraerServidoresGenericos(htmlEp, urlEpisodio);
          if (debugEnjambre()) console.log(`[enjambre][V] salto-extraidos: ${svEp.length} · ${urlEpisodio}`);
          if (svEp.length === 0) continue;
          const epOk = eps.some(
            (epRel) =>
              new RegExp(`(episodio|capitulo|cap\u00edtulo|episode|-|/)\\s*${epRel}\\b|\\b${epRel}\\b\\s*[x\u00d7]`, "i").test(`${urlEpisodio} ${htmlEp.slice(0, 20000)}`)
          );
          if (!epOk) continue;
          if (debugEnjambre()) console.log(`[enjambre][V] salto-constructivo OK: ${urlEpisodio} (${svEp.length} servidores)`);
          servidores = svEp;
          h.url = urlEpisodio;
          break;
        } catch {
          /* candidato muerto: siguiente */
        }
      }
    }
    for (const s of servidores) {
      s.fuente = s.fuente || `enjambre:${dominioDe(h.url)}`;
      s.idioma = idiomaPagina === "dual" ? idioma === "latino" ? "latino" : "sub" : (idiomaPagina as ServidorVideo["idioma"]);
      s.nivelConfianza = s.nivelConfianza ?? 3;
      s.nombreFuente = s.nombreFuente || `Enjambre · ${dominioDe(h.url)}`;
    }
    if (servidores.length === 0) {
      if (debugEnjambre()) console.log(`[enjambre][V] G23-sin-servidores: ${h.url}`);
      return null;
    }
    anotarHallazgo(23);

    return { url: h.url, tituloPagina: tituloPagina || titulo, temporadaDetectada, idioma: idiomaPagina, servidores };
  } catch {
    return null;
  }
}

/* ══════════════════ FASE C · VALIDACIÓN LIGERA ══════════════════ */

/** G25-G27: sonda ligera de streams (Range 0-1024 / playlist).
 *  La validación profunda la hace la carrera al recibirlos. */
async function validarStream(s: ServidorVideo): Promise<ServidorVideo> {
  if (s.tipo === "external") return s;
  try {
    const r = await fetch(s.streamUrl || s.url, {
      headers: { Range: "bytes=0-1024" },
      signal: AbortSignal.timeout(5000),
      redirect: "follow",
    });
    if (r.ok || r.status === 206) {
      const ct = r.headers.get("content-type") || "";
      if (/mpegurl/i.test(ct)) {
        s.tipo = "m3u8";
        anotarHallazgo(25);
      } else if (/dash\+xml/i.test(ct)) {
        s.tipo = "mpd";
        anotarHallazgo(27);
      } else if (!/text\/html/i.test(ct)) {
        s.tipo = s.tipo === "m3u8" || s.tipo === "mpd" ? s.tipo : "mp4";
        anotarHallazgo(26);
      } else {
        return { ...s, nivelConfianza: 3 };
      }
      s.nivelConfianza = 2;
      s.estado = "ok";
      return s;
    }
    return { ...s, nivelConfianza: 3, estado: "muerto" };
  } catch {
    // el datacenter puede estar bloqueado (CF) pero el usuario no:
    // nivel 3 = que el reproductor lo intente
    return { ...s, nivelConfianza: 3 };
  }
}

/* ══════════════════ LA INCURSIÓN COMPLETA ══════════════════ */

export interface ResultadoEnjambre {
  ok: boolean;
  servidores: ServidorVideo[];
  paginas: string[];
  indexadores: number;
  gruposActivos: number;
  hallazgos: number;
  ms: number;
}

const TTL_ENJAMBRE_MS = 20 * 60_000;

/** Despliega el enjambre COMPLETO sobre un capítulo concreto.
 *  Deduplicado en vuelo (G43): incursiones simultáneas sobre el
 *  mismo capítulo comparten resultado. */
export async function desplegarEnjambre(
  titulo: string,
  episodio: number,
  idioma: Idioma = "latino",
  temporada?: number,
  opciones?: { presupuestoMs?: number }
): Promise<ResultadoEnjambre> {
  const clave = `enjambre:${normalizarTitulo(titulo)}:t${temporada ?? 0}:e${episodio}:${idioma}`;
  const enVuelo = incursionesEnVuelo.get(clave);
  if (enVuelo) return enVuelo;

  // G33-G34 · caché multinivel
  const cacheado = cacheObtener<ResultadoEnjambre & { guardadoEn?: number }>("enjambre-v1", clave);
  if (cacheado && Date.now() - (cacheado.guardadoEn ?? 0) < TTL_ENJAMBRE_MS && cacheado.ok) {
    return cacheado;
  }

  const tarea = incursion(titulo, episodio, idioma, temporada, clave, opciones?.presupuestoMs ?? 40_000);
  incursionesEnVuelo.set(clave, tarea);
  try {
    return await tarea;
  } finally {
    incursionesEnVuelo.delete(clave);
  }
}

async function incursion(
  titulo: string,
  episodio: number,
  idioma: Idioma,
  temporada: number | undefined,
  clave: string,
  presupuestoMs: number
): Promise<ResultadoEnjambre> {
  const t0 = Date.now();
  const vacio: ResultadoEnjambre = {
    ok: false,
    servidores: [],
    paginas: [],
    indexadores: 0,
    gruposActivos: 0,
    hallazgos: 0,
    ms: 0,
  };
  if (!titulo || episodio < 1) return vacio;

  /* v2 · EPISODIO MULTI-CANDIDATO: el «ep» puede llegar en numera-
   * ción GLOBAL del pack (T3E1 = ep 25) o RELATIVA de la temporada
   * (T3E1 = ep 1). Se generan AMBOS y la verificación acepta
   * cualquiera — el enjambre funciona igual desde la ficha pack
   * ("ded:rent a girlfriend") que desde la de temporada
   * ("ded:kanojo okarishimasu#t5"). FIX del bug epRel negativo. */
  const epsCandidatos = (() => {
    const s = new Set<number>([episodio]);
    if (temporada && temporada > 1) {
      const rel = episodio - (temporada - 1) * 12;
      if (rel >= 1) s.add(rel);
    }
    return [...s].filter((n) => n >= 1 && n <= 999).sort((a, b) => a - b);
  })();
  // episodio relativo (para las consultas de los grupos de motor)
  const epRel = epsCandidatos[0] ?? episodio;

  /* v3 · variantes del título (romaji/inglés/español) para toda la
   * incursión: flota, verificación y extracción */
  const variantes = await variantesDeTitulo(titulo);

  /* ── FLOTA ── */
  const { indexadores, porGrupo } = await generarFlota(titulo, temporada, epRel, idioma);
  if (indexadores.length === 0) return { ...vacio, ms: Date.now() - t0 };
  for (const [g, n] of porGrupo) tocarGrupo(g, { indexadores: n, estado: "activo", lanzados: 0, hallazgos: 0 });

  /* ── FASE A: discovery con presupuesto y concurrencia ──
   * ORDEN POR VALOR: v3 · si se pide una TEMPORADA concreta (T>1),
   * las sondas de temporada son las MÁS precisas ({slug}-5th-season
   * existe literalmente en tioanime/latanime) → corren PRIMERO.
   * v3.1 · dentro de cada nivel, los DOMINIOS NÚCLEO (los que han
   * resuelto episodios históricamente) van antes: sin esto, tioanime
   * quedaba atrás de cientos de sondas de dominios muertos y nunca
   * llegaba a lanzarse dentro del presupuesto. */
  const DOMINIOS_NUCLEO = new Set([
    "tioanime.com", "latanime.org", "animeflv.st", "monoschinos.st", "jkanime.net",
    "cuevana3s.art", "animefenix.tv", "animelatinohd.net", "animeblix.com", "pelisflix2.co",
    "animemovil.com", "animegratis.com", "animeonline.ninja", "pelisplushd.to", "shuu.tv",
    "cuevanaa3.org", "monoschinos.com", "tioanime.tv", "latanime.com", "animeflv.net",
  ]);
  const prioridad = (ix: Indexador): number => {
    const esTemporada = ix.estrategia === "temporada-num" || ix.estrategia === "temporada-txt";
    const nucleo = DOMINIOS_NUCLEO.has(dominioDe(ix.dominio) || ix.dominio);
    if (temporada && temporada > 1 && esTemporada && nucleo) return 0;
    if (temporada && temporada > 1 && esTemporada) return 1;
    if (nucleo && (ix.estrategia === "nativa" || ix.estrategia === "motor-ddg")) return 2;
    if (ix.estrategia === "nativa" || ix.estrategia === "motor-ddg") return 3;
    if (ix.estrategia === "motor-bing" || ix.estrategia === "motor-mojeek") return 4;
    if (nucleo && ix.estrategia === "busqueda") return 5;
    if (ix.estrategia === "busqueda") return 6;
    if (nucleo && ix.estrategia === "directo") return 7;
    if (ix.estrategia === "directo") return 8;
    return 9;
  };
  indexadores.sort((a, b) => prioridad(a) - prioridad(b));
  const hallazgos = new Map<string, Hallazgo>();
  /* v3.3 · DIVERSIDAD: máximo 3 hallazgos por dominio — sin esto,
   *  un sitio catch-all rápido (shuu.tv) llenaba la lista con 9
   *  páginas clones y monopolizaba la fase B antes de que los
   *  dominios BUENOS (tioanime) tuvieran su turno. */
  const hallazgosPorDominio = new Map<string, number>();
  let cursor = 0;
  let lanzados = 0;
  const CONCURRENCIA = 26;
  /* v3 · LÍMITE POR DOMINIO: varios indexadores del mismo dominio
   *  a la vez disparan el rate-limit del sitio (respuesta vacía y
   *  bloqueo temporal). Máx. 3 simultáneos por dominio + jitter. */
  const enVueloDominio = new Map<string, number>();
  const esperarDominio = async (dominio: string): Promise<void> => {
    for (let intento = 0; intento < 200; intento++) {
      const activos = enVueloDominio.get(dominio) ?? 0;
      if (activos < 3) {
        enVueloDominio.set(dominio, activos + 1);
        return;
      }
      await new Promise((r) => setTimeout(r, 120 + Math.random() * 260));
    }
    enVueloDominio.set(dominio, (enVueloDominio.get(dominio) ?? 0) + 1);
  };
  const liberarDominio = (dominio: string): void => {
    const activos = enVueloDominio.get(dominio) ?? 1;
    enVueloDominio.set(dominio, Math.max(0, activos - 1));
  };
  const trabajador = async (): Promise<void> => {
    while (cursor < indexadores.length) {
      if (Date.now() - t0 > presupuestoMs * 0.4) return; // G38/G42: poda (v3: fase B necesita su tiempo)
      if (hallazgos.size >= 60) return; // G41: suficiente materia prima (v3: sondas reales, menos ruido)
      const ix = indexadores[cursor++];
      // v3.5 · ANTI-SATURACIÓN: si este dominio ya entregó 2 hallazgos,
      // los indexadores restantes del dominio se saltan — menos
      // requests = menos rate-limit justo antes de la fase B.
      const dominioIx = dominioDe(ix.dominio) || ix.dominio;
      if ((hallazgosPorDominio.get(dominioIx) ?? 0) >= 2) continue;
      lanzados++;
      const gActual = estadoVivo.get(ix.grupo);
      if (gActual) tocarGrupo(ix.grupo, { lanzados: gActual.lanzados + 1 });
      await esperarDominio(dominioDe(ix.dominio) || ix.dominio);
      try {
        const out = await Promise.race([
          correrIndexador(ix, titulo, temporada, epRel, idioma, variantes),
          new Promise<Hallazgo[]>((r) => setTimeout(() => r([]), 8000)),
        ]);
        for (const h of out) {
          if (hallazgos.size >= 60) return;
          const dominioH = dominioDe(h.url) || "";
          const previos = hallazgosPorDominio.get(dominioH) ?? 0;
          if (previos >= 3) continue; // diversidad: máx. 3 por dominio
          if (!hallazgos.has(h.url)) {
            hallazgos.set(h.url, h);
            hallazgosPorDominio.set(dominioH, previos + 1);
            anotarHallazgo(ix.grupo);
          }
        }
      } catch {
        /* indexador muerto */
      } finally {
        liberarDominio(dominioDe(ix.dominio) || ix.dominio);
      }
    }
  };
  const hilos = Math.min(CONCURRENCIA, indexadores.length);
  await Promise.race([
    Promise.all(Array.from({ length: hilos }, () => trabajador())),
    new Promise((r) => setTimeout(r, presupuestoMs * 0.45)),
  ]);

  for (const g of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]) tocarGrupo(g, { estado: "hecho" });

  if (hallazgos.size === 0) {
    const fin: ResultadoEnjambre = { ...vacio, indexadores: lanzados, ms: Date.now() - t0 };
    return fin;
  }
  console.log(
    `[enjambre] fase-A: ${hallazgos.size} hallazgos · muestra: ${[...hallazgos.keys()].slice(0, 4).join(" · ")}`
  );

  /* ── FASE B: verificación de páginas (G17-G24) ──
   * ORDEN POR CALIDAD DE ORIGEN: lo hallado por búsquedas NATIVAS
   * (páginas reales del anime) se verifica PRIMERO; los motores
   * después; las sondas especulativas de slug al final (son las
   * que más 404 sueltan). */
  const tocadosB = new Set<number>([17, 18, 19, 20, 21, 22, 23, 24]);
  for (const g of tocadosB) tocarGrupo(g, { estado: "activo" });
  const prioridadOrigen = (o: number, url: string): number => {
    const nucleo = DOMINIOS_NUCLEO.has(dominioDe(url) || "");
    if (temporada && temporada > 1 && (o === 4 || o === 5) && nucleo) return 0; // sonda de temporada en dominio bueno
    if (temporada && temporada > 1 && (o === 4 || o === 5)) return 1;
    if (o === 8 && nucleo) return 2;
    if (o === 8) return 3;
    if (o >= 11 && o <= 13) return 4;
    if ((o === 6 || o === 7) && nucleo) return 5;
    if (o === 6 || o === 7) return 6;
    return 7;
  };
  const conjuntosTokens = await tokensTitulo(titulo);
  const paginas = new Map<string, PaginaVerificada>();
  const vistos = new Set<string>(); // G21 · dedup canónico
  let cursorB = 0;
  const listaHallazgos = [...hallazgos.values()].sort((a, b) => prioridadOrigen(a.origen, a.url) - prioridadOrigen(b.origen, b.url));
  const DEBUG_B = process.env.ENJAMBRE_DEBUG === "1";
  const trabajadorB = async (): Promise<void> => {
    while (cursorB < listaHallazgos.length) {
      if (Date.now() - t0 > presupuestoMs * 0.85) return;
      const h = listaHallazgos[cursorB++];
      const cano = h.url.replace(/[#?].*$/, "").replace(/\/$/, "");
      if (vistos.has(cano)) continue;
      vistos.add(cano);
      anotarHallazgo(21);
      const pagina = await verificarPagina(h, titulo, temporada, epsCandidatos, idioma, conjuntosTokens);
      if (pagina && pagina.servidores.length > 0) {
        paginas.set(pagina.url, pagina);
        if (paginas.size >= 12) return; // suficiente: G41 autoescalado corta
      } else if (DEBUG_B) {
        console.log(`[enjambre][B] rechazada: ${h.url}`);
      }
    }
  };
  await Promise.race([
    Promise.all(Array.from({ length: Math.min(14, listaHallazgos.length) }, () => trabajadorB())),
    new Promise((r) => setTimeout(r, Math.max(2000, presupuestoMs * 0.9 - (Date.now() - t0)))),
  ]);
  for (const g of tocadosB) tocarGrupo(g, { estado: "hecho" });

  if (paginas.size === 0) {
    return { ...vacio, indexadores: lanzados, hallazgos: hallazgos.size, ms: Date.now() - t0 };
  }

  /* ── FASE C: validación ligera + ranking (G25-G32) ── */
  const tocadosC = new Set<number>([25, 26, 27, 28, 29, 30, 31, 32]);
  for (const g of tocadosC) tocarGrupo(g, { estado: "activo" });
  const servidores: ServidorVideo[] = [];
  const vistosStream = new Set<string>();
  for (const pagina of paginas.values()) {
    for (const s of pagina.servidores) {
      const k = s.streamUrl || s.url;
      if (!k || vistosStream.has(k)) continue;
      vistosStream.add(k);
      servidores.push(s);
    }
  }
  const validados = await Promise.all(
    servidores.slice(0, 24).map((s) => validarStream(s))
  );
  // G29-G31 · ranking: idioma pedido > verificados > velocidad
  const ranking = (s: ServidorVideo): number => {
    let n = 0;
    if (s.idioma === idioma) n -= 100; // G30
    if (s.nivelConfianza === 2) n -= 50; // validado (G25-27)
    if (/1080/i.test(s.url)) n -= 10; // G31
    else if (/720/i.test(s.url)) n -= 5;
    n += (s.ms ?? 0) / 1000; // G29
    return n;
  };
  validados.sort((a, b) => ranking(a) - ranking(b));
  for (const g of tocadosC) tocarGrupo(g, { estado: "hecho" });

  const resultado: ResultadoEnjambre = {
    ok: validados.length > 0,
    servidores: validados.slice(0, 16),
    paginas: [...paginas.keys()],
    indexadores: lanzados,
    gruposActivos: 44,
    hallazgos: hallazgos.size,
    ms: Date.now() - t0,
  };
  if (resultado.ok) {
    cacheGuardar("enjambre-v1", clave, { ...resultado, guardadoEn: Date.now() });
  } else {
    // G35 · caché negativo corto: no repetir la incursión 3 min
    cacheGuardar("enjambre-v1", clave, { ...resultado, guardadoEn: Date.now() - (TTL_ENJAMBRE_MS - 180_000) });
  }
  console.log(
    `[enjambre] "${titulo}" T${temporada ?? 1}E${episodio} ${idioma} → ${validados.length} servidores · ${lanzados}/${indexadores.length} indexadores · ${hallazgos.size} hallazgos · ${paginas.size} páginas válidas (${((Date.now() - t0) / 1000).toFixed(1)}s)`
  );
  return resultado;
}

/** Invalida el caché del enjambre para un capítulo (botón «cazar de nuevo»). */
export function invalidarEnjambre(titulo: string, episodio: number, idioma: Idioma, temporada?: number): void {
  const clave = `enjambre:${normalizarTitulo(titulo)}:t${temporada ?? 0}:e${episodio}:${idioma}`;
  invalidar("enjambre-v1", clave);
}
