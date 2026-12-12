// ─────────────────────────────────────────────────────────────
// INDEXADOR «subtitulos» · Doblaje / idiomas / frontera latino
// ------------------------------------------------------------
// Envuelve doblaje.ts + doblaje-estado.ts: hasta qué episodio
// hay doblaje latino conocido (frontera medida en SQLite), si un
// episodio concreto está doblado, y el sondeo de fronteras.
// ─────────────────────────────────────────────────────────────

import { IndexadorBase } from "./types";

export class IndexadorSubtitulos extends IndexadorBase {
  constructor() {
    super({
      id: "subtitulos",
      nombre: "Doblaje e idiomas",
      descripcion:
        "Frontera de doblaje latino por título (doblaje-estado.ts): hasta qué capítulo hay latino y si un ep concreto lo está.",
      tipo: "subtitulos",
    });
  }

  async buscar(q: string, opts?: Record<string, unknown>): Promise<{ resultados: unknown[] }> {
    const titulo = (q || "").trim();
    if (!titulo) return { resultados: [] };
    const ep = parseInt(String(opts?.ep ?? "0"), 10) || 0;
    const r = await this.protegido(async () => {
      const { limiteDoblajeAsync, episodioLatino } = await import("../doblaje");
      const { episodioLatinoDinamico } = await import("../doblaje-estado");
      const latinoHasta = await limiteDoblajeAsync(titulo);
      const episodioLatinoOk = ep > 0 ? await episodioLatinoDinamico(titulo, ep) : episodioLatino(titulo, 1);
      return {
        resultados: [
          {
            titulo,
            latinoHasta: latinoHasta ?? null,
            episodio1Latino: episodioLatino(titulo, 1),
            ...(ep > 0 ? { episodioLatino: episodioLatinoOk } : {}),
          },
        ],
      };
    });
    return r ?? { resultados: [] };
  }

  /** Sondeo periódico de fronteras de doblaje (máx 2 por ciclo). */
  async actualizar(): Promise<void> {
    const r = await this.protegido(async () => {
      const { sondearFronteras } = await import("../doblaje-estado");
      await sondearFronteras(2);
      return true;
    });
    void r;
  }
}
