export type User = { id: string; email: string; role: "SUPER_ADMIN" | "ADMIN" | "USER"; isActive: boolean };
export type Workspace = { id: string; name: string; role: "OWNER" | "MEMBER" };
export type Conversation = { id: string; title: string; createdAt: string; updatedAt: string; model: string | null };
export type Message = { id: string; role: "user" | "assistant"; content: string; createdAt?: string };
export type AdminUser = Pick<User, "id" | "email" | "role" | "isActive"> & { createdAt: string };
export type AdminOverview = {
  totalUsers: number;
  activeUsers: number;
  inactiveUsers: number;
  workspaceCount: number;
  conversationCount: number;
  recentUsers: AdminUser[];
  model: string;
  modelConfigured: boolean;
};
export type AuditEvent = {
  id: string;
  action: string;
  actorUserId: string | null;
  targetUserId: string | null;
  metadata: unknown;
  ipAddress: string | null;
  createdAt: string;
};

export async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  const response = await fetch(path, { ...init, headers, credentials: "same-origin" });
  const responseText = await response.text();
  let body: unknown;
  try {
    body = responseText ? JSON.parse(responseText) : undefined;
  } catch {
    if (response.ok) throw new Error("The server returned an invalid response.");
  }
  if (!response.ok) {
    const message = isRecord(body) && isRecord(body.error) && typeof body.error.message === "string"
      ? body.error.message
      : `Request failed (HTTP ${response.status}).`;
    throw new Error(message);
  }
  if (body === undefined) throw new Error("The server returned an empty response.");
  return body as T;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
