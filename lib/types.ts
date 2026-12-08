import type { UIMessage } from "ai";

/** Fragmento del CV que se usó como contexto para una respuesta (se muestra en la UI). */
export interface SourceRef {
  section: string;
  entry: string | null;
  score: number;
}

export interface ChatMetadata {
  sources?: SourceRef[];
  /**
   * true cuando la respuesta es un aviso fijo del servidor (moderación, límite
   * de tamaño, rate limit...) y no una respuesta del modelo. El servidor usa
   * esta marca para sacar ese intercambio del historial en el siguiente turno.
   */
  notice?: boolean;
}

export type ChatMessage = UIMessage<ChatMetadata>;
