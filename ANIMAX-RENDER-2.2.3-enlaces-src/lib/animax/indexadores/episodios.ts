// ─────────────────────────────────────────────────────────────
// INDEXADOR «episodios» · Detalle y numeración de episodios
// ------------------------------------------------------------
// Envuelve detalleUnificado() de registro.ts: dado un slug (o un
// título que se resuelve por búsqueda), devuelve la lista de
// episodios de la ficha — el índice de CAPÍTULOS de la
// arquitectura de indexadores del dueño.
// ─────────────────────────────────────────────────────────────

import { IndexadorBase } from "./types";

export class IndexadorEpisodios extends IndexadorBase {
  constructor() {
    super({
      id: "episodios",
      nombre: "Índice de episodios",
      descripcion:
        "Numeración de capítulos de una ficha (detalleUnificado): traduce «quiero el ep 5» a la página correcta.",
      tipo: "episodios",
    });
  }

  async buscar(q: string, opts?: Record<string, unknown>): Promise<{ resultados: unknown[] }> {
    // q puede ser ya un slug (ded:…, anilist:…) o un título libre.
    const entrada = String(q || opts?.slug || "").trim();
    if (!entrada) return { resultados: [] };
    const r = await this.protegido(async () => {
      const { detalleUnificado, buscarUnificado } = await import("../registro");
      let slug = entrada;
      if (!/^(ded:|anilist:|[a-z0-9-]+~)/i.test(entrada)) {
        // título libre → resolver al primer slug de la búsqueda
        const b = await buscarUnificado(entrada);
        const primero = b.data?.resultados?.[0];
        if (!primero?.slug) return { resultados: [] };
        slug = primero.slug;
      }
      const detalle = await detalleUnificado(slug);
      return { resultados: detalle.data?.episodios ?? [] };
    });
    return r ?? { resultados: [] };
  }
}
