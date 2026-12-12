// ─────────────────────────────────────────────────────────────
// INDEXADOR «multimedia» · Detección de mp4/m3u8/mpd/embeds
// ------------------------------------------------------------
// Envuelve extraerDirecto()/esPlaceholder() de extractores.ts +
// la VERIFICACIÓN REAL de verificacion.ts: recibe la URL de un
// embed o link directo y devuelve el vídeo EXTRAÍDO y COMPROBADO
// (magic bytes) — nunca un enlace sin probar.
// ─────────────────────────────────────────────────────────────

import { IndexadorBase } from "./types";

export class IndexadorMultimedia extends IndexadorBase {
  constructor() {
    super({
      id: "multimedia",
      nombre: "Detector de multimedia",
      descripcion:
        "Extrae el link directo de un embed (mp4/m3u8/mpd) y lo VERIFICA con sondeo Range + magic bytes antes de reportarlo.",
      tipo: "multimedia",
    });
  }

  /** q = URL del embed o del link directo. opts.ref = referer. */
  async buscar(q: string, opts?: Record<string, unknown>): Promise<{ resultados: unknown[] }> {
    const url = String(q || "").trim();
    if (!/^https?:\/\//i.test(url)) return { resultados: [] };
    const ref = typeof opts?.ref === "string" ? (opts.ref as string) : undefined;
    const r = await this.protegido(async () => {
      const { extraerDirecto, esPlaceholder } = await import("../extractores");
      const directo = await extraerDirecto(url);
      if (!directo || esPlaceholder(directo.url)) return { resultados: [] };
      const { verificarFuente } = await import("../verificacion");
      const verif = await verificarFuente(directo.url, directo.referer ?? ref);
      return {
        resultados: [
          {
            url: directo.url,
            tipo: directo.tipo,
            referer: directo.referer ?? ref ?? null,
            verificado: verif.ok,
            formato: verif.formato,
            tamanoTotal: verif.tamanoTotal,
            estadoHttp: verif.estadoHttp,
            ms: verif.ms,
          },
        ],
      };
    });
    return r ?? { resultados: [] };
  }
}
