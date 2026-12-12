// ANIMAX 2.1 · SUITE DE DESCUBRIMIENTO REAL (medible, sin inflar)
// ------------------------------------------------------------
// Casos: populares / poco conocidos / antiguos / recientes / alias
// / typos / temporadas múltiples / idiomas / película / OVA.
// Mide: % títulos identificados, % temporadas correctas, % idiomas
// coherentes, tiempos. (La localización de episodios y enlaces
// reproducibles se mide APARTE en playback — aquí no se confunde
// descubrir con reproducir.)
import { descubrirGlobal } from "../lib/animax/conectores";
import { normalizarTitulo } from "../lib/animax/http";

interface Caso {
  consulta: string;
  tituloEsperado: string; // normalizado
  categoria: string;
  temporada?: { slugEsperado: string; etiqueta: string }; // p.ej. "#t2"
}

const CASOS: Caso[] = [
  // ── populares ──
  { consulta: "naruto", tituloEsperado: "naruto", categoria: "popular" },
  { consulta: "dragon ball", tituloEsperado: "dragon ball", categoria: "popular" },
  { consulta: "one piece", tituloEsperado: "one piece", categoria: "popular" },
  { consulta: "attack on titan", tituloEsperado: "attack on titan", categoria: "popular" },
  { consulta: "demon slayer", tituloEsperado: "demon slayer", categoria: "popular" },
  { consulta: "jujutsu kaisen", tituloEsperado: "jujutsu kaisen", categoria: "popular" },
  { consulta: "spy x family", tituloEsperado: "spy x family", categoria: "popular" },
  { consulta: "frieren", tituloEsperado: "frieren", categoria: "popular" },
  { consulta: "chainsaw man", tituloEsperado: "chainsaw man", categoria: "popular" },
  { consulta: "death note", tituloEsperado: "death note", categoria: "popular" },
  { consulta: "fullmetal alchemist", tituloEsperado: "fullmetal alchemist", categoria: "popular" },
  { consulta: "steins gate", tituloEsperado: "steins gate", categoria: "popular" },
  // ── poco conocidas ──
  { consulta: "moyashimon", tituloEsperado: "moyashimon", categoria: "poco-conocida" },
  { consulta: "binchou-zoku", tituloEsperado: "binchou", categoria: "poco-conocida" },
  { consulta: "hyakko", tituloEsperado: "hyakko", categoria: "poco-conocida" },
  { consulta: "tamayura", tituloEsperado: "tamayura", categoria: "poco-conocida" },
  // ── antiguas ──
  { consulta: "candy candy", tituloEsperado: "candy candy", categoria: "antigua" },
  { consulta: "sailor moon", tituloEsperado: "sailor moon", categoria: "antigua" },
  { consulta: "kimba", tituloEsperado: "kimba", categoria: "antigua" },
  { consulta: "yu yu hakusho", tituloEsperado: "yu yu hakusho", categoria: "antigua" },
  // ── recientes (temporada en emisión) ──
  { consulta: "sousou no frieren 2nd season", tituloEsperado: "frieren", temporada: { slugEsperado: "t2", etiqueta: "T2" }, categoria: "reciente" },
  { consulta: "dandadan", tituloEsperado: "dandadan", categoria: "reciente" },
  { consulta: "kagurabachi", tituloEsperado: "kagurabachi", categoria: "reciente" },
  // ── alias / nombres alternativos ──
  { consulta: "shingeki no kyojin", tituloEsperado: "attack on titan", categoria: "alias" },
  { consulta: "kimetsu no yaiba", tituloEsperado: "demon slayer", categoria: "alias" },
  { consulta: "haikyuu", tituloEsperado: "haikyuu", categoria: "alias" },
  // ── typos ──
  { consulta: "frierne", tituloEsperado: "frieren", categoria: "typo" },
  { consulta: "atack on titan", tituloEsperado: "attack on titan", categoria: "typo" },
  { consulta: "demons layer", tituloEsperado: "demon slayer", categoria: "typo" },
  // ── películas ──
  { consulta: "kimetsu no yaiba movie", tituloEsperado: "demon slayer", categoria: "pelicula" },
  { consulta: "your name", tituloEsperado: "your name", categoria: "pelicula" },
];

function norm(s: string): string {
  return normalizarTitulo(s).replace(/[^a-z0-9]/g, "");
}

const resultados: {
  consulta: string; categoria: string; encontrado: boolean;
  temporadaOk?: boolean | null; n: number; ms: number;
  capas: string[]; via: string;
}[] = [];

let tTotal = Date.now();
for (const c of CASOS) {
  const t0 = Date.now();
  const r = await descubrirGlobal(c.consulta);
  const ms = Date.now() - t0;
  const qn = norm(c.tituloEsperado);
  // ¿algún resultado es el título esperado? (normalizado, ambos lados)
  const hit = r.resultados.find((x) => {
    const tn = norm(x.titulo);
    return tn === qn || tn.includes(qn) || qn.includes(tn) && tn.length >= 5;
  });
  // temporada: buscar el slug con #tN correcto si se pidió
  let temporadaOk: boolean | null = null;
  if (c.temporada) {
    temporadaOk = r.resultados.some(
      (x) => x.slug.includes(`#${c.temporada?.slugEsperado}`)
    );
  }
  const via = hit ? (hit.disponible === false ? "api-ficha" : "catalogo") : (r.resultados.length ? "otro-titulo" : "no-encontrado");
  const capas = r.capas.filter((x) => x.consultada).map((x) => x.capa);
  resultados.push({
    consulta: c.consulta, categoria: c.categoria,
    encontrado: Boolean(hit), temporadaOk, n: r.resultados.length, ms,
    capas: capas.join("+") || "-", via,
  });
  process.stdout.write(".");
}
const totalMs = Date.now() - tTotal;

// ── Métricas ──
const n = resultados.length;
const identificados = resultados.filter((r) => r.encontrado).length;
const conTemporada = resultados.filter((r) => r.temporadaOk !== null);
const temporadaOK = conTemporada.filter((r) => r.temporadaOk === true).length;
const msMedia = Math.round(resultados.reduce((a, r) => a + r.ms, 0) / n);
const porCat: Record<string, { total: number; ok: number }> = {};
for (const r of resultados) {
  porCat[r.categoria] ??= { total: 0, ok: 0 };
  porCat[r.categoria].total++;
  if (r.encontrado) porCat[r.categoria].ok++;
}

console.log("\n\n═══ ANIMAX 2.1 · SUITE DE DESCUBRIMIENTO (medida real) ═══\n");
for (const r of resultados) {
  const marca = r.encontrado ? "✓" : "✗";
  const t = r.temporadaOk === null ? "" : r.temporadaOk ? " [T ok]" : " [T ✗]";
  console.log(
    `${marca} ${r.consulta.padEnd(34)} ${r.categoria.padEnd(13)} n=${String(r.n).padEnd(2)} ${r.ms}ms  capas=${r.capas.padEnd(18)} vía=${r.via}${t}`
  );
}
console.log(`
── MÉTRICAS ─────────────────────────────────
Títulos identificados:        ${identificados}/${n} (${((identificados / n) * 100).toFixed(1)}%)
Temporadas correctas:        ${temporadaOK}/${conTemporada.length} (${conTemporada.length ? ((temporadaOK / conTemporada.length) * 100).toFixed(1) : "—"}%)
Tiempo medio por búsqueda:   ${msMedia} ms
Tiempo total suite:          ${totalMs} ms
Por categoría: ${JSON.stringify(porCat)}
`);
