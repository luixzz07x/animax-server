// ─────────────────────────────────────────────────────────────
// ANIMAX · Reanimación en caliente de fuentes en espera.
//
// Las fuentes con flag "reanimar: true" en fuentes.json están
// inactivas porque su dominio bloquea IPs de datacenter
// (Cloudflare agresivo: las 4 fuentes de Seekee). El
// health-check (salud.ts) las sondea cada ciclo y, en cuanto
// una responde con contenido real, llama a activarFuente(id):
// desde ese momento entra a la búsqueda paralela SIN tocar
// fuentes.json ni reiniciar nada.
//
// Módulo a propósito mínimo y SIN dependencias: lo importan
// registro.ts (para consultar) y salud.ts (para activar) sin
// crear dependencias circulares.
// ─────────────────────────────────────────────────────────────

/** Ids de fuentes reanimadas en caliente esta sesión. */
const activadas = new Set<string>();
/** Marca de la última vez que se sondearon (evita sondeos en ráfaga). */
let ultimoSondeo = 0;

export function activarFuente(id: string): void {
  if (activadas.has(id)) return;
  activadas.add(id);
  console.log(`[animax-reanimada] ${id} vuelve a estar accesible → activada en caliente`);
}

export function fuenteActivada(id: string): boolean {
  return activadas.has(id);
}

export function fuentesReanimadas(): string[] {
  return [...activadas];
}

/** ¿Pasaron al menos N segundos desde el último sondeo? (throttle) */
export function tocaSondear(minSeg: number): boolean {
  const ahora = Date.now();
  if (ahora - ultimoSondeo < minSeg * 1000) return false;
  ultimoSondeo = ahora;
  return true;
}
