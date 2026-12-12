// ─────────────────────────────────────────────────────────────
// INDEXADOR «enlaces» · LA CARRERA (resolución de enlaces)
// ------------------------------------------------------------
// Envuelve resolverConCarrera() de carrera.ts: la puerta única
// que hace competir TODOS los servidores y solo corona ganadores
// VERIFICADOS (sondeo Range + magic bytes desde v1.1.0).
// ─────────────────────────────────────────────────────────────

import { IndexadorBase } from "./types";

export class IndexadorEnlaces extends IndexadorBase {
  constructor() {
    super({
      id: "enlaces",
      nombre: "Resolución de enlaces (la carrera)",
      descripcion:
        "resolverConCarrera(): todos los servidores compiten; gana el primero cuyo vídeo responde a la verificación real.",
      tipo: "enlaces",
    });
  }

  /** q = slug del anime. opts: { ep, idioma }. */
  async buscar(q: string, opts?: Record<string, unknown>): Promise<{ resultados: unknown[] }> {
    const slug = (q || "").trim();
    const ep = Math.max(1, parseInt(String(opts?.ep ?? "1"), 10) || 1);
    if (!slug) return { resultados: [] };
    const idioma = opts?.idioma === "sub" ? "sub" : "latino";
    const r = await this.protegido(async () => {
      const { resolverConCarrera } = await import("../carrera");
      const carrera = await resolverConCarrera(slug, ep, idioma);
      const lista = [
        ...(carrera.ganador ? [carrera.ganador] : []),
        ...(carrera.respaldos ?? []),
      ];
      return { resultados: lista };
    });
    return r ?? { resultados: [] };
  }
}
