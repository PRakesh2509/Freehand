import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createApp, resolveModelAuthorization } from "./app.js";

const app = createApp();
after(async () => app.close());

test("health reports liveness without connecting to an unconfigured database", async () => withNoDatabase(async () => {
  const response = await app.inject({ method: "GET", url: "/api/health" });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().status, "ok");
  assert.equal(response.json().database, "not_configured");
}));

test("readiness reports a missing database as unavailable", async () => withNoDatabase(async () => {
  const response = await app.inject({ method: "GET", url: "/api/ready" });
  assert.equal(response.statusCode, 503);
  assert.equal(response.json().status, "not_ready");
}));

test("registration validates input before database access", async () => {
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/register",
    payload: { email: "not-an-email", password: "short" }
  });
  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error.code, "INVALID_REGISTRATION");
});

test("protected workspace and administration routes reject anonymous requests", async () => {
  const workspaceResponse = await app.inject({ method: "GET", url: "/api/workspaces" });
  const adminResponse = await app.inject({ method: "GET", url: "/api/admin/overview" });
  assert.equal(workspaceResponse.statusCode, 401);
  assert.equal(adminResponse.statusCode, 401);
});

test("chat route requires an authenticated user", async () => {
  const response = await app.inject({
    method: "POST",
    url: "/api/chat",
    payload: { conversationId: "private-chat", content: "Hello" }
  });
  assert.equal(response.statusCode, 401);
});

test("mutating requests reject an unexpected browser origin", async () => {
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    headers: { origin: "https://attacker.example" },
    payload: { email: "user@example.com", password: "not-a-real-password" }
  });
  assert.equal(response.statusCode, 403);
  assert.equal(response.json().error.code, "INVALID_ORIGIN");
});

async function withNoDatabase<T>(callback: () => Promise<T>): Promise<T> {
  const previous = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    return await callback();
  } finally {
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
  }
}
const gateway = new URL("https://ai-gateway.vercel.sh/v1/chat/completions");
const other = new URL("https://example.com/v1/chat/completions");
test("OIDC authorization is opt-in and confined to Vercel AI Gateway", () => {
  assert.equal(resolveModelAuthorization(gateway, undefined, "token", true, true), "Bearer token");
  assert.equal(resolveModelAuthorization(other, undefined, "token", true, true), undefined);
  assert.equal(resolveModelAuthorization(gateway, undefined, "token", false, true), undefined);
  assert.equal(resolveModelAuthorization(gateway, undefined, "token", true, false), undefined);
  assert.equal(resolveModelAuthorization(gateway, undefined, ["token"], true, true), undefined);
  assert.equal(resolveModelAuthorization(gateway, undefined, "", true, true), undefined);
  assert.equal(resolveModelAuthorization(gateway, "key", "token", true, true), "Bearer key");
});
