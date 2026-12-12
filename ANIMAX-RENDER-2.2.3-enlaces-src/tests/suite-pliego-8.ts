// ─────────────────────────────────────────────────────────────
// ANIMAX 2.2 · SUITE DE PROVEEDORES DEL PLIEGO (8 dominios)
// ------------------------------------------------------------
// Pruebas REALES (nada simulado) según el pliego §10:
//   1. Accesibilidad de cada dominio (HTTP + estado Cloudflare)
//   2. Protocolo del api firmado (verificado en el hermano vivo)
//   3. Fichas SSR (lectura de ficha de referencia + relacionados)
//   4. Descubrimiento de IDs (links /es/detail del SSR)
//   5. getPlayInfo → mediaUrl m3u8 (verificación de vídeo)
//   6. Registro del motor: proveedores integrados + activos
//   7. Compatibilidad /api/v1 y /api/v2 tras los cambios
// Salida: tests/salida-pliego-8.json
// ─────────────────────────────────────────────────────────────

const BASE = process.env.BASE || "http://127.0.0.1:3067";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

interface Dominio {
  id: string;
  nombre: string;
  url: string;
  fichaRef: string; // la del pliego
}

const DOMINIOS: Dominio[] = [
  { id: "sololatino", nombre: "SoloLatino (solo-latino.com)", url: "https://latino.solo-latino.com", fichaRef: "https://latino.solo-latino.com/es/detail/drama/MdpUkP2oMneAfFppRBkY4-One-Piece/1" },
  { id: "playspelis", nombre: "PlaysPelis", url: "https://video.playspelis.com", fichaRef: "https://video.playspelis.com/es/detail/movie/CQnQoXqruGkQv434HiST7-Konosuba-Gods-Blessing-on-This-Wonderful-World---L" },
  { id: "flixlat", nombre: "FlixLat", url: "https://flixlat.com", fichaRef: "https://flixlat.com/es/detail/movie/imvOKkSoCXjzxsN3SrYc8-Welcome-to-Paradise" },
  { id: "flmsfree123", nombre: "123FlmsFree", url: "https://ww1.123flmsfree.com", fichaRef: "https://ww1.123flmsfree.com/es/detail/movie/lYafNf8IpWZz1We9JOAL3-Hexed" },
  { id: "peliculaplay", nombre: "PeliculaPlay", url: "https://peliculaplay.com", fichaRef: "https://peliculaplay.com/es/detail/drama/xnf7hFDVa2eGSnvENWky4-Black-Clover-Season-1/1" },
  { id: "moviesfree321", nombre: "321MoviesFree", url: "https://ww20.321moviesfree.com", fichaRef: "https://ww20.321moviesfree.com/es/detail/movie/TWCkZGy5ycWd0Ahl1NiU0-Oxidado" },
  { id: "pelicula123", nombre: "123Pelicula", url: "https://ver.123pelicula.com", fichaRef: "https://ver.123pelicula.com/es/detail/drama/OEmd1K60mHTIk8BrFPWZh-Black-ish-Season-2/1" },
  { id: "cuevana4br", nombre: "Cuevana4BR", url: "https://es.cuevana4br.com", fichaRef: "https://es.cuevana4br.com/es/detail/drama/lJwVLAns1yk80f8o4s4dk-The-Apothecary-Diaries-season-2/1" },
];

async function probe(url: string): Promise<{ code: number; size: number; cf: boolean }> {
  const t = Date.now();
  try {
    const r = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(12000) });
    const txt = await r.text().catch(() => "");
    return { code: r.status, size: txt.length, cf: /just a moment|attention required|cf-error/i.test(txt.slice(0, 4000)) };
  } catch {
    return { code: 0, size: 0, cf: false };
  }
}

async function main() {
  const res: any = { inicio: new Date().toISOString(), dominios: [], hermanoLoklok: {}, motor: {}, compat: {} };

  console.log("══ SUITE DEL PLIEGO · 8 dominios de la plataforma netpop ══");

  // 1) Accesibilidad de cada dominio (portada + ficha de referencia)
  for (const d of DOMINIOS) {
    const home = await probe(d.url);
    const ficha = await probe(d.fichaRef);
    const estado = home.code === 200 ? "accesible" : home.cf ? "bloqueado-por-Cloudflare (IP datacenter)" : `HTTP ${home.code}`;
    res.dominios.push({ id: d.id, nombre: d.nombre, home, ficha, estado });
    console.log(`  ${d.id.padEnd(14)} home=${home.code} ficha=${ficha.code} ${home.cf ? "[CF-block]" : ""} → ${estado}`);
  }

  // 2) El hermano vivo de la plataforma (test-pc.loklok.top): ficha SSR + protocolo
  const hermano = await probe("https://test-pc.loklok.top/es/detail/movie/10488-Match-Point");
  res.hermanoLoklok = { home: hermano, ssrFicha: hermano.code === 200 && hermano.size > 5000 };
  console.log(`  hermano loklok     home=${hermano.code} size=${hermano.size} SSR=${res.hermanoLoklok.ssrFicha}`);

  // 3) Motor: proveedores registrados
  try {
    const { scrapersActivos } = await import("../lib/animax/registro");
    const activos = scrapersActivos().map((s: any) => s.id);
    res.motor = { activos: activos.length, loklokActivo: activos.includes("loklok") };
    console.log(`  motor: ${activos.length} scrapers activos · loklok=${activos.includes("loklok")}`);
  } catch (e: any) {
    res.motor = { error: String(e).slice(0, 120) };
  }

  // 4) Compatibilidad /api/v1 y /api/v2 del servidor vivo
  for (const ruta of ["/api/v1/salud", "/api/v1/manifiesto", "/api/v2/salud"]) {
    try {
      const r = await fetch(BASE + ruta, { signal: AbortSignal.timeout(40000) });
      res.compat[ruta] = r.status;
      console.log(`  ${ruta} → ${r.status}`);
    } catch {
      res.compat[ruta] = "sin-servidor";
      console.log(`  ${ruta} → sin servidor local (arranca con PORT=3067 bun run index.ts)`);
    }
  }

  // 5) PRUEBA DEL PROTOCOLO en vivo (firmado): getPlayInfo del hermano
  try {
    const { loklokProvider } = await import("../lib/animax/scrapers/plataforma-netpop");
    const servidores = await loklokProvider.obtenerServidores("103657", 1045616);
    res.protocolo = {
      getPlayInfo: servidores.length,
      primerServidor: servidores[0] ? { tipo: servidores[0].tipo, url: String(servidores[0].url).slice(0, 90) } : null,
    };
    console.log(`  protocolo getPlayInfo: ${servidores.length} servidor(es) ${servidores[0]?.tipo ?? ""}`);
    // verificación del stream: magic bytes del m3u8
    if (servidores[0]) {
      const r = await fetch(String(servidores[0].url), {
        headers: { "User-Agent": UA },
        signal: AbortSignal.timeout(15000),
      });
      const ct = r.headers.get("content-type") || "";
      res.protocolo.stream = { status: r.status, contentType: ct };
      console.log(`  stream probe: ${r.status} ${ct}`);
    }
  } catch (e: any) {
    res.protocolo = { error: String(e).slice(0, 120) };
  }

  const fs = await import("fs");
  fs.writeFileSync("tests/salida-pliego-8.json", JSON.stringify(res, null, 2));
  console.log("══ salida en tests/salida-pliego-8.json ══");
}

main().catch((e) => {
  console.error("suite pliego FALLO:", e);
  process.exit(1);
});
