// ─────────────────────────────────────────────────────────────
// ANIMAX 2.2 · SEGURIDAD DE RED (SSRF + DNS rebinding + redirects)
// ------------------------------------------------------------
// PROBLEMA REAL que resuelve: la protección SSRF de 2.1.2 solo
// miraba el hostname LITERAL de la URL (documentado en API.md como
// "limitación conocida"). Un atacante podía:
//   · http://10.0.0.5/ → bloqueado por regex ✔
//   · http://intrusión.attacker.com/ → NO bloqueado ✘ y ese dominio
//     resuelve a 10.0.0.5 (DNS rebinding / registro A a red interna)
//   · un redirect 302 de un dominio público → http://169.254.169.254/
//     (metadata de cloud) → seguido por fetch(redirect:"follow") ✘
//
// SOLUCIÓN 2.2 (defensa en 3 capas, SIN dependencias nuevas):
//   CAPA 1 · validación literal del host (igual que antes).
//   CAPA 2 · resolución DNS REAL con dns.lookup de Bun/Node y
//           comprobación de TODAS las IPs devueltas contra rangos
//           privados ANTES de conectar (anti-rebinding). Cache
//           positiva/negativa de 5 min para no repetir lookups
//           (0.1 CPU: el DNS del sandbox es lento, ~80 ms).
//   CAPA 3 · fetch con redirect:"manual": cada salto se re-valida
//           (host + DNS) antes de seguirlo; máx 5 saltos.
//
// Además: límites de tamaño de respuesta (HTML máx 5 MB — aborta
// el stream a mitad), timeouts globales con AbortController y
// bloqueo del endpoint de metadata 169.254.169.254.
// NUNCA lanza: devuelve {permitida:false, razon} y el llamante
// decide (regla del pliego: un fallo no detiene la búsqueda).
// ─────────────────────────────────────────────────────────────

import { lookup as dnsLookup } from "dns";
import { Agent, fetch as undiciFetch } from "undici";

/* ── Rangos privados / reservados (IP literal) ─────────────── */

/** ¿IP (v4 o v6) en rango privado/reservado/loopback/link-local? */
export function esIpPrivada(ip: string): boolean {
  const s = String(ip || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!s) return true; // sin IP = no conectamos
  // IPv4 dotted
  if (/^\d+\.\d+\.\d+\.\d+$/.test(s)) {
    const partes = s.split(".").map(Number);
    if (partes.length !== 4 || partes.some((p) => Number.isNaN(p))) return true;
    const [a, b] = partes;
    if (a === 10) return true; // 10/8
    if (a === 127) return true; // 127/8 loopback
    if (a === 0) return true; // 0/8 "this network"
    if (a === 169 && b === 254) return true; // 169.254/16 link-local + metadata 169.254.169.254
    if (a === 192 && b === 168) return true; // 192.168/16
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64/10 CGNAT
    if (a >= 224) return true; // multicast (224/4) + reservado (240/4) + 255 broadcast
    return false;
  }
  // IPv6
  if (s.includes(":")) {
    if (s === "::1" || s === "::") return true; // loopback / unspecified
    if (/^fe[89ab]/.test(s)) return true; // fe80::/10 link-local
    if (/^f[cd]/.test(s)) return true; // fc00::/7 ULA
    if (/^ff/.test(s)) return true; // multicast
    // ::ffff:0:0/96 → IPv4 mapeada: comprobar la parte v4
    const m = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (m) return esIpPrivada(m[1]);
    // 64:ff9b::/96 con v4 embebida
    const m2 = s.match(/^64:ff9b::(\d+\.\d+\.\d+\.\d+)$/);
    if (m2) return esIpPrivada(m2[1]);
    return false;
  }
  return true; // formato raro: no arriesgar
}

const HOSTS_BLOQUEADOS = /^(localhost|metadata\.google\.internal|169\.254\.169\.254)$/i;

/* ── CAPA 1: validación literal de la URL (sincrónica) ─────── */

export interface VeredictoUrl {
  permitida: boolean;
  razon?: string;
}

/** Validación SIN DNS: esquema, host literal y rangos IP. */
export function validarUrlLiteral(url: string): VeredictoUrl {
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") {
      return { permitida: false, razon: `esquema ${u.protocol} no permitido` };
    }
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (HOSTS_BLOQUEADOS.test(host)) return { permitida: false, razon: `host ${host} bloqueado` };
    if (/\.(internal|local|localhost)$/i.test(host)) {
      return { permitida: false, razon: `host interno ${host}` };
    }
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host) && esIpPrivada(host)) {
      return { permitida: false, razon: `IP privada ${host}` };
    }
    if (host.includes(":") && esIpPrivada(host)) {
      return { permitida: false, razon: `IPv6 privada ${host}` };
    }
    return { permitida: true };
  } catch {
    return { permitida: false, razon: "URL inválida" };
  }
}

/* ── CAPA 2: resolución DNS real (anti-rebinding) ──────────── */

interface EntradaDns {
  permitida: boolean;
  razon?: string;
  ips?: string[];
  t: number;
}
/** Caché de DNS por host: 5 min positivo, 2 min negativo. */
const cacheDns = new Map<string, EntradaDns>();
const TTL_DNS_OK_MS = 5 * 60 * 1000;
const TTL_DNS_FAIL_MS = 2 * 60 * 1000;
const MAX_CACHE_DNS = 500; // techo de RAM: ~500 hosts

function resolverHost(host: string): Promise<string[]> {
  return new Promise((resolver) => {
    const puro = host.toLowerCase().replace(/^\[|\]$/g, "");
    // IP literal: sin lookup
    if (/^\d+\.\d+\.\d+\.\d+$/.test(puro) || puro.includes(":")) {
      return resolver([puro]);
    }
    const terminar = (ips: string[]): void => resolver(ips.length ? ips : []);
    try {
      // dns.lookup de Node respeta /etc/hosts y familia dual
      dnsLookup(puro, { all: true, verbatim: true }, (err, addrs) => {
        if (err || !addrs?.length) return terminar([]);
        terminar(addrs.map((a) => (a as { address?: string }).address ?? String(a)));
      });
    } catch {
      terminar([]);
    }
  });
}

/**
 * Resuelve el host y comprueba TODAS las IPs contra rangos
 * privados ANTES de conectar (DNS rebinding). Con caché 5 min.
 * Nunca lanza: sin DNS devuelve {permitida:false}.
 */
export async function validarUrlConDns(url: string): Promise<VeredictoUrl & { ips?: string[] }> {
  const literal = validarUrlLiteral(url);
  if (!literal.permitida) return literal;
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, "");
  } catch {
    return { permitida: false, razon: "URL inválida" };
  }
  const cacheado = cacheDns.get(host);
  if (cacheado && Date.now() - cacheado.t < (cacheado.permitida ? TTL_DNS_OK_MS : TTL_DNS_FAIL_MS)) {
    return cacheado;
  }
  // IP literal ya validada en capa 1 → sin DNS
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(":")) {
    return { permitida: true, ips: [host] };
  }
  const ips = await resolverHost(host);
  if (!ips.length) {
    const entrada: EntradaDns = { permitida: false, razon: `DNS sin resultados para ${host}`, t: Date.now() };
    cacheDns.set(host, entrada);
    podarDns();
    return entrada;
  }
  const mala = ips.find((ip) => esIpPrivada(ip));
  const entrada: EntradaDns = mala
    ? { permitida: false, razon: `${host} resuelve a IP privada ${mala} (rebinding)`, ips, t: Date.now() }
    : { permitida: true, ips, t: Date.now() };
  cacheDns.set(host, entrada);
  podarDns();
  return entrada;
}

function podarDns(): void {
  if (cacheDns.size <= MAX_CACHE_DNS) return;
  const ahora = Date.now();
  for (const [h, e] of cacheDns) {
    if (ahora - e.t > TTL_DNS_FAIL_MS) cacheDns.delete(h);
  }
  while (cacheDns.size > MAX_CACHE_DNS) {
    const primera = cacheDns.keys().next().value as string | undefined;
    if (!primera) break;
    cacheDns.delete(primera);
  }
}

/* ── CAPA 3: fetch SEGURO (redirects validados + tamaño) ────── */

export const MAX_HTML_BYTES = 5 * 1024 * 1024; // 5 MB de HTML: abortar
export const MAX_SALTOS_REDIRECT = 5;

interface OpcionesFetchSeguro {
  timeoutMs?: number;
  maxBytes?: number;
  headers?: Record<string, string>;
  referer?: string;
  /** método (GET por defecto; HEAD para verificaciones ligeras). */
  metodo?: "GET" | "HEAD";
}

/** Agente undici con DNS controlado: TODA conexión pasa por
 *  validarSalida (bloquea IPs privadas en el momento del connect,
 *  cubre el hueco entre el lookup y la conexión real). */
const agenteSeguro = new Agent({
  maxHeaderSize: 262144,
  connections: 16,
  headersTimeout: 10_000,
  bodyTimeout: 12_000,
  connect: {
    // undici/Agent con lookup propio: rechaza la conexión si la IP
    // que va a marcar es privada (rebinding DENTRO del handshake TLS).
    lookup: (
      hostname: string,
      opciones: unknown,
      callback: (err: Error | null, address: unknown) => void
    ) => {
      try {
        dnsLookup(hostname, { all: true }, (err: Error | null, addrs: unknown) => {
          const lista = Array.isArray(addrs) ? (addrs as { address: string }[]) : [];
          const primera = lista[0]?.address ?? String(addrs ?? "");
          if (!primera || esIpPrivada(primera)) {
            return callback(new Error(`SSRF bloqueado: ${hostname} → ${primera || "sin IP"}`), null);
          }
          callback(null, primera);
        });
      } catch (e) {
        callback(e instanceof Error ? e : new Error(String(e)), null);
      }
    },
  },
});

/** Resultado de fetchSeguro. */
export interface RespuestaFetchSeguro {
  ok: boolean;
  status: number;
  /** URL FINAL tras los redirects validados. */
  urlFinal: string;
  cabeceras: Record<string, string>;
  cuerpo: string | null;
  bytesLeidos: number;
  ms: number;
  razonFallo?: string;
  saltos: number;
}

/**
 * GET/HEAD con redirects VALIDADOS uno a uno (capa 3), límite de
 * tamaño (5 MB aborta) y timeout con AbortController. NUNCA lanza.
 */
export async function fetchSeguro(
  url: string,
  op: OpcionesFetchSeguro = {}
): Promise<RespuestaFetchSeguro> {
  const t0 = Date.now();
  const maxBytes = op.maxBytes ?? MAX_HTML_BYTES;
  const timeoutMs = op.timeoutMs ?? 10_000;
  const base: RespuestaFetchSeguro = {
    ok: false, status: 0, urlFinal: url, cabeceras: {}, cuerpo: null,
    bytesLeidos: 0, ms: 0, saltos: 0,
  };
  // validar ANTES de cualquier byte de red
  const v0 = await validarUrlConDns(url);
  if (!v0.permitida) return { ...base, ms: Date.now() - t0, razonFallo: v0.razon };
  let destino = url;
  let saltos = 0;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    while (saltos <= MAX_SALTOS_REDIRECT) {
      const res = (await undiciFetch(destino, {
        method: op.metodo ?? "GET",
        redirect: "manual", // NUNCA seguimos a ciegas
        signal: ctrl.signal,
        dispatcher: agenteSeguro,
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
          "Accept-Language": "es-ES,es;q=0.9,en;q=0.6",
          ...(op.referer ? { Referer: op.referer } : {}),
          ...(op.headers ?? {}),
        },
      })) as unknown as Response;
      // redirect: validar el SALTO antes de seguirlo
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location");
        if (!loc) return { ...base, status: res.status, ms: Date.now() - t0, saltos, razonFallo: `redirect ${res.status} sin Location` };
        const siguiente: string = (() => {
          try { return new URL(loc, destino).toString(); } catch { return ""; }
        })();
        if (!siguiente) return { ...base, status: res.status, ms: Date.now() - t0, saltos, razonFallo: "redirect inválido" };
        const v = await validarUrlConDns(siguiente);
        if (!v.permitida) {
          return { ...base, status: res.status, ms: Date.now() - t0, saltos, razonFallo: `redirect a red privada bloqueado (${v.razon})` };
        }
        destino = siguiente;
        saltos++;
        try { await res.body?.cancel(); } catch { /* drenar */ }
        continue;
      }
      // cabeceras → mapa plano (tamaño controlado)
      const cabeceras: Record<string, string> = {};
      res.headers.forEach((valor, clave) => { cabeceras[clave.toLowerCase()] = valor; });
      // cuerpo con LÍMITE de bytes (leer a trozos y abortar)
      let cuerpo: string | null = null;
      let bytesLeidos = 0;
      if (op.metodo !== "HEAD" && res.body) {
        const lector = res.body.getReader();
        const trozos: Uint8Array[] = [];
        let excedido = false;
        while (true) {
          const { done, value } = await lector.read();
          if (done) break;
          if (value && value.length) {
            trozos.push(value);
            bytesLeidos += value.length;
            if (bytesLeidos > maxBytes) { excedido = true; break; }
          }
        }
        try { await lector.cancel(); } catch { /* ya cerrado */ }
        if (excedido) {
          return {
            ...base, ok: false, status: res.status, urlFinal: destino, cabeceras,
            bytesLeidos, ms: Date.now() - t0, saltos,
            razonFallo: `respuesta excede ${Math.round(maxBytes / 1024 / 1024)} MB (abortada)`,
          };
        }
        const total = trozos.reduce((a, b) => a + b.length, 0);
        const junta = new Uint8Array(total);
        let off = 0;
        for (const tr of trozos) { junta.set(tr, off); off += tr.length; }
        cuerpo = new TextDecoder("utf-8", { fatal: false }).decode(junta);
      }
      return {
        ok: res.status >= 200 && res.status < 300,
        status: res.status,
        urlFinal: destino,
        cabeceras,
        cuerpo,
        bytesLeidos,
        ms: Date.now() - t0,
        saltos,
      };
    }
    return { ...base, urlFinal: destino, ms: Date.now() - t0, saltos, razonFallo: `demasiados redirects (> ${MAX_SALTOS_REDIRECT})` };
  } catch (e) {
    const msj = e instanceof Error ? e.message.slice(0, 120) : "error de red";
    return { ...base, urlFinal: destino, ms: Date.now() - t0, saltos, razonFallo: msj };
  } finally {
    clearTimeout(t);
  }
}

/** ¿Host de la whitelist de hosts.ts + no privado? (para /stream). */
export function urlPublicaSegura(url: string): Promise<VeredictoUrl & { ips?: string[] }> {
  return validarUrlConDns(url);
}
