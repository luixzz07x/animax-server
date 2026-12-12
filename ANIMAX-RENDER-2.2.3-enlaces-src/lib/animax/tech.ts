// ─────────────────────────────────────────────────────────────
// ANIMAX 1.1.0 · ENDPOINTS TÉCNICOS (payloads compartidos)
// ------------------------------------------------------------
// Los payloads de /api/v1/tech/{estado,fuentes,errores,estadisticas}
// viven AQUÍ para que las dos capas (rutas Next.js y servidor
// Bun :3040) sirvan EXACTAMENTE lo mismo.
//
// PROTECCIÓN: si la variable de entorno ANIMAX_TECH_TOKEN está
// definida, exige ?token=… o el header X-Animax-Token con el
// mismo valor. Si NO está definida, los endpoints quedan ABIERTOS
// (desarrollo/uso interno — documentado en API.md).
// ─────────────────────────────────────────────────────────────

import { estadoIndexadores, IDS_INDEXADORES } from "./indexadores/registro";
import { topPorFiabilidad, totalDominios, persistenciaOk } from "./memoria-fuentes";
import { instantanea } from "./estadisticas";
import { cacheVerTamano } from "./verificacion";

export const VERSION_MOTOR = "2.0.2"; // v2.0.2: alineado con index.ts (antes 1.1.0, desincronizado)

/* ── Autorización por token ────────────────────────────────── */

/** ¿La petición pasa la protección por token? (abierta si no hay
 *  token configurado). `tokenParam` = ?token=…, `tokenHeader` =
 *  header X-Animax-Token. */
export function techAutorizado(tokenParam: string | null, tokenHeader: string | null): boolean {
  const esperado = process.env.ANIMAX_TECH_TOKEN;
  if (!esperado) return true; // sin token configurado: abierto
  return tokenParam === esperado || tokenHeader === esperado;
}

/** Respuesta 401 estándar (misma forma en ambas capas). */
export function techNoAutorizado(): { ok: false; error: string } {
  return { ok: false, error: "token técnico requerido (ANIMAX_TECH_TOKEN)" };
}

/* ── Payloads ──────────────────────────────────────────────── */

const ARRANQUE = Date.now();

/** GET /api/v1/tech/estado — foto del motor. */
export function payloadEstado(): Record<string, unknown> {
  return {
    ok: true,
    data: {
      version: VERSION_MOTOR,
      uptimeS: Math.round((Date.now() - ARRANQUE) / 1000),
      iniciadoEn: new Date(ARRANQUE).toISOString(),
      indexadoresModulares: true,
      indexadores: estadoIndexadores().map((ix) => ({
        id: ix.id,
        tipo: ix.tipo,
        habilitado: ix.habilitado,
        activo: ix.activo,
        circuito: ix.circuito,
        exitos: ix.exitos,
        fallos: ix.fallos,
        msPromedio: ix.msPromedio,
        ultimaEjecucion: ix.ultimaEjecucion,
      })),
      memoria: process.memoryUsage(),
      caches: {
        verificaciones: cacheVerTamano(),
      },
      cacheGeneral: null, // se rellena por responderEstado() (async)
    },
  };
}

/** Versión ASÍNCRONA completa de /tech/estado (con tamaños de caché). */
export async function responderEstado(): Promise<Record<string, unknown>> {
  const base = payloadEstado() as {
    ok: boolean;
    data: {
      cacheGeneral: unknown;
      [k: string]: unknown;
    };
  };
  try {
    const { estadisticas } = await import("./cache");
    base.data.cacheGeneral = estadisticas();
  } catch {
    base.data.cacheGeneral = null;
  }
  return base;
}

/** GET /api/v1/tech/fuentes — top de fiabilidad + total. */
export function payloadFuentes(n = 20): Record<string, unknown> {
  return {
    ok: true,
    data: {
      totalRegistradas: totalDominios(),
      persistenciaDisco: persistenciaOk(),
      top: topPorFiabilidad(n),
    },
  };
}

/** GET /api/v1/tech/errores — últimos errores por indexador. */
export function payloadErrores(): Record<string, unknown> {
  return {
    ok: true,
    data: {
      indexadores: estadoIndexadores()
        .filter((ix) => ix.erroresRecientes.length > 0)
        .map((ix) => ({
          id: ix.id,
          circuito: ix.circuito,
          fallos: ix.fallos,
          erroresRecientes: ix.erroresRecientes,
        })),
    },
  };
}

/** GET /api/v1/tech/estadisticas — contadores del motor. */
export function payloadEstadisticas(): Record<string, unknown> {
  return {
    ok: true,
    data: instantanea(),
  };
}

/** Lista de ids para el manifiesto (ligera: sin instanciar nada). */
export function idsIndexadores(): string[] {
  return [...IDS_INDEXADORES];
}
