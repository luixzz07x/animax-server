# ANIMAX 2.2.4 · API del Servidor Indexador (Render) — ULTIMATE GLOBAL DISCOVERY & PLAYBACK RESOLUTION

## ARQUITECTURA 2.0 — BACKEND EXCLUSIVO

- Render es **exclusivamente backend y API**: no sirve HTML/CSS/JS de la interfaz.
- La ruta `/` responde un **JSON técnico** del servicio (nunca la interfaz).
- La interfaz y el reproductor viven en la **app Android**: assets locales servidos por WebViewAssetLoader (dominio `appassets.androidplatform.net`).
- **CORS**: todas las respuestas JSON llevan `Access-Control-Allow-Origin: *` (necesario para que la app local haga fetch a la API) y `OPTIONS` devuelve los métodos permitidos.
- **Seguridad**: `X-Content-Type-Options: nosniff`; protección SSRF en `/api/v1/stream` y `/api/v1/navegar` (bloqueo de localhost y redes privadas); rate limiting en `/buscar` y `/carrera/resolver` (60 req/min por IP); endpoints `/tech/*` protegibles con `ANIMAX_TECH_TOKEN`.
- **Limitación documentada**: la protección SSRF valida el hostname literal (IPs privadas y nombres obvios); no resuelve DNS para detectar rebinding (documentado como limitación conocida).

## v2.2.4 · PÁGINA PRINCIPAL SIMPLE (la raíz `/` se abre directamente)

- **`GET /`** sirve `publico/inicio.html`: una página **ultrasimple** para quien
  no quiere tocar código — pega el enlace de la temporada en la caja, botón
  **Guardar**, y una lista amigable («One Piece · 2 temporadas») con ✕ para
  quitar la serie completa. Mensajes claros: «¡Listo, guardado!» / «ese enlace
  ya lo tenías» / «ese enlace no es de una página compatible». Responsive y
  autocontenida, sin build.
- El JSON técnico que antes vivía en `/` **se mudó a `/info`**.
- `GET /enlaces` es un alias de la página simple; la tabla detallada (ids,
  patrones `{ep}`, exportar JSON) queda en **`/enlaces-avanzado`**.
- El resto del flujo v2.2.3 no cambia: la app consume
  `GET /api/v1/enlaces` con `patronEpisodio` y abre cada enlace con la
  **IP del celular**.

## v2.2.3 · ENLACES DIRECTOS APP-FIRST (Render NO visita las páginas)

- **Render nunca entra a las páginas del pliego**: en `/enlaces` solo se
  **guardan y entregan enlaces**. La **app del celular** abre cada enlace con
  **su propia IP** (residencial, no la IP datacenter de Render) — así
  Cloudflare no bloquea el acceso.
- **1 URL por temporada → TODOS los capítulos**: al pegar
  `…/es/detail/drama/{id}-{slug}/1` el servidor guarda el patrón
  `…/es/detail/drama/{id}-{slug}/{ep}`; la app sustituye `{ep}` por 1, 2,  3…
  No hace falta una URL por capítulo. Los `movie` no llevan patrón (película
  única).
- **Temporadas con OTRO id se agrupan**: estas páginas entregan cada temporada
  con un id distinto (`…-One-Piece/1`, `…-One-Piece-Season-2/1`). El servidor
  detecta el marcador de temporada del título (Season 2 / temporada 2 / temp 2
  / parte 2) y agrupa ambas URLs bajo **un mismo anime** con T1 y T2. Si
  pegas el campo «Agrupar como anime», todo el lote queda bajo ese nombre.
- **Página `GET /enlaces`** (`publico/enlaces.html`, autocontenida, responsive):
  pegar las URLs, ver el índice agrupado por anime, filtrar, borrar temporadas
  y exportar JSON.
- **API para la app**:
  - `GET /api/v1/enlaces[?q=]` → `{ animes[]: { anime, dominios[], temporadas[]:
    { dominio, tipo, id, slug, temporada, enlace, patronEpisodio } } }` —
    `patronEpisodio` lleva el marcador `{ep}` para generar el enlace de
    cualquier capítulo.
  - `POST /api/v1/enlaces` con `{"urls":[…],"titulo"?}` (JSON) o texto plano →
    lote (máx. 100): `{registradas, duplicadas, rechazadas[{url,motivo}]}`.
  - `DELETE /api/v1/enlaces/borrar?id=&dominio=&tipo=` (y vía GET) → borra una
    temporada. `GET /api/v1/enlaces/estadisticas` → conteo por dominio.
- **Persistencia doble anti-reinicio** (igual que `/ids`):
  1. `datos/enlaces.db` (SQLite) — reinicios normales.
  2. `db/enlaces-respaldo.json` (espejo) — re-siembra completa al arrancar si
     la tabla amanece vacía (log: `[enlaces] índice restaurado…`).

## v2.2.2 · PÁGINA `/ids` + ÍNDICE PERSISTENTE ANTI-REINICIO

- **`GET /ids`** sirve la única página web del backend (`publico/ids.html`,
  autocontenida: CSS/JS inline, responsive, sin build). Sirve para **pegar las
  URLs de las fichas** de las 8 páginas prioritarias del pliego-8 y que sus IDs
  queden guardados en el índice persistente — nada de app Android para esto.
- Formato de ficha aceptado: `/es/detail/{drama|movie}/{id}-{slug}/{episodio?}`
  en los dominios del pliego-8 (y su hermano `test-pc.loklok.top`).
- **Persistencia doble contra reinicios**:
  1. `datos/pliego8.db` (SQLite nativo de Bun) — sobrevive reinicios normales.
  2. `db/pliego8-respaldo.json` (espejo JSON) — se reescribe tras cada alta/baja;
     al arrancar, si la tabla amanece vacía (disco efímero reciclado), el índice
     **se restaura completo desde el espejo** (log: `[pliego8] índice restaurado`).
- Los IDs guardados salen **al frente** de `/api/v1/buscar` como tarjetas
  `sololatino~{id}` (compatibles con `/anime`, `/servidores`, `/carrera/resolver`).

Servidor **solo-indexador**: busca, descubre, verifica y organiza contenido de
sitios públicos de anime. **Sin interfaz de usuario** — toda la experiencia
visual vive en la app Android (APK), que consume esta API (excepción v2.2.2:
la página `/ids` para pegar URLs).

- Runtime: **Bun** · Puerto: `PORT` (default 3040) · CORS: `*`
- JSON consistente: `{ ok: boolean, data?: …, error?: string }`
- Errores: `400` parámetros, `404` ruta, `429` rate limit, `502` upstream caído

---

## Contrato general

| Cosa | Regla |
|---|---|
| Autenticación | Pública (sin clave). Protege el abuso el rate limit. |
| Rate limit | `GET /buscar` y `GET /carrera/resolver`: **60 req/min por IP** (token bucket) → `429 {ok:false,error:"demasiadas solicitudes, espera un momento"}` |
| Endpoints técnicos | Si la env `ANIMAX_TECH_TOKEN` está definida, `/tech/*` exige `?token=` o header `X-Animax-Token` (si no, quedan abiertos para diagnóstico). |
| Compatibilidad | Los contratos existentes de la app Android 1.0.x **no cambian**: v1.1.0 solo **añade** campos (`verificado`, `formato`, `score`…). |

---

## Endpoints de contenido

| Endpoint | Params | Respuesta `data` | Caché |
|---|---|---|---|
| `GET /api/v1/manifiesto` | — | versión 1.1.0, indexadores (modulares ids), plugins, salud | no-store |
| `GET /api/v1/buscar?q=` | `q`, `ronda=2` (ultra), `federada=1` (nuevo) | `resultados[]` con slug/titulo/portada/idioma/fuentes/anilistId/disponible/puntuacion | 300s (ronda 2: no-store) |
| `GET /api/v1/buscar?federada=1&q=` | + `idioma`, `web=0`, `red=1` | `resultados[]` con `score` + desglose, `web[]`, `doblaje`, `consultados`, `presupuestoMs` | no-store |
| `GET /api/v1/ultimos` | — | últimos episodios indexados | 300s |
| `GET /api/v1/anime/{slug}` | slug (admite `anilist:{id}` para temporadas) | titulo, sinopsis, generos, anio, estado, episodios[{numero,idioma}], temporadas[{anilistId}] (sin episodios), `latinoHasta` | 300s |
| `GET /api/v1/servidores/{slug}/{ep}` | — | `servidores[]` {url, tipo: mp4/m3u8/embed/external, idioma} | 300s |
| `GET /api/v1/turbo/ver?slug=&ep=` | — | servidores calientes (rápido) | — |
| `GET /api/v1/turbo/sugerencias?q=` | — | sugerencias de título | — |
| `GET /api/v1/carrera/resolver?slug=&ep=&idioma=` | idioma: latino/sub | **ganador verificado**: `verificado:true, formato, tamanoTotal?, streamUrl, respaldos[]`, o `ok:false` honesto | 300s caliente |
| `GET /api/v1/carrera/precalentar?slug=&eps=1,2` | — | `{precalentando:true}` | — |
| `GET /api/v1/catalogo?idioma=&genero=&tipo=` | — | catálogo filtrado | 600s |
| `GET /api/v1/generos` | — | `{generos[]}` | 3600s |
| `GET /api/v1/stream?url=&ref=` | url del vídeo, ref=referer | bytes de vídeo con `Range` reenviado (206 parcial) y **Content-Type corregido** (nunca octet-stream a `<video>`); playlists m3u8 reescritas para que los segmentos pasen por el proxy | no-store |
| `GET /api/v1/navegador/buscar?q=` | — | `{animax[]: tarjetas, web[]: resultados de la red}` | 300s |
| `GET /api/v1/navegar?url=` | url de página | HTML reescrito (enlaces por el proxy, sin frame-busters) | no-store |
| `GET /api/v1/salud` | — | estado de fuentes | — |
| `POST /api/v1/salud` | — | re-verifica fuentes | — |
| `GET /api/v1/keepalive` | — | `{vivo:true}` (para cron-job.org) | — |
| `GET /api/v1/plugins` | — | megaplugin oficial (nombre/versión/icono/zplug del sobre real) | 300s |
| `GET /api/v1/plugins/megaplugin/icono` | — | PNG del sobre .zplug | 86400s |
| `GET /api/v1/plugins/megaplugin/descargar` | — | sobre `megaplugin.zplug` (el oficial de ZUPER 1.1.1) | — |
| `POST /api/v1/plugins/instalar-remoto` | `{repo:"usuario/repo"}` | descriptor del release GitHub con .zplug | — |
| `GET /` | — | **página simple**: pegar el enlace de una temporada y Guardar (v2.2.4; el JSON técnico se mudó a `/info`) | no-store |
| `GET /info` | — | JSON técnico del servicio (antes en `/`) | no-store |
| `GET /ids` | — | **página web** para pegar URLs de fichas del pliego-8 (HTML autocontenido, responsive) | no-store |
| `GET /enlaces` | — | alias de `/` — la **página simple** (pegar enlace y Guardar) | no-store |
| `GET /enlaces-avanzado` | — | tabla detallada: ids, patrones `{ep}`, filtrar, exportar JSON (autocontenida, responsive) | no-store |
| `GET /api/v1/enlaces[?q=]` | — | animes agrupados con `temporadas[]`, `enlace` directo y `patronEpisodio` con `{ep}` — **lo consume la app** | no-store |
| `POST /api/v1/enlaces` | `{"urls":[…],"titulo"?}` o texto plano | lote (máx. 100): 1 URL por temporada → `{registradas, duplicadas, rechazadas[]}` | no-store |
| `GET /api/v1/enlaces/estadisticas` | — | `{total, animes, porDominio, ultimos}` | no-store |
| `DELETE /api/v1/enlaces/borrar?id=&dominio=&tipo=` | id+dominio | borra una temporada (también vía GET; refleja el espejo) | no-store |
| `GET /api/v1/ids?q=` | título | `{total, ids[]}` búsqueda en el índice persistente | no-store |
| `GET /api/v1/ids/listar?limite=` | 1..1000 | `{total, ids[]}` índice completo (lo consume la página /ids) | no-store |
| `GET /api/v1/ids/descubrir?q=` | título | índice → DuckDuckGo → índice (`site:{dominio}/es/detail`) | no-store |
| `GET /api/v1/ids/estadisticas` | — | `{total, porDominio, ultimos}` | no-store |
| `GET /api/v1/ids/manual?url=` | URL de ficha | registra 1 URL (compat. curl) | no-store |
| `POST /api/v1/ids/manual` | `{"urls":["…"],"titulo"?}` o texto plano | **lote hasta 200 URLs** → `{registradas, duplicadas, rechazadas[{url,motivo}]}` | no-store |
| `DELETE /api/v1/ids/borrar?id=&dominio=&tipo=` | id+dominio | borra la entrada (también vía GET; refleja el espejo) | no-store |
| `GET /.well-known/assetlinks.json` | — | App Links Android (abre la app desde la URL de Render) | 86400s |

## Endpoints de reproducción v2.0.2 (Playback Resolution Engine)

Contrato común: `episodeId` = `{slug}|{temporada}|{ep}|{idioma}` (idioma: `latino|sub`).
Toda fuente entregada lleva **validación real de 7 niveles** (`PLAYABLE_VERIFIED` exige
magic bytes: HTTP 200 con HTML/JSON NO es vídeo) y **ficha multimedia** (tipo de recurso,
formato, MIME, códecs, resolución, duración) más **idioma de audio separado de
subtítulos** (`ESPAÑOL_LATINO · ESPAÑOL_CASTELLANO · JAPONES · INGLES · DESCONOCIDO`).

| Endpoint | Params | Respuesta |
|---|---|---|
| `GET /api/v1/playback/:episodeId` | `respaldos=3` (máx 6) | `{status: success/partial/no_sources, episode, sources[{sourceId, provider, tipoRecurso, format, mimeType, language, subtitulos, pistasAudio, playable, validation, url, urlEmbed, streamUrl, headers, codecs, resolucion, duracionS, tamanoTotal, score, expiresAt}], alternativesAvailable, meta{ms…, proveedoresConsultados, candidatosDescubiertos/Identificados, enlacesResueltos, verificables, reproduciblesVerificados, cacheado}}` |
| `POST /api/v1/playback` | JSON `{slug, temporada, episodio, idioma}` | `202 {status:"accepted", id:"pb_…", fase:"resolving"}` — resolución asíncrona |
| `GET /api/v1/playback/status/:id` | id `pb_…` | `{fase: resolving/resolved/failed, resultado?}` — el resultado completo al terminar |
| `GET /api/v1/playback/alternatives/:episodeId` | — | `{alternatives[{sourceId, provider, format, language, validation, score}], total}` — candidatos reales encontrados (nunca inventados) |
| `GET /api/v1/sources/:episodeId` | — | inventario por niveles: `{niveles{descubiertas, identificadas, resueltas, verificables, reproduciblesVerificadas}, sources[…], meta}` |
| `GET /api/v1/resolve/:sourceId` | `slug, ep, temporada, idioma`, `?fallo=1&url=` | re-valida una fuente; con `fallo=1` registra el fallo, invalida cachés y entrega la mejor alternativa verificada |
| `POST /api/v1/playback/fallo` | JSON `{slug, ep, temporada, idioma, url}` | reporte de fallo del player: registra, castiga el dominio y devuelve fuentes frescas |

Rate limit: `GET /playback/:episodeId` comparte el **60 req/min por IP** de `/buscar` y
`/carrera/resolver` → `429`. Estados finales de validación: `PLAYABLE_VERIFIED ·
ACCESSIBLE_NOT_VERIFIED · TEMPORARILY_UNAVAILABLE · EXPIRED · UNSUPPORTED_FORMAT ·
INVALID · ACCESS_RESTRICTED`. Tipos de recurso: `DIRECT_FILE · HLS_STREAM · DASH_STREAM ·
EMBED · WEB_PAGE · UNKNOWN · INVALID`. Compatibilidad Media3 declarada por fuente
(`MATCH` nativo / `PROXY` vía `/api/v1/stream` / `NO`).

## Endpoints técnicos (diagnóstico, v1.1.0)

| Endpoint | Devuelve |
|---|---|
| `GET /api/v1/tech/estado` | versión, uptime, los 8 indexadores modulares con su estado y circuito, `process.memoryUsage()`, tamaños de caché |
| `GET /api/v1/tech/fuentes?n=20` | top fuentes por fiabilidad, total de dominios registrados, últimas comprobaciones |
| `GET /api/v1/tech/errores` | últimos errores por indexador (ventana de 20) |
| `GET /api/v1/tech/estadisticas` | búsquedas/resoluciones totales, ms promedio, tasa de éxito del resolver, verificaciones ok vs muertas, peticiones limitadas |

---

## Arquitectura v1.1.0 (motor en `lib/animax/`)

### 1 · Indexadores modulares (`lib/animax/indexadores/`)
Cada uno es un módulo independiente con estado propio, contadores de
éxitos/fallos, ventana de errores y **circuit breaker** (abierto tras 5 fallos
seguidos → semi-abierto a los 60 s → cerrado si el reintento sale bien):

| id | tipo | qué hace | envuelve a |
|---|---|---|---|
| `web` | web | motores de búsqueda web (DuckDuckGo HTML) | http.ts |
| `catalogo` | catalogo | catálogos/scrapers de anime | registro.ts |
| `episodios` | episodios | páginas de episodios y detalle | registro.ts |
| `multimedia` | multimedia | detección mp4/m3u8/mpd/embeds | extractores.ts |
| `metadatos` | metadatos | sinopsis/portadas/temporadas | enriquecedor.ts |
| `alternativas` | alternativas | búsqueda en toda la red | enjambre.ts |
| `enlaces` | enlaces | resolución de reproducción (La Carrera) | carrera.ts |
| `subtitulos` | subtitulos | idiomas/doblaje | doblaje*.ts |

`setHabilitado(id, false)` apaga cualquiera **sin romper el resto**.

### 2 · Búsqueda federada (`federada.ts`)
Consulta indexadores en **paralelo** (`Promise.allSettled`, presupuesto 12 s),
deduplica equivalentes (`dedupe.ts`) y puntúa. **Scoring explícito y medible**
(0-100, sin "IA"): `coincidenciaTitulo 0-40 + fiabilidadFuente 0-25 +
disponibilidadComprobada 0-15 + idiomaPreferido 0-10 + frescura 0-10`.

### 3 · Source Resolver con verificación REAL (`verificacion.ts` + `carrera.ts`)
**Nunca se corona un ganador sin comprobarlo**: sondeo `Range: bytes=0-1024`
(6 s, UA móvil, referer correcto) validando **magic bytes** (mp4 `ftyp`,
m3u8 `#EXTM3U`, webm, MPD). Un enlace muerto (p. ej. JSON de error de CDN) se
marca caído y se verifica el siguiente. El ganador llega con
`verificado:true, formato, comprobado (ISO)` — o el endpoint responde
`ok:false` honesto. Las verificaciones alimentan la memoria de fuentes.

### 4 · Memoria de fuentes (`memoria-fuentes.ts`)
Estadísticas persistentes por dominio: éxitos, fallos, ms promedio, enlaces
muertos recientes, última comprobación. `fiabilidadDe(dominio) → 0-1`
(ponderada por recencia) alimenta el scoring. Persiste en
`db/memoria-fuentes.json` con escritura atómica (tmp+rename) y debounce 30 s;
**en disco efímero degrada a RAM sin romper** (documentado: para persistencia
total en Render, montar disco o apuntar a SQLite externo).

### 5 · Actualizador automático (`actualizador.ts`)
Cada 10 min: refresca los indexadores que lo soportan (timeout 30 s c/u),
purga enlaces muertos antiguos (>24 h sin éxito) y **nunca tira el proceso**
(try/catch total). Se activa al arrancar el servidor.

### 6 · Fix crítico de reproducción (`formato.ts` + proxy `/stream`)
Causa raíz del «pasa de servidor en servidor y nunca reproduce»:
1. El proxy **no reenviaba `Range`** → el CDN mandaba el archivo completo
   (50+ MB) en un 200.
2. Dejaba pasar `application/octet-stream` → Chromium **rechaza** reproducirlo
   en `<video>` → error → el reproductor saltaba de fuente eternamente.

Ahora: Range reenviado (206 parcial) + `tipoVideoValido()` corrige el
Content-Type por extensión/magic (compartido por las dos capas).

---

## Variables de entorno

| Env | Default | Para |
|---|---|---|
| `PORT` | 3040 | puerto del servidor |
| `ANIMAX_TECH_TOKEN` | (sin definir → /tech abierto) | proteger /tech/* |
| `ANDROID_SHA256` | huella de la APK firmada | assetlinks.json |

## Pruebas automatizadas

`tests/motor-animax.test.ts` (56 pruebas, deterministas sin red): scoring por
casos límite, dedupe, formatos de vídeo, circuit breaker (reloj inyectado),
memoria de fuentes (fiabilidad + persistencia), rate limit (60 ok / 61ª → 429).

```bash
bun test tests/motor-animax.test.ts
```

## ── v2.2.1 · SISTEMA DE IDs PLIEGO-8 ──────────────────────
Índice persistido (SQLite `datos/pliego8.db`) de los IDs internos de las 8 páginas
prioritarias (`/es/detail/{movie|drama}/{ID}-{slug}`), alimentado por DuckDuckGo,
por el SSR de los sitios y por URLs aportadas manualmente.

### `GET /api/v1/ids?q={consulta}`
Busca en el índice local (rápido, sin red).
```json
{ "ok": true, "data": { "total": 1, "ids": [{ "id": "MdpUkP2oMneAfFppRBkY4",
  "dominio": "latino.solo-latino.com", "tipo": "drama",
  "slug": "MdpUkP2oMneAfFppRBkY4-One-Piece", "titulo": "One Piece",
  "ep": 1, "origen": "manual", "descubierto": "...", "actualizado": "..." }] } }
```

### `GET /api/v1/ids/descubrir?q={consulta}&dominios={lista opcional separada por comas}`
Pipeline completo: índice → DuckDuckGo (`site:{dominio}/es/detail {q}`, html + lite)
→ índice otra vez. Devuelve `origen` ("indice"|"ddg"|"ninguno"), los IDs y el estado
real de DDG ("html" | "lite" | "bloqueado"). NUNCA inventa IDs.

### `GET /api/v1/ids/estadisticas`
Conteo por dominio + últimos 15 IDs registrados.

### `GET /api/v1/ids/manual?url={URL de ficha}`
Registra una URL del pliego aportada externamente (por ejemplo descubierta por la
APP con su IP residencial, que los sitios aceptan — los 403 solo aplican a IPs de
datacenter). Respuesta: la coincidencia parseada y guardada.

### Integración con `/api/v1/buscar`
Los IDs ya conocidos del pliego-8 van SIEMPRE al frente de los resultados (tarjetas
con el slug del proveedor real, p. ej. `sololatino~MdpUkP2oMneAfFppRBkY4`), con o sin
los dominios despertados. Los proveedores de la plataforma consultan el índice ANTES
de tocar la red y `obtenerAnime(id)` recupera slug/tipo reales del índice.

### Descubrimiento asistido por la APP (recomendado)
Las 8 páginas y DuckDuckGo pueden rechazar IPs de datacenter. La app Android (IP
residencial del teléfono) puede ejecutar la consulta DDG y llamar a
`/api/v1/ids/manual?url=...` por cada resultado; el índice del servidor queda
alimentado para todos los clientes.
