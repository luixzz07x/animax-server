// ANIMAX 2.1 · SUITE PLAYBACK: episodios + idiomas + reproducibilidad
// (métricas 3-6 del pliego; separadas del descubrimiento de títulos)
import { detalleUnificado, servidoresUnificados } from "../lib/animax/registro";
import { verificarFuente } from "../lib/animax/verificacion";
import type { AnimeCard, AnimeDetalle, ServidorVideo } from "../lib/animax/types";

interface Caso {
  slug: string; temporada: number; ep: number; idioma: "latino" | "sub";
  esperado: { minEps: number; servidorTop?: string };
  categoria: string;
}

const CASOS: Caso[] = [
  { slug: "ded:rentagirlfriend", temporada: 1, ep: 1, idioma: "latino", esperado: { minEps: 1 }, categoria: "latino-T1" },
  { slug: "ded:rentagirlfriend", temporada: 2, ep: 1, idioma: "latino", esperado: { minEps: 1 }, categoria: "latino-T2" },
  { slug: "ded:sousou no frieren", temporada: 1, ep: 1, idioma: "sub", esperado: { minEps: 1 }, categoria: "sub-T1" },
  { slug: "ded:sousou no frieren#t2", temporada: 2, ep: 1, idioma: "sub", esperado: { minEps: 1 }, categoria: "sub-T2" },
  { slug: "ded:naruto", temporada: 1, ep: 1, idioma: "sub", esperado: { minEps: 1 }, categoria: "clasico" },
  { slug: "ded:naruto", temporada: 1, ep: 1, idioma: "latino", esperado: { minEps: 1 }, categoria: "latino-clasico" },
  { slug: "ded:dragon ball", temporada: 1, ep: 1, idioma: "latino", esperado: { minEps: 1 }, categoria: "latino-clasico" },
];

console.log("═══ ANIMAX 2.1 · SUITE PLAYBACK (medida real) ═══\n");
const fila: { caso: string; detalleOk: boolean; eps: number; idiomaOk: boolean; servidores: number; verificados: number; reproducible: boolean; ms: number }[] = [];

for (const c of CASOS) {
  const t0 = Date.now();
  // A. detalle del anime (episodios de SU temporada)
  let detalle: AnimeDetalle | null = null;
  try { detalle = (await detalleUnificado(c.slug)).data ?? null; } catch { detalle = null; }
  const eps = detalle?.episodios?.length ?? 0;
  const detalleOk = eps >= c.esperado.minEps && (detalle !== null);

  // B. idioma declarado vs pedido (¿lo etiqueta sin tenerlo?)
  const idiomaOk = detalle ? detalle.idioma === c.idioma || detalle.idioma === "dual" : false;

  // C. servidores del episodio concreto + verificación real
  let servidores: ServidorVideo[] = [];
  try {
    const r = await servidoresUnificados(c.slug, c.ep, { garantizarLatino: c.idioma === "latino", refrescar: true });
    servidores = r.data?.servidores ?? [];
  } catch { servidores = []; }
  let verificados = 0;
  let reproducible = false;
  // verificamos hasta 3 servidores top (tiempo de suite finito)
  for (const s of servidores.slice(0, 3)) {
    if (!s.url) continue;
    try {
      const v = await verificarFuente(s.url);
      if (v.ok && v.magicOk) { verificados++; reproducible = true; }
    } catch { /* conteo de fallo */ }
  }
  const ms = Date.now() - t0;
  fila.push({ caso: `${c.slug} T${c.temporada}E${c.ep} ${c.idioma}`, detalleOk, eps, idiomaOk, servidores: servidores.length, verificados, reproducible, ms });
  console.log(`${detalleOk ? "✓" : "✗"} ${c.categoria.padEnd(16)} ${c.slug.slice(0, 30).padEnd(30)} eps=${String(eps).padEnd(3)} idioma=${idiomaOk ? "OK" : "✗"} srv=${servidores.length} verif=${verificados} replay=${reproducible ? "SÍ" : "no"} ${ms}ms`);
}

const n = fila.length;
const epsOk = fila.filter((f) => f.detalleOk).length;
const idiomaOk = fila.filter((f) => f.idiomaOk).length;
const rep = fila.filter((f) => f.reproducible).length;
console.log(`\n── MÉTRICAS PLAYBACK ──────
Episodios localizados (detalle+eps):  ${epsOk}/${n} (${((epsOk / n) * 100).toFixed(1)}%)
Idiomas coherentes:                   ${idiomaOk}/${n} (${((idiomaOk / n) * 100).toFixed(1)}%)
Casos con enlace reproducible:        ${rep}/${n} (${((rep / n) * 100).toFixed(1)}%)
── (la verificación es magic-bytes real; «no» = fuente caída en el
    momento de la medición, no afirmación de calidad)`);
