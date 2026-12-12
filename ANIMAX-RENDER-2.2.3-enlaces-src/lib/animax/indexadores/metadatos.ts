// ─────────────────────────────────────────────────────────────
// INDEXADOR «metadatos» · Sinopsis / portadas / temporadas
// ------------------------------------------------------------
// Envuelve enriquecedor.ts (AniList + traducción): ficha oficial
// con portada XL, sinopsis, géneros traducidos y saga completa
// de temporadas. Es el índice de METADATOS del plan del dueño.
// ─────────────────────────────────────────────────────────────

import { IndexadorBase } from "./types";

export class IndexadorMetadatos extends IndexadorBase {
  constructor() {
    super({
      id: "metadatos",
      nombre: "Metadatos AniList",
      descripcion:
        "Ficha oficial del medio (enriquecedor.ts): sinopsis, portada XL, temporadas de la saga y puntuación.",
      tipo: "metadatos",
    });
  }

  async buscar(q: string, _opts?: Record<string, unknown>): Promise<{ resultados: unknown[] }> {
    const consulta = (q || "").trim();
    if (consulta.length < 2) return { resultados: [] };
    const r = await this.protegido(async () => {
      const { buscarEnAniList } = await import("../enriquecedor");
      const respuesta = await buscarEnAniList(consulta);
      return { resultados: ("medios" in respuesta ? ((respuesta as { medios?: unknown[] }).medios ?? []) : []) as unknown[] };
    });
    return r ?? { resultados: [] };
  }

  async actualizar(): Promise<void> {
    // Sin mantenimiento programado propio: AniList es una API
    // estable que se consulta on-demand. Existir lo mantiene la
    // arquitectura uniforme (todos los indexadores exponen estado).
    this.ultimaEjecucion = Date.now();
  }
}
