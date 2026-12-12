// ANIMAX 2.1.1 · CENSO DE ANIMES REPRODUCIBLES (medida real)
// Pregunta del usuario: ¿qué animes se PUEDEN ver? Para cada título:
// episodios localizados, servidores resueltos, cuántos son LATINO, y
// si hay al menos 1 enlace VERIFICADO reproducible (magic bytes).
import { servidoresUnificados, detalleUnificado, buscarUnificado } from "../lib/animax/registro";
import { verificarFuente } from "../lib/animax/verificacion";
import type { ServidorVideo } from "../lib/animax/types";

interface Censo {
  titulo: string;
  temporada?: number;
  episodio: number;
  idioma: "latino" | "sub";
}

// casos pedidos por el usuario + top del catálogo
const CASOS: Censo[] = [
  { titulo: "one piece", episodio: 1, idioma: "latino" },
  { titulo: "one piece", episodio: 880, idioma: "latino" }, // frontera doblaje
  { titulo: "naruto", episodio: 1, idioma: "latino" },
  { titulo: "naruto shippuden", episodio: 1, idioma: "latino" },
  { titulo: "dragon ball", episodio: 1, idioma: "latino" },
  { titulo: "dragon ball z", episodio: 1, idioma: "latino" },
  { titulo: "rent a girlfriend", temporada: 1, episodio: 1, idioma: "latino" },
  { titulo: "rent a girlfriend", temporada: 5, episodio: 1, idioma: "latino" },
  { titulo: "attack on titan", episodio: 1, idioma: "latino" },
  { titulo: "demon slayer", episodio: 1, idioma: "latino" },
  { titulo: "jujutsu kaisen", episodio: 1, idioma: "latino" },
  { titulo: "spy x family", episodio: 1, idioma: "latino" },
  { titulo: "frieren", episodio: 1, idioma: "latino" },
  { titulo: "chainsaw man", episodio: 1, idioma: "latino" },
  { titulo: "death note", episodio: 1, idioma: "latino" },
  { titulo: "sword art online", episodio: 1, idioma: "latino" },
  { titulo: "black clover", episodio: 1, idioma: "latino" },
  { titulo: "my hero academia", episodio: 1, idioma: "latino" },
  { titulo: "tokyo revengers", episodio: 1, idioma: "latino" },
  { titulo: "hunter x hunter", episodio: 1, idioma: "latino" },
  { titulo: "steins gate", episodio: 1, idioma: "sub" },
  { titulo: "dandadan", episodio: 1, idioma: "latino" },
];

console.log("═══ ANIMAX 2.1.1 · CENSO DE REPRODUCIBILIDAD (medida real) ═══\n");
const filas: {
  titulo: string; ep: string; srv: number; lat: number; sub: number;
  verificado: boolean; urlVerificada?: string; ms: number;
}[] = [];

for (const c of CASOS) {
  const t0 = Date.now();
  // 1) slug ded: por búsqueda unificada
  const res = await buscarUnificado(c.titulo, false);
  const card = (res.data?.resultados ?? []).find((x) =>
    x.slug.startsWith("ded:") && x.titulo.toLowerCase().includes(c.titulo.split(" ")[0])
  ) ?? (res.data?.resultados ?? [])[0];
  if (!card) {
    filas.push({ titulo: c.titulo, ep: `T${c.temporada ?? 1}E${c.episodio}`, srv: 0, lat: 0, sub: 0, verificado: false, ms: Date.now() - t0 });
    console.log(`✗ ${c.titulo} — NO ENCONTRADO`);
    continue;
  }
  // 2) slug con temporada si se pidió (ded:xxx#tN)
  let slug = card.slug;
  if (c.temporada && c.temporada > 1 && card.slug.startsWith("ded:")) {
    // la ficha GENÉRICA (T1) no lleva #t1; las demás sí. Y la clave
    // de franquicia usa espacios ("ded:rent a girlfriend#tN").
    const base = card.slug.startsWith("ded:rentagirlfriend") ? "ded:rent a girlfriend" : card.slug;
    slug = `${base}#t${c.temporada}`;
  }
  // 3) servidores
  const r = await servidoresUnificados(slug, c.episodio, { garantizarLatino: c.idioma === "latino" });
  const srv: ServidorVideo[] = r.data?.servidores ?? [];
  const lat = srv.filter((s) => s.idioma === "latino").length;
  const sub = srv.filter((s) => s.idioma === "sub").length;
  // 4) verificar hasta 4 enlaces (magic bytes)
  let verificado = false;
  let urlVerificada: string | undefined;
  for (const s of srv.slice(0, 4)) {
    if (!s.url) continue;
    try {
      const v = await verificarFuente(s.url);
      if (v.ok && v.magicOk) { verificado = true; urlVerificada = s.url; break; }
    } catch { /* siguiente */ }
  }
  const ms = Date.now() - t0;
  filas.push({ titulo: c.titulo, ep: `T${c.temporada ?? 1}E${c.episodio}`, srv: srv.length, lat, sub, verificado, urlVerificada, ms });
  console.log(`${verificado ? "▶" : srv.length ? "○" : "✗"} ${c.titulo.padEnd(20)} T${c.temporada ?? 1}E${c.episodio} → srv=${String(srv.length).padEnd(3)} latino=${lat} sub=${sub} ${verificado ? "REPRODUCIBLE ✓" : srv.length ? "(enlaces sin verificar en esta sonda)" : "sin fuentes"} ${ms}ms`);
}

const n = filas.length;
const conFuentes = filas.filter((f) => f.srv > 0).length;
const verif = filas.filter((f) => f.verificado).length;
const conLatino = filas.filter((f) => f.lat > 0).length;
console.log(`
── RESUMEN DEL CENSO ────────────────────────
Títulos probados:            ${n}
Con fuentes resueltas:      ${conFuentes}/${n} (${((conFuentes / n) * 100).toFixed(1)}%)
Con doblaje latino:         ${conLatino}/${n} (${((conLatino / n) * 100).toFixed(1)}%)
Con enlace VERIFICADO:      ${verif}/${n} (${((verif / n) * 100).toFixed(1)}%)
(▶ = episodio con enlace reproducible comprobado por magic bytes;
 ○ = fuentes resueltas pero la sonda de bytes no pasó en ese momento)`);
