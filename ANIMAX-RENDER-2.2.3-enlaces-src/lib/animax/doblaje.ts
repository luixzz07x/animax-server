// ─────────────────────────────────────────────────────────────
// ANIMAX · Estado del doblaje latino (PUENTE de compatibilidad).
// Desde la fase "doblaje dinámico" la frontera real vive en
// SQLite (tabla DoblajeEstado) y se actualiza sola con el feed
// latino y las reproducciones confirmadas — ver doblaje-estado.ts.
// Este módulo mantiene la API síncrona que ya usaban las fichas y
// el badge por episodio, ahora respaldada por el mapa dinámico.
// ─────────────────────────────────────────────────────────────

import {
  episodioLatinoSync,
  limiteLatinoSync,
} from "./doblaje-estado";

/** ¿Este episodio de este anime está doblado al latino? (por título,
 *  lectura 0 ms del mapa dinámico en memoria) */
export function episodioLatino(titulo: string, episodio: number): boolean {
  return episodioLatinoSync(titulo, episodio);
}

/** Límite conocido de doblaje (para mostrar "latino hasta el N" en la ficha). */
export function limiteDoblaje(titulo: string): number | undefined {
  return limiteLatinoSync(titulo);
}

/** Versión ASÍNCRONA garantizada: espera la hidratación de la tabla
 *  DoblajeEstado (útil en rutas API donde unos ms no molestan). */
export async function limiteDoblajeAsync(titulo: string): Promise<number | undefined> {
  const { limiteLatino } = await import("./doblaje-estado");
  return limiteLatino(titulo);
}

/** Mide en vivo hasta qué episodio hay servidores latinos (muestreo
 *  binario). Herramienta de mantenimiento / cron: el resultado se
 *  registra en DoblajeEstado mediante registrarEpLatino("medido"). */
export async function medirFrontera(slug: string, maxEp: number): Promise<number> {
  const { servidoresUnificados } = await import("./registro");
  let lo = 1;
  let hi = maxEp;
  const tieneLatino = async (ep: number): Promise<boolean> => {
    const r = await servidoresUnificados(slug, ep);
    return (r.data?.servidores ?? []).some((s) => s.idioma === "latino");
  };
  if (!(await tieneLatino(1))) return 0;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (await tieneLatino(mid)) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}
