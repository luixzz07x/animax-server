// ─────────────────────────────────────────────────────────────
// ANIMAX · BUSCADOR TOTAL DE INTERNET («LA RED NO PERDONA»)
// ------------------------------------------------------------
// v1.0 · El sistema que Sofia exigió:
//   «tenemos un sistema que literalmente busca en todo Internet:
//    si ese capítulo está disponible en Internet sin importar dónde
//    esté escondido, mi app lo va a encontrar y lo va a reproducir».
//
// Se dispara SOLO cuando todo lo demás falló (refs del índice,
// franquicias, fallback por título, caza-latino y sonda de slug:
// TODAS con 0 servidores reproducibles). Entonces:
//
//   RONDA 1 · SONDEO DIRECTO MASIVO
//   Cada dominio del pool (principales + superpool ~140 + red viva)
//   recibe el episodio con TODOS los slugs candidatos derivados del
//   título: {titulo}, {titulo}-latino, {titulo}-castellano, alias
//   romaji↔inglés, y variantes de TEMPORADA ({titulo}-{n},
//   {titulo}-{n}th-season, {titulo}-temporada-{n}…) con el episodio
//   RELATIVO a esa temporada (para packs globales tipo ep 25 = T3E1).
//
//   RONDA 2 · BÚSQUEDA VIVA EN TODOS LOS BUSCADORES
//   Los scrapers con buscador (?s=) reciben el título y sus
//   expansiones; las tarjetas exactas se resuelven en el episodio.
//
// Presupuesto total: ~24 s con concurrencia 16. Si ALGO responde
// con un embed reproducible, ese stream llega al reproductor.
// ─────────────────────────────────────────────────────────────
import { normalizarTitulo } from "./http";
import { scrapersSuperpool } from "./scrapers/superpool";
import type { AnimeFuenteRef, Idioma, Scraper, ServidorVideo } from "./types";

/** Timeout por sonda individual. */
const SONDA_MS = 6500;
/** Concurrencia global del barrido. */
const CONCURRENCIA = 16;
/** Presupuesto total del buscador (ms). */
const PRESUPUESTO_MS = 24_000;
/** Máx. dominios por ronda (el pool completo + red viva). */
const MAX_DOMINIOS = 220;

export interface ResultadoBusquedaTotal {
  servidores: ServidorVideo[];
  refsUsadas: AnimeFuenteRef[];
  sondas: number;
  dominios: number;
}

/* ── Utilidades ─────────────────────────────────────────── */

/** ep global → candidatos [(temporada, relativo)] con las longitudes
 * de temporada típicas del anime (11, 12, 13, 24). ep ≤ 13 → solo el
 * plano. p. ej. ep 25 → [(3,1) con L=12, (3,2)? con L=11 no…]:
 * L=12 → T3E1; L=11 → T3E3 (25-22); L=13 → T2E12 (25-13). */
function candidatosTemporada(ep: number): { t: number; rel: number }[] {
  const salida = new Map<string, { t: number; rel: number }>();
  for (const L of [12, 11, 13, 24, 25]) {
    if (ep <= L) continue;
    const t = Math.ceil(ep / L);
    const rel = ep - (t - 1) * L;
    if (t >= 2 && t <= 30 && rel >= 1) salida.set(`${t}:${rel}`, { t, rel });
  }
  return [...salida.values()];
}

/** Slug con guiones de un título. */
function slugDe(titulo: string): string {
  return normalizarTitulo(titulo).replace(/\s+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
}

/** Todos los slugs base candidatos (título + alias + sufijos de idioma). */
function slugsBase(titulo: string, alias: string[]): string[] {
  const bases = new Set<string>();
  for (const t of [titulo, ...alias]) {
    const s = slugDe(t);
    if (s && s.length > 2) {
      bases.add(s);
      bases.add(`${s}-latino`);
      bases.add(`${s}-castellano`);
      bases.add(`${s}-sub-espanol`);
    }
  }
  return [...bases];
}

/** Sufijos de temporada para un slug base. */
function slugsDeTemporada(base: string, t: number): string[] {
  return [
    `${base}-${t}`,
    `${base}-${t}a-temporada`,
    `${base}-temporada-${t}`,
    `${base}-${t}nd-season`,
    `${base}-${t}rd-season`,
    `${base}-${t}th-season`,
    `${base}-season-${t}`,
    t === 2 ? `${base}-second-season` : "",
    t === 3 ? `${base}-third-season` : "",
    t === 4 ? `${base}-fourth-season` : "",
    t === 5 ? `${base}-fifth-season` : "",
  ].filter(Boolean);
}

/** ¿El scraper usa slugLocal con prefijo de tipo dooplay ("serie--x")? */
function esFamiliaDooplay(s: Scraper): boolean {
  return s.soportaTemporada === true || /pelisplushd|pelisflix|cuevana|peliscueva|dooplay/i.test(s.id);
}

/* ── El Buscador Total ──────────────────────────────────── */

export async function buscarEnTodoInternet(
  titulo: string,
  episodio: number,
  yaProbadas: Set<string>,
  alias: string[] = []
): Promise<ResultadoBusquedaTotal> {
  const inicio = Date.now();
  const t0 = inicio;
  if (!titulo || episodio < 1) {
    return { servidores: [], refsUsadas: [], sondas: 0, dominios: 0 };
  }

  // ── Pool de scrapers: registro principal (import perezoso para
  //    evitar el ciclo registro↔buscador-total) + superpool + red.
  const { scrapersActivos } = await import("./registro");
  const { expansionesBusqueda } = await import("./alias");
  const { scrapersRed } = await import("./red/puente");
  const pool: Scraper[] = [];
  const vistosId = new Set<string>();
  for (const s of [
    ...scrapersActivos(),
    ...scrapersSuperpool(),
    ...(scrapersRed?.() ?? []),
  ]) {
    if (s && s.obtenerServidores && !vistosId.has(s.id)) {
      vistosId.add(s.id);
      pool.push(s);
    }
  }
  const dominios = pool.length;

  // ── Alias del título (romaji ↔ inglés) + expansiones del registro.
  const variantesTitulo = new Set<string>([titulo, ...alias]);
  try {
    for (const e of expansionesBusqueda(titulo)) variantesTitulo.add(e);
  } catch {
    /* sin expansiones */
  }
  const aliasLista = [...variantesTitulo].filter((t) => t && t !== titulo).slice(0, 6);

  // ── Construir la lista de sondas: (scraper, slugLocal, episodio, ref)
  // v1.1 · FIX RENDIMIENTO: la dedup con Set O(1) (antes `some()`
  //  O(n²) → 34.000 sondas = 583M comparaciones = 43 s BLOQUEANDO
  //  el event loop → «0 sondas» y el timeout se comía todo).
  interface Sonda {
    scraper: Scraper;
    slugLocal: string;
    ep: number;
    ref: AnimeFuenteRef;
  }
  const MAX_SONDAS = MAX_DOMINIOS * 3;
  const sondas: Sonda[] = [];
  const clavesSondas = new Set<string>();
  const bases = slugsBase(titulo, aliasLista).slice(0, 8);
  const temps = candidatosTemporada(episodio);

  const agregarSonda = (s: Scraper, slugLocal: string, ep: number, idioma: Idioma) => {
    if (sondas.length >= MAX_SONDAS) return;
    const clave = `${s.id}:${slugLocal}:${ep}`;
    if (clavesSondas.has(clave)) return;
    if (yaProbadas.has(`${s.id}:${slugLocal}`) && ep === episodio) return; // ya falló tal cual
    clavesSondas.add(clave);
    sondas.push({
      scraper: s,
      slugLocal,
      ep,
      ref: {
        fuente: s.id,
        nombre: s.nombre,
        slugLocal,
        idioma,
        // la temporada explícita solo para familias que la usan (dooplay)
        ...(esFamiliaDooplay(s) && temps.length > 0 && ep !== episodio
          ? { temporada: temps.find((c) => c.rel === ep)?.t }
          : {}),
      },
    });
  };

  for (const s of pool) {
    if (sondas.length >= MAX_SONDAS) break;
    const doo = esFamiliaDooplay(s);
    for (const base of bases) {
      // plano (episodio global tal cual)
      agregarSonda(s, doo ? `serie--${base}` : base, episodio, s.idioma);
      if (doo) agregarSonda(s, `anime--${base}`, episodio, s.idioma);
      // variantes de temporada (episodio relativo)
      for (const { t, rel } of temps) {
        for (const slugT of slugsDeTemporada(base, t).slice(0, 4)) {
          agregarSonda(s, doo ? `serie--${slugT}` : slugT, rel, s.idioma);
        }
      }
    }
  }
  const sondasFinales = sondas;

  // ── Ejecución con concurrencia + presupuesto
  const servidores = new Map<string, ServidorVideo>();
  const refsUsadas: AnimeFuenteRef[] = [];
  let sondasLanzadas = 0;
  let cursor = 0;

  const trabajador = async (): Promise<void> => {
    while (cursor < sondasFinales.length) {
      if (Date.now() - t0 > PRESUPUESTO_MS) return;
      const sonda = sondasFinales[cursor++];
      sondasLanzadas++;
      try {
        // v1.1 · TIMEOUT POR SONDA: algunos scrapers esperan en semáforos
        // internos (latanime: 3 conexiones) y podían colgar al trabajador
        // más allá del presupuesto. La sonda que no responde en su plaza
        // se abandona (su petición sigue en vuelo, pero no bloquea).
        const res = await Promise.race([
          sonda.scraper.obtenerServidores(
            sonda.slugLocal,
            sonda.ep,
            sonda.ref.temporada !== undefined ? { temporada: sonda.ref.temporada } : undefined
          ),
          new Promise<null>((r) => setTimeout(() => r(null), SONDA_MS + 1500)),
        ]);
        if (res && res.length > 0) {
          let aporto = false;
          for (const sv of res) {
            if (!sv?.url || !/^https?:\/\//.test(sv.url)) continue;
            if (servidores.has(sv.url)) continue;
            servidores.set(sv.url, { ...sv, fuente: sv.fuente || sonda.scraper.id });
            aporto = true;
          }
          if (aporto) {
            refsUsadas.push({ ...sonda.ref, temporada: sonda.ref.temporada });
            // encontrado algo vivo: el resto del presupuesto se recorta
            // (los primeros en llegar ya cubren el failover)
            if (servidores.size >= 4) return;
          }
        }
      } catch {
        /* sonda muerta: siguiente */
      }
    }
  };
  const brigada = Array.from(
    { length: Math.min(CONCURRENCIA, sondasFinales.length) },
    () => trabajador()
  );
  await Promise.race([
    Promise.all(brigada),
    new Promise((r) => setTimeout(r, PRESUPUESTO_MS + 1500)),
  ]);

  const salida = [...servidores.values()];
  console.log(
    `[buscador-total] "${titulo}" ep${episodio} → ${salida.length} servidores de ${sondasLanzadas} sondas en ${dominios} dominios (${((Date.now() - inicio) / 1000).toFixed(1)}s)`
  );
  return { servidores: salida, refsUsadas, sondas: sondasLanzadas, dominios };
}
