/**
 * Motor de recuperación (pasos 4–5 del pipeline RAG) sin base vectorial externa.
 *
 * El índice es un JSON estático versionado en el repo (data/cv-embeddings.json).
 * Con ~30 vectores, una búsqueda exacta (fuerza bruta) cuesta microsegundos:
 * un índice aproximado (HNSW, pgvector, Pinecone...) solo agregaría costo y
 * latencia de red.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import OpenAI from "openai";
import { models, rag } from "./config.js";
import type { CvChunk } from "./cv-parser.js";

export interface IndexedChunk extends CvChunk {
  embedding: number[];
}

interface EmbeddingsFile {
  model: string;
  dimensions: number;
  createdAt: string;
  chunks: IndexedChunk[];
}

export interface RetrievedChunk extends CvChunk {
  score: number;
}

const INDEX_PATH = path.join(process.cwd(), "data", "cv-embeddings.json");

let indexPromise: Promise<{ chunks: IndexedChunk[]; norms: number[] }> | null = null;
let client: OpenAI | null = null;

function getClient() {
  client ??= new OpenAI();
  return client;
}

/** Carga el índice una sola vez por instancia del servidor y precalcula las normas. */
function loadIndex() {
  indexPromise ??= readFile(INDEX_PATH, "utf8")
    .then((raw) => {
      const data = JSON.parse(raw) as EmbeddingsFile;
      if (data.model !== models.embedding) {
        throw new Error(
          `El índice se generó con ${data.model} pero la consulta usa ${models.embedding}. Corre "npm run ingest".`,
        );
      }
      return { chunks: data.chunks, norms: data.chunks.map((c) => norm(c.embedding)) };
    })
    .catch((err) => {
      indexPromise = null; // permite reintentar si el archivo aparece después
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        throw new Error('No existe data/cv-embeddings.json. Corre "npm run ingest" primero.');
      }
      throw err;
    });
  return indexPromise;
}

function norm(v: number[]): number {
  let sum = 0;
  for (const x of v) sum += x * x;
  return Math.sqrt(sum);
}

function dot(a: number[], b: number[]): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

/** cos(a, b) = (a · b) / (‖a‖ · ‖b‖) */
export function cosineSimilarity(a: number[], b: number[], normA = norm(a), normB = norm(b)): number {
  if (normA === 0 || normB === 0) return 0;
  return dot(a, b) / (normA * normB);
}

export async function embedQuery(query: string): Promise<number[]> {
  const res = await getClient().embeddings.create({ model: models.embedding, input: query });
  return res.data[0].embedding;
}

/**
 * Devuelve los `topK` fragmentos del CV más parecidos a la consulta.
 *
 * - Descarta lo que está por debajo de `rag.minSimilarity` (ruido).
 * - Deduplica traducciones: si el CV existe en ES y EN, el mismo fragmento
 *   aparece dos veces; se queda el de mayor puntaje (normalmente el del idioma
 *   de la pregunta) para no gastar dos posiciones del top-K en lo mismo.
 */
export async function retrieveRelevantChunks(query: string, topK: number = rag.topK): Promise<RetrievedChunk[]> {
  const [{ chunks, norms }, queryVector] = await Promise.all([loadIndex(), embedQuery(query)]);
  const queryNorm = norm(queryVector);

  const ranked = chunks
    .map((chunk, i) => ({ chunk, score: cosineSimilarity(queryVector, chunk.embedding, queryNorm, norms[i]) }))
    .sort((a, b) => b.score - a.score);

  const seen = new Set<string>();
  const results: RetrievedChunk[] = [];
  for (const { chunk, score } of ranked) {
    if (results.length >= topK || score < rag.minSimilarity) break;
    if (seen.has(chunk.dedupeKey)) continue;
    seen.add(chunk.dedupeKey);
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { embedding, ...rest } = chunk;
    results.push({ ...rest, score: Math.round(score * 1000) / 1000 });
  }
  return results;
}
