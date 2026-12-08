/**
 * Parser + chunker semántico de CVs (sin dependencias, sin I/O).
 *
 * Estrategia (basada en "chunking por estructura" del curso, L1):
 *   1. Detectar las secciones del CV (Resumen, Experiencia, Proyectos, Stack,
 *      Educación, Certificaciones, Idiomas) aceptando títulos en ES y EN.
 *   2. Dentro de Experiencia/Proyectos, separar por ENTRADA (cada empleo o
 *      proyecto), porque esa es la unidad de significado que pregunta un
 *      reclutador ("¿qué hiciste en Bia?").
 *   3. Si una entrada es muy larga, partirla por viñetas sin cortar oraciones y
 *      repetir el encabezado (sección + entrada) en cada pedazo para que ningún
 *      chunk pierda el contexto de dónde vino.
 */

export type SectionId =
  | "contacto"
  | "resumen"
  | "experiencia"
  | "proyectos"
  | "stack"
  | "educacion"
  | "certificaciones"
  | "idiomas"
  | "otros";

export const SECTION_TITLES: Record<SectionId, string> = {
  contacto: "Contacto",
  resumen: "Resumen",
  experiencia: "Experiencia Laboral",
  proyectos: "Proyectos Técnicos",
  stack: "Stack Tecnológico",
  educacion: "Educación",
  certificaciones: "Certificaciones",
  idiomas: "Idiomas",
  otros: "Otros",
};

const SECTION_ALIASES: Record<Exclude<SectionId, "contacto" | "otros">, string[]> = {
  resumen: ["PERFIL", "PERFIL PROFESIONAL", "RESUMEN", "RESUMEN PROFESIONAL", "SOBRE MI", "ACERCA DE MI", "PROFILE", "SUMMARY", "PROFESSIONAL SUMMARY", "ABOUT", "ABOUT ME"],
  experiencia: ["EXPERIENCIA", "EXPERIENCIA LABORAL", "EXPERIENCIA PROFESIONAL", "EXPERIENCE", "WORK EXPERIENCE", "PROFESSIONAL EXPERIENCE", "EMPLOYMENT"],
  proyectos: ["PROYECTOS", "PROYECTOS TECNICOS", "PROYECTOS DESTACADOS", "PROJECTS", "TECHNICAL PROJECTS", "SELECTED PROJECTS"],
  stack: ["HABILIDADES", "HABILIDADES TECNICAS", "STACK", "STACK TECNOLOGICO", "TECNOLOGIAS", "SKILLS", "TECHNICAL SKILLS", "TECH STACK"],
  educacion: ["EDUCACION", "FORMACION", "FORMACION ACADEMICA", "EDUCATION"],
  certificaciones: ["CERTIFICACIONES", "CERTIFICADOS", "CERTIFICATIONS", "CERTIFICATES", "LICENSES & CERTIFICATIONS"],
  idiomas: ["IDIOMAS", "LANGUAGES"],
};

export interface CvChunk {
  id: string;
  source: string;
  language: "es" | "en";
  sectionId: SectionId;
  section: string;
  entry: string | null;
  /** Texto completo del chunk (con encabezado de contexto). Es lo que se embebe y lo que ve el LLM. */
  text: string;
  wordCount: number;
  /**
   * Clave estable por posición (sección:entrada:parte). Si tienes el CV en dos
   * idiomas con la misma estructura, permite deduplicar traducciones del mismo
   * fragmento al recuperar.
   */
  dedupeKey: string;
}

interface ParseOptions {
  source: string;
  /** true si el texto viene de un PDF (líneas cortadas por ancho de página). */
  fromPdf: boolean;
  maxWords?: number;
}

const DEFAULT_MAX_WORDS = 180;

// --------------------------------------------------------------------------
// Utilidades
// --------------------------------------------------------------------------

function normalizeHeading(line: string): string {
  return line
    .replace(/^#+\s*/, "")
    .replace(/[:*_]/g, "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/\s+/g, " ")
    .trim();
}

function matchSection(line: string): SectionId | null {
  const norm = normalizeHeading(line);
  if (!norm || norm.length > 40) return null;
  for (const [id, aliases] of Object.entries(SECTION_ALIASES)) {
    if (aliases.includes(norm)) return id as SectionId;
  }
  return null;
}

const countWords = (s: string) => s.split(/\s+/).filter(Boolean).length;

const DATE_RANGE =
  /\b(19|20)\d{2}\s*[–—-]\s*(\p{L}+\.?\s+)?((19|20)\d{2}|presente|actualidad|actual|hoy|present|current|now)\b/iu;

const isBullet = (l: string) => /^\s*([-•*·▪]|\d+\.)\s+/.test(l);

export function detectLanguage(text: string): "es" | "en" {
  const sample = ` ${text.toLowerCase().slice(0, 4000)} `;
  // Solo palabras exclusivas de cada idioma ("a" o "no" existen en ambos).
  const es =
    (sample.match(/\s(de|la|el|y|en|con|para|los|las|que|del|un|una|es|mi|tu|yo|por|voy|tengo|qué|cómo)(?=[\s,.?!])/g) || []).length +
    (sample.match(/[¿¡ñáéíóú]/g) || []).length;
  const en =
    (sample.match(/\s(the|and|of|with|for|to|on|from|is|my|your|you|i|have|what|how|are)(?=[\s,.?!'’])/g) || []).length;
  return es >= en ? "es" : "en";
}

/**
 * En los PDFs cada línea visual es una línea de texto, así que una viñeta larga
 * llega partida en 2–3 líneas. Las reunimos en "líneas lógicas".
 */
function rewrapPdfLines(lines: string[]): string[] {
  const out: string[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const prev = out[out.length - 1];
    const startsNew =
      prev === undefined ||
      isBullet(line) ||
      /[.:!?]$/.test(prev) ||
      // "(2024)" cierra un ítem corto (certificaciones), no una viñeta larga
      (/\)$/.test(prev) && countWords(prev) < 8) ||
      // "Backend: Python, Go..." -> etiqueta: valores
      /^[\p{L}][\p{L}&/ ]{1,38}:\s/u.test(line) ||
      DATE_RANGE.test(line) ||
      line.includes(" | ");
    if (startsNew) {
      out.push(line);
    } else if (/\p{L}-$/u.test(prev)) {
      // Palabra cortada con guion al final de línea: "GPT-" + "4o" -> "GPT-4o"
      out[out.length - 1] = prev + line;
    } else {
      out[out.length - 1] = `${prev} ${line}`;
    }
  }
  return out;
}

/** Empaqueta líneas lógicas en grupos de hasta maxWords sin partir ninguna línea. */
function packLines(lines: string[], maxWords: number): string[][] {
  const groups: string[][] = [];
  let current: string[] = [];
  let words = 0;
  for (const line of lines) {
    const w = countWords(line);
    if (words + w > maxWords && current.length > 0) {
      groups.push(current);
      current = [];
      words = 0;
    }
    current.push(line);
    words += w;
  }
  if (current.length > 0) groups.push(current);

  // Un subtítulo ("Logros Clave") no debe quedar huérfano al final de un grupo:
  // se mueve al inicio del grupo siguiente, junto a las viñetas que introduce.
  for (let i = 0; i < groups.length - 1; i++) {
    const last = groups[i][groups[i].length - 1];
    const isLabel = !isBullet(last) && countWords(last) <= 5 && !/[.!?]$/.test(last);
    if (isLabel && groups[i].length > 1) groups[i + 1].unshift(groups[i].pop()!);
  }
  return groups;
}

// --------------------------------------------------------------------------
// Paso 1: secciones
// --------------------------------------------------------------------------

interface RawSection {
  id: SectionId;
  title: string;
  lines: string[];
}

function splitSections(text: string): RawSection[] {
  const lines = text
    .replace(/\r\n/g, "\n")
    .replace(/<!--[\s\S]*?-->/g, "") // comentarios HTML (Markdown)
    .split("\n")
    // Marcadores de página que agrega pdf-parse ("-- 1 of 2 --")
    .filter((l) => !/^--\s*\d+\s+of\s+\d+\s*--$/.test(l.trim()));

  const sections: RawSection[] = [];
  let current: RawSection = { id: "contacto", title: SECTION_TITLES.contacto, lines: [] };

  for (const line of lines) {
    const trimmed = line.trim();
    const isMdHeading = /^#{1,2}\s+/.test(trimmed);
    const sectionId = matchSection(trimmed);

    if (sectionId) {
      sections.push(current);
      current = { id: sectionId, title: SECTION_TITLES[sectionId], lines: [] };
    } else if (isMdHeading && current.id !== "contacto") {
      // Encabezado Markdown desconocido de nivel 1–2 (ej. "## Voluntariado")
      sections.push(current);
      current = { id: "otros", title: trimmed.replace(/^#+\s*/, ""), lines: [] };
    } else {
      current.lines.push(line);
    }
  }
  sections.push(current);

  return sections.filter((s) => s.lines.some((l) => l.trim()));
}

// --------------------------------------------------------------------------
// Paso 2: entradas dentro de una sección
// --------------------------------------------------------------------------

interface Entry {
  header: string | null;
  parent: string | null;
  lines: string[];
}

function splitEntries(lines: string[]): Entry[] {
  const entries: Entry[] = [];
  let current: Entry = { header: null, parent: null, lines: [] };
  let parentHeader: string | null = null;

  const push = () => {
    if (current.header || current.lines.length) entries.push(current);
  };

  for (const line of lines) {
    const t = line.trim();
    const mdH3 = /^###\s+/.test(t);
    const mdH4 = /^####\s+/.test(t);
    const clean = t.replace(/^#+\s*/, "");

    if (mdH3 || (!mdH4 && DATE_RANGE.test(t) && !isBullet(t))) {
      // Entrada principal: empleo, institución o bloque de proyectos con fechas
      push();
      parentHeader = clean;
      current = { header: clean, parent: null, lines: [] };
    } else if (mdH4 || (t.includes(" | ") && !isBullet(t))) {
      // Sub-entrada: proyecto concreto ("Nombre | Tecnologías")
      push();
      current = { header: clean, parent: parentHeader, lines: [] };
    } else {
      current.lines.push(t);
    }
  }
  push();
  return entries;
}

// --------------------------------------------------------------------------
// Paso 3: chunks
// --------------------------------------------------------------------------

export function chunkCv(rawText: string, opts: ParseOptions): CvChunk[] {
  const maxWords = opts.maxWords ?? DEFAULT_MAX_WORDS;
  const language = detectLanguage(rawText);
  const prepare = (lines: string[]) =>
    opts.fromPdf ? rewrapPdfLines(lines) : lines.map((l) => l.trim().replace(/^#+\s*/, "")).filter(Boolean);

  const chunks: CvChunk[] = [];
  const sectionCounts = new Map<string, number>();

  for (const section of splitSections(rawText)) {
    const sectionKey = section.id === "otros" ? `otros-${section.title}` : section.id;
    const ordinal = sectionCounts.get(sectionKey) ?? 0;
    sectionCounts.set(sectionKey, ordinal + 1);

    const byEntries = section.id === "experiencia" || section.id === "proyectos";
    const entries: Entry[] = byEntries
      ? splitEntries(section.lines)
      : [{ header: null, parent: null, lines: section.lines }];

    // El texto de una entrada "padre" (ej. "SoyHenry – Carrera ... / Cuatro proyectos...")
    // se usa como contexto de sus hijas. Si es corto y tiene hijas, no se indexa aparte.
    const parentContext = new Map<string, string>();
    for (const e of entries) {
      if (e.header && !e.parent) {
        parentContext.set(e.header, [e.header, ...prepare(e.lines)].join(" — "));
      }
    }
    const hasChildren = (header: string | null) => !!header && entries.some((e) => e.parent === header);

    entries.forEach((entry, entryIdx) => {
      const body = prepare(entry.lines);
      const bodyWords = body.reduce((n, l) => n + countWords(l), 0);
      if (hasChildren(entry.header) && bodyWords < 40) return;
      if (!entry.header && body.length === 0) return;

      const contextLines = [`[${section.title}]`];
      if (entry.parent) contextLines.push(parentContext.get(entry.parent) ?? entry.parent);
      if (entry.header) contextLines.push(entry.header);

      const groups = body.length ? packLines(body, maxWords) : [[]];
      groups.forEach((group, partIdx) => {
        const text = [...contextLines, ...group].join("\n").trim();
        chunks.push({
          id: `${opts.source}#${sectionKey}-${ordinal}-${entryIdx}-${partIdx}`,
          source: opts.source,
          language,
          sectionId: section.id,
          section: section.title,
          entry: entry.header,
          text,
          wordCount: countWords(text),
          dedupeKey: `${sectionKey}:${ordinal}:${entryIdx}:${partIdx}`,
        });
      });
    });
  }

  return chunks;
}
