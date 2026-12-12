// ─────────────────────────────────────────────────────────────
// INDEXADOR «catalogo» · Scrapers/catálogo del registro maestro
// ------------------------------------------------------------
// Envuelve buscarUnificado()/catalogo() de registro.ts (NO
// reescribe scrapers): la búsqueda clásica por título en las
// fuentes anime hispanas + el calentamiento del catálogo.
// ─────────────────────────────────────────────────────────────

import { IndexadorBase } from "./types";

export class IndexadorCatalogo extends IndexadorBase {
  constructor() {
    super({
      id: "catalogo",
      nombre: "Catálogo de fuentes anime",
      descripcion:
        "Búsqueda por título en los scrapers hispanos activos (registro.ts) y calentamiento del catálogo unificado.",
      tipo: "catalogo",
    });
  }

  async buscar(q: string, opts?: Record<string, unknown>): Promise<{ resultados: unknown[] }> {
    const consulta = (q || "").trim();
    if (consulta.length < 2) return { resultados: [] };
    const ultra = opts?.ultra === true;
    const r = await this.protegido(async () => {
      const { buscarUnificado } = await import("../registro");
      const respuesta = await buscarUnificado(consulta, ultra);
      return { resultados: respuesta.data?.resultados ?? [] };
    });
    return r ?? { resultados: [] };
  }

  async actualizar(): Promise<void> {
    const r = await this.protegido(async () => {
      const { catalogo } = await import("../registro");
      await catalogo({});
      return true;
    });
    void r;
  }
}
