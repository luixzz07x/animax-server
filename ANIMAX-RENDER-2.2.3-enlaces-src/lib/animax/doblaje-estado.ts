// ─────────────────────────────────────────────────────────────
// ANIMAX · FRONTERA DE DOBLAJE LATINO DINÁMICA (idea 28)
// Reemplaza el diccionario estático DOBLAJE_LATINO: la frontera
// ("latino hasta el episodio N") vive en SQLite (DoblajeEstado) y
// se actualiza SOLA desde 3 fuentes:
//   1. SEED       · carga inicial desde el diccionario medido a mano
//   2. FEED       · una fuente latina publica un capítulo nuevo en
//                   "últimos episodios" → la frontera sube al instante
//   3. CONFIRMADO · un usuario reproduce un cap latino > frontera →
//                   sube (aprendizaje por reproducción real)
// Y se verifica con sondeo binario (medirFrontera) en el cron.
//
// LECTURAS: mapa EN MEMORIA (0 ms, síncrono) hidratado de la DB una
// vez por proceso + escritura diferida a la DB (fire-and-forget).
// Así los llamadores síncronos existentes no se rompen.
// AVISOS (idea 31): si un anime suscrito en AvisoLatino estrena
// doblaje, se marca notificado y la app muestra la alerta.
// ─────────────────────────────────────────────────────────────

import { db } from "@/lib/db";
import { normalizarTitulo, numeroTemporada, sinMarcadorTemporada } from "./http";
import { slugDeduplicado } from "./dedupe";

/** Diccionario semilla (medido en vivo en LatAnime 2026-11-18).
 *  Es solo el PUNTO DE PARTIDA: de aquí en adelante la frontera
 *  crece sola con el feed y las reproducciones confirmadas. */
export const SEMILLA_LATINO: Record<string, number> = {
  // v12 · T1+T2 (pack latanime 24) + T3 (pelisflix latino, 12) = 36.
  // T4/T5 se cazan en vivo (Buscador Total) y la frontera sube sola
  // con cada reproducción confirmada.
  "rent a girlfriend": 36,
  "kanojo okarishimasu": 36,
  // v6 · fronteras por TEMPORADA (claves con marca explícita "#tN",
  // la misma que genera slugDeduplicado para fichas de temporada):
  // el pack latino de latanime trae T1+T2 (24 eps) — la T1 dobla hasta
  // el 12 y la ficha de la T2 (12 eps, todos doblados) hasta el 24.
  // v12 · la T3 doblada vive en pelisflix (temporada 3 completa).
  "rent a girlfriend#t1": 12,
  "rent a girlfriend#t2": 24,
  "rent a girlfriend#t3": 12,
  "kanojo okarishimasu#t1": 12,
  "kanojo okarishimasu#t2": 24,
  "kanojo okarishimasu#t3": 12,
  "one piece": 891,
  "naruto": 220,
  "naruto shippuden": 500,
  "boruto naruto next generations": 293,
  "boruto": 293,
  "dragon ball": 153,
  "dragon ball super": 131,
  "dragon ball daima": 20,
  "attack on titan": 25,
  "shingeki no kyojin": 25,
  "demon slayer": 26,
  "kimetsu no yaiba": 26,
  "jujutsu kaisen": 24,
  "death note": 37,
  "fullmetal alchemist": 51,
  "fullmetal alchemist brotherhood": 64,
  "yugioh": 236,
  "yu gi oh": 236,
  "tokyo ghoul": 12,
  "black clover": 174,
  "fairy tail": 72,
  "overlord": 13,
  "one punch man": 24,
  "evangelion": 26,
  "neon genesis evangelion": 26,
  "pokemon": 276,
  "slam dunk": 101,
  "hamtaro": 45,
  "beyblade": 51,
  "medabots": 52,
  "chainsaw man": 12,
  "spy x family": 25,
  "blue lock": 24,
  "seven deadly sins": 24,
  "nanatsu no taizai": 24,
  "mashle": 12,
  "bocchi the rock": 12,
  "gurren lagann": 27,
  "tengen toppa gurren lagann": 27,
  "kill la kill": 25,
  "cowboy bebop": 26,
  "trigun": 25,
  "baki": 26,
  "kengan ashura": 24,
  "record of ragnarok": 12,
  "shuumatsu no valkyrie": 12,
  "one piece film red": 1,
  "one piece film gold": 1,
  "one piece stampede": 1,
  "one piece film z": 1,
  "one piece 3d2y": 1,
  "one piece adventure of nebulandia": 1,
  "one piece heart of gold": 1,
  "the last naruto the movie": 1,
  "dragon ball super broly": 1,
  "dragon ball z": 291,
  "bleach": 366,
  "saint seiya": 114,
  "caballeros del zodiaco": 114,
  "los caballeros del zodiaco": 114,
};

/* ── Mapa en memoria: slug → { ep, titulo, origen } ── */

interface Fila {
  ep: number;
  titulo: string;
  origen: string;
}

let memoria: Map<string, Fila> | null = null;
let cargaEnVuelo: Promise<void> | null = null;
let sembrada = false;

/** Título normalizado → slug deduplicado estándar (v5: consciente de
 *  temporadas — la frontera de doblaje es por ficha/temporada).
 *  v6 · CLAVES CON MARCA EXPLÍCITA: las semillas pueden traer la marca
 *  pegada ("rent a girlfriend#t2") — slugDeduplicado NO la entiende
 *  cruda (dejaría la base pegada: "…girlfriendt2#t2"), así que se
 *  separa, se normaliza la base y se vuelve a pegar. */
function slugDe(titulo: string): string {
  const m = titulo.match(/^(.*?)\s*#t(\d{1,2})\s*$/i);
  if (m) {
    const base = normalizarTitulo(sinMarcadorTemporada(m[1]) || m[1]);
    const t = parseInt(m[2], 10);
    if (base && t > 0) return `ded:${base}#t${t}`;
  }
  return slugDeduplicado(titulo);
}

/** Carga la tabla completa a memoria (una vez por proceso) y siembra
 *  el diccionario estático en la DB (solo filas que faltan). */
async function asegurarCarga(): Promise<void> {
  if (memoria) return;
  if (!cargaEnVuelo) {
    cargaEnVuelo = (async () => {
      const mapa = new Map<string, Fila>();
      try {
        const filas = (await db.doblajeEstado.findMany()) as unknown as {
          slug: string; titulo: string; ultimoEp: number; origen: string;
        }[];
        for (const f of filas)
          mapa.set(f.slug, { ep: f.ultimoEp, titulo: f.titulo, origen: f.origen });
      } catch {
        /* DB caída: se sigue con la semilla en RAM */
      }
      // SEMILLA: títulos del diccionario que aún no existen en la DB
      if (!sembrada) {
        sembrada = true;
        const pendientes = Object.entries(SEMILLA_LATINO)
          .filter(([t]) => !mapa.has(slugDe(t)))
          .map(([t, ep]) => ({
            slug: slugDe(t),
            titulo: t,
            ultimoEp: ep,
            origen: "seed",
          }));
        if (pendientes.length > 0) {
          // Semilla a la DB, fila por fila (createMany falla en Bun/Prisma
          // con un error vacío). Cada create lleva 1 reintento por si el
          // cron del arranque tiene la DB bloqueada. Los fallos se
          // ignoran: la RAM ya tiene la semilla y el próximo arranque
          // reintenta las filas que falten.
          void (async () => {
            for (const p of pendientes) {
              try {
                await db.doblajeEstado.create({ data: p });
              } catch {
                await new Promise((r) => setTimeout(r, 400));
                await db.doblajeEstado.create({ data: p }).catch(() => undefined);
              }
            }
          })();
          for (const p of pendientes)
            mapa.set(p.slug, { ep: p.ultimoEp, titulo: p.titulo, origen: "seed" });
        }
      }
      memoria = mapa;
    })();
  }
  await cargaEnVuelo;
}

/** Lectura SÍNCRONA (0 ms): frontera por título. Si la memoria aún no
 *  cargó, usa la semilla estática (nunca bloquea ni lanza).
 *  v6 · CLAVE UNIFICADA: la lectura usa la MISMA clave que la escritura
 *  (slugDe → slugDeduplicado, consciente de "#tN"). Antes leía
 *  `ded:{titulo}` SIN temporada mientras la escritura guardaba CON
 *  temporada: las fronteras por temporada jamás se veían. */
export function limiteLatinoSync(titulo: string): number | undefined {
  if (memoria) {
    const f = memoria.get(slugDe(titulo));
    if (f && f.ep > 0) return f.ep;
    return undefined;
  }
  // sin DB todavía: semilla estática (genérica + variante por temporada)
  const base = normalizarTitulo(sinMarcadorTemporada(titulo) || titulo);
  const t = numeroTemporada(titulo);
  const semilla =
    t > 0 && base ? SEMILLA_LATINO[`${base}#t${t}`] ?? SEMILLA_LATINO[base] : SEMILLA_LATINO[base];
  return semilla != null && semilla > 0 ? semilla : undefined;
}

/** ¿Está doblado este episodio? (síncrono, mapa en memoria) */
export function episodioLatinoSync(titulo: string, episodio: number): boolean {
  const lim = limiteLatinoSync(titulo);
  return lim != null && episodio <= lim;
}

/** Lectura ASÍNCRONA garantizada (espera la hidratación de la DB). */
export async function limiteLatino(titulo: string): Promise<number | undefined> {
  await asegurarCarga().catch(() => undefined);
  return limiteLatinoSync(titulo);
}

export async function episodioLatinoDinamico(
  titulo: string,
  episodio: number
): Promise<boolean> {
  await asegurarCarga().catch(() => undefined);
  return episodioLatinoSync(titulo, episodio);
}

/* ── Escrituras (aprendizaje automático) ── */

/** Sube la frontera de doblaje de un anime. NUNCA baja una frontera
 *  existente y NUNCA lanza (todas las llamadas son fire-and-forget).
 *  Si el anime tenía un "Avisarme en Latino" pendiente → notifica.
 *  Devuelve true si la frontera CRECIÓ con esta llamada. */
export async function registrarEpLatino(
  titulo: string,
  episodio: number,
  origen: "feed" | "confirmado" | "medido"
): Promise<boolean> {
  if (!titulo || !Number.isFinite(episodio) || episodio < 1) return false;
  const slug = slugDe(titulo);
  await asegurarCarga().catch(() => undefined);
  const m = memoria;
  const previa = m?.get(slug)?.ep ?? 0;
  if (episodio <= previa) return false;
  try {
    await db.doblajeEstado.upsert({
      where: { slug },
      create: { slug, titulo, ultimoEp: episodio, origen },
      update: { ultimoEp: episodio, origen, titulo },
    });
    if (m) m.set(slug, { ep: episodio, titulo, origen });
  } catch {
    return false;
  }
  // AVISO LATINO (idea 31): si había suscripción pendiente → notificada
  if (previa === 0 || episodio > previa) {
    void db.avisoLatino
      .updateMany({
        where: { slug, notificado: false },
        data: { notificado: true, notificadoEn: new Date() },
      })
      .catch(() => undefined);
  }
  return true;
}

/* ── Sondeo de fronteras (cron) ── */

/* ── FIX DOBLAJE ON-DEMAND (2026-12) ──────────────────────────
 * "Hay animes doblados pero la app solo muestra sub": la frontera
 * de doblaje solo existía si (a) el diccionario semilla la traía,
 * (b) el feed latino la había publicado o (c) un usuario ya
 * reprodujo un episodio latino. Un anime doblado que caía fuera
 * de esos 3 caminos quedaba SIEMPRE en sub aunque la red tuviera
 * el doblaje (fuentes latinas nuevas de la red mega incluidas).
 *
 * Este sondeo se dispara EN BACKGROUND al abrir una ficha sin
 * ninguna señal de doblaje: pide los servidores del episodio 1 a
 * TODAS las fuentes vivas (la red incluida) y si aparece UN
 * servidor latino, la frontera sube a 1 ("medido") y se invalida
 * el caché del detalle → la siguiente visita/f5 ya muestra LATINO.
 * Se auto-limita: máximo 1 sonda en vuelo y 1 sonda por slug cada
 * 30 min (un Set con timestamp). */

const sondeosEnVuelo = new Set<string>();
const ultimoSondeoOndemand = new Map<string, number>();
const TTL_ONDEMAND = 30 * 60 * 1000;

export async function sondearDoblajeOnDemand(
  slug: string,
  titulo: string
): Promise<boolean> {
  if (!slug || !titulo) return false;
  if (sondeosEnVuelo.has(slug)) return false;
  const previo = ultimoSondeoOndemand.get(slug) ?? 0;
  if (Date.now() - previo < TTL_ONDEMAND) return false;
  ultimoSondeoOndemand.set(slug, Date.now());
  sondeosEnVuelo.add(slug);
  try {
    // ¿ya hay frontera? nada que sondear
    const actual = limiteLatinoSync(titulo);
    if (actual != null && actual > 0) return false;
    const { servidoresUnificados } = await import("./registro");
    const r = await servidoresUnificados(slug, 1);
    const latinos = (r.data?.servidores ?? []).filter((s) => s.idioma === "latino");
    if (latinos.length > 0) {
      const crecio = await registrarEpLatino(titulo, 1, "medido");
      if (crecio) {
        console.log(
          `[animax-doblaje] "${titulo}" tiene doblaje (sondeo on-demand: ${latinos.length} servidor(es) latinos en ep 1)`
        );
        // Invalida el caché de detalle para que el próximo hit ya
        // vea los episodios marcados como latino.
        const { invalidar } = await import("./cache");
        invalidar("detalle-v4", slug);
        return true;
      }
    }
    return false;
  } catch {
    return false;
  } finally {
    sondeosEnVuelo.delete(slug);
  }
}

/** Verifica con sondeo binario las fronteras de hasta `max` animes por
 *  ciclo (los más desactualizados primero) y detecta títulos NUEVOS con
 *  doblaje que el feed haya revelado. NUNCA lanza. */
export async function sondearFronteras(max = 2): Promise<{ revisados: number; crecidos: string[] }> {
  const crecidos: string[] = [];
  let revisados = 0;
  try {
    await asegurarCarga();
    if (!memoria || memoria.size === 0) return { revisados, crecidos };
    // Import dinámico: evita el ciclo estático con registro.ts
    const { servidoresUnificados } = await import("./registro");

    // Candidatos: filas "seed" (nunca re-medidas) con frontera alta —
    // re-medir 2 por ciclo mantiene la tabla al día en ~30 min sin
    // gastar requests.
    const candidatos = [...memoria.entries()]
      .filter(([, f]) => f.ep > 0)
      .sort((a, b) => {
        const oa = a[1].origen === "seed" ? 0 : 1;
        const ob = b[1].origen === "seed" ? 0 : 1;
        return oa - ob || b[1].ep - a[1].ep;
      })
      .slice(0, 60);

    for (const [slug, fila] of candidatos) {
      if (revisados >= max) break;
      try {
        const det = await servidoresUnificados(slug, fila.ep + 1);
        revisados++;
        const latinos = (det.data?.servidores ?? []).filter((s) => s.idioma === "latino");
        if (latinos.length > 0) {
          const crecio = await registrarEpLatino(fila.titulo, fila.ep + 1, "medido");
          if (crecio) crecidos.push(fila.titulo);
        }
      } catch {
        /* fuente caída: se reintenta en el próximo ciclo */
      }
    }
  } catch {
    /* failover silencioso */
  }
  return { revisados, crecidos };
}

/* ── AVISOS "Avisarme en Latino" (idea 31) ── */

export async function crearAviso(info: {
  slug: string;
  titulo: string;
  portada?: string;
}): Promise<{ yaExiste: boolean }> {
  const existente = await db.avisoLatino.findUnique({ where: { slug: info.slug } });
  if (existente) {
    // Reactivar por si ya estaba vista y el usuario quiere re-suscribir
    await db.avisoLatino.update({
      where: { slug: info.slug },
      data: { visto: false },
    });
    return { yaExiste: true };
  }
  // Si YA está doblado, el aviso nace directamente notificado
  const frontera = await limiteLatino(info.titulo);
  const doblado = frontera != null && frontera > 0;
  await db.avisoLatino.create({
    data: {
      slug: info.slug,
      titulo: info.titulo,
      portada: info.portada ?? null,
      notificado: doblado,
      notificadoEn: doblado ? new Date() : null,
    },
  });
  return { yaExiste: false };
}

export async function quitarAviso(slug: string): Promise<void> {
  await db.avisoLatino.deleteMany({ where: { slug } });
}

/** Lista de avisos: `pendientes` = con alerta SIN ver por el usuario. */
export async function listarAvisos(): Promise<{
  pendientes: { slug: string; titulo: string; portada: string | null }[];
  total: number;
}> {
  const [pendientes, todas] = await Promise.all([
    (async () =>
      ((await db.avisoLatino.findMany({
        where: { notificado: true, visto: false },
        orderBy: { notificadoEn: "desc" },
        take: 20,
      })) as unknown as { slug: string; titulo: string; portada: string | null }[]))(),
    db.avisoLatino.count(),
  ]);
  return { pendientes, total: todas };
}

/** Estado del aviso para una ficha (¿el usuario ya suscribió este anime?) */
export async function avisoDe(slug: string): Promise<{
  suscrito: boolean;
  notificado: boolean;
  frontera: number | undefined;
}> {
  const [aviso, frontera] = await Promise.all([
    db.avisoLatino.findUnique({ where: { slug } }),
    (async () => (await db.doblajeEstado.findUnique({ where: { slug } })) as unknown as { ultimoEp: number } | null)(),
  ]);
  return {
    suscrito: Boolean(aviso),
    notificado: Boolean(aviso?.notificado),
    frontera: frontera?.ultimoEp ?? undefined,
  };
}

export async function marcarAvisoVisto(slug: string): Promise<void> {
  await db.avisoLatino.updateMany({ where: { slug }, data: { visto: true } });
}

/** Estadísticas para /api/v1/salud (panel de diagnóstico). */
export async function estadisticasDoblaje(): Promise<{
  titulos: number;
  episodiosLatinoTotales: number;
  avisos: number;
  avisosPendientes: number;
}> {
  const [titulos, avisos, pendientes] = await Promise.all([
    db.doblajeEstado.count(),
    db.avisoLatino.count(),
    db.avisoLatino.count({ where: { notificado: true, visto: false } }),
  ]);
  // _sum no existe en el adaptador SQLite: suma en RAM (≤ filas del
  // diccionario, tabla pequeña — un puñado de KB)
  const filas = (await db.doblajeEstado.findMany()) as unknown as { ultimoEp: number | null }[];
  const suma = filas.reduce((acc, f) => acc + (f.ultimoEp ?? 0), 0);
  return {
    titulos,
    episodiosLatinoTotales: suma,
    avisos,
    avisosPendientes: pendientes,
  };
}
