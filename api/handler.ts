import type { IncomingMessage, ServerResponse } from "node:http";
import { createApp } from "../apps/api/src/app.js";

type VercelRequest = IncomingMessage & { body?: unknown };
const app = createApp();
const ready = app.ready();

export const config = { api: { bodyParser: false } };

export default async function handler(request: VercelRequest, response: ServerResponse): Promise<void> {
  try {
    const url = new URL(request.url || "/", `https://${request.headers.host || "localhost"}`);
    const path = url.searchParams.get("path") || "";
    if (!path) {
      response.statusCode = 404;
      response.end(JSON.stringify({ error: { code: "NOT_FOUND", message: "API route not found." } }));
      return;
    }
    url.searchParams.delete("path");
    request.url = `/api/${path.replace(/^\/+/, "")}${url.search}`;
    await ready;
    app.server.emit("request", request, response);
  } catch (error) {
    console.error("Vercel API request failed to initialize.", error);
    if (!response.headersSent) {
      response.statusCode = 500;
      response.setHeader("content-type", "application/json; charset=utf-8");
      response.end(JSON.stringify({ error: { code: "INTERNAL_ERROR", message: "The API could not handle this request." } }));
    }
  }
}
