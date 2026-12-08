import { openai } from "@ai-sdk/openai";
import {
  convertToModelMessages,
  createUIMessageStream,
  createUIMessageStreamResponse,
  streamText,
  toUIMessageStream,
  type ToolSet,
} from "ai";
import { limits, models, rag } from "../lib/config.js";
import { detectLanguage } from "../lib/cv-parser.js";
import { moderate } from "../lib/moderation.js";
import { NOTICES } from "../lib/notices.js";
import { buildSystemPrompt } from "../lib/prompt.js";
import { retrieveRelevantChunks } from "../lib/rag.js";
import { checkRateLimit, getClientIp } from "../lib/rate-limit.js";
import type { ChatMessage, SourceRef } from "../lib/types.js";

/** Tamaño máximo del cuerpo de la petición (el historial completo viaja desde el navegador). */
const MAX_BODY_CHARS = 200_000;
/** Las respuestas previas del asistente se recortan: solo sirven de contexto. */
const MAX_ASSISTANT_CHARS = 3_000;

// ─────────────────────────────────────────────────────────────────────────────
// Saneamiento del historial
//
// El historial lo envía el navegador, así que es entrada NO confiable. Sin
// esto, alguien podría inyectar mensajes con role "system" (que el modelo
// trataría como instrucciones reales), respuestas falsas del asistente
// gigantes, o partes que no son texto.
// ─────────────────────────────────────────────────────────────────────────────

interface RawMessage {
  id?: unknown;
  role?: unknown;
  parts?: unknown;
  metadata?: { notice?: unknown } | null;
}

function textFromParts(parts: unknown): string {
  if (!Array.isArray(parts)) return "";
  return parts
    .filter((p): p is { type: "text"; text: string } => p?.type === "text" && typeof p.text === "string")
    .map((p) => p.text)
    .join("\n")
    .trim();
}

function sanitizeHistory(raw: unknown): ChatMessage[] {
  if (!Array.isArray(raw)) return [];
  const clean: ChatMessage[] = [];

  for (const item of raw.slice(-50) as RawMessage[]) {
    if (!item || typeof item !== "object") continue;
    // Solo user/assistant: un role "system" enviado por el cliente se descarta.
    if (item.role !== "user" && item.role !== "assistant") continue;

    const text = textFromParts(item.parts);
    if (!text) continue;

    // Un aviso del servidor (bloqueo, mensaje largo...) y la pregunta que lo
    // causó se sacan del historial: no deben llegar al modelo en turnos futuros.
    if (item.role === "assistant" && item.metadata?.notice === true) {
      if (clean.at(-1)?.role === "user") clean.pop();
      continue;
    }

    clean.push({
      id: typeof item.id === "string" ? item.id.slice(0, 64) : crypto.randomUUID(),
      role: item.role,
      parts: [{ type: "text", text }],
    });
  }
  return clean;
}

/** Recorta los mensajes previos (no el último) para acotar el costo por petición. */
function truncatePrevious(history: ChatMessage[]): ChatMessage[] {
  return history.map((m, i) => {
    if (i === history.length - 1) return m;
    const max = m.role === "user" ? limits.maxInputChars : MAX_ASSISTANT_CHARS;
    const text = (m.parts[0] as { text: string }).text;
    return text.length > max ? { ...m, parts: [{ type: "text", text: `${text.slice(0, max)}…` }] } : m;
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Respuestas
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Aviso fijo con el MISMO protocolo de streaming que una respuesta normal:
 * la UI lo muestra como un mensaje más del chat, sin banners de error.
 */
function notice(text: string, headers?: HeadersInit) {
  return createUIMessageStreamResponse({
    headers,
    stream: createUIMessageStream<ChatMessage>({
      execute: ({ writer }) => {
        writer.write({ type: "start", messageMetadata: { sources: [], notice: true } });
        writer.write({ type: "text-start", id: "notice" });
        writer.write({ type: "text-delta", id: "notice", delta: text });
        writer.write({ type: "text-end", id: "notice" });
        writer.write({ type: "finish" });
      },
    }),
  });
}

/** Solo para peticiones que la UI nunca genera (clientes manipulados o rotos). */
function badRequest() {
  return new Response("Bad request", { status: 400 });
}

// ─────────────────────────────────────────────────────────────────────────────

export async function POST(req: Request) {
  // 1. Rate limit por IP (protege el saldo de la API)
  const limit = checkRateLimit(getClientIp(req.headers));

  // 2. Lectura y saneamiento de la entrada
  const rawBody = await req.text().catch(() => "");
  if (!rawBody || rawBody.length > MAX_BODY_CHARS) return badRequest();

  let history: ChatMessage[];
  try {
    history = sanitizeHistory((JSON.parse(rawBody) as { messages?: unknown }).messages);
  } catch {
    return badRequest();
  }

  const last = history.at(-1);
  if (!last || last.role !== "user") return badRequest();
  const lastUserText = (last.parts[0] as { text: string }).text;
  const t = NOTICES[detectLanguage(lastUserText)];

  if (!limit.allowed) {
    const minutes = Math.max(1, Math.ceil(limit.retryAfterMs / 60000));
    return notice(t.rateLimited(minutes), { "retry-after": String(Math.ceil(limit.retryAfterMs / 1000)) });
  }

  // 3. Límite de caracteres (evita que peguen textos gigantes y gasten saldo)
  if (lastUserText.length > limits.maxInputChars) return notice(t.tooLong(limits.maxInputChars));

  if (!process.env.OPENAI_API_KEY) {
    console.error("[chat] falta OPENAI_API_KEY");
    return notice(t.unavailable);
  }

  history = truncatePrevious(history.slice(-limits.maxHistoryMessages));
  const userTexts = history.filter((m) => m.role === "user").map((m) => (m.parts[0] as { text: string }).text);

  // 4. Moderación + retrieval en paralelo. Se embeben las últimas preguntas del
  //    usuario juntas para que los seguimientos ("¿y qué stack usaste ahí?")
  //    conserven el tema.
  const searchQuery = userTexts.slice(-rag.queryHistoryTurns).join("\n");
  const [verdict, retrieval] = await Promise.all([
    moderate(lastUserText),
    retrieveRelevantChunks(searchQuery).catch((err: unknown) => err as Error),
  ]);

  // Mensajes sensibles o inapropiados: aviso fijo, sin llamar al LLM.
  if (verdict.kind !== "ok") {
    console.warn("[moderation] bloqueado:", verdict.kind, verdict.categories);
    const text = verdict.kind === "self-harm" ? t.selfHarm : verdict.kind === "threat" ? t.threat : t.inappropriate;
    return notice(text);
  }

  if (retrieval instanceof Error) {
    console.error("[rag]", retrieval);
    return notice(t.unavailable);
  }

  const chunks = retrieval;
  const sources: SourceRef[] = chunks.map((c) => ({ section: c.section, entry: c.entry, score: c.score }));

  // 5. Generación con streaming
  const result = streamText({
    model: openai(models.chat),
    instructions: buildSystemPrompt(chunks),
    messages: await convertToModelMessages(history),
    maxOutputTokens: limits.maxOutputTokens,
  });

  return createUIMessageStreamResponse({
    headers: { "x-ratelimit-remaining": String(limit.remaining) },
    stream: toUIMessageStream<ToolSet, ChatMessage>({
      stream: result.stream,
      sendReasoning: false,
      messageMetadata: ({ part }) => (part.type === "start" ? { sources } : undefined),
      onError: (error) => {
        console.error("[chat]", error);
        return t.unavailable;
      },
    }),
  });
}
