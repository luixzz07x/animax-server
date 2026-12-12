// ─────────────────────────────────────────────────────────────
// ANIMAX · Integración TELEGRAM
// ─────────────────────────────────────────────────────────────
//  Extrae videos PÚBLICOS de canales de Telegram y los reproduce
//  en la app sin entrar a Telegram:
//
//  1. t.me/<canal>/<id>?embed=1  → widget público del post.
//     · videos ligeros: <video src="https://cdnX.telesco.pe/…mp4?token=…">
//       → MP4 directo reproducible/descargable (EXTRAÍBLE).
//     · videos pesados: "Media is too big" → solo en la app oficial.
//     · canales con copyright: "Please open Telegram to view this
//       post" → sin datos públicos.
//  2. El token de telesco.pe caduca (~1 h): NUNCA se cachea la URL
//     del MP4; se resuelve al vuelo al reproducir/descargar.
//  3. Descubrimiento de canales vía lyzem.com (buscador público
//     de Telegram) + el usuario puede pegar cualquier link t.me.
//
//  Verificado en la fase de investigación (nov 2026): telesco.pe
//  responde 206 con Range y SIN referer desde el servidor.
// ─────────────────────────────────────────────────────────────

import { obtenerHttp } from "./http";
import { db } from "@/lib/db";

/* ═══════════════════════════════════════════════════════════
 * TIPOS
 * ═══════════════════════════════════════════════════════════ */

export type TipoPostTG = "video" | "grande" | "doc" | "otro";

export interface PostTG {
  canal: string;
  postId: number;
  tipo: TipoPostTG;
  /** reproducible/descargable directo (MP4 público) */
  extraible: boolean;
  titulo: string;
  duracion?: string;
  fecha?: string;
  numero?: number;
  anime?: string;
  /** "latino" | "sub" | "" (desconocido) */
  idioma: string;
  url: string;
}

export interface DatosCanalTG {
  canal: string;
  nombre?: string;
  maxPost: number;
  /** posts visibles (sin los restringidos) */
  posts: PostTG[];
  /** posts ocultos por Telegram (copyright/álbumes) */
  restringidos: number;
  extraibles: number;
}

export interface SugerenciaCanal {
  canal: string;
  nombre?: string;
}

/* ═══════════════════════════════════════════════════════════
 * NORMALIZACIÓN DE ENTRADA
 * ═══════════════════════════════════════════════════════════ */

/** Acepta "@canal", "t.me/canal", "https://t.me/canal/123",
 *  "https://telegram.me/canal", "canal" → { canal, postId? } */
export function normalizarCanal(entrada: string): { canal: string; postId?: number } | null {
  let s = entrada.trim();
  if (!s) return null;
  // quie
  s = s.replace(/^@/, "");
  const m = s.match(/(?:t(?:elegram)?\.me|telegram\.org)\/([A-Za-z0-9_]{3,64})(?:\/(\d{1,8}))?/i);
  if (m) {
    return {
      canal: m[1],
      postId: m[2] ? Number.parseInt(m[2], 10) : undefined,
    };
  }
  // username suelto (solo si parece username válido y no una frase)
  if (/^[A-Za-z0-9_]{3,64}$/.test(s) && !/[ ]/.test(s)) {
    return { canal: s };
  }
  return null;
}

/* ═══════════════════════════════════════════════════════════
 * PARSEO DEL EMBED (widget público)
 * ═══════════════════════════════════════════════════════════ */

function decodificarEntidades(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, h: string) => String.fromCodePoint(Number.parseInt(h, 16)))
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

function limpiarTexto(s: string): string {
  return decodificarEntidades(
    s
      .replace(/<br\s*\/?>/gi, " ")
      .replace(/<[^>]+>/g, "")
  )
    .replace(/\s+/g, " ")
    .trim();
}

/** Parsea el HTML del embed de un post → PostTG (sin mp4 cacheado). */
export function parsearEmbed(html: string, canal: string, postId: number): PostTG | null {
  // post borrado / inexistente / canal privado
  if (html.includes("Post not found") || html.includes("tgme_widget_message_error")) return null;

  const tituloM = html.match(/<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/);
  const titulo = tituloM ? limpiarTexto(tituloM[1]).slice(0, 200) : "";

  const durM = html.match(/class="message_video_duration[^"]*"[^>]*>([^<]+)</);
  const duracion = durM ? durM[1].trim() : undefined;

  const fechaM = html.match(/<time[^>]*datetime="(\d{4}-\d{2}-\d{2})/);
  const fecha = fechaM ? fechaM[1] : undefined;

  const mp4 = html.match(/<video src="(https:\/\/cdn\d*\.telesco\.pe\/[^"]+)"/);
  const esDoc = /tgme_widget_message_document/.test(html);
  const thumbVideo = /tgme_widget_message_video_thumb/.test(html);
  const restringido = /Please open Telegram to view this post/.test(html);

  let tipo: TipoPostTG;
  let extraible: boolean;
  if (mp4) {
    tipo = "video";
    extraible = true;
  } else if (thumbVideo || html.includes("Media is too big")) {
    tipo = "grande";
    extraible = false;
  } else if (esDoc) {
    tipo = "doc";
    extraible = false;
  } else if (restringido) {
    // sin datos: se cuenta pero no se lista
    return { canal, postId, tipo: "otro", extraible: false, titulo: "", idioma: "", url: `https://t.me/${canal}/${postId}` };
  } else {
    tipo = "otro";
    extraible = false;
  }

  const { numero, anime, idioma } = parsearTitulo(titulo);

  return {
    canal,
    postId,
    tipo,
    extraible,
    titulo,
    duracion,
    fecha,
    numero,
    anime,
    idioma,
    url: `https://t.me/${canal}/${postId}`,
  };
}

/** #Cap184 / Capitulo 12 / Ep 3 / S02E05 / Temporada 2 … */
export function parsearTitulo(titulo: string): { numero?: number; anime?: string; idioma: string } {
  let numero: number | undefined;
  let anime: string | undefined;

  const patrones: { re: RegExp; grupo: number }[] = [
    { re: /#cap(?:[a-zú]*tulo)?\s*(\d{1,4})/i, grupo: 1 },
    { re: /#?cap(?:[ií]tulo)?[\s.:-]*(\d{1,4})\b/i, grupo: 1 },
    { re: /\bep(?:isodio|isodio)?[\s.:-]*(\d{1,4})\b/i, grupo: 1 },
    { re: /\bS\d{1,2}\s?E(\d{1,4})\b/i, grupo: 1 },
  ];
  for (const p of patrones) {
    const m = titulo.match(p.re);
    if (m) {
      numero = Number.parseInt(m[p.grupo], 10);
      break;
    }
  }

  // nombre del anime: texto antes del marcador de episodio
  const corte = titulo.match(/^(.*?)(?:\s*[:•-]\s*)?(?=#?cap(?:[ií]tulo)?\s*\d|episodio\s*\d|\bep\s*\d|S\d{1,2}\s?E\d)/i);
  const base = (corte?.[1] ?? titulo)
    .replace(/#[\wáéíóúñ]+\s*/gi, " ") // hashtags
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, " ") // emojis
    .replace(/\s+/g, " ")
    .trim();
  if (base.length >= 3 && base.length <= 60 && /[a-zA-ZÁÉÍÓÚÑáéíóúñ]{3}/.test(base)) {
    anime = base.replace(/[:\-,•]+$/, "").trim();
  }

  // idioma
  const t = titulo.toLowerCase();
  let idioma = "";
  if (/(espa[nñ]ol latino|latino|doblado|castellano|\blat\b|audio latino|\bla\b)/.test(t)) idioma = "latino";
  else if (/(\bsub\b|subtitul|vost|esubs?|japon[eé]s)/.test(t)) idioma = "sub";

  return { numero, anime, idioma };
}

/* ═══════════════════════════════════════════════════════════
 * CACHÉ EN MEMORIA (metadata de canales, 10 min)
 * ═══════════════════════════════════════════════════════════ */

const TTL_CANAL_MS = 10 * 60 * 1000;
const cacheCanales = new Map<string, { expira: number; datos: DatosCanalTG }>();

function cacheGet(canal: string): DatosCanalTG | null {
  const e = cacheCanales.get(canal);
  if (e && e.expira > Date.now()) return e.datos;
  if (e) cacheCanales.delete(canal);
  return null;
}

function cacheSet(canal: string, datos: DatosCanalTG): void {
  cacheCanales.set(canal, { expira: Date.now() + TTL_CANAL_MS, datos });
  // límite duro para no acumular
  if (cacheCanales.size > 40) {
    const primero = cacheCanales.keys().next().value;
    if (primero) cacheCanales.delete(primero);
  }
}

/* ═══════════════════════════════════════════════════════════
 * ACCESO AL EMBED
 * ═══════════════════════════════════════════════════════════ */

async function embedPost(canal: string, postId: number): Promise<string | null> {
  return obtenerHttp(`https://t.me/${canal}/${postId}?embed=1&mode=tme`, {
    timeoutMs: 10_000,
    reintentos: 2,
    curl: false,
  });
}

/** Resuelve el MP4 fresco de un post extraíble (el token caduca). */
export async function resolverVideoTG(
  canal: string,
  postId: number
): Promise<{ mp4: string; titulo: string; duracion?: string; poster?: string } | null> {
  const html = await embedPost(canal, postId);
  if (!html) return null;
  const mp4 = html.match(/<video src="(https:\/\/cdn\d*\.telesco\.pe\/[^"]+)"/);
  if (!mp4) return null;
  const tituloM = html.match(/<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/);
  const durM = html.match(/class="message_video_duration[^"]*"[^>]*>([^<]+)</);
  const posterM = html.match(/tgme_widget_message_video_thumb" style="background-image:url\('([^']+)'\)/);
  return {
    mp4: mp4[1],
    titulo: tituloM ? limpiarTexto(tituloM[1]).slice(0, 200) : `t.me/${canal}/${postId}`,
    duracion: durM ? durM[1].trim() : undefined,
    poster: posterM ? posterM[1] : undefined,
  };
}

/* ═══════════════════════════════════════════════════════════
 * ESCANEO DE CANAL
 * ═══════════════════════════════════════════════════════════ */

/** Busca el último post existente.
 *  Atajo: la página de preview t.me/s/<canal> lista los últimos posts
 *  (data-post="canal/ID") — 1 petición en vez de ~10. Si el canal tiene
 *  la vista previa deshabilitada (302 → página del canal), se cae a
 *  búsqueda binaria robusta (el post 1 puede estar borrado → se siembra
 *  desde varios IDs; un fallo de red NO cuenta como "no existe"). */
async function maxPost(canal: string): Promise<number> {
  // ── atajo preview /s/ ──
  const preview = await obtenerHttp(`https://t.me/s/${canal}`, {
    timeoutMs: 10_000,
    reintentos: 1,
    curl: false,
  });
  if (preview) {
    const ids = [...preview.matchAll(/data-post="[^"]*?\/(\d+)"/g)].map((m) =>
      Number.parseInt(m[1], 10)
    );
    if (ids.length > 0) return Math.max(...ids);
  }

  // ── búsqueda binaria con siembra ──
  type Estado = "existe" | "no" | "desconocido";
  const existe = async (id: number): Promise<Estado> => {
    for (let i = 0; i < 3; i++) {
      const html = await embedPost(canal, id);
      if (html) {
        return html.includes("Post not found") || html.includes("tgme_widget_message_error")
          ? "no"
          : "existe";
      }
      await new Promise((r) => setTimeout(r, 500 * (i + 1)));
    }
    return "desconocido";
  };

  let base = 0;
  for (const seed of [1, 2, 5, 12, 30, 75, 200, 500, 1200, 3000, 7000]) {
    const e = await existe(seed);
    if (e === "existe") {
      base = seed;
      break;
    }
    if (e === "desconocido") break; // red inestable: no seguir
  }
  if (base === 0) return 0;
  let lo = base;
  let hi = base * 2;
  while (hi < 12000) {
    const e = await existe(hi);
    if (e === "existe") {
      lo = hi;
      hi *= 2;
    } else if (e === "no") break;
    else break; // desconocido: se queda con lo actual
  }
  let fracasos = 0;
  while (lo + 1 < hi && fracasos < 3) {
    const mid = (lo + hi) >> 1;
    const e = await existe(mid);
    if (e === "existe") {
      lo = mid;
      fracasos = 0;
    } else if (e === "no") {
      hi = mid;
      fracasos = 0;
    } else {
      fracasos++;
    }
  }
  return lo;
}

/** Nombre visible del canal (página t.me/<canal>). */
async function nombreCanal(canal: string): Promise<string | undefined> {
  const html = await obtenerHttp(`https://t.me/${canal}`, { timeoutMs: 8_000, reintentos: 1, curl: false });
  if (!html) return undefined;
  const m = html.match(/<meta property="og:title" content="([^"]+)"/);
  if (!m) return undefined;
  const t = decodificarEntidades(m[1]).replace(/^Telegram:\s*Contact\s*@?/i, "").trim();
  return t.length > 0 ? t.slice(0, 80) : undefined;
}

/** Escanea un canal: hasta `limite` posts (por defecto 160) con
 *  concurrencia controlada para no ser bloqueados por t.me. */
export async function escanearCanal(
  canal: string,
  opciones: { limite?: number; refrescar?: boolean } = {}
): Promise<DatosCanalTG> {
  const cacheado = !opciones.refrescar ? cacheGet(canal) : null;
  if (cacheado) return cacheado;

  const max = await maxPost(canal);
  if (max === 0) {
    throw new Error("Canal no encontrado o sin posts públicos (puede estar restringido)");
  }
  const limite = Math.min(opciones.limite ?? 160, 400);
  const desde = Math.max(1, max - limite + 1);
  const ids: number[] = [];
  for (let i = max; i >= desde; i--) ids.push(i);

  // lotes de 12 en paralelo (validado sin baneos contra t.me)
  const posts: PostTG[] = [];
  let restringidos = 0;
  for (let i = 0; i < ids.length; i += 12) {
    const lote = ids.slice(i, i + 12);
    const resultados = await Promise.all(
      lote.map(async (id) => {
        const html = await embedPost(canal, id);
        return html ? parsearEmbed(html, canal, id) : null;
      })
    );
    for (const r of resultados) {
      if (!r) continue;
      if (r.tipo === "otro" && !r.titulo) {
        restringidos++;
        continue;
      }
      posts.push(r);
    }
  }

  const nombre = await nombreCanal(canal);
  const datos: DatosCanalTG = {
    canal,
    nombre,
    maxPost: max,
    posts,
    restringidos,
    extraibles: posts.filter((p) => p.extraible).length,
  };
  cacheSet(canal, datos);
  return datos;
}

/* ═══════════════════════════════════════════════════════════
 * BÚSQUEDA DE CANALES (lyzem.com)
 * ═══════════════════════════════════════════════════════════ */

export async function buscarCanales(q: string): Promise<SugerenciaCanal[]> {
  // link directo t.me pegado → respuesta inmediata
  const directo = normalizarCanal(q);
  if (directo && /t(?:elegram)?\.me/i.test(q)) {
    return [{ canal: directo.canal }];
  }
  const html = await obtenerHttp(
    `https://lyzem.com/search?q=${encodeURIComponent(q)}`,
    { timeoutMs: 12_000, reintentos: 1 }
  );
  if (!html) return [];
  const vistos = new Set<string>();
  const fuera = new Set(["lyzem", "lyzembot", "mlyzembot", "lyzemcom", "editorpost_bot", "joinchat", "telegram"]);
  const canales: SugerenciaCanal[] = [];
  const re = /t\.me\/([A-Za-z0-9_]{3,64})/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const canal = m[1];
    const clave = canal.toLowerCase();
    if (vistos.has(clave) || fuera.has(clave)) continue;
    vistos.add(clave);
    canales.push({ canal });
    if (canales.length >= 24) break;
  }
  return canales;
}

/* ═══════════════════════════════════════════════════════════
 * CANALES GUARDADOS (SQLite)
 * ═══════════════════════════════════════════════════════════ */

export interface CanalGuardado {
  canal: string;
  nombre?: string;
  posts: number;
  extraibles: number;
  ultimaSync?: string;
}

export async function listarCanalesGuardados(): Promise<CanalGuardado[]> {
  const filas = (await db.canalTelegram.findMany({
    orderBy: { agregado: "desc" },
    include: { _count: { select: { posts: true } } },
  })) as unknown as {
    id: number; canal: string; nombre: string | null;
    ultimaSync: string | Date | null;
    _count?: { posts?: number };
  }[];
  const out: CanalGuardado[] = [];
  for (const f of filas) {
    const extraibles = await db.postTelegram.count({ where: { canalId: f.id, extraible: true } });
    out.push({
      canal: f.canal,
      nombre: f.nombre ?? undefined,
      posts: f._count?.posts ?? 0,
      extraibles,
      ultimaSync: f.ultimaSync instanceof Date ? f.ultimaSync.toISOString() : (f.ultimaSync ?? undefined),
    });
  }
  return out;
}

/** Guarda el canal + indexa sus posts (metadata sin URLs). */
export async function guardarCanal(canal: string): Promise<CanalGuardado> {
  const datos = await escanearCanal(canal, { refrescar: true, limite: 400 });
  const fila = await db.canalTelegram.upsert({
    where: { canal },
    update: { nombre: datos.nombre ?? undefined, ultimaSync: new Date() },
    create: { canal, nombre: datos.nombre ?? undefined, ultimaSync: new Date() },
  });
  // reemplaza los posts indexados
  await db.postTelegram.deleteMany({ where: { canalId: fila.id } });
  const visibles = datos.posts.filter((p) => p.tipo !== "otro" || p.titulo);
  if (visibles.length > 0) {
    await db.postTelegram.createMany({
      data: visibles.map((p) => ({
        canalId: fila.id,
        postId: p.postId,
        titulo: p.titulo,
        tipo: p.tipo,
        extraible: p.extraible,
        duracion: p.duracion,
        fecha: p.fecha ? new Date(p.fecha) : null,
        numero: p.numero,
        anime: p.anime,
        idioma: p.idioma,
      })),
      // (sin skipDuplicates: no lo soporta SQLite; el deleteMany previo
      //  garantiza que no hay duplicados)
    });
  }
  return {
    canal,
    nombre: datos.nombre,
    posts: visibles.length,
    extraibles: visibles.filter((p) => p.extraible).length,
    ultimaSync: new Date().toISOString(),
  };
}

export async function quitarCanal(canal: string): Promise<boolean> {
  const fila = await db.canalTelegram.findUnique({ where: { canal } });
  if (!fila) return false;
  await db.canalTelegram.delete({ where: { id: fila.id } });
  return true;
}

/** Posts guardados de un canal (desde SQLite). */
export async function postsGuardados(canal: string): Promise<PostTG[]> {
  const fila = (await db.canalTelegram.findUnique({ where: { canal }, include: { posts: true } })) as unknown as
    | {
        posts: {
          postId: number; tipo: string; extraible: boolean;
          titulo: string | null; duracion: string | null;
          fecha: string | Date | null; numero: number | null;
          anime: string | null; idioma: string | null;
        }[];
      }
    | null;
  if (!fila) return [];
  return fila.posts
    .map((p) => ({
      canal,
      postId: p.postId,
      tipo: p.tipo as TipoPostTG,
      extraible: p.extraible,
      titulo: p.titulo ?? "",
      duracion: p.duracion ?? undefined,
      fecha: p.fecha instanceof Date ? p.fecha.toISOString().slice(0, 10) : (p.fecha?.slice(0, 10) ?? undefined),
      numero: p.numero ?? undefined,
      anime: p.anime ?? undefined,
      idioma: p.idioma ?? "",
      url: `https://t.me/${canal}/${p.postId}`,
    }))
    .sort((a, b) => b.postId - a.postId);
}

/* ═══════════════════════════════════════════════════════════
 * CANALES SUGERIDOS (curados · verificados nov-2026)
 * ═══════════════════════════════════════════════════════════ */

export const CANALES_SUGERIDOS: { canal: string; nombre: string; nota: string }[] = [
  {
    canal: "narutoseriela",
    nombre: "Naruto Serie LA",
    nota: "Naruto completo (220 caps) en latino — episodios pesados: ábrelos directo en Telegram",
  },
  {
    canal: "telegram",
    nombre: "Telegram (oficial)",
    nota: "Canal oficial — todos sus videos son extraíbles (demo del extractor)",
  },
  {
    canal: "NarutoFansLA",
    nombre: "Naruto Fans LA",
    nota: "Clips y momentos de Naruto en latino — muchos videos extraíbles",
  },
  {
    canal: "MonosChinos",
    nombre: "Monos Chinos (oficial)",
    nota: "Canal oficial de MonosChinos: novedades de anime en latino",
  },
  {
    canal: "AnimeFenixOficial",
    nombre: "AnimeFenix (oficial)",
    nota: "Canal oficial de AnimeFenix: estrenos y novedades",
  },
];
