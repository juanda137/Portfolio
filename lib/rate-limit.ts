/**
 * Rate limiter en memoria por IP (ventana deslizante).
 *
 * Limitación conocida: en serverless (Vercel) cada instancia tiene su propia
 * memoria, así que el límite es "por instancia" y se reinicia en cold starts.
 * Para un portafolio es suficiente como freno de abuso; si necesitas un límite
 * global, cambia este módulo por Upstash Redis / Vercel KV con la misma interfaz.
 */
import { limits } from "./config.js";

const hits = new Map<string, number[]>();
let lastSweep = Date.now();

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  /** Milisegundos hasta que se libera el próximo cupo. */
  retryAfterMs: number;
}

export function checkRateLimit(
  key: string,
  max: number = limits.rateLimitMax,
  windowMs: number = limits.rateLimitWindowMs,
  now: number = Date.now(),
): RateLimitResult {
  // Limpieza periódica para que el Map no crezca sin control.
  if (now - lastSweep > windowMs) {
    for (const [k, ts] of hits) {
      if (ts.every((t) => now - t >= windowMs)) hits.delete(k);
    }
    lastSweep = now;
  }

  const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);

  if (recent.length >= max) {
    hits.set(key, recent);
    return { allowed: false, remaining: 0, retryAfterMs: windowMs - (now - recent[0]) };
  }

  recent.push(now);
  hits.set(key, recent);
  return { allowed: true, remaining: max - recent.length, retryAfterMs: 0 };
}

export function getClientIp(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  return headers.get("x-real-ip") ?? "unknown";
}
