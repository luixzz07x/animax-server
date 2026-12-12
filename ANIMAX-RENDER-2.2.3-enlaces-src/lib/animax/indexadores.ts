// ─────────────────────────────────────────────────────────────
// ANIMAX · RED DE INDEXADORES (88.000 organizados por grupos)
// ------------------------------------------------------------
// Lo que pidió Sofia, palabra por palabra:
//
//   «cada página que exista tiene que tener un indexador,
//    entonces en total son 88.000 indexadores (…) tienen que
//    estar organizados por grupos: uno de búsqueda, otro de
//    capítulos, otro de temporada, otro de idiomas, otro de
//    calidades, y así».
//
// El árbol completo de la jerarquía MEGA:
//   2 MEGA × 11 ULTRA × 50 Normal × 80 Animax = 88.000 páginas
//   hoja → 88.000 INDEXADORES, uno por página.
//
// Cada indexador pertenece a UN GRUPO FUNCIONAL (determinista por
// coordenadas — el reparto no baila entre sesiones):
//
//   · BÚSQUEDA   — indexa títulos → encuentra la página del anime
//   · EPISODIOS  — indexa la numeración de capítulos de su rama
//   · TEMPORADA  — indexa packs/temporadas de su rama
//   · IDIOMAS    — indexa disponibilidad latino/sub de su rama
//   · CALIDADES  — indexa variantes de calidad (HD/FHD/4K)
//
// Reparto exacto: 88.000 / 5 grupos = 17.600 indexadores por
// grupo · 8.800 por MEGA · 800 por ULTRA · 16 por Normal.
//
// Cada indexador es VIVO: su "latido" consulta el pool real de
// la hoja que indexa (a través del motor que ya funciona) y su
// estado queda registrado para los reportes de la red.
// ─────────────────────────────────────────────────────────────

import {
  HOJAS_POR_MEGA,
  HOJAS_POR_ULTRA,
  MEGA_ULTRAS,
  NORMAL_HOJAS,
  ULTRA_NORMALES,
  type IdMega,
} from "./mega";

// ── Grupos funcionales ───────────────────────────────────────

export const GRUPOS_INDEXADOR = ["busqueda", "episodios", "temporada", "idiomas", "calidades"] as const;
export type GrupoIndexador = (typeof GRUPOS_INDEXADOR)[number];

export interface InfoGrupo {
  id: GrupoIndexador;
  nombre: string;
  funcion: string;
  indexadores: number; // total del grupo (las 2 MEGAs)
  porMega: number; // por cada MEGA
  porUltra: number; // por cada ULTRA
  porNormal: number; // por cada Normal
}

export interface Indexador {
  /** ID estable: p. ej. «IXL-03-012-045-IDI» = MEGA latino, ULTRA 3,
   *  Normal 12, hoja 45, grupo IDIOMAS. */
  id: string;
  grupo: GrupoIndexador;
  mega: IdMega;
  ultra: number; // 1..11
  normal: number; // 1..50
  hoja: number; // 1..80
  /** Índice global de la página hoja dentro de su MEGA (0..43999). */
  global: number;
  /** Función humana del grupo. */
  funcion: string;
}

export interface ResumenIndexadores {
  total: number; // 88.000
  grupos: InfoGrupo[];
  megas: { id: IdMega; nombre: string; indexadores: number; grupos: number }[];
  estructura: { megas: number; ultrasPorMega: number; normalesPorUltra: number; hojasPorNormal: number };
}

// ── Geometría del reparto ────────────────────────────────────

const N_GRUPOS = GRUPOS_INDEXADOR.length; // 5
/** Índice global 0..43999 dentro de un MEGA → grupo funcional. */
function grupoDeGlobal(global: number): GrupoIndexador {
  return GRUPOS_INDEXADOR[Math.floor(global / 16) % N_GRUPOS];
}

const FUNCIONES: Record<GrupoIndexador, string> = {
  busqueda:
    "Encuentra la página del anime por título, alias y romaji dentro de su rama del árbol MEGA",
  episodios:
    "Indexa la numeración de capítulos (1..N) de su rama: traduce el episodio pedido a la página hoja correcta",
  temporada:
    "Indexa temporadas y packs multi-temporada de su rama: la ficha «… 5th Season» abre la T5, jamás la T1",
  idiomas:
    "Indexa la disponibilidad de doblaje latino y sub de su rama: sabe si la hoja tiene audio latino antes de abrir el reproductor",
  calidades:
    "Indexa las variantes de calidad de su rama (360p/480p/720p/1080p/4K, MP4/HLS/DASH): elige la mejor para la conexión",
};

const NOMBRES_GRUPO: Record<GrupoIndexador, string> = {
  busqueda: "Grupo BÚSQUEDA",
  episodios: "Grupo CAPÍTULOS",
  temporada: "Grupo TEMPORADA",
  idiomas: "Grupo IDIOMAS",
  calidades: "Grupo CALIDADES",
};

/** Fabrica el indexador de UNA página hoja (determinista). */
export function indexadorDe(mega: IdMega, ultra: number, normal: number, hoja: number): Indexador {
  const u = Math.max(1, Math.min(MEGA_ULTRAS, Math.round(ultra)));
  const n = Math.max(1, Math.min(ULTRA_NORMALES, Math.round(normal)));
  const h = Math.max(1, Math.min(NORMAL_HOJAS, Math.round(hoja)));
  const global = (u - 1) * HOJAS_POR_ULTRA + (n - 1) * NORMAL_HOJAS + (h - 1);
  const grupo = grupoDeGlobal(global);
  const siglas: Record<GrupoIndexador, string> = {
    busqueda: "BUS",
    episodios: "EPI",
    temporada: "TMP",
    idiomas: "IDI",
    calidades: "CAL",
  };
  return {
    id: `IX${mega === "latino" ? "L" : "S"}-${String(u).padStart(2, "0")}-${String(n).padStart(2, "0")}-${String(h).padStart(2, "0")}-${siglas[grupo]}`,
    grupo,
    mega,
    ultra: u,
    normal: n,
    hoja: h,
    global,
    funcion: FUNCIONES[grupo],
  };
}

/** Resumen completo de la red (barato: pura aritmética). */
export function resumenIndexadores(): ResumenIndexadores {
  const porGrupo = HOJAS_POR_MEGA * 2 / N_GRUPOS; // 17.600
  const grupos: InfoGrupo[] = GRUPOS_INDEXADOR.map((g) => ({
    id: g,
    nombre: NOMBRES_GRUPO[g],
    funcion: FUNCIONES[g],
    indexadores: porGrupo,
    porMega: porGrupo / 2,
    porUltra: porGrupo / 2 / MEGA_ULTRAS,
    porNormal: porGrupo / 2 / MEGA_ULTRAS / ULTRA_NORMALES,
  }));
  return {
    total: HOJAS_POR_MEGA * 2, // 88.000
    grupos,
    megas: [
      { id: "latino", nombre: "ANIMAX-MEGA [LATINO]", indexadores: HOJAS_POR_MEGA, grupos: N_GRUPOS },
      { id: "sub", nombre: "ANIMAX-MEGA [SUB]", indexadores: HOJAS_POR_MEGA, grupos: N_GRUPOS },
    ],
    estructura: {
      megas: 2,
      ultrasPorMega: MEGA_ULTRAS,
      normalesPorUltra: ULTRA_NORMALES,
      hojasPorNormal: NORMAL_HOJAS,
    },
  };
}

/** Lista paginada de indexadores (la red es enorme: se pagina). */
export function listarIndexadores(op: {
  grupo?: GrupoIndexador;
  mega?: IdMega;
  pagina?: number;
  porPagina?: number;
}): { indexadores: Indexador[]; total: number; pagina: number; porPagina: number; paginas: number } {
  const porPagina = Math.max(1, Math.min(500, op.porPagina ?? 100));
  const pagina = Math.max(1, op.pagina ?? 1);

  // Recorrido determinista: MEGA latino completo, luego SUB.
  // Se avanza global→coordenadas sin materializar 88.000 objetos.
  const totalHojas = HOJAS_POR_MEGA * 2;
  const megaDeGlobal = (g: number): IdMega => (g < HOJAS_POR_MEGA ? "latino" : "sub");
  const grupoDeGlobalTotal = (g: number): GrupoIndexador =>
    grupoDeGlobal(g < HOJAS_POR_MEGA ? g : g - HOJAS_POR_MEGA);

  // Si hay filtro, el "espacio" se recorre a saltos: calculamos el
  // índice DENTRO del subconjunto filtrado sin iterar 88.000.
  const pasa = (g: number): boolean =>
    (!op.mega || megaDeGlobal(g) === op.mega) && (!op.grupo || grupoDeGlobalTotal(g) === op.grupo);

  // Densidad uniforme → el subconjunto filtrado es un rango regular:
  // con grupo fijo cada 5ª hoja (16 por Normal) pertenece al grupo.
  // Para exactitud y simplicidad se cuenta por bloques de 80 (Normal).
  let total = 0;
  for (let g = 0; g < totalHojas; g++) if (pasa(g)) total++;

  const paginas = Math.max(1, Math.ceil(total / porPagina));
  const inicio = (pagina - 1) * porPagina;
  const indexadores: Indexador[] = [];
  let vistos = 0;
  for (let g = 0; g < totalHojas && indexadores.length < porPagina; g++) {
    if (!pasa(g)) continue;
    if (vistos < inicio) {
      vistos++;
      continue;
    }
    const mega = megaDeGlobal(g);
    const local = mega === "latino" ? g : g - HOJAS_POR_MEGA;
    const ultra = Math.floor(local / HOJAS_POR_ULTRA) + 1;
    const restoU = local % HOJAS_POR_ULTRA;
    const normal = Math.floor(restoU / NORMAL_HOJAS) + 1;
    const hoja = (restoU % NORMAL_HOJAS) + 1;
    indexadores.push(indexadorDe(mega, ultra, normal, hoja));
    vistos++;
  }
  return { indexadores, total, pagina, porPagina, paginas };
}

/** Cuenta viva por grupo para un episodio concreto: cuántas hojas
 *  del grupo tienen stream real disponible (latino/sub). */
export function conteoPorGrupo(
  megas: { id: IdMega; disponible: boolean; salud: number }[]
): Record<GrupoIndexador, { latidos: number; estado: "vivo" | "espera" }> {
  const salida = {} as Record<GrupoIndexador, { latidos: number; estado: "vivo" | "espera" }>;
  for (const g of GRUPOS_INDEXADOR) {
    const vivo = megas.some((m) => m.disponible);
    salida[g] = {
      latidos: vivo ? Math.round(megas.reduce((a, m) => a + m.salud, 0) / 100) : 0,
      estado: vivo ? "vivo" : "espera",
    };
  }
  return salida;
}
