// ─────────────────────────────────────────────────────────────
// ANIMAX 2.2.3 · ENLACES DIRECTOS «PLIEGO-8» (app-first)
// ------------------------------------------------------------
// Render NUNCA entra a las páginas del pliego: solo GUARDA y
// ENTREGA enlaces. La app del celular abre cada enlace con la
// IP del usuario (Cloudflare ve un móvil residencial, no la IP
// datacenter de Render).
//
// 1 URL por temporada → TODOS los capítulos:
//   https://latino.solo-latino.com/es/detail/drama/
//          MdpUkP2oMneAfFppRBkY4-One-Piece/1
//   capítulo N = mismo patrón cambiando el /1 por /N:
//   …/MdpUkP2oMneAfFppRBkY4-One-Piece/2, /3, /4…
//
// TEMPORADAS: las mismas páginas entregan cada temporada con
// OTRO id. Se agrupan por título-base: "One Piece" y
// "One Piece Season 2" → UN anime con 2 temporadas (ids
// distintos). El usuario pega 1 URL por temporada, nunca una
// por capítulo.
//
// Persistencia doble anti-reinicio (igual que pliego8):
//   datos/enlaces.db (SQLite) + db/enlaces-respaldo.json
//   (espejo re-sembrado al arrancar si la tabla amanece vacía).
// ─────────────────────────────────────────────────────────────
import { Database } from "bun:sqlite";
import path from "path";
import fs from "fs";
import { parsearPliego } from "./ids/pliego8";

/* ══ Filas del índice de enlaces ═══════════════════════════ */

export interface EnlaceTemporada {
  clave: string;        // clave del anime (título-base normalizado)
  dominio: string;     // canónico del pliego
  tipo: "drama" | "movie";
  id: string;          // id real de la temporada en la página
  slug: string;        // id-slug completo
  titulo: string;      // título completo de la temporada ("One Piece Season 2")
  tituloBase: string;  // título del anime sin marcador de temporada ("One Piece")
  temporada: number;   // 1, 2, 3… (1 si la URL no traía marcador)
  ep: number | null;   // episodio de la URL pegada (referencia)
  origen: string;
  descubierto: string;
  actualizado: string;
}

let db: Database | null = null;

function abrir(): Database {
  if (db) return db;
  const carpeta = path.join(process.cwd(), "datos");
  try { fs.mkdirSync(carpeta, { recursive: true }); } catch { /* efímero */ }
  const d = new Database(path.join(carpeta, "enlaces.db"), { create: true });
  d.exec(`
    CREATE TABLE IF NOT EXISTS Enlace (
      clave TEXT NOT NULL,
      dominio TEXT NOT NULL,
      tipo TEXT NOT NULL,
      id TEXT NOT NULL,
      slug TEXT NOT NULL,
      titulo TEXT NOT NULL,
      tituloBase TEXT NOT NULL,
      temporada INTEGER NOT NULL DEFAULT 1,
      ep INTEGER,
      origen TEXT NOT NULL DEFAULT 'manual',
      descubierto TEXT NOT NULL,
      actualizado TEXT NOT NULL,
      PRIMARY KEY (id, dominio, tipo)
    );
    CREATE INDEX IF NOT EXISTS idx_enlaces_clave ON Enlace(clave);
    CREATE INDEX IF NOT EXISTS idx_enlaces_tituloBase ON Enlace(tituloBase);
  `);
  db = d;
  return d;
}

const AHORA = () => new Date().toISOString();

function normalizar(t: string): string {
  return t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
}

/* ══ Espejo JSON anti-reinicio (re-siembra al arrancar) ════ */

function rutaRespaldo(): string {
  return path.join(process.cwd(), "db", "enlaces-respaldo.json");
}

function persistirRespaldo(): void {
  try {
    const filas = abrir().query("SELECT * FROM Enlace ORDER BY descubierto DESC").all() as EnlaceTemporada[];
    const carpeta = path.join(process.cwd(), "db");
    try { fs.mkdirSync(carpeta, { recursive: true }); } catch { /* sin disco */ }
    fs.writeFileSync(rutaRespaldo(), JSON.stringify({ version: 1, guardado: AHORA(), total: filas.length, enlaces: filas }, null, 2), "utf-8");
  } catch { /* espejo best-effort */ }
}

/** Arranque: tabla vacía + espejo existente → re-siembra. */
export function restaurarSiVacio(): number {
  try {
    const d = abrir();
    const total = (d.query("SELECT COUNT(*) AS n FROM Enlace").get() as { n: number }).n;
    if (total > 0) return 0;
    if (!fs.existsSync(rutaRespaldo())) return 0;
    const crudo = JSON.parse(fs.readFileSync(rutaRespaldo(), "utf-8")) as { enlaces?: EnlaceTemporada[] };
    const filas = Array.isArray(crudo.enlaces) ? crudo.enlaces : [];
    let n = 0;
    const siembra = d.transaction(() => {
      for (const f of filas) {
        if (!f || !f.id || !f.dominio || !f.tipo || !f.slug) continue;
        try {
          d.query(
            `INSERT OR REPLACE INTO Enlace (clave, dominio, tipo, id, slug, titulo, tituloBase, temporada, ep, origen, descubierto, actualizado)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(f.clave || normalizar(f.tituloBase || f.titulo || f.slug), f.dominio, f.tipo, f.id, f.slug,
            f.titulo || f.slug, f.tituloBase || f.titulo || f.slug, f.temporada || 1, f.ep ?? null,
            f.origen || "manual", f.descubierto || AHORA(), f.actualizado || AHORA());
          n++;
        } catch { /* fila corrupta: se salta */ }
      }
    });
    siembra();
    return n;
  } catch { return 0; }
}

/* ══ Detección de temporada desde el título ════════════════ */
/*  "One Piece Season 2" / "…temporada 2" / "…temp 2" / "… 2a" */

const RE_TEMPORADA = /^(.*?)[\s\-]*(?:season|temporada|temp|st|parte|part)[\s\-]*(\d{1,2})$/i;

export function detectarTemporada(titulo: string): { base: string; temporada: number } {
  const m = titulo.match(RE_TEMPORADA);
  if (m && m[1].trim().length >= 2) {
    return { base: m[1].trim(), temporada: parseInt(m[2], 10) };
  }
  return { base: titulo, temporada: 1 };
}

/* ══ Altas (lote): 1 URL por temporada ═════════════════════ */

export interface ResultadoAltas {
  registradas: EnlaceTemporada[];
  duplicadas: string[];
  rechazadas: { url: string; motivo: string }[];
}

/**
 * Registra un lote de URLs (una por temporada). Nunca visita las
 * páginas: solo parsea el patrón de la URL. `tituloManual` agrupa
 * todo el lote bajo un mismo anime (opcional).
 */
export function agregarEnlaces(urls: string[], tituloManual?: string): ResultadoAltas {
  const salida: ResultadoAltas = { registradas: [], duplicadas: [], rechazadas: [] };
  const vistos = new Set<string>();
  for (const bruta of urls) {
    // tolerancia: "latino.solo-latino.com/es/detail/…" sin protocolo
    let u = bruta.trim();
    if (!u) continue;
    if (!/^https?:\/\//i.test(u) && /^[a-z0-9.\-]+\.[a-z]{2,}\//i.test(u)) u = "https://" + u;

    const c = parsearPliego(u)[0];
    if (!c) {
      salida.rechazadas.push({ url: bruta.slice(0, 200), motivo: "no es una ficha del pliego (/es/detail/{movie|drama}/{id}-{slug})" });
      continue;
    }
    const claveLote = `${c.id}|${c.dominio}|${c.tipo}`;
    if (vistos.has(claveLote)) { salida.duplicadas.push(`${c.id}@${c.dominio}`); continue; }
    vistos.add(claveLote);

    const titulo = (tituloManual && tituloManual.trim() ? tituloManual.trim().slice(0, 140) : tituloDeSlugLocal(c.slugCompleto)).slice(0, 140);
    const deteccion = tituloManual && tituloManual.trim()
      ? { base: titulo, temporada: 1 } // título manual: el lote define el anime base
      : detectarTemporada(titulo);
    const tituloBase = deteccion.base;
    const temporada = deteccion.temporada;
    const clave = normalizar(tituloBase);

    try {
      const d = abrir();
      const ya = d.query("SELECT id FROM Enlace WHERE id=? AND dominio=? AND tipo=?").get(c.id, c.dominio, c.tipo) as { id: string } | null;
      if (ya) {
        d.query("UPDATE Enlace SET actualizado=? WHERE id=? AND dominio=? AND tipo=?").run(AHORA(), c.id, c.dominio, c.tipo);
        salida.duplicadas.push(`${c.id}@${c.dominio}`);
        continue;
      }
      d.query(
        `INSERT INTO Enlace (clave, dominio, tipo, id, slug, titulo, tituloBase, temporada, ep, origen, descubierto, actualizado)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(clave, c.dominio, c.tipo, c.id, c.slugCompleto, titulo, tituloBase, temporada,
        c.episodio ?? null, "manual", AHORA(), AHORA());
      salida.registradas.push({
        clave, dominio: c.dominio, tipo: c.tipo, id: c.id, slug: c.slugCompleto,
        titulo, tituloBase, temporada, ep: c.episodio ?? null,
        origen: "manual", descubierto: AHORA(), actualizado: AHORA(),
      });
    } catch {
      salida.rechazadas.push({ url: bruta.slice(0, 200), motivo: "no se pudo guardar en el índice" });
    }
  }
  if (salida.registradas.length > 0) persistirRespaldo();
  return salida;
}

function tituloDeSlugLocal(slugCompleto: string): string {
  const sinId = slugCompleto.replace(/^[A-Za-z0-9]{20,32}-/, "");
  return sinId.replace(/-{2,}/g, " ").replace(/-/g, " ").replace(/\s+/g, " ").trim();
}

/* ══ Lectura para la APP: enlaces directos, agrupados ═══════ */

export interface TemporadaParaApp {
  dominio: string;
  tipo: string;
  id: string;
  slug: string;
  titulo: string;
  temporada: number;
  epReferencia: number | null;
  /** Enlace directo ABSOLUTO (lo abre el celular, no Render). */
  enlace: string;
  /** Patrón con {ep}: la app sustituye por 1,2,3… (solo series). */
  patronEpisodio: string | null;
}

export interface AnimeParaApp {
  anime: string;
  tituloBase: string;
  dominios: string[];
  temporadas: TemporadaParaApp[];
}

/** Lista agrupada por anime (opcional filtro q sobre título/dominio). */
export function listarAnimes(q?: string, limite = 400): AnimeParaApp[] {
  try {
    const d = abrir();
    const filas = (d.query("SELECT * FROM Enlace ORDER BY tituloBase COLLATE NOCASE, temporada, dominio").all(limite) as EnlaceTemporada[]);
    const nq = q ? normalizar(q) : "";
    const grupos = new Map<string, EnlaceTemporada[]>();
    for (const f of filas) {
      if (nq && !(normalizar(`${f.tituloBase} ${f.titulo} ${f.dominio} ${f.id}`).includes(nq))) continue;
      const lista = grupos.get(f.clave) ?? [];
      lista.push(f);
      grupos.set(f.clave, lista);
    }
    const salida: AnimeParaApp[] = [];
    for (const [clave, lista] of grupos) {
      const tituloBase = lista[0].tituloBase || lista[0].titulo;
      const vistosDom = new Set<string>();
      const temporadas: TemporadaParaApp[] = lista.map((f) => ({
        dominio: f.dominio,
        tipo: f.tipo,
        id: f.id,
        slug: f.slug,
        titulo: f.titulo,
        temporada: f.temporada || 1,
        epReferencia: f.ep ?? null,
        enlace: `https://${f.dominio}/es/detail/${f.tipo}/${f.slug}${f.ep ? "/" + f.ep : ""}`,
        patronEpisodio: f.tipo === "drama" ? `https://${f.dominio}/es/detail/${f.tipo}/${f.slug}/{ep}` : null,
      }));
      for (const t of temporadas) vistosDom.add(t.dominio);
      salida.push({ anime: tituloBase, tituloBase, dominios: [...vistosDom], temporadas });
    }
    salida.sort((a, b) => a.anime.localeCompare(b.anime, "es", { sensitivity: "base" }));
    return salida;
  } catch { return []; }
}

/** Borra una temporada del anime (por id+dominio+tipo). */
export function borrarEnlace(id: string, dominio: string, tipo?: string): boolean {
  try {
    const d = abrir();
    const r = tipo
      ? d.query("DELETE FROM Enlace WHERE id=? AND dominio=? AND tipo=?").run(id, dominio, tipo)
      : d.query("DELETE FROM Enlace WHERE id=? AND dominio=?").run(id, dominio);
    const borradas = r.changes ?? 0;
    if (borradas > 0) persistirRespaldo();
    return borradas > 0;
  } catch { return false; }
}

/** Estadísticas del índice de enlaces. */
export function estadisticasEnlaces(): { total: number; animes: number; porDominio: Record<string, number>; ultimos: EnlaceTemporada[] } {
  try {
    const d = abrir();
    const filas = d.query("SELECT * FROM Enlace").all() as EnlaceTemporada[];
    const porDominio: Record<string, number> = {};
    const animes = new Set<string>();
    for (const f of filas) { porDominio[f.dominio] = (porDominio[f.dominio] ?? 0) + 1; animes.add(f.clave); }
    const ultimos = [...filas].sort((a, b) => b.descubierto.localeCompare(a.descubierto)).slice(0, 15);
    return { total: filas.length, animes: animes.size, porDominio, ultimos };
  } catch { return { total: 0, animes: 0, porDominio: {}, ultimos: [] }; }
}
