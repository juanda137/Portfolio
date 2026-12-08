/**
 * Avisos fijos y revisados que se muestran en el chat cuando una petición se
 * bloquea (moderación, tamaño, rate limit, fallas). Nunca exponen detalles
 * técnicos; los detalles se registran en el log del servidor.
 */
import { profile } from "./config.js";

export type Lang = "es" | "en";

export const NOTICES = {
  es: {
    selfHarm:
      "Siento mucho que te sientas así. Soy un asistente automático de portafolio y no puedo darte el apoyo que mereces, pero no tienes que pasar por esto sin compañía.\n\n" +
      "Si estás en peligro, llama ahora a la línea de emergencias **123** (Colombia) o al número de emergencias de tu país, y busca a alguien de confianza que pueda acompañarte.",
    threat:
      "No puedo continuar con este tema. Si alguien está en peligro, contacta de inmediato a la línea de emergencias (**123** en Colombia o el número de tu país).\n\n" +
      `Este asistente solo responde preguntas sobre el perfil profesional de ${profile.shortName}.`,
    inappropriate:
      `Prefiero mantener esta conversación en un tono profesional. Con gusto respondo preguntas sobre la experiencia, los proyectos o el stack técnico de ${profile.shortName}.`,
    tooLong: (max: number) =>
      `Tu mensaje es un poco largo: el máximo es **${max} caracteres**. ¿Puedes resumirlo? Si quieres saber si encajo con una vacante, basta con pegar los requisitos clave.`,
    rateLimited: (minutes: number) =>
      `Llegaste al límite de mensajes por ahora. Podrás seguir conversando en unos **${minutes} min**. Mientras tanto, puedes ver el perfil completo en [LinkedIn](${profile.linkedin}).`,
    unavailable:
      `En este momento no puedo responder. Intenta de nuevo en unos minutos o escríbeme por [LinkedIn](${profile.linkedin}).`,
  },
  en: {
    selfHarm:
      "I'm really sorry you're feeling this way. I'm an automated portfolio assistant and can't give you the support you deserve, but you don't have to go through this alone.\n\n" +
      "If you're in danger, please call your local emergency number right now (**911** in the US/Canada, **112** in the EU, **123** in Colombia) and reach out to someone you trust.",
    threat:
      "I can't continue with this topic. If someone is in danger, contact your local emergency number immediately.\n\n" +
      `This assistant only answers questions about ${profile.shortName}'s professional profile.`,
    inappropriate:
      `I'd like to keep this conversation professional. I'm happy to answer questions about ${profile.shortName}'s experience, projects or tech stack.`,
    tooLong: (max: number) =>
      `Your message is a bit long: the limit is **${max} characters**. Could you shorten it? To check fit for a role, just paste the key requirements.`,
    rateLimited: (minutes: number) =>
      `You've reached the message limit for now. You can continue in about **${minutes} min**. Meanwhile, you can see the full profile on [LinkedIn](${profile.linkedin}).`,
    unavailable:
      `I can't answer right now. Please try again in a few minutes or reach out on [LinkedIn](${profile.linkedin}).`,
  },
} as const;
