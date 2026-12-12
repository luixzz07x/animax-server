/* ═══════════════════════════════════════════════════════════
 * SERVIDOR RENDER · ADAPTADOR PRISMA→SQLite (bun:sqlite)
 * ------------------------------------------------------------
 * Misma interfaz que @prisma/client (los métodos que ANIMAX
 * usa de verdad) sobre SQLite nativo de Bun — CERO dependencias
 * externas, arranca en milisegundos y usa ~2 MB de RAM.
 * El disco de Render es efímero: la DB se regenera sola.
 * ═══════════════════════════════════════════════════════════ */
import { Database, type SQLQueryBindings } from "bun:sqlite";
import path from "path";
import fs from "fs";

/* ── Definición de modelos (campos escalares) ─────────────── */
interface DefModelo {
  tabla: string;
  pk?: string; // campo llave primaria (no autoincrement)
  autoId?: boolean;
  unicos: string[][]; // grupos de unicidad
  campos: Record<string, "string" | "int" | "float" | "bool" | "date">;
  porDefecto?: Record<string, unknown>;
  actualizadoEn?: string; // campo @updatedAt
  relaciones?: Record<string, { modelo: string; fk: string }>; // nombre → {modelo, campo FK}
}

const FECHA = () => new Date().toISOString();

const MODELOS: Record<string, DefModelo> = {
  anime: {
    tabla: "Anime",
    autoId: true,
    unicos: [["slug"]],
    campos: {
      id: "int", slug: "string", titulo: "string", portada: "string", sinopsis: "string",
      generos: "string", estado: "string", totalEpisodios: "int", idioma: "string",
      tipo: "string", creado: "date", actualizado: "date", anilistId: "int",
      portadaHD: "string", banner: "string", sinopsisEs: "string", tituloEn: "string",
      tituloJp: "string", estudio: "string", anio: "int", puntuacion: "int",
      trailer: "string", estadoMeta: "string", enriquecidoEn: "date",
    },
    porDefecto: { generos: "", totalEpisodios: 0, idioma: "sub", creado: FECHA, actualizado: FECHA },
    actualizadoEn: "actualizado",
    relaciones: { fuentes: { modelo: "animeFuente", fk: "animeId" } },
  },
  animeFuente: {
    tabla: "AnimeFuente",
    autoId: true,
    unicos: [["animeId", "fuente", "slugLocal"]],
    campos: {
      id: "int", animeId: "int", fuente: "string", slugLocal: "string",
      url: "string", idioma: "string",
    },
    porDefecto: { idioma: "sub" },
  },
  episodioReciente: {
    tabla: "EpisodioReciente",
    autoId: true,
    unicos: [["slug", "numero", "fuente"]],
    campos: {
      id: "int", titulo: "string", slug: "string", portada: "string", numero: "int",
      fuente: "string", idioma: "string", registrado: "date",
    },
    porDefecto: { idioma: "sub", registrado: FECHA },
  },
  fuenteViva: {
    tabla: "FuenteViva",
    autoId: true,
    unicos: [["fuente"]],
    campos: {
      id: "int", fuente: "string", baseUrl: "string", estado: "string",
      latenciaMs: "int", verificada: "date", error: "string",
    },
    porDefecto: { estado: "ok", latenciaMs: 0, verificada: FECHA },
  },
  servidorStats: {
    tabla: "ServidorStats",
    autoId: true,
    unicos: [["clave"]],
    campos: {
      id: "int", clave: "string", exitos: "int", fallos: "int", msPromedio: "int",
      ultimoExito: "date", ultimoFallo: "date",
    },
    porDefecto: { exitos: 0, fallos: 0, msPromedio: 0 },
  },
  canalTelegram: {
    tabla: "CanalTelegram",
    autoId: true,
    unicos: [["canal"]],
    campos: { id: "int", canal: "string", nombre: "string", agregado: "date", ultimaSync: "date" },
    porDefecto: { agregado: FECHA },
    relaciones: { posts: { modelo: "postTelegram", fk: "canalId" } },
  },
  postTelegram: {
    tabla: "PostTelegram",
    autoId: true,
    unicos: [["canalId", "postId"]],
    campos: {
      id: "int", canalId: "int", postId: "int", titulo: "string", tipo: "string",
      extraible: "bool", duracion: "string", fecha: "date", numero: "int",
      anime: "string", idioma: "string", sincronizado: "date",
    },
    porDefecto: { titulo: "", tipo: "video", extraible: false, idioma: "", sincronizado: FECHA },
  },
  doblajeEstado: {
    tabla: "DoblajeEstado",
    autoId: true,
    unicos: [["slug"]],
    campos: { id: "int", slug: "string", titulo: "string", ultimoEp: "int", origen: "string", actualizado: "date" },
    porDefecto: { ultimoEp: 0, origen: "seed", actualizado: FECHA },
    actualizadoEn: "actualizado",
  },
  avisoLatino: {
    tabla: "AvisoLatino",
    autoId: true,
    unicos: [["slug"]],
    campos: {
      id: "int", slug: "string", titulo: "string", portada: "string", creado: "date",
      notificado: "bool", notificadoEn: "date", visto: "bool",
    },
    porDefecto: { creado: FECHA, notificado: false, visto: false },
  },
  servidorElo: {
    tabla: "ServidorElo",
    autoId: true,
    unicos: [["clave"]],
    campos: {
      id: "int", clave: "string", elo: "float", victorias: "int", derrotas: "int",
      msPromedio: "int", ultimaVic: "date", actualizado: "date",
    },
    porDefecto: { elo: 1500, victorias: 0, derrotas: 0, msPromedio: 0, ultimaVic: FECHA, actualizado: FECHA },
    actualizadoEn: "actualizado",
  },
  cacheEntrada: {
    tabla: "CacheEntrada",
    pk: "clave",
    unicos: [],
    campos: { clave: "string", valor: "string", expiraEn: "date" },
  },
};

/* ── Conexión ─────────────────────────────────────────────── */
const DIR_DB = process.env.ANIMAX_DB_DIR || path.join(process.cwd(), "datos");
try { fs.mkdirSync(DIR_DB, { recursive: true }); } catch { /* solo lectura */ }
const ARCHIVO_DB = path.join(DIR_DB, "animax.db");

const sqlDB = (() => {
  try {
    return new Database(ARCHIVO_DB, { create: true });
  } catch {
    // disco de solo lectura → memoria (la app sigue 100% funcional)
    return new Database(":memory:");
  }
})();
sqlDB.exec("PRAGMA journal_mode = WAL;");
sqlDB.exec("PRAGMA synchronous = NORMAL;");

/* ── Crear tablas ─────────────────────────────────────────── */
for (const [nombre, def] of Object.entries(MODELOS)) {
  const columnas: string[] = [];
  for (const [campo, tipo] of Object.entries(def.campos)) {
    const tSql = tipo === "int" || tipo === "bool" ? "INTEGER" : tipo === "float" ? "REAL" : "TEXT";
    let decl = `"${campo}" ${tSql}`;
    if (def.pk === campo) decl += " PRIMARY KEY";
    else if (def.autoId && campo === "id") decl = `"id" INTEGER PRIMARY KEY AUTOINCREMENT`;
    columnas.push(decl);
  }
  for (const u of def.unicos) {
    columnas.push(`UNIQUE(${u.map((c) => `"${c}"`).join(", ")})`);
  }
  try {
    sqlDB.exec(`CREATE TABLE IF NOT EXISTS "${def.tabla}" (${columnas.join(", ")})`);
  } catch (e) {
    console.log(`[db] tabla ${def.tabla}: ${e instanceof Error ? e.message : e}`);
  }
}

/* ── Utilidades de serialización ──────────────────────────── */
function aFila(def: DefModelo, obj: Record<string, unknown>): Record<string, unknown> {
  const fila: Record<string, unknown> = {};
  for (const campo of Object.keys(def.campos)) {
    if (campo in obj && obj[campo] !== undefined) {
      fila[campo] = serializar(def.campos[campo], obj[campo]);
    }
  }
  return fila;
}
function serializar(tipo: string, v: unknown): string | number | null {
  if (v === null || v === undefined) return null;
  if (tipo === "date") return v instanceof Date ? v.toISOString() : String(v);
  if (tipo === "bool") return v ? 1 : 0;
  if (tipo === "int") return Math.trunc(Number(v)) || 0;
  if (tipo === "float") return Number(v) || 0;
  return String(v);
}
function deFila(def: DefModelo, fila: Record<string, unknown>): Record<string, unknown> {
  const obj: Record<string, unknown> = {};
  for (const [campo, tipo] of Object.entries(def.campos)) {
    const v = fila[campo];
    if (v === null || v === undefined) { obj[campo] = null; continue; }
    if (tipo === "date") obj[campo] = new Date(v as string);
    else if (tipo === "bool") obj[campo] = Boolean(v);
    else if (tipo === "int") obj[campo] = Number(v);
    else if (tipo === "float") obj[campo] = Number(v);
    else obj[campo] = String(v);
  }
  return obj;
}

/* ── Filtros where (subconjunto prisma) ───────────────────── */
function condiciones(
  def: DefModelo,
  where: Record<string, unknown> | undefined,
  params: unknown[]
): string[] {
  const conds: string[] = [];
  if (!where) return conds;
  for (const [clave, valor] of Object.entries(where)) {
    if (clave === "OR" && Array.isArray(valor)) {
      const partes = valor.map((sub) => "(" + condiciones(def, sub as Record<string, unknown>, params).join(" AND ") + ")");
      if (partes.length) conds.push("(" + partes.join(" OR ") + ")");
      continue;
    }
    if (clave === "AND" && Array.isArray(valor)) {
      const partes = valor.map((sub) => "(" + condiciones(def, sub as Record<string, unknown>, params).join(" AND ") + ")");
      if (partes.length) conds.push("(" + partes.join(" AND ") + ")");
      continue;
    }
    // filtro de relación: { fuentes: { some: {...} } }
    if (def.relaciones && def.relaciones[clave]) {
      const rel = def.relaciones[clave];
      const defRel = MODELOS[rel.modelo];
      const subWhere = valor && typeof valor === "object" && "some" in (valor as object)
        ? (valor as { some: Record<string, unknown> }).some
        : valor;
      const subConds = condiciones(defRel, subWhere as Record<string, unknown>, params);
      const whereSql = subConds.length ? " AND " + subConds.join(" AND ") : "";
      conds.push(
        `EXISTS (SELECT 1 FROM "${defRel.tabla}" WHERE "${defRel.tabla}"."${rel.fk}" = "${def.tabla}"."id"${whereSql})`
      );
      continue;
    }
    if (!(clave in def.campos)) continue;
    if (valor === null || valor === undefined) {
      conds.push(`"${clave}" IS NULL`);
      continue;
    }
    if (typeof valor === "object" && !Array.isArray(valor)) {
      const ops = valor as Record<string, unknown>;
      for (const [op, v] of Object.entries(ops)) {
        const col = `"${clave}"`;
        if (op === "in" && Array.isArray(v)) {
          if (!v.length) { conds.push("0 = 1"); continue; }
          const marcas = v.map((x) => { params.push(serializar(def.campos[clave], x)); return "?"; });
          conds.push(`${col} IN (${marcas.join(",")})`);
        } else if (op === "gt") { params.push(serializar(def.campos[clave], v)); conds.push(`${col} > ?`); }
        else if (op === "gte") { params.push(serializar(def.campos[clave], v)); conds.push(`${col} >= ?`); }
        else if (op === "lt") { params.push(serializar(def.campos[clave], v)); conds.push(`${col} < ?`); }
        else if (op === "lte") { params.push(serializar(def.campos[clave], v)); conds.push(`${col} <= ?`); }
        else if (op === "contains") { params.push("%" + String(v) + "%"); conds.push(`${col} LIKE ?`); }
        else if (op === "not") { params.push(serializar(def.campos[clave], v)); conds.push(`${col} <> ?`); }
      }
      continue;
    }
    params.push(serializar(def.campos[clave], valor));
    conds.push(`"${clave}" = ?`);
  }
  return conds;
}

function orden(def: DefModelo, orderBy: unknown): string {
  if (!orderBy) return "";
  const pares: string[] = [];
  const lista = Array.isArray(orderBy) ? orderBy : [orderBy];
  for (const o of lista) {
    if (!o || typeof o !== "object") continue;
    for (const [campo, dir] of Object.entries(o as Record<string, string>)) {
      if (campo in def.campos) pares.push(`"${campo}" ${dir === "asc" ? "ASC" : "DESC"}`);
    }
  }
  return pares.length ? " ORDER BY " + pares.join(", ") : "";
}

/* ── Proxy por modelo: la interfaz prisma ─────────────────── */

/** Firma común de cada modelo del adaptador (Prisma-like). */
interface ArgsWhereOrden {
  where?: Record<string, unknown>;
  orderBy?: unknown;
  take?: number;
  skip?: number;
  include?: Record<string, unknown>;
}
export interface FilaModelo {
  [k: string]: unknown;
}
export interface ModeloCliente {
  findUnique(args: { where: Record<string, unknown>; include?: Record<string, unknown> }): Promise<FilaModelo | null>;
  findFirst(args?: ArgsWhereOrden): Promise<FilaModelo | null>;
  findMany(args?: ArgsWhereOrden): Promise<FilaModelo[]>;
  create(args: { data: Record<string, unknown> }): Promise<FilaModelo>;
  createMany(args: { data: Record<string, unknown>[] }): Promise<{ count: number }>;
  update(args: { where: Record<string, unknown>; data: Record<string, unknown> }): Promise<FilaModelo>;
  updateMany(args: { where?: Record<string, unknown>; data: Record<string, unknown> }): Promise<{ count: number }>;
  upsert(args: { where: Record<string, unknown>; create: Record<string, unknown>; update: Record<string, unknown> }): Promise<FilaModelo>;
  delete(args: { where: Record<string, unknown> }): Promise<FilaModelo | null>;
  deleteMany(args?: { where?: Record<string, unknown> }): Promise<{ count: number }>;
  count(args?: { where?: Record<string, unknown> }): Promise<number>;
  aggregate(args?: { _count?: Record<string, true> | boolean; where?: Record<string, unknown> }): Promise<{ _count: number | Record<string, number> }>;
}
function crearModelo(nombre: string): ModeloCliente {
  const def = MODELOS[nombre];
  const tabla = () => `"${def.tabla}"`;

  function seleccionar(where?: Record<string, unknown>, opts?: Record<string, unknown>): Record<string, unknown>[] {
    const params: SQLQueryBindings[] = [];
    const conds = condiciones(def, where, params);
    let q = `SELECT * FROM ${tabla()}` + (conds.length ? " WHERE " + conds.join(" AND ") : "");
    const ob = orden(def, (opts as { orderBy?: unknown } | undefined)?.orderBy);
    q += ob;
    const take = (opts as { take?: number } | undefined)?.take;
    const skip = (opts as { skip?: number } | undefined)?.skip;
    if (Number.isFinite(skip)) q += ` LIMIT -1 OFFSET ${Number(skip)}`;
    if (Number.isFinite(take)) q += ` LIMIT ${Number(take)}`;
    else if (!Number.isFinite(skip)) q += " LIMIT 100000";
    try {
      const filas = sqlDB.query(q).all(...params) as Record<string, unknown>[];
      return filas.map((f) => deFila(def, f));
    } catch (e) {
      console.log(`[db] select ${nombre}: ${e instanceof Error ? e.message : e}`);
      return [];
    }
  }

  function incluir(obj: Record<string, unknown>, include?: Record<string, unknown>): Record<string, unknown> {
    if (!include || !def.relaciones) return obj;
    const salida = { ...obj };
    for (const [rel, config] of Object.entries(include)) {
      const r = def.relaciones[rel];
      if (!r) continue;
      const defRel = MODELOS[r.modelo];
      const subWhere = config && typeof config === "object" && "where" in (config as object)
        ? (config as { where?: Record<string, unknown> }).where
        : undefined;
      const relWhere = { ...(subWhere || {}), [r.fk]: obj.id };
      salida[rel] = seleccionRel(defRel, relWhere);
    }
    return salida;
  }
  function seleccionRel(defRel: DefModelo, where: Record<string, unknown>): Record<string, unknown>[] {
    const params: SQLQueryBindings[] = [];
    const conds = condiciones(defRel, where, params);
    try {
      const filas = sqlDB.query(`SELECT * FROM "${defRel.tabla}"` + (conds.length ? " WHERE " + conds.join(" AND ") : "")).all(...params) as Record<string, unknown>[];
      return filas.map((f) => deFila(defRel, f));
    } catch { return []; }
  }

  return {
    async findUnique(args: { where: Record<string, unknown>; include?: Record<string, unknown> }) {
      const filas = seleccionar(descomponerWhere(def, args.where));
      return filas.length ? incluir(filas[0], args.include) : null;
    },
    async findFirst(args: { where?: Record<string, unknown>; orderBy?: unknown; include?: Record<string, unknown> } = {}) {
      const filas = seleccionar(args.where, { orderBy: args.orderBy, take: 1 });
      return filas.length ? incluir(filas[0], args.include) : null;
    },
    async findMany(args: { where?: Record<string, unknown>; orderBy?: unknown; take?: number; skip?: number; include?: Record<string, unknown> } = {}) {
      return seleccionar(args.where, args).map((f) => incluir(f, args.include));
    },
    async create(args: { data: Record<string, unknown> }) {
      const fila = aplicarDefectos(def, aFila(def, args.data));
      if (def.actualizadoEn && fila[def.actualizadoEn] == null) fila[def.actualizadoEn] = FECHA();
      const campos = Object.keys(fila);
      const params = campos.map((c) => fila[c] as SQLQueryBindings);
      try {
        sqlDB.query(
          `INSERT INTO ${tabla()} (${campos.map((c) => `"${c}"`).join(",")}) VALUES (${campos.map(() => "?").join(",")})`
        ).run(...params);
        const id = sqlDB.query("SELECT last_insert_rowid() as id").get() as { id: number };
        const where = def.autoId ? { id: id.id } : { [def.pk as string]: fila[def.pk as string] };
        return seleccionar(where)[0] || fila;
      } catch (e) {
        console.log(`[db] create ${nombre}: ${e instanceof Error ? e.message : e}`);
        return fila;
      }
    },
    async createMany(args: { data: Record<string, unknown>[] }) {
      for (const d of args.data) await this.create({ data: d });
      return { count: args.data.length };
    },
    async update(args: { where: Record<string, unknown>; data: Record<string, unknown> }) {
      const filas = seleccionar(descomponerWhere(def, args.where));
      if (!filas.length) throw new Error(`update ${nombre}: no encontrado`);
      const fila = aFila(def, args.data);
      if (def.actualizadoEn && !(def.actualizadoEn in fila)) fila[def.actualizadoEn] = FECHA();
      return actualizarPor(def, filas[0], fila);
    },
    async updateMany(args: { where?: Record<string, unknown>; data: Record<string, unknown> }) {
      const filas = seleccionar(args.where);
      const fila = aFila(def, args.data);
      for (const f of filas) actualizarPor(def, f, fila);
      return { count: filas.length };
    },
    async upsert(args: { where: Record<string, unknown>; create: Record<string, unknown>; update: Record<string, unknown> }) {
      const existente = seleccionar(descomponerWhere(def, args.where))[0];
      if (existente) {
        const fila = aFila(def, args.update);
        if (def.actualizadoEn && !(def.actualizadoEn in fila)) fila[def.actualizadoEn] = FECHA();
        return actualizarPor(def, existente, fila);
      }
      return this.create({ data: args.create });
    },
    async delete(args: { where: Record<string, unknown> }) {
      const filas = seleccionar(descomponerWhere(def, args.where));
      borrarPor(def, filas[0]);
      return filas[0] || null;
    },
    async deleteMany(args: { where?: Record<string, unknown> } = {}) {
      const filas = seleccionar(args.where);
      for (const f of filas) borrarPor(def, f);
      return { count: filas.length };
    },
    async count(args: { where?: Record<string, unknown> } = {}) {
      return seleccionar(args.where).length;
    },
    async aggregate(args: { _count?: Record<string, true> | boolean; where?: Record<string, unknown> }) {
      const n = seleccionar(args.where).length;
      return { _count: typeof args._count === "object" ? Object.fromEntries(Object.keys(args._count).map((k) => [k, n])) : n };
    },
  };
}

function aplicarDefectos(def: DefModelo, fila: Record<string, unknown>): Record<string, unknown> {
  if (def.porDefecto) {
    for (const [c, v] of Object.entries(def.porDefecto)) {
      if (fila[c] === undefined) fila[c] = typeof v === "function" ? (v as () => unknown)() : v;
    }
  }
  return fila;
}

function actualizarPor(def: DefModelo, existente: Record<string, unknown>, cambios: Record<string, unknown>) {
  const sets: string[] = [];
  const params: SQLQueryBindings[] = [];
  for (const [c, v] of Object.entries(cambios)) {
    if (v === undefined) continue;
    sets.push(`"${c}" = ?`);
    params.push(v as SQLQueryBindings);
  }
  if (!sets.length) return existente;
  const pkCampo = def.autoId ? "id" : (def.pk as string);
  params.push(existente[pkCampo] as SQLQueryBindings);
  try {
    sqlDB.query(`UPDATE "${def.tabla}" SET ${sets.join(", ")} WHERE "${pkCampo}" = ?`).run(...params);
  } catch (e) {
    console.log(`[db] update ${def.tabla}: ${e instanceof Error ? e.message : e}`);
  }
  const params2: SQLQueryBindings[] = [existente[pkCampo] as SQLQueryBindings];
  const fresca = sqlDB.query(`SELECT * FROM "${def.tabla}" WHERE "${pkCampo}" = ?`).get(...(params2 as SQLQueryBindings[])) as Record<string, unknown> | null;
  return fresca ? deFila(def, fresca) : existente;
}

function borrarPor(def: DefModelo, fila: Record<string, unknown> | undefined) {
  if (!fila) return;
  const pkCampo = def.autoId ? "id" : (def.pk as string);
  try {
    sqlDB.query(`DELETE FROM "${def.tabla}" WHERE "${pkCampo}" = ?`).run(fila[pkCampo] as SQLQueryBindings);
  } catch { /* nada */ }
}

/** Descompone wheres de únicos compuestos: { animeId_fuente_slugLocal: {...} } */
function descomponerWhere(def: DefModelo, where: Record<string, unknown>): Record<string, unknown> {
  const plano: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(where || {})) {
    if (k.includes("_") && v && typeof v === "object" && !Array.isArray(v)) {
      Object.assign(plano, v);
    } else {
      plano[k] = v;
    }
  }
  return plano;
}

/* ── Exportar db con la misma forma que @/lib/db ──────────── */
const dbBase = Object.fromEntries(
  Object.keys(MODELOS).map((m) => [m.charAt(0).toLowerCase() + m.slice(1), crearModelo(m)])
);

/** SQL crudo (equivalente a prisma.$executeRawUnsafe): lo usa la
 *  poda del índice de episodios recientes. Devuelve filas afectadas. */
export function executeRawUnsafe(sql: string): number {
  try {
    const info = sqlDB.query(sql).run();
    return info.changes;
  } catch (e) {
    console.log(`[db] raw: ${e instanceof Error ? e.message : e}`);
    return 0;
  }
}

export const db = {
  ...dbBase,
  $executeRawUnsafe: executeRawUnsafe,
} as unknown as {
  $executeRawUnsafe: (sql: string) => number;
  anime: ReturnType<typeof crearModelo>;
  animeFuente: ReturnType<typeof crearModelo>;
  episodioReciente: ReturnType<typeof crearModelo>;
  fuenteViva: ReturnType<typeof crearModelo>;
  servidorStats: ReturnType<typeof crearModelo>;
  canalTelegram: ReturnType<typeof crearModelo>;
  postTelegram: ReturnType<typeof crearModelo>;
  doblajeEstado: ReturnType<typeof crearModelo>;
  avisoLatino: ReturnType<typeof crearModelo>;
  servidorElo: ReturnType<typeof crearModelo>;
  cacheEntrada: ReturnType<typeof crearModelo>;
};

console.log("[db] adaptador SQLite listo");
