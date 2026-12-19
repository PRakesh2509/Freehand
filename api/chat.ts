import { chatRequestSchema } from "../apps/api/src/chat-schema.ts";

export const config = { runtime: "edge" };

export default async function handler(request: Request): Promise<Response> {
  if (request.method !== "POST") {
    return errorResponse(405, "METHOD_NOT_ALLOWED", "Use POST for chat requests.", { allow: "POST" });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse(400, "INVALID_CHAT_REQUEST", "The request body must be valid JSON.");
  }

  const parsed = chatRequestSchema.safeParse(body);
  if (!parsed.success) {
    return errorResponse(400, "INVALID_CHAT_REQUEST", "Provide between 1 and 100 non-empty chat messages.");
  }

  const baseUrl = process.env.LLM_BASE_URL;
  const model = process.env.LLM_MODEL || "llama3.1";
  if (!baseUrl) {
    return errorResponse(503, "MODEL_NOT_CONFIGURED", "Set LLM_BASE_URL in the Vercel project environment variables.");
  }

  let endpoint: URL;
  try {
    endpoint = new URL(`${baseUrl.replace(/\/+$/, "")}/chat/completions`);
  } catch {
    return errorResponse(503, "INVALID_MODEL_URL", "LLM_BASE_URL must be a valid OpenAI-compatible endpoint URL.");
  }
  if (!["http:", "https:"].includes(endpoint.protocol)) {
    return errorResponse(503, "INVALID_MODEL_URL", "LLM_BASE_URL must use HTTP or HTTPS.");
  }
  if (["localhost", "127.0.0.1", "::1", "[::1]"].includes(endpoint.hostname)) {
    return errorResponse(503, "MODEL_NOT_PUBLIC", "LLM_BASE_URL must be reachable from Vercel; localhost only works during local development.");
  }

  const headers = new Headers({
    "content-type": "application/json",
    accept: "text/event-stream"
  });
  if (process.env.LLM_API_KEY) headers.set("authorization", `Bearer ${process.env.LLM_API_KEY}`);

  const abortController = new AbortController();
  const abortForClient = () => abortController.abort();
  request.signal.addEventListener("abort", abortForClient, { once: true });
  const timeout = setTimeout(() => abortController.abort(), 20_000);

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
    if (request.signal.aborted) return new Response(null, { status: 499 });
    if (abortController.signal.aborted) {
      return errorResponse(504, "MODEL_TIMEOUT", "The model endpoint did not respond in time.");
    }
    return errorResponse(502, "MODEL_UNAVAILABLE", "Could not connect to the configured model endpoint.");
  } finally {
    clearTimeout(timeout);
  }

  if (!upstream.ok || !upstream.body) {
    return errorResponse(502, "MODEL_REQUEST_FAILED", `The configured model endpoint returned HTTP ${upstream.status}.`);
  }

  const encoder = new TextEncoder();
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const writeEvent = (event: string, data: unknown): void => {
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };
      writeEvent("message.start", { model });
      reader = upstream.body!.getReader();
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
        reader?.releaseLock();
        controller.close();
        request.signal.removeEventListener("abort", abortForClient);
      }
    },
    cancel() {
      abortController.abort();
      void reader?.cancel();
      request.signal.removeEventListener("abort", abortForClient);
    }
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no"
    }
  });
}

function errorResponse(
  status: number,
  code: string,
  message: string,
  headers?: HeadersInit
): Response {
  return Response.json({ error: { code, message } }, { status, headers });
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
