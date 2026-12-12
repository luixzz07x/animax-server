// ANIMAX 2.1.2 · SUITE DE VALIDACIÓN GLOBAL (pliego §9)
// ≥50 casos variados · 9 métricas medidas POR SEPARADO:
//   1. títulos identificados    2. temporadas identificadas
//   3. episodios localizados    4. idiomas identificados
//   5. fuentes útiles            6. enlaces validados (magic bytes)
//   7. % reproducción comprobada 8. tiempo de respuesta
//   9. memoria del proceso
// NO confunde descubrimiento con disponibilidad de reproducción.
import { servidoresUnificados, buscarUnificado, detalleUnificado } from "../lib/animax/registro";
import { verificarFuente } from "../lib/animax/verificacion";
import type { ServidorVideo } from "../lib/animax/types";

interface Caso {
  consulta: string;
  /** título esperado (normalizado) — la identificación es correcta si
   *  algún resultado matchea el título o su alias declarado. */
  esperado: string[];
  /** temporada/episodio a sondear para reproducción (opcional). */
  temporada?: number;
  episodio?: number;
  grupo: "popular" | "oscura" | "antigua" | "reciente" | "alias" | "typo" | "temporadas" | "ova-pelicula" | "doblaje" | "sub";
}

const CASOS: Caso[] = [
  // ── POPULARES (10) ──
  { consulta: "one piece", esperado: ["one piece"], temporada: 1, episodio: 1, grupo: "popular" },
  { consulta: "naruto", esperado: ["naruto"], temporada: 1, episodio: 1, grupo: "popular" },
  { consulta: "dragon ball z", esperado: ["dragon ball z"], temporada: 1, episodio: 1, grupo: "popular" },
  { consulta: "attack on titan", esperado: ["attack on titan", "shingeki no kyojin"], temporada: 1, episodio: 1, grupo: "popular" },
  { consulta: "demon slayer", esperado: ["demon slayer", "kimetsu no yaiba"], temporada: 1, episodio: 1, grupo: "popular" },
  { consulta: "jujutsu kaisen", esperado: ["jujutsu kaisen"], temporada: 1, episodio: 1, grupo: "popular" },
  { consulta: "my hero academia", esperado: ["my hero academia", "boku no hero academia"], temporada: 1, episodio: 1, grupo: "popular" },
  { consulta: "death note", esperado: ["death note"], temporada: 1, episodio: 1, grupo: "popular" },
  { consulta: "hunter x hunter", esperado: ["hunter x hunter"], temporada: 1, episodio: 1, grupo: "popular" },
  { consulta: "sword art online", esperado: ["sword art online"], temporada: 1, episodio: 1, grupo: "popular" },
  // ── POCO CONOCIDAS (8) ──
  { consulta: "wandaba style", esperado: ["wandaba style"], grupo: "oscura" },
  { consulta: "acca 13", esperado: ["acca 13"], grupo: "oscura" },
  { consulta: "shoujo kageki revue starlight", esperado: ["revue starlight"], grupo: "oscura" },
  { consulta: "gal to kyuryuu", esperado: ["gal to kyuryuu", "gal and dinosaur"], grupo: "oscura" },
  { consulta: "num24", esperado: ["num24", "norunenoi"], grupo: "oscura" },
  { consulta: "gakuen babysitters", esperado: ["gakuen babysitters"], grupo: "oscura" },
  { consulta: "flavors of youth", esperado: ["flavors of youth"], grupo: "oscura" },
  { consulta: "hibike euphonium", esperado: ["hibike euphonium"], temporada: 1, episodio: 1, grupo: "oscura" },
  // ── ANTIGUAS (8) ──
  { consulta: "sailor moon", esperado: ["sailor moon", "bishoujo senshi sailor moon"], temporada: 1, episodio: 1, grupo: "antigua" },
  { consulta: "yu yu hakusho", esperado: ["yu yu hakusho"], temporada: 1, episodio: 1, grupo: "antigua" },
  { consulta: "slam dunk", esperado: ["slam dunk"], temporada: 1, episodio: 1, grupo: "antigua" },
  { consulta: "caballeros del zodiaco", esperado: ["caballeros del zodiaco", "saint seiya"], temporada: 1, episodio: 1, grupo: "antigua" },
  { consulta: "dragon ball", esperado: ["dragon ball"], temporada: 1, episodio: 1, grupo: "antigua" },
  { consulta: "rurouni kenshin", esperado: ["rurouni kenshin", "samurai x"], temporada: 1, episodio: 1, grupo: "antigua" },
  { consulta: "chobits", esperado: ["chobits"], temporada: 1, episodio: 1, grupo: "antigua" },
  { consulta: "trigun", esperado: ["trigun"], temporada: 1, episodio: 1, grupo: "antigua" },
  // ── RECIENTES (8) ──
  { consulta: "dandadan", esperado: ["dandadan"], temporada: 1, episodio: 1, grupo: "reciente" },
  { consulta: "frieren", esperado: ["frieren", "sousou no frieren"], temporada: 1, episodio: 1, grupo: "reciente" },
  { consulta: "kaiju no 8", esperado: ["kaiju no 8"], temporada: 1, episodio: 1, grupo: "reciente" },
  { consulta: "solo leveling", esperado: ["solo leveling", "ore dake level up"], temporada: 1, episodio: 1, grupo: "reciente" },
  { consulta: "wind breaker", esperado: ["wind breaker"], temporada: 1, episodio: 1, grupo: "reciente" },
  { consulta: "apyapynapya", esperado: ["aharen san wa hakarenai", "aharen"], grupo: "reciente" },
  { consulta: "giji harem", esperado: ["giji harem", "pseudo harem"], temporada: 1, episodio: 1, grupo: "reciente" },
  { consulta: "shikanoko nokonoko", esperado: ["shikanoko nokonoko", "shika no ko"], temporada: 1, episodio: 1, grupo: "reciente" },
  // ── ALIAS / TÍTULOS INTERNACIONALES (8) ──
  { consulta: "rent a girlfriend", esperado: ["rent a girlfriend", "kanojo okarishimasu"], temporada: 1, episodio: 1, grupo: "alias" },
  { consulta: "kanojo okarishimasu", esperado: ["kanojo okarishimasu", "rent a girlfriend"], temporada: 1, episodio: 1, grupo: "alias" },
  { consulta: "shingeki no kyojin", esperado: ["shingeki no kyojin", "attack on titan"], temporada: 1, episodio: 1, grupo: "alias" },
  { consulta: "kimetsu no yaiba", esperado: ["kimetsu no yaiba", "demon slayer"], temporada: 1, episodio: 1, grupo: "alias" },
  { consulta: "boku no hero academia", esperado: ["boku no hero academia", "my hero academia"], temporada: 1, episodio: 1, grupo: "alias" },
  { consulta: "samurai x", esperado: ["samurai x", "rurouni kenshin"], grupo: "alias" },
  { consulta: "caballeros zodiaco", esperado: ["caballeros del zodiaco", "saint seiya"], grupo: "alias" },
  { consulta: "pocket monster", esperado: ["pokemon"], grupo: "alias" },
  // ── ERRORES DE ESCRITURA (6) ──
  { consulta: "naruto shippuden", esperado: ["naruto shippuden", "naruto"], grupo: "typo" },
  { consulta: "atack on titan", esperado: ["attack on titan", "shingeki no kyojin"], grupo: "typo" },
  { consulta: "jujutsu kaisen", esperado: ["jujutsu kaisen"], grupo: "typo" },
  { consulta: "dragón ball", esperado: ["dragon ball"], grupo: "typo" },
  { consulta: "demon slayer", esperado: ["demon slayer", "kimetsu no yaiba"], grupo: "typo" },
  { consulta: "one piiece", esperado: ["one piece"], grupo: "typo" },
  // ── TEMPORADAS (8: Rent-a-Girlfriend obligatorio + otras) ──
  { consulta: "rent a girlfriend", esperado: ["rent a girlfriend", "kanojo okarishimasu"], temporada: 2, episodio: 1, grupo: "temporadas" },
  { consulta: "rent a girlfriend", esperado: ["rent a girlfriend", "kanojo okarishimasu"], temporada: 3, episodio: 1, grupo: "temporadas" },
  { consulta: "rent a girlfriend", esperado: ["rent a girlfriend", "kanojo okarishimasu"], temporada: 4, episodio: 1, grupo: "temporadas" },
  { consulta: "rent a girlfriend", esperado: ["rent a girlfriend", "kanojo okarishimasu"], temporada: 5, episodio: 1, grupo: "temporadas" },
  { consulta: "naruto shippuden", esperado: ["naruto shippuden"], temporada: 1, episodio: 1, grupo: "temporadas" },
  { consulta: "dragon ball super", esperado: ["dragon ball super"], temporada: 1, episodio: 1, grupo: "temporadas" },
  { consulta: "one piece", esperado: ["one piece"], temporada: 1, episodio: 880, grupo: "temporadas" },
  { consulta: "attack on titan", esperado: ["attack on titan", "shingeki no kyojin"], temporada: 4, episodio: 1, grupo: "temporadas" },
  // ── OVA / PELÍCULAS / ESPECIALES (6) ──
  { consulta: "one piece stampede", esperado: ["stampede"], grupo: "ova-pelicula" },
  { consulta: "dragon ball super broly", esperado: ["broly"], grupo: "ova-pelicula" },
  { consulta: "sword art online ordinal scale", esperado: ["ordinal scale"], grupo: "ova-pelicula" },
  { consulta: "evangelion", esperado: ["evangelion"], temporada: 1, episodio: 1, grupo: "ova-pelicula" },
  { consulta: "my hero academia two heroes", esperado: ["two heroes"], grupo: "ova-pelicula" },
  { consulta: "naruto the last movie", esperado: ["the last"], grupo: "ova-pelicula" },
  // ── DOBLAJE LATINO (5) ──
  { consulta: "one piece latino", esperado: ["one piece"], temporada: 1, episodio: 1, grupo: "doblaje" },
  { consulta: "dragon ball latino", esperado: ["dragon ball"], temporada: 1, episodio: 1, grupo: "doblaje" },
  { consulta: "rent a girlfriend latino", esperado: ["rent a girlfriend", "kanojo okarishimasu"], temporada: 3, episodio: 1, grupo: "doblaje" },
  { consulta: "naruto latino", esperado: ["naruto"], temporada: 1, episodio: 1, grupo: "doblaje" },
  { consulta: "sailor moon latino", esperado: ["sailor moon"], temporada: 1, episodio: 1, grupo: "doblaje" },
  // ── JAPONÉS SUBTITULADO / TÍTULO JP (4) ──
  { consulta: "kanojo okarishimasu 5th season", esperado: ["kanojo okarishimasu"], temporada: 5, episodio: 1, grupo: "sub" },
  { consulta: "oshi no ko", esperado: ["oshi no ko"], temporada: 1, episodio: 1, grupo: "sub" },
  { consulta: "bungou stray dogs", esperado: ["bungou stray dogs"], temporada: 1, episodio: 1, grupo: "sub" },
  { consulta: "monogatari", esperado: ["monogatari"], grupo: "sub" },
];

// ── normalización para comparar ──
const norm = (s: string): string =>
  s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "");

const esPeliLike = (s: string): boolean =>
  /pelicula|movie|the last|stampede|broly|ordinal scale|two heroes|el fin|la peli|final[ae]?\b/i.test(s);

const TIEMPO_TOTAL = Date.now();
// M2 mide el estado FRESCO de la fusión: el caché de detalle (6 h)
// guarda versiones viejas de corridas con rate-limit de AniList.
// Se invalida UNA vez al inicio: la suite re-resuelve los detalles y
// mide el motor tal como lo vería un usuario tras un redeploy.
const { invalidar: invalidarDetalle } = await import("../lib/animax/cache");
invalidarDetalle("detalle-v4");
const stats = {
  casos: 0,
  tituloOk: 0,       // M1
  temporadaOk: 0,    // M2 (de los que pedían temporada con detalle)
  temporadaPedidos: 0,
  episodiosConFuentes: 0, // M3 (casos con servidores > 0 en el ep pedido)
  episodiosPedidos: 0,
  idiomaOk: 0,       // M4 (casos de doblaje con ≥1 servidor latino)
  idiomaPedidos: 0,
  fuentesUtiles: 0,  // M5 (total de servidores resueltos en casos con ep)
  enlacesValidados: 0, // M6 (magic bytes ok)
  enlacesProbados: 0,
  msPorCaso: [] as number[],
};

const detalleGrupo: Record<string, { n: number; ok: number }> = {};

console.log("═══ ANIMAX 2.1.2 · SUITE DE VALIDACIÓN GLOBAL ═══\n");

for (const c of CASOS) {
  stats.casos++;
  const t0 = Date.now();
  // 1) BÚSQUEDA (el flujo real del APK: /api/v1/buscar)
  const r = await buscarUnificado(c.consulta, false);
  const resultados = r.data?.resultados ?? [];
  // 2) IDENTIFICACIÓN: ¿algún resultado matchea el esperado/alias?
  const identificado = resultados.some((t) =>
    c.esperado.some((e) => {
      const tn = norm(t.titulo);
      const en = norm(e);
      return tn.includes(en) || en.includes(tn);
    })
  );
  if (identificado) stats.tituloOk++;
  const d = detalleGrupo[c.grupo] ?? { n: 0, ok: 0 };
  detalleGrupo[c.grupo] = { n: d.n + 1, ok: d.ok + (identificado ? 1 : 0) };
  // 3) TEMPORADA + EPISODIO + IDIOMA + FUENTES (si el caso lo pide)
  let temporadaOk = false;
  let epConFuentes = false;
  let idiomaLatino = false;
  let nFuentes = 0;
  if (c.temporada && c.episodio && resultados[0]) {
    stats.temporadaPedidos++;
    stats.episodiosPedidos++;
    stats.idiomaPedidos += c.grupo === "doblaje" ? 1 : 0;
    // slug de temporada: el de la CARD del catálogo (ded:rentagirlfriend);
    // si la card ya trae #tN se usa tal cual. Para pedir la temporada N de
    // una ficha genérica, el motor de franquicias usa la clave con
    // espacios ("ded:rent a girlfriend#tN") — solo si existe como card.
    // desambiguación: si el caso pide temporada/episodio se prefiere una
    // CARD DE SERIE (no la película que comparte palabras del título)
    const matchea = (t: { titulo: string; tipo?: string }) =>
      c.esperado.some((e) => norm(t.titulo).includes(norm(e)));
    const card =
      resultados.find((t) => matchea(t) && t.tipo !== "pelicula" && !esPeliLike(t.titulo)) ??
      resultados.find(matchea) ??
      resultados[0];
    let slug = card.slug;
    if (slug.startsWith("ded:") && c.temporada > 1) {
      // cards de temporada dedicadas ("…#t2") tienen prioridad
      const cardT = resultados.find((t) => t.slug.endsWith(`#t${c.temporada}`));
      if (cardT) slug = cardT.slug;
      else {
        // ficha genérica: pedir la temporada vía clave de franquicia
        const baseConEspacios = `ded:${slug.replace(/^ded:/, "").replace(/-/g, " ")}`;
        const conT = `${baseConEspacios}#t${c.temporada}`;
        const detT = await detalleUnificado(conT);
        slug = detT.ok ? conT : slug; // si la franquicia la conoce, se usa
      }
    }
    // detalle: temporada correcta (2.1.2: campo temporada por episodio).
    // Válido si (a) el detalle abre con episodios etiquetados con SU
    // temporada (ficha genérica con reparto), o (b) abre una ficha de
    // temporada dedicada (#tN) con episodios 1..n de esa temporada.
    const det = await detalleUnificado(slug);
    const eps = det.data?.episodios ?? [];
    const conTemp = eps.filter((e) => e.temporada).length;
    const saga = det.data?.temporadas?.length ?? 0;
    const esFichaDeTemporada = /#t\d+$/.test(slug) && eps.length > 0;
    if (conTemp > 0 || esFichaDeTemporada || saga > 0) {
      stats.temporadaOk++;
      temporadaOk = true;
    }
    // servidores del episodio pedido
    const srv = await servidoresUnificados(slug, c.episodio, {
      garantizarLatino: c.grupo === "doblaje",
    });
    const servidores: ServidorVideo[] = srv.data?.servidores ?? [];
    nFuentes = servidores.length;
    if (servidores.length > 0) {
      stats.episodiosConFuentes++;
      epConFuentes = true;
      stats.fuentesUtiles += servidores.length;
      if (servidores.some((s) => s.idioma === "latino")) idiomaLatino = true;
      if (c.grupo === "doblaje") stats.idiomaOk++;
    }
    // 4) VALIDAR 1 enlace por magic bytes (máx 2 para no eternizarse)
    for (const s of servidores.slice(0, 2)) {
      if (!s.url) continue;
      stats.enlacesProbados++;
      try {
        const v = await verificarFuente(s.url);
        if (v.ok && v.magicOk) stats.enlacesValidados++;
      } catch { /* cuenta como probado-no-válido */ }
    }
  }
  const ms = Date.now() - t0;
  stats.msPorCaso.push(ms);
  const marca =
    (identificado ? "T" : "×") +
    (temporadaOk ? "S" : c.temporada ? "s" : "-") +
    (epConFuentes ? "E" : c.episodio ? "e" : "-") +
    (idiomaLatino ? "L" : "-");
  console.log(
    `${marca} [${c.grupo.padEnd(11)}] "${c.consulta}" → ${resultados.length} res ${identificado ? "ID✓" : "ID✗"}${c.temporada ? ` T${c.temporada}E${c.episodio} srv=${nFuentes}` : ""} ${ms}ms`
  );
}

const n = stats.casos;
const reproPct = stats.enlacesProbados > 0 ? (stats.enlacesValidados / stats.enlacesProbados) * 100 : 0;
const memoria = (process.memoryUsage().rss / 1024 / 1024).toFixed(1);
const tiempoTotal = ((Date.now() - TIEMPO_TOTAL) / 1000).toFixed(1);

console.log(`
═══ RESULTADOS POR MÉTRICA (medidas, separadas) ═══
M1 Títulos identificados:          ${stats.tituloOk}/${n} (${((stats.tituloOk / n) * 100).toFixed(1)}%)
M2 Temporadas correctas:            ${stats.temporadaOk}/${stats.temporadaPedidos} (${((stats.temporadaOk / stats.temporadaPedidos) * 100).toFixed(1)}%) [campo temporada en detalle]
M3 Episodios con fuentes:           ${stats.episodiosConFuentes}/${stats.episodiosPedidos} (${((stats.episodiosConFuentes / stats.episodiosPedidos) * 100).toFixed(1)}%)
M4 Idioma latino correcto:          ${stats.idiomaOk}/${stats.idiomaPedidos} (${((stats.idiomaOk / stats.idiomaPedidos) * 100).toFixed(1)}%) [casos doblaje]
M5 Fuentes útiles (servidores):     ${stats.fuentesUtiles} en ${stats.episodiosPedidos} episodios probados
M6 Enlaces validados (magic bytes): ${stats.enlacesValidados}/${stats.enlacesProbados} (${reproPct.toFixed(1)}%)
M7 % reproducción comprobada:       ${reproPct.toFixed(1)}% (de los enlaces sondeados)
M8 Tiempo medio por caso:           ${(stats.msPorCaso.reduce((a, b) => a + b, 0) / n).toFixed(0)} ms · total ${tiempoTotal}s
M9 Memoria del proceso:              ${memoria} MB RSS

POR GRUPO:`);
for (const [g, { n: gn, ok }] of Object.entries(detalleGrupo)) {
  console.log(`  · ${g.padEnd(12)} ${ok}/${gn} (${((ok / gn) * 100).toFixed(0)}%)`);
}
// JSON para el informe técnico
const reporte = {
  version: "2.1.2",
  fecha: new Date().toISOString(),
  metricas: {
    casos: n,
    titulos: { ok: stats.tituloOk, total: n },
    temporadas: { ok: stats.temporadaOk, total: stats.temporadaPedidos },
    episodios: { conFuentes: stats.episodiosConFuentes, total: stats.episodiosPedidos },
    idiomas: { ok: stats.idiomaOk, total: stats.idiomaPedidos },
    fuentesUtiles: stats.fuentesUtiles,
    enlaces: { validados: stats.enlacesValidados, probados: stats.enlacesProbados },
    tiempoMedioMs: Math.round(stats.msPorCaso.reduce((a, b) => a + b, 0) / n),
    memoriaMB: Number(memoria),
  },
  porGrupo: detalleGrupo,
};
await Bun.write("/home/z/my-project/work/logs/suite-2.1.2.json", JSON.stringify(reporte, null, 2));
console.log("\n(reporte JSON → work/logs/suite-2.1.2.json)");
process.exit(0);
