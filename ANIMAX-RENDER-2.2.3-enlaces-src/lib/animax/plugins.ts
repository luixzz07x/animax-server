// ANIMAX · PLUGINS — registro oficial + instalación remota.
// ------------------------------------------------------------
// SOPORTE .zplug (sobre JSON firmado de ZUPER, ej: Megaplugin):
//   · Se leen los metadatos públicos del sobre (nombre, versión,
//     icono, identidad) — el payload interno va cifrado con las
//     llaves de su app original.
//   · Su CAPACIDAD (indexador de enlaces públicos en toda la red)
//     corre en ESTE servidor: cuando el megaplugin está activo,
//     las búsquedas pasan por su canal (el enjambre de 44 grupos).
// SOPORTE GitHub "usuario/repo":
//   · El servidor resuelve el último release, baja el asset .zplug
//     y devuelve el descriptor listo para instalar (puente CORS).
import path from "path";
import fs from "fs";

export interface PluginOficial {
  id: string;
  nombre: string;
  version: string;
  descripcion: string;
  origen: string;
  tipo: "indexador";
  icono?: string; // ruta servida por este servidor
  zplug?: string; // ruta de descarga del sobre
  repo?: string;
}

let cacheZplug: { data: string; leido: number } | null = null;

/** Localiza el sobre .zplug empaquetado (megaplugin preinstalado).
 *  Busca en las dos disposiciones posibles:
 *    · servidor-render (Bun):  publico/vendor/megaplugin.zplug
 *    · proyecto Next.js:       public/animax-app/vendor/megaplugin.zplug */
function rutaSobreZplug(): string | null {
  const candidatas = [
    path.join(process.cwd(), "publico", "vendor", "megaplugin.zplug"),
    path.join(process.cwd(), "public", "animax-app", "vendor", "megaplugin.zplug"),
    path.join(process.cwd(), "vendor", "megaplugin.zplug"),
  ];
  for (const c of candidatas) if (fs.existsSync(c)) return c;
  return null;
}

/** Lee el sobre .zplug empaquetado (megaplugin preinstalado). */
export function leerSobreZplug(): Record<string, unknown> | null {
  try {
    const ruta = rutaSobreZplug();
    if (!ruta) return null;
    if (cacheZplug && Date.now() - cacheZplug.leido < 300_000) {
      const stat = fs.statSync(ruta);
      if (stat.size === Buffer.byteLength(cacheZplug.data)) {
        return JSON.parse(cacheZplug.data);
      }
    }
    const texto = fs.readFileSync(ruta, "utf8");
    cacheZplug = { data: texto, leido: Date.now() };
    return JSON.parse(texto);
  } catch {
    return null;
  }
}

/** Plugins que este servidor ofrece oficialmente. */
export function pluginsOficiales(): PluginOficial[] {
  const sobre = leerSobreZplug();
  const lista: PluginOficial[] = [
    {
      id: "megaplugin",
      nombre: (sobre?.name as string) || "Megaplugin",
      version: (sobre?.version as string) || "1.1.1",
      descripcion:
        "Indexador oficial: busca enlaces públicos en TODA la red (44 grupos, miles de indexadores). " +
        "Canal activo en este servidor — la app no configura nada.",
      origen: "oficial · preinstalado",
      tipo: "indexador",
      icono: "/api/v1/plugins/megaplugin/icono",
      zplug: "/api/v1/plugins/megaplugin/descargar",
      repo: "DevOkBlackmond/megaplugin",
    },
  ];
  return lista;
}

/** Descriptor de un sobre .zplug cualquiera (instalación remota). */
export function descriptorDeSobre(sobre: Record<string, unknown>): PluginOficial {
  const icono = sobre.icon as { data?: string; type?: string } | undefined;
  return {
    id: String(sobre.id || sobre.name || "plugin").toLowerCase(),
    nombre: String(sobre.name || "Plugin"),
    version: String(sobre.version || "1.0.0"),
    descripcion: "Indexador de enlaces públicos en la red (canal servidor ANIMAX).",
    origen: String(sobre.identity || "zplug"),
    tipo: "indexador",
    icono:
      icono?.data && icono?.type
        ? "data:" + icono.type + ";base64," + icono.data
        : undefined,
  };
}

/** Busca el último release de un repo GitHub con asset .zplug. */
export async function resolverReleaseGitHub(repo: string): Promise<{
  ok: boolean;
  plugin?: PluginOficial;
  error?: string;
}> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) {
    return { ok: false, error: "formato inválido: usuario/repo" };
  }
  const controlador = new AbortController();
  const timer = setTimeout(() => controlador.abort(), 15000);
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "ANIMAX-Indexador" },
      signal: controlador.signal,
    });
    if (!res.ok) {
      return { ok: false, error: `GitHub respondió ${res.status} (¿existe "${repo}"?)` };
    }
    const release = (await res.json()) as {
      assets?: { name: string; browser_download_url: string; size?: number }[];
    };
    const asset =
      (release.assets || []).find((a) => a.name.endsWith(".zplug")) ||
      (release.assets || []).find((a) => a.name.endsWith(".zip"));
    if (!asset) {
      return { ok: false, error: "el último release no trae ningún .zplug" };
    }
    // Bajar el sobre y leer metadatos
    const resArchivo = await fetch(asset.browser_download_url, { signal: controlador.signal });
    if (!resArchivo.ok) return { ok: false, error: `no se pudo bajar el asset (${resArchivo.status})` };
    const texto = await resArchivo.text();
    let sobre: Record<string, unknown> | null = null;
    try {
      sobre = JSON.parse(texto);
    } catch {
      return { ok: false, error: "el archivo del plugin no es un .zplug válido" };
    }
    if (!sobre || sobre.zplug !== 1) {
      return { ok: false, error: "formato desconocido (se esperaba zplug:1)" };
    }
    const plugin = descriptorDeSobre(sobre);
    plugin.origen = `github · ${repo}`;
    return { ok: true, plugin };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error && e.name === "AbortError" ? "GitHub tardó demasiado" : "falló la descarga",
    };
  } finally {
    clearTimeout(timer);
  }
}
