// ─────────────────────────────────────────────────────────────
// ANIMAX 2.2 · SISTEMA DE IDs «PLIEGO-8»
// ------------------------------------------------------------
// El sistema que sabe LOS IDs de los animes en las 8 páginas
// prioritarias (ejemplo verificado):
//
//   https://latino.solo-latino.com/es/detail/drama/
//          MdpUkP2oMneAfFppRBkY4-One-Piece/1
//          → id = MdpUkP2oMneAfFppRBkY4 · tipo = drama · ep = 1
//
// Piezas:
//   R1 · parser único de URLs del pliego (fuente de verdad)
//   R2 · índice persistido en SQLite (bun:sqlite, datos/pliego8.db)
//   R3 · descubrimiento vía DuckDuckGo con site:{dominio}/es/detail
//   R4 · resolverTitulo: índice → SSR del sitio → DDG
//
// Reglas del pliego: nunca inventar IDs; solo guardar IDs leídos
// de URLs reales (DDG, SSR o aportados manualmente). Los 8 dominios
// son PRIORIDAD en las respuestas. RENDER entrega links directos;
// el reproductor de la app reproduce en el dispositivo del usuario.
// ─────────────────────────────────────────────────────────────
import { Database } from "bun:sqlite";
import path from "path";
import fs from "fs";
import { obtenerHttp } from "../http";

/* ══════════════ R1 · PARSER (fuente de verdad) ══════════════ */

export interface CoincidenciaPliego {
  dominio: string;      // canónico (sin www. ni prefijos wwN.)
  tipo: "drama" | "movie";
  id: string;           // MdpUkP2oMneAfFppRBkY4
  slugCompleto: string; // MdpUkP2oMneAfFppRBkY4-One-Piece
  episodio?: number;    // 1 si la URL traía /1
}

export const DOMINIOS_PLIEGO = [
  "latino.solo-latino.com",
  "video.playspelis.com",
  "flixlat.com",
  "123flmsfree.com",      // ww1.* y rotaciones wwN
  "peliculaplay.com",
  "321moviesfree.com",    // ww20.* y rotaciones wwN
  "ver.123pelicula.com",
  "es.cuevana4br.com",
  // hermano de la misma plataforma (no bloqueado) — se acepta
  // su URL si aparece en DDG pero NO forma parte del pliego-8.
  "test-pc.loklok.top",
] as const;

/** Regex canónica del detalle. El id es 20-32 alfanuméricos SIN guión. */
const RE_DETALLE =
  /es\/detail\/(drama|movie)\/([A-Za-z0-9]{20,32})-([a-z0-9][a-z0-9\-]*?)(?:\/(\d{1,4}))?(?=[/?#"\s]|$)/gi;

/** Dominio canónico: quita www. y prefijos rotativos wwN. */
export function dominioCanonico(host: string): string {
  let h = host.toLowerCase().replace(/^www\./, "");
  h = h.replace(/^ww\d+\./, "");
  return h;
}

/** ¿Es uno de los 8 dominios del pliego (o su hermano)? */
export function esDominioPliego(host: string): boolean {
  const c = dominioCanonico(host);
  return (DOMINIOS_PLIEGO as readonly string[]).includes(c);
}

/** Parsea TODAS las URLs del pliego que aparezcan en un texto/html. */
export function parsearPliego(texto: string): CoincidenciaPliego[] {
  const salida: CoincidenciaPliego[] = [];
  const vistos = new Set<string>();
  for (const m of texto.matchAll(RE_DETALLE)) {
    const [, tipo, id, slug, ep] = m;
    // el slugCompleto empieza SIEMPRE con el id
    const slugCompleto = `${id}-${slug}`;
    // descubre el dominio del contexto: busca el host ANTES del match
    const antes = texto.slice(0, m.index ?? 0);
    const hosts = [...antes.matchAll(/https?:\/\/([a-z0-9.\-]+)/gi)];
    const hostBruto = hosts.length ? hosts[hosts.length - 1][1] : "";
    if (!hostBruto) continue;
    const dominio = dominioCanonico(hostBruto);
    if (!esDominioPliego(dominio)) continue;
    const clave = `${id}|${dominio}`;
    if (vistos.has(clave)) continue;
    vistos.add(clave);
    salida.push({
      dominio,
      tipo: tipo.toLowerCase() as "drama" | "movie",
      id,
      slugCompleto,
      episodio: ep ? parseInt(ep, 10) : undefined,
    });
  }
  return salida;
}

/** Título limpio desde el slug: "…-One-Piece" → "One Piece". */
export function tituloDeSlug(slugCompleto: string): string {
  const sinId = slugCompleto.replace(/^[A-Za-z0-9]{20,32}-/, "");
  return sinId
    .replace(/-{2,}/g, " ")        // guiones dobles del slug → espacio
    .replace(/-/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/* ══════════════ R2 · ÍNDICE PERSISTIDO ══════════════ */

export interface FilaIdPliego {
  id: string;
  dominio: string;
  tipo: string;
  slug: string;
  titulo: string;
  ep: number | null;
  origen: string;
  descubierto: string;
  actualizado: string;
}

let db: Database | null = null;

function abrir(): Database {
  if (db) return db;
  const carpeta = path.join(process.cwd(), "datos");
  try { fs.mkdirSync(carpeta, { recursive: true }); } catch { /* efímero */ }
  const ruta = path.join(carpeta, "pliego8.db");
  const d = new Database(ruta, { create: true });
  d.exec(`
    CREATE TABLE IF NOT EXISTS IdPliego (
      id TEXT NOT NULL,
      dominio TEXT NOT NULL,
      tipo TEXT NOT NULL,
      slug TEXT NOT NULL,
      titulo TEXT NOT NULL,
      ep INTEGER,
      origen TEXT NOT NULL DEFAULT 'ddg',
      descubierto TEXT NOT NULL,
      actualizado TEXT NOT NULL,
      PRIMARY KEY (id, dominio, tipo)
    );
    CREATE INDEX IF NOT EXISTS idx_pliego_titulo ON IdPliego(titulo);
    CREATE INDEX IF NOT EXISTS idx_pliego_dominio ON IdPliego(dominio);
  `);
  db = d;
  return d;
}

/* v2.2.2 · ESPEJO JSON DE RESPALDO — sobrevive reinicios incluso si
   el disco efímero de Render se recicla y datos/pliego8.db amanece
   vacío: al arrancar, restaurarSiVacio() re-siembra el índice desde
   db/pliego8-respaldo.json. El espejo se reescribe tras cada cambio. */
function rutaRespaldo(): string {
  return path.join(process.cwd(), "db", "pliego8-respaldo.json");
}

function persistirRespaldo(): void {
  try {
    const filas = abrir().query("SELECT * FROM IdPliego ORDER BY descubierto DESC").all() as FilaIdPliego[];
    const carpeta = path.join(process.cwd(), "db");
    try { fs.mkdirSync(carpeta, { recursive: true }); } catch { /* sin disco */ }
    fs.writeFileSync(rutaRespaldo(), JSON.stringify({ version: 1, guardado: AHORA(), total: filas.length, ids: filas }, null, 2), "utf-8");
  } catch { /* espejo best-effort */ }
}

/** Arranque: si la tabla está vacía pero el espejo existe, re-siembra. */
export function restaurarSiVacio(): number {
  try {
    const d = abrir();
    const total = (d.query("SELECT COUNT(*) AS n FROM IdPliego").get() as { n: number }).n;
    if (total > 0) return 0;
    if (!fs.existsSync(rutaRespaldo())) return 0;
    const crudo = JSON.parse(fs.readFileSync(rutaRespaldo(), "utf-8")) as { ids?: FilaIdPliego[] };
    const filas = Array.isArray(crudo.ids) ? crudo.ids : [];
    let n = 0;
    const siembra = d.transaction(() => {
      for (const f of filas) {
        if (!f || !f.id || !f.dominio || !f.tipo || !f.slug) continue;
        try {
          d.query(
            `INSERT OR REPLACE INTO IdPliego (id, dominio, tipo, slug, titulo, ep, origen, descubierto, actualizado)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(f.id, f.dominio, f.tipo, f.slug, f.titulo || f.slug, f.ep ?? null,
            f.origen || "manual", f.descubierto || AHORA(), f.actualizado || AHORA());
          n++;
        } catch { /* fila corrupta: se salta */ }
      }
    });
    siembra();
    return n;
  } catch { return 0; }
}

/** Listado completo del índice (para la página /ids). */
export function listarIndice(limite = 500): FilaIdPliego[] {
  try {
    return (abrir().query("SELECT * FROM IdPliego ORDER BY descubierto DESC LIMIT ?").all(limite) as FilaIdPliego[]);
  } catch { return []; }
}

/** Borra una entrada por id+dominio+tipo (o solo id+dominio). */
export function borrarIdPliego(id: string, dominio: string, tipo?: string): boolean {
  try {
    const d = abrir();
    const r = tipo
      ? d.query("DELETE FROM IdPliego WHERE id=? AND dominio=? AND tipo=?").run(id, dominio, tipo)
      : d.query("DELETE FROM IdPliego WHERE id=? AND dominio=?").run(id, dominio);
    const borradas = r.changes ?? 0;
    if (borradas > 0) persistirRespaldo();
    return borradas > 0;
  } catch { return false; }
}

const AHORA = () => new Date().toISOString();

/** Normalización para comparar títulos (sin acentos ni separadores). */
function normalizar(t: string): string {
  return t
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]/g, "");
}

/** Guarda (upsert) una coincidencia en el índice. */
export function guardarIdPliego(c: CoincidenciaPliego, origen: string, titulo?: string): boolean {
  try {
    const d = abrir();
    const tituloLimpio = (titulo || tituloDeSlug(c.slugCompleto)).slice(0, 140);
    const ya = d
      .query("SELECT id FROM IdPliego WHERE id=? AND dominio=? AND tipo=?")
      .get(c.id, c.dominio, c.tipo) as { id: string } | null;
    if (ya) {
      d.query("UPDATE IdPliego SET actualizado=? WHERE id=? AND dominio=? AND tipo=?")
        .run(AHORA(), c.id, c.dominio, c.tipo);
      return false; // ya estaba: solo actualizado
    }
    d.query(
      `INSERT INTO IdPliego (id, dominio, tipo, slug, titulo, ep, origen, descubierto, actualizado)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(c.id, c.dominio, c.tipo, c.slugCompleto, tituloLimpio, c.episodio ?? null,
      origen, AHORA(), AHORA());
    persistirRespaldo(); // v2.2.2 · espejo actualizado tras cada alta
    return true; // nuevo
  } catch {
    return false;
  }
}

/** Búsqueda en el índice por título/consulta. Prioriza dominios del pliego. */
export function buscarIndice(q: string, limite = 20): FilaIdPliego[] {
  const n = normalizar(q);
  if (!n) return [];
  try {
    const d = abrir();
    const filas = d
      .query("SELECT * FROM IdPliego")
      .all() as FilaIdPliego[];
    // coincidencia difusa simple: todas las palabras de q presentes
    const palabras = [n.slice(0, 24), ...q.toLowerCase().split(/\s+/).filter((w) => w.length >= 2)];
    const salida = filas.filter((f) => {
      const objetivo = normalizar(`${f.titulo} ${f.slug}`);
      return palabras.some((w) => w.length >= 3 && objetivo.includes(w));
    });
    salida.sort((a, b) => b.actualizado.localeCompare(a.actualizado));
    return salida.slice(0, limite);
  } catch {
    return [];
  }
}

/** Recupera la entrada exacta por id (opcionalmente filtrada por dominio). */
export function obtenerPorId(id: string, dominio?: string): FilaIdPliego | null {
  try {
    const d = abrir();
    if (dominio) {
      return (d.query("SELECT * FROM IdPliego WHERE id=? AND dominio=?").get(id, dominio) as FilaIdPliego) ?? null;
    }
    return (d.query("SELECT * FROM IdPliego WHERE id=? LIMIT 1").get(id) as FilaIdPliego) ?? null;
  } catch {
    return null;
  }
}

/** Estadísticas del índice. */
export function estadisticasIndice(): { total: number; porDominio: Record<string, number>; ultimos: FilaIdPliego[] } {
  try {
    const d = abrir();
    const filas = d.query("SELECT * FROM IdPliego").all() as FilaIdPliego[];
    const porDominio: Record<string, number> = {};
    for (const f of filas) porDominio[f.dominio] = (porDominio[f.dominio] ?? 0) + 1;
    const ultimos = [...filas].sort((a, b) => b.descubierto.localeCompare(a.descubierto)).slice(0, 15);
    return { total: filas.length, porDominio, ultimos };
  } catch {
    return { total: 0, porDominio: {}, ultimos: [] };
  }
}

/** Registra IDs aportados manualmente (el usuario pegó una URL). */
export function registrarManual(url: string, titulo?: string): CoincidenciaPliego | null {
  const c = parsearPliego(url)[0];
  if (!c) return null;
  guardarIdPliego(c, "manual", titulo);
  return c;
}

/* ══════════════ R3 · DESCUBRIMIENTO VÍA DUCKDUCKGO ══════════════ */

export interface ResultadoDescubrimiento {
  ok: boolean;
  consulta: string;
  encontrados: CoincidenciaPliego[];
  nuevos: number;
  porDominio: Record<string, number>;
  estadoDdg: string;
  ms: number;
}

/** Extrae URLs reales de una página de resultados de DDG (html o lite). */
function urlsDeDdg(html: string): string[] {
  const salida = new Set<string>();
  // html.duckduckgo.com: href="//duckduckgo.com/l/?uddg=<url-encoded>&rut=..."
  for (const m of html.matchAll(/uddg=([^&"']+)/g)) {
    try { salida.add(decodeURIComponent(m[1])); } catch { /* url rota */ }
  }
  // lite a veces entrega el enlace directo ya decodificado
  for (const m of html.matchAll(/href="(https?:\/\/[^"']+)"/g)) {
    const u = m[1];
    if (/\/es\/detail\//i.test(u)) salida.add(u);
  }
  return [...salida];
}

const UA_DDG =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

async function pedirDdg(url: string): Promise<string | null> {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 9000);
    const res = await fetch(url, {
      headers: {
        "User-Agent": UA_DDG,
        "Accept": "text/html,application/xhtml+xml",
        "Accept-Language": "es-ES,es;q=0.9",
      },
      signal: ctl.signal,
    });
    clearTimeout(t);
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}

/**
 * Descubre IDs en las páginas prioritarias consultando DuckDuckGo:
 *   site:{dominio}/es/detail {consulta}
 * Máximo 3 dominios en paralelo por consulta (cortesía con DDG).
 */
export async function descubrirDuckDuckGo(
  consulta: string,
  dominios?: string[]
): Promise<ResultadoDescubrimiento> {
  const inicio = Date.now();
  const lista = (dominios && dominios.length ? dominios : DOMINIOS_PLIEGO as readonly string[])
    .map(dominioCanonico)
    .filter((d) => (DOMINIOS_PLIEGO as readonly string[]).includes(d))
    .slice(0, 8);
  const encontrados: CoincidenciaPliego[] = [];
  const porDominio: Record<string, number> = {};
  let nuevos = 0;
  let estadoDdg = "sin-consultas";

  // lotes de 3 dominios en paralelo
  for (let i = 0; i < lista.length; i += 3) {
    const lote = lista.slice(i, i + 3);
    const resultados = await Promise.all(
      lote.map(async (dom) => {
        const q = encodeURIComponent(`site:${dom}/es/detail ${consulta}`);
        let html = await pedirDdg(`https://html.duckduckgo.com/html/?q=${q}`);
        let estado = "html";
        if (!html) {
          html = await pedirDdg(`https://lite.duckduckgo.com/lite/?q=${q}`);
          estado = html ? "lite" : "bloqueado";
        }
        return { dom, html, estado };
      })
    );
    for (const r of resultados) {
      porDominio[r.dom] = 0;
      if (!r.html) { estadoDdg = estadoDdg === "html" ? estadoDdg : r.estado; continue; }
      estadoDdg = "html";
      for (const url of urlsDeDdg(r.html)) {
        const coincidencias = parsearPliego(url);
        for (const c of coincidencias) {
          if (dominioCanonico(c.dominio) !== r.dom) continue;
          porDominio[r.dom] = (porDominio[r.dom] ?? 0) + 1;
          if (!encontrados.some((e) => e.id === c.id && e.dominio === c.dominio)) {
            encontrados.push(c);
            if (guardarIdPliego(c, "ddg")) nuevos++;
          }
        }
      }
    }
  }

  return {
    ok: encontrados.length > 0 || estadoDdg === "html",
    consulta,
    encontrados,
    nuevos,
    porDominio,
    estadoDdg,
    ms: Date.now() - inicio,
  };
}

/* ══════════════ R4 · RESOLUCIÓN DE UN TÍTULO ══════════════ */

export interface ResolucionTitulo {
  origen: "indice" | "ddg" | "ninguno";
  ids: FilaIdPliego[];
  ms: number;
  detalle: string;
}

/**
 * Pipeline: índice local → descubrimiento DDG → índice otra vez.
 * NUNCA inventa resultados: si no hay nada, origen="ninguno".
 */
export async function resolverTitulo(consulta: string, descubrir = true): Promise<ResolucionTitulo> {
  const inicio = Date.now();
  const q = consulta.trim();
  if (!q) return { origen: "ninguno", ids: [], ms: 0, detalle: "consulta vacía" };

  // 1) índice local
  const local = buscarIndice(q, 12);
  if (local.length > 0) {
    return { origen: "indice", ids: local, ms: Date.now() - inicio, detalle: `${local.length} en índice` };
  }
  if (!descubrir) {
    return { origen: "ninguno", ids: [], ms: Date.now() - inicio, detalle: "índice vacío y descubrimiento desactivado" };
  }

  // 2) descubrimiento web vía DuckDuckGo (entrada a las 8 páginas)
  const disc = await descubrirDuckDuckGo(q);

  // 3) re-consulta del índice (ahora puede tener IDs nuevos)
  const despues = buscarIndice(q, 12);
  if (despues.length > 0) {
    return {
      origen: "ddg",
      ids: despues,
      ms: Date.now() - inicio,
      detalle: `${disc.nuevos} nuevos vía DDG (${disc.estadoDdg})`,
    };
  }
  return {
    origen: "ninguno",
    ids: [],
    ms: Date.now() - inicio,
    detalle: `sin resultados · DDG: ${disc.estadoDdg}`,
  };
}
