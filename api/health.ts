export const config = { runtime: "edge" };

export default function handler(request: Request): Response {
  if (request.method !== "GET") {
    return Response.json(
      { error: { code: "METHOD_NOT_ALLOWED", message: "Use GET for the health check." } },
      { status: 405, headers: { allow: "GET" } }
    );
  }

  return Response.json({
    status: "ok",
    modelConfigured: Boolean(process.env.LLM_BASE_URL),
    model: process.env.LLM_MODEL || "llama3.1"
  });
}
