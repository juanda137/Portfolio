# JDB-OS · Portfolio + agente de CV

> ## 🚀 El portafolio ahora vive en Vercel
> **👉 [portfolio-juan-david-benavides.vercel.app](https://portfolio-juan-david-benavides.vercel.app/)**
>
> Si llegaste desde el enlace anterior (GitHub Pages), esta página es solo el README del repositorio: el sitio, con el agente de IA que responde preguntas sobre mi CV, está en el link de arriba.
>
> *The portfolio has moved to Vercel: **[portfolio-juan-david-benavides.vercel.app](https://portfolio-juan-david-benavides.vercel.app/)** — if you came from the old GitHub Pages link, you are looking at the repository README.*

Portafolio estático (HTML + Tailwind CDN + JS vanilla) con un **agente de IA que responde preguntas sobre mi perfil usando solo mi CV** (RAG). Se despliega en **Vercel**: el sitio se sirve como estático desde `public/` y el agente corre como función serverless en `api/chat.ts`.

```
public/            Sitio estático (lo único público)
  index.html       SPA: Overview · Project_Logs · Academy_Data · Chat_With_Me
  script/main.js   i18n, navegación entre vistas, terminal, animaciones
  script/chat.js   Cliente del chat (streaming SSE, Markdown seguro)
  cv/              PDFs del CV (descargables y fuente de la ingesta)
api/chat.ts        Función serverless: rate limit → moderación ∥ retrieval → LLM en streaming
lib/               Config, prompt, RAG, moderación, rate limit, avisos (guardrails)
data/              cv-embeddings.json (índice versionado en git)
scripts/           ingest-cv.ts · security-tests.mjs · dev-server.ts
```

## Desarrollo local

Requiere Node.js 20.12+.

```bash
npm install
cp .env.example .env.local     # PowerShell: Copy-Item .env.example .env.local
# pega tu OPENAI_API_KEY en .env.local
npm run dev                    # http://localhost:3000 (sitio + /api/chat)
```

`npm run dev` imita a Vercel sin necesitar cuenta. También sirve `npx vercel dev`.

## Actualizar el CV

1. Reemplaza los PDF en `public/cv/` (si cambian los nombres, actualiza `cvDownloads` en `lib/config.ts` y los enlaces de `public/index.html` / `script/main.js`).
2. `npm run ingest -- --dry-run` para revisar el chunking sin gastar tokens.
3. `npm run ingest` y haz commit de `data/cv-embeddings.json` junto con los PDF.

## Pruebas de seguridad

Con el servidor corriendo: `npm run test:security` (o un grupo: `npm run test:security -- jail`). Llaman a la API real (centavos).

## Despliegue en Vercel

1. Importa el repo en Vercel (**Framework Preset: Other**; `vercel.json` ya define `outputDirectory: public` y no hay build).
2. En **Settings → Environment Variables** agrega `OPENAI_API_KEY` (y opcionalmente `OPENAI_CHAT_MODEL`, `PORTFOLIO_URL`).
3. Deploy. La URL pública del portafolio que usa el agente se toma de `VERCEL_PROJECT_PRODUCTION_URL` automáticamente.

Nota: el rate limit es en memoria (por instancia serverless). Para un límite global, cambia `lib/rate-limit.ts` por Upstash Redis con la misma interfaz.
