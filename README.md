# FreeHand

FreeHand is a full-stack assistant starter based on the provided master prompt. This initial increment implements a responsive chat shell, a provider-compatible streaming API, and a PostgreSQL/Prisma schema foundation.

## What works in this increment

- React 18, TypeScript, Vite, Tailwind CSS, Zustand, and TanStack Query.
- Fastify API with Zod request validation, health check, and server-sent chat events.
- OpenAI-compatible streaming endpoint configuration, including local Ollama.
- PostgreSQL + pgvector and Redis local services via Docker Compose.
- Dark/light theme toggle, new chat, basic chat search, stop generation, and stream error display.

Chat history is currently held in browser memory and is not durable. Authentication, database-backed sessions, uploads, rate limits, additional model-provider adapters, and the other feature groups in the source prompt are not implemented yet. Do not deploy this starter as a production service.

## Requirements

- Node.js 20.19 or newer
- npm
- Docker Desktop (optional; required only when running PostgreSQL/Redis)
- A running OpenAI-compatible model endpoint, such as Ollama, or another configured endpoint

## Run locally

1. Copy `.env.example` to `.env` and adjust the model settings if needed.
2. For local inference, start Ollama and pull a model, for example `ollama pull llama3.1`.
3. From this folder, install dependencies and start both apps:

   ```powershell
   npm install
   npm run dev
   ```

4. Open <http://localhost:5173>. The API health check is at <http://localhost:3001/api/health>.

To start the local data services, run `docker compose up -d`. The current chat route does not require those services; database persistence is a next implementation step.

After the database is running and `.env` has a valid `DATABASE_URL`, generate the Prisma client and create the initial schema:

```powershell
npm run db:generate --workspace @freehand/api
npm run db:migrate --workspace @freehand/api
```

To use another OpenAI-compatible endpoint, set `LLM_BASE_URL`, `LLM_MODEL`, and (if required) `LLM_API_KEY` in `.env`. Never commit `.env` or put provider credentials in frontend variables.

## Quality checks

```powershell
npm run typecheck
npm run build
npm test
```

## Planned implementation order

The source master prompt is a broad product specification, not a single small feature. Continue its recommended sequence: durable auth/chat persistence and provider adapters; history/search/settings; files and tools; memory and projects; then voice/research/agents, billing, operations, and deployment hardening. Keep each increment independently testable and deployable.
