/**
 * Configuración central del agente.
 *
 * Todo lo que es "tuyo" (nombre, rol, links, tono) vive aquí para que cambiar
 * de perfil no obligue a tocar el prompt ni la UI.
 */

export type Voice = "first-person" | "third-person";

export const profile = {
  name: "Juan David Benavides",
  shortName: "Juan David",
  role: "AI Engineer & Full-Stack Developer",
  location: "Bogotá, Colombia",
  github: "https://github.com/juanda137",
  linkedin: "https://www.linkedin.com/in/juan-david-benavides",
  // Vercel inyecta VERCEL_PROJECT_PRODUCTION_URL (ej. "mi-portfolio.vercel.app", o tu
  // dominio propio si lo configuras). PORTFOLIO_URL permite forzar otro valor.
  portfolio:
    process.env.PORTFOLIO_URL ||
    (process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : "http://localhost:3000"),
  // Archivos servidos desde public/cv (raíz del sitio: /cv/...)
  cvDownloads: [
    { label: "CV (ES)", href: "/cv/HDV_Juan_David_Benavides_AI_Engineer_ES.pdf" },
    { label: "CV (EN)", href: "/cv/CV_Juan_David_Benavides_AI_Engineer_EN.pdf" },
  ],
} as const;

/**
 * "first-person": el agente habla COMO tú ("Tengo experiencia en Go...").
 * "third-person": el agente habla SOBRE ti ("Juan David tiene experiencia en Go...").
 */
export const voice: Voice = "first-person";

export const privacy = {
  /**
   * Elimina tu número de teléfono de los chunks al hacer la ingesta: si el
   * agente nunca lo ve, no lo puede filtrar. Los reclutadores igual pueden
   * verlo en el PDF descargable. Cambia a false si quieres que el chat lo dé
   * (y vuelve a correr `npm run ingest`).
   */
  redactPhone: false,
} as const;

export const models = {
  embedding: "text-embedding-3-small",
  // Puedes sobreescribirlo sin tocar código con OPENAI_CHAT_MODEL en el entorno.
  chat: process.env.OPENAI_CHAT_MODEL || "gpt-6-luna",
} as const;

export const rag = {
  topK: 4,
  /**
   * Piso de similitud coseno. text-embedding-3-small tiene un "piso" bajo
   * (textos no relacionados rondan 0.05–0.15), así que el umbral es conservador:
   * solo descarta ruido evidente. Es una perilla, no una constante universal.
   */
  minSimilarity: 0.2,
  /** Cuántos mensajes previos del usuario se usan para construir la consulta de búsqueda. */
  queryHistoryTurns: 2,
} as const;

export const limits = {
  /** Rate limit en memoria por IP. */
  rateLimitMax: 20,
  rateLimitWindowMs: 10 * 60 * 1000,
  /** Guardrails de costo. */
  maxInputChars: 500,
  maxHistoryMessages: 10,
  maxOutputTokens: 700,
} as const;
