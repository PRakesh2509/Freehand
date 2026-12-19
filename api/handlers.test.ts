import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import chatHandler from "./chat.ts";
import healthHandler from "./health.ts";

const originalFetch = globalThis.fetch;
const originalModelUrl = process.env.LLM_BASE_URL;
const originalModel = process.env.LLM_MODEL;

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalModelUrl === undefined) delete process.env.LLM_BASE_URL;
  else process.env.LLM_BASE_URL = originalModelUrl;
  if (originalModel === undefined) delete process.env.LLM_MODEL;
  else process.env.LLM_MODEL = originalModel;
});

test("health endpoint returns a successful JSON response", async () => {
  const response = healthHandler(new Request("https://freehand.example/api/health"));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    status: "ok",
    modelConfigured: Boolean(process.env.LLM_BASE_URL),
    model: process.env.LLM_MODEL || "llama3.1"
  });
});

test("chat endpoint reports missing model configuration as a useful error", async () => {
  delete process.env.LLM_BASE_URL;
  const request = new Request("https://freehand.example/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "Hello" }] })
  });
  const response = await chatHandler(request);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error.code, "MODEL_NOT_CONFIGURED");
});

test("chat endpoint rejects invalid message payloads", async () => {
  const request = new Request("https://freehand.example/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "system", content: "Not allowed" }] })
  });
  const response = await chatHandler(request);
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error.code, "INVALID_CHAT_REQUEST");
});

test("chat endpoint streams parsed provider deltas in the app's event format", async () => {
  process.env.LLM_BASE_URL = "https://model.example/v1";
  process.env.LLM_MODEL = "test-model";
  globalThis.fetch = async () => new Response([
    'data: {"choices":[{"delta":{"content":"Hello"}}]}',
    "",
    "data: [DONE]",
    "",
    ""
  ].join("\n"), { headers: { "content-type": "text/event-stream" } });

  const request = new Request("https://freehand.example/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "Hello" }] })
  });
  const response = await chatHandler(request);
  const output = await response.text();

  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/);
  assert.match(output, /event: message\.start/);
  assert.match(output, /event: message\.delta\ndata: \{"content":"Hello"\}/);
  assert.match(output, /event: message\.end/);
});
