// ─────────────────────────────────────────────────────────────
// ANIMAX · MEMORIA Y APRENDIZAJE DE FUENTES (persistente)
// ------------------------------------------------------------
// Registro por dominio de cómo se ha portado cada fuente de vídeo:
//   { exitos, fallos, msPromedio, ultimaComprobacion,
//     enlacesMuertosRecientes, calidadObservada }
//
// · fiabilidadDe(dominio) → 0..1. FÓRMULA (documentada, medible):
//
//     tasa      = exitos / (exitos + fallos)          (0 si sin datos)
//     confianza = min(1, total / 10)                  // 10 muestras = plena
//     recencia  = exp(-edad / 24 h)                   // última comprobación
//     pesoR     = 0.5 + 0.5 · recencia                // fresco→1, viejo→0.5
//     fiabilidad = 0.5 + (tasa - 0.5) · confianza · pesoR   (recortado 0..1)
//
//   Un dominio SIN datos es NEUTRO (0.5): no se castiga al
//   desconocido ni se premia al nunca-comprobado. Con muestras la
//   fiabilidad se separa del 0.5; sin comprobaciones recientes el
//   valor REGRESA al neutro (los CDNs cambian: lo de ayer no manda).
//
// · PERSISTENCIA: db/memoria-fuentes.json con escritura ATÓMICA
//   (tmp + rename) y DEBOUNCE de 30 s (nunca escribe en el camino
//   caliente). En Render (disco efímero) la escritura se hace en
//   try/catch: si el disco no coopera, degrada a solo-RAM y el
//   motor sigue igual (documentado en API.md).
//
// ═══════════════════════════════════════════════════════════
// v2.2 · EXTENSIÓN DEL PLIEGO (§4):
//   · REGISTRO POR EPISODIO (memoria-fuente-episodios.json):
//     clave (slug|ep) → { url → {útil/fallida, fechaVerificación,
//     idiomaConfirmado POR EPISODIO (no heredado), historial de
//     errores (máx 10), latencia, proveedor origen} }.
//   · LÍMITE ANTI-BASURA: máx 5000 registros con PURGA LRU por
//     último acceso (no por inserción: lo usado recientemente
//     sobrevive; lo viejo se va).
//   · invalidarPorFallo(): POST /api/v2/fallo baja el estado de
//     la URL y apunta el historial con la razón exacta.
// ─────────────────────────────────────────────────────────────

import fs from "fs";
import path from "path";

/** Registro por dominio (la forma documentada y persistida). */
export interface RegistroFuente {
  exitos: number;
  fallos: number;
  /** Media móvil exponencial de latencia en ms. */
  msPromedio: number;
  /** Epoch ms de la última comprobación (éxito o fallo). */
  ultimaComprobacion: number;
  /** Fallos dentro de la ventana de 24 h (aprox). */
  enlacesMuertosRecientes: number;
  /** 0-100 · media móvil exponencial de "calidad" (éxito=100, fallo=0). */
  calidadObservada: number;
}

interface RegistroInterno extends RegistroFuente {
  /** Timestamps de fallos recientes (para la ventana de 24 h). */
  muertosTs: number[];
}

const VENTANA_MUERTOS_MS = 24 * 3600 * 1000;
const MEDIA_VIDA_RECENCIA_MS = 24 * 3600 * 1000;
const MUESTRAS_CONFIANZA_PLENA = 10;
const DEBOUNCE_ESCRITURA_MS = 30_000;
const MAX_DOMINIOS = 2000;

let RUTA = path.join(process.cwd(), "db", "memoria-fuentes.json");
const registros = new Map<string, RegistroInterno>();
let persistenciaActiva = true;
let escrituraPendiente = false;
let temporizador: ReturnType<typeof setTimeout> | null = null;

/* ── Carga inicial (best effort: Render puede no tener disco) ── */
function cargarDesdeDisco(): void {
  registros.clear();
  try {
    const crudo = fs.readFileSync(RUTA, "utf8");
    const datos = JSON.parse(crudo) as Record<string, RegistroFuente & { muertosTs?: number[] }>;
    for (const [dominio, r] of Object.entries(datos)) {
      if (!r || typeof r !== "object") continue;
      registros.set(dominio, {
        exitos: Number(r.exitos) || 0,
        fallos: Number(r.fallos) || 0,
        msPromedio: Number(r.msPromedio) || 0,
        ultimaComprobacion: Number(r.ultimaComprobacion) || 0,
        enlacesMuertosRecientes: Number(r.enlacesMuertosRecientes) || 0,
        calidadObservada: Number(r.calidadObservada) || 0,
        muertosTs: Array.isArray(r.muertosTs) ? r.muertosTs.filter((t) => typeof t === "number") : [],
      });
    }
  } catch {
    /* sin archivo todavía (primer arranque) o disco efímero: solo RAM */
  }
}
cargarDesdeDisco();

function dominioDe(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

function registroO(dominio: string): RegistroInterno {
  let r = registros.get(dominio);
  if (!r) {
    r = {
      exitos: 0,
      fallos: 0,
      msPromedio: 0,
      ultimaComprobacion: 0,
      enlacesMuertosRecientes: 0,
      calidadObservada: 50,
      muertosTs: [],
    };
    registros.set(dominio, r);
  }
  return r;
}

function podarMuertos(r: RegistroInterno, ahora: number): void {
  r.muertosTs = r.muertosTs.filter((t) => ahora - t < VENTANA_MUERTOS_MS);
  r.enlacesMuertosRecientes = r.muertosTs.length;
}

/** Registra un ÉXITO de verificación para el dominio de la URL. */
export function registrarExito(url: string, ms: number, ahora = Date.now()): void {
  const dominio = dominioDe(url);
  if (!dominio) return;
  const r = registroO(dominio);
  r.exitos += 1;
  r.msPromedio = r.msPromedio === 0 ? Math.round(ms) : Math.round(0.7 * r.msPromedio + 0.3 * ms);
  r.ultimaComprobacion = ahora;
  r.calidadObservada = Math.round(0.8 * r.calidadObservada + 0.2 * 100);
  podarMuertos(r, ahora);
  programarEscritura();
}

/** Registra un FALLO (enlace muerto) para el dominio de la URL. */
export function registrarFallo(url: string, ahora = Date.now()): void {
  const dominio = dominioDe(url);
  if (!dominio) return;
  const r = registroO(dominio);
  r.fallos += 1;
  r.ultimaComprobacion = ahora;
  r.calidadObservada = Math.round(0.8 * r.calidadObservada + 0.2 * 0);
  r.muertosTs.push(ahora);
  podarMuertos(r, ahora);
  programarEscritura();
}

/**
 * Fiabilidad 0..1 del dominio (fórmula documentada arriba).
 * Sin datos → 0.5 (neutro). Recorta a [0, 1].
 */
export function fiabilidadDe(dominio: string, ahora = Date.now()): number {
  const r = registros.get(String(dominio || "").toLowerCase());
  if (!r) return 0.5;
  const total = r.exitos + r.fallos;
  if (total === 0) return 0.5;
  const tasa = r.exitos / total;
  const confianza = Math.min(1, total / MUESTRAS_CONFIANZA_PLENA);
  const edad = Math.max(0, ahora - r.ultimaComprobacion);
  const recencia = Math.exp(-edad / MEDIA_VIDA_RECENCIA_MS);
  const pesoR = 0.5 + 0.5 * recencia;
  const f = 0.5 + (tasa - 0.5) * confianza * pesoR;
  return Math.max(0, Math.min(1, f));
}

/** Fiabilidad de una URL completa (usa su dominio). */
export function fiabilidadDeUrl(url: string, ahora = Date.now()): number {
  return fiabilidadDe(dominioDe(url), ahora);
}

/** Los `n` dominios más fiables registrados (para /tech/fuentes). */
export function topPorFiabilidad(
  n = 20,
  ahora = Date.now()
): {
  dominio: string;
  fiabilidad: number;
  exitos: number;
  fallos: number;
  msPromedio: number;
  ultimaComprobacion: number;
  enlacesMuertosRecientes: number;
  calidadObservada: number;
}[] {
  const lista = [...registros.entries()].map(([dominio, r]) => ({
    dominio,
    fiabilidad: Math.round(fiabilidadDe(dominio, ahora) * 1000) / 1000,
    exitos: r.exitos,
    fallos: r.fallos,
    msPromedio: r.msPromedio,
    ultimaComprobacion: r.ultimaComprobacion,
    enlacesMuertosRecientes: r.enlacesMuertosRecientes,
    calidadObservada: r.calidadObservada,
  }));
  lista.sort((a, b) => b.fiabilidad - a.fiabilidad || b.exitos - a.exitos);
  return lista.slice(0, Math.max(1, n));
}

/** Total de dominios con memoria registrada. */
export function totalDominios(): number {
  return registros.size;
}

/** ¿La persistencia en disco está activa? (false = solo RAM). */
export function persistenciaOk(): boolean {
  return persistenciaActiva;
}

/**
 * PURGA del actualizador: elimina dominios muertos antiguos —
 * sin ÉXITOS nunca, con fallos, y sin comprobarse hace > 24 h.
 * Devuelve cuántos registros se eliminaron.
 */
export function purgarMuertos(ahora = Date.now()): number {
  let eliminados = 0;
  for (const [dominio, r] of registros) {
    const antiguo = ahora - r.ultimaComprobacion > VENTANA_MUERTOS_MS;
    if (antiguo && r.exitos === 0 && r.fallos > 0) {
      registros.delete(dominio);
      eliminados += 1;
    }
  }
  // Techo de memoria: si aún sobra, tira los más viejos.
  if (registros.size > MAX_DOMINIOS) {
    const ordenados = [...registros.entries()].sort(
      (a, b) => a[1].ultimaComprobacion - b[1].ultimaComprobacion
    );
    const sobran = registros.size - MAX_DOMINIOS;
    for (let i = 0; i < sobran; i++) registros.delete(ordenados[i][0]);
  }
  if (eliminados > 0) programarEscritura();
  return eliminados;
}

/* ── Persistencia atómica con debounce ─────────────────────── */

function serializar(): Record<string, RegistroFuente & { muertosTs?: number[] }> {
  const salida: Record<string, RegistroFuente & { muertosTs?: number[] }> = {};
  for (const [dominio, r] of registros) {
    salida[dominio] = {
      exitos: r.exitos,
      fallos: r.fallos,
      msPromedio: r.msPromedio,
      ultimaComprobacion: r.ultimaComprobacion,
      enlacesMuertosRecientes: r.enlacesMuertosRecientes,
      calidadObservada: r.calidadObservada,
      muertosTs: r.muertosTs.slice(-50),
    };
  }
  return salida;
}

function programarEscritura(): void {
  if (!persistenciaActiva || escrituraPendiente) return;
  escrituraPendiente = true;
  temporizador = setTimeout(() => {
    temporizador = null;
    escrituraPendiente = false;
    escribirAhora();
  }, DEBOUNCE_ESCRITURA_MS);
  temporizador.unref?.();
}

/** Escritura ATÓMICA: tmp + rename (nunca un JSON a medias).
 *  v2.2: también persiste la memoria POR EPISODIO. */
export function escribirAhora(): void {
  if (!persistenciaActiva) return;
  try {
    fs.mkdirSync(path.dirname(RUTA), { recursive: true });
    const tmp = `${RUTA}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(serializar(), null, 2), "utf8");
    fs.renameSync(tmp, RUTA);
  } catch {
    // Render con disco efímero/readonly: degradación documentada a RAM.
    persistenciaActiva = false;
    if (temporizador) {
      clearTimeout(temporizador);
      temporizador = null;
    }
    escrituraPendiente = false;
    return;
  }
  try {
    fs.mkdirSync(path.dirname(RUTA_EPISODIOS), { recursive: true });
    const tmp2 = `${RUTA_EPISODIOS}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp2, JSON.stringify(serializarEpisodios(), null, 2), "utf8");
    fs.renameSync(tmp2, RUTA_EPISODIOS);
  } catch {
    /* la memoria por dominio ya se escribió: la de episodios
        queda en RAM si el disco se quedó sin cooperar */
  }
}

/* ── Solo para pruebas automatizadas (deterministas) ────────── */

/** Reconfigura el módulo para tests: ruta de disco + estado limpio. */
export function _reiniciarParaPruebas(ruta?: string): void {
  registros.clear();
  persistenciaActiva = true;
  escrituraPendiente = false;
  if (temporizador) {
    clearTimeout(temporizador);
    temporizador = null;
  }
  if (ruta) RUTA = ruta;
}

/** Recarga el estado desde el archivo de disco actual (tests de
 *  persistencia: escribe → recarga → comprueba). */
export function _recargarDesdeDiscoParaPruebas(): void {
  cargarDesdeDisco();
  cargarEpisodiosDesdeDisco();
}

/* ═══════════════════════════════════════════════════════════
 * v2.2 · MEMORIA POR EPISODIO (pliego §4)
 * Clave = `${slug}|e${ep}` → Map<url, RegistroEpisodioFuente>.
 * Límite anti-basura: máx 5000 registros, purga LRU por
 * ultimoAcceso. Persistencia: db/memoria-fuente-episodios.json
 * (atómica tmp+rename, mismo debounce de 30 s).
 * ═══════════════════════════════════════════════════════════ */

/** Idioma confirmado POR EPISODIO — jamás heredado de la serie. */
export type IdiomaEpisodio = "latino" | "sub" | "original" | "desconocido";

/** Estado de una URL concreta dentro de un episodio. */
export interface RegistroEpisodioFuente {
  /** útil (reprodujo) o fallida. */
  util: boolean;
  /** ISO de la última verificación. */
  fechaVerificacion: string;
  /** ISO del último acceso (para la purga LRU). */
  ultimoAcceso: string;
  episodio: number;
  /** idioma confirmado POR EPISODIO (no heredado). */
  idiomaConfirmado: IdiomaEpisodio;
  /** historial de errores (máx 10). */
  historialErrores: string[];
  /** latencia de verificación ms. */
  latenciaMs: number;
  /** proveedor que la aportó (tioanime, monoschinos…). */
  proveedorOrigen: string;
}

/** Techo anti-basura del pliego §4. */
const MAX_REGISTROS_EPISODIO = 5000;

let RUTA_EPISODIOS = path.join(process.cwd(), "db", "memoria-fuente-episodios.json");
/** slug|eN → (url → registro). Map conserva ORDEN de inserción:
 *  el más recién tocado se borra y se re-inserta (toque LRU). */
const episodios = new Map<string, Map<string, RegistroEpisodioFuente>>();

function cargarEpisodiosDesdeDisco(): void {
  episodios.clear();
  try {
    const crudo = fs.readFileSync(RUTA_EPISODIOS, "utf8");
    const datos = JSON.parse(crudo) as Record<string, Record<string, RegistroEpisodioFuente>>;
    for (const [clave, urls] of Object.entries(datos)) {
      if (!urls || typeof urls !== "object") continue;
      const mapa = new Map<string, RegistroEpisodioFuente>();
      for (const [url, r] of Object.entries(urls)) {
        if (!r || typeof r !== "object") continue;
        mapa.set(url, {
          util: Boolean(r.util),
          fechaVerificacion: String(r.fechaVerificacion ?? ""),
          ultimoAcceso: String(r.ultimoAcceso ?? r.fechaVerificacion ?? ""),
          episodio: Number(r.episodio) || 0,
          idiomaConfirmado: (["latino", "sub", "original", "desconocido"].includes(String(r.idiomaConfirmado))
            ? String(r.idiomaConfirmado)
            : "desconocido") as IdiomaEpisodio,
          historialErrores: Array.isArray(r.historialErrores)
            ? r.historialErrores.filter((x) => typeof x === "string").slice(-10)
            : [],
          latenciaMs: Number(r.latenciaMs) || 0,
          proveedorOrigen: String(r.proveedorOrigen ?? ""),
        });
      }
      episodios.set(clave, mapa);
    }
  } catch {
    /* primer arranque o disco efímero: RAM */
  }
}
cargarEpisodiosDesdeDisco();

function claveEpisodio(slug: string, ep: number): string {
  return `${slug}|e${ep}`;
}

/** Purga LRU: elimina registros por MENOR ultimoAcceso hasta
 *  quedar en ≤5000 (pliego §4: máx 5000 registros). */
function purgaLru(): number {
  let eliminadas = 0;
  if (episodios.size === 0) return 0;
  // aplanar (clave, url, ultimoAcceso) y ordenar por acceso viejo→nuevo
  const planas: { clave: string; url: string; acc: number }[] = [];
  for (const [clave, urls] of episodios) {
    for (const [url, r] of urls) {
      const acc = Date.parse(r.ultimoAcceso || "") || 0;
      planas.push({ clave, url, acc });
    }
  }
  if (planas.length <= MAX_REGISTROS_EPISODIO) return 0;
  planas.sort((a, b) => a.acc - b.acc);
  const sobran = planas.length - MAX_REGISTROS_EPISODIO;
  for (let i = 0; i < sobran; i++) {
    const { clave, url } = planas[i];
    const urls = episodios.get(clave);
    if (urls) {
      urls.delete(url);
      if (urls.size === 0) episodios.delete(clave);
      eliminadas++;
    }
  }
  return eliminadas;
}

/** Registra (o refresca) una fuente de un episodio: útil/fallida,
 *  idioma confirmado POR EPISODIO, latencia, proveedor origen. */
export function registrarFuenteEpisodio(args: {
  slug: string;
  episodio: number;
  url: string;
  util: boolean;
  idiomaConfirmado?: IdiomaEpisodio;
  latenciaMs?: number;
  proveedorOrigen?: string;
  razon?: string;
}): void {
  if (!args.url || !/^https?:\/\//i.test(args.url)) return;
  const clave = claveEpisodio(args.slug, args.episodio);
  let urls = episodios.get(clave);
  if (!urls) {
    urls = new Map();
    episodios.set(clave, urls);
  }
  const previo = urls.get(args.url);
  const ahora = new Date().toISOString();
  const registro: RegistroEpisodioFuente = {
    util: args.util,
    fechaVerificacion: ahora,
    ultimoAcceso: ahora,
    episodio: args.episodio,
    idiomaConfirmado: args.idiomaConfirmado ?? previo?.idiomaConfirmado ?? "desconocido",
    historialErrores: previo?.historialErrores ?? [],
    latenciaMs: args.latenciaMs ?? previo?.latenciaMs ?? 0,
    proveedorOrigen: args.proveedorOrigen ?? previo?.proveedorOrigen ?? "",
  };
  if (!args.util && args.razon) {
    registro.historialErrores = [...registro.historialErrores, `${ahora} · ${args.razon}`].slice(-10);
  }
  // LRU: el toque reciente lo re-inserta al final
  urls.delete(args.url);
  urls.set(args.url, registro);
  // techo anti-basura
  const purgadas = purgaLru();
  if (purgadas > 0) {
    console.log(`[memoria-episodios] purga LRU: ${purgadas} registros viejos (>5000)`);
  }
  programarEscritura();
}

/** INVALIDA una fuente POR FALLO DE REPRODUCCIÓN (pliego §4:
 *  endpoint /api/v2/fallo). Registra la razón exacta y baja el
 *  estado a fallida. También castiga al DOMINIO (memoria clásica). */
export function invalidarPorFallo(args: {
  url: string;
  slug: string;
  episodio: number;
  razon: string;
}): void {
  registrarFallo(args.url);
  registrarFuenteEpisodio({
    slug: args.slug,
    episodio: args.episodio,
    url: args.url,
    util: false,
    razon: args.razon,
  });
}

/** Memoria de un episodio: sus fuentes con estado (para /api/v2/fuentes). */
export function fuentesDeEpisodio(slug: string, episodio: number): {
  url: string;
  registro: RegistroEpisodioFuente;
}[] {
  const urls = episodios.get(claveEpisodio(slug, episodio));
  if (!urls) return [];
  return [...urls.entries()].map(([url, registro]) => ({ url, registro }));
}

/** ¿Una URL de un episodio está marcada útil en memoria? */
export function esUtilEpisodio(url: string, slug: string, episodio: number): boolean {
  return fuentesDeEpisodio(slug, episodio).some((f) => f.url === url && f.registro.util);
}

/** Idioma confirmado de una URL POR EPISODIO (nunca heredado). */
export function idiomaConfirmadoDe(url: string, slug: string, episodio: number): IdiomaEpisodio | null {
  const urls = episodios.get(claveEpisodio(slug, episodio));
  return urls?.get(url)?.idiomaConfirmado ?? null;
}

/** Total de registros por episodio (telemetría del límite 5000). */
export function totalRegistrosEpisodio(): number {
  let total = 0;
  for (const urls of episodios.values()) total += urls.size;
  return total;
}

/** Resumen del estado de la memoria por episodio (para /api/v2/salud). */
export function resumenMemoriaEpisodios(): {
  episodios: number;
  registros: number;
  limite: number;
  utiles: number;
  fallidas: number;
  idiomasConfirmados: Record<IdiomaEpisodio, number>;
} {
  let utiles = 0;
  const idiomas: Record<IdiomaEpisodio, number> = { latino: 0, sub: 0, original: 0, desconocido: 0 };
  for (const urls of episodios.values()) {
    for (const r of urls.values()) {
      if (r.util) utiles++;
      idiomas[r.idiomaConfirmado] = (idiomas[r.idiomaConfirmado] ?? 0) + 1;
    }
  }
  const total = totalRegistrosEpisodio();
  return {
    episodios: episodios.size,
    registros: total,
    limite: MAX_REGISTROS_EPISODIO,
    utiles,
    fallidas: total - utiles,
    idiomasConfirmados: idiomas,
  };
}

/* ── Serialización de la memoria por episodio ──────────────── */

function serializarEpisodios(): Record<string, Record<string, RegistroEpisodioFuente>> {
  const salida: Record<string, Record<string, RegistroEpisodioFuente>> = {};
  for (const [clave, urls] of episodios) {
    const plano: Record<string, RegistroEpisodioFuente> = {};
    for (const [url, r] of urls) plano[url] = r;
    salida[clave] = plano;
  }
  return salida;
}

/** Reconfigura la memoria por episodio para tests (ruta limpia). */
export function _reiniciarEpisodiosParaPruebas(ruta?: string): void {
  episodios.clear();
  if (ruta) RUTA_EPISODIOS = ruta;
}
