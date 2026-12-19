# FreeHand

FreeHand is a Vite/React assistant with a Fastify API, PostgreSQL persistence, user sessions, workspaces, saved conversations, and an admin console. It supports browser speech input, local screen preview, streamed OpenAI-compatible chat, and a confirmation step for prompts that appear to request sensitive actions.

## Requirements

- Node.js 20.19 or newer and npm
- PostgreSQL
- An OpenAI-compatible model endpoint for AI chat
- SMTP credentials for password-reset email

## Local setup

1. Copy `.env.example` to `.env` and set `DATABASE_URL` to your PostgreSQL connection string.
2. Set `LLM_BASE_URL`, `LLM_MODEL`, and optionally `LLM_API_KEY` for your model provider. The API key must remain server-side.
3. Install dependencies and apply the database migration:

   ```powershell
   npm install
   npm run db:deploy --workspace @freehand/api
   ```

4. Create the initial Super Admin using a trusted local environment:

   ```powershell
   npm run admin:provision --workspace @freehand/api
   ```

   Set `SUPER_ADMIN_EMAIL` and `SUPER_ADMIN_PASSWORD` in the local environment first. The provisioning command is CLI-only and refuses to create another Super Admin.

5. Start the API and web app:

   ```powershell
   npm run dev
   ```

   Open <http://localhost:5173>. Local Vite requests to `/api/*` are proxied to the API on port 3001.

The app supports account registration and creates a personal workspace for each new user. Set `ALLOW_SIGNUP=false` to disable new registrations. Configure `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM`, and `APP_BASE_URL` to enable password reset. The browser screen preview remains in the tab and is not uploaded; browser speech recognition may use browser-managed speech services.

## Deploy with Vercel

1. Import the GitHub repository into Vercel and keep the project root at the repository root.
2. Keep the build/install settings in `vercel.json`. A single Node.js function routes `/api/*` requests to the Fastify backend; Vite serves the frontend.
3. Add these server-side environment variables in Vercel:
   - `DATABASE_URL`: hosted PostgreSQL connection string.
   - `LLM_BASE_URL` and `LLM_MODEL`: a publicly reachable OpenAI-compatible provider and model.
   - `LLM_API_KEY`: if required by the provider.
   - SMTP variables and `APP_BASE_URL`: required for password-reset email.
   - `WEB_ORIGIN`: the deployed web origin if it differs from the API host.
   - `ALLOW_SIGNUP`: set to `false` if public registration is not wanted.
4. Before using the deployment, apply migrations using the production `DATABASE_URL` from a trusted environment:

   ```powershell
   npm run db:deploy --workspace @freehand/api
   ```

5. Provision the first Super Admin once from a trusted environment with the production database connection and temporary `SUPER_ADMIN_EMAIL` / `SUPER_ADMIN_PASSWORD` values:

   ```powershell
   npm run admin:provision --workspace @freehand/api
   ```

   Do not add the bootstrap password to frontend variables or source control. Remove temporary bootstrap credentials from deployment settings after provisioning.
6. Deploy, then verify `/api/health` (liveness), `/api/ready` (database readiness), sign-in, and a real chat request. The health endpoint reports whether a model is configured; it does not prove that the provider credentials or model are working.

Vercel environment variables and database migrations must be configured/applied before database-backed routes can work. A working chat additionally requires valid provider settings; password recovery requires working SMTP.

## Validation

```powershell
npm run typecheck
npm test
npm run build
```
