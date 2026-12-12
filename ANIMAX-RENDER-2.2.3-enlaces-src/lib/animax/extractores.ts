// ─────────────────────────────────────────────────────────────
// ANIMAX · Extractores de video (reproductor universal).
// Extraen el link DIRECTO (.mp4 / .m3u8) de los reproductores
// embebidos, bajo demanda (cuando el usuario abre el episodio).
//
// POLÍTICA "nunca servidor propio" (v2):
//  1. Se resuelve CADA servidor crudo a un link directo (extractores
//     por host: Mp4Upload, YourUpload, StreamTape, Dood, Ok.ru, Voe,
//     familia StreamWish/FileMoon/Uqload/MixDrop/VidHide… + genérico).
//  2. Se VERIFICA el link (HEAD / GET+Range para mp4; playlist +
//     primer segmento para m3u8) con su Referer.
//  3. NIVEL 1 "verificado": link comprobado → el reproductor lo usa
//     con prioridad. NIVEL 2 "extraído": link directo sin verificar
//     (o verificación fallida por CF) → se ofrece igual, el proxy lo
//     resuelve al vuelo si falla. NIVEL 3 "embed": sin extractor,
//     se ofrece tal cual: /api/v1/stream lo extrae bajo demanda.
//  → NUNCA se descarta un servidor solo por no poder verificarse:
//    antes se devolvían 3 de 50; ahora la lista vuelve a ser larga.
//
// VERIFICADOS desde el entorno de desarrollo:
//  · Mp4Upload  → URL directa .mp4 en el HTML del embed
//  · YourUpload → "file: 'https://…/video.mp4'" en el embed
//  · HLS (m3u8) → playlist público (zilla-networks etc.)
// MEJOR ESFUERZO (algoritmos públicos conocidos, reescritos v2):
//  · StreamTape (robotlink + get_video) · Doodstream (pass_md5 REAL)
//  · Ok.ru (data-options con &quot;/%22) · Voe (regexes + JSON)
//  · Familia StreamWish/FileMoon/Uqload/MixDrop/VidHide con
//    DESDEMPAQUETADO eval(p,a,c,k,e,d) (packer de Dean Edwards)
//  · Extractor GENÉRICO de último recurso (regex de .mp4/.m3u8)
// ─────────────────────────────────────────────────────────────

import { createHash } from "crypto";
import tuningJson from "./fuentes.json";
import { obtenerHttp, latenciaMs, siguienteUA } from "./http";
import { aprenderHosts } from "./hosts";

const TUN = (tuningJson as unknown as { tuning: { prioridadServidores?: string[]; timeoutExtractorMs?: number } }).tuning;
const PRIORIDAD: string[] = TUN.prioridadServidores || [
  "mp4upload",
  "yourupload",
  "streamtape",
  "doodstream",
  "voe",
  "okru",
  "m3u8",
  "mega",
];
const TIMEOUT = TUN.timeoutExtractorMs ?? 6000;

import type { ServidorVideo } from "./types";

/** Resultado de un extractor: link directo + referer que lo hace válido. */
export interface Directo {
  url: string;
  /** v10 · UNIVERSAL: mp4 progresivo · m3u8 (HLS) · mpd (DASH). */
  tipo: "mp4" | "m3u8" | "mpd";
  /** Referer que el CDN exige (host final tras redirección, p. ej. uqload.vc) */
  referer?: string;
}


/** Puerto del mini-servicio de streaming (proxy de bytes puro en
 *  Bun): elimina el overhead del framework en el camino caliente
 *  de los segmentos de video — fix del video entrecortado. */
export const PUERTO_STREAMING = 3031;

/* ══ v15 · PROXY AUTOCURABLE ════════════════════════════════════
 * PROBLEMA REAL DE PRODUCCIÓN (el bug «Recuperando señal» eterno):
 * TODA URL de video pasaba por ?XTransformPort=3031. Si el mini-
 * servicio de streaming no estaba corriendo (sandbox reiniciado,
 * Render gratis sin procesos extra, crash del servicio…), el
 * reproductor pedía segmentos a un puerto MUERTO → el video nunca
 * arrancaba y el failover rotaba fuentes para siempre. La app
 * entera dependía de un proceso que nadie garantizaba.
 *
 * SOLUCIÓN: sonda de salud con caché (TTL 45 s, y 10 s tras un
 * fallo) del mini-servicio :3031/salud.
 *   · VIVO   → URLs vía :3031 (proxy de bytes puro, el camino
 *              rápido: cero overhead de framework por segmento).
 *   · MUERTO → URLs vía la route /api/v1/stream DE NEXT.JS (sin
 *              XTransformPort): el proxy interno que SIEMPRE
 *              existe porque forma parte de la propia app. Un poco
 *              más lento por segmento, pero REPRODUCE — fin del
 *              «Recuperando señal» eterno por proxy caído.
 * En Render (gratis, un solo proceso web) el flujo cae solo al
 * proxy interno y TODO funciona sin servicios laterales. */
let proxyVivo: boolean | null = null;
let proxyChequeoEn = 0;
let sondaProxyEnVuelo: Promise<boolean> | null = null;
const TTL_PROXY_OK_MS = 45_000;
const TTL_PROXY_MALO_MS = 10_000;

async function sondaProxy(): Promise<boolean> {
  if (process.env.ANIMAX_STANDALONE === "1") return false;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 1500);
  try {
    const r = await fetch(`http://127.0.0.1:${PUERTO_STREAMING}/salud`, {
      signal: ctrl.signal,
      cache: "no-store",
    });
    return r.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(t);
  }
}

async function proxyStreamingVivo(): Promise<boolean> {
  const ahora = Date.now();
  if (proxyVivo !== null) {
    const ttl = proxyVivo ? TTL_PROXY_OK_MS : TTL_PROXY_MALO_MS;
    if (ahora - proxyChequeoEn < ttl) return proxyVivo;
  }
  if (!sondaProxyEnVuelo) {
    sondaProxyEnVuelo = sondaProxy()
      .then((v) => {
        proxyVivo = v;
        proxyChequeoEn = Date.now();
        return v;
      })
      .catch(() => {
        proxyVivo = false;
        proxyChequeoEn = Date.now();
        return false;
      })
      .finally(() => {
        sondaProxyEnVuelo = null;
      });
  }
  return sondaProxyEnVuelo;
}

/** Fuerza la re-sonda del proxy (tras un error de reproducción, el
 *  frontend puede avisar y el backend re-evalúa al vuelo). */
export function invalidarSondaProxy(): void {
  proxyVivo = null;
  proxyChequeoEn = 0;
}

export function urlProxy(url: string, referer?: string, raw?: boolean): string {
  const u = encodeURIComponent(url);
  const r = referer ? `&ref=${encodeURIComponent(referer)}` : "";
  const w = raw ? "&raw=1" : "";
  // XTransformPort SOLO con confirmación VIVA de la sonda — nunca
  // optimista. El bug histórico: con la sonda en «desconocido» se
  // añadía el puerto igual → si el mini-servicio :3031 estaba
  // muerto, TODAS las streamUrl apuntaban a un puerto cerrado y el
  // reproductor se pasaba la vida saltando servidores sin
  // reproducir NADA. Frío = same-origin (siempre funciona);
  // confirmado vivo = carril rápido :3031.
  void proxyStreamingVivo().catch(() => false);
  const puerto = proxyVivo === true ? `&XTransformPort=${PUERTO_STREAMING}` : "";
  return `/api/v1/stream?url=${u}${r}${w}${puerto}`;
}

/** Igual que urlProxy pero esperando la sonda de salud (para los
 *  caminos donde merece la pena 1 sola espera de ≤1.5 s — p. ej.
 *  al construir la lista de servidores fresca). */
export async function urlProxySegura(
  url: string,
  referer?: string,
  raw?: boolean
): Promise<string> {
  await proxyStreamingVivo().catch(() => false);
  return urlProxy(url, referer, raw);
}

// ── Utilidades de desempaquetado (packer eval(p,a,c,k,e,d)) ──
// Los embeds de la familia StreamWish/FileMoon/Uqload/MixHide
// ofuscan su JS con el "packer" público de Dean Edwards; el
// .mp4/.m3u8 final aparece solo tras desempaquetarlo.

/** Desempaqueta (una o varias veces) un bloque packer y devuelve el JS plano.
 *  v10 · UNIVERSAL: también decodifica eval(atob("…")), unescape("…"),
 *  atob("…") suelto y JSON hex-escapeado \xNN\uNN — las capas de
 *  ofuscación que usan los players nuevos además del packer clásico. */
export function desempaquetar(html: string): string {
  let actual = html;
  for (let i = 0; i < 6; i++) {
    let cambio = false;
    const m = actual.match(/eval\(function\((p|p,a,c|p,a,c,k,e,d?)[\s\S]*?\)\)\s*\)/);
    if (m) {
      const desempaquetado = desempaquetarBloque(actual);
      if (desempaquetado && desempaquetado !== actual) {
        actual = desempaquetado;
        cambio = true;
      }
    }
    // eval(atob("BASE64")) → se decodifica y se evalúa la cadena plana
    const mAtob = actual.match(/(?:eval|window\.eval)?\s*\(?\s*atob\s*\(\s*["']([A-Za-z0-9+/=]{16,})["']\s*\)\s*\)?/);
    if (mAtob) {
      try {
        const decodificado = Buffer.from(mAtob[1], "base64").toString("utf-8");
        if (decodificado.length > 8 && /https?:\/\/|file|source|src/i.test(decodificado)) {
          actual = `${actual}\n/*atob*/${decodificado}`;
          cambio = true;
        }
      } catch {
        /* base64 corrupto */
      }
    }
    // unescape("%68%74%74%70…") → se decodifica la cadena
    const mUnescape = actual.match(/unescape\s*\(\s*["']((?:%[0-9a-fA-F]{2}|[^"'\\]){16,})["']\s*\)/);
    if (mUnescape) {
      try {
        const decodificado = decodeURIComponent(mUnescape[1]);
        if (decodificado.length > 8 && /https?:\/\/|file|source|src/i.test(decodificado)) {
          actual = `${actual}\n/*unescape*/${decodificado}`;
          cambio = true;
        }
      } catch {
        /* % corrupto */
      }
    }
    // \x68\x74… escapes hexadecimales dentro de strings JS
    if (/\\x[0-9a-fA-F]{2}/.test(actual)) {
      const decodificado = actual.replace(/\\x([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
      if (decodificado !== actual) {
        actual = `${actual}\n/*hex*/${decodificado}`;
        cambio = true;
      }
    }
    if (!cambio) break;
  }
  return actual;
}

function desempaquetarBloque(html: string): string | null {
  // El packer de Dean Edwards cierra con: return p}('payload',a,c,'k|k|…'.split('|'))
  // (uqload y familia usan exactamente esta forma; v1 buscaba otra firma y
  // NO desempaquetaba → uqload/filemoon/mixdrop caían a nivel 3 "auto").
  const m = html.match(
    /return p\}\('([\s\S]*?)',\s*(\d+)\s*,\s*(\d+)\s*,\s*'([\s\S]*?)'\.split\('\|'\)/
  );
  if (!m) return null;
  const p = m[1];
  const a = parseInt(m[2], 10);
  const c = parseInt(m[3], 10);
  const k = m[4].split("|");
  if (!p || !a || !c || k.length === 0) return null;
  // Reconstrucción ESTÁNDAR del packer: while(c--) if(k[c]) p=p.replace(\bc.toString(a)\b,k[c])
  //  · base 'a' del packer (36 usual, pero mxdrop usa 10 — v2 usaba 36 fijo y rompía mxdrop)
  //  · orden DESCENDENTE (los valores pueden contener dígitos que son tokens)
  //  · SOLO tokens con k NO vacío (el original NO borra los vacíos: en uqload
  //    '?t=b6&s=4s' los nombres de params son tokens vacíos que deben quedar)
  //    — v3 los borraba y rompía la query del m3u8.
  let texto = p;
  for (let idx = c - 1; idx >= 0; idx--) {
    const val = idx < k.length ? k[idx] : "";
    if (!val) continue; // if(k[c]) del original
    const token = idx.toString(a);
    if (!token) continue;
    texto = texto.replace(new RegExp(`\\b${token}\\b`, "g"), val);
  }
  texto = texto.replace(/\\'/g, "'").replace(/\\"/g, '"');
  return texto;
}

/** BLACKLIST de placeholders: cuando un embed muere, algunos hosts
 *  devuelven un video de DEMO (Big Buck Bunny, hero.mp4…) que el
 *  reproductor reproduce como si fuera el capítulo — el usuario ve
 *  "un fallo". Estos links se rechazan y el servidor cae al fondo. */
const PLACEHOLDER = [
  /test-videos\.co\.uk/i,
  /\/static\/hero\.mp4/i,
  /big[_-]?buck[_-]?bunny/i,
  /sample[_-]?video/i,
  /\/demo[_-]?video/i,
  /w3schools\.com\/images/i,
  /commondatastorage\.googleapis\.com\/gtv-videos-bucket\/sample/i,
  /videoplayback\?id=DUMMY/i,
];

/** ¿Es un link de demo/placeholder? (público: lo usa la verificación) */
export function esPlaceholder(url: string): boolean {
  return PLACEHOLDER.some((p) => p.test(url));
}

function buscarDirectoEn(texto: string): { url: string; tipo: "mp4" | "m3u8" | "mpd" } | null {
  if (!texto) return null;
  // v11 · UNIVERSAL TOTAL: mp4/webm/m4v/mov/mkv/ts · m3u8 (HLS) · mpd
  // (DASH) · googlevideo · chunklist Wowza · plantillas de TODOS los
  // players comunes (JW, videojs, hls.js, DPlayer, Plyr, Clappr, Flow…).
  const patrones = [
    /(?:file|src|url|source|video|link|playbackUrl|streamUrl|contentUrl)\s*[:=]\s*["'](https?:\/\/[^"'\s\\]+\.(?:m3u8|mpd|mp4|ts|m2ts)(?:\?[^"'\s\\]*)?)["']/i,
    // "//cdn.host/path.mp4?x=y" (protocolo relativo: mxdrop destapa así;
    // el packer sustituye "https" por vacío en el índice 0)
    /["'](\/\/[a-z0-9.\-]+\.[a-z]{2,}\/[^"'\s\\]+\.(?:mp4|m3u8|mpd)(?:\?[^"'\s\\]*)?)["']/i,
    // hls.js / DPlayer: hls.loadSource("…"), video.src = "…"
    /hls(?:\.js)?\.loadSource\s*\(\s*["'](https?:\/\/[^"'\s]+)["']/i,
    // JW Player / videojs: sources: [{file: "…"}] — ventana 800 chars
    // (v11: las listas de calidades con mirrors son largas)
    /(?:sources?)\s*:\s*\[\s*\{[\s\S]{0,800}?["'](?:file|src|url)["']\s*:\s*["'](https?:\/\/[^"'\s\\]+)["']/i,
    // v11 · Clappr / Flowplayer / FluidPlayer: sources: ["…"] directos
    /(?:Clappr|Flowplayer|FluidPlayer|Playerjs)\s*[\s\S]{0,200}?sources\s*:\s*\[\s*["'](https?:\/\/[^"'\s]+)["']/i,
    // v11 · <video src="…"> en HTML crudo
    /<video[^>]+src="(https?:\/\/[^"\s]+)"/i,
    /<source[^>]+src="(https?:\/\/[^"\s]+)"/i,
    // v11 · jwplayer("id").setup({ file: "…" })
    /jwplayer\s*\([^)]*\)\s*\.setup\s*\(\s*\{[\s\S]{0,400}?file\s*:\s*["'](https?:\/\/[^"'\s]+)["']/i,
    // v11 · dash.js / shaka: attachSource("…mpd")
    /(?:attachSource|initialize)\s*\(\s*["']?(https?:\/\/[^"'\s,)]+\.mpd[^"'\s,)]*)/i,
    /["'](https?:\/\/[^"'\s\\]+\.m3u8(?:\?[^"'\s\\]*)?)["']/,
    /["'](https?:\/\/[^"'\s\\]+\.mpd(?:\?[^"'\s\\]*)?)["']/,
    /["'](https?:\/\/[^"'\s\\]+\.(?:mp4|ts|m2ts)(?:\?[^"'\s\\]*)?)["']/,
    // googlevideo (CDN de Google usado por muchos mirrors)
    /["'](https?:\/\/[^"'\s\\]*googlevideo[^"'\s\\]*videoplayback[^"'\s\\]*)["']/i,
    /["'](https?:\/\/[^"'\s\\]+\/chunklist[^"'\s\\]*)["']/,
    /["'](https?:\/\/[^"'\s\\]+\.(?:webm|m4v|mov|mkv)(?:\?[^"'\s\\]*)?)["']/i,
  ];
  for (const p of patrones) {
    const m = texto.match(p);
    if (m && m[1]) {
      let url = m[1];
      if (url.startsWith("//")) url = `https:${url}`; // protocolo relativo
      if (!/^https?:\/\//.test(url)) continue;
      if (esPlaceholder(url)) continue; // video demo: no es el capítulo real
      if (/\.(?:js|css|png|jpe?g|gif|svg|woff)(\?|$)/i.test(url)) continue;
      if (/\.mpd(\?|$)|\/manifest\.mpd/i.test(url)) return { url, tipo: "mpd" };
      if (/\.m3u8(\?|$)|\/chunklist/i.test(url)) return { url, tipo: "m3u8" };
      // v11 · .ts suelto (segmento MPEG-TS): el <video> lo acepta como
      // stream crudo — se etiqueta mp4 para que el reproductor lo pruebe
      if (/\.(?:ts|m2ts)(\?|$)/i.test(url)) return { url, tipo: "mp4" };
      if (/\.mp4\b/i.test(url) || /googlevideo|videoplayback/i.test(url)) {
        return { url, tipo: "mp4" };
      }
      // webm/mkv… sin extensión clara: mp4 progresivo
      return { url, tipo: "mp4" };
    }
  }
  return null;
}

// ── Extractores por dominio ─────────────────────────────────

async function extraerMp4Upload(embed: string): Promise<{ url: string; tipo: "mp4" } | null> {
  const html = await obtenerHttp(embed, { timeoutMs: TIMEOUT, referer: embed });
  if (!html) return null;
  // URL directa: https://a3.mp4upload.com:183/d/…/video.mp4 (verificado)
  const m = html.match(/https?:\/\/[a-z0-9.\-]*mp4upload\.com:\d+\/d\/[a-z0-9]+\/video\.mp4[^"'\s]*/i);
  if (m) return { url: m[0], tipo: "mp4" };
  const m2 = html.match(/https?:\/\/[^"'\s]+\.mp4[^"'\s]*/);
  if (m2 && !/mp4upload\.com\/(player|embed)/.test(m2[0])) return { url: m2[0], tipo: "mp4" };
  return null;
}

async function extraerYourUpload(embed: string): Promise<{ url: string; tipo: "mp4" } | null> {
  const html = await obtenerHttp(embed, { timeoutMs: TIMEOUT, referer: embed });
  if (!html) return null;
  const m = html.match(/file\s*:\s*['"]([^'"]+)['"]/);
  if (m && /\.mp4/i.test(m[1])) return { url: m[1], tipo: "mp4" };
  const m2 = html.match(/https?:\/\/[^"'\s]+\.mp4[^"'\s]*/);
  return m2 ? { url: m2[0], tipo: "mp4" } : null;
}

async function extraerStreamTape(embed: string): Promise<Directo | null> {
  const html = await obtenerHttp(embed, { timeoutMs: TIMEOUT, referer: embed });
  if (!html) return null;
  // Patrón público v2: robotlink CON get_video dentro (el corte anterior
  // perdía los últimos 2 caracteres reales del dominio+path)
  const m = html.match(/robotlink[^=]*=\s*['"]([^'"]{25,})['"]/);
  if (m) {
    const crudo = m[1];
    // El string lleva ~20 caracteres de basura delante; nos quedamos con
    // lo que va de "get_video" hacia atrás hasta encontrar "//"
    const idx = crudo.indexOf("get_video");
    if (idx > 0) {
      const cola = crudo.slice(0, idx + 200);
      const mUrl = cola.match(/\/\/[^"']+get_video[^"']*/);
      if (mUrl) {
        const url = `https:${mUrl[0].replace(/[\s"']+$/, "")}`;
        if (/get_video|\.mp4/.test(url)) return { url, tipo: "mp4" };
      }
    }
  }
  // Fallback: cualquier link get_video completo en el HTML
  const m2 = html.match(/https?:\/\/[^"'\s]*get_video\?[^"'\s]*/);
  if (m2) return { url: m2[0], tipo: "mp4" };
  const m3 = buscarDirectoEn(html);
  return m3 ?? null;
}

async function extraerDood(embed: string): Promise<{ url: string; tipo: "mp4" } | null> {
  // Normalizamos el dominio de descarga (doodstream cambia TLD a menudo)
  const mHost = embed.match(/https?:\/\/([^/]+)\/e\/([a-z0-9]+)/i);
  if (!mHost) return null;
  const [, host, id] = mHost;
  const html = await obtenerHttp(embed, { timeoutMs: TIMEOUT, referer: embed });
  if (!html) return null;
  const mPass = html.match(/\/pass_md5\/([^'"\/]+)/);
  if (mPass) {
    // v2: se pide el token REAL al host (antes se inventaba un MD5 local
    // y la verificación fallaba SIEMPRE → todos los Dood descartados)
    const urlPass = `https://${host}/pass_md5/${mPass[1]}`;
    const token = await obtenerHttp(urlPass, {
      timeoutMs: 5000,
      referer: embed,
      headers: { Range: "bytes=0-1024" },
    });
    if (token) {
      const mCdn = html.match(/window\.\w+\s*=\s*['"]([^'"]*\/[^'"]*)['"]/);
      const cdn = mCdn ? mCdn[1].replace(/\/$/, "") : `https://${host}`;
      const extra = ["comment", String(Math.random()).slice(2, 9), "1", "1"].join("-");
      const url = `${cdn}/${token}${extra}?token=${mPass[1]}&expiry=${Date.now()}`;
      return { url, tipo: "mp4" };
    }
    // fallback: MD5 local como antes (algunos clones no sirven /pass_md5)
    const tokenLocal = createHash("md5").update(mPass[1] + Date.now().toString()).digest("hex");
    const mCdn2 = html.match(/window\.\w+\s*=\s*['"]([^'"]+)['"]/);
    const cdn2 = mCdn2 ? mCdn2[1] : `https://${host}`;
    const url2 = `${cdn2.replace(/\/$/, "")}/d/${tokenLocal}?token=${mPass[1]}&expiry=${Date.now()}`;
    return { url: url2, tipo: "mp4" };
  }
  void id;
  return null;
}

async function extraerOkRu(embed: string): Promise<Directo | null> {
  const html = await obtenerHttp(embed, { timeoutMs: TIMEOUT, referer: embed });
  if (!html) return null;
  // v2: data-options puede venir con &quot; (HTML normal), %22 (una vez
  // codificada) o %2522 (dos veces) — antes solo se probaba %22
  const candidatos: string[] = [];
  const mAttr = html.match(/data-options="([^"]+)"/);
  if (mAttr) candidatos.push(mAttr[1]);
  for (const mOpts of html.matchAll(/"data-options"\s*:\s*"([^"]+)"/g)) candidatos.push(mOpts[1]);
  for (const crudo of candidatos) {
    let decodificado = crudo;
    for (let i = 0; i < 3; i++) {
      try {
        const paso = decodeURIComponent(decodificado);
        if (paso === decodificado) break;
        decodificado = paso.replace(/\\?"/g, '"');
      } catch {
        break;
      }
    }
    const mUrl = decodificado.match(/"movie"\s*:\s*\{[\s\S]{0,400}?"src"\s*:\s*"([^"]+)"/);
    if (mUrl) return { url: mUrl[1], tipo: /\.m3u8/.test(mUrl[1]) ? "m3u8" : "mp4" };
    const mUrl2 = decodificado.match(/"src"\s*:\s*"([^"]+)"/);
    if (mUrl2 && /^https?:\/\//.test(mUrl2[1])) {
      return { url: mUrl2[1], tipo: /\.m3u8/.test(mUrl2[1]) ? "m3u8" : "mp4" };
    }
  }
  // fallback directo
  const m2 = html.match(/https?:\/\/[^"'\s]+\.m3u8[^"'\s]*/);
  if (m2) return { url: m2[0], tipo: "m3u8" };
  const m3 = html.match(/https?:\/\/[^"'\s]+\.mp4[^"'\s]*/);
  return m3 ? { url: m3[0], tipo: "mp4" } : null;
}

async function extraerVoe(embed: string): Promise<Directo | null> {
  // v3 · FASE REPRODUCCIÓN TOTAL: Voe entrega una página intermedia
  // "Redirecting..." cuyo script hace window.location.href = "otro dominio"
  // (p. ej. voe.sx → arianathankspecial.com). Hay que SEGUIR ese redirect
  // (hasta 4 saltos) antes de buscar el link en la página final.
  let actual = embed;
  const vistos = new Set<string>();
  for (let salto = 0; salto < 4; salto++) {
    if (vistos.has(actual)) break;
    vistos.add(actual);
    const html = await obtenerHttp(actual, { timeoutMs: TIMEOUT, referer: actual });
    if (!html) return null;
    // ¿página de redirección JS? → extraer el destino y repetir allí
    const redirect =
      html.match(/window\.location\.href\s*=\s*'(https?:\/\/[^']+)'/) ||
      html.match(/window\.location\.href\s*=\s*"(https?:\/\/[^"]+)"/) ||
      html.match(/location\.replace\(\s*'(https?:\/\/[^']+)'\s*\)/) ||
      html.match(/location\.replace\(\s*"(https?:\/\/[^"]+)"\s*\)/) ||
      html.match(/window\.location\s*=\s*'(https?:\/\/[^']+)'/);
    if (redirect && redirect[1] && !vistos.has(redirect[1])) {
      actual = redirect[1];
      continue;
    }
    // página final: buscar el directo (JSON entre promesas + packer)
    const fuentes: string[] = [html];
    const desemp = desempaquetar(html);
    if (desemp && desemp !== html) fuentes.push(desemp);
    for (const texto of fuentes) {
      const patrones = [
        /https?:\/\/[^"'\s\\]+\.mp4[^"'\s\\]*/,
        /https?:\/\/[^"'\s\\]+\.m3u8[^"'\s\\]*/,
        /'(https?:\/\/[^'\\]+chunklist[^']+)'/,
        /"(https?:\/\/[^"\\]+playlist\.m3u8[^"]*)"/,
      ];
      for (const p of patrones) {
        const m = texto.match(p);
        if (m && !/voe\.[a-z]+\/e\//.test(m[0])) {
          return {
            url: m[0],
            tipo: /\.m3u8/.test(m[0]) || /playlist|chunklist/.test(m[0]) ? "m3u8" : "mp4",
          };
        }
      }
    }
    return null;
  }
  return null;
}

/** GET del embed devolviendo también la URL FINAL tras redirecciones:
 *  los mirrors (uqload.cx → uqload.vc) exigen que el referer del CDN sea
 *  el host final; con obtenerHttp normal se pierde. Nunca lanza. */
async function obtenerEmbedFinal(
  url: string
): Promise<{ html: string | null; urlFinal: string | null }> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT);
  try {
    const res = await fetch(url, {
      method: "GET",
      signal: ctrl.signal,
      redirect: "follow",
      headers: {
        "User-Agent": siguienteUA(),
        Accept: "text/html,application/xhtml+xml,*/*;q=0.8",
        Referer: url,
      },
    });
    if (!res.ok) return { html: null, urlFinal: res.url || null };
    const html = await res.text();
    return { html, urlFinal: res.url || null };
  } catch {
    return { html: null, urlFinal: null };
  } finally {
    clearTimeout(t);
  }
}

/** Familia StreamWish (sfastwish · hgcloud · embedwish · bysekoze ·
 *  filemoon · ryderjet · byselapuix · uqload · mixdrop · vidmoly ·
 *  vidhide · luluvid · savefiles · hglink · listeamed · burstcloud ·
 *  kwik…): el embed monta sources con el .m3u8/.mp4 final, a veces
 *  empaquetado con eval(p,a,c,k,e,d) — v2 lo DESEMPAQUETA.
 *  v4: los mirrors redirigen el embed a otro TLD (uqload.cx → uqload.vc)
 *  y el CDN SOLO acepta el referer del host FINAL: se resuelve la
 *  redirección y se usa como referer (antes: 403 del CDN). */
/** Espejos hermanos de la familia StreamWish: el MISMO /e/{id} vive
 *  en varios dominios y solo algunos tienen la puerta JS "Page is
 *  loading" (streamwish.to la tiene; swhoi.com no — verificado). */
const ESPEJOS_STREAMWISH = ["swhoi.com", "wishfast.top", "streamwish.to", "embedwish.com"];

/** ¿Página puerta JS de la familia StreamWish? (carga /main.js y
 *  recarga con cookie — inútil desde el servidor). */
function esPuertaStreamWish(html: string | null): boolean {
  return !html || (html.length < 1500 && /page is loading|\/main\.js/i.test(html));
}

/** Busca el directo en el HTML (con desempaquetado packer). */
function directoDesdeHtml(html: string, referer: string): Directo | null {
  const fuentes: string[] = [html];
  const desemp = desempaquetar(html);
  if (desemp && desemp !== html) fuentes.push(desemp);
  for (const texto of fuentes) {
    const directo = buscarDirectoEn(texto);
    if (directo) return { ...directo, referer };
  }
  return null;
}

async function extraerStreamWish(embed: string): Promise<Directo | null> {
  let { html, urlFinal } = await obtenerEmbedFinal(embed);
  // Puerta JS (streamwish.to "Page is loading"): se rota por los
  // espejos hermanos del mismo vídeo hasta uno sin puerta.
  if (esPuertaStreamWish(html)) {
    for (const host of ESPEJOS_STREAMWISH) {
      if (embed.includes(host)) continue;
      const alt = embed.replace(/^https?:\/\/[^\/]+/, `https://${host}`);
      const r = await obtenerEmbedFinal(alt);
      if (r.html && !esPuertaStreamWish(r.html)) {
        const d = directoDesdeHtml(r.html, r.urlFinal || alt);
        if (d) return d;
      }
    }
  }
  if (!html) return null;
  // El CDN exige el referer del host FINAL (uqload.cx → uqload.vc): se
  // devuelve junto al link para que proxy y verificación lo usen.
  const referer = urlFinal || embed;
  const d = directoDesdeHtml(html, referer);
  return d;
}

/** v9 · DAILYMOTION: los sitios latinos usan mucho sus embeds. La
 *  API pública /player/metadata/video/{id} devuelve JSON con
 *  qualities {auto,1080,720…}.url = m3u8 directo. Verificado. */
async function extraerDailymotion(embed: string): Promise<Directo | null> {
  const m =
    embed.match(/dailymotion\.com\/embed\/video\/([a-z0-9]+)/i) ||
    embed.match(/dailymotion\.com\/video\/([a-z0-9]+)/i) ||
    embed.match(/dai\.ly\/([a-z0-9]+)/i);
  if (!m) return null;
  const api = `https://www.dailymotion.com/player/metadata/video/${m[1]}`;
  const json = await obtenerHttp(api, {
    timeoutMs: TIMEOUT,
    referer: "https://www.dailymotion.com/",
    reintentos: 0,
  });
  if (!json || !json.trimStart().startsWith("{")) return null;
  try {
    const meta = JSON.parse(json) as {
      qualities?: Record<string, { url?: string; type?: string }[]>;
      error?: unknown;
    };
    if (meta.error || !meta.qualities) return null;
    const orden = ["auto", "1080", "720", "480", "380", "240"];
    const claves = Object.keys(meta.qualities).sort(
      (a, b) => (orden.indexOf(a) + 1 || 99) - (orden.indexOf(b) + 1 || 99)
    );
    for (const clave of claves) {
      const lista = meta.qualities[clave] ?? [];
      const hls = lista.find((q) => q.type === "application/x-mpegURL" && q.url);
      if (hls?.url && !esPlaceholder(hls.url)) {
        return { url: hls.url, tipo: "m3u8" };
      }
    }
    for (const clave of claves) {
      const cualquiera = (meta.qualities[clave] ?? []).find((q) => q.url);
      if (cualquiera?.url && /m3u8|mp4/i.test(cualquiera.url)) {
        return { url: cualquiera.url, tipo: /\.m3u8/i.test(cualquiera.url) ? "m3u8" : "mp4" };
      }
    }
  } catch {
    /* JSON raro */
  }
  return null;
}

/** Player HLS zilla-networks (usado por AnimeGratis y JkAnime):
 *  /play/{id} → página con el m3u8 final en JS. */
async function extraerZilla(embed: string): Promise<Directo | null> {
  const html = await obtenerHttp(embed, { timeoutMs: TIMEOUT, referer: embed });
  if (!html) return null;
  const m =
    html.match(/["'](https?:\/\/[^"']+\.m3u8[^"']*)["']/) ||
    html.match(/file\s*[:=]\s*["'](https?:\/\/[^"']+)["']/);
  if (m && m[1] && /^https?:\/\//.test(m[1])) {
    return { url: m[1], tipo: /\.m3u8|playlist/i.test(m[1]) ? "m3u8" : "mp4" };
  }
  return null;
}

/** Extractor GENÉRICO de último recurso para cualquier host con embed
 *  HTML estático (incluye desempaquetado packer). */
async function extraerGenerico(embed: string): Promise<Directo | null> {
  const html = await obtenerHttp(embed, { timeoutMs: TIMEOUT, referer: embed, reintentos: 0 });
  if (!html) return null;
  const fuentes: string[] = [html];
  const desemp = desempaquetar(html);
  if (desemp && desemp !== html) fuentes.push(desemp);
  for (const texto of fuentes) {
    const directo = buscarDirectoEn(texto);
    if (directo) return directo;
  }
  return null;
}

/** Byse (filemoon.sx y mirrors byse*): la nueva SPA "Byse Frontend"
 *  no tiene el video en el HTML — se pide a /api/videos/{code} y llega
 *  CIFRADO: playback {iv, payload, key_parts[30], version}. La clave se
 *  reconstruye así (descompilado del bundle 2026-11-19):
 *   · versión N (1-20) → partes con índices [N, 31-N] (1-based)
 *   · cada parte se decodifica base64url y se CONCATENAN (32 bytes)
 *   · AES-256-GCM(key, iv, payload) → JSON {sources:[{url}]} (m3u8)
 *  Si el host no tiene la API (mirrors viejos), cae al extractor
 *  StreamWish clásico. */
async function extraerByse(embed: string): Promise<Directo | null> {
  const m = embed.match(/\/e\/([a-z0-9]{6,})/i);
  if (!m) return null;
  let base: string;
  try {
    base = new URL(embed).origin;
  } catch {
    return null;
  }
  const api = `${base}/api/videos/${m[1]}`;
  const json = await obtenerHttp(api, { timeoutMs: 5000, referer: embed, reintentos: 0 });
  if (!json || !json.trimStart().startsWith("{")) return null;
  let pb: { iv?: string; payload?: string; key_parts?: string[]; version?: string | number };
  try {
    const meta = JSON.parse(json) as { playback?: typeof pb };
    pb = meta?.playback ?? {};
    if (!pb.payload || !pb.iv || !Array.isArray(pb.key_parts) || pb.key_parts.length === 0) return null;
  } catch {
    return null;
  }
  const b64u = (s: string): Uint8Array => {
    const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
    return new Uint8Array(
      Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/") + pad, "base64")
    );
  };
  const v = parseInt(String(pb.version), 10);
  if (!Number.isFinite(v) || v < 1 || v > 20) return null;
  const partes = [v, 31 - v]
    .map((i) => pb.key_parts?.[i - 1])
    .filter((s): s is string => typeof s === "string" && s.length > 0);
  if (partes.length === 0) return null;
  const decodificadas = partes.map(b64u);
  const keyBytes = new Uint8Array(decodificadas.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of decodificadas) {
    keyBytes.set(p, off);
    off += p.length;
  }
  if (keyBytes.length !== 16 && keyBytes.length !== 24 && keyBytes.length !== 32) return null;
  const cryptoRef = globalThis.crypto;
  if (!cryptoRef?.subtle) return null;
  try {
    const key = await cryptoRef.subtle.importKey("raw", keyBytes.buffer as ArrayBuffer, "AES-GCM", false, ["decrypt"]);
    const plain = await cryptoRef.subtle.decrypt(
      { name: "AES-GCM", iv: b64u(pb.iv).buffer as ArrayBuffer },
      key,
      b64u(pb.payload).buffer as ArrayBuffer
    );
    const texto = new TextDecoder().decode(plain);
    const data = JSON.parse(texto) as { sources?: { url?: string }[] };
    const src = data.sources?.find((s) => s.url && /^https?:\/\//.test(s.url))?.url;
    if (src && !esPlaceholder(src)) {
      return { url: src, tipo: /\.m3u8/i.test(src) ? "m3u8" : "mp4" };
    }
  } catch {
    /* payload corrupto o clave cambiada */
  }
  return null;
}

/** Byse primero; si el host no tiene la API (mirror viejo), StreamWish. */
async function extraerByseConFallback(embed: string): Promise<Directo | null> {
  const porApi = await extraerByse(embed);
  if (porApi) return porApi;
  return await extraerStreamWish(embed);
}

/** NUPLOAD (nupload.my) — CDN HLS con JS ofuscado (medido en vivo
 *  2026-12, Rent a Girlfriend T3 en pelisflix):
 *   1. La página define un array de strings base64 y lo decodifica con
 *      `String.fromCharCode(parseInt(atob(v).replace(/\D/g,'')) - N)`
 *      → arma la URL base del CDN (https://sv3.ibra.lat/).
 *   2. Un token de sesión `sesz="…"` viaja como ?s= del master.
 *   3. El master 302-redirige al .m3u8 real (el proxy sigue el redirect).
 * El decodificador es GENÉRICO: saca el array y la constante N de
 * CUALQUIER página nupload (rotan nombres de variables por carga). */
async function extraerNupload(embed: string): Promise<Directo | null> {
  const html = await obtenerHttp(embed, { timeoutMs: TIMEOUT, referer: embed });
  if (!html) return null;
  // constante de la resta (rotar el número solo cambia este grupo)
  const mConst = html.match(
    /parseInt\(atob\(\w+\)\.replace\([^)]*\)[^)]*\)\s*-\s*(\d{5,9})\)/
  );
  if (!mConst) return null;
  const resta = parseInt(mConst[1], 10);
  // TODOS los arrays de strings base64 del HTML: el bueno es el que
  // decodifica a una URL http(s)
  const arrays = html.matchAll(
    /(?:var\s+)?\w+\s*=\s*\[("[A-Za-z0-9+/=]{8,60}"(?:\s*,\s*"[A-Za-z0-9+/=]{8,60}"){5,40})\]/g
  );
  for (const arr of arrays) {
    const elems = arr[1].match(/"([^"]+)"/g) ?? [];
    let base = "";
    for (const e of elems) {
      try {
        const dec = Buffer.from(e.slice(1, -1), "base64").toString("utf-8");
        const digitos = dec.replace(/\D/g, "");
        if (!digitos) continue;
        const n = parseInt(digitos, 10) - resta;
        if (n > 31 && n < 0x10ffff) base += String.fromCharCode(n);
      } catch {
        /* elemento roto */
      }
    }
    if (/^https?:\/\/\S{6,120}$/.test(base)) {
      // token de sesión: el player arma `base+"?s="+sesz` — se localiza
      // la VARIABLE por su uso y luego su asignación (rotan nombres).
      let urlSesion = base;
      const mVar = html.match(/"\?s="\s*\+\s*(\w+)/);
      if (mVar) {
        const mSes = new RegExp(`${mVar[1]}\\s*=\\s*"([A-Za-z0-9]{20,90})"`).exec(html);
        if (mSes) urlSesion = `${base}?s=${mSes[1]}`;
      }
      // v1.1 · La URL ?s= es DE UN SOLO USO (segunda petición → 404):
      // se consume UNA vez aquí y se devuelve la URL FINAL del redirect
      // (https://sv3.ibra.lat/xx/yy/hash.m3u8) que es durable — hls.js
      // puede re-pedirla tantas veces como quiera.
      try {
        const origen = new URL(embed).origin;
        const res = await fetch(urlSesion, {
          redirect: "manual",
          headers: {
            "User-Agent": siguienteUA(),
            Accept: "*/*",
            Referer: embed,
            Origin: origen,
          },
        });
        const loc = res.headers.get("location");
        if (loc && /\.m3u8/i.test(loc)) {
          return { url: loc.startsWith("http") ? loc : new URL(loc, base).toString(), tipo: "m3u8" };
        }
        // sin redirect: la propia URL ya es el master durable
        if (res.status === 200) return { url: urlSesion, tipo: "m3u8" };
      } catch {
        /* sin redirect: se devuelve la URL de sesión */
      }
      return { url: urlSesion, tipo: "m3u8" };
    }
  }
  return null;
}

const EXTRACTORES: { patron: RegExp; fn: (url: string) => Promise<Directo | null> }[] = [
  { patron: /mp4upload\.com/i, fn: extraerMp4Upload },
  { patron: /yourupload\.com|vidcache\.net/i, fn: extraerYourUpload },
  { patron: /streamtape|stape\.net/i, fn: extraerStreamTape },
  { patron: /dood(stream|\.to|\.com|\.sx|\.la|\.wf|\.yt|\.cx)|ds2play|d0000d|d000d|d\.(?:oodle|s2play)/i, fn: extraerDood },
  { patron: /ok\.ru|odnoklassniki|mail\.ru/i, fn: extraerOkRu },
  { patron: /voe\.[a-z]+|voe-|voeunblocked/i, fn: extraerVoe },
  // nupload.my — CDN propio con JS ofuscado (Rent a Girlfriend T3 pelisflix)
  { patron: /nupload\.[a-z]+/i, fn: extraerNupload },
  // familia Byse (filemoon y mirrors): API cifrada primero, packer después
  {
    patron: /filemoon|bysesukior|bysekoze|byselapuix|byseapuix|bysezoxexe/i,
    fn: extraerByseConFallback,
  },
  // familia StreamWish (clones con el mismo player JS)
  {
    patron: /sfastwish|hgcloud|embedwish|bysekoze|byselapuix|byseapuix|bysezoxexe|ryderjet|filemoon|streamwish|flaswish|uqload|mixdrop|vidmoly|streamlare|streamsb|embedsb|fembed|mxdrop|sendvid|vidhide|vidhidepro|streamhide|luluvid|savefiles|hglink|listeamed|burstcloud|kwik|4meplayer|p2pstream|upns\.pro|ghbrisk|dhtpre|vidguada|mvidoo|playerx\d*|playmox|files\.im|filebox|streamhub|vidfast|smoothpre|embtaku|swhoi|wishfast|megafilen/i,
    fn: extraerStreamWish,
  },
  { patron: /dailymotion\.com|dai\.ly/i, fn: extraerDailymotion },
  { patron: /zilla-networks\.com|jkplayer\/um/i, fn: extraerZilla },
  // último recurso: extractor genérico para cualquier otro host
  { patron: /^https?:\/\//i, fn: extraerGenerico },
];

/** Resuelve UNA URL de servidor a su link directo (o null).
 *  FAST STREAM: cada embed tiene un tope corto (3.5s) — un host lento no
 *  puede frenar el resto (Vgfplay/Voe tardaban 15s en fallar y el
 *  reproductor esperaba 90s). Devuelve null y queda como nivel 3
 *  (el proxy lo reintenta al vuelo si hace falta). */
export async function extraerDirecto(
  url: string
): Promise<Directo | null> {
  if (/\.m3u8(\?|$)/i.test(url) || /\/m3u8\//i.test(url))
    return esPlaceholder(url) ? null : { url, tipo: "m3u8" };
  // v10 · DASH: manifiesto .mpd directo (el player usa dash.js)
  if (/\.mpd(\?|$)/i.test(url) || /\/manifest\.mpd/i.test(url))
    return esPlaceholder(url) ? null : { url, tipo: "mpd" };
  if (/\.(mp4|webm|m4v|mov|mkv)(\?|$)/i.test(url))
    return esPlaceholder(url) ? null : { url, tipo: "mp4" };
  let fn: ((u: string) => Promise<Directo | null>) | null = null;
  for (const e of EXTRACTORES) {
    if (e.patron.test(url)) {
      fn = e.fn;
      break;
    }
  }
  if (!fn) return null;
  const TOPE_EMBED_MS = 3500;
  return await Promise.race([
    fn(url),
    new Promise<null>((r) => setTimeout(() => r(null), TOPE_EMBED_MS)),
  ]);
}

function rangoPrioridad(servidor: string): number {
  const s = servidor.toLowerCase().replace(/\s/g, "");
  for (let i = 0; i < PRIORIDAD.length; i++) {
    if (s.includes(PRIORIDAD[i].replace("m3u8", "hls"))) return i;
  }
  return PRIORIDAD.length + 1;
}

/** Sonda de latencia real: para m3u8 mide el PRIMER SEGMENTO (no el playlist,
 *  que puede responder 200 aunque los segmentos estén bloqueados por Cloudflare). */
async function sondarServidor(s: { url: string; tipo: string }): Promise<number | null> {
  if (s.tipo === "m3u8") {
    const texto = await obtenerHttp(s.url, { timeoutMs: 5000 });
    if (!texto || !texto.startsWith("#EXTM3U")) return null;
    const linea = texto
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith("#"));
    if (!linea) return null;
    try {
      const seg = new URL(linea, s.url).toString();
      return await latenciaMs(seg, s.url);
    } catch {
      return null;
    }
  }
  return await latenciaMs(s.url, s.url);
}

/** Verificación de un link mp4 que rechaza HEAD: GET con Range 0-1024. */
async function rangoMs(url: string, referer?: string): Promise<number | null | "muerto"> {
  const inicio = Date.now();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 5000);
  try {
    const res = await fetch(url, {
      method: "GET",
      signal: ctrl.signal,
      redirect: "follow",
      headers: {
        "User-Agent": siguienteUA(),
        Range: "bytes=0-1024",
        ...(referer ? { Referer: referer } : {}),
      },
    });
    if (!res.ok && res.status !== 206) {
      // v13 · MUERTE DEFINITIVA: 403/410/451 del CDN = link caducado
      // (firma vencida, hotlink bloqueado). Se distingue del timeout:
      // este link JAMÁS funcionará para nadie.
      if (res.status === 403 || res.status === 410 || res.status === 451) return "muerto";
      return null;
    }
    void res.body?.cancel().catch(() => {});
    return Date.now() - inicio;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

/** VERIFICACIÓN de un link directo antes de ofrecerlo al reproductor:
 *  mp4 → HEAD (con fallback GET+Range) · m3u8 → playlist + 1er segmento ·
 *  mpd → manifiesto XML DASH (si responde, dash.js lo reproduce).
 *  Devuelve la latencia en ms o null si el link NO es reproducible. */
async function verificarServidor(
  s: { url: string; tipo: "mp4" | "m3u8" | "mpd" },
  referer?: string
): Promise<number | null | "muerto"> {
  if (s.tipo === "m3u8") return await sondarServidor(s);
  if (s.tipo === "mpd") {
    // manifiesto DASH: basta con que responda XML de MPD válido
    const texto = await obtenerHttp(s.url, { timeoutMs: 5000 });
    if (!texto || !/<MPD|<\?xml/i.test(texto.slice(0, 600))) return null;
    return 1;
  }
  const ms = await latenciaMs(s.url, referer);
  if (typeof ms === "number") return ms;
  const ms2 = await rangoMs(s.url, referer);
  if (ms2 === "muerto") return "muerto";
  return typeof ms2 === "number" ? ms2 : null;
}

/**
 * Resuelve la lista de servidores de un episodio (REPRODUCTOR UNIVERSAL v2):
 *  1. Extrae el link directo de CADA servidor (en paralelo, packer incluido).
 *  2. VERIFICA cada link con su Referer → los verificados van arriba.
 *  3. NO se descarta a quien falló la verificación (Cloudflare puede bloquear
 *     el HEAD del datacenter pero no al usuario final): se ofrece como
 *     "extraído", y el proxy resuelve al vuelo si el link murió.
 *  4. Embeds sin extractor: se ofrecen como NIVEL 3 — el proxy los extrae
 *     bajo demanda cuando el reproductor pide el stream.
 *  5. Orden: idioma LATINO primero → nivel de confianza → prioridad de
 *     host → latencia medida.
 */
export async function resolverServidores(crudos: ServidorVideo[]): Promise<ServidorVideo[]> {
  const dedup = new Map<string, ServidorVideo>();
  for (const s of crudos) {
    if (!s.url || !/^https?:\/\//.test(s.url)) continue;
    if (!dedup.has(s.url)) dedup.set(s.url, s);
  }
  const lista = [...dedup.values()];
  if (lista.length === 0) return [];

  // FAST STREAM: la extracción es rápida (~2s en paralelo); la VERIFICACIÓN
  // (HEAD a los CDNs) puede tardar 13s+ desde un datacenter — no puede
  // bloquear la entrega. Se entregan los servidores en cuanto están
  // extraídos, con un presupuesto total corto de verificación para el
  // primero (el que reproduce) y verificación en segundo plano para el
  // resto (la próxima petición ya la tiene cacheada con ms reales).
  const t0 = Date.now();
  const PRESUPUESTO_VERIFICACION_MS = 2500;

  const resueltos = await Promise.all(
    lista.map(async (s): Promise<ServidorVideo> => {
      // Enlaces externos (Mega/1Fichier): sin stream propio → se ofrecen
      // como "external" al final de la lista (v2: antes se descartaban)
      if (s.tipo === "external") {
        return { ...s, resuelto: false, nivelConfianza: 3 };
      }
      const directo =
        s.tipo === "mp4" || s.tipo === "m3u8" || s.tipo === "mpd"
          ? { url: s.url, tipo: s.tipo as "mp4" | "m3u8" | "mpd" }
          : await extraerDirecto(s.url);
      // PLACEHOLDER (video demo de un embed muerto): NO se aprende su host
      // ni se ofrece como resuelto — cae a nivel 3 y el orden lo manda al fondo
      if (directo?.url && esPlaceholder(directo.url)) {
        return { ...s, resuelto: false, nivelConfianza: 4 } satisfies ServidorVideo;
      }
      // v5: el host del link EXTRAÍDO también se aprende en la whitelist
      // del proxy (a-delivery42.mxcontent.net, strm10.uqload.vc…): antes
      // solo se aprendían los embeds crudos y el proxy daba 403 fijo.
      if (directo?.url) aprenderHosts([directo.url]);
      if (!directo) {
        // NIVEL 3: sin extractor → embed tal cual; el proxy extrae al vuelo
        return { ...s, resuelto: false, nivelConfianza: 3 };
      }
      // Referer del CDN: para la familia StreamWish/uqload el válido es el
      // del host FINAL tras redirección (uqload.cx → uqload.vc): el propio
      // extraerDirecto lo devuelve en directo.referer. Si no, el del embed.
      const referer = directo.referer || (/^https?:\/\//.test(s.url) ? s.url : undefined);
      // FAST STREAM: solo se verifica si queda PRESUPUESTO (los HEAD a
      // CDNs lentos desde datacenter son los 13s de espera). Sin
      // presupuesto se entrega como "extraído" (nivel 2) — el proxy
      // re-extracta al vuelo si hiciera falta.
      if (Date.now() - t0 > PRESUPUESTO_VERIFICACION_MS) {
        return {
          ...s,
          tipo: directo.tipo,
          url: directo.url,
          streamUrl: urlProxy(directo.url, referer),
          resuelto: true,
          nivelConfianza: 2,
        } satisfies ServidorVideo;
      }
      const ms = await Promise.race([
        verificarServidor(
          { url: directo.url, tipo: directo.tipo },
          referer
        ),
        // corte individual: nunca más de lo que queda del presupuesto
        new Promise<null>((r) => setTimeout(() => r(null), PRESUPUESTO_VERIFICACION_MS)),
      ]);
      // v13 · MUERTO VERIFICADO (403/410 del CDN): el link está
      // caducado para TODO el mundo → nivel 4 = se DESCARTA. Antes
      // quedaba como nivel 2 y el reproductor lo intentaba primero
      // (ciclo de «reconectando la señal»).
      if (ms === "muerto") {
        return { ...s, resuelto: false, nivelConfianza: 4 } satisfies ServidorVideo;
      }
      const nivel = ms !== null ? 1 : 2;
      return {
        ...s,
        tipo: directo.tipo,
        url: directo.url,
        // streamUrl apunta al proxy propio: /api/v1/stream?url=…&ref=…
        streamUrl: urlProxy(directo.url, referer),
        resuelto: true,
        nivelConfianza: nivel,
        ...(ms !== null ? { ms } : {}),
      } satisfies ServidorVideo;
    })
  );

  // Orden final: idioma LATINO primero; nivel de confianza (verificado >
  // extraído > embed); prioridad de host; latencia medida.
  // Los PLACEHOLDERS (nivel 4: embed muerto que devuelve un video demo)
  // se DESCARTAN: no se ofrecen al reproductor.
  const prefIdioma = (i?: string) => (i === "latino" ? 0 : 1);
  return resueltos
    .filter((s) => (s.nivelConfianza ?? 3) < 4)
    .sort((a, b) => {
    const la = prefIdioma(a.idioma);
    const lb = prefIdioma(b.idioma);
    if (la !== lb) return la - lb;
    const na = a.nivelConfianza ?? 3;
    const nb = b.nivelConfianza ?? 3;
    if (na !== nb) return na - nb;
    const ra = rangoPrioridad(a.servidor);
    const rb = rangoPrioridad(b.servidor);
    if (ra !== rb) return ra - rb;
    if (a.ms != null && b.ms != null) return a.ms - b.ms;
    if (a.ms != null) return -1;
    if (b.ms != null) return 1;
    return 0;
  });
}
