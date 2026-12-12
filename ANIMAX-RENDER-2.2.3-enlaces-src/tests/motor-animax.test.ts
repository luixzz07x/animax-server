// ═══════════════════════════════════════════════════════════
// ANIMAX 1.1.0 · PRUEBAS DEL MOTOR (bun test, SIN red)
// ------------------------------------------------------------
// Ejecutar desde la raíz del proyecto:
//   bun test tests/motor-animax.test.ts
//
// Cubre: verificación por magic bytes (el caso vidcache), scoring
// explícito de la federada, dedupe reutilizado, tipoVideoValido
// compartido, circuit breaker con reloj inyectable, memoria de
// fuentes (fiabilidad + persistencia) y rate limit 60/min.
// ═══════════════════════════════════════════════════════════

import { describe, test, expect } from "bun:test";
import fs from "fs";
import os from "os";
import path from "path";

import {
  detectarFormato,
  evaluarRespuesta,
  tamanoDeCabeceras,
} from "../lib/animax/verificacion";
import { tipoVideoValido } from "../lib/animax/formato";
import {
  factorCoincidencia,
  factorIdioma,
  factorFrescura,
  factorDisponibilidad,
  factorFiabilidad,
  puntuarResultado,
} from "../lib/animax/federada";
import { deduplicar, ordenarPorRelevancia } from "../lib/animax/dedupe";
import type { AnimeCard } from "../lib/animax/types";
import { CircuitBreaker } from "../lib/animax/indexadores/types";
import {
  fiabilidadDe,
  registrarExito,
  registrarFallo,
  _reiniciarParaPruebas,
  _recargarDesdeDiscoParaPruebas,
  escribirAhora,
  purgarMuertos,
  topPorFiabilidad,
} from "../lib/animax/memoria-fuentes";
import { crearLimitador } from "../lib/animax/ratelimit";

/* ── helpers ───────────────────────────────────────────────── */

function bytesDe(texto: string): Uint8Array {
  const b = new Uint8Array(texto.length);
  for (let i = 0; i < texto.length; i++) b[i] = texto.charCodeAt(i) & 0xff;
  return b;
}

function mp4Bytes(): Uint8Array {
  // caja ftyp: 4 bytes de tamaño + "ftyp" + resto
  const b = new Uint8Array(64);
  b.set([0x00, 0x00, 0x00, 0x20], 0);
  b.set(bytesDe("ftyp"), 4);
  b.set(bytesDe("isom"), 8);
  return b;
}

function webmBytes(): Uint8Array {
  const b = new Uint8Array(32);
  b.set([0x1a, 0x45, 0xdf, 0xa3], 0);
  return b;
}

function tsBytes(): Uint8Array {
  // segmento MPEG-TS: sync byte 0x47 al inicio y en 188
  const b = new Uint8Array(400);
  b[0] = 0x47;
  b[188] = 0x47;
  b[376] = 0x47;
  return b;
}

function tarjeta(over: Partial<AnimeCard> = {}): AnimeCard {
  return {
    titulo: "Naruto",
    slug: "ded:naruto",
    portada: "",
    generos: [],
    idioma: "latino",
    fuentes: [
      { fuente: "tioanime", nombre: "TioAnime", slugLocal: "naruto", idioma: "latino", url: "https://tioanime.com/naruto" },
    ],
    ...over,
  };
}

/* ═══════════════════════════════════════════════════════════
 * 1 · VERIFICACIÓN POR MAGIC BYTES (el corazón de v1.1.0)
 * ═══════════════════════════════════════════════════════════ */

describe("verificacion · detección de formato por magic bytes", () => {
  test("mp4: caja ftyp en bytes 4..8", () => {
    const r = detectarFormato(mp4Bytes());
    expect(r.formato).toBe("mp4");
    expect(r.magicOk).toBe(true);
  });

  test("m3u8: cuerpo empieza con #EXTM3U", () => {
    const r = detectarFormato(bytesDe("#EXTM3U\n#EXT-X-VERSION:3\nseg.ts\n"));
    expect(r.formato).toBe("m3u8");
    expect(r.magicOk).toBe(true);
  });

  test("m3u8 tolera BOM y saltos iniciales", () => {
    const b = new Uint8Array([...[0xef, 0xbb, 0xbf], ...Array.from(bytesDe("#EXTM3U"))]);
    const r = detectarFormato(b);
    expect(r.formato).toBe("m3u8");
  });

  test("webm: EBML 0x1A45DFA3", () => {
    const r = detectarFormato(webmBytes());
    expect(r.formato).toBe("webm");
    expect(r.magicOk).toBe(true);
  });

  test("mpd: contiene <MPD en el primer KB", () => {
    const r = detectarFormato(bytesDe('<?xml version="1.0"?><MPD profiles="urn:mpeg:dash:profile:isoff-live:2011"></MPD>'));
    expect(r.formato).toBe("mpd");
    expect(r.magicOk).toBe(true);
  });

  test("segmento MPEG-TS: sync 0x47 → vídeo válido (contenedor ts)", () => {
    const r = detectarFormato(tsBytes());
    expect(r.formato).toBe("desconocido");
    expect(r.magicOk).toBe(true);
    expect(r.contenedor).toBe("ts");
  });

  test("CASO REAL vidcache: JSON de error NO es vídeo", () => {
    const r = detectarFormato(bytesDe('{"error":"Invalid request (bad handoff)"}'));
    expect(r.magicOk).toBe(false);
    expect(r.formato).toBe("desconocido");
  });

  test("HTML NO es vídeo", () => {
    const r = detectarFormato(bytesDe("<!DOCTYPE html><html><body>404</body></html>"));
    expect(r.magicOk).toBe(false);
  });

  test("cuerpo vacío NO es vídeo", () => {
    const r = detectarFormato(new Uint8Array(0));
    expect(r.magicOk).toBe(false);
  });
});

describe("verificacion · evaluarRespuesta (la respuesta completa)", () => {
  test("EL BUG DE PRODUCCIÓN: 200 + application/json + JSON de error = NO ok", () => {
    const r = evaluarRespuesta(
      200,
      "application/json",
      bytesDe('{"error":"Invalid request (bad handoff)"}'),
      { contentLength: "42" },
      350
    );
    expect(r.ok).toBe(false); // antes: ok=true → ganador muerto coronado
    expect(r.estadoHttp).toBe(200);
    expect(r.ms).toBe(350);
  });

  test("206 + Content-Range + ftyp = mp4 ok con tamaño total", () => {
    const r = evaluarRespuesta(206, "video/mp4", mp4Bytes(), { contentRange: "bytes 0-1024/52428800" }, 120);
    expect(r.ok).toBe(true);
    expect(r.formato).toBe("mp4");
    expect(r.tamanoTotal).toBe(52428800);
  });

  test("HTML de error del CDN con HTTP 200 = NO ok", () => {
    const r = evaluarRespuesta(200, "text/html; charset=utf-8", bytesDe("<html>error</html>"), {}, 80);
    expect(r.ok).toBe(false);
  });

  test("HTTP 403 = NO ok (hotlink bloqueado)", () => {
    const r = evaluarRespuesta(403, "video/mp4", mp4Bytes(), {}, 50);
    expect(r.ok).toBe(false);
    expect(r.estadoHttp).toBe(403);
  });

  test("playlist m3u8 ok (application/vnd.apple.mpegurl)", () => {
    const r = evaluarRespuesta(200, "application/vnd.apple.mpegurl", bytesDe("#EXTM3U\nseg1.ts\n"), {}, 200);
    expect(r.ok).toBe(true);
    expect(r.formato).toBe("m3u8");
  });

  test("segmento .ts con octet-stream ok (contenedor ts)", () => {
    const r = evaluarRespuesta(206, "application/octet-stream", tsBytes(), { contentRange: "bytes 0-1024/900000" }, 90);
    expect(r.ok).toBe(true);
    expect(r.contenedor).toBe("ts");
    expect(r.tamanoTotal).toBe(900000);
  });
});

describe("verificacion · tamanoDeCabeceras", () => {
  test("Content-Range con total", () => {
    expect(tamanoDeCabeceras("bytes 0-1024/123456", null, 206)).toBe(123456);
  });
  test("Content-Range con * (desconocido)", () => {
    expect(tamanoDeCabeceras("bytes 0-1024/*", null, 206)).toBeNull();
  });
  test("200 + Content-Length", () => {
    expect(tamanoDeCabeceras(null, "999", 200)).toBe(999);
  });
  test("206 sin Content-Range → null (el length es del parcial)", () => {
    expect(tamanoDeCabeceras(null, "1025", 206)).toBeNull();
  });
});

/* ═══════════════════════════════════════════════════════════
 * 2 · FORMATO COMPARTIDO (tipoVideoValido, ambas capas)
 * ═══════════════════════════════════════════════════════════ */

describe("formato · tipoVideoValido", () => {
  test("octet-stream en .mp4 → video/mp4 (fix del reproductor)", () => {
    expect(tipoVideoValido("https://cdn.net/v/abc.mp4?tok=1", "application/octet-stream")).toBe("video/mp4");
  });
  test(".m3u8 → HLS siempre", () => {
    expect(tipoVideoValido("https://cdn.net/hls/index.m3u8", "text/plain")).toBe("application/vnd.apple.mpegurl");
    expect(tipoVideoValido("https://cdn.net/x", "application/vnd.apple.mpegurl")).toBe("application/vnd.apple.mpegurl");
  });
  test(".mpd → DASH", () => {
    expect(tipoVideoValido("https://cdn.net/dash/manifest.mpd", null)).toBe("application/dash+xml");
  });
  test("segmento .ts → video/mp2t · .m4s → iso.segment", () => {
    expect(tipoVideoValido("https://cdn.net/seg0.ts", "video/mp2t")).toBe("video/mp2t");
    expect(tipoVideoValido("https://cdn.net/seg1.m4s", "application/octet-stream")).toBe("video/iso.segment");
  });
  test("webm y mkv", () => {
    expect(tipoVideoValido("https://cdn.net/v.webm", "video/webm")).toBe("video/webm");
    expect(tipoVideoValido("https://cdn.net/v.mkv", "")).toBe("video/x-matroska");
  });
  test("video/* válido se respeta (excepto octet-stream)", () => {
    expect(tipoVideoValido("https://cdn.net/v", "video/mp4")).toBe("video/mp4");
  });
  test("sin extensión y octet-stream → mp4 (fallback documentado)", () => {
    expect(tipoVideoValido("https://cdn.net/embed/x", "application/octet-stream")).toBe("video/mp4");
    expect(tipoVideoValido("https://cdn.net/embed/x", null)).toBe("video/mp4");
  });
});

/* ═══════════════════════════════════════════════════════════
 * 3 · SCORING EXPLÍCITO DE LA BÚSQUEDA FEDERADA
 * ═══════════════════════════════════════════════════════════ */

describe("federada · factorCoincidencia (0-40)", () => {
  test("exacta tras normalizar = 40", () => {
    expect(factorCoincidencia("Naruto", "Naruto")).toBe(40);
    expect(factorCoincidencia("naruto shippuden", "Naruto Shippuden (TV)")).toBe(40);
  });
  test("contiene = 25", () => {
    expect(factorCoincidencia("naruto", "naruto shippuden")).toBe(25);
    expect(factorCoincidencia("dragon ball z", "dragon ball")).toBe(25);
  });
  test("parcial por tokens entre 10 y 20", () => {
    const v = factorCoincidencia("one piece", "one piece red");
    expect(v).toBe(25); // "one piece" está contenido → 25
    const p = factorCoincidencia("shingeki kyojin", "shingeki no kyojin final");
    expect(p).toBeGreaterThanOrEqual(10);
    expect(p).toBeLessThanOrEqual(20);
  });
  test("nada en común = 0", () => {
    expect(factorCoincidencia("naruto", "bleach")).toBe(0);
    expect(factorCoincidencia("", "x")).toBe(0);
  });
});

describe("federada · factorIdioma (0-10) y factorFrescura (0-10)", () => {
  test("idioma preferido latino", () => {
    expect(factorIdioma("latino", "latino")).toBe(10);
    expect(factorIdioma("dual", "latino")).toBe(6);
    expect(factorIdioma("sub", "latino")).toBe(0);
  });
  test("idioma preferido sub", () => {
    expect(factorIdioma("sub", "sub")).toBe(10);
    expect(factorIdioma("dual", "sub")).toBe(5);
    expect(factorIdioma("latino", "sub")).toBe(0);
  });
  test("frescura: <1h 10 · <24h 7 · >7d 2 · desconocida 7", () => {
    const ahora = Date.now();
    expect(factorFrescura(ahora - 60_000, ahora)).toBe(10);
    expect(factorFrescura(ahora - 2 * 3600_000, ahora)).toBe(7);
    expect(factorFrescura(ahora - 8 * 24 * 3600_000, ahora)).toBe(2);
    expect(factorFrescura(null, ahora)).toBe(7);
  });
});

describe("federada · factorDisponibilidad y factorFiabilidad", () => {
  test("con fuentes reales = 15 · solo metadatos = 5", () => {
    expect(factorDisponibilidad(tarjeta())).toBe(15);
    expect(factorDisponibilidad(tarjeta({ disponible: false, fuentes: [] }))).toBe(5);
  });
  test("fiabilidad neutra sin dominios = 12.5 (sobre 25)", () => {
    expect(factorFiabilidad([])).toBe(12.5);
  });
});

describe("federada · puntuarResultado (máx 100, orden correcto)", () => {
  const ahora = Date.now();
  test("desglose suma el total y acota 0..100", () => {
    const d = puntuarResultado("naruto", tarjeta(), { idiomaPref: "latino", vistoEnMs: ahora, ahora });
    expect(d.total).toBe(
      Math.round((d.coincidencia + d.fiabilidad + d.disponibilidad + d.idioma + d.frescura) * 10) / 10
    );
    expect(d.total).toBeLessThanOrEqual(100);
    expect(d.total).toBeGreaterThanOrEqual(0);
  });
  test("la coincidencia exacta puntúa por encima de la parcial", () => {
    const exacta = puntuarResultado("naruto", tarjeta({ titulo: "Naruto" }), { idiomaPref: "latino", vistoEnMs: ahora, ahora });
    const lejana = puntuarResultado("naruto", tarjeta({ titulo: "Bleach" }), { idiomaPref: "latino", vistoEnMs: ahora, ahora });
    expect(exacta.total).toBeGreaterThan(lejana.total);
  });
  test("latino preferido puntúa por encima de sub con lo demás igual", () => {
    const lat = puntuarResultado("naruto", tarjeta({ idioma: "latino" }), { idiomaPref: "latino", vistoEnMs: ahora, ahora });
    const sub = puntuarResultado("naruto", tarjeta({ idioma: "sub" }), { idiomaPref: "latino", vistoEnMs: ahora, ahora });
    expect(lat.total - sub.total).toBe(10);
  });
});

/* ═══════════════════════════════════════════════════════════
 * 4 · DEDUPE (reutiliza dedupe.ts del motor)
 * ═══════════════════════════════════════════════════════════ */

describe("dedupe · duplicados y relevancia (motor existente)", () => {
  test("dos fuentes del mismo anime se fusionan en UNA ficha", () => {
    const dedup = deduplicar([
      tarjeta(),
      tarjeta({
        titulo: "Naruto",
        slug: "tioanime~naruto",
        fuentes: [{ fuente: "animeflv", nombre: "AnimeFLV", slugLocal: "naruto", idioma: "sub" }],
      }),
    ]);
    expect(dedup.length).toBe(1);
    expect(dedup[0].fuentes.length).toBe(2);
  });
  test("títulos distintos quedan separados", () => {
    const dedup = deduplicar([tarjeta(), tarjeta({ titulo: "Bleach", slug: "ded:bleach" })]);
    expect(dedup.length).toBe(2);
  });
  test("ordenarPorRelevancia pone la coincidencia exacta primera", () => {
    const orden = ordenarPorRelevancia("naruto", [
      tarjeta({ titulo: "Naruto Shippuden" }),
      tarjeta({ titulo: "Naruto" }),
    ]);
    expect(orden[0].titulo).toBe("Naruto");
  });
});

/* ═══════════════════════════════════════════════════════════
 * 5 · CIRCUIT BREAKER (reloj inyectable, sin esperar)
 * ═══════════════════════════════════════════════════════════ */

describe("circuit breaker · abre a los 5 fallos, semiabre a los 60 s", () => {
  test("cerrado → 5 fallos → abierto (no deja intentar)", () => {
    let t = 1000;
    const cb = new CircuitBreaker({ reloj: () => t });
    expect(cb.estadoActual()).toBe("cerrado");
    expect(cb.puedeIntentar()).toBe(true);
    for (let i = 0; i < 5; i++) {
      expect(cb.puedeIntentar()).toBe(true);
      cb.registrarFallo();
    }
    expect(cb.estadoActual()).toBe("abierto");
    expect(cb.puedeIntentar()).toBe(false);
  });

  test("abierto → 60 s → semiabierto (UN intento) → éxito → cerrado", () => {
    let t = 1000;
    const cb = new CircuitBreaker({ reloj: () => t });
    for (let i = 0; i < 5; i++) cb.registrarFallo();
    expect(cb.estadoActual()).toBe("abierto");
    t += 61_000; // pasa el tiempo de espera
    expect(cb.estadoActual()).toBe("semiabierto");
    expect(cb.puedeIntentar()).toBe(true); // el intento de prueba
    expect(cb.puedeIntentar()).toBe(false); // solo UNO a la vez
    cb.registrarExito();
    expect(cb.estadoActual()).toBe("cerrado");
    expect(cb.puedeIntentar()).toBe(true);
  });

  test("semiabierto + fallo → vuelve a abrir (y espera otros 60 s)", () => {
    let t = 1000;
    const cb = new CircuitBreaker({ reloj: () => t });
    for (let i = 0; i < 5; i++) cb.registrarFallo();
    t += 61_000;
    expect(cb.puedeIntentar()).toBe(true);
    cb.registrarFallo(); // el intento de prueba falla
    expect(cb.estadoActual()).toBe("abierto");
    expect(cb.puedeIntentar()).toBe(false);
    t += 30_000; // aún no
    expect(cb.puedeIntentar()).toBe(false);
    t += 31_000; // ya sí
    expect(cb.puedeIntentar()).toBe(true);
  });

  test("4 fallos NO abren (umbral exacto de 5)", () => {
    const cb = new CircuitBreaker({ reloj: () => 1000 });
    for (let i = 0; i < 4; i++) cb.registrarFallo();
    expect(cb.estadoActual()).toBe("cerrado");
    cb.registrarExito();
    expect(cb.estadoActual()).toBe("cerrado");
  });
});

/* ═══════════════════════════════════════════════════════════
 * 6 · MEMORIA DE FUENTES (fiabilidad + persistencia)
 * ═══════════════════════════════════════════════════════════ */

describe("memoria-fuentes · fiabilidad por dominio", () => {
  test("sin datos = 0.5 neutro", () => {
    _reiniciarParaPruebas();
    expect(fiabilidadDe("nunca-visto.example")).toBe(0.5);
  });

  test("los éxitos SUBEN la fiabilidad", () => {
    _reiniciarParaPruebas();
    for (let i = 0; i < 10; i++) registrarExito("https://bueno.example/v.mp4", 200);
    expect(fiabilidadDe("bueno.example")).toBeGreaterThan(0.5);
    expect(fiabilidadDe("bueno.example")).toBeLessThanOrEqual(1);
  });

  test("los fallos BAJAN la fiabilidad", () => {
    _reiniciarParaPruebas();
    for (let i = 0; i < 10; i++) registrarFallo("https://muerto.example/v.mp4");
    expect(fiabilidadDe("muerto.example")).toBeLessThan(0.5);
    expect(fiabilidadDe("muerto.example")).toBeGreaterThanOrEqual(0);
  });

  test("pocas muestras no separan mucho del neutro (confianza)", () => {
    _reiniciarParaPruebas();
    registrarExito("https://uno.example/v.mp4", 100); // 1 sola muestra
    const f = fiabilidadDe("uno.example");
    expect(f).toBeGreaterThan(0.5);
    expect(f).toBeLessThan(0.6); // confianza 1/10 → apenas se mueve
  });

  test("enlacesMuertosRecientes cuenta los fallos de la ventana", () => {
    _reiniciarParaPruebas();
    registrarFallo("https://x.example/v.mp4");
    registrarFallo("https://x.example/v2.mp4");
    const top = topPorFiabilidad(50);
    const x = top.find((t) => t.dominio === "x.example");
    expect(x).toBeDefined();
    expect(x!.enlacesMuertosRecientes).toBe(2);
    expect(x!.fallos).toBe(2);
  });

  test("purga elimina dominios muertos antiguos (>24 h sin éxito)", () => {
    _reiniciarParaPruebas();
    const ahora = Date.now();
    // dominio muerto y viejo: fallos hace 25 h
    registrarFallo("https://viejo-muerto.example/v.mp4", ahora - 25 * 3600_000);
    // dominio vivo comprobado ahora
    registrarExito("https://vivo.example/v.mp4", 100, ahora);
    const purgados = purgarMuertos(ahora);
    expect(purgados).toBe(1);
    expect(fiabilidadDe("vivo.example")).toBeGreaterThan(0.5);
    expect(fiabilidadDe("viejo-muerto.example")).toBe(0.5); // ya no existe → neutro
  });
});

describe("memoria-fuentes · persistencia en disco (tmp + rename)", () => {
  test("escribe y recarga desde db/memoria-fuentes.json (ruta de test)", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "animax-mem-"));
    const ruta = path.join(dir, "memoria-fuentes.json");
    _reiniciarParaPruebas(ruta);
    registrarExito("https://persistente.example/a.mp4", 250);
    registrarExito("https://persistente.example/b.mp4", 300);
    registrarFallo("https://persistente.example/c.mp4");
    escribirAhora();
    // el archivo existe y es JSON válido con el dominio
    expect(fs.existsSync(ruta)).toBe(true);
    const crudo = JSON.parse(fs.readFileSync(ruta, "utf8")) as Record<string, { exitos: number; fallos: number }>;
    expect(crudo["persistente.example"].exitos).toBe(2);
    expect(crudo["persistente.example"].fallos).toBe(1);
    // recarga: el estado sobrevive
    _recargarDesdeDiscoParaPruebas();
    expect(fiabilidadDe("persistente.example")).toBeGreaterThan(0.5);
    fs.rmSync(dir, { recursive: true, force: true });
    _reiniciarParaPruebas();
  });
});

/* ═══════════════════════════════════════════════════════════
 * 7 · RATE LIMIT (token bucket 60/min)
 * ═══════════════════════════════════════════════════════════ */

describe("ratelimit · 60 req/min por IP → la 61ª es 429", () => {
  test("ráfaga de 60 pasa, la 61 NO (con reloj congelado)", () => {
    let t = 5000;
    const lim = crearLimitador({ reloj: () => t });
    for (let i = 0; i < 60; i++) {
      expect(lim.permitir("1.2.3.4")).toBe(true);
    }
    expect(lim.permitir("1.2.3.4")).toBe(false); // la 61ª
  });

  test("la recarga devuelve tokens con el tiempo (1/s)", () => {
    let t = 5000;
    const lim = crearLimitador({ reloj: () => t });
    for (let i = 0; i < 60; i++) lim.permitir("ip-x");
    expect(lim.permitir("ip-x")).toBe(false);
    t += 1000; // 1 s → 1 token nuevo
    expect(lim.permitir("ip-x")).toBe(true);
    expect(lim.permitir("ip-x")).toBe(false);
  });

  test("las IPs son independientes", () => {
    const lim = crearLimitador({ reloj: () => 9000 });
    for (let i = 0; i < 60; i++) lim.permitir("a.b.c.d");
    expect(lim.permitir("a.b.c.d")).toBe(false);
    expect(lim.permitir("otra-ip")).toBe(true);
  });

  test("capacidad por defecto = 60 (config del motor)", () => {
    const lim = crearLimitador({ reloj: () => 1 });
    let pasan = 0;
    for (let i = 0; i < 100; i++) if (lim.permitir("z.z.z.z")) pasan++;
    expect(pasan).toBe(60);
  });
});
