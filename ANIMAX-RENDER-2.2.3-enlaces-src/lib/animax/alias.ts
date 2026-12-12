// ─────────────────────────────────────────────────────────────
// ANIMAX · Alias de búsqueda (inglés ↔ romaji ↔ español-latino).
// Las fuentes hispanas catalogan por título romaji; si el usuario
// busca "Rent a Girlfriend" — o "Los Caballeros del Zodiaco",
// "Supercampeones" o "El Viaje de Chihiro" — nada contiene esa
// cadena y la búsqueda devolvía 0 resultados. Este módulo expande
// la consulta a sus títulos equivalentes y la API las busca TODAS
// en paralelo.
//
// Además del ALIAS base (hardcodeado), se fusiona el diccionario
// español-latino `dicc-latin.json`: claves = títulos como los
// busca el público latino (incluye variantes SIN artículos, porque
// consulta.ts los elimina antes de expandir); valores = variantes
// canónicas (romaji/inglés) que sí catálogan las fuentes.
// ─────────────────────────────────────────────────────────────

/** Diccionario español-latino ↔ título canónico (ver dicc-latin.json). */
import diccLatin from "./dicc-latin.json";

/** Normalización SIN http.ts (client-safe: http usa child_process). */
function normalizarTitulo(t: string): string {
  return t
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\(.*?\)|\[.*?\]/g, "")
    .replace(/\b(temporada|season|s)\s*(\d+)\b/g, " $2 ")
    .replace(/\b(tv|ova|ona|especial|movie|pelicula|movie|part)\b/g, " ")
    .replace(/[^a-z0-9\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Alias base hardcodeados (inglés ↔ romaji + casos especiales).
 *  Claves y valores ya normalizados (minúsculas, sin acentos/puntuación). */
const ALIAS_BASE: Record<string, string[]> = {
  "rent a girlfriend": ["kanojo okarishimasu"],
  "kanojo": ["kanojo okarishimasu"],
  "kanojo okarishimasu": ["rent a girlfriend"],
  "attack on titan": ["shingeki no kyojin"],
  "shingeki": ["shingeki no kyojin"],
  "demon slayer": ["kimetsu no yaiba"],
  "kimetsu": ["kimetsu no yaiba"],
  "my hero academia": ["boku no hero academia"],
  "hero academia": ["boku no hero academia"],
  "the seven deadly sins": ["nanatsu no taizai"],
  "seven deadly sins": ["nanatsu no taizai"],
  "that time i got reincarnated as a slime": ["tensei shitara slime datta ken"],
  "reincarnated as a slime": ["tensei shitara slime datta ken"],
  "the promised neverland": ["yakusoku no neverland"],
  "promised neverland": ["yakusoku no neverland"],
  "the rising of the shield hero": ["tate no yuusha no nariagari"],
  "shield hero": ["tate no yuusha no nariagari"],
  "the eminence in shadow": ["kage no jitsuryokusha ni naritakute"],
  "your lie in april": ["shigatsu wa kimi no uso"],
  "a silent voice": ["koe no katachi"],
  "your name": ["kimi no na wa"],
  "weathering with you": ["tenki no ko"],
  "i want to eat your pancreas": ["kimi no suizou wo tabetai"],
  "food wars": ["shokugeki no soma"],
  "blue exorcist": ["ao no exorcist"],
  "erased": ["boku dake ga inai machi"],
  "parasyte": ["kiseijuu", "kiseijuu sei no kakuritsu"],
  // v10 · FORMAS COMPLETAS: el título índice es el romaji largo y la
  // ficha latina vive bajo el nombre CORTO/inglés en latanime
  // ("parasyte-latino" existe; "kiseijuu-sei-no-kakuritsu-latino" no).
  "kiseijuu": ["parasyte"],
  "kiseijuu sei no kakuritsu": ["parasyte", "kiseijuu"],
  "boku dake ga inai machi": ["erased"],
  "psycho pass": ["psychopass"],
  "psychopass": ["psycho pass"],
  "tensei shitara slime datta ken": ["tensei shitara slime datta ken", "slime"],
  "mushoku tensei": ["mushoku tensei isekai ittara honki dasu"],
  "sword art online": ["sao"],
  // v10 · PELÍCULAS Ghibli y famosas: el público hispano las conoce por
  // su título en ESPAÑOL y las fuentes latinas las publican así
  "sen to chihiro": ["el viaje de chihiro", "chihiro"],
  "el viaje de chihiro": ["sen to chihiro", "chihiro"],
  "mononoke hime": ["la princesa mononoke", "princesa mononoke"],
  "la princesa mononoke": ["mononoke hime"],
  "howl no ugoku shiro": ["el castillo ambulante", "castillo ambulante"],
  "el castillo ambulante": ["howl no ugoku shiro"],
  "tenki no ko": ["el tiempo contigo", "tiempo contigo"],
  "kimi no na wa": ["tu nombre", "your name"],
  "gedo senki": ["cuentos de terramar"],
  "ghibli": ["studio ghibli"],
  "kaze no tani no naushika": ["nausicaa del valle del viento"],
  "tonari no totoro": ["mi vecino totoro", "totoro"],
  "majo no takkyubin": ["kiki entregas a domicilio", "kiki"],
  "hauro no ugoku shiro": ["el castillo ambulante"],
  "steins gate": ["steins gate", "sg"],
  "shingeki no kyojin": ["attack on titan"],
  "fire force": ["enen no shouboutai"],
  "konosuba": ["kono subarashii sekai ni shukufuku wo"],
  "gurren lagann": ["tengen toppa gurren lagann"],
  "kaguya sama love is war": ["kaguya sama wa kokurasetai"],
  "kaguya sama": ["kaguya sama wa kokurasetai"],
  "frieren": ["sousou no frieren"],
  "danmachi": ["dungeon ni deai wo motomeru no wa machigatteiru darou ka"],
  "haikyuu": ["haikyu"],
  "haikyu": ["haikyuu"],
  "the quintessential quintuplets": ["gotoubun no hanayome"],
  "quintessential quintuplets": ["gotoubun no hanayome"],
  "my dress up darling": ["sono bisque doll wa koi wo suru"],
  "dress up darling": ["sono bisque doll wa koi wo suru"],
  "the angel next door spoils me rotten": ["otonari no tenshi sama"],
  "angel next door": ["otonari no tenshi sama"],
  "call of the night": ["yofukashi no uta"],
  "the apothecary diaries": ["kusuriya no hitorigoto"],
  "apothecary diaries": ["kusuriya no hitorigoto"],
  "the saint magic power is omnipotent": ["seijo no maryoku wa bannou desu"],
  "spy x family": ["spy family"],
  "one punch man": ["wanpanman"],
  "mob psycho 100": ["mob psycho 100"],
  "re zero": ["re zero kara hajimeru isekai seikatsu"],
  "rezero": ["re zero kara hajimeru isekai seikatsu"],
  "dr stone": ["doctor stone"],
  "tokyo revengers": ["tokyo revengers"],
  "jujutsu kaisen": ["jujutsu kaisen"],
  "chainsaw man": ["chainsaw man"],
  "blue lock": ["blue lock"],
  "solo leveling": ["solo leveling"],
  "the hidden dungeon only i can enter": ["kage no jitsuryokusha ni naritakute"],
  "bocchi the rock": ["bocchi the rock"],
  "horimiya": ["horimiya"],
  "toradora": ["toradora"],
  "banana fish": ["banana fish"],
  "violet evergarden": ["violet evergarden"],
  "vinland saga": ["vinland saga"],
  "hunter x hunter": ["hunter x hunter"],
  "fullmetal alchemist": ["fullmetal alchemist brotherhood"],
  "tokyo ghoul": ["tokyo ghoul"],
  "code geass": ["code geass"],
  "death note": ["death note"],
  "one piece": ["one piece"],
  "naruto": ["naruto"],
  "shippuden": ["naruto shippuden"],
  "naruto shippuden": ["naruto shippuuden"],
  "boruto": ["boruto naruto next generations"],
  "dragon ball": ["dragon ball"],
  // títulos en español usados por el público hispano
  "caballeros del zodiaco": ["saint seiya"],
  "los caballeros del zodiaco": ["saint seiya"],
  "golpe maestro": ["hajime no ippo"],
  "los superheroes": ["one punch man"],
  "supercampeones": ["captain tsubasa"],
  "caballeros": ["saint seiya"],
  // películas de One Piece (nombres coloquiales)
  "one piece red": ["one piece film red"],
  "one piece gold": ["one piece film gold"],
  "one piece z": ["one piece film z"],
  "one piece strong world": ["one piece film strong world"],
  // título en ESPAÑOL ↔ título original (evita duplicados de la misma
  // película catalogada con distinto nombre en cada fuente)
  "one piece estampida": ["one piece stampede"],
  "one piece stampede": ["one piece stampede", "one piece estampida"],
  "one piece 13 gold": ["one piece gold"],
  "one piece persecucion del sombrero de paja": ["one piece straw hat chase"],
  "one piece la maldicion de la espada sagrada": ["one piece the curse of the sacred sword"],
  "one piece la aventura sin salida": ["one piece dead end no bouken"],
  "one piece aventura en alabasta": ["one piece the desert princess"],
  // la franquicia indexa la S1+S2 con dos nombres distintos: mismo anime
  // (claves en su forma NORMALIZADA — normalizarTitulo se come "s1"/"s2")
  "kanojo okarishimasu y": ["rent a girlfriend"],
  "kanojo okarishimasu s1 y s2": ["rent a girlfriend t1 y t2 latino"],
  "rent a girlfriend t y t": ["rentagirlfriend"],
  "rent a girlfriend t1 y t2": ["rentagirlfriend"],
  "rent a girlfriend t1 y t2 latino": ["rentagirlfriend"],
};

/** Diccionario español-latino del JSON (claves = cómo lo busca la
 *  gente; valores = títulos canónicos que usan las fuentes). */
const diccLatinAlias: Record<string, string[]> =
  (diccLatin as { alias?: Record<string, string[]> }).alias ?? {};

/** ALIAS final = diccionario latino + base. En colisión de clave
 *  GANA el base (hardcodeado, más específico y mantenido a mano). */
const ALIAS: Record<string, string[]> = { ...diccLatinAlias, ...ALIAS_BASE };

/** Devuelve la consulta original + alias aplicables (máx. 3 alias).
 *  La coincidencia es por contenido normalizado: "rent a girlfriend
 *  season 2" también dispara el alias de "rent a girlfriend", y un
 *  PREFIJO corto ("rent", "kanojo", "shippuden") dispara el alias de
 *  la clave que empieza por él. Cada término se busca en paralelo
 *  en todas las fuentes, así que el límite amplio es barato.
 *
 *  v11 · FIX TÍTULOS CON GUIONES: "Rent-a-Girlfriend" normaliza a
 *  "rentagirlfriend" (el guión se elimina SIN espacio) y NO casaba
 *  con la clave "rent a girlfriend" → el alias jamás disparaba →
 *  la caza latina jamás sondeaba "kanojo-okarishimasu-latino" → el
 *  pack doblado de latanime quedaba invisible para media fichas
 *  (el bug «los latinos desaparecen»). Ahora TAMBIÉN se compara la
 *  forma SIN ESPACIOS de consulta y clave. */
export function expansionesBusqueda(q: string): string[] {
  const nq = normalizarTitulo(q);
  if (!nq) return [q];
  const nqNs = nq.replace(/\s+/g, "");
  const salida: string[] = [q];
  for (const [clave, alias] of Object.entries(ALIAS)) {
    const claveNs = clave.replace(/\s+/g, "");
    const coincide =
      nq === clave ||
      (nqNs.length >= 5 && claveNs.length >= 5 && nqNs === claveNs) ||
      (nq.length >= 5 && clave.length >= 5 && (nq.includes(clave) || clave.includes(nq))) ||
      // v2: prefijo corto — "rent" → "rent a girlfriend"
      (nq.length >= 4 && clave.startsWith(nq + " "));
    if (!coincide) {
      // 2.2 · TYPO: distancia de Levenshtein pequeña entre la
      // consulta y la clave ("rent a girlfiend" ≈ "rent a
      // girlfriend"): se expande al alias correcto. Solo claves
      // ≥ 8 chars y distancia ≤ 2 (nunca dispara por cortas).
      if (claveNs.length >= 8 && distanciaLevenshtein(nqNs, claveNs) <= 2) {
        for (const a of alias) {
          if (a !== nq && a !== nqNs && !salida.includes(a)) salida.push(a);
        }
      }
      continue;
    }
    for (const a of alias) {
      if (a !== nq && a !== nqNs && !salida.includes(a)) salida.push(a);
    }
    if (salida.length >= 4) break;
  }
  return salida;
}

/** Distancia de Levenshtein clásica (dos filas, O(n·m)) — para la
 *  tolerancia a typos de la búsqueda. Sin dependencias externas. */
function distanciaLevenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  let cur = new Array<number>(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const costo = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + costo);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[b.length];
}

/** Alias EXACTO del título (para DEDUPLICACIÓN, no para búsqueda):
 *  devuelve el anillo de equivalencia (clave + valores) SOLO del
 *  diccionario CURADO (ALIAS_BASE) — nunca del diccionario de búsqueda
 *  (dicc-latin.json), que contiene alias de PERSONAJES ("luffy"→"one
 *  piece") y apodos que NO son identidades: si "One Piece" heredara el
 *  anillo de "luffy", la serie participaría en la fusión de películas y
 *  se comería "One Piece: La película". Match EXACTO, también en
 *  versión SIN ESPACIOS ("Rent-a-Girlfriend" → "rentagirlfriend"). */
export function aliasExacto(titulo: string): string[] {
  const nq = normalizarTitulo(titulo);
  if (!nq) return [];
  const nqNs = nq.replace(/\s+/g, "");
  const salida = new Set<string>();
  for (const [clave, alias] of Object.entries(ALIAS_BASE)) {
    const normalizados = [clave, ...alias.map((a) => normalizarTitulo(a))];
    const coincide = normalizados.some((v) => {
      if (v === nq || v === nqNs) return true;
      const vNs = v.replace(/\s+/g, "");
      return vNs.length >= 4 && vNs === nqNs;
    });
    if (coincide) {
      for (const v of normalizados) {
        if (v && v !== nq) salida.add(v);
      }
    }
  }
  return [...salida];
}
