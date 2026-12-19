import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import nodemailer from "nodemailer";
import { once } from "node:events";
import dotenv from "dotenv";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { getDatabase } from "./database.js";
import { createOpaqueToken, hashPassword, hashToken, verifyPassword } from "./security.js";

dotenv.config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)) });

type UserRole = "SUPER_ADMIN" | "ADMIN" | "USER";
type RequestUser = { id: string; email: string; role: UserRole; isActive: boolean };
declare module "fastify" {
  interface FastifyRequest {
    authUser: RequestUser | null;
  }
}

const SESSION_COOKIE = "freehand_session";
const SESSION_DAYS = 30;
const emailSchema = z.string().trim().email().max(254).transform((email) => email.toLowerCase());
const passwordSchema = z.string().min(12).max(128);
const workspaceNameSchema = z.string().trim().min(1).max(80);
const config = {
  webOrigin: process.env.WEB_ORIGIN || "http://localhost:5173",
  allowSignup: process.env.ALLOW_SIGNUP !== "false",
  modelUrl: process.env.LLM_BASE_URL,
  model: process.env.LLM_MODEL || "llama3.1",
  modelApiKey: process.env.LLM_API_KEY
};

function publicUser(user: RequestUser) {
  return { id: user.id, email: user.email, role: user.role, isActive: user.isActive };
}

function getSessionToken(request: FastifyRequest): string | undefined {
  const cookies = request.headers.cookie?.split(";") ?? [];
  const sessionCookie = cookies.find((cookie) => cookie.trim().startsWith(`${SESSION_COOKIE}=`));
  return sessionCookie?.trim().slice(SESSION_COOKIE.length + 1);
}

function setSessionCookie(reply: FastifyReply, token: string, request: FastifyRequest): void {
  const secure = process.env.NODE_ENV === "production" || request.headers["x-forwarded-proto"] === "https";
  reply.header(
    "set-cookie",
    `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}${secure ? "; Secure" : ""}`
  );
}

function clearSessionCookie(reply: FastifyReply, request: FastifyRequest): void {
  const secure = process.env.NODE_ENV === "production" || request.headers["x-forwarded-proto"] === "https";
  reply.header("set-cookie", `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure ? "; Secure" : ""}`);
}

async function authenticate(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const token = getSessionToken(request);
  if (!token) {
    await reply.code(401).send({ error: { code: "UNAUTHENTICATED", message: "Sign in to continue." } });
    return;
  }
  const db = getDatabase();
  const session = await db.session.findUnique({
    where: { refreshTokenHash: hashToken(token) },
    include: { user: true }
  });
  if (!session || session.revokedAt || session.expiresAt <= new Date()
    || !session.user.isActive || session.user.deletedAt) {
    await reply.code(401).send({ error: { code: "SESSION_EXPIRED", message: "Your session has expired. Sign in again." } });
    return;
  }
  request.authUser = {
    id: session.user.id,
    email: session.user.email,
    role: session.user.role,
    isActive: session.user.isActive
  };
}

async function requireAdmin(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  await authenticate(request, reply);
  if (reply.sent) return;
  if (request.authUser?.role !== "ADMIN" && request.authUser?.role !== "SUPER_ADMIN") {
    await reply.code(403).send({ error: { code: "FORBIDDEN", message: "Administrator access is required." } });
  }
}

async function requireSuperAdmin(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  await authenticate(request, reply);
  if (reply.sent) return;
  if (request.authUser?.role !== "SUPER_ADMIN") {
    await reply.code(403).send({ error: { code: "FORBIDDEN", message: "Super Admin access is required." } });
  }
}

function checkOrigin(request: FastifyRequest, reply: FastifyReply): void {
  const origin = request.headers.origin;
  if (!origin || ["GET", "HEAD", "OPTIONS"].includes(request.method)) return;
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    reply.code(403).send({ error: { code: "INVALID_ORIGIN", message: "This request origin is not allowed." } });
    return;
  }
  const forwardedHost = request.headers["x-forwarded-host"];
  const requestHost = Array.isArray(forwardedHost) ? forwardedHost[0] : forwardedHost || request.headers.host;
  if (originHost !== requestHost && origin !== config.webOrigin) {
    reply.code(403).send({ error: { code: "INVALID_ORIGIN", message: "This request origin is not allowed." } });
  }
}

function writeAudit(
  actorUserId: string | null,
  action: string,
  targetUserId?: string,
  metadata?: Record<string, string | number | boolean | null>,
  ipAddress?: string
) {
  return getDatabase().auditLog.create({
    data: {
      actorUserId,
      targetUserId,
      action,
      metadata,
      ipAddress
    }
  });
}

async function issueSession(userId: string): Promise<string> {
  const token = createOpaqueToken();
  await getDatabase().session.create({
    data: {
      userId,
      refreshTokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + SESSION_DAYS * 86400_000)
    }
  });
  return token;
}

export function createApp() {
  const app = Fastify({ logger: true, trustProxy: true, bodyLimit: 1024 * 1024 });
  app.decorateRequest("authUser", null);
  app.register(cors, { origin: config.webOrigin, credentials: true, methods: ["GET", "POST", "PATCH", "DELETE"] });
  app.register(rateLimit, { global: false });
  app.addHook("onRequest", async (request, reply) => checkOrigin(request, reply));

  app.get("/api/health", async (_request, reply) => {
    let database = "not_configured";
    try {
      if (process.env.DATABASE_URL) {
        await getDatabase().$queryRaw`SELECT 1`;
        database = "ok";
      }
    } catch (error) {
      app.log.error({ err: error }, "Health check could not reach PostgreSQL");
      database = "unavailable";
    }
    return reply.send({
      status: "ok",
      database,
      modelConfigured: Boolean(config.modelUrl),
      model: config.model
    });
  });
  app.get("/api/ready", async (_request, reply) => {
    try {
      if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not configured.");
      await getDatabase().$queryRaw`SELECT 1`;
      return { status: "ready" };
    } catch (error) {
      app.log.error({ err: error }, "Readiness check could not reach PostgreSQL");
      return reply.code(503).send({ status: "not_ready", database: "unavailable" });
    }
  });

  app.post("/api/auth/register", {
    config: { rateLimit: { max: 5, timeWindow: "1 hour" } }
  }, async (request, reply) => {
    if (!config.allowSignup) {
      return reply.code(403).send({ error: { code: "SIGNUP_DISABLED", message: "New registrations are currently disabled." } });
    }
    const parsed = z.object({ email: emailSchema, password: passwordSchema }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: { code: "INVALID_REGISTRATION", message: "Enter a valid email and a password of at least 12 characters." } });

    const passwordHash = await hashPassword(parsed.data.password);
    try {
      const result = await getDatabase().$transaction(async (tx) => {
        const user = await tx.user.create({ data: { email: parsed.data.email, passwordHash } });
        const workspace = await tx.workspace.create({
          data: {
            name: "Personal",
            ownerId: user.id,
            members: { create: { userId: user.id, role: "OWNER" } }
          }
        });
        await tx.auditLog.create({
          data: { actorUserId: user.id, targetUserId: user.id, action: "user.registered", ipAddress: request.ip }
        });
        return { user, workspace };
      });
      const token = await issueSession(result.user.id);
      setSessionCookie(reply, token, request);
      return reply.code(201).send({
        user: { id: result.user.id, email: result.user.email, role: result.user.role, isActive: result.user.isActive },
        workspaces: [result.workspace]
      });
    } catch (error) {
      if (isUniqueConstraint(error)) {
        return reply.code(409).send({ error: { code: "EMAIL_IN_USE", message: "An account with this email already exists." } });
      }
      throw error;
    }
  });

  app.post("/api/auth/login", {
    config: { rateLimit: { max: 8, timeWindow: "15 minutes" } }
  }, async (request, reply) => {
    const parsed = z.object({ email: emailSchema, password: z.string().min(1).max(128) }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: { code: "INVALID_CREDENTIALS", message: "Enter a valid email and password." } });
    const db = getDatabase();
    const user = await db.user.findUnique({ where: { email: parsed.data.email } });
    const valid = user && !user.deletedAt && await verifyPassword(parsed.data.password, user.passwordHash);
    if (!valid || !user.isActive) {
      return reply.code(401).send({ error: { code: "INVALID_CREDENTIALS", message: "Email or password is incorrect." } });
    }
    const token = await issueSession(user.id);
    await writeAudit(user.id, "user.login", user.id, undefined, request.ip);
    setSessionCookie(reply, token, request);
    return { user: { id: user.id, email: user.email, role: user.role, isActive: user.isActive } };
  });

  app.post("/api/auth/logout", { preHandler: authenticate }, async (request, reply) => {
    const token = getSessionToken(request);
    if (token) {
      await getDatabase().session.updateMany({
        where: { refreshTokenHash: hashToken(token), userId: request.authUser!.id, revokedAt: null },
        data: { revokedAt: new Date() }
      });
      await writeAudit(request.authUser!.id, "user.logout", request.authUser!.id, undefined, request.ip);
    }
    clearSessionCookie(reply, request);
    return { ok: true };
  });

  app.get("/api/auth/me", { preHandler: authenticate }, async (request) => ({ user: request.authUser }));
  app.get("/api/auth/sessions", { preHandler: authenticate }, async (request) => {
    const currentToken = getSessionToken(request);
    const sessions = await getDatabase().session.findMany({
      where: { userId: request.authUser!.id, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: "desc" },
      select: { id: true, createdAt: true, expiresAt: true, refreshTokenHash: true }
    });
    return {
      sessions: sessions.map(({ refreshTokenHash, ...session }) => ({
        ...session,
        current: refreshTokenHash === hashToken(currentToken || "")
      }))
    };
  });
  app.delete<{ Params: { sessionId: string } }>("/api/auth/sessions/:sessionId", { preHandler: authenticate }, async (request, reply) => {
    const result = await getDatabase().session.updateMany({
      where: { id: request.params.sessionId, userId: request.authUser!.id, revokedAt: null },
      data: { revokedAt: new Date() }
    });
    if (!result.count) return reply.code(404).send({ error: { code: "SESSION_NOT_FOUND", message: "Session not found." } });
    return { ok: true };
  });

  app.post("/api/auth/password-reset", {
    config: { rateLimit: { max: 4, timeWindow: "1 hour" } }
  }, async (request, reply) => {
    const parsed = z.object({ email: emailSchema }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: { code: "INVALID_EMAIL", message: "Enter a valid email address." } });
    const smtp = smtpConfig();
    if (!smtp) return reply.code(503).send({ error: { code: "EMAIL_NOT_CONFIGURED", message: "Password recovery email is not configured. Set SMTP_HOST, SMTP_USER, SMTP_PASSWORD, and MAIL_FROM." } });
    const user = await getDatabase().user.findUnique({
      where: { email: parsed.data.email },
      select: { id: true, email: true, isActive: true, deletedAt: true }
    });
    if (!user || !user.isActive || user.deletedAt) return { message: "If the account exists, a reset link has been sent." };

    const token = createOpaqueToken();
    await getDatabase().$transaction([
      getDatabase().passwordResetToken.updateMany({
        where: { userId: user.id, usedAt: null },
        data: { usedAt: new Date() }
      }),
      getDatabase().passwordResetToken.create({
        data: {
          userId: user.id,
          tokenHash: hashToken(token),
          expiresAt: new Date(Date.now() + 30 * 60_000)
        }
      })
    ]);
    const baseUrl = process.env.APP_BASE_URL || config.webOrigin;
    const resetUrl = new URL("/reset-password", baseUrl);
    resetUrl.searchParams.set("token", token);
    try {
      await nodemailer.createTransport(smtp).sendMail({
        from: process.env.MAIL_FROM,
        to: user.email,
        subject: "Reset your FreeHand password",
        text: `Use this one-time link within 30 minutes to reset your password: ${resetUrl.toString()}`
      });
    } catch (error) {
      app.log.error({ err: error }, "Password reset email delivery failed");
      await getDatabase().passwordResetToken.updateMany({
        where: { tokenHash: hashToken(token), usedAt: null },
        data: { usedAt: new Date() }
      });
      return reply.code(503).send({ error: { code: "EMAIL_DELIVERY_FAILED", message: "Could not send the reset email. Try again later." } });
    }
    await writeAudit(user.id, "password.reset_requested", user.id, undefined, request.ip);
    return { message: "If the account exists, a reset link has been sent." };
  });

  app.post("/api/auth/password-reset/confirm", {
    config: { rateLimit: { max: 5, timeWindow: "15 minutes" } }
  }, async (request, reply) => {
    const parsed = z.object({ token: z.string().min(32).max(128), password: passwordSchema }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: { code: "INVALID_RESET", message: "The reset token or new password is invalid." } });
    const db = getDatabase();
    const tokenHash = hashToken(parsed.data.token);
    const reset = await db.passwordResetToken.findUnique({ where: { tokenHash }, include: { user: true } });
    if (!reset || reset.usedAt || reset.expiresAt <= new Date() || !reset.user.isActive || reset.user.deletedAt) {
      return reply.code(400).send({ error: { code: "RESET_EXPIRED", message: "This password reset link is invalid or has expired." } });
    }
    const resetCompleted = await db.$transaction(async (tx) => {
      const claimed = await tx.passwordResetToken.updateMany({
        where: { id: reset.id, usedAt: null, expiresAt: { gt: new Date() } },
        data: { usedAt: new Date() }
      });
      if (!claimed.count) return false;
      const updated = await tx.user.updateMany({
        where: { id: reset.userId, isActive: true, deletedAt: null },
        data: { passwordHash: await hashPassword(parsed.data.password) }
      });
      if (!updated.count) return false;
      await tx.session.updateMany({ where: { userId: reset.userId, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.auditLog.create({ data: { targetUserId: reset.userId, action: "password.reset_completed", ipAddress: request.ip } });
      return true;
    });
    if (!resetCompleted) return reply.code(400).send({ error: { code: "RESET_EXPIRED", message: "This password reset link is invalid or has expired." } });
    clearSessionCookie(reply, request);
    return { ok: true };
  });

  app.get("/api/workspaces", { preHandler: authenticate }, async (request) => {
    const memberships = await getDatabase().workspaceMember.findMany({
      where: { userId: request.authUser!.id },
      include: { workspace: true },
      orderBy: { workspace: { updatedAt: "desc" } }
    });
    return { workspaces: memberships.map(({ workspace, role }) => ({ ...workspace, role })) };
  });
  app.post("/api/workspaces", { preHandler: authenticate }, async (request, reply) => {
    const parsed = z.object({ name: workspaceNameSchema }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: { code: "INVALID_WORKSPACE", message: "Workspace name must be 1–80 characters." } });
    const workspace = await getDatabase().workspace.create({
      data: {
        name: parsed.data.name,
        ownerId: request.authUser!.id,
        members: { create: { userId: request.authUser!.id, role: "OWNER" } }
      }
    });
    return reply.code(201).send({ workspace });
  });
  app.patch<{ Params: { workspaceId: string } }>("/api/workspaces/:workspaceId", { preHandler: authenticate }, async (request, reply) => {
    const parsed = z.object({ name: workspaceNameSchema }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: { code: "INVALID_WORKSPACE", message: "Workspace name must be 1–80 characters." } });
    const membership = await getDatabase().workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: request.params.workspaceId, userId: request.authUser!.id } }
    });
    if (!membership || membership.role !== "OWNER") return reply.code(404).send({ error: { code: "WORKSPACE_NOT_FOUND", message: "Workspace not found." } });
    const workspace = await getDatabase().workspace.update({
      where: { id: request.params.workspaceId },
      data: { name: parsed.data.name }
    });
    return { workspace };
  });
  app.delete<{ Params: { workspaceId: string } }>("/api/workspaces/:workspaceId", { preHandler: authenticate }, async (request, reply) => {
    const db = getDatabase();
    const membership = await db.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: request.params.workspaceId, userId: request.authUser!.id } }
    });
    if (!membership || membership.role !== "OWNER") return reply.code(404).send({ error: { code: "WORKSPACE_NOT_FOUND", message: "Workspace not found." } });
    const count = await db.workspaceMember.count({ where: { userId: request.authUser!.id } });
    if (count <= 1) return reply.code(409).send({ error: { code: "LAST_WORKSPACE", message: "Create another workspace before deleting your last one." } });
    await db.workspace.delete({ where: { id: request.params.workspaceId } });
    return { ok: true };
  });

  app.get("/api/conversations", { preHandler: authenticate }, async (request, reply) => {
    const workspaceId = z.string().min(1).safeParse((request.query as { workspaceId?: unknown }).workspaceId);
    if (!workspaceId.success) return reply.code(400).send({ error: { code: "WORKSPACE_REQUIRED", message: "Choose a workspace." } });
    const member = await getDatabase().workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: workspaceId.data, userId: request.authUser!.id } }
    });
    if (!member) return reply.code(404).send({ error: { code: "WORKSPACE_NOT_FOUND", message: "Workspace not found." } });
    const conversations = await getDatabase().conversation.findMany({
      where: { workspaceId: workspaceId.data, deletedAt: null },
      orderBy: { updatedAt: "desc" },
      select: { id: true, title: true, createdAt: true, updatedAt: true, model: true }
    });
    return { conversations };
  });
  app.post("/api/conversations", { preHandler: authenticate }, async (request, reply) => {
    const parsed = z.object({ workspaceId: z.string().min(1), title: workspaceNameSchema.optional() }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: { code: "INVALID_CONVERSATION", message: "Choose a workspace and enter a valid title." } });
    const member = await getDatabase().workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: parsed.data.workspaceId, userId: request.authUser!.id } }
    });
    if (!member) return reply.code(404).send({ error: { code: "WORKSPACE_NOT_FOUND", message: "Workspace not found." } });
    const conversation = await getDatabase().conversation.create({
      data: { userId: request.authUser!.id, workspaceId: parsed.data.workspaceId, title: parsed.data.title || "New chat" }
    });
    return reply.code(201).send({ conversation });
  });
  app.get<{ Params: { conversationId: string } }>("/api/conversations/:conversationId", { preHandler: authenticate }, async (request, reply) => {
    const conversation = await getDatabase().conversation.findFirst({
      where: {
        id: request.params.conversationId,
        deletedAt: null,
        workspace: { members: { some: { userId: request.authUser!.id } } }
      },
      include: { messages: { orderBy: { createdAt: "asc" } } }
    });
    if (!conversation) return reply.code(404).send({ error: { code: "CONVERSATION_NOT_FOUND", message: "Conversation not found." } });
    return { conversation };
  });
  app.patch<{ Params: { conversationId: string } }>("/api/conversations/:conversationId", { preHandler: authenticate }, async (request, reply) => {
    const parsed = z.object({ title: workspaceNameSchema }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: { code: "INVALID_TITLE", message: "Chat title must be 1–80 characters." } });
    const db = getDatabase();
    const result = await db.conversation.updateMany({
      where: {
        id: request.params.conversationId,
        deletedAt: null,
        workspace: { members: { some: { userId: request.authUser!.id } } }
      },
      data: { title: parsed.data.title }
    });
    if (!result.count) return reply.code(404).send({ error: { code: "CONVERSATION_NOT_FOUND", message: "Conversation not found." } });
    return { ok: true };
  });
  app.delete<{ Params: { conversationId: string } }>("/api/conversations/:conversationId", { preHandler: authenticate }, async (request, reply) => {
    const db = getDatabase();
    const result = await db.conversation.updateMany({
      where: {
        id: request.params.conversationId,
        deletedAt: null,
        workspace: { members: { some: { userId: request.authUser!.id } } }
      },
      data: { deletedAt: new Date() }
    });
    if (!result.count) return reply.code(404).send({ error: { code: "CONVERSATION_NOT_FOUND", message: "Conversation not found." } });
    return { ok: true };
  });

  app.post("/api/chat", {
    preHandler: authenticate,
    config: { rateLimit: { max: 20, timeWindow: "1 minute" } }
  }, async (request, reply) => {
    const parsed = z.object({
      conversationId: z.string().min(1),
      content: z.string().trim().min(1).max(20_000)
    }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: { code: "INVALID_CHAT_REQUEST", message: "Choose a chat and enter a message of up to 20,000 characters." } });
    if (!config.modelUrl) return reply.code(503).send({ error: { code: "MODEL_NOT_CONFIGURED", message: "Set LLM_BASE_URL and LLM_MODEL in the server environment." } });

    let endpoint: URL;
    try {
      endpoint = new URL(`${config.modelUrl.replace(/\/+$/, "")}/chat/completions`);
    } catch {
      return reply.code(503).send({ error: { code: "INVALID_MODEL_URL", message: "LLM_BASE_URL must be a valid OpenAI-compatible endpoint." } });
    }
    if (!["http:", "https:"].includes(endpoint.protocol)
      || process.env.NODE_ENV === "production" && (endpoint.protocol !== "https:" || ["localhost", "127.0.0.1", "::1", "[::1]"].includes(endpoint.hostname))) {
      return reply.code(503).send({ error: { code: "INVALID_MODEL_URL", message: "The production model endpoint must use HTTPS and be publicly reachable." } });
    }

    const db = getDatabase();
    const conversation = await db.conversation.findFirst({
      where: {
        id: parsed.data.conversationId,
        deletedAt: null,
        workspace: { members: { some: { userId: request.authUser!.id } } }
      }
    });
    if (!conversation) return reply.code(404).send({ error: { code: "CONVERSATION_NOT_FOUND", message: "Chat not found in your workspace." } });

    const priorMessages = await db.message.findMany({
      where: { conversationId: conversation.id },
      orderBy: { createdAt: "desc" },
      take: 99
    });
    const history = [...priorMessages].reverse().map(({ role, content }) => ({ role, content }));
    history.push({ role: "user" as const, content: parsed.data.content });

    const abortController = new AbortController();
    const abortOnDisconnect = () => {
      if (!reply.raw.writableEnded) abortController.abort();
    };
    reply.raw.on("close", abortOnDisconnect);
    let upstream: Response;
    try {
      upstream = await fetchModelWithRetry(endpoint, history, abortController.signal, request.log, request.headers["x-vercel-oidc-token"]);
    } catch (error) {
      reply.raw.off("close", abortOnDisconnect);
      if (abortController.signal.aborted) return reply;
      request.log.error({ err: error }, "Model provider connection failed");
      return reply.code(502).send({ error: { code: "MODEL_UNAVAILABLE", message: "Could not connect to the configured model endpoint." } });
    }

    if (!upstream.ok || !upstream.body) {
      reply.raw.off("close", abortOnDisconnect);
      const code = upstream.status === 401 || upstream.status === 403
        ? "MODEL_AUTH_FAILED"
        : upstream.status === 429
          ? "MODEL_RATE_LIMITED"
          : "MODEL_REQUEST_FAILED";
      const message = upstream.status === 401 || upstream.status === 403
        ? "The model provider rejected the configured API key."
        : upstream.status === 429
          ? "The model provider rate limit was reached. Try again shortly."
          : `The configured model endpoint returned HTTP ${upstream.status}.`;
      request.log.warn({ status: upstream.status }, "Model provider rejected chat request");
      return reply.code(502).send({ error: { code, message } });
    }

    const userMessage = await db.message.create({
      data: { conversationId: conversation.id, role: "user", content: parsed.data.content, status: "complete" }
    });
    const title = conversation.title === "New chat" ? parsed.data.content.slice(0, 80) : conversation.title;
    await db.conversation.update({ where: { id: conversation.id }, data: { title } });
    reply
      .code(200)
      .headers({
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-accel-buffering": "no"
      })
      .hijack();

    const writeEvent = async (event: string, data: unknown): Promise<void> => {
      if (!reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)) {
        await once(reply.raw, "drain");
      }
    };
    await writeEvent("message.start", { id: userMessage.id, model: config.model });
    const reader = upstream.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let output = "";
    let streamFailed = false;
    const handleLine = async (line: string): Promise<void> => {
      if (!line.startsWith("data:")) return;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return;
      try {
        const payload: unknown = JSON.parse(data);
        const content = readContentDelta(payload);
        if (content) {
          output += content;
          await writeEvent("message.delta", { content });
        }
      } catch (error) {
        request.log.warn({ err: error }, "Ignoring malformed model stream chunk");
      }
    };

    try {
      while (!abortController.signal.aborted) {
        const { done, value } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? "";
        for (const line of lines) await handleLine(line);
        if (done) {
          if (buffer) await handleLine(buffer);
          break;
        }
      }
      if (!abortController.signal.aborted) await writeEvent("message.end", { finishReason: "complete" });
    } catch (error) {
      streamFailed = true;
      if (!abortController.signal.aborted) {
        request.log.error({ err: error }, "Model response stream failed");
        await writeEvent("error", { code: "MODEL_STREAM_FAILED", message: "The model stream ended unexpectedly. Try again." });
      }
    } finally {
      reader.releaseLock();
      if (output) {
        await db.message.create({
          data: {
            conversationId: conversation.id,
            parentId: userMessage.id,
            role: "assistant",
            content: output,
            model: config.model,
            status: streamFailed || abortController.signal.aborted ? "incomplete" : "complete"
          }
        });
      }
      reply.raw.off("close", abortOnDisconnect);
      reply.raw.end();
    }
  });

  app.get("/api/admin/overview", { preHandler: requireAdmin }, async () => {
    const db = getDatabase();
    const [totalUsers, activeUsers, inactiveUsers, workspaceCount, conversationCount, recentUsers] = await Promise.all([
      db.user.count({ where: { deletedAt: null } }),
      db.user.count({ where: { deletedAt: null, isActive: true } }),
      db.user.count({ where: { OR: [{ isActive: false }, { deletedAt: { not: null } }] } }),
      db.workspace.count(),
      db.conversation.count({ where: { deletedAt: null } }),
      db.user.findMany({
        where: { deletedAt: null },
        orderBy: { createdAt: "desc" },
        take: 8,
        select: { id: true, email: true, role: true, isActive: true, createdAt: true, updatedAt: true }
      })
    ]);
    return { totalUsers, activeUsers, inactiveUsers, workspaceCount, conversationCount, recentUsers, model: config.model, modelConfigured: Boolean(config.modelUrl) };
  });
  app.get("/api/admin/users", { preHandler: requireAdmin }, async (request, reply) => {
    const query = request.query as { q?: string; page?: string };
    const page = Math.max(1, Math.min(1000, Number(query.page) || 1));
    const search = (query.q || "").trim().slice(0, 100);
    const users = await getDatabase().user.findMany({
      where: {
        deletedAt: null,
        ...(search ? { email: { contains: search, mode: "insensitive" } } : {})
      },
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * 50,
      take: 50,
      select: { id: true, email: true, role: true, isActive: true, createdAt: true, updatedAt: true }
    });
    const total = await getDatabase().user.count({
      where: { deletedAt: null, ...(search ? { email: { contains: search, mode: "insensitive" } } : {}) }
    });
    return reply.send({ users, total, page, pageSize: 50 });
  });
  app.patch<{ Params: { userId: string } }>("/api/admin/users/:userId", { preHandler: requireAdmin }, async (request, reply) => {
    const parsed = z.object({
      role: z.enum(["ADMIN", "USER"]).optional(),
      isActive: z.boolean().optional()
    }).refine((value) => value.role !== undefined || value.isActive !== undefined).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: { code: "INVALID_USER_UPDATE", message: "Provide a role or active status." } });
    const db = getDatabase();
    const result = await db.$transaction(async (tx) => {
      const target = await tx.user.findUnique({ where: { id: request.params.userId } });
      if (!target || target.deletedAt) return { kind: "not_found" as const };
      if (target.role !== "USER" && request.authUser!.role !== "SUPER_ADMIN") return { kind: "forbidden" as const };
      if (target.id === request.authUser!.id && parsed.data.isActive === false) return { kind: "self_deactivation" as const };
      if (parsed.data.role === "ADMIN" && request.authUser!.role !== "SUPER_ADMIN") return { kind: "forbidden" as const };
      const nextRole = parsed.data.role ?? target.role;
      const nextActive = parsed.data.isActive ?? target.isActive;
      if (target.role === "SUPER_ADMIN" && (nextRole !== "SUPER_ADMIN" || !nextActive)) {
        const count = await tx.user.count({ where: { role: "SUPER_ADMIN", isActive: true, deletedAt: null } });
        if (count <= 1) return { kind: "last_super_admin" as const };
      }
      const user = await tx.user.update({
        where: { id: target.id },
        data: { role: parsed.data.role, isActive: parsed.data.isActive }
      });
      if (parsed.data.isActive === false) {
        await tx.session.updateMany({ where: { userId: target.id, revokedAt: null }, data: { revokedAt: new Date() } });
      }
      await tx.auditLog.create({
        data: {
          actorUserId: request.authUser!.id,
          targetUserId: target.id,
          action: "admin.user_updated",
          metadata: { role: user.role, isActive: user.isActive },
          ipAddress: request.ip
        }
      });
      return { kind: "updated" as const, user };
    }, { isolationLevel: "Serializable" });
    if (result.kind === "not_found") return reply.code(404).send({ error: { code: "USER_NOT_FOUND", message: "User not found." } });
    if (result.kind === "forbidden") return reply.code(403).send({ error: { code: "FORBIDDEN", message: "Only a Super Admin can manage administrator accounts." } });
    if (result.kind === "self_deactivation") return reply.code(409).send({ error: { code: "SELF_DEACTIVATION", message: "You cannot deactivate your own account." } });
    if (result.kind === "last_super_admin") return reply.code(409).send({ error: { code: "LAST_SUPER_ADMIN", message: "At least one active Super Admin must remain." } });
    return { user: { id: result.user.id, email: result.user.email, role: result.user.role, isActive: result.user.isActive } };
  });
  app.delete<{ Params: { userId: string } }>("/api/admin/users/:userId", { preHandler: requireAdmin }, async (request, reply) => {
    if (request.params.userId === request.authUser!.id) return reply.code(409).send({ error: { code: "SELF_DELETE", message: "You cannot delete your own account." } });
    const db = getDatabase();
    const result = await db.$transaction(async (tx) => {
      const target = await tx.user.findUnique({ where: { id: request.params.userId } });
      if (!target || target.deletedAt) return "not_found";
      if (target.role !== "USER" && request.authUser!.role !== "SUPER_ADMIN") return "forbidden";
      if (target.role === "SUPER_ADMIN") {
        const count = await tx.user.count({ where: { role: "SUPER_ADMIN", isActive: true, deletedAt: null } });
        if (count <= 1) return "last_super_admin";
      }
      await tx.user.update({ where: { id: target.id }, data: { isActive: false, deletedAt: new Date() } });
      await tx.session.updateMany({ where: { userId: target.id, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.auditLog.create({
        data: { actorUserId: request.authUser!.id, targetUserId: target.id, action: "admin.user_deleted", ipAddress: request.ip }
      });
      return "deleted";
    }, { isolationLevel: "Serializable" });
    if (result === "not_found") return reply.code(404).send({ error: { code: "USER_NOT_FOUND", message: "User not found." } });
    if (result === "forbidden") return reply.code(403).send({ error: { code: "FORBIDDEN", message: "Only a Super Admin can manage administrator accounts." } });
    if (result === "last_super_admin") return reply.code(409).send({ error: { code: "LAST_SUPER_ADMIN", message: "At least one active Super Admin must remain." } });
    return { ok: true };
  });
  app.get("/api/admin/audit", { preHandler: requireSuperAdmin }, async (request) => {
    const page = Math.max(1, Math.min(1000, Number((request.query as { page?: string }).page) || 1));
    const events = await getDatabase().auditLog.findMany({
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * 50,
      take: 50,
      select: { id: true, action: true, actorUserId: true, targetUserId: true, metadata: true, ipAddress: true, createdAt: true }
    });
    return { events, page, pageSize: 50 };
  });

  app.setErrorHandler((error, request, reply) => {
    request.log.error({ err: error }, "API request failed");
    if (typeof error === "object" && error !== null && "validation" in error && error.validation) {
      return reply.code(400).send({ error: { code: "INVALID_REQUEST", message: "The request is invalid." } });
    }
    return reply.code(500).send({ error: { code: "INTERNAL_ERROR", message: "An unexpected server error occurred." } });
  });
  return app;
}

function isUniqueConstraint(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "P2002";
}

function smtpConfig() {
  const host = process.env.SMTP_HOST;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASSWORD;
  const port = Number(process.env.SMTP_PORT || 587);
  if (!host || !user || !pass || !process.env.MAIL_FROM || !Number.isInteger(port)) return undefined;
  return { host, port, secure: port === 465, auth: { user, pass } };
}

export const resolveModelAuthorization = (endpoint: URL, apiKey: string | undefined, oidcToken: string | string[] | undefined, useOidc: boolean, onVercel: boolean): string | undefined => apiKey ? "Bearer " + apiKey : useOidc && onVercel && endpoint.origin === "https://ai-gateway.vercel.sh" && typeof oidcToken === "string" && oidcToken ? "Bearer " + oidcToken : undefined;
async function fetchModelWithRetry(
  endpoint: URL,
  messages: Array<{ role: "user" | "assistant"; content: string }>,
  signal: AbortSignal,
  logger: FastifyRequest["log"],
  oidcToken: string | string[] | undefined
): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json", accept: "text/event-stream" };
  const authorization = resolveModelAuthorization(endpoint, config.modelApiKey, oidcToken, process.env.LLM_USE_VERCEL_OIDC === "true", process.env.VERCEL === "1"); if (authorization) headers.authorization = authorization;
  const timeout = AbortSignal.timeout(240_000);
  const combinedSignal = AbortSignal.any([signal, timeout]);
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (combinedSignal.aborted) throw new DOMException("The request was cancelled or timed out.", "AbortError");
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify({ model: config.model, messages, stream: true }),
        signal: combinedSignal
      });
      if (![429, 500, 502, 503, 504].includes(response.status) || attempt === 2) return response;
      await response.body?.cancel();
      const retryAfter = Number(response.headers.get("retry-after"));
      const delay = Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(retryAfter * 1000, 2000)
        : 200 * (2 ** attempt);
      await new Promise((resolve) => setTimeout(resolve, delay));
    } catch (error) {
      lastError = error;
      if (combinedSignal.aborted || attempt === 2) throw error;
      logger.warn({ attempt: attempt + 1 }, "Retrying a transient model provider connection failure");
      await new Promise((resolve) => setTimeout(resolve, 200 * (2 ** attempt)));
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Model provider request failed.");
}

function readContentDelta(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null || !("choices" in payload)) return undefined;
  const choices = payload.choices;
  if (!Array.isArray(choices) || choices.length === 0) return undefined;
  const first = choices[0];
  if (typeof first !== "object" || first === null || !("delta" in first)) return undefined;
  const delta = first.delta;
  if (typeof delta !== "object" || delta === null || !("content" in delta)) return undefined;
  return typeof delta.content === "string" ? delta.content : undefined;
}
