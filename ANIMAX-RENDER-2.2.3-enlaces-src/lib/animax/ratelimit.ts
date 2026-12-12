// ─────────────────────────────────────────────────────────────
// ANIMAX 1.1.0 · RATE LIMIT (token bucket por IP, en RAM)
// ------------------------------------------------------------
// 60 peticiones/minuto por IP para los endpoints delicados
// (/api/v1/buscar y /api/v1/carrera/resolver). Al superar el
// bucket se responde 429 con { ok:false, error:"demasiadas
// solicitudes, espera un momento" }.
//
// · Token bucket: capacidad 60, recarga 1 token/s (60/min).
//   Permite ráfagas de 60 instantáneas y luego 1/s sostenidos.
// · Reloj INYECTABLE (para pruebas deterministas sin esperar).
// · Memoria acotada: máx 5.000 IPs (la más vieja se expulsa).
// ─────────────────────────────────────────────────────────────

export const MSJ_RATE_LIMIT = "demasiadas solicitudes, espera un momento";
const MAX_IPS = 5000;

type Cuento = { tokens: number; ultima: number };

export function crearLimitador(
  op: { capacidad?: number; recargaMs?: number; reloj?: () => number } = {}
): { permitir(ip: string): boolean; tokensDe(ip: string): number } {
  const capacidad = Math.max(1, op.capacidad ?? 60);
  const recargaMs = Math.max(1, op.recargaMs ?? 1000); // 1 token/s
  const reloj = op.reloj ?? Date.now;
  const cubos = new Map<string, Cuento>();

  function cuboDe(ip: string): Cuento {
    let c = cubos.get(ip);
    if (!c) {
      c = { tokens: capacidad, ultima: reloj() };
      cubos.set(ip, c);
      if (cubos.size > MAX_IPS) {
        const primera = cubos.keys().next().value;
        if (primera) cubos.delete(primera);
      }
    }
    return c;
  }

  function recargar(c: Cuento): void {
    const ahora = reloj();
    const transcurrido = ahora - c.ultima;
    if (transcurrido > 0) {
      c.tokens = Math.min(capacidad, c.tokens + Math.floor(transcurrido / recargaMs));
      c.ultima = ahora;
    }
  }

  return {
    permitir(ip: string): boolean {
      const c = cuboDe(ip);
      recargar(c);
      if (c.tokens >= 1) {
        c.tokens -= 1;
        return true;
      }
      return false;
    },
    tokensDe(ip: string): number {
      const c = cubos.get(ip);
      if (!c) return capacidad;
      recargar(c);
      return c.tokens;
    },
  };
}

/** Instancia por defecto del motor: 60 req/min por IP. */
export const limitadorPorIp = crearLimitador();

/** IP de una Request (x-forwarded-for en Render/proxy, sino "local"). */
export function ipDeCabeceras(hs: Headers): string {
  const xff = hs.get("x-forwarded-for");
  if (xff) {
    const primera = xff.split(",")[0].trim();
    if (primera) return primera;
  }
  return hs.get("x-real-ip")?.trim() || "local";
}
