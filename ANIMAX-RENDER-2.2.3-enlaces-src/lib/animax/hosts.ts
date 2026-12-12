// ─────────────────────────────────────────────────────────────
// ANIMAX · Hosts permitidos en el proxy de streaming (compartido).
// La whitelist estática (extractores + fuentes) se AMPLÍA en caliente
// con cualquier host que una fuente reporte como servidor de episodio:
// los mirrors de video cambian de TLD cada pocas semanas y un host nuevo
// no debe dar un 403 fijo (bug v1: hosts aprendidos → "host no permitido").
// Módulo separado del route para que registro.ts pueda registrarlo
// sin dependencia circular.
//
// v6 · persistencia: los hosts aprendidos se guardan en
// db/hosts-aprendidos.json (disco) porque Next puede levantar cada route
// en su propio worker: la memoria del módulo no basta para que el proxy
// /api/v1/stream vea lo que /api/v1/servidores aprendió (bug v5).
// ─────────────────────────────────────────────────────────────

import fs from "fs";
import path from "path";
import fuentesJson from "./fuentes.json";

const CFG = fuentesJson as {
  fuentes: { baseUrl: string }[];
};

const HOSTS_ESTATICOS = new Set<string>(
  [
    ...CFG.fuentes.map((f) => {
      try {
        return new URL(f.baseUrl).hostname;
      } catch {
        return "";
      }
    }),
    // dominios de reproductores de video (v1 + v2)
    "mp4upload.com", "yourupload.com", "vidcache.net", "streamtape.com", "streamtape.to",
    "stape.net", "dood.to", "doodstream.com", "dood.la", "dood.wf", "dood.yt", "ds2play.com",
    "d000d.com", "d0000d.com", "ok.ru", "voe.sx", "voe-un-block.com", "player.zilla-networks.com",
    "mega.nz", "1fichier.com", "transfer.it", "fembed.com", "streamsb.net", "vidmoly.net",
    "filemoon.sx", "mixdrop.co", "mixdrop.top", "streamlare.io", "byseapuix.com",
    "sfastwish.com", "hgcloud.to", "embedwish.com", "bysekoze.com", "byselapuix.com",
    "ryderjet.com", "uqload.com", "uqload.cx", "uqload.io", "animeav1.uns.bio", "uns.bio",
    "hqq.tv", "hqq.to", "my.mail.ru", "mail.ru", "jkanime.net", "zilla-networks.com",
    "mxdrop.to", "sendvid.com", "vidhidehub.com", "vidhide.com", "vidhidevip.com", "luluvid.com",
    "savefiles.com", "hglink.to", "listeamed.net", "bysezoxexe.com", "burstcloud.co",
    "flaswish.com", "ghbrisk.com", "dhtpre.com", "4meplayer.com", "p2pstream.vip",
    "upns.pro", "embedsb.com", "streamwish.net", "voeunblocked.com",
    // CDNs de stream destapados por el desempaquetador v3: uqload sirve su
    // HLS desde uqload.vc (strm10…); los mirrors .click/.tv de mxdrop etc.
    "uqload.vc", "mxdrop.click", "filemoon.to", "streamtape.net", "doodstream.co",
    // TELEGRAM · integración de canales: t.me (embeds) y el CDN público
    // de videos telesco.pe (mp4 directos con token, probado 206 + Range)
    "t.me", "telegram.me", "telegram.org", "telesco.pe",
    // CDNs de la familia vidhide/mxdrop vistos en One Piece 850+ (v6):
    // su HLS vive en dominios de entrega con hash aleatorio delante
    "mxcontent.net", "dramiyos-cdn.com", "vidhidecdn.com", "vhcdn.com", "cdnwish.com",
    "megacloud.tv", "cdnyard.org", "movieshunt.tv", "mhcdn.net", "desixclip.net",
    "bigwish.cc", "moonplayer.sbs", "goloadcdn.com", "filemoon.sx",
    // NUPLOAD (pelisflix T3 Rent a Girlfriend): embed nupload.my + CDN
    // sv3.ibra.lat (HLS master → 302 → .m3u8 con segmentos reales)
    "nupload.my", "nupload.me", "ibra.lat",
  ].map((h) => h.replace(/^www\./, ""))
);

/** Archivo de hosts aprendidos (persistente entre workers/procesos). */
const ARCHIVO = path.join(process.cwd(), "db", "hosts-aprendidos.json");

function cargarAprendidos(): Set<string> {
  try {
    const datos = JSON.parse(fs.readFileSync(ARCHIVO, "utf8")) as {
      hosts?: string[];
    };
    return new Set((datos.hosts ?? []).filter((h) => typeof h === "string"));
  } catch {
    return new Set<string>();
  }
}

function guardarAprendidos(hosts: Set<string>): void {
  try {
    fs.mkdirSync(path.dirname(ARCHIVO), { recursive: true });
    fs.writeFileSync(ARCHIVO, JSON.stringify({ hosts: [...hosts] }, null, 2));
  } catch {
    /* sin permisos de escritura: se sigue con la memoria del módulo */
  }
}

/** Hosts extra aprendidos de los servidores que las FUENTES reportan:
 *  cuando un mirror cambia de TLD, el propio scraping lo registra.
 *  v6: además de memoria, se persiste en disco para que TODOS los
 *  workers (route /stream incluido) lo vean. */
const hostsAprendidos = cargarAprendidos();
let guardadoSucio = false;

export function aprenderHosts(urls: string[]): void {
  let nuevos = false;
  for (const u of urls) {
    if (!u || !/^https?:\/\//.test(u)) continue;
    try {
      const h = new URL(u).hostname.replace(/^www\./, "");
      if (h && !hostsAprendidos.has(h)) {
        hostsAprendidos.add(h);
        nuevos = true;
      }
    } catch {
      /* URL inválida: se ignora */
    }
  }
  if (nuevos || guardadoSucio) {
    guardarAprendidos(hostsAprendidos);
    guardadoSucio = false;
  }
}

export function hostPermitido(host: string): boolean {
  const h = host.replace(/^www\./, "");
  if (HOSTS_ESTATICOS.has(h) || hostsAprendidos.has(h)) return true;
  for (const p of HOSTS_ESTATICOS) if (h === p || h.endsWith("." + p)) return true;
  for (const p of hostsAprendidos) if (h === p || h.endsWith("." + p)) return true;
  return false;
}
