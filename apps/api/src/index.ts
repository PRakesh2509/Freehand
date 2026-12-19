import cors from "@fastify/cors";
import Fastify from "fastify";
import dotenv from "dotenv";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { chatRequestSchema } from "./chat-schema.js";

dotenv.config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)) });
const configSchema = z.object({
  API_PORT: z.coerce.number().int().positive().default(3001),
  WEB_ORIGIN: z.string().url().default("http://localhost:5173"),
  LLM_BASE_URL: z.string().url().default("http://localhost:11434/v1"),
  LLM_API_KEY: z.string().optional(),
  LLM_MODEL: z.string().min(1).default("llama3.1")
});

const config = configSchema.parse(process.env);
const app = Fastify({ logger: true, bodyLimit: 1024 * 1024 });

type ChatMessage = z.infer<typeof chatRequestSchema>["messages"][number];

app.register(cors, {
  origin: config.WEB_ORIGIN,
  methods: ["GET", "POST"]
});

app.get("/api/health", async () => ({ status: "ok" }));

app.post("/api/chat", async (request, reply) => {
  const parsed = chatRequestSchema.safeParse(request.body);
  if (!parsed.success) {
    return reply.code(400).send({
      error: {
        code: "INVALID_CHAT_REQUEST",
        message: "Provide between 1 and 100 non-empty chat messages."
      }
    });
  }

  const abortController = new AbortController();
  reply.raw.on("close", () => abortController.abort());

  const endpoint = `${config.LLM_BASE_URL.replace(/\/+$/, "")}/chat/completions`;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "text/event-stream"
  };
  if (config.LLM_API_KEY) {
    headers.authorization = `Bearer ${config.LLM_API_KEY}`;
  }

  let upstream: Response;
  try {
    upstream = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: config.LLM_MODEL,
        messages: parsed.data.messages,
        stream: true
      }),
      signal: abortController.signal
    });
  } catch (error) {
    if (abortController.signal.aborted) {
      return reply;
    }
    request.log.error({ err: error }, "Model provider connection failed");
    return reply.code(502).send({
      error: {
        code: "MODEL_UNAVAILABLE",
        message: "Could not connect to the configured model endpoint."
      }
    });
  }

  if (!upstream.ok || !upstream.body) {
    const detail = await upstream.text();
    request.log.warn({ status: upstream.status, detail: detail.slice(0, 500) }, "Model provider rejected request");
    return reply.code(502).send({
      error: {
        code: "MODEL_REQUEST_FAILED",
        message: `The configured model endpoint returned HTTP ${upstream.status}.`
      }
    });
  }

  reply
    .code(200)
    .headers({
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no"
    })
    .hijack();

  const writeEvent = (event: string, data: unknown): void => {
    reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  writeEvent("message.start", { model: config.LLM_MODEL });

  const reader = upstream.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (!abortController.signal.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") continue;
        try {
          const payload: unknown = JSON.parse(data);
          const delta = readContentDelta(payload);
          if (delta) writeEvent("message.delta", { content: delta });
        } catch (error) {
          request.log.warn({ err: error }, "Ignoring malformed model stream chunk");
        }
      }
    }
    if (!abortController.signal.aborted) {
      writeEvent("message.end", { finishReason: "complete" });
    }
  } catch (error) {
    if (!abortController.signal.aborted) {
      request.log.error({ err: error }, "Model response stream failed");
      writeEvent("error", {
        code: "MODEL_STREAM_FAILED",
        message: "The model stream ended unexpectedly. Try again."
      });
    }
  } finally {
    reader.releaseLock();
    reply.raw.end();
  }
});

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

app.listen({ host: "0.0.0.0", port: config.API_PORT }).catch((error: unknown) => {
  app.log.error(error);
  process.exitCode = 1;
});

export type { ChatMessage };
