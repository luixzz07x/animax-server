// ─────────────────────────────────────────────────────────────
// ANIMAX 1.1.0 · ACTUALIZADOR AUTOMÁTICO (solo servidor-render)
// ------------------------------------------------------------
// Ciclo de 10 minutos:
//   1. actualizar() de los indexadores que lo soportan (timeout
//      30 s por indexador, en serie amable con 0.1 CPU).
//   2. purga de enlaces muertos antiguos de la memoria de
//      fuentes (>24 h sin éxito y con fallos).
//   NUNCA tira el proceso: try/catch total + log por ciclo.
//
// Se arranca SOLO en servidor-render/index.ts al boot (guard
// ANIMAX_STANDALONE === "1"). En Next.js NO se arranca: las
// rutas serverless no persisten intervalos entre invocaciones y
// el dev server levanta cada route en su propio worker (jobs
// duplicados por worker). Documentado en API.md.
// ─────────────────────────────────────────────────────────────

import { obtenerIndexadores } from "./indexadores/registro";
import { purgarMuertos, escribirAhora } from "./memoria-fuentes";

const INTERVALO_MS = 10 * 60 * 1000;
const TOPE_POR_INDEXADOR_MS = 30_000;

let iniciado = false;

function dormir(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Una pasada del ciclo (exportada para poder probarla/padearla). */
export async function actualizarUnaVez(): Promise<void> {
  /* 1) indexadores con actualizar() habilitado */
  for (const ix of obtenerIndexadores()) {
    if (!ix.habilitado || typeof ix.actualizar !== "function") continue;
    try {
      await Promise.race([ix.actualizar(), dormir(TOPE_POR_INDEXADOR_MS)]);
    } catch (e) {
      console.log(
        `[actualizador] ${ix.id} falló al actualizar:`,
        e instanceof Error ? e.message : e
      );
    }
  }
  /* 2) purga de enlaces muertos antiguos de la memoria */
  try {
    const purgados = purgarMuertos();
    if (purgados > 0) {
      console.log(`[actualizador] memoria de fuentes: ${purgados} dominios muertos purgados`);
      escribirAhora();
    }
  } catch (e) {
    console.log("[actualizador] purga falló:", e instanceof Error ? e.message : e);
  }
}

/** Arranca el intervalo (idempotente). SOLO proceso standalone. */
export function iniciarActualizador(): void {
  if (iniciado) return;
  if (process.env.ANIMAX_STANDALONE !== "1") {
    // Next.js serverless/dev: los intervalos no sobreviven entre
    // invocaciones y se duplicarían por worker — no se arranca.
    return;
  }
  iniciado = true;
  console.log("[actualizador] ciclo automático cada 10 min activo");
  setTimeout(() => {
    void ciclo();
  }, 30_000).unref?.();
  const t = setInterval(() => {
    void ciclo();
  }, INTERVALO_MS);
  t.unref?.();
}

async function ciclo(): Promise<void> {
  const inicio = Date.now();
  try {
    await actualizarUnaVez();
    console.log(`[actualizador] ciclo OK en ${Date.now() - inicio} ms`);
  } catch (e) {
    // nunca tira el proceso
    console.log(
      "[actualizador] ciclo con error (controlado):",
      e instanceof Error ? e.message : e
    );
  }
}
