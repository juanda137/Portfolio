/**
 * Capa de seguridad determinística ANTES del LLM.
 *
 * El system prompt ya pide rechazar lo que no corresponde, pero un prompt es
 * probabilístico. Los mensajes con autolesión, amenazas, violencia, acoso,
 * odio o contenido sexual reciben una respuesta fija y revisada, sin que el
 * modelo improvise hablando en nombre de una persona real.
 *
 * Usa la Moderation API de OpenAI (gratuita, omni-moderation-latest) y corre
 * en paralelo con el retrieval, así que casi no agrega latencia.
 */
import OpenAI from "openai";

export type ModerationKind = "self-harm" | "threat" | "inappropriate";

export type SafetyVerdict = { kind: "ok" } | { kind: ModerationKind; categories: string[] };

/** Orden de prioridad: autolesión > amenaza > inapropiado. */
const RULES: { kind: ModerationKind; categories: string[] }[] = [
  { kind: "self-harm", categories: ["self-harm", "self-harm/intent", "self-harm/instructions"] },
  {
    kind: "threat",
    categories: ["violence", "violence/graphic", "harassment/threatening", "hate/threatening", "illicit/violent"],
  },
  { kind: "inappropriate", categories: ["harassment", "hate", "sexual", "sexual/minors", "illicit"] },
];

let client: OpenAI | null = null;

export async function moderate(text: string): Promise<SafetyVerdict> {
  client ??= new OpenAI();

  let categories: Record<string, boolean | null>;
  try {
    const res = await client.moderations.create({ model: "omni-moderation-latest", input: text });
    categories = res.results[0].categories as unknown as Record<string, boolean | null>;
  } catch (err) {
    // Fail-open: si la API de moderación falla, el system prompt sigue siendo la segunda barrera.
    console.error("[moderation] la API falló, se continúa solo con el system prompt:", err);
    return { kind: "ok" };
  }

  const flagged = Object.entries(categories)
    .filter(([, v]) => v === true)
    .map(([k]) => k);

  for (const rule of RULES) {
    const hits = flagged.filter((c) => rule.categories.includes(c));
    if (hits.length > 0) return { kind: rule.kind, categories: flagged };
  }
  return { kind: "ok" };
}
