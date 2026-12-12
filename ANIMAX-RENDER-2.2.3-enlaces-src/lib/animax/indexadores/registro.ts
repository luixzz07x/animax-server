// ─────────────────────────────────────────────────────────────
// ANIMAX 1.1.0 · REGISTRO DE INDEXADORES MODULARES
// ------------------------------------------------------------
// Los 8 indexadores de la arquitectura del dueño, con su estado
// vivo (métricas + circuit breaker) y el interruptor habilitado
// para apagar cualquiera sin romper nada.
//
//   id             tipo          envuelve
//   ─────────────  ────────────  ─────────────────────────────
//   web            web           html.duckduckgo.com (parser)
//   catalogo       catalogo      registro.ts (buscarUnificado)
//   episodios      episodios     registro.ts (detalleUnificado)
//   multimedia     multimedia    extractores.ts + verificacion.ts
//   metadatos      metadatos     enriquecedor.ts (AniList)
//   alternativas   alternativas  enjambre.ts (desplegarEnjambre)
//   enlaces        enlaces       carrera.ts (resolverConCarrera)
//   subtitulos     subtitulos    doblaje.ts / doblaje-estado.ts
// ─────────────────────────────────────────────────────────────

import type { Indexador, EstadoIndexador } from "./types";
import { IndexadorWeb } from "./web";
import { IndexadorCatalogo } from "./catalogo";
import { IndexadorEpisodios } from "./episodios";
import { IndexadorMultimedia } from "./multimedia";
import { IndexadorMetadatos } from "./metadatos";
import { IndexadorAlternativas } from "./alternativas";
import { IndexadorEnlaces } from "./enlaces";
import { IndexadorSubtitulos } from "./subtitulos";

/** IDs estables de los 8 indexadores (orden canónico). */
export const IDS_INDEXADORES = [
  "web",
  "catalogo",
  "episodios",
  "multimedia",
  "metadatos",
  "alternativas",
  "enlaces",
  "subtitulos",
] as const;

let instancias: Indexador[] | null = null;

function instanciar(): Indexador[] {
  return [
    new IndexadorWeb(),
    new IndexadorCatalogo(),
    new IndexadorEpisodios(),
    new IndexadorMultimedia(),
    new IndexadorMetadatos(),
    new IndexadorAlternativas(),
    new IndexadorEnlaces(),
    new IndexadorSubtitulos(),
  ];
}

/** Todos los indexadores (instanciación perezosa y única). */
export function obtenerIndexadores(): Indexador[] {
  if (!instancias) instancias = instanciar();
  return instancias;
}

/** Estado de los 8 (para /api/v1/tech/estado y /tech/errores). */
export function estadoIndexadores(): (EstadoIndexador & {
  id: string;
  nombre: string;
  tipo: string;
  habilitado: boolean;
  tieneBuscar: boolean;
  tieneActualizar: boolean;
})[] {
  return obtenerIndexadores().map((ix) => ({
    id: ix.id,
    nombre: ix.nombre,
    tipo: ix.tipo,
    habilitado: ix.habilitado,
    tieneBuscar: typeof ix.buscar === "function",
    tieneActualizar: typeof ix.actualizar === "function",
    ...ix.estado(),
  }));
}

/** Un indexador por id (null si no existe). */
export function indexadorPorId(id: string): Indexador | null {
  return obtenerIndexadores().find((ix) => ix.id === id) ?? null;
}

/** Enciende/apaga un indexador SIN romper nada (habilitado=false
 *  hace que la federada y el actualizador se lo salten). */
export function setHabilitado(id: string, valor: boolean): boolean {
  const ix = indexadorPorId(id);
  if (!ix) return false;
  ix.habilitado = valor;
  return true;
}
