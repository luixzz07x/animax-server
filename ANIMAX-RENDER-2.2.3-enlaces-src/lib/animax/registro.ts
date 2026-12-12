// ─────────────────────────────────────────────────────────────
// ANIMAX · Registro de fuentes (el corazón de la VELOCIDAD).
//  - Todas las consultas a fuentes van en PARALELO (Promise.all)
//  - Timeout por fuente (3s búsqueda / 7s detalle): la fuente lenta
//    se ignora y se muestran las demás (failover silencioso)
//  - Caché TTL en cada nivel (ver cache.ts)
//  - Búsqueda unificada + deduplicación + indexado oportunista
//  - PRIORIDAD LATINO: el idioma de una entrada es el MEJOR idioma
//    disponible entre todas sus fuentes (latino > dual > sub)
//  - DISPONIBILIDAD: nunca se devuelven entradas muertas (0 episodios
//    y sin fuente viva); el detalle y los servidores re-buscan en
//    vivo por título si hace falta (fallback universal)
// ─────────────────────────────────────────────────────────────

import tuningJson from "./fuentes.json";
import { conCache, invalidar, obtener, guardar } from "./cache";
import { repartoTemporadasPara } from "./franquicias";
import {
  normalizarTitulo,
  numeroTemporada,
  sinMarcadorTemporada,
  dominioDe,
} from "./http";
import { expansionesBusqueda } from "./alias";
import { parsearConsulta, terminosDeBusqueda, coincideDifusa, puntuarPorConsulta } from "./consulta";
import { registrarEpLatino, episodioLatinoDinamico } from "./doblaje-estado";
import {
  deduplicar,
  deduplicarFeed,
  ordenarPorRelevancia,
  slugDeduplicado,
  claveDeduplicada,
  mejorIdioma,
  grupoDeFuente,
  fusionarPorAniList,
  deduplicarPeliculas,
} from "./dedupe";
import {
  catalogoIndice,
  entradaATarjeta,
  enriquecerConIndice,
  indexarAnime,
  indexarTarjetas,
  leerIndice,
  registrarEpisodios,
  type EntradaIndice,
} from "./indice";
import { fuentesTurbo, turboListo } from "./turbo";
import type {
  AnimeCard,
  AnimeDetalle,
  AnimeFuenteRef,
  EpisodioFeed,
  EpisodioItem,
  Idioma,
  RespuestaAPI,
  Scraper,
  ServidorVideo,
  TemporadaRef,
} from "./types";

import animeflv from "./scrapers/animeflv";
import tioanime from "./scrapers/tioanime";

import monoschinos from "./scrapers/monoschinos";
import jkanime from "./scrapers/jkanime";

import shuu from "./scrapers/shuu";
import animegratis from "./scrapers/animegratis";

import animefenix from "./scrapers/animefenix";
import animelatinohd from "./scrapers/animelatinohd";
import pelisplushd from "./scrapers/pelisplushd";

// Las 4 fuentes de Seekee (standby: se activan solas cuando el
// servidor pueda alcanzarlas — ver scrapers/seekee.ts y reanimacion.ts)
import { sololatino, cuevana4br, pelicula123, movies321 } from "./scrapers/seekee";
import { pelisflix, cuevana3now } from "./scrapers/pelisflix";

// Familia PELISCUEVA — dominios de las capturas del usuario
// (cuevana3s.art + cuevanaa3.org: espejos del mismo catálogo;
// la deduplicación los fusiona en una sola entrada multi-fuente)
import { cuevana3s, cuevanaa3 } from "./scrapers/peliscueva";
// Candidatos standby de las capturas del usuario (pelisplay.cfd,
// sololatino.net, cuevana3t.pro) — motor genérico + reanimación
import { pelisplay, sololatinonet, cuevana3t } from "./scrapers/capturas";
// Pool familia DOOPLAY (la "librería" al estilo Seekee: un motor,
// decenas de dominios candidatos que se activan al revivir)
import { scrapersPoolDooplay } from "./scrapers/dooplay";
import { scrapersSuperpool, entradasSuperpool } from "./scrapers/superpool";
// Scrapers anime extra en standby (dominios bloqueados/rotativos)
import animeblix from "./scrapers/animeblix";
import animedlatino from "./scrapers/animedlatino";
import animemovil from "./scrapers/animemovil";
import animeonline from "./scrapers/animeonline";

import doramasflix from "./scrapers/doramasflix";
import latanime from "./scrapers/latanime";
import { fuenteActivada } from "./reanimacion";
// RED VIVA DE FUENTES: dominios descubiertos por el daemon
// (mini-services/red · puerto 3034) sobre el catálogo mega de
// 2000+ dominios + cosecha de enlaces. El puente los lee del
// archivo db/red-nodos.json con caché por mtime.
import { scrapersRed, nombresRed, dominiosVivosRed } from "./red/puente";

interface FuenteCfg {
  id: string;
  nombre: string;
  baseUrl: string;
  idioma: string;
  grupo: string;
  activo: boolean;
  verificado?: boolean;
  /** Fuente en espera: bloqueada desde IPs de datacenter pero el
   *  health-check la sondea y la activa en caliente al responder. */
  reanimar?: boolean;
}

const CFG = tuningJson as unknown as {
  fuentes: FuenteCfg[];
  tuning: Record<string, number>;
};
const TUN = CFG.tuning;

/** Módulos disponibles por id (la fuente solo se usa si está activa
 * en fuentes.json O si el health-check la reanimó en caliente). */
const MODULOS: Record<string, Scraper> = {
  animeflv,
  tioanime,
  monoschinos,
  jkanime,
  shuu,
  animegratis,
  animefenix,
  animelatinohd,
  pelisplushd,
  pelisflix,
  cuevana3now,
  sololatino,
  cuevana4br,
  pelicula123,
  movies321,
  doramasflix,
  latanime,
  // Familia peliscueva (capturas del usuario)
  cuevana3s,
  cuevanaa3,
  // Candidatos standby de las capturas
  pelisplay,
  sololatinonet,
  cuevana3t,
  // Scrapers anime extra en standby
  animeblix,
  animedlatino,
  animemovil,
  animeonline,
};

/* ═══════════════════════════════════════════════════════════
 * v2.2 · PROVEEDORES DE LA PLATAFORMA "netpop/loklok" — los 8
 * dominios del pliego + el hermano de pruebas VIVO (loklok).
 * Investigación 2026-12-06: misma plataforma tras Cloudflare
 * (bloquea IPs de datacenter); protocolo del api firmado
 * REPRODUCIDO (sign/aesKey/AES) y verificado en el hermano
 * (getPlayInfo → mediaUrl m3u8, 200 application/vnd.apple.mpegurl).
 * Los 8 van activo:false + reanimar:true (se activan en caliente
 * cuando la IP de despliegue lo permita); loklok VIVO como fuente
 * operativa de la plataforma. Nada se rompe si están dormidos.
 * ═══════════════════════════════════════════════════════════ */
import { proveedoresPlataforma } from "./scrapers/plataforma-netpop";
for (const p of proveedoresPlataforma) {
  MODULOS[p.id] = p;
}

// Pool Dooplay: cada dominio candidato entra con su propio id
// (pelisplusis, pelisfree, pelispop, pelis123gratis…) — activo solo
// cuando el health-check verifica su firma "Posters-link".
for (const s of scrapersPoolDooplay()) MODULOS[s.id] = s;

// SUPERPOOL v2 (2026-12): +140 dominios nuevos (familia DooPlay
// hispana + clones AnimeFLV/Fenix + anime latino + sub variados).
// Entran en ESPERA: la ultraronda los sondea en cada búsqueda y el
// health-check activa EN CALIENTE los que responden — así el pool
// crece solo y nunca se queda sin fuentes ("cientos o miles").
for (const s of scrapersSuperpool()) MODULOS[s.id] = s;

// RED MEGA (2026-12): dominios VIVOS verificados por el daemon
// descubridor. Se relee en cada scrapersActivos() (caché por
// mtime en el puente) para sumar los nuevos EN CALIENTE.
// v6 · PODA con throttle: antes NUNCA se retiraban — un dominio
// descubierto quedaba en MODULOS para siempre aunque el daemon lo
// diera de baja (re-verificación sin firma). Ahora, como mucho cada
// 5 min, los scrapers de la red cuyo dominio ya NO vive en
// red-nodos.json se quitan de MODULOS (las rondas dejan de gastar
// presupuesto en muertos).
let ultimaPodaRed = 0;
const PODA_RED_CADA = 5 * 60 * 1000;

function refrescarRedEnModulos(): void {
  let nuevos = 0;
  for (const s of scrapersRed()) {
    if (!MODULOS[s.id]) {
      MODULOS[s.id] = s;
      nuevos++;
    }
  }
  if (nuevos > 0) {
    console.log(`[animax-red] +${nuevos} fuente(s) viva(s) de la red integradas en caliente`);
  }
  // PODA (throttle 5 min): fuera los de la red cuyo dominio murió.
  if (Date.now() - ultimaPodaRed < PODA_RED_CADA) return;
  ultimaPodaRed = Date.now();
  const vivos = dominiosVivosRed();
  if (vivos.size === 0) return; // archivo ilegible/vacío: no podar a ciegas
  let podados = 0;
  for (const [id, s] of Object.entries(MODULOS)) {
    if (!id.startsWith("red:") || !s) continue;
    const host = dominioDe(s.baseUrl);
    if (host && !vivos.has(host)) {
      delete MODULOS[id];
      podados++;
    }
  }
  if (podados > 0) {
    console.log(`[animax-red] -${podados} fuente(s) de la red retirada(s) de los módulos (dominio caído)`);
  }
}

/** Scrapers activos según config central (fuentes.json). Una fuente
 * inactiva con "reanimar" entra si el health-check la reanimó.
 * Además: dominios VIVOS de la red mega (daemon descubridor) —
 * ya vienen verificados por firma, entran directos. */
export function scrapersActivos(): Scraper[] {
  refrescarRedEnModulos();
  const salida: Scraper[] = [];
  const vistos = new Set<string>();
  for (const f of CFG.fuentes) {
    if ((f.activo !== false || fuenteActivada(f.id)) && MODULOS[f.id]) {
      vistos.add(f.id);
      salida.push(MODULOS[f.id]);
    }
  }
  // Superpool: dominios despertados por el health-check (en caliente)
  for (const s of scrapersSuperpool()) {
    if (!vistos.has(s.id) && fuenteActivada(s.id)) {
      vistos.add(s.id);
      salida.push(s);
    }
  }
  // Red mega: vivos verificados por el daemon (puente con caché)
  for (const s of scrapersRed()) {
    if (!vistos.has(s.id)) {
      vistos.add(s.id);
      salida.push(s);
    }
  }
  return salida;
}

/** ULTRASEARCH · pool AGRESIVO: además de las fuentes activas incluye
 *  TODAS las standby (reanimar) y el pool Dooplay completo — la ronda 2
 *  las sondea con timeout largo: la que responda se queda activada por
 *  el health-check y aporta resultados ya para siempre. */
export function scrapersUltra(): Scraper[] {
  const vistos = new Set<string>();
  const salida: Scraper[] = [];
  for (const s of scrapersActivos()) {
    vistos.add(s.id);
    salida.push(s);
  }
  for (const [id, s] of Object.entries(MODULOS)) {
    if (vistos.has(id) || !s) continue;
    vistos.add(id);
    salida.push(s);
  }
  return salida;
}

/** Nombres legibles por id (incluye el superpool y la red viva). */
const NOMBRES: Record<string, string> = Object.fromEntries([
  ...CFG.fuentes.map((f) => [f.id, f.nombre] as [string, string]),
  ...entradasSuperpool().map((e) => [e.id, e.nombre] as [string, string]),
]);

export function nombreFuente(id: string): string {
  return NOMBRES[id] || nombresRed()[id] || id;
}

/** Ejecuta una función sobre TODOS los scrapers con timeout por fuente.
 *
 *  FIX OOM (2026-12): la ultraronda lanza ~200 scrapers y cada uno
 *  hace fetch + parseo cheerio del HTML COMPLETO; 200 simultáneos
 *  (× el cron de salud encima) agotaron la RAM de 4 GB y el
 *  OOM-killer tumbó el server (medido: next-server a 2,2 GB).
 *  Ahora la ejecución usa un POOL con concurrencia acotada: mismo
 *  timeout por fuente, mismos resultados, memoria bajo control.
 *  Listas pequeñas (ronda 1) van a 32 en vuelo; las gigantes
 *  (ultraronda ~200 fuentes) a 20 — los dominios muertos fallan
 *  rápido y las oleadas avanzan solas. */
function concurrenciaDe(n: number): number {
  return n <= 64 ? 32 : 20;
}

async function enParalelo<T>(
  fn: (s: Scraper) => Promise<T>,
  timeoutMs: number,
  lista?: Scraper[]
): Promise<{ ok: { scraper: Scraper; valor: T }[]; fallidas: string[] }> {
  const scrapers = lista ?? scrapersActivos();
  if (scrapers.length === 0) return { ok: [], fallidas: [] };

  const resultados: ({ scraper: Scraper; valor: T } | null)[] = new Array(scrapers.length).fill(null);

  // PRESUPUESTO GLOBAL: la ronda nunca dura más que el timeout por
  // fuente + 2,5 s (como cuando todo se lanzaba a la vez). Las
  // tareas que arranquen cerca del límite reciben menos tiempo.
  const presupuesto = Date.now() + timeoutMs + 2500;

  const correrUno = async (i: number): Promise<void> => {
    const s = scrapers[i];
    const restante = Math.min(timeoutMs, Math.max(400, presupuesto - Date.now()));
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), restante);
    try {
      const valor = (await Promise.race([
        fn(s),
        new Promise<never>((_, rej) =>
          ctrl.signal.addEventListener("abort", () => rej(new Error("timeout")))
        ),
      ])) as T;
      resultados[i] = { scraper: s, valor };
    } catch {
      resultados[i] = null; // failover silencioso
    } finally {
      clearTimeout(t);
    }
  };

  // POOL de trabajadores: cada uno toma el siguiente índice libre y
  // lo espera; así nunca hay más de K tareas en vuelo. Pasado el
  // presupuesto, los trabajadores dejan de tomar tareas nuevas (las
  // que queden cuentan como fallidas — igual que un timeout).
  let cursor = 0;
  const total = scrapers.length;
  const k = Math.min(concurrenciaDe(total), total);
  const trabajador = async (): Promise<void> => {
    while (cursor < total) {
      if (Date.now() > presupuesto) return;
      const i = cursor++;
      await correrUno(i);
    }
  };
  await Promise.all(Array.from({ length: k }, () => trabajador()));

  const ok = resultados.filter((r): r is { scraper: Scraper; valor: T } => r !== null);
  const fallidas = scrapers.filter((s) => !ok.some((o) => o.scraper.id === s.id)).map((s) => s.id);
  return { ok, fallidas };
}

// ── BÚSQUEDA UNIFICADA (cache 1 h) ───────────────────────────
// FASE "BUSCA Y ENCUENTRA TODO": la consulta pasa por el parser de
// lenguaje natural (consulta.ts) — "quiero ver el dorama X subtitulado"
// busca X en las fuentes anime Y en doramasflix (doramas/películas/series).

export async function buscarUnificado(
  q: string,
  ultra = false,
  /** v2.1.2 · la capa A del descubrimiento global reutiliza ESTA
   *  función sin volver a ampliar (rompe la recursión
   *  buscar→ampliar→buscar…: el miss de la capa A no puede volver
   *  a disparar las capas B/C que él mismo está ejecutando). */
  opts?: { sinAmpliacion?: boolean }
): Promise<
  RespuestaAPI<{ resultados: AnimeCard[] }> & {
    fuentesOk: string[];
    fuentesFallidas: string[];
    ultra?: boolean;
  }
> {
  const inicio = Date.now();
  if (!q || q.trim().length < 2) {
    return { ok: true, data: { resultados: [] }, fuentesOk: [], fuentesFallidas: [], ms: 0 };
  }
  const clave = normalizarTitulo(q);
  // 1) PARSEAR la intención: título limpio + tipo + idioma + episodio
  const consulta = parsearConsulta(q);
  // 2) ALIAS: la consulta LIMPIA se expande a sus títulos equivalentes (p.
  //    ej. "Rent a Girlfriend" → "Kanojo Okarishimasu") y TODAS las
  //    variantes se buscan en paralelo en todas las fuentes, incluyendo
  //    las no-anime (doramasflix) para doramas/películas/series.
  const terminos = terminosDeBusqueda(consulta.titulo);

  /* ═══════════════════════════════════════════════════════
   * ULTRASEARCH · RONDA 2 (agresiva)
   * La ronda 1 (3 s, fuentes activas) devuelve lo que hay YA en
   * caché — rápido. La ronda "ultra" golpea TODO el pool de
   * scrapers (activas + standby + familia Dooplay) con timeout
   * extendido (8,5 s), fusiona con lo de la ronda 1 y REESCRIBE
   * la caché: la próxima búsqueda ya encuentra todo de una.
   * ═══════════════════════════════════════════════════════ */
  if (ultra) {
    const previo = obtener<{ resultados: AnimeCard[]; fuentesOk: string[]; fuentesFallidas: string[] }>(
      "buscar-v4",
      clave
    );
    const porTermino = await Promise.all(
      terminos.map((t) =>
        enParalelo((s) => s.buscar(t), TUN.ultraTimeoutFuenteMs ?? 8500, scrapersUltra())
      )
    );
    const tarjetas = porTermino
      .flatMap((r) => r.ok.flatMap((o) => o.valor))
      .filter((t) => t && t.titulo);
    // Las de la ronda 1 (caché) entran a la fusión para no perder
    // fuentes que ya contestaron pero ahora van lentas.
    const base = [...(previo?.resultados ?? []), ...tarjetas];
    const claves = terminos.map(normalizarTitulo).filter(Boolean);
    const sinEsp = (s: string) => s.replace(/\s+/g, "");
    const clavesC = claves.map(sinEsp).filter((c) => c.length >= 4);
    const relevantes = base.filter((t) => {
      const tn = normalizarTitulo(t.titulo);
      const tnC = sinEsp(tn);
      return (
        claves.some(
          (c) => tn.includes(c) || (c.length >= 4 && tn.length >= 4 && tn.startsWith(c.slice(0, 4)))
        ) ||
        clavesC.some((c) => tnC.includes(c)) ||
        coincideDifusa(t.titulo, consulta.titulo)
      );
    });
    const dedup = deduplicar(relevantes);
    indexarTarjetas(dedup);
    const orden = ordenarPorRelevancia(q, dedup, claves.slice(1));
    const conTipo = orden.map((t) => ({ t, extra: puntuarPorConsulta(t, consulta) }));
    conTipo.sort((a, b) => b.extra - a.extra || 0);
    const resultado = {
      resultados: conTipo.map((x) => x.t).slice(0, 48),
      fuentesOk: porTermino[0].ok.map((o) => o.scraper.id),
      fuentesFallidas: porTermino[0].fallidas,
    };
    if (resultado.resultados.length > 0) {
      guardar("buscar-v4", clave, resultado);
    }
    return {
      ok: true,
      data: { resultados: resultado.resultados },
      fuentesOk: resultado.fuentesOk,
      fuentesFallidas: resultado.fuentesFallidas,
      ultra: true,
      ms: Date.now() - inicio,
      cacheado: false,
    };
  }

  const resultado = await conCache("buscar-v4", clave, async () => {
    const porTermino = await Promise.all(
      terminos.map((t) => enParalelo((s) => s.buscar(t), TUN.timeoutFuenteMs ?? 3000))
    );
    const tarjetas = porTermino.flatMap((r) => r.ok.flatMap((o) => o.valor)).filter((t) => t && t.titulo);
    const claves = terminos.map(normalizarTitulo).filter(Boolean);
    // Filtro de seguridad: algunas fuentes (p.ej. TioAnime) devuelven su
    // listado completo cuando la búsqueda no coincide — se descartan aquí.
    // Ahora la coincidencia se acepta contra CUALQUIERA de los términos,
    // más la coincidencia DIFUSA (errores de tipeo) del parser y la
    // versión SIN ESPACIOS ("rezero…" matchea la consulta "re zero":
    // los directorios hispanos pegan el título del romaji).
    const sinEsp = (s: string) => s.replace(/\s+/g, "");
    const clavesC = claves.map(sinEsp).filter((c) => c.length >= 4);
    const relevantes = tarjetas.filter((t) => {
      const tn = normalizarTitulo(t.titulo);
      const tnC = sinEsp(tn);
      return (
        claves.some(
          (c) => tn.includes(c) || (c.length >= 4 && tn.length >= 4 && tn.startsWith(c.slice(0, 4)))
        ) ||
        clavesC.some((c) => tnC.includes(c)) ||
        coincideDifusa(t.titulo, consulta.titulo)
      );
    });
    const dedup = deduplicar(relevantes);
    indexarTarjetas(dedup); // indexado oportunista (no bloquea)
    // Orden FINAL: relevancia clásica (alias + prioridad latino) +
    // puntaje del parser (tipo pedido: dorama/pelicula/serie/anime).
    const base = ordenarPorRelevancia(q, dedup, claves.slice(1));
    const conTipo = base.map((t) => ({ t, extra: puntuarPorConsulta(t, consulta) }));
    conTipo.sort((a, b) => b.extra - a.extra || 0);
    return {
      resultados: conTipo.map((x) => x.t).slice(0, 40),
      fuentesOk: porTermino[0].ok.map((o) => o.scraper.id),
      fuentesFallidas: porTermino[0].fallidas,
    };
  });
  // Si no hubo resultados NO se guarda en caché (conCache sí lo guarda):
  // las fuentes lentas (p. ej. AnimeGratis calentando su directorio)
  // deben poder aportar en la siguiente búsqueda.
  if (resultado.resultados.length === 0 && resultado.fuentesFallidas.length > 0) {
    invalidar("buscar-v4", clave);
  }
  // ═══════════════════════════════════════════════════════
  // v2.1.2 · AMPLIACIÓN PROGRESIVA (motor global en el flujo REAL):
  // el catálogo local NUNCA limita la búsqueda externa. Si la ronda de
  // catálogos trajo POCOS resultados (< 3) o ninguno, las capas B/C
  // del descubrimiento global (APIs de metadatos + motores web reales)
  // corren DENTRO de esta misma petición y sus fichas se fusionan.
  // El índice local solo Enrique — la decisión de ampliar depende de
  // lo que las fuentes VIVAS respondieron, no de lo cacheado.
  // ═══════════════════════════════════════════════════════
  let resultadosFinales = resultado.resultados;
  let ampliacion:
    | { capas: { capa: string; ms: number; n: number; consultada: boolean; detalle?: string }[]; ms: number }
    | undefined;
  if (resultadosFinales.length < 3 && !opts?.sinAmpliacion) {
    try {
      const { descubrirGlobal } = await import("./conectores");
      const rG = await descubrirGlobal(q);
      // fusionar sin duplicar: las fichas de capas B/C traen claves
      // distintas (anilist:…/web:…) — el dedupe por título manda
      const fusion = deduplicar([...resultadosFinales, ...rG.resultados]);
      // las del catálogo primero (ya tienen fuentes hispanas);
      // las de B/C después (metadatos: fuentes on-demand)
      const porClave = new Set(resultadosFinales.map((t) => normalizarTitulo(t.titulo)));
      const ordenadas = [...resultadosFinales, ...fusion.filter((t) => !porClave.has(normalizarTitulo(t.titulo)))];
      resultadosFinales = ordenadas.slice(0, 40);
      ampliacion = { capas: rG.capas, ms: rG.ms };
      // indexar también las fichas de capas B/C (metadatos AniList/Kitsu
      // + descubrimientos web): así el DETALLE ded: de su título abre y
      // la saga/temporadas queda persistida en el índice.
      indexarTarjetas(rG.resultados);
      // cachear la VERSIÓN AMPLIADA (TTL corto propio del namespace)
      if (resultadosFinales.length > 0) {
        guardar("buscar-v4", clave, { ...resultado, resultados: resultadosFinales });
      }
    } catch {
      /* la ampliación NUNCA rompe la búsqueda base */
    }
  }
  return {
    ok: true,
    data: { resultados: resultadosFinales },
    fuentesOk: resultado.fuentesOk,
    fuentesFallidas: resultado.fuentesFallidas,
    ms: Date.now() - inicio,
    cacheado: true,
    ...(ampliacion ? { ampliacion } : {}),
  };
}

// ── ÚLTIMOS EPISODIOS (cache 10 min, renovado por cron) ──────

export async function ultimosUnificados(): Promise<
  RespuestaAPI<{ episodios: EpisodioFeed[]; populares: AnimeCard[] }>
> {
  const datos = await conCache("ultimos", "global", async () => {
    const { ok } = await enParalelo((s) => s.obtenerUltimos(), TUN.timeoutFuenteMs ?? 3000);
    // deduplicarFeed ordena LATINO primero (prioridad de idioma)
    const feed = deduplicarFeed(ok.flatMap((o) => o.valor).filter(Boolean));
    // Populares = animes que más aparecen en el feed (aprox. tendencias).
    // Se fusionan TODAS las fuentes de cada título y el idioma es el mejor
    // disponible (latino si alguna fuente del grupo latino lo lleva).
    const conteo = new Map<string, AnimeCard>();
    for (const e of feed) {
      const clave = normalizarTitulo(e.titulo);
      const prev = conteo.get(clave);
      const ref = {
        fuente: e.fuente,
        nombre: e.nombreFuente,
        slugLocal: e.slug.split("~")[1] || "",
        idioma: e.idioma as Idioma,
      };
      if (prev) {
        if (!prev.fuentes.some((f) => f.fuente === ref.fuente && f.slugLocal === ref.slugLocal)) {
          prev.fuentes = [...prev.fuentes, ref];
        }
        prev.episodioReciente = Math.max(prev.episodioReciente ?? 0, e.numero);
      } else {
        conteo.set(clave, {
          titulo: e.titulo,
          slug: slugDeduplicado(e.titulo),
          portada: e.portada,
          generos: [],
          idioma: e.idioma,
          fuentes: [ref],
          episodioReciente: e.numero,
        });
      }
    }
    const pref = (i: Idioma) => (i === "latino" ? 0 : i === "dual" ? 1 : 2);
    const populares = [...conteo.values()].map((t) => ({
      ...t,
      idioma: mejorIdioma(t.fuentes),
    }));
    // Ranking de POPULARIDAD REAL: cuántas webs distintas tienen el anime
    // (nº de fuentes) es la señal más fuerte — un anime presente en 4-5
    // fuentes es un estreno masivo; uno que solo está en 1 es nicho.
    // Empates: idioma mejor primero (latino > dual > sub) y luego el
    // episodio más reciente.
    populares.sort((a, b) => {
      const df = b.fuentes.length - a.fuentes.length;
      if (df !== 0) return df;
      const d = pref(a.idioma) - pref(b.idioma);
      if (d !== 0) return d;
      return (b.episodioReciente ?? 0) - (a.episodioReciente ?? 0);
    });
    // Indexado + registro de episodios (fire and forget)
    indexarTarjetas(populares);
    void registrarEpisodios(feed);
    // DOBLAJE DINÁMICO · aprendizaje por FEED: cada episodio publicado
    // por una fuente latina (LatAnime, MonosChinos, AnimeLatinHD…) sube
    // la frontera "latino hasta el N" al instante — sin tocar código.
    // Fire-and-forget, títulos únicos, sin bloquear la respuesta.
    const feedLatino = new Map<string, { titulo: string; ep: number }>();
    for (const e of feed) {
      if (e.idioma !== "latino") continue;
      const prev = feedLatino.get(e.slug);
      if (!prev || e.numero > prev.ep) feedLatino.set(e.slug, { titulo: e.titulo, ep: e.numero });
      if (feedLatino.size >= 40) break;
    }
    void Promise.all(
      [...feedLatino.values()].map((f) =>
        registrarEpLatino(f.titulo, f.ep, "feed").catch(() => false)
      )
    ).catch(() => undefined);
    return { episodios: feed.slice(0, 60), populares: populares.slice(0, 30) };
  });
  return { ok: true, data: datos, cacheado: true };
}

// ── DETALLE DEL ANIME ───────────────────────────────────────
/** slug global: "ded:{tituloNormalizado}" o "{fuente}~{slugLocal}" */

/** Entrada del índice → AnimeDetalle COMPLETO (con la lista de
 *  episodios vacía — nunca una AnimeCard casteada: era la causa del
 *  crash 500 "Cannot read properties of undefined (reading 'map')"). */
function entradaADetalle(e: EntradaIndice): AnimeDetalle {
  return {
    titulo: e.titulo,
    slug: e.slug,
    portada: e.portada || "",
    sinopsis: e.sinopsis || undefined,
    generos: e.generos,
    estado: e.estado || undefined,
    totalEpisodios: e.totalEpisodios,
    idioma: mejorIdioma(e.fuentes),
    tipo: e.tipo,
    fuentes: e.fuentes,
    episodios: [],
  };
}

export async function detalleUnificado(slug: string): Promise<RespuestaAPI<AnimeDetalle>> {
  if (!slug) return { ok: false, error: "slug requerido" };

  // 1) slug de una sola fuente: "tioanime~slug"
  if (slug.includes("~")) {
    const [fuente, slugLocal] = slug.split("~");
    const s = MODULOS[fuente];
    if (!s) return { ok: false, error: "fuente desconocida" };
    const detalle = await conCache("detalle-v4", slug, async () => {
      const d = await s.obtenerAnime(slugLocal);
      if (!d) return null;
      return await enriquecerConIndice(d);
    });
    if (detalle) return { ok: true, data: detalle };
    // fallback: índice (ficha mínima SIN episodios — el reproductor
    // universal resuelve cualquier episodio por título)
    const entradaFallback = await leerIndice(slugDeduplicado(slugLocal.replace(/-/g, " ")));
    if (entradaFallback) {
      const det = entradaADetalle(entradaFallback);
      // v2.1.2 · el fallback también lleva la saga AniList (temporadas[]
      // para el selector del APK — failover silencioso como siempre)
      try {
        const { buscarEnAniList, sagaCompleta } = await import("./enriquecedor");
        const r = await buscarEnAniList(det.titulo);
        if (r.tipo === "ok") {
          const primero = (r.medios ?? [])[0];
          if (primero?.id) det.temporadas = await Promise.race([
            sagaCompleta(primero.id),
            new Promise<undefined>((res) => setTimeout(() => res(undefined), 4000)),
          ]);
        }
      } catch { /* nunca rompe */ }
      return { ok: true, data: det };
    }
    return { ok: false, error: "anime no encontrado" };
  }

  // 1b) v2.1.2 · fichas de las capas B/C: "anilist:{id}:…" y "kitsu:{id}:…"
  //     La búsqueda global ahora las devuelve al APK y el DETALLE debe
  //     resolverlas (antes solo servidoresUnificado lo hacía → al abrir
  //     la ficha desde el APK moría en "anime no encontrado").
  if (/^(anilist|kitsu):/.test(slug)) {
    const detalle = await conCache("detalle-v4", slug, async () => {
      const { detalleConAniList } = await import("./descubrimiento");
      // kitsu:{id}:… → resolver el anilistId equivalente (busca el título
      // en AniList y usa su ficha oficial; si no, metadatos mínimos)
      const d = await detalleConAniList(slug);
      return d.ok ? d.data : null;
    });
    if (detalle) return { ok: true, data: detalle };
    return { ok: false, error: "anime no encontrado" };
  }

  // 2) slug deduplicado: "ded:{tituloNormalizado}"
  const entrada = await leerIndice(slug);
  const tituloOriginal = slug.replace(/^ded:/, "").replace(/ /g, "-");
  // v7 · COHERENCIA slug↔título: entrada heredada con título de OTRA
  // temporada bajo un slug genérico → manda el SLUG (ficha genérica)
  if (entrada && /^ded:/.test(slug) && !/#t\d+$/.test(slug)) {
    const t = numeroTemporada(entrada.titulo);
    if (t > 0) entrada.titulo = sinMarcadorTemporada(entrada.titulo) || entrada.titulo;
  }
  if (!entrada || entrada.fuentes.length === 0) {
    // Sin índice: intentamos con las fuentes verificadas por título
    const res = await buscarUnificado(tituloOriginal.replace(/-/g, " "));
    const primera = res.data?.resultados?.find((t) => t.slug === slug);
    if (primera && primera.fuentes[0]) {
      return detalleUnificado(primera.fuentes[0].slugLocal
        ? `${primera.fuentes[0].fuente}~${primera.fuentes[0].slugLocal}`
        : `${primera.slug}`);
    }
    return { ok: false, error: "anime no encontrado" };
  }

  // Detalle en paralelo de TODAS las fuentes indexadas → fusión
  const detalle = await conCache("detalle-v4", slug, async () => {
    // v6 · REFS DE FRANQUICIA: las refs curadas (packs latinos con
    // offset, temporadas medidas en vivo) se FUSIONAN con las del
    // índice: "ded:kanojo okarishimasu#t2" gana el pack latino aunque
    // la búsqueda viva no lo haya indexado nunca.
    const refsFinales = mezclarRefs(entrada.fuentes, await refsFranquiciaPara(slug));
    console.log(`[detalle-debug] ${slug} refsIndex=${entrada.fuentes.length} refsFinal=${refsFinales.length} (${refsFinales.map((r) => r.fuente + "~" + r.slugLocal).join("+")})`);
    const { ok } = await enParalelo(
      async (s) => {
        const delFuente = refsFinales.filter((f) => f.fuente === s.id);
        if (delFuente.length === 0) return null;
        // v6 · TODAS las refs de la fuente (un scraper puede aportar el
        // pack latino Y la ficha propia): cada una con su OFFSET aplicado.
        const pares = await Promise.allSettled(
          delFuente.map(async (ref) => {
            const d = await s.obtenerAnime(ref.slugLocal);
            if (!d) return null;
            // v6 · OFFSET de packs multi-temporada: la ficha del pack
            // trae T1+T2 (24 eps) → para la ficha de la T2 se recortan
            // los eps 13-24, se renumeran a 1-12 y el offset VIAJA en
            // las fuentes para el reproductor (ep N+12 al pack).
            if (ref.offset && ref.offset > 0) {
              const recortados = d.episodios
                .filter((e) => e.numero > ref.offset!)
                .map((e) => ({ ...e, numero: e.numero - ref.offset! }));
              d.episodios = recortados;
              d.totalEpisodios = Math.max(
                d.totalEpisodios && d.totalEpisodios > ref.offset!
                  ? d.totalEpisodios - ref.offset!
                  : 0,
                recortados.length
              );
              d.fuentes = d.fuentes.map((f) =>
                f.slugLocal === ref.slugLocal ? { ...f, offset: ref.offset } : f
              );
            }
            return d;
          })
        );
        const limpios = pares.flatMap((p) =>
          p.status === "fulfilled" && p.value ? [p.value] : []
        );
        return limpios.length > 0 ? limpios : null;
      },
      TUN.timeoutFuenteDetalleMs ?? 7000
    );
    const detalles = ok
      .flatMap((o) => (Array.isArray(o.valor) ? o.valor : o.valor ? [o.valor] : []))
      .filter((d): d is AnimeDetalle => d !== null);
    let base: AnimeDetalle | null = detalles.length > 0 ? detalles[0] : null;
    const fuentesUnion: AnimeFuenteRef[] = [];
    const vistos = new Set<string>();
    for (const d of detalles) {
      for (const f of d.fuentes) {
        const k = `${f.fuente}:${f.slugLocal}`;
        if (!vistos.has(k)) {
          vistos.add(k);
          fuentesUnion.push(f);
        }
      }
    }

    // Fusión: episodios = unión; géneros/sinopsis del primer detalle con datos
    const numeros = new Set<number>();
    let maxEpisodios = 0;
    for (const d of detalles) {
      for (const e of d.episodios) if (e.numero > 0) numeros.add(e.numero);
      // v2: se toma el MÁXIMO del total entre fuentes: una fuente puede
      // listar solo los últimos 24 links (paginación JS) mientras otra
      // declara el total real (data-total-episodes). El reproductor
      // universal resuelve cualquier episodio ≤ total vía fallback.
      maxEpisodios = Math.max(maxEpisodios, d.totalEpisodios ?? 0, d.episodios.length);
    }
    if (maxEpisodios > 0 && maxEpisodios < 3 && numeros.size > 0) {
      // total ridículo (1-2) frente a episodios listados: suele ser un
      // campo mal parseado; se ignora para no recortar la lista
      maxEpisodios = Math.max(maxEpisodios, [...numeros].pop() ?? 0);
    }
    // v12 · TOTAL CURADO POR FRANQUICIA: las fuentes mienten (cuevana
    // declara 198 eps de Rent a Girlfriend — 138 fantasma). Si la
    // franquicia declara el total REAL, MANDA sobre el máximo de fuentes
    // y la lista se genera 1..N (el Buscador Total cubre los huecos).
    const totalCurado = await totalFranquiciaSlug(slug);
    if (totalCurado && totalCurado > 0) {
      maxEpisodios = totalCurado;
      // los eps listados por fuentes fantasma (cuevana lista hasta 198)
      // se RECORTAN al total real: nadie tiene esos episodios.
      for (const n of [...numeros]) {
        if (n > totalCurado) numeros.delete(n);
      }
    }
    // Si el total declarado supera lo listado, se amplía el rango: la
    // API de servidores resuelve cualquier episodio por título/slug.
    if (maxEpisodios > numeros.size && maxEpisodios > 0) {
      for (let n = 1; n <= maxEpisodios; n++) numeros.add(n);
    }
    let episodios: EpisodioItem[] = [...numeros].sort((a, b) => a - b).map((numero) => ({ numero }));
    // v2.1.1 · TEMPORADA POR EPISODIO: si la franquicia declara el
    // reparto de tramos (Rent a Girlfriend T1=1-12…T5=49-60), cada
    // episodio lleva su temporada → la ficha genérica ya no mezcla.
    const reparto = repartoTemporadasPara(slug);
    if (reparto.length > 0) {
      episodios = episodios.map((e) => {
        const tramo = reparto.find((r) => e.numero >= r.desde && e.numero <= r.hasta);
        return tramo ? { ...e, temporada: tramo.temporada } : e;
      });
    }

    // FASE REPRODUCCIÓN TOTAL · badge de idioma POR EPISODIO (v4):
    //  · Si el título tiene frontera de doblaje conocida (medida en vivo),
    //    los caps 1..N son LATINO y los siguientes SUB — One Piece está
    //    doblado hasta el 891 y de ahí en adelante sigue SUB, igual que
    //    en las webs (Rent a Girlfriend, Black Clover… con la lista grande).
    //  · FIX 2026-12 «todo aparece como sub»: si ALGUNA fuente del anime
    //    es latina (LatAnime, familia Dooplay hispana…) TODO el catálogo
    //    se marca LATINO; si además hay fuentes sub → DUAL. Antes solo
    //    el episodio 1 recibía el badge y el resto caía a "sub" aunque
    //    el anime entero estuviera doblado al latino.
    const tituloFicha = entrada.titulo;
    const hayDual = detalles.some((d) => d.idioma === "dual");
    const hayLatino = detalles.some((d) => d.idioma === "latino");
    const haySub = detalles.some((d) => d.idioma === "sub");
    for (const e of episodios) {
      // DOBLAJE DINÁMICO: la frontera se lee de DoblajeEstado (DB+RAM),
      // que se actualiza sola con el feed latino y las reproducciones.
      if (await episodioLatinoDinamico(tituloFicha, e.numero)) e.idioma = "latino";
      // Fuente dual (sub+latino en el MISMO sitio) o mezcla de fuentes
      // latina + sub → el usuario puede elegir idioma en TODO el anime.
      else if (hayDual || (hayLatino && haySub)) e.idioma = "dual";
      // Solo fuentes latinas → doblaje latino en todos los episodios.
      else if (hayLatino) e.idioma = "latino";
      else e.idioma = "sub";
    }

    // FALLBACK DE DISPONIBILIDAD: si tras fusionar todas las fuentes
    // indexadas el anime queda con 0 episodios (fuentes muertas), se
    // re-busca EN VIVO por título en todas las fuentes activas y se
    // usa el detalle de la primera coincidencia exacta.
    if (episodios.length === 0) {
      const vivo = await detalleVivoPorTitulo(entrada.titulo);
      if (vivo) {
        base = vivo;
        episodios = vivo.episodios;
        for (const f of vivo.fuentes) {
          const k = `${f.fuente}:${f.slugLocal}`;
          if (!vistos.has(k)) {
            vistos.add(k);
            fuentesUnion.push(f);
          }
        }
      }
    }

    if (!base) {
      return {
        titulo: entrada.titulo,
        slug: entrada.slug,
        portada: entrada.portada || "",
        sinopsis: entrada.sinopsis || undefined,
        generos: entrada.generos,
        estado: entrada.estado || undefined,
        totalEpisodios: entrada.totalEpisodios,
        idioma: mejorIdioma(entrada.fuentes),
        tipo: entrada.tipo,
        fuentes: ordenarFuentesPorIdioma(entrada.fuentes),
        episodios,
      } satisfies AnimeDetalle;
    }

    const fuentesFinales = fuentesUnion.length ? fuentesUnion : entrada.fuentes;
    // v2.1.1 · TEMPORADAS[] (AniList): la saga completa para que el
    // reproductor muestre T1..T5 como fichas separadas. Failover
    // silencioso; sin anilistId no se consulta nada.
    let temporadas: TemporadaRef[] | undefined;
    try {
      // id directo del índice/ficha o resolución por título (una sola
      // consulta, con el rate-limit del enriquecedor)
      let aid = entrada.anilistId ?? base.anilistId;
      if (!aid) {
        const { buscarEnAniList } = await import("./enriquecedor");
        const r = await buscarEnAniList(sinMarcadorTemporada(entrada.titulo) || entrada.titulo);
        if (r.tipo === "ok") {
          const primero = (r.medios ?? [])[0];
          if (primero?.id) aid = primero.id;
        }
      }
      if (aid) {
        const { sagaCompleta } = await import("./enriquecedor");
        temporadas = await Promise.race([
          sagaCompleta(aid),
          new Promise<undefined>((res) => setTimeout(() => res(undefined), 4000)),
        ]);
      }
    } catch { /* la saga nunca rompe la ficha */ }
    return {
      titulo: entrada.titulo || base.titulo,
      slug: entrada.slug,
      portada: base.portada || entrada.portada || "",
      sinopsis: base.sinopsis || entrada.sinopsis || undefined,
      generos: base.generos.length ? base.generos : entrada.generos,
      estado: base.estado || entrada.estado || undefined,
      totalEpisodios: Math.max(episodios.length, maxEpisodios) || entrada.totalEpisodios,
      // Idioma = MEJOR idioma entre todas las fuentes (latino primero)
      idioma: mejorIdioma(fuentesFinales),
      tipo: base.tipo || entrada.tipo,
      fuentes: ordenarFuentesPorIdioma(fuentesFinales),
      episodios,
      temporadas,
    } satisfies AnimeDetalle;
  });
  // Un detalle pobre no se cachea: si una fuente respondió a medias
  // (p. ej. 8 episodios de 1180), la próxima petición reintenta el
  // scraping completo en vez de servir la ficha recortada 6 h.
  if (detalle && detalle.episodios.length < 10) {
    invalidar("detalle-v4", slug);
  }
  return { ok: true, data: detalle };
}

/** Re-búsqueda viva por título: devuelve el detalle de la primera
 *  coincidencia EXACTA (mismo título normalizado) con episodios. */
async function detalleVivoPorTitulo(titulo: string): Promise<AnimeDetalle | null> {
  if (!titulo) return null;
  const res = await buscarUnificado(titulo);
  const clave = normalizarTitulo(titulo);
  const candidatos = (res.data?.resultados ?? []).filter((c) => normalizarTitulo(c.titulo) === clave);
  for (const c of candidatos.slice(0, 4)) {
    const ref = c.fuentes[0];
    if (!ref || !ref.slugLocal) continue;
    const r = await detalleUnificado(`${ref.fuente}~${ref.slugLocal}`);
    if (r.ok && r.data && r.data.episodios.length > 0) {
      return r.data;
    }
  }
  return null;
}

/** Prioridad de fuentes para el "Reproducir" por defecto:
 *  LATINO primero, luego DUAL (sub+latino), luego SUB. */
export function ordenarFuentesPorIdioma(fuentes: AnimeFuenteRef[]): AnimeFuenteRef[] {
  const pref = (i: Idioma) => (i === "latino" ? 0 : i === "dual" ? 1 : 2);
  return [...fuentes].sort((a, b) => pref(a.idioma) - pref(b.idioma));
}

// ── SERVIDORES DE UN EPISODIO ───────────────────────────────

import { resolverServidores } from "./extractores";
import { aprenderHosts } from "./hosts";
import { etiquetarServidores, registrarExitoServidor } from "./salud";

/** Marca el idioma de cada servidor crudo según el grupo de su fuente:
 *  los servidores de fuentes de los grupos "latino" y "peliculas"
 *  (Cuevana, PelisPlus, PelisFlix… catálogo doblado) son idioma "latino".
 *  v6 · FIX «Rent a Girlfriend todo en sub»: el grupo "dual"
 *  (MonosChinos…) también marca "latino" cuando el scraper no declaró
 *  idioma — estos sitios OFRECEN el doblaje LAT en el mismo pack y el
 *  failover del reproductor descarta los enlaces muertos. Solo el
 *  grupo "sub" puro queda en "sub". */
function marcarIdiomaServidores(crudos: ServidorVideo[]): ServidorVideo[] {
  return crudos.map((s) => {
    if (s.idioma) return s;
    const grupo = grupoDeFuente(s.fuente);
    const idioma: Idioma =
      grupo === "sub" ? "sub" : "latino"; // latino | peliculas | dual → latino
    return { ...s, idioma };
  });
}

/** ¿La fuente sabe elegir la temporada pedida (opts.temporada)?
 *  Solo esas fuentes pueden servir refs GENÉRICAS para una ficha de
 *  temporada concreta — las demás servirían contenido de la T1. */
function fuenteSoportaTemporada(idFuente: string): boolean {
  return MODULOS[idFuente]?.soportaTemporada === true;
}

/** Filtra refs por temporada de la ficha (v7 · fix «S5E1 → S1E1»).
 *
 *  Reglas para una ficha con temporada concreta (tempFicha > 0):
 *   1. Refs con OFFSET (packs curados) → SIEMPRE pasan (desfase conocido).
 *   2. Refs ya ETIQUETADAS con temporada (la caza las marcó) → pasan.
 *   3. Refs cuyo slug local marca ESA temporada → pasan.
 *   4. Refs GENÉRICAS (sin temporada en slug) de fuentes que SABEN
 *      elegir temporada (Dooplay/PelisFlix/Cueva…) → pasan ETIQUETADAS
 *      con la temporada pedida (el scraper abrirá la página correcta).
 *   5. Resto (genéricas de fuentes sin capacidad / otras temporadas)
 *      → FUERA: servirían el episodio de OTRA temporada.
 *
 *  Ficha genérica (tempFicha = 0): solo refs genéricas (comportamiento
 *  clásico — las refs de temporada concreta no casan con un pack). */
function filtrarRefsPorTemporada(
  refs: AnimeFuenteRef[],
  tempFicha: number
): AnimeFuenteRef[] {
  if (refs.length === 0) return refs;
  if (tempFicha <= 0) {
    // v12 · BYPASS para refs curadas con OFFSET/TEMPORADA: esas refs
    // traen la numeración EXPLÍCITA del pack (p. ej. pelisflix T3 con
    // offset -24: el ep global 25 → 3x1) y sirven el contenido CORRECTO
    // aunque su slug local mencione temporada. Sin este bypass, la
    // ficha genérica de Rent a Girlfriend perdía las refs de T4/T5 y
    // esos episodios quedaban sin ninguna fuente.
    const genericas = refs.filter(
      (r) =>
        r.offset !== undefined ||
        r.temporada !== undefined ||
        !numeroTemporada((r.slugLocal || "").replace(/-/g, " "))
    );
    return genericas.length > 0 ? genericas : refs;
  }
  const salida: AnimeFuenteRef[] = [];
  for (const r of refs) {
    if (r.offset || r.temporada !== undefined) {
      salida.push(r);
      continue;
    }
    const tr = numeroTemporada((r.slugLocal || "").replace(/-/g, " "));
    if (tr === tempFicha) {
      salida.push(r);
    } else if (tr === 0 && fuenteSoportaTemporada(r.fuente)) {
      // genérica de fuente multi-temporada → etiquetada con la pedida
      salida.push({ ...r, temporada: tempFicha });
    }
  }
  return salida;
}

/** FALLBACK UNIVERSAL del reproductor: si las fuentes propias del anime
 *  no dejan NINGÚN servidor reproducible para el episodio, se busca el
 *  TÍTULO en todas las fuentes activas y se piden los servidores del
 *  episodio a cada candidata EXACTA (mismo título normalizado), para
 *  garantizar que One Piece episodio 1 y el 1000+ siempre resuelvan.
 *  Si no hay candidata exacta (p. ej. las fuentes conocen el título por
 *  otro nombre), se prueban las primeras coincidencias difusas. */
async function servidoresPorTitulo(
  titulo: string,
  episodio: number,
  yaProbadas: Set<string>,
  /** v9 · CAZA LATINO: solo fuentes que sirven doblaje (latino/dual). */
  soloLatino = false,
  /** v10 · timeout de la ronda (la caza usa el largo). */
  timeoutMs?: number
): Promise<{ servidores: ServidorVideo[]; refsUsadas: AnimeFuenteRef[] }> {
  if (!titulo) return { servidores: [], refsUsadas: [] };
  const res = await buscarUnificado(titulo);
  // Variantes del título: la propia + sus ALIAS (inglés ↔ romaji).
  // Así "Rent-a-Girlfriend" (cuevana3s) resuelve con los servidores de
  // "Kanojo, Okarishimasu" (tioanime/animeflv) — el anime es el mismo
  // aunque cada fuente lo catalogue con un nombre distinto.
  // v5 · TEMPORADA PEDIDA: "Rent a Girlfriend 3" pide la T3; una
  // candidata de OTRA temporada solo entra como último recurso.
  const temporadaPedida = numeroTemporada(titulo);
  const puntajeTemporada = (tituloCandidato: string): number => {
    const tc = numeroTemporada(tituloCandidato);
    if (tc === temporadaPedida) return 2; // misma temporada explícita
    if (tc === 0) return 1; // genérica/pack — SOLO sirve si la fuente elige temporada
    return 0; // otra temporada: NUNCA (contenido equivocado)
  };
  const variantes = new Set(
    [titulo, ...expansionesBusqueda(titulo)]
      .map((t) => normalizarTitulo(t))
      .filter((t): t is string => Boolean(t))
  );
  const resultados = res.data?.resultados ?? [];
  let candidatos = resultados.filter(
    (c) => variantes.has(normalizarTitulo(c.titulo)) && c.fuentes.length > 0
  );
  // v5: entre las candidatas exactas, SIEMPRE primero las de la misma
  // temporada (fix «siempre me manda a otro Rent a Girlfriend»).
  if (candidatos.length > 1) {
    candidatos = [...candidatos].sort(
      (a, b) => puntajeTemporada(b.titulo) - puntajeTemporada(a.titulo)
    );
    if (candidatos.some((c) => puntajeTemporada(c.titulo) > 0)) {
      candidatos = candidatos.filter((c) => puntajeTemporada(c.titulo) > 0);
    }
  }
  if (candidatos.length === 0) {
    // Coincidencia difusa: título como prefijo/sufijo de cualquiera de
    // las variantes (temporadas, "… 2nd Season"…)
    candidatos = resultados.filter((c) => {
      const nt = normalizarTitulo(c.titulo);
      if (!nt || c.fuentes.length === 0) return false;
      return [...variantes].some((v) => nt.includes(v) || v.includes(nt));
    });
    // v5: también en la rama difusa manda la temporada pedida — sin
    // esto una búsqueda de la T3 devolvía SIEMPRE la T1 (orden de
    // llegada) y el usuario acababa en el anime equivocado.
    if (candidatos.length > 1) {
      candidatos = [...candidatos].sort(
        (a, b) => puntajeTemporada(b.titulo) - puntajeTemporada(a.titulo)
      );
      if (candidatos.some((c) => puntajeTemporada(c.titulo) === 2)) {
        candidatos = candidatos.filter((c) => puntajeTemporada(c.titulo) === 2);
      }
    }
  }
  // ══ v7 · GUARDA «TEMPORADA EQUIVOCADA» ══════════════════════
  // Ficha de temporada concreta (T5) + candidata de OTRA temporada
  // (T2, T3…) = contenido equivocado garantizado → fuera SIEMPRE,
  // sin "último recurso". Las genéricas (pack) solo pasan si sus
  // fuentes SABEN elegir temporada (se etiquetan abajo); si no,
  // también fuera (servirían la T1 enmascarada).
  if (temporadaPedida > 0) {
    candidatos = candidatos.filter((c) => puntajeTemporada(c.titulo) > 0);
  }
  const refs: AnimeFuenteRef[] = [];
  const vistos = new Set<string>();
  for (const c of candidatos.slice(0, soloLatino ? 8 : 6)) {
    for (const f of c.fuentes) {
      // v9 · caza latino: las fuentes sin doblaje no entran
      if (soloLatino && f.idioma !== "latino" && f.idioma !== "dual") continue;
      const k = `${f.fuente}:${f.slugLocal}`;
      if (!vistos.has(k) && !yaProbadas.has(k)) {
        vistos.add(k);
        // v7 · ETIQUETA DE TEMPORADA: candidata genérica (pack) para una
        // ficha de temporada concreta → la ref lleva la temporada pedida
        // y el scraper abrirá la página correcta (Dooplay/PelisFlix…).
        // Las fuentes SIN capacidad quedan fuera (servirían la T1).
        if (temporadaPedida > 0 && numeroTemporada((f.slugLocal || "").replace(/-/g, " ")) === 0) {
          if (!fuenteSoportaTemporada(f.fuente)) continue;
          refs.push({ ...f, temporada: temporadaPedida });
        } else {
          refs.push(f);
        }
      }
    }
  }
  return await resolverFallback(refs, episodio, timeoutMs);
}

/** Ordinal correcto en inglés: 1→1st, 2→2nd, 3→3rd, 4→4th, 5→5th, 11→11th…
 *  (antes se generaba "5nd-season" para la T5 y la sonda jamás
 *  encontraba "kanojo-okarishimasu-5th-season"). */
function ordinalEn(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

/** SONDA DE SLUG entre fuentes LATINO/DUAL (último recurso del fallback
 *  universal): los slugs locales suelen coincidir entre fuentes (todas
 *  slugifican el mismo título romaji, p. ej. "kanojo-okarishimasu"). Si la
 *  búsqueda por título no encuentra nada (el buscador de la fuente latina
 *  no cubre su catálogo entero), se SONDEA directamente el slug en cada
 *  fuente del grupo latino/dual no probada aún. Una sonda fallida devuelve
 *  simplemente 0 servidores (inofensiva). */
async function servidoresPorSlug(
  refsConocidas: AnimeFuenteRef[],
  titulo: string,
  episodio: number,
  yaProbadas: Set<string>,
  /** v10 · timeout de la ronda (la caza usa el largo). */
  timeoutMs?: number
): Promise<{ servidores: ServidorVideo[]; refsUsadas: AnimeFuenteRef[] }> {
  const slugs = new Set<string>();
  // v7 · sondas de temporada (van aparte: llevan ETIQUETA temporada para
  // las fuentes multi-temporada) y sondas genéricas/pack (solo fuentes
  // que SABEN elegir temporada cuando la ficha pide una concreta).
  const slugsTemporada = new Set<string>();
  for (const r of refsConocidas) if (r.slugLocal) slugs.add(r.slugLocal);
  if (titulo) {
    // v10 · VARIANTES DE TÍTULO CON ALIAS: "boruto" → "boruto naruto
    // next generations": latanime publica la ficha bajo el nombre
    // LARGO y la sonda del nombre corto daba 404 → 0 servidores
    // latinos (el bug "todo suena en japonés"). Cada variante del
    // anillo de alias genera sus propias sondas de slug.
    const variantes = new Set<string>([titulo, ...expansionesBusqueda(titulo)]);
    for (const variante of variantes) {
      const base = normalizarTitulo(sinMarcadorTemporada(variante) || variante);
      if (!base) continue;
      const baseSlug = base.replace(/\s+/g, "-");
      // v5/v7 · sondas conscientes de temporada: "rent-a-girlfriend-2",
      // "rent-a-girlfriend-2nd-season", "rent-a-girlfriend-temporada-2"…
      // con ORDINAL CORRECTO (5th, no "5nd") + variantes -t5/-season-5.
      const temp = numeroTemporada(titulo);
      if (temp > 0) {
        slugsTemporada.add(`${baseSlug}-${temp}`);
        slugsTemporada.add(`${baseSlug}-t${temp}`);
        slugsTemporada.add(`${baseSlug}-${ordinalEn(temp)}-season`);
        slugsTemporada.add(`${baseSlug}-temporada-${temp}`);
        slugsTemporada.add(`${baseSlug}-season-${temp}`);
        slugsTemporada.add(`${baseSlug}-${temp}-latino`);
        slugsTemporada.add(`${baseSlug}-temporada-${temp}-latino`);
        // v11 · FICHA LATINA DEDICADA POR TEMPORADA (medido en vivo
        // 2026-12 con Rent a Girlfriend): latanime publica las
        // temporadas nuevas como "{slug}-s5-latino" — sin esta
        // variante la caza no encontraba el doblaje de T3/T4/T5.
        slugsTemporada.add(`${baseSlug}-s${temp}-latino`);
        slugsTemporada.add(`${baseSlug}-s${temp}`);
      }
      // v6 · variante del PACK LATINO: latanime publica los packs doblados
      // bajo "{slug}-latino" ("kanojo-okarishimasu-latino" = T1+T2) y su
      // buscador no los encuentra — la sonda directa es la única vía.
      // v7 · GUARDA: si la ficha pide una temporada CONCRETA, el pack
      // pelado serviría la T1 — solo entra para fuentes que saben elegir
      // temporada (etiquetadas) o fichas genéricas.
      slugs.add(`${baseSlug}-latino`);
      slugs.add(baseSlug);
    }
    // v10 · ORDEN INTELIGENTE + tope: los "-latino" PRIMERO (los packs
    // doblados de latanime son el objetivo #1), después la base pelada,
    // después las variantes de temporada. Con 12 sondas por fuente el
    // semáforo de latanime (3 concurrentes) resuelve TODO dentro del
    // timeout de 7 s (con 24 se quedaba a medias y el pack "-latino"
    // justo no llegaba: la causa de "mushoku tensei sin latino").
    const ordenadas = [...slugs].sort((a, b) => {
      const p = (s: string): number =>
        /-latino$/.test(s) ? 0 : /-castellano$/.test(s) ? 1 : /^\d|^\d|temporada|-t\d|-season/.test(s) ? 3 : 2;
      return p(a) - p(b);
    });
    slugs.clear();
    for (const s of ordenadas.slice(0, 12)) slugs.add(s);
  }
  if (slugs.size === 0 && slugsTemporada.size === 0) return { servidores: [], refsUsadas: [] };
  console.log(
    `[caza-slug] titulo="${titulo}" sondas=${slugs.size}+${slugsTemporada.size} → ${[...slugs].slice(0, 14).join(" · ")}`
  );
  const refs: AnimeFuenteRef[] = [];
  const vistos = new Set<string>();
  const tempPedida = titulo ? numeroTemporada(titulo) : 0;
  for (const s of scrapersActivos()) {
    // Solo fuentes que llevan latino (grupo "latino" o "dual"); las
    // puramente sub ya se cubren con la búsqueda por título.
    const grupo = grupoDeFuente(s.id);
    if (grupo !== "latino" && grupo !== "dual") continue;
    // v7 · SONDAS DE TEMPORADA (van primero — slug con la temporada):
    // cualquiera puede responderlas porque el slug YA codifica la T.
    for (const sl of slugsTemporada) {
      const k = `${s.id}:${sl}`;
      if (vistos.has(k) || yaProbadas.has(k)) continue;
      vistos.add(k);
      refs.push({
        fuente: s.id,
        nombre: nombreFuente(s.id),
        slugLocal: sl,
        idioma: s.idioma,
      });
    }
    for (const sl of slugs) {
      const k = `${s.id}:${sl}`;
      if (vistos.has(k) || yaProbadas.has(k)) continue;
      vistos.add(k);
      // v7 · GUARDA «TEMPORADA EQUIVOCADA»: sonda genérica/pack para una
      // ficha de temporada concreta → solo fuentes que SABEN elegir
      // temporada (etiqueta temporada); las demás servirían la T1.
      if (tempPedida > 0) {
        if (!s.soportaTemporada) continue;
        refs.push({
          fuente: s.id,
          nombre: nombreFuente(s.id),
          slugLocal: sl,
          idioma: s.idioma,
          temporada: tempPedida,
        });
      } else {
        refs.push({
          fuente: s.id,
          nombre: nombreFuente(s.id),
          slugLocal: sl,
          idioma: s.idioma,
        });
      }
      // v6 · SIN break: se sondean TODAS las variantes de slug por fuente
      // — antes solo probaba la primera ("{base}" sin temporada ni pack)
      // y el pack latino de la T2 nunca entraba en la sonda.
    }
  }
  return await resolverFallback(refs, episodio, timeoutMs);
}

/** Pide los servidores del episodio a las refs de UNA fuente (todas
 *  sus variantes de slug en paralelo, con el OFFSET aplicado) y
 *  fusiona lo que respondan. v6: antes solo se probaba la PRIMERA
 *  ref de cada fuente y la sonda multi-slug no tenía efecto.
 *  v7 · TEMPORADA: la ref puede llevar la temporada pedida (fichas
 *  "… 5th Season") y se le pasa al scraper para que abra la página
 *  de ESA temporada (fix «S5E1 → S1E1»). */
async function pedirServidoresFuente(
  s: Scraper,
  refs: AnimeFuenteRef[],
  episodio: number
): Promise<ServidorVideo[]> {
  const delFuente = refs.filter((f) => f.fuente === s.id);
  if (delFuente.length === 0) return [];
  // v12 · GUARDA DE NUMERACIÓN INVERTIDA: refs con offset negativo
  // (pelisflix T3 = global 25-36 → 3x1-12) piden episodios que NO
  // existen para su temporada (ep 5 → 5-24 = -19). Esas peticiones
  // se descartan en silencio: otra ref del pack cubre ese episodio.
  const episodioValido = (ref: AnimeFuenteRef): boolean =>
    episodio + (ref.offset ?? 0) >= 1 && episodio + (ref.offset ?? 0) <= 5000;
  // ══ v11 · REUTILIZACIÓN DE CACHÉ EN LA CAZA/FALLBACK ══════
  // El verificador masivo y las resoluciones previas van dejando en
  // "servidores-v4" entradas por fuente ("latanime~pack#ep"). La
  // caza re-sondaba esos mismos (fuente, slug, episodio) A CIEGAS —
  // compitiendo por el semáforo de latanime (3 conexiones) con el
  // verificador y muriendo en el timeout. Ahora: si la ref es una
  // numeración ESTÁNDAR (sin offset ni temporada) y ya hay caché de
  // esa fuente+slug+episodio, se usa TAL CUAL (0 ms, 0 conexiones).
  if (delFuente.length === 1) {
    const ref = delFuente[0];
    if (!episodioValido(ref)) return [];
    if (!ref.offset && ref.temporada === undefined) {
      const hit = obtener<ServidorVideo[]>(
        "servidores-v4",
        `${s.id}~${ref.slugLocal}#${episodio}`
      );
      if (hit && hit.length > 0) {
        console.log(`[caza-cache] HIT ${s.id}~${ref.slugLocal}#${episodio} → ${hit.length} servidores`);
        return hit;
      }
    }
    // v6 · OFFSET de packs multi-temporada: la ref apunta al pack
    // (eps 13-24 = T2) → al scraper se le pide el episodio AJUSTADO.
    return await s.obtenerServidores(ref.slugLocal, episodio + (ref.offset ?? 0), {
      temporada: ref.temporada,
    });
  }
  const resultados = await Promise.allSettled(
    delFuente.map(async (ref) => {
      if (!episodioValido(ref)) return [];
      if (!ref.offset && ref.temporada === undefined) {
        const hit = obtener<ServidorVideo[]>(
          "servidores-v4",
          `${s.id}~${ref.slugLocal}#${episodio}`
        );
        if (hit && hit.length > 0) {
          console.log(`[caza-cache] HIT(multi) ${s.id}~${ref.slugLocal}#${episodio} → ${hit.length}`);
          return hit;
        }
      }
      return await s.obtenerServidores(ref.slugLocal, episodio + (ref.offset ?? 0), {
        temporada: ref.temporada,
      });
    })
  );
  return resultados.flatMap((r) => (r.status === "fulfilled" ? r.value : [])).filter(Boolean);
}

/** Pide los servidores del episodio a cada ref (en paralelo), resuelve y
 *  verifica, y devuelve también las refs que APORTARON servidores.
 *  v10 · timeoutMs configurable: la CAZA LATINO ("sin importar cómo")
 *  usa 25 s porque compite con la caza por título por el mismo
 *  semáforo de latanime y las sondas lentas no deben morir a medias. */
async function resolverFallback(
  refs: AnimeFuenteRef[],
  episodio: number,
  timeoutMs?: number
): Promise<{ servidores: ServidorVideo[]; refsUsadas: AnimeFuenteRef[] }> {
  if (refs.length === 0) return { servidores: [], refsUsadas: [] };
  const { ok } = await enParalelo(
    (s) => pedirServidoresFuente(s, refs, episodio),
    timeoutMs ?? TUN.timeoutFuenteDetalleMs ?? 7000
  );
  const crudos = ok.flatMap((o) => o.valor).filter(Boolean);
  // Hosts aprendidos también en el fallback (fuentes descubiertas al vuelo)
  if (crudos.length > 0) aprenderHosts(crudos.map((s) => s.url));
  // Etiqueta cada servidor con el nombre legible de su fuente
  const etiquetados = marcarIdiomaServidores(crudos).map((s) => ({
    ...s,
    nombreFuente: nombreFuente(s.fuente),
  }));
  const servidores = await resolverServidores(etiquetados);
  // Refs ganadoras: las fuentes que aportaron al menos un servidor vivo
  const fuentesGanadoras = new Set(servidores.map((s) => s.fuente));
  const refsUsadas = refs.filter((f) => fuentesGanadoras.has(f.fuente));
  return { servidores, refsUsadas };
}

/** Refs de franquicia para un slug (import DINÁMICO: franquicias.ts
 * importa registro.ts — sin el import perezoso habría un ciclo). */
async function refsFranquiciaPara(slug: string): Promise<AnimeFuenteRef[]> {
  try {
    const { refsDirectasPara } = await import("./franquicias");
    return refsDirectasPara(slug);
  } catch {
    return [];
  }
}

/** v12 · Total REAL de episodios curado por franquicia (las fuentes
 * mienten: cuevana declara 198 eps para Rent a Girlfriend y genera
 * 138 episodios fantasma que nadie puede reproducir). */
async function totalFranquiciaSlug(slug: string): Promise<number | undefined> {
  try {
    const { totalFranquiciaPara } = await import("./franquicias");
    return totalFranquiciaPara(slug);
  } catch {
    return undefined;
  }
}

/** Fusiona refs base + extra sin duplicados "fuente:slug"; las extra
 *  pueden traer OFFSET (packs) que la ref base no conocía. */
function mezclarRefs(base: AnimeFuenteRef[], extra: AnimeFuenteRef[]): AnimeFuenteRef[] {
  if (extra.length === 0) return base;
  const mapa = new Map<string, AnimeFuenteRef>();
  for (const r of base) mapa.set(`${r.fuente}:${r.slugLocal}`, { ...r });
  for (const r of extra) {
    const k = `${r.fuente}:${r.slugLocal}`;
    const prev = mapa.get(k);
    if (!prev) mapa.set(k, { ...r });
    else if (!prev.offset && r.offset) mapa.set(k, { ...prev, offset: r.offset, temporada: r.temporada ?? prev.temporada });
    else if (prev.temporada === undefined && r.temporada !== undefined)
      mapa.set(k, { ...prev, temporada: r.temporada });
  }
  return [...mapa.values()];
}

/** ══ v11 · ANTI-DEGRADACIÓN DEL CACHÉ («nunca peor de lo que ya se supo») ══
 *
 *  Los relojes de fondo (cron de feed, verificador masivo, calentado
 *  de franquicias) re-resuelven episodios ya cacheados. Si en ese
 *  momento una fuente está congestionada (el semáforo de latanime
 *  admite 3 conexiones y el verificador las usa TODAS), la
 *  re-resolución devuelve un resultado PEOR — solo tioanime sub —
 *  y SOBRESCRIBE el bueno (mp4upload/yourupload/filemoon latinos).
 *  El usuario perdía el doblaje «aleatoriamente» hasta el siguiente
 *  TTL de 6 h: exactamente el bug «los latinos se mezclan/desaparecen».
 *
 *  Esta función archiva la mejor respuesta histórica por episodio y
 *  FUSIONA cada respuesta con lo archivado:
 *   · respuesta nueva SIN latinos + archivo CON latinos → los latinos
 *     archivados se añaden de respaldo (el failover del player tira
 *     de ellos si los nuevos links murieron — y si viven, mejor aún).
 *   · respuesta vacía + archivo con algo → se sirve el archivo.
 *   · respuesta igual de buena o mejor → se archiva la más RICA. */
function fusionAntiDegradacion(clave: string, datos: ServidorVideo[]): ServidorVideo[] {
  const archivado = obtener<ServidorVideo[]>("servidores-mejor-v1", clave);
  // Sin archivo: la nueva respuesta pasa a ser el archivo.
  if (!archivado || archivado.length === 0) {
    if (datos.length > 0) guardar("servidores-mejor-v1", clave, datos);
    return datos;
  }
  // Respuesta vacía con archivo disponible → rescate total.
  if (datos.length === 0) return archivado;
  const hayLatino = (l: ServidorVideo[]) => l.some((s) => s.idioma === "latino");
  const nuevosLatino = hayLatino(datos);
  const archLatino = hayLatino(archivado);
  if (nuevosLatino || !archLatino) {
    // Igual de buena o mejor: gana la MÁS RICA (más servidores).
    const mejor = datos.length >= archivado.length ? datos : archivado;
    guardar("servidores-mejor-v1", clave, mejor);
    if (mejor !== datos) guardar("servidores-v4", clave, mejor);
    return mejor;
  }
  // Degradación (la nueva perdió los latinos): fusión — nuevos
  // primero + latinos archivados que no estén ya en la lista.
  const vistos = new Set(datos.map((s) => s.url).filter(Boolean));
  const rescate = archivado.filter(
    (s) => s.idioma === "latino" && s.url && !vistos.has(s.url) && s.tipo !== "external"
  );
  const fusion = [...datos, ...rescate];
  guardar("servidores-mejor-v1", clave, fusion);
  guardar("servidores-v4", clave, fusion);
  return fusion;
}

export async function servidoresUnificados(
  slug: string,
  episodio: number,
  opts?: { garantizarLatino?: boolean; refrescar?: boolean }
): Promise<RespuestaAPI<{ episodio: number; servidores: ServidorVideo[] }>> {
  // REFRESCAR: invalida el caché de este episodio ANTES de resolver.
  // Motivo: los CDNs firmados (mp4upload, mixdrop…) caducan en ~1 h y
  // el caché de 6 h servía links MUERTOS → el reproductor rotaba para
  // siempre. Con ?refrescar=1 (pedido por el failover del reproductor)
  // se re-resuelve con links frescos.
  if (opts?.refrescar) {
    try {
      invalidar("servidores-v4", `${slug}#${episodio}`);
    } catch { /* nunca tumba */ }
  }
  // Determinar las fuentes para este anime
  let refs: AnimeFuenteRef[] = [];
  let tituloAnime = "";
  if (slug.startsWith("anilist:")) {
    // FICHA OFICIAL HÍBRIDA: resuelve metadatos + fuentes ON-DEMAND
    // (la búsqueda viva ya está dentro de detalleConAniList) y usa
    // sus refs para pedir los servidores — así el botón "Buscar
    // fuentes y reproducir" SÍ reproduce de verdad.
    // v10 · CACHE DE RESOLUCIÓN anilist→refs: detalleConAniList tarda
    // 10-12 s en frío (metadatos + búsqueda viva en 30 fuentes). El
    // mapeo {slugReal, titulo, refs} se cachea 1 h (y persiste en L2):
    // la 2ª petición de servidores — y el motor de carrera — sale en
    // ~0 ms. Antes CADA episodio re-resolvía la ficha entera.
    const resolucion = await conCache("anilist-refs-v1", slug, async () => {
      const { detalleConAniList } = await import("./descubrimiento");
      const det = await detalleConAniList(slug);
      if (!det.ok || !det.data) return { slug: "", titulo: "", refs: [] as AnimeFuenteRef[] };
      return {
        slug: det.data.slug && det.data.slug !== slug ? det.data.slug : "",
        titulo: det.data.titulo,
        refs: det.data.fuentes,
      };
    });
    if (resolucion && (resolucion.refs.length > 0 || resolucion.titulo)) {
      refs = resolucion.refs;
      tituloAnime = resolucion.titulo;
      if (resolucion.slug) slug = resolucion.slug;
    }
  } else if (slug.includes("~")) {
    const [fuente, slugLocal] = slug.split("~");
    const s = MODULOS[fuente];
    refs = [
      {
        fuente,
        nombre: nombreFuente(fuente),
        slugLocal,
        idioma: s ? s.idioma : "sub",
      },
    ];
    tituloAnime = slugLocal.replace(/-/g, " ");
  } else {
    // TURBO FAST-PATH: las fuentes salen del índice RAM (0 ms) y solo
    // si el índice aún no está caliente se cae a SQLite (leerIndice).
    const rapido = turboListo() ? fuentesTurbo(slug) : null;
    if (rapido && rapido.refs.length > 0) {
      refs = rapido.refs;
      tituloAnime = rapido.titulo;
    } else {
      const entrada = await leerIndice(slug);
      if (entrada) {
        refs = entrada.fuentes;
        tituloAnime = entrada.titulo;
      } else {
        const res = await detalleUnificado(slug);
        refs = res.data?.fuentes ?? [];
        tituloAnime = res.data?.titulo ?? slug.replace(/^ded:/, "").replace(/-/g, " ");
      }
    }
  }

  // ══ v7 · COHERENCIA slug↔título (índice heredado) ══════════
  // Un slug "ded:xxx" SIN sufijo #tN jamás puede llevar un título CON
  // temporada ("… 2nd Season"): la ficha pediría la T2 mientras el slug
  // promete la genérica — y el filtro de temporada descartaría TODAS
  // sus refs genéricas. Manda el SLUG: el título se normaliza a genérico.
  if (/^ded:/.test(slug) && !/#t\d+$/.test(slug)) {
    const t = numeroTemporada(tituloAnime);
    if (t > 0) tituloAnime = sinMarcadorTemporada(tituloAnime) || tituloAnime;
  }

  // ══ v6 · REFS DE FRANQUICIA (ded:/fuente~): las refs curadas se
  // suman a las del índice — el pack latino de Rent a Girlfriend T2
  // (con offset 12) entra aunque el índice solo conozca a tioanime.
  // Las refs con offset pasan SIEMPRE el filtro de temporada de abajo.
  if (!slug.startsWith("anilist:")) {
    const refsFranq = await refsFranquiciaPara(slug);
    if (refsFranq.length > 0) refs = mezclarRefs(refs, refsFranq);
  }

  // ══ v6/v7 · FIX «SIEMPRE ABRE OTRO EPISODIO» (Rent a Girlfriend) ══
  // Una ref cuyo slug local marca temporada ("rent-a-girlfriend-2",
  // "…-3rd-season", "…-temporada-3") sirve el contenido de ESA
  // temporada. Si la ficha pedida es GENÉRICA (sin temporada), pedirle
  // su "episodio 5" devolvía el 5 de OTRA temporada — exactamente el
  // bug "elijo un capítulo y me manda a otro Rent a Girlfriend".
  // Solución (v7 · filtrarRefsPorTemporada): solo corren las refs cuya
  // temporada CASA con la ficha (ficha genérica → refs genéricas;
  // ficha T5 → refs T5 + genéricas de fuentes multi-temporada
  // etiquetadas con la T5). Si el filtro vacía la lista, el fallback
  // por título (v5, consciente de temporadas) decide — nunca contenido
  // de otra temporada a ciegas.
  const tempFicha = numeroTemporada(tituloAnime);
  if (refs.length > 0) {
    refs = filtrarRefsPorTemporada(refs, tempFicha);
  }

  // FALLBACK: sin fuentes conocidas → búsqueda viva por título
  if (refs.length === 0) {
    const tituloBus = tituloAnime || slug.replace(/^ded:/, "").replace(/-/g, " ");
    const res = await buscarUnificado(tituloBus);
    const resultados = res.data?.resultados ?? [];
    // v5 · FIX «Rent a Girlfriend»: antes se tomaba resultados[0] A
    // CIEGAS y como "Rent a Girlfriend" tiene 4+ temporadas, el
    // reproductor SIEMPRE abría otra distinta a la elegida. Ahora:
    // 1) slug exacto → 2) título + temporada exactos → 3) nada (la
    // búsqueda difusa de servidoresPorTitulo ya prioriza temporada).
    const card =
      resultados.find((t) => t.slug === slug) ??
      resultados.find((t) => claveDeduplicada(t.titulo) === claveDeduplicada(tituloBus));
    if (card) {
      // v7 · el filtro de temporada TAMBIÉN sobre las refs de la
      // candidata (antes entraban sin filtrar y servían la T1)
      const refsCard = filtrarRefsPorTemporada(card.fuentes, tempFicha);
      if (refsCard.length > 0) {
        refs = refsCard;
        tituloAnime = tituloAnime || card.titulo;
      }
    }
  }
  // Último recurso (fichas anilist:/ded: sin fuente directa): el
  // fallback universal por TÍTULO busca candidatas exactas/difusas.
  if (refs.length === 0 && tituloAnime) {
    const r0 = await servidoresPorTitulo(tituloAnime, episodio, new Set());
    if (r0.servidores.length > 0) {
      const etiquetados0 = await etiquetarServidores(r0.servidores);
      if (r0.servidores.some((s) => s.idioma === "latino")) {
        void registrarEpLatino(tituloAnime, episodio, "confirmado").catch(() => false);
      }
      return { ok: true, data: { episodio, servidores: etiquetados0 } };
    }
  }
  if (refs.length === 0) return { ok: false, error: "anime no encontrado" };

  // REUTILIZACIÓN CRUZADA de caché: el mismo episodio puede pedirse bajo
  // el slug deduplicado (ded:titulo) o el de una fuente (fuente~slug) — el
  // reproductor navega por ambos. Si ya se resolvió bajo el otro slug, se
  // devuelve al instante (evita re-scrapear 30+ s el mismo episodio).
  // v7 · GUARDA ANTI-CONTAMINACIÓN: las refs con OFFSET o TEMPORADA usan
  // una numeración DISTINTA de la fuente (el ep 1 de la ficha T2 = ep 13
  // del pack) — nunca comparten clave con el episodio crudo de la fuente
  // (bug: la ficha T2 cebaría "latanime~pack#1" con SU ep 13 y la ficha
  // T1 leería el episodio equivocado al reutilizarla).
  const clavesEquivalentes: string[] = [];
  if (slug.includes("~")) {
    // Solo si la ficha es GENÉRICA: una ficha "… 5th Season" vía fuente~
    // tiene numeración relativa a la temporada, no del slug crudo.
    const tempDeFicha = numeroTemporada(tituloAnime || slug.split("~")[1].replace(/-/g, " "));
    if (tempDeFicha === 0) {
      const slugDed = slugDeduplicado(tituloAnime || slug.split("~")[1].replace(/-/g, " "));
      if (slugDed !== "ded:") clavesEquivalentes.push(`${slugDed}#${episodio}`);
    }
  } else {
    for (const r of refs) {
      if (r.offset || r.temporada !== undefined) continue; // numeración distinta
      clavesEquivalentes.push(`${r.fuente}~${r.slugLocal}#${episodio}`);
    }
  }
  for (const ce of clavesEquivalentes) {
    const hit = obtener<ServidorVideo[]>("servidores-v4", ce);
    if (hit && hit.length > 0) {
      // RANKING EN VIVO: aunque venga de caché se re-etiqueta para
      // reflejar la fiabilidad aprendida desde entonces (nunca lanza).
      // v11 · ANTI-DEGRADACIÓN: el hit puede haber sido sobreescrito
      // por una re-resolución congestionada — se fusiona con el
      // archivo de mejores respuestas antes de servirlo.
      const hitBueno = fusionAntiDegradacion(ce, hit);
      const etiquetados = await etiquetarServidores(hitBueno);
      // DOBLAJE DINÁMICO: si este episodio sirvió servidores latinos →
      // frontera confirmada (aunque venga de caché).
      if (tituloAnime && hitBueno.some((s) => s.idioma === "latino")) {
        void registrarEpLatino(tituloAnime, episodio, "confirmado").catch(() => false);
      }
      return { ok: true, data: { episodio, servidores: etiquetados } };
    }
  }

  const clave = `${slug}#${episodio}`;
  if (opts?.refrescar) {
    try {
      invalidar("servidores-v4", clave);
      for (const ce of clavesEquivalentes) invalidar("servidores-v4", ce);
    } catch { /* nunca tumba */ }
  }
  let ganadoras: AnimeFuenteRef[] = [];
  const datosCrudos = await conCache("servidores-v4", clave, async () => {
    const yaProbadas = new Set(refs.map((f) => `${f.fuente}:${f.slugLocal}`));
    const { ok } = await enParalelo(
      // v6 · MULTI-REF + OFFSET: cada fuente puede entrar con varias
      // refs (packs/fusiones) y el OFFSET de packs multi-temporada
      // (Rent a Girlfriend T2 en el pack latino de latanime: el ep 5
      // de la T2 es el 17 del pack) se aplica en el scraper.
      (s) => pedirServidoresFuente(s, refs, episodio),
      TUN.timeoutFuenteDetalleMs ?? 7000
    );
    const crudos = marcarIdiomaServidores(ok.flatMap((o) => o.valor).filter(Boolean));
    // Registra los hosts crudos en la whitelist del proxy: los mirrors
    // cambian de TLD a menudo y un host nuevo no debe dar 403 fijo.
    if (crudos.length > 0) aprenderHosts(crudos.map((s) => s.url));
    console.log(`[servidores] ${slug}#${episodio} refs=${refs.map((r) => r.fuente).join("+")} crudos=${crudos.length}`);
    // Resolución + VERIFICACIÓN de cada link directo: solo se devuelven
    // servidores realmente reproducibles (mp4/m3u8 comprobados).
    let resueltos = await resolverServidores(crudos);
    console.log(`[servidores] ${slug}#${episodio} resueltos=${resueltos.length}`);
    // STATS "SIEMPRE REPRODUCE": los servidores VERIFICADOS (nivel 1)
    // suman un éxito a su ranking de fiabilidad. Fire-and-forget,
    // nunca bloquea la respuesta. Los de nivel 3 (embed puro) NO
    // cuentan: no se ha comprobado nada.
    for (const s of resueltos) {
      if (s.nivelConfianza === 1) {
        void registrarExitoServidor(`${s.fuente}:${s.servidor}`, s.ms).catch(() => undefined);
      }
    }
    // GUARDA DE TEMPORADAS: si el pedido fue a una fuente concreta con
    // temporada en el slug ("…-5th-season"), el fallback por TÍTULO
    // normaliza la temporada fuera y devolvería los servidores de la
    // S1 (¡contenido equivocado!). Sin fallback: el usuario reintenta y
    // la 2ª petición ya pilla el caché del scraper (el POST que seguía
    // corriendo en background la pobló).
    const esSlugTemporada =
      slug.includes("~") &&
      /-(?:\d{1,2})(?:nd|st|rd|th)-season|-temporada-\d/i.test(slug);

    // ══ v9 · CAZA LATINO PROFUNDA ══════════════════════════════
    // La ficha PROMETE doblaje pero NINGÚN servidor latino resolvió
    // → ANTES de resignarse al japonés se re-busca el título SOLO en
    // fuentes de doblaje y se sondean sus slugs.
    const prometeLatino = refs.some((r) => r.idioma === "latino" || r.idioma === "dual");
    // v9.1 · El usuario QUIERE latino (garantizarLatino, lo pide el
    // motor de carrera) aunque el índice no conozca fuentes latinas
    // de este anime: la caza busca el título en TODAS las fuentes de
    // doblaje vivas antes de resignarse al japonés.
    const dispararCaza = prometeLatino || opts?.garantizarLatino === true;
    if (
      resueltos.length > 0 &&
      tituloAnime &&
      dispararCaza &&
      !resueltos.some((x) => x.idioma === "latino")
    ) {
      // v15 · La caza YA NO se bloquea en slugs de temporada: REGLA de
      // Sofia («Rent a Girlfriend T1-T5 tienen doblaje → tienen que
      // salir en latino»). La caza es CONSCIENTE de temporadas:
      //   · servidoresPorTitulo descarta candidatas de OTRA temporada
      //     (puntajeTemporada: solo misma temporada o packs con
      //     etiqueta de temporada) → jamás sirve la T1 en la T4.
      //   · servidoresPorSlug sondea slugs derivados de las refs DE
      //     ESTA temporada → contenido correcto garantizado.
      // (El guard esSlugTemporada solo sigue protegiendo los
      //  fallbacks 1-2, que sí servían la S1 a ciegas.)
      console.log(`[servidores] ${slug}#${episodio} caza-latino ON (${prometeLatino ? "prometido" : "garantía usuario"} sin servidores)`);
      // v10 · CAZA EN PARALELO: antes título→(7s)→slug→(7s) secuencial
      // = hasta 15 s extra de espera. Ambas cazas salen a la vez y se
      // fusionan (sin duplicados por URL): "sin importar cómo" pero
      // también sin importar CUÁNTO tarda el usuario en ver el play.
      // v10 · TIMEOUT LARGO (25 s): latanime limita a 3 conexiones y
      // ambas cazas comparten semáforo — con el timeout normal las
      // sondas del pack "-latino" morían a medias (mushoku tensei).
      const [cazaTituloR, cazaSlugR] = await Promise.all([
        servidoresPorTitulo(tituloAnime, episodio, yaProbadas, true, 25_000),
        servidoresPorSlug(refs, tituloAnime, episodio, yaProbadas, 25_000),
      ]);
      const vistosCaza = new Set(resueltos.map((s) => s.url));
      const latinosCaza: ServidorVideo[] = [];
      const refsCaza: AnimeFuenteRef[] = [];
      for (const caza of [cazaTituloR, cazaSlugR]) {
        for (const s of caza.servidores) {
          if (s.idioma === "latino" && !vistosCaza.has(s.url)) {
            vistosCaza.add(s.url);
            latinosCaza.push(s);
          }
        }
        for (const r of caza.refsUsadas) {
          if (!refsCaza.some((x) => x.fuente === r.fuente && x.slugLocal === r.slugLocal)) {
            refsCaza.push(r);
          }
        }
      }
      if (latinosCaza.length > 0) {
        resueltos = [...latinosCaza, ...resueltos];
        ganadoras = [...ganadoras, ...refsCaza];
        console.log(
          `[servidores] ${slug}#${episodio} caza-latino=${latinosCaza.length} (titulo=${cazaTituloR.servidores.filter((x) => x.idioma === "latino").length}+slug=${cazaSlugR.servidores.filter((x) => x.idioma === "latino").length})`
        );
      }
    }

    if (resueltos.length === 0 && !esSlugTemporada && tituloAnime) {
      // AUTO-FALLBACK 1: mismo título (exacto o difuso) en otras fuentes
      const r1 = await servidoresPorTitulo(tituloAnime, episodio, yaProbadas);
      resueltos = r1.servidores;
      ganadoras = r1.refsUsadas;
      console.log(`[servidores] ${slug}#${episodio} fallback-titulo=${resueltos.length} titulo="${tituloAnime}"`);
    }
    if (resueltos.length === 0 && !esSlugTemporada) {
      // AUTO-FALLBACK 2: sonda de SLUG en las fuentes latinas/dual (los
      // slugs coinciden entre fuentes: "kanojo-okarishimasu"…). Cubre el
      // caso "Rent a Girlfriend": su fuente sub no resuelve, pero la
      // fuente latina la tiene bajo el slug romaji aunque su buscador no
      // la encuentre. (Saltado en slugs de temporada por la misma razón
      // que el fallback 1.)
      const r2 = await servidoresPorSlug(refs, tituloAnime, episodio, yaProbadas);
      resueltos = r2.servidores;
      ganadoras = r2.refsUsadas;
      console.log(`[servidores] ${slug}#${episodio} fallback-slug=${resueltos.length}`);
    }
    if (resueltos.length === 0 && tituloAnime) {
      // ══ AUTO-FALLBACK 3 · BUSCADOR TOTAL DE INTERNET ══════════
      // TODO lo demás falló (refs, título, slug, caza-latino): si este
      // capítulo existe en CUALQUIER rincón de Internet — uno de los
      // ~200 dominios del pool, escondido bajo cualquier slug — el
      // Buscador Total lo encuentra y lo sirve. Este es el sistema
      // "nunca se queda sin reproducción" de ANIMAX.
      try {
        const { buscarEnTodoInternet } = await import("./buscador-total");
        const r3 = await buscarEnTodoInternet(tituloAnime, episodio, yaProbadas);
        if (r3.servidores.length > 0) {
          resueltos = r3.servidores;
          ganadoras = r3.refsUsadas;
          console.log(
            `[servidores] ${slug}#${episodio} BUSCADOR-TOTAL=${resueltos.length} (${r3.sondas} sondas en ${r3.dominios} dominios)`
          );
        }
      } catch (e) {
        console.log(`[servidores] ${slug}#${episodio} buscador-total error: ${e instanceof Error ? e.message : e}`);
      }
    }
    if (resueltos.length === 0 && tituloAnime) {
      // ══ AUTO-FALLBACK 4 · EL ENJAMBRE (44 grupos · 1000+ indexadores) ══
      // La profundidad máxima de la jerarquía: flota completa de
      // indexadores con PARTICIÓN GARANTIZADA (cada uno sondea una
      // página distinta) + GRUPOS DE MOTORES (DuckDuckGo/Bing/Mojeek)
      // que alcanzan TODO Internet, más allá de los dominios
      // configurados + verificación (título/temporada/episodio/idioma)
      // + extracción de streams. Si el capítulo está escondido en
      // cualquier rincón de la red, aquí aparece.
      try {
        const { desplegarEnjambre } = await import("./enjambre");
        const { numeroTemporada } = await import("./http");
        const temporada =
          refs.find((r) => r.temporada)?.temporada ??
          (numeroTemporada(tituloAnime) || undefined);
        const r4 = await desplegarEnjambre(
          tituloAnime,
          episodio,
          opts?.garantizarLatino === false ? "sub" : "latino",
          temporada
        );
        if (r4.servidores.length > 0) {
          resueltos = r4.servidores;
          console.log(
            `[servidores] ${slug}#${episodio} ENJAMBRE=${resueltos.length} (${r4.indexadores} indexadores · ${r4.hallazgos} hallazgos · ${r4.paginas.length} páginas en ${((r4.ms) / 1000).toFixed(1)}s)`
          );
        }
      } catch (e) {
        console.log(`[servidores] ${slug}#${episodio} enjambre error: ${e instanceof Error ? e.message : e}`);
      }
    }
    if (resueltos.length > 0 && ganadoras.length > 0 && !slug.includes("~")) {
      // ÍNDICE AUTO-SANADO: registra en el índice las fuentes que han
      // resuelto el episodio (así el detalle y el catálogo muestran esas
      // fuentes — y su idioma latino — sin esperar una re-indexación).
      void indexarAnime({
        titulo: tituloAnime,
        slug,
        portada: "",
        generos: [],
        idioma: mejorIdioma(ganadoras),
        fuentes: ganadoras,
      });
    }
    return resueltos;
  });
  // v11 · ANTI-DEGRADACIÓN: la re-resolución de fondo (verificador,
  // cron, franquicias) puede haber salido congestionada (sin latinos)
  // — se fusiona con la mejor respuesta histórica ANTES de decidir
  // nada. Un episodio "vacío" con archivo disponible también se
  // rescata aquí (antes se invalidaba y el usuario veía el spinner).
  const datos = fusionAntiDegradacion(clave, datosCrudos);
  // Un episodio sin servidores reproducibles Y SIN archivo no se
  // cachea 6 h: la siguiente petición reintenta el fallback completo.
  if (datos.length === 0 && datosCrudos.length === 0) {
    invalidar("servidores-v4", clave);
  } else if (clavesEquivalentes.length > 0) {
    // Éxito: se priman también los slugs equivalentes (ded ↔ fuente~)
    // PERO SOLO SI NO EMPEORAN lo que ya había en esa clave (v11:
    // este cebado fue el que enterró los latinos de rentagirlfriend
    // con un resultado sub-only de un reloj de fondo).
    // (las claves con offset/temporada ya quedaron fuera arriba —
    // nunca se ceba el episodio crudo de una fuente con contenido
    // desplazado)
    for (const ce of clavesEquivalentes) {
      const prev = obtener<ServidorVideo[]>("servidores-v4", ce);
      const prevLatino = prev?.some((s) => s.idioma === "latino") ?? false;
      const nuevoLatino = datos.some((s) => s.idioma === "latino");
      if (!prev || prev.length === 0 || (nuevoLatino && !prevLatino)) {
        guardar("servidores-v4", ce, datos);
      }
    }
  }
  // RANKING DE FIABILIDAD: antes de responder se ordenan por confianza
  // aprendida (los crónicamente rotos al final) y se etiquetan con
  // confianza/estado. El caché guarda los datos CRUDOS: la etiqueta
  // siempre se calcula fresca en el momento de la respuesta.
  const etiquetados = await etiquetarServidores(datos);
  // DOBLAJE DINÁMICO · aprendizaje por REPRODUCCIÓN: si el usuario está
  // viendo servidores latinos de este episodio, la frontera sube aunque
  // ninguna fuente lo declare (es la señal más fiable que existe).
  if (tituloAnime && datos.some((s) => s.idioma === "latino")) {
    void registrarEpLatino(tituloAnime, episodio, "confirmado").catch(() => false);
  }
  return { ok: true, data: { episodio, servidores: etiquetados } };
}

// ── CATÁLOGOS (/latino /sub /genero /peliculas) ──────────────

export async function catalogo(op: {
  idioma?: "latino" | "sub";
  genero?: string;
  tipo?: string;
}): Promise<RespuestaAPI<{ resultados: AnimeCard[] }>> {
  const clave = `${op.idioma || ""}|${op.genero || ""}|${op.tipo || ""}`;
  // El catálogo de PELÍCULAS se cachea 1 h (namespace propio); el
  // resto usa el namespace "detalle-v4" (6 h): v2 2026-12, idiomas corregidos.
  const namespace = op.tipo ? "cattipo" : "detalle-v4";
  const datos = await conCache(namespace, `cat:${clave}`, async () => {
    const entradas = await catalogoIndice({
      idioma: op.idioma,
      genero: op.genero ? op.genero.toLowerCase() : undefined,
      tipo: op.tipo,
      // 200 en vez de 120: las películas no caen fuera de la ventana
      // cuando el cron toca las series de emisión (actualizado desc).
      limite: 200,
    });
    // PRIORIDAD LATINO en el listado (latino > dual > sub)
    const tarjetas = entradas.map(entradaATarjeta);
    const pref = (i: Idioma) => (i === "latino" ? 0 : i === "dual" ? 1 : 2);
    tarjetas.sort((a, b) => pref(a.idioma) - pref(b.idioma));
    // ANTI-DUPLICADOS: la misma película con distinto título en cada
    // fuente ("One Piece Film: Gold" / "One Piece Gold: La película"…)
    // se fusiona en UNA tarjeta: primero por anilistId (enriquecidas)
    // y después por clave canónica de película (con protección de
    // series — una movie jamás absorbe a la serie madre).
    const fusionadas = fusionarPorAniList(tarjetas);
    return { resultados: deduplicarPeliculas(fusionadas) };
  });
  return { ok: true, data: datos };
}
