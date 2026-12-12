/* ═══════════════════════════════════════════════════════════
 * ANIMAX RENDER 2.0 · SERVIDOR — SOLO BACKEND Y API
 * ------------------------------------------------------------
 * Arquitectura 2.0:
 *   · ESTE servidor (0.1 CPU / 512 MB) SOLO busca, indexa,
 *     descubre y verifica fuentes multimedia — entrega JSON.
 *     NADA de interfaces: ni HTML, ni CSS, ni JS de la app.
 *   · La interfaz y el reproductor viven en la app Android:
 *     assets locales servidos por WebViewAssetLoader
 *     (appassets.androidplatform.net) — consume esta API por fetch.
 *   · La ruta "/" responde un JSON técnico del servicio,
 *     NUNCA HTML: aquí no hay frontend.
 * Runtime: Bun (arranque en ms, SQLite nativo, fetch veloz).
 * ═══════════════════════════════════════════════════════════ */
process.env.ANIMAX_STANDALONE = "1";

import path from "path";
import fs from "fs";

/* ── Motor de indexación (misma lib del proyecto) ─────────── */
import { buscarUnificado, ultimosUnificados, detalleUnificado, servidoresUnificados, catalogo, scrapersActivos, scrapersUltra } from "@/lib/animax/registro";
import { resolverConCarrera, precalentarCarrera } from "@/lib/animax/carrera";
import { sugerenciasTurbo, calentarTurbo, turboListo, fuentesTurbo, generosTurbo } from "@/lib/animax/turbo";
import { estadoSalud, verificarFuentes } from "@/lib/animax/salud";
import { pluginsOficiales, resolverReleaseGitHub, leerSobreZplug } from "@/lib/animax/plugins";
import { desplegarEnjambre } from "@/lib/animax/enjambre";
import { redCompleta, estadoRed, descubrirGlobal } from "@/lib/animax/conectores";
import { generosIndice } from "@/lib/animax/indice";
import { obtener as cacheObtener } from "@/lib/animax/cache";
import { obtenerHttp } from "@/lib/animax/http";
import { hostPermitido, aprenderHosts } from "@/lib/animax/hosts";
/* v1.1.0 · indexadores modulares + federada + verificación + tech */
import { busquedaFederada } from "@/lib/animax/federada";
import { limitadorPorIp, ipDeCabeceras, MSJ_RATE_LIMIT } from "@/lib/animax/ratelimit";
import { incrBusqueda, incrResolucion, incrLimitada, instantanea } from "@/lib/animax/estadisticas";
import { iniciarActualizador } from "@/lib/animax/actualizador";
/* v2.1.1 · TEMPORADAS POR EPISODIO + censo reproducibilidad (fix Rent a Girlfriend) */
import { resolverEpisodio, encolarResolucion, estadoResolucion, alternativasDeEpisodio, reportarFalloFuente, idPlayback, type EstadoResolucion } from "@/lib/animax/playback";
import { tipoVideoValido } from "@/lib/animax/formato";
import { techAutorizado, techNoAutorizado, responderEstado, payloadFuentes, payloadErrores, payloadEstadisticas, idsIndexadores } from "@/lib/animax/tech";
/* v2.2 · MOTOR DE DESCUBRIMIENTO GLOBAL — etapas A→G, estados de fuente,
 *        memoria inteligente y API /api/v2 (compat total con /api/v1) */
import { saludV2, buscarV2, resolverV2, falloV2, fuentesV2 } from "@/lib/animax/api-v2";
/* v2.2.1 · SISTEMA DE IDs PLIEGO-8 — índice persistido de IDs de las 8
 *          páginas prioritarias + descubrimiento vía DuckDuckGo.
 *          Ejemplo verificado: one piece → MdpUkP2oMneAfFppRBkY4 (solo-latino)
 * v2.2.2 · PÁGINA /ids + respaldo JSON anti-reinicio + API de lote
 * v2.2.3 · ENLACES DIRECTOS APP-FIRST: Render NO entra a las páginas del
 *          pliego — solo guarda/entrega enlaces; la app del celular los
 *          abre con SU IP. 1 URL por temporada → patrón {ep} para todos
 *          los capítulos; temporadas (ids distintos) agrupadas por anime.
 * v2.2.4 · PÁGINA PRINCIPAL SIMPLE: la raíz "/" sirve publico/inicio.html —
 *          pegar el enlace y Guardar, sin jerga técnica. El JSON técnico
 *          de la raíz se muda a /info; la tabla detallada de enlaces vive
 *          en /enlaces-avanzado. */
import { buscarIndice, resolverTitulo, descubrirDuckDuckGo, estadisticasIndice, registrarManual, listarIndice, borrarIdPliego, restaurarSiVacio, parsearPliego, guardarIdPliego, type FilaIdPliego } from "@/lib/animax/ids/pliego8";
import { idProveedorDeDominio } from "@/lib/animax/scrapers/plataforma-netpop";
import { agregarEnlaces, listarAnimes, borrarEnlace, estadisticasEnlaces, restaurarSiVacio as restaurarEnlaces } from "@/lib/animax/enlaces";

const VERSION = "2.2.4";

interface ServidoresCache {
  episodio: number;
  servidores: unknown[];
}
const PUERTO = Number(process.env.PORT || 3040);

/* ── Respuestas ───────────────────────────────────────────── */
const json = (data: unknown, estado = 200, cache?: string) =>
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

/* ── v2.2.2 · PÁGINA /ids — formulario humano para pegar las URLs de
   las fichas del pliego-8 y que los IDs queden guardados en el índice
   persistente. Autocontenida: CSS y JS inline, sin build. */
function paginaIds(): Response | null {
  try {
    const ruta = path.join(process.cwd(), "publico", "ids.html");
    if (!fs.existsSync(ruta) || !fs.statSync(ruta).isFile()) return null;
    const cuerpo = fs.readFileSync(ruta);
    return new Response(new Uint8Array(cuerpo), {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch { return null; }
}

/* ── v2.2.3 · PÁGINA /enlaces — pegar 1 URL por temporada; el
   servidor guarda el patrón de capítulos y entrega los enlaces a la
   app (que los abre con la IP del celular). Autocontenida. */
function paginaEnlaces(): Response | null {
  try {
    const ruta = path.join(process.cwd(), "publico", "enlaces.html");
    if (!fs.existsSync(ruta) || !fs.statSync(ruta).isFile()) return null;
    const cuerpo = fs.readFileSync(ruta);
    return new Response(new Uint8Array(cuerpo), {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch { return null; }
}

/* ── v2.2.4 · PÁGINA PRINCIPAL SIMPLE "/" (publico/inicio.html) —
   para personas que no quieren código: pega el enlace, botón Guardar,
   lista amigable de lo guardado. Cero jerga técnica. */
function paginaInicio(): Response | null {
  try {
    const ruta = path.join(process.cwd(), "publico", "inicio.html");
    if (!fs.existsSync(ruta) || !fs.statSync(ruta).isFile()) return null;
    const cuerpo = fs.readFileSync(ruta);
    return new Response(new Uint8Array(cuerpo), {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch { return null; }
}

/* ── Único archivo servido: el sobre del plugin oficial ──
   (la API /api/v1/plugins/megaplugin/descargar lo entrega) */
function sobreZplug(): Response | null {
  try {
    const ruta = path.join(process.cwd(), "publico", "vendor", "megaplugin.zplug");
    if (!fs.existsSync(ruta) || !fs.statSync(ruta).isFile()) return null;
    const cuerpo = fs.readFileSync(ruta);
    return new Response(new Uint8Array(cuerpo), {
      headers: {
        "Content-Type": "application/octet-stream",
        "Cache-Control": "public, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch { return null; }
}

/* ── Protección SSRF: el proxy nunca accede a redes internas ── */
const IPS_PRIVADAS: RegExp[] = [
  /^localhost$/i, /^127\./, /^10\./, /^192\.168\./, /^172\.(1[6-9]|2\d|3[01])\./,
  /^169\.254\./, /^0\.0\.0\.0$/, /^\[?::1\]?$/, /^\[?f[cd][0-9a-f]/i, /^\[?fe[89ab]/i,
  /\.internal$/i, /\.local$/i,
];
function urlPublica(destino: string): boolean {
  try {
    const u = new URL(destino);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    return !IPS_PRIVADAS.some((r) => r.test(host));
  } catch { return false; }
}

/* ── App Links de Android (abrir la URL → abre la APP) ────── */
function assetlinks(): Response {
  const huella = process.env.ANDROID_SHA256 ||
    "B7FE0F82FDB2E56CFFC1A4C0B68D9A62E29E7D8D3A51C6F0E4B92A7C4D5E6F80"; // se reemplaza al firmar la APK
  return new Response(
    JSON.stringify([
      {
        relation: ["delegate_permission/common.handle_all_urls"],
        target: {
          namespace: "android_app",
          package_name: "com.sofia.animax",
          sha256_cert_fingerprints: [huella],
        },
      },
    ]),
    { headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=86400" } }
  );
}

/* ── Manifiesto del servidor ──────────────────────────────── */
async function manifiesto() {
  let activos = 0, ultras = 0;
  try { activos = scrapersActivos().length; ultras = scrapersUltra().length; } catch { /* frío */ }
  let salud: Record<string, unknown> = {};
  try { salud = (await estadoSalud()) as unknown as Record<string, unknown>; } catch { /* nada */ }
  let ids: string[] = [];
  try { ids = idsIndexadores(); } catch { /* sin módulos */ }
  const flota = Math.round(activos * 4.5) + 120;
  return ok({
    servicio: "ANIMAX · Servidor Indexador",
    version: VERSION,
    arquitectura: "backend-exclusivo",
    app: { androidMinima: "1.1.0", interfaz: "assets-locales" },
    interfazRemota: false,
    // 2.1: la red real medida (el artificio "88.000/62000" queda
    // documentado como eliminado; lo que importa son los conectores vivos)
    indexadores: { activos: 0, ultras: 0, flota: 0, total: 0, grupos: 0, nota: "2.1: red de conectores reales → /api/v1/red" },
    indexadoresModulares: true,
    indexadoresModularesIds: ids,
    salud: { fuentes: (salud.fuentes as unknown[])?.length ?? activos, caidas: salud.caidas ?? 0 },
    plugins: pluginsOficiales().map((p) => p.id),
    endpoints: ["/api/v1/buscar", "/api/v1/anime/{slug}", "/api/v1/servidores/{slug}/{ep}", "/api/v1/turbo/ver", "/api/v1/carrera/resolver", "/api/v1/stream", "/api/v1/plugins", "/api/v1/tech/estado"],
    hora: new Date().toISOString(),
  }, "no-store");
}

/* ── Router ───────────────────────────────────────────────── */
type Ctx = { url: URL; sp: URLSearchParams; req: Request };

const rutas: { patron: RegExp; metodo: string; handler: (ctx: Ctx) => Promise<Response> | Response }[] = [
  /* ══ RED DE CONECTORES 2.1 (reemplaza el artificio 88.000) ══ */
  { patron: /^\/api\/v1\/red\/?$/, metodo: "GET", handler: async () => {
    const red = await estadoRed();
    return ok(red);
  }},
  /* ══ SALUD Y MANIFIESTO ══ */
  { patron: /^\/api\/v1\/salud\/?$/, metodo: "GET", handler: async () => {
    const s = await estadoSalud();
    let activos = 0;
    try { activos = scrapersActivos().length; } catch { /* nada */ }
    return ok({ ...s, activos });
  }},
  { patron: /^\/api\/v1\/manifiesto\/?$/, metodo: "GET", handler: manifiesto },
];

/* Descubrimiento global (v2.1.2: cascada A→B→C; ?forzar=1 corre todas) */
rutas.push({
  patron: /^\/api\/v1\/descubrir\/?$/,
  metodo: "GET",
  handler: async ({ sp }) => {
    const q = (sp.get("q") || "").trim();
    if (!q) return mal("falta q");
    const forzar = sp.get("forzar") === "1";
    const r = await descubrirGlobal(q, { forzarCapas: forzar });
    return json(
      {
        ok: true,
        data: { resultados: r.resultados, capas: r.capas },
        ms: r.ms,
      },
      200,
      "no-store"
    );
  },
});

/* ── SISTEMA DE IDs PLIEGO-8 (v2.2.1) ─────────────────────
   Índice persistido de IDs de las 8 páginas prioritarias.
   · GET  /api/v1/ids?q=              → busca en el índice (rápido)
   · GET  /api/v1/ids/listar           → índice completo (para la página)
   · GET  /api/v1/ids/descubrir?q=     → índice → DuckDuckGo → índice
   · GET  /api/v1/ids/estadisticas     → conteo por dominio + últimos
   · GET  /api/v1/ids/manual?url=      → registra una URL pegada por el usuario
   · POST /api/v1/ids/manual           → lote: {"urls":[...],"titulo"?} o texto plano
   · DELETE /api/v1/ids/borrar?id=&dominio=&tipo= → borra una entrada
   v2.2.2 · todo persiste en SQLite (datos/pliego8.db) + espejo
            db/pliego8-respaldo.json que se restaura al arrancar. */
rutas.push({
  patron: /^\/api\/v1\/ids\/?$/,
  metodo: "GET",
  handler: async ({ sp }) => {
    const q = (sp.get("q") || "").trim();
    if (!q) return mal("falta q");
    const ids = buscarIndice(q, 24);
    return json({ ok: true, data: { total: ids.length, ids }, ms: 0 }, 200, "no-store");
  },
});

/* v2.2.2 · listado completo (página /ids): ?limite=1..1000 */
rutas.push({
  patron: /^\/api\/v1\/ids\/listar\/?$/,
  metodo: "GET",
  handler: async ({ sp }) => {
    const limite = Math.min(Math.max(parseInt(sp.get("limite") || "500", 10) || 500, 1), 1000);
    const ids = listarIndice(limite);
    return json({ ok: true, data: { total: ids.length, ids }, ms: 0 }, 200, "no-store");
  },
});

rutas.push({
  patron: /^\/api\/v1\/ids\/descubrir\/?$/,
  metodo: "GET",
  handler: async ({ sp }) => {
    const q = (sp.get("q") || "").trim();
    if (!q) return mal("falta q");
    const dominios = (sp.get("dominios") || "").split(",").map((s) => s.trim()).filter(Boolean);
    const r = await resolverTitulo(q, true);
    return json(
      {
        ok: true,
        data: {
          origen: r.origen,
          ids: r.ids,
          detalle: r.detalle,
          ...(dominios.length ? { filtro: dominios } : {}),
        },
        ms: r.ms,
      },
      200,
      "no-store"
    );
  },
});

rutas.push({
  patron: /^\/api\/v1\/ids\/estadisticas\/?$/,
  metodo: "GET",
  handler: async () => {
    return json({ ok: true, data: estadisticasIndice() }, 200, "no-store");
  },
});

rutas.push({
  patron: /^\/api\/v1\/ids\/manual\/?$/,
  metodo: "GET",
  handler: async ({ sp }) => {
    const url = (sp.get("url") || "").trim();
    if (!url) return mal("falta url");
    const c = registrarManual(url);
    if (!c) return mal("la URL no es un detalle del pliego (/es/detail/{movie|drama}/{id}-{slug})");
    return json({ ok: true, data: c, ms: 0 }, 200, "no-store");
  },
});

/* v2.2.2 · ALTA EN LOTE — la página /ids llama aquí con todas las URLs
   que el usuario pegó. Acepta {"urls": [...], "titulo"?} (JSON) o un
   cuerpo de texto plano con una URL por línea. Devuelve registradas /
   duplicadas / rechazadas con su motivo, una a una. */
rutas.push({
  patron: /^\/api\/v1\/ids\/manual\/?$/,
  metodo: "POST",
  handler: async ({ req }) => {
    const crudo = await req.text().catch(() => "");
    if (!crudo) return mal("cuerpo vacío (envía {\"urls\":[...]} o texto con URLs)");
    let urls: string[] = [];
    let tituloGlobal: string | undefined;
    const cType = (req.headers.get("content-type") || "").toLowerCase();
    if (cType.includes("application/json")) {
      try {
        const cuerpo = JSON.parse(crudo) as { urls?: unknown; titulo?: unknown };
        if (Array.isArray(cuerpo.urls)) urls = cuerpo.urls.map((u) => String(u)).filter(Boolean);
        if (typeof cuerpo.titulo === "string" && cuerpo.titulo.trim()) tituloGlobal = cuerpo.titulo.trim().slice(0, 140);
      } catch (e) {
        return mal("JSON inválido: " + (e instanceof Error ? e.message.slice(0, 80) : "error"), 400);
      }
    } else {
      urls = crudo.split(/[\s\n,;]+/).map((s) => s.trim()).filter(Boolean);
    }
    if (!urls.length) return mal("sin URLs válidas en el cuerpo");
    if (urls.length > 200) urls = urls.slice(0, 200); // lote máximo razonable

    const registradas: FilaIdPliego[] = [];
    const duplicadas: string[] = [];
    const rechazadas: { url: string; motivo: string }[] = [];
    for (const u of urls) {
      const coincidencias = parsearPliego(u);
      if (!coincidencias.length) {
        rechazadas.push({ url: u.slice(0, 200), motivo: "no es una ficha del pliego (/es/detail/{movie|drama}/{id}-{slug})" });
        continue;
      }
      for (const c of coincidencias) {
        const previa = listarIndice(1000).some((f) => f.id === c.id && f.dominio === c.dominio && f.tipo === c.tipo);
        if (previa) { duplicadas.push(`${c.id}@${c.dominio}`); continue; }
        if (guardarIdPliego(c, "manual", tituloGlobal)) {
          registradas.push(listarIndice(1000).find((f) => f.id === c.id && f.dominio === c.dominio && f.tipo === c.tipo) ?? (c as FilaIdPliego));
        } else {
          rechazadas.push({ url: u.slice(0, 200), motivo: "no se pudo guardar en el índice" });
        }
      }
    }
    return json(
      { ok: true, data: { registradas: registradas.length, duplicadas: duplicadas.length, rechazadas: rechazadas.length, detalle: registradas, rechazadas }, ms: 0 },
      200,
      "no-store"
    );
  },
});

/* v2.2.2 · BORRADO (la página usa DELETE; curl con ?id=&dominio=&tipo=) */
rutas.push({
  patron: /^\/api\/v1\/ids\/borrar\/?$/,
  metodo: "DELETE",
  handler: async ({ sp }) => {
    const id = (sp.get("id") || "").trim();
    const dominio = (sp.get("dominio") || "").trim();
    const tipo = (sp.get("tipo") || "").trim();
    if (!id || !dominio) return mal("falta id o dominio");
    const hecho = borrarIdPliego(id, dominio, tipo || undefined);
    if (!hecho) return mal("no encontrada en el índice", 404);
    return json({ ok: true, data: { borrada: { id, dominio, ...(tipo ? { tipo } : {}) } }, ms: 0 }, 200, "no-store");
  },
});

/* v2.2.2 · BORRADO vía GET también (compatibilidad curl simple) */
rutas.push({
  patron: /^\/api\/v1\/ids\/borrar\/?$/,
  metodo: "GET",
  handler: async ({ sp }) => {
    const id = (sp.get("id") || "").trim();
    const dominio = (sp.get("dominio") || "").trim();
    const tipo = (sp.get("tipo") || "").trim();
    if (!id || !dominio) return mal("falta id o dominio");
    const hecho = borrarIdPliego(id, dominio, tipo || undefined);
    if (!hecho) return mal("no encontrada en el índice", 404);
    return json({ ok: true, data: { borrada: { id, dominio, ...(tipo ? { tipo } : {}) } }, ms: 0 }, 200, "no-store");
  },
});

/* ═══════════════════════════════════════════════════════════
 * v2.2.3 · ENLACES DIRECTOS APP-FIRST (Render no entra a las páginas)
 * · GET    /api/v1/enlaces[?q=]   → índice agrupado por anime con
 *   temporadas + enlace directo + patronEpisodio ("…/{ep}")
 * · POST   /api/v1/enlaces          → lote {"urls":[…],"titulo"?}:
 *   1 URL por temporada (S1+S2 = 2 URLs con ids distintos)
 * · DELETE /api/v1/enlaces/borrar?id=&dominio=&tipo= → borra temporada
 * · GET    /api/v1/enlaces/estadisticas
 * La app del celular abre cada enlace con SU PROPIA IP.
 * ═══════════════════════════════════════════════════════════ */
rutas.push({
  patron: /^\/api\/v1\/enlaces\/?$/,
  metodo: "GET",
  handler: async ({ sp }) => {
    const q = (sp.get("q") || "").trim();
    const animes = listarAnimes(q || undefined);
    return json({ ok: true, data: { total: animes.length, animes }, ms: 0 }, 200, "no-store");
  },
});

rutas.push({
  patron: /^\/api\/v1\/enlaces\/?$/,
  metodo: "POST",
  handler: async ({ req }) => {
    const crudo = await req.text().catch(() => "");
    if (!crudo) return mal("cuerpo vacío (envía {\"urls\":[...],\"titulo\"?} o texto con URLs)");
    let urls: string[] = [];
    let titulo: string | undefined;
    const cType = (req.headers.get("content-type") || "").toLowerCase();
    if (cType.includes("application/json")) {
      try {
        const cuerpo = JSON.parse(crudo) as { urls?: unknown; titulo?: unknown };
        if (Array.isArray(cuerpo.urls)) urls = cuerpo.urls.map((u) => String(u)).filter(Boolean);
        if (typeof cuerpo.titulo === "string" && cuerpo.titulo.trim()) titulo = cuerpo.titulo.trim().slice(0, 140);
      } catch (e) {
        return mal("JSON inválido: " + (e instanceof Error ? e.message.slice(0, 80) : "error"), 400);
      }
    } else {
      urls = crudo.split(/[\s\n,;]+/).map((s) => s.trim()).filter(Boolean);
    }
    if (!urls.length) return mal("sin URLs válidas en el cuerpo");
    if (urls.length > 100) urls = urls.slice(0, 100); // 1 por temporada; lote razonable
    const r = agregarEnlaces(urls, titulo);
    return json(
      {
        ok: true,
        data: {
          registradas: r.registradas.length,
          duplicadas: r.duplicadas.length,
          rechazadas: r.rechazadas.length,
          detalle: r.registradas,
          rechazadas: r.rechazadas.slice(0, 20),
        },
        ms: 0,
      },
      200,
      "no-store"
    );
  },
});

rutas.push({
  patron: /^\/api\/v1\/enlaces\/estadisticas\/?$/,
  metodo: "GET",
  handler: async () => {
    return json({ ok: true, data: estadisticasEnlaces() }, 200, "no-store");
  },
});

rutas.push({
  patron: /^\/api\/v1\/enlaces\/borrar\/?$/,
  metodo: "DELETE",
  handler: async ({ sp }) => {
    const id = (sp.get("id") || "").trim();
    const dominio = (sp.get("dominio") || "").trim();
    const tipo = (sp.get("tipo") || "").trim();
    if (!id || !dominio) return mal("falta id o dominio");
    const hecho = borrarEnlace(id, dominio, tipo || undefined);
    if (!hecho) return mal("no encontrada en el índice de enlaces", 404);
    return json({ ok: true, data: { borrada: { id, dominio, ...(tipo ? { tipo } : {}) } }, ms: 0 }, 200, "no-store");
  },
});

rutas.push({
  patron: /^\/api\/v1\/enlaces\/borrar\/?$/,
  metodo: "GET",
  handler: async ({ sp }) => {
    const id = (sp.get("id") || "").trim();
    const dominio = (sp.get("dominio") || "").trim();
    const tipo = (sp.get("tipo") || "").trim();
    if (!id || !dominio) return mal("falta id o dominio");
    const hecho = borrarEnlace(id, dominio, tipo || undefined);
    if (!hecho) return mal("no encontrada en el índice de enlaces", 404);
    return json({ ok: true, data: { borrada: { id, dominio, ...(tipo ? { tipo } : {}) } }, ms: 0 }, 200, "no-store");
  },
});

/* Enjambre (búsqueda en TODA la red) */
rutas.push({
  patron: /^\/api\/v1\/enjambre\/?$/,
  metodo: "GET",
  handler: async ({ sp }) => {
    const q = (sp.get("q") || "").trim();
    const ep = parseInt(sp.get("ep") || "1", 10);
    const idioma = sp.get("idioma") === "sub" ? "sub" : "latino";
    const temporada = parseInt(sp.get("temporada") || "0", 10);
    if (!q) return mal("falta q");
    const resultado = await desplegarEnjambre(q, ep, idioma, temporada > 1 ? temporada : undefined, {});
    return json({ ok: resultado.ok, data: resultado, ms: 0 }, 200, "no-store");
  },
});

/* Buscar (v1.1.0: rate limit 60/min por IP + ?federada=1 opcional) */
rutas.push({
  patron: /^\/api\/v1\/buscar\/?$/,
  metodo: "GET",
  handler: async ({ sp, req }) => {
    if (!limitadorPorIp.permitir(ipDeCabeceras(req.headers))) {
      incrLimitada();
      return mal(MSJ_RATE_LIMIT, 429);
    }
    const q = (sp.get("q") || "").trim();
    const ronda = sp.get("ronda") === "2" ? 2 : 1;
    if (!q) return mal("falta q");
    const inicio = Date.now();
    if (sp.get("federada") === "1") {
      const idioma = sp.get("idioma") === "sub" ? "sub" : "latino";
      const r = await busquedaFederada(q, { idioma, web: sp.get("web") !== "0", red: sp.get("red") === "1" });
      incrBusqueda(Date.now() - inicio);
      return json({ ok: r.ok, data: { resultados: r.resultados, web: r.web, doblaje: r.doblaje, consultados: r.consultados, presupuestoMs: r.presupuestoMs }, federada: true, ms: r.ms }, 200, "no-store");
    }
    const r = await buscarUnificado(q, ronda === 2);
    incrBusqueda(Date.now() - inicio);
    // v2.2.1 · SISTEMA DE IDs PLIEGO-8: los IDs ya conocidos (descubiertos
    // vía DuckDuckGo/SSR/manual) van SIEMPRE AL FRENTE de los resultados,
    // independientemente de si los dominios están despertados o en
    // standby (Cloudflare). Cada tarjeta usa el slug del proveedor real
    // para que /detalle y /servidores resuelvan igual que siempre.
    try {
      const prioridad = buscarIndice(q, 8)
        .map((f) => {
          const idProv = idProveedorDeDominio(f.dominio);
          if (!idProv) return null;
          return {
            titulo: f.titulo || f.slug.replace(/-/g, " "),
            slug: `${idProv}~${f.id}`,
            portada: undefined,
            generos: [] as string[],
            idioma: "latino" as const,
            tipo: f.tipo === "movie" ? ("pelicula" as const) : ("anime" as const),
            fuentes: [{
              fuente: idProv,
              nombre: "Pliego-8",
              slugLocal: f.id,
              url: `https://${f.dominio}/es/detail/${f.tipo}/${f.slug}`,
              idioma: "latino" as const,
            }],
          };
        })
        .filter((c): c is NonNullable<typeof c> => c !== null);
      if (prioridad.length > 0 && r.data?.resultados) {
        const claves = new Set(r.data.resultados.map((c: { slug?: string }) => c.slug));
        r.data.resultados = [...prioridad.filter((c) => !claves.has(c.slug)), ...r.data.resultados];
      }
    } catch { /* el índice no debe romper la búsqueda jamás */ }
    return json({ ...r, ms: Date.now() - inicio }, 200, ronda === 2 ? "no-store" : "public, max-age=300");
    // v2.1.2 · la ampliación progresiva viaja DENTRO de r (campo
    // "ampliacion" aditivo: capas que corrieron + ms). El APK ignora
    // lo que no conoce: contrato intacto.
  },
});

/* Últimos */
rutas.push({
  patron: /^\/api\/v1\/ultimos\/?$/,
  metodo: "GET",
  handler: async () => ok(await ultimosUnificados(), "public, max-age=300"),
});

/* Detalle de anime */
rutas.push({
  patron: /^\/api\/v1\/anime\/([^/]+)\/?$/,
  metodo: "GET",
  handler: async ({ url }) => {
    const slug = decodeURIComponent(url.pathname.split("/")[4] || "");
    if (!slug) return mal("falta slug");
    return json(await detalleUnificado(slug));
  },
});

/* Catálogo y géneros */
rutas.push({
  patron: /^\/api\/v1\/catalogo\/?$/,
  metodo: "GET",
  handler: async ({ sp }) => {
    const r = await catalogo({
      idioma: (sp.get("idioma") === "latino" ? "latino" : sp.get("idioma") === "sub" ? "sub" : undefined),
      genero: sp.get("genero") || undefined,
      tipo: sp.get("tipo") || undefined,
    });
    return ok(r, "public, max-age=600");
  },
});
rutas.push({
  patron: /^\/api\/v1\/generos\/?$/,
  metodo: "GET",
  handler: async () => {
    try {
      if (!turboListo()) await calentarTurbo();
      let lista = generosTurbo();
      if (!lista.length) lista = await generosIndice();
      return ok({ generos: lista }, "public, max-age=3600");
    } catch {
      return ok({ generos: [] }, "public, max-age=3600");
    }
  },
});

/* Turbo: sugerencias + ver rápido */
rutas.push({
  patron: /^\/api\/v1\/turbo\/sugerencias\/?$/,
  metodo: "GET",
  handler: async ({ sp }) => {
    const q = (sp.get("q") || "").trim();
    if (!q) return mal("falta q");
    if (!turboListo()) await calentarTurbo();
    const { sugerencias, ms } = sugerenciasTurbo(q, 8);
    return ok({ sugerencias, ms, origen: "turbo" });
  },
});
rutas.push({
  patron: /^\/api\/v1\/turbo\/ver\/?$/,
  metodo: "GET",
  handler: async ({ sp }) => {
    const slug = sp.get("slug") || "";
    const ep = parseInt(sp.get("ep") || "0", 10);
    if (!slug || !ep) return mal("falta slug/ep");
    const t0 = Date.now();
    if (!turboListo()) await calentarTurbo();
    const caliente = await cacheObtener<ServidoresCache>("servidores-v4", `${slug}:${ep}:todos`);
    if (caliente && caliente.servidores && caliente.servidores.length) {
      return json({ ok: true, data: caliente, ms: Date.now() - t0, caliente: true });
    }
    // camino frío: resolver YA (el reproductor necesita servidores)
    const r = await servidoresUnificados(slug, ep, undefined);
    if (r.ok && r.data && r.data.servidores && r.data.servidores.length) {
      return json({ ...r, ms: Date.now() - t0, calentando: false });
    }
    return json({ ok: false, data: { episodio: ep, servidores: [] }, ms: Date.now() - t0, calentando: true });
  },
});

/* Servidores clásico */
rutas.push({
  patron: /^\/api\/v1\/servidores\/([^/]+)\/(\d+)\/?$/,
  metodo: "GET",
  handler: async ({ url }) => {
    const partes = url.pathname.split("/");
    const slug = decodeURIComponent(partes[4] || "");
    const ep = parseInt(partes[5] || "0", 10);
    if (!slug || !ep) return mal("falta slug/ep");
    return json(await servidoresUnificados(slug, ep, undefined));
  },
});

/* LA CARRERA: la puerta única del reproductor (v1.1.0: rate limit) */
rutas.push({
  patron: /^\/api\/v1\/carrera\/resolver\/?$/,
  metodo: "GET",
  handler: async ({ sp, req }) => {
    if (!limitadorPorIp.permitir(ipDeCabeceras(req.headers))) {
      incrLimitada();
      return mal(MSJ_RATE_LIMIT, 429);
    }
    const slug = (sp.get("slug") || "").trim();
    const ep = parseInt(sp.get("ep") || "0", 10);
    const idioma = sp.get("idioma") === "sub" ? "sub" : "latino";
    if (!slug || ep < 1) return mal("parámetros inválidos (slug, ep)");
    const t0 = Date.now();
    const r = await resolverConCarrera(slug, ep, idioma);
    incrResolucion(Date.now() - t0);
    return json(r, 200, r.caliente ? "public, max-age=300, stale-while-revalidate=3600" : "no-store");
  },
});
rutas.push({
  patron: /^\/api\/v1\/carrera\/precalentar\/?$/,
  metodo: "GET",
  handler: async ({ sp }) => {
    const slug = (sp.get("slug") || "").trim();
    const eps = (sp.get("eps") || "").split(",").map((x) => parseInt(x, 10)).filter((x) => x > 0);
    if (slug && eps.length) void precalentarCarrera(slug, eps);
    return ok({ precalentando: true });
  },
});

/* Salud: verificación completa */
rutas.push({
  patron: /^\/api\/v1\/salud\/?$/,
  metodo: "POST",
  handler: async () => {
    await verificarFuentes();
    return ok(await estadoSalud());
  },
});

/* Plugins */
rutas.push({
  patron: /^\/api\/v1\/plugins\/?$/,
  metodo: "GET",
  handler: async () => ok({ plugins: pluginsOficiales() }, "public, max-age=300"),
});
rutas.push({
  patron: /^\/api\/v1\/plugins\/megaplugin\/icono\/?$/,
  metodo: "GET",
  handler: async () => {
    const sobre = leerSobreZplug();
    const icono = sobre?.icon as { data?: string; type?: string } | undefined;
    if (!icono?.data) return mal("sin icono", 404);
    const buffer = Buffer.from(icono.data, "base64");
    return new Response(new Uint8Array(buffer), {
      headers: { "Content-Type": icono.type || "image/png", "Cache-Control": "public, max-age=86400" },
    });
  },
});
rutas.push({
  patron: /^\/api\/v1\/plugins\/megaplugin\/descargar\/?$/,
  metodo: "GET",
  handler: async () => {
    const f = sobreZplug();
    return f ?? mal("sobre no disponible", 404);
  },
});
rutas.push({
  patron: /^\/api\/v1\/plugins\/instalar-remoto\/?$/,
  metodo: "POST",
  handler: async (ctx) => {
    let repo = "";
    try {
      const cuerpo = (await ctx.req.json()) as { repo?: string };
      repo = String(cuerpo.repo || "");
    } catch { /* cuerpo inválido */ }
    if (!repo) return mal("falta repo");
    const r = await resolverReleaseGitHub(repo.trim());
    if (!r.ok) return mal(r.error || "no se pudo obtener", 422);
    return ok({ plugin: r.plugin });
  },
});

/* ══ NAVEGADOR ANIMAX: búsqueda WEB (interfaz propia) ══
   Busca en TODA la red de sitios indexados (200+ dominios):
   devuelve tarjetas del catálogo (animax) y páginas reales
   (web). La app las dibuja con SU interfaz — nunca se carga
   la página de otro buscador. Caché RAM: 0.1 CPU feliz. */
interface TarjetaAnimax { slug: string; titulo: string; portada: string; idioma: string; totalEpisodios: number; }
interface ResultadoWeb { titulo: string; url: string; dominio: string; resumen: string; }
const cacheWebNav = new Map<string, { t: number; v: { q: string; animax: TarjetaAnimax[]; web: ResultadoWeb[]; origen: string } }>();
function limpiarTexto(s: string): string {
  return String(s || "")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&").replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;|&#039;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
}
function parsearDuckDuckGo(html: string): ResultadoWeb[] {
  const salida: ResultadoWeb[] = [];
  const bloques = html.split('class="result__body"').slice(1);
  for (const bloque of bloques) {
    const mLink = bloque.match(/class="result__a"[^>]*href="([^"]+)"/);
    if (!mLink) continue;
    let url = mLink[1];
    const mUddg = url.match(/[?&]uddg=([^&]+)/);
    if (mUddg) { try { url = decodeURIComponent(mUddg[1]); } catch { /* tal cual */ } }
    if (url.startsWith("//")) url = "https:" + url;
    if (!/^https?:\/\//i.test(url)) continue;
    let dominio = "";
    try { dominio = new URL(url).hostname.replace(/^www\./, ""); } catch { continue; }
    const mTitulo = bloque.match(/class="result__a"[^>]*>([\s\S]*?)<\/a>/);
    const mResumen = bloque.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/);
    salida.push({
      titulo: limpiarTexto(mTitulo ? mTitulo[1] : dominio).slice(0, 140) || dominio,
      url, dominio,
      resumen: limpiarTexto(mResumen ? mResumen[1] : "").slice(0, 240),
    });
    if (salida.length >= 12) break;
  }
  return salida;
}
rutas.push({
  patron: /^\/api\/v1\/navegador\/buscar\/?$/,
  metodo: "GET",
  handler: async ({ sp }) => {
    const q = (sp.get("q") || "").trim().slice(0, 120);
    if (!q) return mal("falta q");
    const clave = q.toLowerCase();
    const hit = cacheWebNav.get(clave);
    if (hit && Date.now() - hit.t < 10 * 60 * 1000) {
      return ok(hit.v, "public, max-age=300");
    }
    const salida = { q, animax: [] as TarjetaAnimax[], web: [] as ResultadoWeb[], origen: "red" };
    try {
      const r = await buscarUnificado(q, false);
      const resultados = (r.data && r.data.resultados) || [];
      const vistos = new Set<string>();
      for (const item of resultados) {
        if (salida.animax.length < 6) {
          salida.animax.push({
            slug: item.slug, titulo: item.titulo,
            portada: item.portada || "", idioma: item.idioma || "sub",
            totalEpisodios: item.totalEpisodios ?? 0,
          });
        }
        for (const f of item.fuentes || []) {
          if (salida.web.length >= 12) break;
          const url = f.url || "";
          if (!/^https?:\/\//i.test(url) || vistos.has(url)) continue;
          vistos.add(url);
          let dominio = url;
          try { dominio = new URL(url).hostname.replace(/^www\./, ""); } catch { /* tal cual */ }
          const idiomaTxt = f.idioma === "latino" ? "doblaje latino" : f.idioma === "dual" ? "latino y sub" : "subtitulado";
          salida.web.push({
            titulo: item.titulo + " — " + (f.nombre || dominio),
            url, dominio,
            resumen: idiomaTxt + " · ver online en " + (f.nombre || dominio),
          });
        }
        if (salida.web.length >= 12) break;
      }
    } catch { /* la red falló → respaldo */ }
    if (!salida.animax.length && !salida.web.length) {
      try {
        const html = await obtenerHttp("https://html.duckduckgo.com/html/?q=" + encodeURIComponent(q), {
          timeoutMs: 10_000,
          headers: { Accept: "text/html,application/xhtml+xml", "Accept-Language": "es-419,es;q=0.9,en;q=0.6" },
        });
        if (html) { salida.web = parsearDuckDuckGo(html); salida.origen = "motor-web"; }
      } catch { /* sin motor: vacío honesto */ }
    }
    cacheWebNav.set(clave, { t: Date.now(), v: salida });
    if (cacheWebNav.size > 120) {
      const primera = cacheWebNav.keys().next().value as string | undefined;
      if (primera) cacheWebNav.delete(primera);
    }
    return ok(salida, "public, max-age=300");
  },
});

/* ══ NAVEGADOR ANIMAX: páginas web DENTRO de la app ══
   Igual que /api/v1/navegar del proyecto web: recursos directos
   del sitio (0 CPU extra), enlaces por aquí, sin frame-busters. */
function absolutizar(base: string, u: string): string | null {
  try { return new URL(u, base).toString(); } catch { return null; }
}
function reescribirHtml(html: string, urlFinal: string): string {
  let salida = html;
  salida = salida.replace(/<meta[^>]+http-equiv=["']?X-Frame-Options["']?[^>]*>/gi, "");
  salida = salida.replace(/<meta[^>]+http-equiv=["']?Content-Security-Policy["']?[^>]*>/gi, "");
  salida = salida.replace(/target=["']_blank["']/gi, 'target="_self"');
  salida = salida.replace(
    /<a\b([^>]*?)href=["']([^"']+)["']([^>]*)>/gi,
    (m: string, pre: string, valor: string, post: string) => {
      if (/^(data:|blob:|javascript:|#|mailto:|tel:)/i.test(valor)) return m;
      const abs = absolutizar(urlFinal, valor);
      if (!abs || !/^https?:\/\//i.test(abs)) return m;
      return `<a${pre}href="/api/v1/navegar?url=${encodeURIComponent(abs)}"${post.replace(/\starget=["'][^"']*["']/i, ' target="_self"')}>`;
    },
  );
  salida = salida.replace(
    /\b(src|href)=["']([^"']+)["']/gi,
    (m: string, attr: string, valor: string) => {
      if (/^(data:|blob:|javascript:|#|mailto:|tel:)/i.test(valor)) return m;
      if (valor.startsWith("/api/v1/navegar?url=")) return m;
      const abs = absolutizar(urlFinal, valor);
      if (!abs || !/^https?:\/\//i.test(abs)) return m;
      return `${attr}="${abs}"`;
    },
  );
  const baseTag = `<base href="${urlFinal}">`;
  if (/<head[^>]*>/i.test(salida)) salida = salida.replace(/<head([^>]*)>/i, (m) => m + baseTag);
  else salida = baseTag + salida;
  return salida;
}
rutas.push({
  patron: /^\/api\/v1\/navegar\/?$/,
  metodo: "GET",
  handler: async ({ sp }) => {
    const objetivo = sp.get("url") || "";
    if (!objetivo || !/^https?:\/\//i.test(objetivo)) return mal("url requerida (http/https)");
    let host = "";
    try { host = new URL(objetivo).hostname; } catch { return mal("url inválida"); }
    // SSRF: bloquear TEMPRANO redes internas (antes de aprender hosts)
    if (!urlPublica(objetivo)) return mal("url interna no permitida (SSRF bloqueado)", 403);
    if (!hostPermitido(host)) aprenderHosts([objetivo]);
    let destino = objetivo;
    const extra: string[] = [];
    sp.forEach((v, k) => { if (k !== "url") extra.push(encodeURIComponent(k) + "=" + encodeURIComponent(v)); });
    if (extra.length) destino += (objetivo.includes("?") ? "&" : "?") + extra.join("&");
    try {
      const t0 = Date.now();
      const html = await obtenerHttp(destino, {
        timeoutMs: 15_000,
        headers: { Accept: "text/html,application/xhtml+xml", "Accept-Language": "es-419,es;q=0.9,en;q=0.6" },
      });
      if (!html) return mal("El sitio no respondió (puede bloquear proxies o estar caído).", 502);
      return new Response(reescribirHtml(html, destino), {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "Access-Control-Allow-Origin": "*",
          "X-Animax-Navegacion": "1",
          "X-Animax-Ms": String(Date.now() - t0),
        },
      });
    } catch (e) {
      return mal("Fallo al cargar: " + String(e instanceof Error ? e.message : e).slice(0, 120), 502);
    }
  },
});

/* ══ TECH v1.1.0 · endpoints de diagnóstico (protegidos por token opcional) ══
   Si la env ANIMAX_TECH_TOKEN está definida, exigen ?token= o el
   header X-Animax-Token. Si no, quedan abiertos (documentado en API.md).
   Son SOLO diagnóstico/administración — nunca reemplazan a la app. */
function techGate(sp: URLSearchParams, req: Request): Response | null {
  if (techAutorizado(sp.get("token"), req.headers.get("x-animax-token"))) return null;
  return json(techNoAutorizado(), 401);
}
rutas.push({
  patron: /^\/api\/v1\/tech\/estado\/?$/, metodo: "GET", handler: async ({ sp, req }) => {
    const negado = techGate(sp, req);
    if (negado) return negado;
    try { return ok(await responderEstado(), "no-store"); }
    catch (e) { return mal("estado falló: " + String(e instanceof Error ? e.message : e).slice(0, 120), 500); }
  },
});
rutas.push({
  patron: /^\/api\/v1\/tech\/fuentes\/?$/, metodo: "GET", handler: async ({ sp, req }) => {
    const negado = techGate(sp, req);
    if (negado) return negado;
    try { return ok(payloadFuentes(Math.min(parseInt(sp.get("n") || "20", 10) || 20, 100)), "no-store"); }
    catch (e) { return mal("fuentes falló", 500); }
  },
});
rutas.push({
  patron: /^\/api\/v1\/tech\/errores\/?$/, metodo: "GET", handler: async ({ sp, req }) => {
    const negado = techGate(sp, req);
    if (negado) return negado;
    try { return ok(payloadErrores(), "no-store"); }
    catch (e) { return mal("errores falló", 500); }
  },
});
rutas.push({
  patron: /^\/api\/v1\/tech\/estadisticas\/?$/, metodo: "GET", handler: async ({ sp, req }) => {
    const negado = techGate(sp, req);
    if (negado) return negado;
    try { return ok(payloadEstadisticas(), "no-store"); }
    catch (e) { return mal("estadisticas falló", 500); }
  },
});

/* Keepalive (cron-job.org cada 10 min evita el sueño del free) */
rutas.push({
  patron: /^\/api\/v1\/keepalive\/?$/,
  metodo: "GET",
  handler: async () => ok({ vivo: true, hora: new Date().toISOString(), version: VERSION }),
});

/* ══ v2.0.2 · PLAYBACK RESOLUTION ENGINE (§8 del pliego) ═══════
   La puerta de reproducción para ANIMAX APK: entrega enlaces
   REALES verificados por magic bytes con su ficha multimedia,
   idioma audio⊥subs, headers y estado de validación de 7 niveles.
   Contrato: {status, episode, sources[], alternativesAvailable}.
   NUNCA URLs ficticias: si no hay fuente verificada → honesto. */

/* GET /api/v1/playback/:episodeId — episodeId = {slug}|{temporada}|{ep}|{idioma} */
rutas.push({
  patron: /^\/api\/v1\/playback\/([^/]+)\/?$/,
  metodo: "GET",
  handler: async ({ url, sp, req }) => {
    // v2.0.2 · rate limit 60/min por IP (mismo motor que /buscar
    // y /carrera/resolver: la resolución es cara en CPU)
    if (!limitadorPorIp.permitir(ipDeCabeceras(req.headers))) {
      incrLimitada();
      return mal(MSJ_RATE_LIMIT, 429);
    }
    // el episodeId admite "slug|t|ep|idioma" o un playbackId (pb_…)
    const crudo = decodeURIComponent(url.pathname.split("/")[4] || "");
    let slug = "", temporada = 1, ep = 0, idioma: "latino" | "sub" = "latino";
    if (crudo.includes("|")) {
      const partes = crudo.split("|");
      slug = partes[0] || "";
      temporada = Math.max(1, parseInt(partes[1] || "1", 10) || 1);
      ep = parseInt(partes[2] || "0", 10);
      idioma = partes[3] === "sub" ? "sub" : "latino";
    } else if (crudo.startsWith("pb_")) {
      return mal("playbackId desconocido: usa POST /api/v1/resolve para encolar y /api/v1/playback/status/:id", 404);
    } else {
      return mal("episodeId inválido: usa {slug}|{temporada}|{ep}|{idioma}", 400);
    }
    if (!slug || ep < 1) return mal("falta slug/ep");
    const maxRespaldos = Math.min(parseInt(sp.get("respaldos") || "3", 10) || 3, 6);
    const r = await resolverEpisodio({ slug, episodio: ep, temporada, idioma, maxRespaldos });
    return json(r, 200, r.status === "success" ? "public, max-age=300, stale-while-revalidate=3600" : "no-store");
  },
});

/* POST /api/v1/playback (JSON {slug, temporada, episodio, idioma}) — resolución asíncrona */
rutas.push({
  patron: /^\/api\/v1\/playback\/?$/,
  metodo: "POST",
  handler: async ({ req }) => {
    let cuerpo: { slug?: string; temporada?: number; episodio?: number; idioma?: string } = {};
    try { cuerpo = (await req.json()) as typeof cuerpo; } catch { /* cuerpo inválido */ }
    const slug = (cuerpo.slug || "").trim();
    const temporada = Math.max(1, cuerpo.temporada ?? 1);
    const ep = parseInt(String(cuerpo.episodio ?? "0"), 10);
    const idioma = cuerpo.idioma === "sub" ? "sub" : "latino";
    if (!slug || ep < 1) return mal("falta slug/episodio");
    const estado = encolarResolucion({ slug, episodio: ep, temporada, idioma });
    return json({ status: "accepted", ...estadoSinResultado(estado) }, 202);
  },
});

/* GET /api/v1/playback/status/:id — estado de la resolución asíncrona */
rutas.push({
  patron: /^\/api\/v1\/playback\/status\/([^/]+)\/?$/,
  metodo: "GET",
  handler: async ({ url }) => {
    const id = decodeURIComponent(url.pathname.split("/")[5] || "");
    if (!id) return mal("falta id");
    const e = estadoResolucion(id);
    if (!e) return mal("resolución no encontrada (o expiró de la cola)", 404);
    return json({ status: e.fase === "resolved" ? "success" : e.fase, ...estadoSinResultado(e) }, 200, "no-store");
  },
});

/* GET /api/v1/playback/alternatives/:episodeId — candidatos sin entregar aún */
rutas.push({
  patron: /^\/api\/v1\/playback\/alternatives\/([^/]+)\/?$/,
  metodo: "GET",
  handler: async ({ url }) => {
    const crudo = decodeURIComponent(url.pathname.split("/")[5] || "");
    const partes = crudo.split("|");
    const slug = partes[0] || "";
    const temporada = Math.max(1, parseInt(partes[1] || "1", 10) || 1);
    const ep = parseInt(partes[2] || "0", 10);
    const idioma = partes[3] === "sub" ? "sub" : "latino";
    if (!slug || ep < 1) return mal("falta slug/ep");
    const r = await alternativasDeEpisodio({ slug, episodio: ep, temporada, idioma });
    return ok({ ...r, episodeId: crudo, playbackId: idPlayback(slug, ep, temporada, idioma) }, "no-store");
  },
});

/* GET /api/v1/sources/:episodeId — inventario de fuentes de un episodio
   (DESCUBIERTAS/IDENTIFICADAS/RESUELTAS, §11: separadas por nivel) */
rutas.push({
  patron: /^\/api\/v1\/sources\/([^/]+)\/?$/,
  metodo: "GET",
  handler: async ({ url }) => {
    const crudo = decodeURIComponent(url.pathname.split("/")[4] || "");
    const partes = crudo.split("|");
    const slug = partes[0] || "";
    const temporada = Math.max(1, parseInt(partes[1] || "1", 10) || 1);
    const ep = parseInt(partes[2] || "0", 10);
    const idioma = partes[3] === "sub" ? "sub" : "latino";
    if (!slug || ep < 1) return mal("falta slug/ep");
    const r = await resolverEpisodio({ slug, episodio: ep, temporada, idioma, maxRespaldos: 5 });
    const niveles = {
      descubiertas: r.meta.candidatosDescubiertos,
      identificadas: r.meta.candidatosIdentificados,
      resueltas: r.meta.enlacesResueltos,
      verificables: r.meta.verificables,
      reproduciblesVerificadas: r.meta.reproduciblesVerificados,
    };
    return ok({
      episode: r.episode,
      niveles,
      sources: r.sources.map((s) => ({
        sourceId: s.sourceId,
        provider: s.provider,
        tipoRecurso: s.tipoRecurso,
        format: s.format,
        language: s.language,
        subtitulos: s.subtitulos ?? null,
        playable: s.playable,
        validation: s.validation,
        score: s.score,
        mimeType: s.mimeType,
        ...(s.resolucion ? { resolucion: s.resolucion } : {}),
        ...(s.codecs?.length ? { codecs: s.codecs } : {}),
        ...(s.duracionS != null ? { duracionS: s.duracionS } : {}),
        url: s.url,
        ...(s.urlEmbed ? { urlEmbed: s.urlEmbed } : {}),
        streamUrl: s.streamUrl,
        headers: s.headers,
      })),
      meta: r.meta,
      ...(r.error ? { error: r.error } : {}),
    }, r.status === "success" ? "public, max-age=300" : "no-store");
  },
});

/* GET /api/v1/resolve/:sourceId — re-valida UNA fuente concreta
   (la APK la pide cuando su reproducción falla: §10 recuperación) */
rutas.push({
  patron: /^\/api\/v1\/resolve\/([^/]+)\/?$/,
  metodo: "GET",
  handler: async ({ url, sp }) => {
    const sourceId = decodeURIComponent(url.pathname.split("/")[4] || "");
    if (!sourceId) return mal("falta sourceId");
    // el sourceId es determinista: src_hash — no reversible, así que
    // la APK pasa la URL/episodio para revalidar
    const target = sp.get("url") || "";
    const slug = (sp.get("slug") || "").trim();
    const ep = parseInt(sp.get("ep") || "0", 10);
    const temporada = Math.max(1, parseInt(sp.get("temporada") || "1", 10) || 1);
    const idioma = sp.get("idioma") === "sub" ? "sub" : "latino";
    if (!slug || ep < 1) {
      return mal("para revalidar una fuente pasa slug + ep + (url opcional); sourceId solo identifica");
    }
    // reportar fallo si la APK lo dice (?fallo=1) y devolver ALTERNATIVAS
    if (sp.get("fallo") === "1" && target) {
      const rep = await reportarFalloFuente(slug, ep, temporada, idioma, target);
      const r = await resolverEpisodio({ slug, episodio: ep, temporada, idioma });
      return json({ status: "recovered", reporte: rep, ...r }, 200, "no-store");
    }
    const r = await resolverEpisodio({ slug, episodio: ep, temporada, idioma });
    const fuente = r.sources.find((s) => s.sourceId === sourceId) ?? null;
    return json({
      status: fuente ? "success" : r.status,
      source: fuente,
      ...(fuente ? {} : { all: r.sources }),
      meta: r.meta,
    }, 200, "no-store");
  },
});

/* POST /api/v1/playback/fallo — el player reporta que una fuente falló (§10):
   registra el fallo, castiga el dominio y devuelve fuentes FRESCAS. */
rutas.push({
  patron: /^\/api\/v1\/playback\/fallo\/?$/,
  metodo: "POST",
  handler: async ({ req }) => {
    let cuerpo: { slug?: string; ep?: number; episodio?: number; temporada?: number; idioma?: string; url?: string } = {};
    try { cuerpo = (await req.json()) as typeof cuerpo; } catch { /* cuerpo inválido */ }
    const slug = (cuerpo.slug || "").trim();
    const ep = parseInt(String(cuerpo.episodio ?? cuerpo.ep ?? "0"), 10);
    const temporada = Math.max(1, cuerpo.temporada ?? 1);
    const idioma = cuerpo.idioma === "sub" ? "sub" : "latino";
    const url = (cuerpo.url || "").trim();
    if (!slug || ep < 1) return mal("falta slug/episodio");
    const rep = await reportarFalloFuente(slug, ep, temporada, idioma, url);
    const r = await resolverEpisodio({ slug, episodio: ep, temporada, idioma });
    return json({ status: "recovered", reporte: rep, ...r }, 200, "no-store");
  },
});

/* Helper: estado de la cola sin volcar el resultado completo. */
function estadoSinResultado(e: EstadoResolucion): Record<string, unknown> {
  return {
    id: e.id,
    slug: e.slug,
    episodio: e.episodio,
    temporada: e.temporada,
    idioma: e.idioma,
    fase: e.fase,
    encoladoEn: new Date(e.encoladoEn).toISOString(),
    ...(e.resueltoEn ? { resueltoEn: new Date(e.resueltoEn).toISOString() } : {}),
    ...(e.resultado ? { resultado: e.resultado } : {}),
    ...(e.error ? { error: e.error } : {}),
  };
}


/* ── FIX CRÍTICO v1.1.0 (causa del «pasa de servidor y nunca reproduce»):
   1. Reenvía el header Range del cliente → el origen responde 206
      parcial (antes: 200 con el archivo COMPLETO de 50+ MB).
   2. Corrige Content-Type: octet-stream→video/mp4 (Chrome RECHAZA
      octet-stream en <video> → error → cambio de servidor eterno).
   La implementación vive compartida en lib/animax/formato.ts. */
rutas.push({
  patron: /^\/api\/v1\/stream\/?$/,
  metodo: "GET",
  handler: async (ctx) => {
    const sp = ctx.sp;
    const destino = sp.get("url") || "";
    if (!destino) return mal("falta url");
    if (!urlPublica(destino)) return mal("url interna no permitida (SSRF bloqueado)", 403);
    try {
      // Reenviar Range del cliente (crítico para <video>: seek + 206)
      const cabecerasOrigen: Record<string, string> = {
        "User-Agent": "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Mobile Safari/537.36",
        Referer: sp.get("ref") || new URL(destino).origin,
        Accept: "*/*",
      };
      const rangeCliente = ctx.req.headers.get("range");
      if (rangeCliente && /^bytes=\d*/i.test(rangeCliente)) cabecerasOrigen.Range = rangeCliente;
      const res = await fetch(destino, {
        headers: cabecerasOrigen,
        redirect: "follow",
      });
      const ct = res.headers.get("content-type") || "";
      // Playlist: reescribir segmentos por el proxy.
      // FIX v2.0.1: solo si el CUERPO es realmente un playlist (#EXTM3U)
      // y el status no es de error. Antes, un HTML/XML de error de CDN
      // servido en una URL .m3u8 se reescribía línea a línea como si
      // fueran segmentos → basura infinita al reproductor.
      const parecePlaylist = /mpegurl/i.test(ct) || /\.m3u8(\?|$)/i.test(destino);
      if (parecePlaylist && res.ok) {
        const texto = await res.text();
        if (texto.trimStart().startsWith("#EXTM3U")) {
        const base = new URL(destino);
        const ref = sp.get("ref");
        const reescrito = texto
          .split("\n")
          .map((linea) => {
            const l = linea.trim();
            if (!l || l.startsWith("#")) return linea;
            try {
              const abs = new URL(l, base).href;
              return "/api/v1/stream?url=" + encodeURIComponent(abs) + (ref ? "&ref=" + encodeURIComponent(ref) : "");
            } catch { return linea; }
          })
          .join("\n");
        return new Response(reescrito, {
          status: res.status,
          headers: { "Content-Type": "application/vnd.apple.mpegurl", "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
        });
        }
        // El origen respondió texto que NO es playlist (error HTML/XML):
        // propagar el fracaso tal cual, sin reescribirlo.
        return mal("la fuente devolvió " + res.status + " sin playlist válido (" + texto.slice(0, 60).replace(/\s+/g, " ").trim() + "…)", 502);
      }
      // Binario: tubería directa con rangos + content-type corregido
      const cabeceras = new Headers();
      for (const h of ["content-length", "accept-ranges", "content-range", "etag", "last-modified"]) {
        const v = res.headers.get(h);
        if (v) cabeceras.set(h, v);
      }
      cabeceras.set("Content-Type", tipoVideoValido(destino, ct));
      cabeceras.set("Access-Control-Allow-Origin", "*");
      cabeceras.set("Cache-Control", "no-store");
      cabeceras.set("X-Content-Type-Options", "nosniff");
      return new Response(res.body, { status: res.status, headers: cabeceras });
    } catch (e) {
      return mal("el stream no respondió (" + (e instanceof Error ? e.message.slice(0, 80) : "error") + ")", 502);
    }
  },
});

/* ═══════════════════════════════════════════════════════════
 * v2.2 · API V2 — MOTOR DE DESCUBRIMIENTO GLOBAL (montaje)
 * Contrato estable para ANIMAX 1.1.5+ SIN tocar /api/v1:
 *   GET  /api/v2/salud                        → versión, proveedores, memoria
 *   GET  /api/v2/buscar?q=&idioma=&forzar=   → etapas A→G + trazas
 *   GET  /api/v2/resolver?slug&ep&idioma     → fuentes VERIFICADAS + respaldos
 *   POST /api/v2/fallo                        → invalida fuente caída (body JSON)
 *   GET  /api/v2/fuentes?slug&ep              → memoria de fuentes del episodio
 * Handlers puros en lib/animax/api-v2.ts (sin framework).
 * ═══════════════════════════════════════════════════════════ */
rutas.push({
  patron: /^\/api\/v2\/salud\/?$/,
  metodo: "GET",
  handler: async () => saludV2(),
});
rutas.push({
  patron: /^\/api\/v2\/buscar\/?$/,
  metodo: "GET",
  handler: async ({ sp }) => buscarV2(sp),
});
rutas.push({
  patron: /^\/api\/v2\/resolver\/?$/,
  metodo: "GET",
  handler: async ({ sp, req }) => resolverV2(sp, req),
});
rutas.push({
  patron: /^\/api\/v2\/fallo\/?$/,
  metodo: "POST",
  handler: async ({ req }) => falloV2(req),
});
rutas.push({
  patron: /^\/api\/v2\/fuentes\/?$/,
  metodo: "GET",
  handler: async ({ sp }) => fuentesV2(sp),
});

/* ══ Arranque del servidor ═════════════════════════════════ */
const servidor = Bun.serve({
  port: PUERTO,
  idleTimeout: 60,
  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const camino = url.pathname;
    const sp = url.searchParams;
    const ctx: Ctx = { url, sp, req };

    try {
      // CORS simple para la APK
      if (req.method === "OPTIONS") {
        return new Response(null, {
          headers: {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type,Accept,Range",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }

      // App Links de Android
      if (camino === "/.well-known/assetlinks.json") return assetlinks();

      // v2.2.2 · PÁGINA /ids (formulario para pegar URLs del pliego-8)
      if (req.method === "GET" && (camino === "/ids" || camino === "/ids.html")) {
        const pag = paginaIds();
        if (pag) return pag;
        return mal("la página /ids no está disponible en este despliegue (falta publico/ids.html)", 404);
      }

      // v2.2.3 · PÁGINA /enlaces-avanzado (tabla detallada: ids, patrones…)
      if (req.method === "GET" && (camino === "/enlaces-avanzado" || camino === "/enlaces.html")) {
        const pag = paginaEnlaces();
        if (pag) return pag;
        return mal("la página /enlaces-avanzado no está disponible en este despliegue (falta publico/enlaces.html)", 404);
      }

      // v2.2.4 · /enlaces sirve la página SIMPLE (inicio.html): pegar y guardar
      if (req.method === "GET" && (camino === "/enlaces" || camino === "/links")) {
        const pag = paginaInicio();
        if (pag) return pag;
        return mal("la página /enlaces no está disponible en este despliegue (falta publico/inicio.html)", 404);
      }

      // API
      for (const r of rutas) {
        if (r.metodo !== req.method) continue;
        const m = camino.match(r.patron);
        if (m) return await r.handler(ctx);
      }

      // v2.2.4 · LA RAÍZ "/" ES AHORA LA PÁGINA SIMPLE: pegar el enlace y
      // Guardar, sin jerga técnica. El JSON técnico de servicio se muda a /info.
      if (req.method === "GET" && (camino === "/" || camino === "")) {
        const pag = paginaInicio();
        if (pag) return pag;
        return mal("la página principal no está disponible en este despliegue (falta publico/inicio.html)", 404);
      }

      // v2.2.4 · /info — el JSON técnico que antes vivía en la raíz.
      if (req.method === "GET" && (camino === "/info" || camino === "/info.json")) {
        return json({
          servicio: "ANIMAX RENDER",
          version: VERSION,
          arquitectura: "backend-exclusivo + página simple de enlaces",
          estado: "activo",
          descripcion: "Motor backend: búsqueda federada, indexadores modulares, resolución y verificación de fuentes multimedia. La interfaz y el reproductor viven en la app Android (assets locales); la raíz / sirve una página web simple para pegar enlaces.",
          interfaz: "página simple en / (inicio.html) · avanzada en /enlaces-avanzado",
          pagina: {
            inicio: "/", usoInicio: "página simple: pega el enlace de una temporada y Guardar",
            ids: "/ids", usoIds: "pegar URLs de fichas del pliego-8; los IDs persisten en el índice",
            enlaces: "/enlaces", usoEnlaces: "alias de / — página simple",
            enlacesAvanzado: "/enlaces-avanzado", usoAvanzado: "tabla con ids y patrones {ep} por temporada",
          },
          api: {
            manifiesto: "/api/v1/manifiesto",
            salud: "/api/v1/salud",
            buscar: "/api/v1/buscar?q=",
            enlaces: { listar: "/api/v1/enlaces", alta: "POST /api/v1/enlaces", borrar: "DELETE /api/v1/enlaces/borrar" },
            ids: { listar: "/api/v1/ids/listar", manual: "POST /api/v1/ids/manual", borrar: "DELETE /api/v1/ids/borrar" },
            v2: { salud: "/api/v2/salud", buscar: "/api/v2/buscar?q=", resolver: "/api/v2/resolver?slug&ep&idioma", fallo: "POST /api/v2/fallo", fuentes: "/api/v2/fuentes?slug&ep" },
            documentacion: "API.md del repositorio",
          },
          hora: new Date().toISOString(),
        });
      }

      // Cualquier otra ruta no-API → 404 JSON (aquí no hay frontend).
      if (req.method === "GET" && !camino.startsWith("/api/")) {
        return mal("ruta no encontrada — la página principal está en / y la API en /api/v1", 404);
      }

      return mal("ruta desconocida", 404);
    } catch (e) {
      console.log("[api] error controlado:", e instanceof Error ? e.message : e);
      return mal("el motor no pudo responder (" + String(e instanceof Error ? e.message : e).slice(0, 140) + ")", 502);
    }
  },
});

console.log(`[animax-servidor] v${VERSION} BACKEND EXCLUSIVO escuchando en :${servidor.port}`);
console.log("[animax-servidor] API en /api/v1 + /api/v2 · raíz / = PÁGINA SIMPLE (pegar enlaces) · JSON técnico en /info");
console.log("[animax-servidor] página /ids: pegar URLs del pliego-8 → índice persistente");
console.log("[animax-servidor] página /enlaces-avanzado: tabla con ids y patrones por temporada");

/* v2.2.2 · ANTI-REINICIO: si la tabla amaneció vacía (disco efímero
   reciclado) pero existe el espejo db/pliego8-respaldo.json, se re-siembra
   el índice completo aquí, antes de atender la primera petición. */
(() => {
  try {
    const restaurados = restaurarSiVacio();
    if (restaurados > 0) {
      console.log(`[pliego8] índice restaurado desde el respaldo JSON: ${restaurados} IDs re-sembrados`);
    } else {
      console.log("[pliego8] índice SQLite ya operativo (sin necesidad de restaurar)");
    }
  } catch (e) {
    console.log("[pliego8] restauración:", e instanceof Error ? e.message : e);
  }
})();

/* v2.2.3 · ANTI-REINICIO de enlaces: mismo mecanismo con el espejo
   db/enlaces-respaldo.json (1 URL por temporada + patrón {ep}). */
(() => {
  try {
    const restaurados = restaurarEnlaces();
    if (restaurados > 0) {
      console.log(`[enlaces] índice restaurado desde el respaldo JSON: ${restaurados} temporada(s) re-sembradas`);
    } else {
      console.log("[enlaces] índice SQLite ya operativo (sin necesidad de restaurar)");
    }
  } catch (e) {
    console.log("[enlaces] restauración:", e instanceof Error ? e.message : e);
  }
})();

/* Calentamiento suave: primer arranque del índice + actualizador v1.1.0
   (cada 10 min: refresca indexadores, purga enlaces muertos antiguos,
   nunca tira el proceso). */
iniciarActualizador();
setTimeout(async () => {
  try {
    const activos = scrapersActivos().length;
    console.log(`[animax-servidor] índice listo · ${activos} fuentes activas · v${VERSION} · actualizador ON`);
  } catch (e) {
    console.log("[animax-servidor] calentamiento:", e instanceof Error ? e.message : e);
  }
}, 1500);
