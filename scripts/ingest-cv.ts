/**
 * Ingesta del CV: archivo(s) en /data -> chunks semánticos -> embeddings -> data/cv-embeddings.json
 *
 * Uso:
 *   npm run ingest              # genera los embeddings (requiere OPENAI_API_KEY)
 *   npm run ingest -- --dry-run # solo muestra los chunks, sin llamar a la API
 *
 * Se ejecuta UNA vez cada vez que cambia tu CV (pasos 1–3 del pipeline RAG).
 * El JSON resultante se versiona en git y viaja con el deploy: no hace falta
 * una base vectorial externa para ~30 vectores.
 */
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import OpenAI from "openai";
import { PDFParse } from "pdf-parse";
import { chunkCv, type CvChunk } from "../lib/cv-parser.js";
import { models, privacy } from "../lib/config.js";

/** Quita "Tel: +57 300..." y cualquier número con forma de teléfono (7+ dígitos con separadores). */
function redactPhones(text: string): string {
  return text
    .replace(/\b(Tel(?:éfono)?|Phone|Cel(?:ular)?|M[óo]vil|Mobile|WhatsApp)\s*:?\s*\+?[\d\s().-]{7,}\d\s*/gi, "")
    .replace(/\+\d{1,3}[\s.-]?\(?\d{2,4}\)?[\s.-]?\d{3,4}[\s.-]?\d{3,4}/g, "");
}

const DATA_DIR = path.join(process.cwd(), "data");
/**
 * Los PDF viven SOLO en public/cv: es la misma copia que descargan los
 * reclutadores, así que el agente y el botón "Descargar CV" nunca se desfasan.
 * data/ queda para CVs en .md/.txt (que no deben ser descargables) y el índice.
 */
const CV_DIRS = [path.join(process.cwd(), "public", "cv"), DATA_DIR];
const OUTPUT = path.join(DATA_DIR, "cv-embeddings.json");
const TEMPLATE = "cv-template.md";
const SUPPORTED = new Set([".pdf", ".md", ".txt"]);

function loadEnv() {
  for (const file of [".env.local", ".env"]) {
    try {
      process.loadEnvFile(path.join(process.cwd(), file));
    } catch {
      /* el archivo no existe: se usan las variables del entorno */
    }
  }
}

/** Devuelve rutas absolutas de los CVs encontrados en public/cv y data/. */
async function findCvFiles(): Promise<string[]> {
  const files: string[] = [];
  for (const dir of CV_DIRS) {
    const names = await readdir(dir).catch(() => [] as string[]);
    for (const name of names) {
      if (SUPPORTED.has(path.extname(name).toLowerCase())) files.push(path.join(dir, name));
    }
  }
  const real = files.filter((f) => path.basename(f) !== TEMPLATE);
  // La plantilla solo se usa si no hay ningún CV real (útil para probar el pipeline).
  return real.length > 0 ? real : files;
}

async function extractText(fullPath: string): Promise<string> {
  if (path.extname(fullPath).toLowerCase() === ".pdf") {
    const parser = new PDFParse({ data: await readFile(fullPath) });
    try {
      return (await parser.getText()).text;
    } finally {
      await parser.destroy();
    }
  }
  return readFile(fullPath, "utf8");
}

async function main() {
  loadEnv();
  const dryRun = process.argv.includes("--dry-run");

  const paths = await findCvFiles();
  if (paths.length === 0) {
    throw new Error("No encontré ningún CV: pon tus PDF en public/cv/ o un .md/.txt en data/.");
  }
  // Solo el nombre del archivo: nunca guardar rutas locales en el JSON que se sube al repo.
  const files = paths.map((p) => path.basename(p));

  const chunks: CvChunk[] = [];
  for (const [i, fullPath] of paths.entries()) {
    const file = files[i];
    const text = await extractText(fullPath);
    const fileChunks = chunkCv(text, { source: file, fromPdf: file.toLowerCase().endsWith(".pdf") }).map(
      (c) => (privacy.redactPhone ? { ...c, text: redactPhones(c.text) } : c),
    );
    console.log(`📄 ${file}: ${fileChunks.length} chunks (${fileChunks[0]?.language ?? "?"})`);
    chunks.push(...fileChunks);
  }

  if (dryRun) {
    for (const c of chunks) {
      console.log(`\n── ${c.id}  [${c.section}] ${c.wordCount} palabras`);
      console.log(c.text);
    }
    console.log(`\n✅ Dry run: ${chunks.length} chunks. No se llamó a la API.`);
    return;
  }

  if (!process.env.OPENAI_API_KEY) {
    throw new Error("Falta OPENAI_API_KEY. Agrégala a .env.local (ver .env.example).");
  }

  const openai = new OpenAI();
  console.log(`🧮 Generando ${chunks.length} embeddings con ${models.embedding}...`);
  const response = await openai.embeddings.create({
    model: models.embedding,
    input: chunks.map((c) => c.text),
  });

  const round = (n: number) => Math.round(n * 1e6) / 1e6; // reduce el tamaño del JSON ~50%
  const output = {
    model: models.embedding,
    dimensions: response.data[0]?.embedding.length ?? 0,
    createdAt: new Date().toISOString(),
    sources: files,
    usage: response.usage,
    chunks: chunks.map((c, i) => ({ ...c, embedding: response.data[i].embedding.map(round) })),
  };

  await writeFile(OUTPUT, JSON.stringify(output));
  console.log(
    `✅ ${chunks.length} chunks guardados en data/cv-embeddings.json ` +
      `(${output.dimensions} dims, ${response.usage.total_tokens} tokens).`,
  );
}

main().catch((err) => {
  console.error("❌", err instanceof Error ? err.message : err);
  process.exit(1);
});
