// ─────────────────────────────────────────────────────────────
// INDEXADOR «web» · Buscador WEB genérico (DuckDuckGo HTML)
// ------------------------------------------------------------
// Envuelve el fallback de búsqueda web que ya usaban
// /api/v1/navegador/buscar (Next) y servidor-render/index.ts:
// el HTML clásico de html.duckduckgo.com parseado a resultados
// {titulo, url, dominio, resumen}. No reescribe nada: mismo
// endpoint, mismo parser (duplicado aquí para que viva en el
// motor compartido y no dentro de una route).
// ─────────────────────────────────────────────────────────────

import { IndexadorBase } from "./types";

export interface ResultadoWeb {
  titulo: string;
  url: string;
  dominio: string;
  resumen: string;
}

function limpiar(s: string): string {
  return String(s || "")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;|&#039;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Parser del HTML clásico de DuckDuckGo (mismo que la route). */
export function parsearDuckDuckGo(html: string): ResultadoWeb[] {
  const salida: ResultadoWeb[] = [];
  const bloques = html.split('class="result__body"').slice(1);
  for (const bloque of bloques) {
    const mLink = bloque.match(/class="result__a"[^>]*href="([^"]+)"/);
    if (!mLink) continue;
    let url = mLink[1];
    const mUddg = url.match(/[?&]uddg=([^&]+)/);
    if (mUddg) {
      try {
        url = decodeURIComponent(mUddg[1]);
      } catch {
        /* tal cual */
      }
    }
    if (url.startsWith("//")) url = "https:" + url;
    if (!/^https?:\/\//i.test(url)) continue;
    let dominio = "";
    try {
      dominio = new URL(url).hostname.replace(/^www\./, "");
    } catch {
      continue;
    }
    const mTitulo = bloque.match(/class="result__a"[^>]*>([\s\S]*?)<\/a>/);
    const mResumen = bloque.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/);
    salida.push({
      titulo: limpiar(mTitulo ? mTitulo[1] : dominio).slice(0, 140) || dominio,
      url,
      dominio,
      resumen: limpiar(mResumen ? mResumen[1] : "").slice(0, 240),
    });
    if (salida.length >= 12) break;
  }
  return salida;
}

export class IndexadorWeb extends IndexadorBase {
  constructor() {
    super({
      id: "web",
      nombre: "Buscador Web (DuckDuckGo)",
      descripcion:
        "Resultados orgánicos de la web abierta vía html.duckduckgo.com — respaldo cuando la red anime no tiene nada.",
      tipo: "web",
    });
  }

  async buscar(q: string, _opts?: Record<string, unknown>): Promise<{ resultados: unknown[] }> {
    const consulta = (q || "").trim().slice(0, 120);
    if (!consulta) return { resultados: [] };
    const r = await this.protegido(async () => {
      const { obtenerHttp } = await import("../http");
      const html = await obtenerHttp("https://html.duckduckgo.com/html/?q=" + encodeURIComponent(consulta), {
        timeoutMs: 10_000,
        reintentos: 0,
        headers: { Accept: "text/html,application/xhtml+xml", "Accept-Language": "es-419,es;q=0.9,en;q=0.6" },
      });
      if (!html) return { resultados: [] as ResultadoWeb[] };
      return { resultados: parsearDuckDuckGo(html) };
    });
    return r ?? { resultados: [] };
  }
}
