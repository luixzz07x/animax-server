// ─────────────────────────────────────────────────────────────
// ANIMAX 1.1.0 · INDEXADORES MODULARES — INTERFAZ COMÚN
// ------------------------------------------------------------
// Los 8 indexadores de la arquitectura exigida por el dueño.
// Cada uno ENVUELVE funcionalidad que ya funciona (scrapers,
// extractores, carrera, enjambre…): nadie reescribe nada.
//
// Todos comparten:
//   · contadores de éxito/fallo y msPromedio
//   · ventana de los últimos 20 errores (para /tech/errores)
//   · CIRCUIT BREAKER: 5 fallos seguidos → ABIERTO (no se
//     consulta) → a los 60 s SEMI-ABIERTO (un intento) → si el
//     intento sale bien, CERRADO de nuevo; si falla, ABIERTO.
//     El reloj es INYECTABLE para probarlo sin esperar.
// ─────────────────────────────────────────────────────────────

export type TipoIndexador =
  | "web"
  | "catalogo"
  | "episodios"
  | "multimedia"
  | "metadatos"
  | "alternativas"
  | "enlaces"
  | "subtitulos";

export interface ErrorReciente {
  ts: number;
  msj: string;
}

export interface EstadoIndexador {
  activo: boolean;
  ultimaEjecucion: number | null;
  exitos: number;
  fallos: number;
  msPromedio: number;
  erroresRecientes: ErrorReciente[];
  /** Estado del circuit breaker (cerrado=normal). */
  circuito: "cerrado" | "abierto" | "semiabierto";
}

export interface Indexador {
  id: string;
  nombre: string;
  descripcion: string;
  tipo: TipoIndexador;
  /** true = el sondeo propio lo considera operativo. */
  activo: boolean;
  /** false lo APAGA sin romper nada (se respeta en todas las consultas). */
  habilitado: boolean;
  estado(): EstadoIndexador;
  buscar?(q: string, opts?: Record<string, unknown>): Promise<{ resultados: unknown[] }>;
  actualizar?(): Promise<void>;
}

/* ═══════════════════════════════════════════════════════════
 * CIRCUIT BREAKER (reloj inyectable para tests)
 * ═══════════════════════════════════════════════════════════ */

export type EstadoCircuito = "cerrado" | "abierto" | "semiabierto";

export class CircuitBreaker {
  private fallosSeguidos = 0;
  private abiertoEn = 0;
  private estado: EstadoCircuito = "cerrado";
  private readonly fallosParaAbrir: number;
  private readonly esperaSemiAbiertoMs: number;
  private readonly reloj: () => number;
  /** true mientras dura el ÚNICO intento permitido en semiabierto. */
  private intentoSemiabiertoEnMarcha = false;

  constructor(op: { fallosParaAbrir?: number; esperaSemiAbiertoMs?: number; reloj?: () => number } = {}) {
    this.fallosParaAbrir = Math.max(1, op.fallosParaAbrir ?? 5);
    this.esperaSemiAbiertoMs = Math.max(0, op.esperaSemiAbiertoMs ?? 60_000);
    this.reloj = op.reloj ?? Date.now;
  }

  /** ¿Se puede intentar la operación ahora? */
  puedeIntentar(): boolean {
    if (this.estado === "cerrado") return true;
    if (this.estado === "abierto") {
      if (this.reloj() - this.abiertoEn >= this.esperaSemiAbiertoMs) {
        this.estado = "semiabierto";
        this.intentoSemiabiertoEnMarcha = false;
      } else {
        return false;
      }
    }
    if (this.estado === "semiabierto") {
      // un solo intento de prueba a la vez
      if (this.intentoSemiabiertoEnMarcha) return false;
      this.intentoSemiabiertoEnMarcha = true;
      return true;
    }
    return true;
  }

  /** El intento salió bien → circuito CERRADO. */
  registrarExito(): void {
    this.fallosSeguidos = 0;
    this.estado = "cerrado";
    this.intentoSemiabiertoEnMarcha = false;
  }

  /** El intento falló → acumula y ABRE al llegar al umbral. */
  registrarFallo(): void {
    this.fallosSeguidos += 1;
    this.intentoSemiabiertoEnMarcha = false;
    if (this.estado === "semiabierto" || this.fallosSeguidos >= this.fallosParaAbrir) {
      this.estado = "abierto";
      this.abiertoEn = this.reloj();
    }
  }

  estadoActual(): EstadoCircuito {
    // refleja la transición abierto→semiabierto aunque nadie pregunte antes
    if (this.estado === "abierto" && this.reloj() - this.abiertoEn >= this.esperaSemiAbiertoMs) {
      return "semiabierto";
    }
    return this.estado;
  }
}

/* ═══════════════════════════════════════════════════════════
 * BASE DE TODOS LOS INDEXADORES (métricas + breaker)
 * ═══════════════════════════════════════════════════════════ */

export const MAX_ERRORES_RECIENTES = 20;

export abstract class IndexadorBase implements Indexador {
  readonly id: string;
  readonly nombre: string;
  readonly descripcion: string;
  readonly tipo: TipoIndexador;
  activo = true;
  habilitado = true;

  protected exitos = 0;
  protected fallos = 0;
  protected msAcumulados = 0;
  protected ultimaEjecucion: number | null = null;
  protected erroresRecientes: ErrorReciente[] = [];
  protected readonly breaker: CircuitBreaker;

  constructor(
    meta: { id: string; nombre: string; descripcion: string; tipo: TipoIndexador },
    breaker?: CircuitBreaker
  ) {
    this.id = meta.id;
    this.nombre = meta.nombre;
    this.descripcion = meta.descripcion;
    this.tipo = meta.tipo;
    this.breaker = breaker ?? new CircuitBreaker();
  }

  estado(): EstadoIndexador {
    return {
      activo: this.activo,
      ultimaEjecucion: this.ultimaEjecucion,
      exitos: this.exitos,
      fallos: this.fallos,
      msPromedio: this.exitos + this.fallos > 0 ? Math.round(this.msAcumulados / (this.exitos + this.fallos)) : 0,
      erroresRecientes: [...this.erroresRecientes],
      circuito: this.breaker.estadoActual(),
    };
  }

  protected anotarError(msj: string): void {
    this.erroresRecientes.push({ ts: Date.now(), msj: msj.slice(0, 200) });
    if (this.erroresRecientes.length > MAX_ERRORES_RECIENTES) this.erroresRecientes.shift();
  }

  /**
   * Envuelve una operación del indexador: respeta el circuito
   * breaker, mide ms y contabiliza éxito/fallo. Devuelve null si
   * el circuito está ABIERTO (el indexador "descansa").
   */
  protected async protegido<T>(fn: () => Promise<T>): Promise<T | null> {
    if (!this.breaker.puedeIntentar()) return null;
    const t0 = Date.now();
    try {
      const salida = await fn();
      const ms = Date.now() - t0;
      this.ultimaEjecucion = Date.now();
      this.exitos += 1;
      this.msAcumulados += ms;
      this.breaker.registrarExito();
      return salida;
    } catch (e) {
      const ms = Date.now() - t0;
      this.ultimaEjecucion = Date.now();
      this.fallos += 1;
      this.msAcumulados += ms;
      this.breaker.registrarFallo();
      this.anotarError(e instanceof Error ? e.message : String(e));
      return null;
    }
  }
}
