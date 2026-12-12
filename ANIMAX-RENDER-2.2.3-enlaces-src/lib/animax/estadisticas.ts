// ─────────────────────────────────────────────────────────────
// ANIMAX 1.1.0 · ESTADÍSTICAS DEL MOTOR (contadores en RAM)
// ------------------------------------------------------------
// Contadores ligeros para los endpoints técnicos
// (/api/v1/tech/estadisticas y /api/v1/tech/estado):
//   · búsquedas y resoluciones atendidas (+ ms acumulados)
//   · verificaciones de fuentes: enlaces VERIFICADOS vs MUERTOS
//     (la métrica estrella de la fase "no inventar enlaces")
// Todo vive en RAM (se reinicia con el proceso): es una foto del
// momento, no un histórico persistente — documentado en API.md.
// ─────────────────────────────────────────────────────────────

interface Contadores {
  busquedas: number;
  busquedasMs: number;
  resoluciones: number;
  resolucionesMs: number;
  verificaciones: number;
  verificacionesMs: number;
  /** Links cuyo sondeo HTTP devolvió vídeo REAL (magic bytes ok). */
  enlacesVerificados: number;
  /** Links cuyo sondeo falló (muerto, JSON de error, HTML, timeout). */
  enlacesMuertos: number;
  /** Respuestas 429 servidas por el rate limit. */
  limitadas: number;
}

const INICIO = Date.now();
const contadores: Contadores = {
  busquedas: 0,
  busquedasMs: 0,
  resoluciones: 0,
  resolucionesMs: 0,
  verificaciones: 0,
  verificacionesMs: 0,
  enlacesVerificados: 0,
  enlacesMuertos: 0,
  limitadas: 0,
};

/** Una búsqueda atendida (endpoint /buscar, cualquiera de sus modos). */
export function incrBusqueda(ms: number): void {
  contadores.busquedas += 1;
  contadores.busquedasMs += Math.max(0, Math.round(ms)) || 0;
}

/** Una resolución de "la carrera" atendida. */
export function incrResolucion(ms: number): void {
  contadores.resoluciones += 1;
  contadores.resolucionesMs += Math.max(0, Math.round(ms)) || 0;
}

/** Un sondeo de fuente realizado (éxito o fallo). */
export function incrVerificacion(ok: boolean, ms: number): void {
  contadores.verificaciones += 1;
  contadores.verificacionesMs += Math.max(0, Math.round(ms)) || 0;
  if (ok) contadores.enlacesVerificados += 1;
  else contadores.enlacesMuertos += 1;
}

/** Una petición rechazada por el rate limit. */
export function incrLimitada(): void {
  contadores.limitadas += 1;
}

export interface InstantaneaEstadisticas extends Contadores {
  /** Segundos desde el arranque del proceso. */
  uptimeS: number;
  iniciadoEn: string;
  /** ms promedio por búsqueda (0 si ninguna). */
  msPorBusqueda: number;
  /** ms promedio por resolución (0 si ninguna). */
  msPorResolucion: number;
  /** ms promedio por verificación de fuente (0 si ninguna). */
  msPorVerificacion: number;
  /** Tasa de enlaces realmente verificables entre los sondeados. */
  tasaVerificados: number;
  memoria: {
    rss: number;
    heapUsed: number;
    heapTotal: number;
    external: number;
  };
}

/** Foto actual de los contadores (nunca lanza). */
export function instantanea(): InstantaneaEstadisticas {
  const m = (() => {
    try {
      const mu = process.memoryUsage();
      return {
        rss: mu.rss,
        heapUsed: mu.heapUsed,
        heapTotal: mu.heapTotal,
        external: mu.external,
      };
    } catch {
      return { rss: 0, heapUsed: 0, heapTotal: 0, external: 0 };
    }
  })();
  const div = (a: number, b: number): number => (b > 0 ? Math.round(a / b) : 0);
  return {
    ...contadores,
    uptimeS: Math.round((Date.now() - INICIO) / 1000),
    iniciadoEn: new Date(INICIO).toISOString(),
    msPorBusqueda: div(contadores.busquedasMs, contadores.busquedas),
    msPorResolucion: div(contadores.resolucionesMs, contadores.resoluciones),
    msPorVerificacion: div(contadores.verificacionesMs, contadores.verificaciones),
    tasaVerificados:
      contadores.verificaciones > 0
        ? Math.round((contadores.enlacesVerificados / contadores.verificaciones) * 100) / 100
        : 0,
    memoria: m,
  };
}

/** Reinicio de contadores — SOLO para pruebas automatizadas. */
export function _reiniciarParaPruebas(): void {
  contadores.busquedas = 0;
  contadores.busquedasMs = 0;
  contadores.resoluciones = 0;
  contadores.resolucionesMs = 0;
  contadores.verificaciones = 0;
  contadores.verificacionesMs = 0;
  contadores.enlacesVerificados = 0;
  contadores.enlacesMuertos = 0;
  contadores.limitadas = 0;
}
