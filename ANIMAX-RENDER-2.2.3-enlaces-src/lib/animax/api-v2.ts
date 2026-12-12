// ─────────────────────────────────────────────────────────────
// ANIMAX 2.2 · API V2 — módulo de rutas (montado en index.ts)
// ------------------------------------------------------------
// Endpoints NUEVOS del pliego §6 (SIN romper /api/v1/*):
//   GET  /api/v2/salud    → versión, proveedores con estado/
//                           latencia/tasa de éxito/última
//                           comprobación, memoria, uptime.
//   GET  /api/v2/buscar?q=→ etapas A-G + tiempos por etapa + trazas.
//   GET  /api/v2/resolver?slug&ep&idioma → fuentes verificadas
//                           ordenadas + respaldos + tiempo total.
//   POST /api/v2/fallo     → invalida fuente en memoria (body:
//                           url+slug+ep+razón).
//   GET  /api/v2/fuentes?slug&ep → fuentes conocidas con estado.
//
// El router manual de index.ts (Bun.serve) llama a estas funciones:
// aquí NO hay framework — solo handlers pura TypeScript.
// ─────────────────────────────────────────────────────────────

import { resolverConCarrera } from "./carrera";
import { servidoresUnificados } from "./registro";
import { buscarHibrido } from "./descubrimiento";
import { descubrirPorEtapas, estadoCircuitos } from "./etapas";
import {
  verificarEstadoFuente,
  estadosDeEpisodio,
  idEstadoFuente,
  marcarDescubierta,
  actualizarEstadoFuente,
  resumenEstados,
  ESTADOS_FUENTE,
} from "./estados-fuente";
import {
  invalidarPorFallo,
  fuentesDeEpisodio,
  resumenMemoriaEpisodios,
  totalDominios,
} from "./memoria-fuentes";
import { estadoRed } from "./conectores";
import { instantanea } from "./estadisticas";
import { topPorFiabilidad } from "./memoria-fuentes";
import type { ServidorVideo } from "./types";
import { limitadorPorIp, ipDeCabeceras, MSJ_RATE_LIMIT } from "./ratelimit";

const ARRANQUE = Date.now();
const VERSION = "2.2.0";

const json = (data: unknown, estado = 200, cache?: string): Response =>
  new Response(JSON.stringify(data), {
    status: estado,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "X-Content-Type-Options": "nosniff",
      ...(cache ? { "Cache-Control": cache } : {}),
    },
  });
const ok = (data: unknown, cache?: string) => json({ ok: true, data }, 200, cache);
const mal = (error: string, estado = 400) => json({ ok: false, error }, estado);

/* ═══════════════════════════════════════════════════════════
 * GET /api/v2/salud — versión, proveedores, memoria, uptime
 * ═══════════════════════════════════════════════════════════ */
export async function saludV2(): Promise<Response> {
  const memoria = process.memoryUsage();
  // proveedores: la red real de conectores (catálogos+apis+motores)
  let red: Awaited<ReturnType<typeof estadoRed>> | null = null;
  try {
    red = await estadoRed();
  } catch {
    /* la red no puede tumbar la salud */
  }
  const circuitos = estadoCircuitos();
  const stats = instantanea();
  const memoriaEpisodios = resumenMemoriaEpisodios();
  return ok(
    {
      version: VERSION,
      arquitectura: "backend-exclusivo (0.1 CPU / 512 MB — solo JSON)",
      uptimeS: Math.round((Date.now() - ARRANQUE) / 1000),
      iniciadoEn: new Date(ARRANQUE).toISOString(),
      hora: new Date().toISOString(),
      proveedores: {
        total: red?.total ?? 0,
        porCapa: red?.porCapa ?? {},
        // estado/latencia/tasa de éxito/última comprobación por conector
        detalle: (red?.conectores ?? []).map((c) => ({
          id: c.id,
          nombre: c.nombre,
          capa: c.capa,
          dominio: c.dominio,
          vivo: c.vivo,
          fiabilidad: c.fiabilidad,
          consultas: c.consultas,
          ultimoMs: c.ultimoMs ?? null,
          ultimoError: c.ultimoError ?? null,
        })),
        circuitBreakers: circuitos.map((c) => ({
          id: c.id,
          circuito: c.circuito,
          fallosSeguidos: c.fallosSeguidos,
          consultas: c.consultas,
          tasaExito: Math.round(c.tasaExito * 100) / 100,
          ultimoMs: c.ultimoMs,
          ...(c.ultimoError ? { ultimoError: c.ultimoError } : {}),
        })),
      },
      memoria: {
        rssMB: Math.round((memoria.rss / 1024 / 1024) * 10) / 10,
        heapMB: Math.round((memoria.heapUsed / 1024 / 1024) * 10) / 10,
        // límites anti-basura del pliego §4
        dominiosRegistrados: totalDominios(),
        episodiosRegistrados: memoriaEpisodios.registros,
        limiteEpisodios: memoriaEpisodios.limite,
      },
      memoriaEpisodios,
      estadosFuente: resumenEstados(),
      estadisticas: stats,
    },
    "no-store"
  );
}

/* ═══════════════════════════════════════════════════════════
 * GET /api/v2/buscar?q= — etapas A-G + tiempos + trazas
 * ═══════════════════════════════════════════════════════════ */
export async function buscarV2(sp: URLSearchParams): Promise<Response> {
  const q = (sp.get("q") || "").trim().slice(0, 120);
  if (!q) return mal("falta q");
  const forzarTodas = sp.get("forzar") === "1";
  const idioma = sp.get("idioma") === "sub" ? ("sub" as const) : sp.get("idioma") === "latino" ? ("latino" as const) : undefined;
  const r = await descubrirPorEtapas(q, { idioma, forzarTodas });
  return json(
    {
      ok: true,
      data: {
        q,
        resultados: r.resultados.map((p) => ({
          titulo: p.tarjeta.titulo,
          slug: p.tarjeta.slug,
          portada: p.tarjeta.portada,
          idioma: p.tarjeta.idioma,
          tipo: p.tarjeta.tipo,
          totalEpisodios: p.tarjeta.totalEpisodios ?? 0,
          disponible: p.tarjeta.disponible ?? (p.tarjeta.fuentes?.length ?? 0) > 0,
          score: p.score,
          fuentes: (p.tarjeta.fuentes ?? []).slice(0, 6).map((f) => ({
            fuente: f.fuente,
            nombre: f.nombre,
            url: f.url ?? "",
            idioma: f.idioma,
          })),
        })),
        conFuentes: r.conFuentes,
        etapas: r.etapas,
        ms: r.ms,
      },
      ms: r.ms,
    },
    200,
    "no-store"
  );
}

/* ═══════════════════════════════════════════════════════════
 * GET /api/v2/resolver?slug&ep&idioma — fuentes VERIFICADAS
 * ordenadas + respaldos + tiempo total (pliego §6)
 * ═══════════════════════════════════════════════════════════ */
export async function resolverV2(sp: URLSearchParams, req: Request): Promise<Response> {
  if (!limitadorPorIp.permitir(ipDeCabeceras(req.headers))) {
    return mal(MSJ_RATE_LIMIT, 429);
  }
  const slug = (sp.get("slug") || "").trim();
  const ep = parseInt(sp.get("ep") || "0", 10);
  const idioma = sp.get("idioma") === "sub" ? "sub" : "latino";
  const temporada = Math.max(1, parseInt(sp.get("temporada") || "1", 10) || 1);
  if (!slug || ep < 1) return mal("parámetros inválidos (slug, ep)");
  const t0 = Date.now();

  // 1) LA CARRERA: ganador verificado + respaldos (motor 2.1.2 intacto)
  const carrera = await resolverConCarrera(slug, ep, idioma);
  const candidatos: ServidorVideo[] = [];
  if (carrera.ganador) candidatos.push(carrera.ganador);
  candidatos.push(...(carrera.respaldos ?? []));

  // 2) Estados INDEPENDIENTES por fuente (pliego §3): cada candidato
  //    se registra con su estado real y razón exacta de fallo.
  //    El ganador/respaldos ya vienen verificados por magic bytes
  //    del motor — se marca "verificada"/"sesion-lista".
  const fuentes: unknown[] = [];
  for (const s of candidatos.slice(0, 8)) {
    const id = idEstadoFuente(s.url, slug, ep);
    marcarDescubierta({
      url: s.url, slug, episodio: ep, temporada,
      idioma: s.idioma ?? idioma, proveedorOrigen: s.fuente,
    });
    if (s.verificado) {
      actualizarEstadoFuente(id, {
        estado: "sesion-lista",
        idiomaConfirmado: s.idioma === "latino" ? "latino" : s.idioma === "sub" ? "sub" : "desconocido",
        formato: s.formato ?? s.tipo,
        tamanoBytes: s.tamanoTotal ?? null,
        latenciaMs: s.msVerificacion ?? s.ms ?? null,
      });
    } else {
      const r = await verificarEstadoFuente({
        url: s.url,
        referer: s.idioma ? undefined : undefined,
        etiquetaIdioma: s.idioma,
      });
      actualizarEstadoFuente(id, {
        estado: r.estadoFinal,
        razonFallo: r.razonFallo,
        formato: r.formato,
        tamanoBytes: r.tamanoBytes,
        latenciaMs: r.latenciaMs,
      });
    }
    const estado = estadosDeEpisodio(slug, ep).find((x) => x.id === id);
    fuentes.push({
      sourceId: id,
      servidor: s.servidor,
      tipo: s.tipo,
      url: s.url,
      streamUrl: s.streamUrl,
      idioma: s.idioma ?? idioma,
      estado: estado?.estado ?? "descubierto",
      razonFallo: estado?.razonFallo ?? null,
      formato: estado?.formato ?? null,
      tamanoBytes: estado?.tamanoBytes ?? null,
      latenciaMs: estado?.latenciaMs ?? null,
      fechaVerificacion: estado?.fechaVerificacion ?? null,
      verificado: Boolean(s.verificado),
      proveedor: s.fuente,
    });
  }

  // 3) si la carrera no trajo ganador NI respaldos: pool crudo con
  //    verificación real (§6-7: una página no es un vídeo; aquí se
  //    comprueba). Si el pool trae una fuente verificada, se corona
  //    como ganador para que el reproductor la use directamente.
  let poolInfo = { servidores: 0, verificadas: 0 };
  if (fuentes.length === 0) {
    const r = await servidoresUnificados(slug, ep, { ...(idioma === "latino" ? { garantizarLatino: true } : {}) });
    const servidores: ServidorVideo[] = r.data?.servidores ?? [];
    poolInfo.servidores = servidores.length;
    // verificar los primeros 4 en lotes (0.1 CPU) con estados reales
    const lote = servidores.slice(0, 4);
    const verificaciones = await Promise.allSettled(
      lote.map(async (s) => {
        const id = idEstadoFuente(s.url, slug, ep);
        marcarDescubierta({ url: s.url, slug, episodio: ep, temporada, idioma: s.idioma ?? idioma, proveedorOrigen: s.fuente });
        const v = await verificarEstadoFuente({ url: s.url, etiquetaIdioma: s.idioma });
        actualizarEstadoFuente(id, {
          estado: v.estadoFinal,
          razonFallo: v.razonFallo,
          formato: v.formato,
          tamanoBytes: v.tamanoBytes,
          latenciaMs: v.latenciaMs,
        });
        return { s, v, id };
      })
    );
    for (const res of verificaciones) {
      if (res.status !== "fulfilled" || !res.value) continue;
      const { s, v, id } = res.value;
      fuentes.push({
        sourceId: id,
        servidor: s.servidor,
        tipo: s.tipo,
        url: s.url,
        streamUrl: s.streamUrl,
        idioma: s.idioma ?? idioma,
        estado: v.estadoFinal,
        razonFallo: v.razonFallo,
        formato: v.formato,
        tamanoBytes: v.tamanoBytes,
        latenciaMs: v.latenciaMs,
        fechaVerificacion: null,
        verificado: v.estadoFinal === "verificada" || v.estadoFinal === "sesion-lista",
        proveedor: s.fuente,
      });
    }
    poolInfo.verificadas = fuentes.filter((f) => ((f as { verificado?: boolean }).verificado)).length;
  }

  // 4) ordenar: verificadas/sesion-lista primero, luego estado
  const orden = (e: string): number =>
    e === "sesion-lista" ? 0 : e === "verificada" ? 1 : e === "compatible" ? 2 : e === "fuente-encontrada" ? 3 : 4;
  (fuentes as { estado?: string }[]).sort((a, b) => orden(a.estado ?? "") - orden(b.estado ?? ""));

  const ms = Date.now() - t0;
  return json(
    {
      ok: Boolean(carrera.ok) || fuentes.length > 0,
      data: {
        slug,
        episodio: ep,
        temporada,
        idioma,
        ganador: carrera.ganador
          ? {
              servidor: carrera.ganador.servidor,
              tipo: carrera.ganador.tipo,
              url: carrera.ganador.url,
              streamUrl: carrera.ganador.streamUrl,
              verificado: true,
              formato: carrera.ganador.formato ?? null,
              tamanoTotal: carrera.ganador.tamanoTotal ?? null,
              idioma: carrera.ganador.idioma ?? idioma,
              proveedor: carrera.ganador.fuente,
            }
          : /* 2.2 · la carrera no ganó nadie, pero el pool crudo sí
             * verificó una fuente (p. ej. tras POST /fallo que castigó
             * al ganador anterior): se corona la mejor del pool. */
            (() => {
              const mejor = (fuentes as { estado?: string; verificado?: boolean; servidor?: string; tipo?: string; url?: string; streamUrl?: string; formato?: string; idioma?: string; proveedor?: string }[]).find((f) => f.verificado);
              return mejor
                ? {
                    servidor: mejor.servidor,
                    tipo: mejor.tipo,
                    url: mejor.url,
                    streamUrl: mejor.streamUrl,
                    verificado: true,
                    formato: mejor.formato ?? null,
                    tamanoTotal: null,
                    idioma: mejor.idioma ?? idioma,
                    proveedor: mejor.proveedor,
                  }
                : null;
            })(),
        fuentes,
        respaldos: fuentes.slice(1).length,
        tiempo: {
          totalMs: ms,
          carreraMs: carrera.ms,
          msGanador: carrera.msGanador,
        },
        caliente: carrera.caliente,
        participantes: carrera.participantes,
        idiomas: carrera.idiomas ?? { latino: 0, sub: 0 },
        ...(fuentes.length === 0 ? { nota: "sin fuentes verificadas ahora mismo (honesto: no se inventan)" } : {}),
      },
      ms,
    },
    200,
    carrera.caliente ? "public, max-age=300" : "no-store"
  );
}

/* ═══════════════════════════════════════════════════════════
 * POST /api/v2/fallo — invalida una fuente en memoria
 * body: { url, slug, ep, razon }
 * ═══════════════════════════════════════════════════════════ */
export async function falloV2(req: Request): Promise<Response> {
  let cuerpo: { url?: string; slug?: string; ep?: number; episodio?: number; razon?: string; idioma?: string } = {};
  try {
    cuerpo = (await req.json()) as typeof cuerpo;
  } catch {
    return mal("cuerpo JSON inválido (url, slug, ep, razon)");
  }
  const url = (cuerpo.url || "").trim();
  const slug = (cuerpo.slug || "").trim();
  const ep = parseInt(String(cuerpo.episodio ?? cuerpo.ep ?? "0"), 10);
  const razon = (cuerpo.razon || "sin razón reportada").slice(0, 300);
  if (!url || !slug || ep < 1) return mal("faltan url/slug/ep");
  // 1) registrar fallo en la memoria de fuentes (baja fiabilidad)
  //    + CASTIGO de la carrera: si la URL ya falló una vez en esta
  //    ventana, queda en cache negativo y NO vuelve a competir —
  //    así la re-resolución devuelve OTRA fuente, no la misma.
  invalidarPorFallo({ url, slug, episodio: ep, razon });
  const { castigoCarreraNegativo } = await import("./carrera");
  castigoCarreraNegativo(url);
  // 2) invalidar el estado independiente de la fuente
  const invalidado = invalidarEstadoFuente(url, slug, ep, razon);
  // 3) invalidar las cachés del episodio (carrera + playback)
  //    (carga por módulo dinámico: `invalidar` de cache.ts, con alias
  //    cacheInvalidar para no confundir con invalidarPorFallo)
  const cacheMod = await import("./cache");
  const cacheInvalidar = cacheMod.invalidar;
  const { claveCarrera } = await import("./carrera");
  for (const ix of ["latino", "sub"]) cacheInvalidar("carrera-v5", claveCarrera(slug, ep, ix));
  cacheInvalidar("carrera-v4", claveCarrera(slug, ep, "latino"));
  cacheInvalidar("carrera-v4", claveCarrera(slug, ep, "sub"));
  cacheInvalidar("playback-v1", `${slug}|${ep}|1|latino`);
  cacheInvalidar("playback-v1", `${slug}|${ep}|1|sub`);
  // 2.2 · TAMBIÉN el pool de servidores del episodio (servidores-v4
  // y el archivo anti-degradación): si no se limpian, la re-resolución
  // resucita la MISMA URL muerta desde el caché de pool. Se limpia
  // la clave global Y las por-fuente ({fuente}~{slug}#ep), porque
  // el pool consulta ambas.
  const sufijos = [`${slug}#${ep}`, `${slug}|${ep}`];
  for (const suf of sufijos) {
    cacheInvalidar("servidores-v4", suf);
    cacheInvalidar("servidores-mejor-v1", suf);
  }
  cacheInvalidar("servidores-v4"); // por-fuente: {fuente}~{slug}#ep
  cacheInvalidar("servidores-mejor-v1");
  const { cacheVerInvalidar } = await import("./verificacion");
  cacheVerInvalidar(url);
  return ok({
    invalidada: true,
    url,
    slug,
    episodio: ep,
    estadoFuente: invalidado?.estado ?? "descubierto",
    razonRegistrada: razon,
    accion:
      "fuente invalidada en memoria por episodio + dominio castigado + cachés del episodio invalidadas — la próxima resolución priorizará otra fuente",
  });
}

function invalidarEstadoFuente(url: string, slug: string, ep: number, razon: string) {
  const id = idEstadoFuente(url, slug, ep);
  return actualizarEstadoFuente(id, {
    estado: "descubierto",
    razonFallo: `fallo en reproducción: ${razon}`,
  });
}

/* ═══════════════════════════════════════════════════════════
 * GET /api/v2/fuentes?slug&ep — fuentes conocidas con estado
 * ═══════════════════════════════════════════════════════════ */
export async function fuentesV2(sp: URLSearchParams): Promise<Response> {
  const slug = (sp.get("slug") || "").trim();
  const ep = parseInt(sp.get("ep") || "0", 10);
  if (!slug || ep < 1) return mal("faltan slug/ep");
  // estados independientes persistidos (SQLite/RAM)
  const estados = estadosDeEpisodio(slug, ep);
  // memoria por episodio (JSON persistido)
  const memoria = fuentesDeEpisodio(slug, ep);
  const porUrl = new Map(memoria.map((f) => [f.url, f.registro]));
  const fuentes = estados.map((e) => ({
    sourceId: e.id,
    url: e.url,
    estado: e.estado,
    razonFallo: e.razonFallo,
    formato: e.formato,
    tamanoBytes: e.tamanoBytes,
    latenciaMs: e.latenciaMs,
    proveedorOrigen: e.proveedorOrigen,
    fechaVerificacion: e.fechaVerificacion,
    fechaDescubrimiento: e.fechaDescubrimiento,
    idiomaConfirmado: e.idiomaConfirmado,
    historialErrores: e.historialErrores,
    intentos: e.intentos,
    // de la memoria por episodio (si la URL se cruzó)
    ...(porUrl.get(e.url)
      ? {
          util: porUrl.get(e.url)?.util,
          episodioRegistrado: porUrl.get(e.url)?.episodio,
        }
      : {}),
  }));
  // fuentes que SOLO están en memoria (sin estado persistido)
  const idsEstados = new Set(estados.map((e) => e.url));
  for (const { url, registro } of memoria) {
    if (idsEstados.has(url)) continue;
    fuentes.push({
      sourceId: idEstadoFuente(url, slug, ep),
      url,
      estado: registro.util ? "verificada" : "descubierto",
      razonFallo: registro.historialErrores.at(-1) ?? null,
      formato: null,
      tamanoBytes: null,
      latenciaMs: registro.latenciaMs,
      proveedorOrigen: registro.proveedorOrigen,
      fechaVerificacion: registro.fechaVerificacion,
      fechaDescubrimiento: registro.fechaVerificacion,
      idiomaConfirmado: registro.idiomaConfirmado,
      historialErrores: registro.historialErrores,
      intentos: registro.historialErrores.length,
      util: registro.util,
      episodioRegistrado: registro.episodio,
    });
  }
  return ok(
    {
      slug,
      episodio: ep,
      total: fuentes.length,
      porEstado: Object.fromEntries(ESTADOS_FUENTE.map((e) => [e, fuentes.filter((f) => f.estado === e).length])),
      fuentes,
    },
    "no-store"
  );
}
