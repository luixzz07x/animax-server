#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════
# construir.sh — arma el servidor Render ANIMAX 2.0.2 — SOLO BACKEND
# Copia el motor de indexación (src/lib/animax) y aplica los
# parches para runtime standalone (sin Next.js, sin z-ai-sdk).
# La interfaz NO se copia: vive en los assets de la app Android.
#
# v2.0.2 · REPARADO (pliego de reparación):
#   · COMPRUEBA el origen ANTES de borrar el destino: en un
#     entorno sin src/ el script antiguo DESTRUYÍA lib/animax y
#     salía con EXIT 0 (reproducido en la auditoría).
#   · FALLA (exit 1) si falta el origen, sin tocar nada.
#   · Copia con rsync-style atómico (copia a .tmp y renombra):
#     si cp falla a mitad, el motor viejo sigue intacto.
#   · Parches idempotentes: se pueden aplicar 2 veces sin daño.
#   · Detecta archivos inexistentes (parche solo si el texto
#     original está presente).
#   · Reutiliza el publico/vendor existente si no hay repo raíz.
# ═══════════════════════════════════════════════════════════
set -euo pipefail
cd "$(dirname "$0")"

RAIZ=$(cd .. && pwd)
ORIGEN="$RAIZ/src/lib/animax"
DESTINO="lib/animax"

echo "→ comprobando origen del motor"
if [ ! -d "$ORIGEN" ]; then
  echo "AVISO: $ORIGEN no existe (entorno sin repo Next.js)."
  if [ -d "$DESTINO" ] && ls "$DESTINO"/*.ts >/dev/null 2>&1; then
    echo "   El motor ya está en $DESTINO (construido/copiado): NO se toca nada."
    echo "   (el script antiguo lo BORRABA y dejaba el proyecto destruido)"
    exit 0
  fi
  echo "ERROR: ni $ORIGEN ni $DESTINO tienen el motor — nada que construir."
  exit 1
fi

if [ ! -f "$ORIGEN/indexadores.ts" ]; then
  echo "ERROR: $ORIGEN no parece el motor (falta indexadores.ts)."
  exit 1
fi

echo "→ copiando motor de indexación (atómico)"
TMP="$DESTINO.tmp"
rm -rf "$TMP"
mkdir -p "$TMP"
if ! cp -r "$ORIGEN"/* "$TMP"/; then
  echo "ERROR: la copia falló — el motor actual queda INTACTO en $DESTINO."
  rm -rf "$TMP"
  exit 1
fi
rm -rf "$DESTINO"
mv "$TMP" "$DESTINO"

# La carpeta "red" viene con puente al mini-servicio del sandbox:
# se queda (usa fs, funciona igual) — el puente solo se activa con
# variables de entorno que en Render no existen.

echo "→ parche: z-ai-web-dev-sdk → stub (IA desactivada en Render)"
# El SDK solo existe en el sandbox. En Render la traducción IA
# degrada a "sinopsis original" (ya estaba pensado así).
python3 - <<'PY'
import pathlib
ruta = pathlib.Path("lib/animax/enriquecedor.ts")
if not ruta.exists():
    print("   AVISO: enriquecedor.ts no existe — parche saltado")
else:
    texto = ruta.read_text(encoding="utf-8")
    objetivo = 'import ZAI from "z-ai-web-dev-sdk";'
    reemplazo = "const ZAI: { create: () => Promise<never> } = {\n  create: async () => {\n    throw new Error(\"IA desactivada en este servidor\");\n  },\n}"
    if objetivo in texto:
        texto = texto.replace(objetivo, reemplazo)
        ruta.write_text(texto, encoding="utf-8")
        print("   enriquecedor.ts parcheado")
    elif "IA desactivada" in texto:
        print("   enriquecedor.ts ya estaba parcheado (idempotente)")
    else:
        print("   AVISO: patrón del parche IA no encontrado — saltado (sin daño)")
PY

echo "→ parche: sonda del proxy de bytes (puerto 3031) → desactivada"
# En Render no hay mini-servicio de bytes: el stream lo sirve el
# MISMO proceso. La sonda fallaría cada 10 s por nada.
python3 - <<'PY'
import pathlib
ruta = pathlib.Path("lib/animax/extractores.ts")
if not ruta.exists():
    print("   AVISO: extractores.ts no existe — parche saltado")
else:
    texto = ruta.read_text(encoding="utf-8")
    objetivo = "async function sondaProxy(): Promise<boolean> {"
    guardia = 'if (process.env.ANIMAX_STANDALONE === "1") return false;'
    if guardia in texto:
        print("   extractores.ts ya estaba parcheado (idempotente)")
    elif objetivo in texto:
        texto = texto.replace(
            objetivo,
            objetivo + "\n  " + guardia,
        )
        ruta.write_text(texto, encoding="utf-8")
        print("   extractores.ts parcheado")
    else:
        print("   AVISO: sondaProxy no encontrada — saltado (sin daño)")
PY

echo "→ publico: SOLO el sobre del plugin (backend exclusivo, sin interfaz)"
ZPLUG_RAIZ="$RAIZ/public/animax-app/vendor/megaplugin.zplug"
mkdir -p publico/vendor
if [ -f "$ZPLUG_RAIZ" ]; then
  cp "$ZPLUG_RAIZ" publico/vendor/megaplugin.zplug
elif [ -f "publico/vendor/megaplugin.zplug" ]; then
  echo "   (zplug raíz no existe: se conserva el ya presente)"
else
  echo "   AVISO: megaplugin.zplug no existe en ningún sitio — publico/vendor queda vacío"
fi

echo "→ listo: servidor-render 2.0.2 (solo backend)"
