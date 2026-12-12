// ─────────────────────────────────────────────────────────────
// INDEXADOR «alternativas» · ENJAMBRE (búsqueda en toda la red)
// ------------------------------------------------------------
// Envuelve desplegarEnjambre() de enjambre.ts: el despliegue
// masivo de 88.000 indexadores virtuales que busca servidores
// ALTERNATIVOS para un episodio concreto cuando las fuentes
// habituales no lo tienen. PESADO (presupuesto 40 s): solo se
// consulta on-demand, nunca en la federada por defecto.
// ─────────────────────────────────────────────────────────────

import { IndexadorBase } from "./types";

export class IndexadorAlternativas extends IndexadorBase {
  constructor() {
    super({
      id: "alternativas",
      nombre: "Enjambre de alternativas",
      descripcion:
        "desplegarEnjambre(): incursión en TODA la red para encontrar servidores alternativos de un episodio concreto.",
      tipo: "alternativas",
    });
  }

  /** q = título del anime. opts: { ep, idioma, temporada }. */
  async buscar(q: string, opts?: Record<string, unknown>): Promise<{ resultados: unknown[] }> {
    const titulo = (q || "").trim();
    const ep = Math.max(1, parseInt(String(opts?.ep ?? "1"), 10) || 1);
    if (!titulo) return { resultados: [] };
    const idioma = opts?.idioma === "sub" ? "sub" : "latino";
    const temporadaRaw = parseInt(String(opts?.temporada ?? "0"), 10);
    const temporada = temporadaRaw > 1 ? temporadaRaw : undefined;
    const r = await this.protegido(async () => {
      const { desplegarEnjambre } = await import("../enjambre");
      const resultado = await desplegarEnjambre(titulo, ep, idioma, temporada, { presupuestoMs: 30_000 });
      return { resultados: resultado.servidores ?? [] };
    });
    return r ?? { resultados: [] };
  }
}
