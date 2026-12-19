import type { IncomingMessage, ServerResponse } from "node:http";
import { chatRequestSchema } from "../apps/api/src/chat-schema.ts";

type VercelRequest = IncomingMessage & { method?: string; body?: unknown };
type VercelResponse = ServerResponse;

export default async function handler(request: VercelRequest, response: VercelResponse): Promise<void> {
  if (request.method !== "POST") {
    response.setHeader("allow", "POST");
    sendJson(response, 405, { error: { code: "METHOD_NOT_ALLOWED", message: "Use POST for chat requests." } });
    return;
  }

  const parsed = chatRequestSchema.safeParse(request.body);
  if (!parsed.success) {
    sendJson(response, 400, {
      error: {
        code: "INVALID_CHAT_REQUEST",
        message: "Provide between 1 and 100 non-empty chat messages."
      }
    });
    return;
  }

  const baseUrl = process.env.LLM_BASE_URL;
  const model = process.env.LLM_MODEL || "llama3.1";
  if (!baseUrl) {
    sendJson(response, 503, {
      error: { code: "MODEL_NOT_CONFIGURED", message: "Set LLM_BASE_URL in the Vercel project environment variables." }
    });
    return;
  }

  let endpoint: URL;
  try {
    endpoint = new URL(`${baseUrl.replace(/\/+$/, "")}/chat/completions`);
  } catch {
    sendJson(response, 503, {
      error: { code: "INVALID_MODEL_URL", message: "LLM_BASE_URL must be a valid OpenAI-compatible endpoint URL." }
    });
    return;
  }
  if (!["http:", "https:"].includes(endpoint.protocol)) {
    sendJson(response, 503, {
      error: { code: "INVALID_MODEL_URL", message: "LLM_BASE_URL must use HTTP or HTTPS." }
    });
    return;
  }
  if (["localhost", "127.0.0.1", "::1", "[::1]"].includes(endpoint.hostname)) {
    sendJson(response, 503, {
      error: { code: "MODEL_NOT_PUBLIC", message: "LLM_BASE_URL must be reachable from Vercel; localhost only works during local development." }
    });
    return;
  }

  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "text/event-stream"
  };
  if (process.env.LLM_API_KEY) headers.authorization = `Bearer ${process.env.LLM_API_KEY}`;

  const abortController = new AbortController();
  response.on("close", () => {
    if (!response.writableEnded) abortController.abort();
  });

  let upstream: Response;
  try {
    upstream = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model,
        messages: parsed.data.messages,
        stream: true
      }),
      signal: abortController.signal
    });
  } catch {
    if (abortController.signal.aborted) return;
    sendJson(response, 502, {
      error: { code: "MODEL_UNAVAILABLE", message: "Could not connect to the configured model endpoint." }
    });
    return;
  }

  if (!upstream.ok || !upstream.body) {
    sendJson(response, 502, {
      error: { code: "MODEL_REQUEST_FAILED", message: `The configured model endpoint returned HTTP ${upstream.status}.` }
    });
    return;
  }

  response.statusCode = 200;
  response.setHeader("content-type", "text/event-stream; charset=utf-8");
  response.setHeader("cache-control", "no-cache, no-transform");
  response.setHeader("connection", "keep-alive");
  response.setHeader("x-accel-buffering", "no");

  const writeEvent = (event: string, data: unknown): void => {
    response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  writeEvent("message.start", { model });

  const reader = upstream.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const handleLine = (line: string): void => {
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (data === "[DONE]") return;
    try {
      const payload: unknown = JSON.parse(data);
      const content = readContentDelta(payload);
      if (content) writeEvent("message.delta", { content });
    } catch {
      console.warn("Ignoring malformed model stream chunk.");
    }
  };

  try {
    while (!abortController.signal.aborted) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) handleLine(line);
      if (done) {
        if (buffer) handleLine(buffer);
        break;
      }
    }
    if (!abortController.signal.aborted) writeEvent("message.end", { finishReason: "complete" });
  } catch {
    if (!abortController.signal.aborted) {
      console.error("Model response stream failed.");
      writeEvent("error", {
        code: "MODEL_STREAM_FAILED",
        message: "The model stream ended unexpectedly. Try again."
      });
    }
  } finally {
    reader.releaseLock();
    response.end();
  }
}

function sendJson(response: ServerResponse, statusCode: number, body: unknown): void {
  response.statusCode = statusCode;
  response.setHeader("content-type", "application/json; charset=utf-8");
  response.end(JSON.stringify(body));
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
