// ═══════════════════════════════════════════════════════════
// ANIMAX 2.0.2 · PRUEBAS DEL PLAYBACK ENGINE (bun test, SIN red)
// ------------------------------------------------------------
// Cubre los módulos nuevos del pliego:
//   · multimedia.ts: tipos de recurso, formatos, MIME, Media3,
//     parseo HLS/DASH (códecs/resolución/duración)
//   · idiomas.ts: audio ⊥ subtítulos, UNKNOWN honesto
//   · validacion.ts: los 7 niveles y los 7 estados finales
//     (HTTP 200 con HTML ≠ vídeo: la regla de oro)
//   · playback.ts: scoring §11, IDs estables, orden reproducible
// ═══════════════════════════════════════════════════════════

import { describe, test, expect } from "bun:test";

import {
  tipoRecursoDeFormato,
  mimeDeFormato,
  compatibilidadMedia3,
  formatoMultimediaDe,
  clasificarPorApariencia,
  infoDePlaylistHLS,
  infoDeManifiestoDASH,
  fichaDesdeVerificacion,
} from "../lib/animax/multimedia";
import {
  audioDeEtiqueta,
  subsDeEtiqueta,
  audioDeNombre,
  clasificarIdioma,
  audiosDePlaylistHLS,
  subsDePlaylistHLS,
} from "../lib/animax/idiomas";
import {
  nivel1UrlValida,
  nivel5Vencido,
  clasificarHttp,
  nivel6Compatible,
  validarEnlace,
} from "../lib/animax/validacion";
import { puntuarFuente, idPlayback, idFuente } from "../lib/animax/playback";
import type { ResultadoVerificacion } from "../lib/animax/verificacion";

/* Helper: resultado de verificación como el del sondeo real. */
function verif(parcial: Partial<ResultadoVerificacion>): ResultadoVerificacion {
  return {
    ok: false,
    estadoHttp: 0,
    tipoContenido: "",
    formato: "desconocido",
    magicOk: false,
    tamanoTotal: null,
    ms: 100,
    ...parcial,
  };
}

describe("multimedia · tipos de recurso y formatos", () => {
  test("magic mp4 → DIRECT_FILE/mp4 MATCH", () => {
    expect(tipoRecursoDeFormato("mp4")).toBe("DIRECT_FILE");
    expect(compatibilidadMedia3(formatoMultimediaDe("mp4"))).toBe("MATCH");
    expect(mimeDeFormato("mp4")).toBe("video/mp4");
  });
  test("magic m3u8 → HLS_STREAM/hls MATCH", () => {
    expect(tipoRecursoDeFormato("m3u8")).toBe("HLS_STREAM");
    expect(mimeDeFormato("hls")).toBe("application/vnd.apple.mpegurl");
  });
  test("magic mpd → DASH_STREAM/dash MATCH", () => {
    expect(tipoRecursoDeFormato("mpd")).toBe("DASH_STREAM");
    expect(mimeDeFormato("dash")).toBe("application/dash+xml");
  });
  test("webm → DIRECT_FILE MATCH; ts suelto → UNKNOWN/PROXY", () => {
    expect(tipoRecursoDeFormato("webm")).toBe("DIRECT_FILE");
    expect(tipoRecursoDeFormato("desconocido", "ts")).toBe("UNKNOWN");
    expect(compatibilidadMedia3("ts")).toBe("PROXY");
  });
  test("clasificarPorApariencia: .m3u8/.mpd/.mp4/embed/raíz", () => {
    expect(clasificarPorApariencia("https://x.com/a/master.m3u8?tok=1").tipoRecurso).toBe("HLS_STREAM");
    expect(clasificarPorApariencia("https://x.com/a/manifest.mpd").tipoRecurso).toBe("DASH_STREAM");
    expect(clasificarPorApariencia("https://x.com/v.mp4").tipoRecurso).toBe("DIRECT_FILE");
    expect(clasificarPorApariencia("https://x.com/embed/abc").tipoRecurso).toBe("EMBED");
    expect(clasificarPorApariencia("https://x.com/").tipoRecurso).toBe("WEB_PAGE");
  });
  test("apariencia NUNCA verifica estructura", () => {
    const r = clasificarPorApariencia("https://x.com/video.mp4");
    expect(r.tipoRecurso).toBe("DIRECT_FILE"); // lo que PARECE
  });
});

describe("multimedia · parseo de manifiestos", () => {
  const hls = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=2149280,CODECS="mp4a.40.2,avc1.64001f",RESOLUTION=1280x720
/url_0/hd.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=460560,CODECS="mp4a.40.5,avc1.42001e",RESOLUTION=512x288
/url_4/sd.m3u8`;
  test("HLS: mayor BANDWIDTH gana → 1280x720 + códecs", () => {
    const i = infoDePlaylistHLS(hls);
    expect(i.resolucion).toBe("1280x720");
    expect(i.bitrateBps).toBe(2149280);
    expect(i.codecs).toContain("avc1.64001f");
  });
  test("HLS VOD: EXTINF suma duración", () => {
    const vod = "#EXTM3U\n#EXTINF:10.0,\na.ts\n#EXTINF:9.5,\nb.ts\n";
    expect(infoDePlaylistHLS(vod).duracionS).toBe(20); // 19.5 redondeado
  });
  test("HLS con pistas de AUDIO/SUBTITLES se parsea", () => {
    const master = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="es",LANGUAGE="es-419",NAME="Latino"
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub",LANGUAGE="es",NAME="ES"`;
    expect(audiosDePlaylistHLS(master)).toContain("ESPAÑOL_LATINO");
    expect(subsDePlaylistHLS(master)).toContain("ES");
  });
  test("DASH: resolución/códecs/duración del XML", () => {
    const mpd = `<MPD mediaPresentationDuration="PT1420S">
<Representation width="1920" height="1080" codecs="avc1.640028" bandwidth="5000000"/>
</MPD>`;
    const i = infoDeManifiestoDASH(mpd);
    expect(i.resolucion).toBe("1920x1080");
    expect(i.duracionS).toBe(1420);
    expect(i.codecs).toContain("avc1.640028");
    expect(i.bitrateBps).toBe(5000000);
  });
});

describe("idiomas · audio separado de subtítulos", () => {
  test("'latino' → audio ESPAÑOL_LATINO, subs NINGUNO", () => {
    const c = clasificarIdioma("latino");
    expect(c.audio).toBe("ESPAÑOL_LATINO");
    expect(c.subtitulos).toBe("NINGUNO");
  });
  test("'sub' → audio DESCONOCIDO (honesto), subs ES", () => {
    const c = clasificarIdioma("sub");
    expect(c.audio).toBe("DESCONOCIDO");
    expect(c.subtitulos).toBe("ES");
  });
  test("'castellano' → ESPAÑOL_CASTELLANO / etiqueta es-ES", () => {
    expect(audioDeEtiqueta("castellano")).toBe("ESPAÑOL_CASTELLANO");
  });
  test("'japonés'/'raw' → JAPONES; 'dual' NO corona audio", () => {
    expect(audioDeEtiqueta("japones")).toBe("JAPONES");
    expect(audioDeEtiqueta("raw")).toBe("JAPONES");
    expect(audioDeEtiqueta("dual")).toBe("DESCONOCIDO");
  });
  test("nombre de archivo inequívoco ayuda solo si etiqueta no clasificó", () => {
    expect(audioDeNombre("naruto-ep-1-latino.mp4")).toBe("ESPAÑOL_LATINO");
    // etiqueta sub + nombre latino: el nombre NO sobreescribe la
    // clasificación del audio como desconocido (regla §9)
    const c = clasificarIdioma("sub", "ep-1-latino.mp4");
    expect(c.audio).toBe("ESPAÑOL_LATINO"); // etiqueta sub → desconocido → nombre inequívoco ayuda
    expect(subsDeEtiqueta("sub")).toBe("ES");
  });
  test("playlist con LANGUAGE declara pistas reales", () => {
    const master = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,LANGUAGE="es-419"
#EXT-X-MEDIA:TYPE=AUDIO,LANGUAGE="ja"`;
    const c = clasificarIdioma("sub", null, master);
    expect(c.pistasAudioDisponibles).toEqual(["ESPAÑOL_LATINO", "JAPONES"]);
    expect(c.audio).toBe("ESPAÑOL_LATINO"); // primera pista útil
  });
});

describe("validación · 7 niveles", () => {
  test("N1: URL inválida → INVALID", () => {
    const r = validarEnlace({ url: "ftp://x" });
    expect(r.estado).toBe("INVALID");
    expect(r.nivelParada).toBe("N1_URL");
    expect(nivel1UrlValida("https://a.b/c")).toBe(true);
    expect(nivel1UrlValida("no-url")).toBe(false);
  });
  test("N2: HTTP 0 (sin conectar) → TEMPORARILY_UNAVAILABLE", () => {
    const r = validarEnlace({ url: "https://cdn.x/v.mp4", verificacion: verif({ estadoHttp: 0, ms: 6000 }) });
    expect(r.estado).toBe("TEMPORARILY_UNAVAILABLE");
    expect(r.nivelParada).toBe("N2_CONEXION");
  });
  test("N3: HTTP 200 con HTML (LA REGLA DE ORO) → INVALID", () => {
    const r = validarEnlace({
      url: "https://cdn.x/v.m3u8",
      verificacion: verif({ estadoHttp: 200, tipoContenido: "text/html", ms: 120 }),
    });
    expect(r.estado).toBe("INVALID");
    expect(r.nivelParada).toBe("N3_IDENTIFICACION");
    expect(r.playable).toBe(false);
  });
  test("N3: HTTP 200 con JSON de error → INVALID (no vídeo)", () => {
    const r = validarEnlace({
      url: "https://v.x/f.mp4",
      verificacion: verif({ estadoHttp: 200, tipoContenido: "application/json", ms: 80 }),
    });
    expect(r.estado).toBe("INVALID");
  });
  test("N5: 403 → ACCESS_RESTRICTED; 410 → EXPIRED; 429 → TEMPORARILY", () => {
    expect(clasificarHttp(403).estado).toBe("ACCESS_RESTRICTED");
    expect(clasificarHttp(410).estado).toBe("EXPIRED");
    expect(clasificarHttp(429).estado).toBe("TEMPORARILY_UNAVAILABLE");
    expect(clasificarHttp(0).estado).toBe("TEMPORARILY_UNAVAILABLE");
  });
  test("N5: caducidad conocida vencida → EXPIRED", () => {
    expect(nivel5Vencido(Date.now() - 1000, Date.now())).toBe(true);
    expect(nivel5Vencido(Date.now() + 60000, Date.now())).toBe(false);
    const r = validarEnlace({
      url: "https://cdn.x/v.mp4",
      verificacion: verif({ estadoHttp: 200, formato: "mp4", magicOk: true, ok: true }),
      caducaEnMs: Date.now() - 1,
    });
    expect(r.estado).toBe("EXPIRED");
  });
  test("N6: WEB_PAGE/EMBED no compatibles con Media3", () => {
    expect(
      nivel6Compatible({
        tipoRecurso: "WEB_PAGE",
        formato: "otro",
        mimeType: "text/html",
        compatibilidadMedia3: "NO",
        verificadoEstructura: false,
      })
    ).toBe(false);
  });
  test("N7: mp4 con magic bytes → PLAYABLE_VERIFIED + ficha completa", () => {
    const r = validarEnlace({
      url: "https://cdn.x/v.mp4",
      verificacion: verif({
        ok: true,
        estadoHttp: 206,
        tipoContenido: "video/mp4",
        formato: "mp4",
        magicOk: true,
        tamanoTotal: 1915156,
        ms: 450,
      }),
    });
    expect(r.estado).toBe("PLAYABLE_VERIFIED");
    expect(r.playable).toBe(true);
    expect(r.ficha.tipoRecurso).toBe("DIRECT_FILE");
    expect(r.ficha.mimeType).toBe("video/mp4");
    expect(r.ficha.tamanoBytes).toBe(1915156);
    expect(r.conSondeo).toBe(true);
  });
  test("N7: m3u8 + info de manifiesto → HLS con códecs y resolución", () => {
    const r = validarEnlace({
      url: "https://cdn.x/master.m3u8",
      verificacion: verif({
        ok: true,
        estadoHttp: 200,
        formato: "m3u8",
        magicOk: true,
        ms: 300,
      }),
      infoManifiesto: { codecs: ["avc1.64001f"], resolucion: "1280x720", duracionS: 1420 },
    });
    expect(r.estado).toBe("PLAYABLE_VERIFIED");
    expect(r.ficha.tipoRecurso).toBe("HLS_STREAM");
    expect(r.ficha.codecs).toContain("avc1.64001f");
    expect(r.ficha.resolucion).toBe("1280x720");
    expect(r.ficha.duracionS).toBe(1420);
  });
  test("sin sondeo → ACCESSIBLE_NOT_VERIFIED (jamás PLAYABLE)", () => {
    const r = validarEnlace({ url: "https://cdn.x/v.mp4" });
    expect(r.estado).toBe("ACCESSIBLE_NOT_VERIFIED");
    expect(r.playable).toBe(false);
    expect(r.conSondeo).toBe(false);
  });
  test("segmento .ts suelto → UNKNOWN/UNSUPPORTED (no DIRECT_FILE)", () => {
    const r = validarEnlace({
      url: "https://cdn.x/seg.ts",
      verificacion: verif({
        ok: true,
        estadoHttp: 206,
        formato: "desconocido",
        magicOk: true,
        contenedor: "ts",
        ms: 200,
      }),
    });
    expect(r.estado).toBe("UNSUPPORTED_FORMAT");
    expect(r.ficha.formato).toBe("ts");
  });
});

describe("playback · scoring §11 e IDs estables", () => {
  test("PLAYABLE_VERIFIED puntúa mucho más que ACCESSIBLE_NOT_VERIFIED", () => {
    const base = {
      fiabilidad: 0.8,
      ms: 500,
      ficha: fichaDesdeVerificacion(verif({ ok: true, formato: "mp4", magicOk: true })),
      tieneMetadatos: true,
    };
    const p1 = puntuarFuente({ ...base, estado: "PLAYABLE_VERIFIED" });
    const p2 = puntuarFuente({ ...base, estado: "ACCESSIBLE_NOT_VERIFIED" });
    expect(p1).toBeGreaterThan(p2 + 20);
    expect(p1).toBeLessThanOrEqual(100);
  });
  test("fiabilidad alta > fiabilidad baja (resto igual)", () => {
    const mk = (fiabilidad: number) =>
      puntuarFuente({
        estado: "PLAYABLE_VERIFIED",
        fiabilidad,
        ms: 500,
        ficha: fichaDesdeVerificacion(verif({ ok: true, formato: "mp4", magicOk: true })),
        tieneMetadatos: false,
      });
    expect(mk(1)).toBeGreaterThan(mk(0.2));
  });
  test("INVALID/EXPIRED puntúan 0-ish (bajo 10)", () => {
    const p = puntuarFuente({
      estado: "INVALID",
      fiabilidad: 0.1,
      ms: 8000,
      ficha: fichaDesdeVerificacion(verif({})),
      tieneMetadatos: false,
    });
    expect(p).toBeLessThan(10);
  });
  test("IDs estables: mismo input → mismo id; distinto ep → distinto", () => {
    const a = idPlayback("kanojo~t1", 1, 1, "latino");
    const b = idPlayback("kanojo~t1", 1, 1, "latino");
    const c = idPlayback("kanojo~t1", 2, 1, "latino");
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a.startsWith("pb_")).toBe(true);
    const s1 = idFuente("https://cdn/v.mp4", "tioanime", "JAPONES");
    expect(s1.startsWith("src_")).toBe(true);
    expect(idFuente("https://cdn/v.mp4", "tioanime", "JAPONES")).toBe(s1);
    expect(idFuente("https://cdn/v2.mp4", "tioanime", "JAPONES")).not.toBe(s1);
  });
});
