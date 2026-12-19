import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowUp,
  AudioLines,
  Check,
  ChevronDown,
  Command,
  Copy,
  FileText,
  Image,
  Mic,
  Menu,
  MessageSquare,
  Monitor,
  Moon,
  MoreHorizontal,
  PanelLeftClose,
  Plus,
  Search,
  ShieldCheck,
  Sparkles,
  Sun,
  X
} from "lucide-react";
import { FormEvent, KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";
import { apiRequest, type AdminOverview, type AdminUser, type AuditEvent, type Conversation, type Message, type User, type Workspace } from "./api";

type Chat = Conversation;
type SpeechRecognitionLike = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionResultEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};
type SpeechRecognitionResultEventLike = {
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
};
type SpeechRecognitionErrorEventLike = { error: string };
declare global {
  interface Window {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  }
}
type StreamEvent = { event: string; data: Record<string, unknown> };

async function* readEvents(response: Response): AsyncGenerator<StreamEvent> {
  if (!response.body) throw new Error("The chat stream did not include a response body.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop() ?? "";
      for (const block of events) {
        const lines = block.split(/\r?\n/);
        const event = lines.find((line) => line.startsWith("event:"))?.slice(6).trim() ?? "message";
        const dataLine = lines.find((line) => line.startsWith("data:"));
        if (dataLine) {
          const parsed: unknown = JSON.parse(dataLine.slice(5).trim());
          if (isRecord(parsed)) {
            yield { event, data: parsed };
          }
        }
      }
      if (done) break;
    }
  } finally {
    reader.releaseLock();
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function needsActionReview(content: string): boolean {
  return /\b(permanently\s+delete|delete\s+(?:all|the|my|this)|send\s+(?:the|this|that|an?|my)\s+(?:email|message|file)|publish|post\s+(?:this|that|it)|transfer\s+(?:money|funds)|purchase|buy\s+(?:this|that|it)|share\s+(?:the|this|that)\s+(?:file|document|data))\b/i.test(content);
}

function AuthScreen({ onAuthenticated }: { onAuthenticated: () => void }) {
  const queryClient = useQueryClient();
  const resetToken = new URLSearchParams(window.location.search).get("token");
  const [mode, setMode] = useState<"login" | "register" | "forgot" | "reset">(resetToken ? "reset" : "login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (mode === "login" || mode === "register") {
        await apiRequest<{ user: User }>(`/api/auth/${mode}`, {
          method: "POST",
          body: JSON.stringify({ email, password })
        });
        await queryClient.invalidateQueries({ queryKey: ["auth"] });
        onAuthenticated();
      } else if (mode === "forgot") {
        const result = await apiRequest<{ message: string }>("/api/auth/password-reset", {
          method: "POST",
          body: JSON.stringify({ email })
        });
        setNotice(result.message);
      } else {
        await apiRequest<{ ok: boolean }>("/api/auth/password-reset/confirm", {
          method: "POST",
          body: JSON.stringify({ token: resetToken, password })
        });
        window.history.replaceState({}, "", window.location.pathname);
        setMode("login");
        setPassword("");
        setNotice("Password updated. Sign in with your new password.");
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The request could not be completed.");
    } finally {
      setBusy(false);
    }
  };

  const heading = mode === "register" ? "Create your account"
    : mode === "forgot" ? "Reset your password"
      : mode === "reset" ? "Choose a new password"
        : "Welcome back";

  return (
    <main className="auth-page">
      <form className="auth-card" onSubmit={(event) => void submit(event)}>
        <div className="brand-mark auth-mark"><Sparkles size={18} /></div>
        <p className="eyebrow">YOUR AI WORKSPACE</p>
        <h1>{heading}</h1>
        <p className="auth-subtitle">Sign in to access your saved chats and workspaces.</p>
        {mode !== "reset" && (
          <label>Email address
            <input type="email" autoComplete="email" required maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} />
          </label>
        )}
        {mode !== "forgot" && (
          <label>{mode === "reset" ? "New password" : "Password"}
            <input type="password" autoComplete={mode === "login" ? "current-password" : "new-password"} required minLength={mode === "login" ? 1 : 12} maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} />
          </label>
        )}
        {error && <p className="auth-error" role="alert">{error}</p>}
        {notice && <p className="auth-notice" role="status">{notice}</p>}
        <button className="auth-submit" type="submit" disabled={busy}>{busy ? "Please wait…" : mode === "register" ? "Create account" : mode === "forgot" ? "Send reset link" : mode === "reset" ? "Update password" : "Sign in"}</button>
        <div className="auth-links">
          {mode === "login" && <><button type="button" onClick={() => setMode("forgot")}>Forgot password?</button><button type="button" onClick={() => setMode("register")}>Create account</button></>}
          {mode === "register" && <button type="button" onClick={() => setMode("login")}>Already have an account? Sign in</button>}
          {mode === "forgot" && <button type="button" onClick={() => setMode("login")}>Back to sign in</button>}
          {mode === "reset" && <button type="button" onClick={() => { window.history.replaceState({}, "", window.location.pathname); setMode("login"); }}>Back to sign in</button>}
        </div>
      </form>
    </main>
  );
}

function AdminDashboard({ user, onClose }: { user: User; onClose: () => void }) {
  const client = useQueryClient();
  const [search, setSearch] = useState("");
  const overview = useQuery({
    queryKey: ["admin-overview"],
    queryFn: () => apiRequest<AdminOverview>("/api/admin/overview")
  });
  const users = useQuery({
    queryKey: ["admin-users", search],
    queryFn: () => apiRequest<{ users: AdminUser[]; total: number }>(`/api/admin/users?q=${encodeURIComponent(search)}`)
  });
  const audit = useQuery({
    queryKey: ["admin-audit"],
    queryFn: () => apiRequest<{ events: AuditEvent[] }>("/api/admin/audit"),
    enabled: user.role === "SUPER_ADMIN"
  });
  const updateUser = async (target: AdminUser, update: { role?: "ADMIN" | "USER"; isActive?: boolean }) => {
    try {
      await apiRequest(`/api/admin/users/${target.id}`, { method: "PATCH", body: JSON.stringify(update) });
      await Promise.all([
        client.invalidateQueries({ queryKey: ["admin-users"] }),
        client.invalidateQueries({ queryKey: ["admin-overview"] }),
        client.invalidateQueries({ queryKey: ["admin-audit"] })
      ]);
    } catch (caught) {
      window.alert(caught instanceof Error ? caught.message : "Could not update user.");
    }
  };
  const deleteUser = async (target: AdminUser) => {
    if (!window.confirm(`Permanently remove ${target.email}? Their sessions will be revoked.`)) return;
    try {
      await apiRequest(`/api/admin/users/${target.id}`, { method: "DELETE" });
      await Promise.all([
        client.invalidateQueries({ queryKey: ["admin-users"] }),
        client.invalidateQueries({ queryKey: ["admin-overview"] }),
        client.invalidateQueries({ queryKey: ["admin-audit"] })
      ]);
    } catch (caught) {
      window.alert(caught instanceof Error ? caught.message : "Could not delete user.");
    }
  };

  return (
    <div className="modal-backdrop admin-backdrop">
      <section className="admin-panel" role="dialog" aria-modal="true" aria-labelledby="admin-title">
        <header className="admin-heading">
          <div><p className="eyebrow">DEVELOPER CONSOLE</p><h2 id="admin-title">Admin dashboard</h2></div>
          <button className="icon-button" aria-label="Close admin dashboard" onClick={onClose}><X size={18} /></button>
        </header>
        {overview.isPending ? <p className="admin-loading">Loading dashboard…</p> : overview.error ? <p className="auth-error">{overview.error.message}</p> : (
          <div className="admin-stats">
            <div><strong>{overview.data.totalUsers}</strong><span>Users</span></div>
            <div><strong>{overview.data.activeUsers}</strong><span>Active</span></div>
            <div><strong>{overview.data.workspaceCount}</strong><span>Workspaces</span></div>
            <div><strong>{overview.data.conversationCount}</strong><span>Conversations</span></div>
            <div><strong>{overview.data.modelConfigured ? "Ready" : "Not configured"}</strong><span>Model provider</span></div>
          </div>
        )}
        <label className="admin-search">Manage users<input placeholder="Search by email" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
        <div className="admin-table-wrap">
          {users.isPending ? <p className="admin-loading">Loading users…</p> : users.error ? <p className="auth-error">{users.error.message}</p> : (
            <table className="admin-table">
              <thead><tr><th>User</th><th>Role</th><th>Status</th><th>Actions</th></tr></thead>
              <tbody>{users.data.users.map((target) => (
                <tr key={target.id}>
                  <td>{target.email}</td>
                  <td>{target.role.replace("_", " ")}</td>
                  <td>{target.isActive ? "Active" : "Disabled"}</td>
                  <td className="admin-actions">
                    {user.role === "SUPER_ADMIN" && target.id !== user.id && (
                      <select aria-label={`Set role for ${target.email}`} value={target.role === "SUPER_ADMIN" ? "ADMIN" : target.role} onChange={(event) => void updateUser(target, { role: event.target.value as "ADMIN" | "USER" })}>
                        <option value="USER">User</option><option value="ADMIN">Admin</option>
                      </select>
                    )}
                    {(user.role === "SUPER_ADMIN" || target.role === "USER") && <>
                      <button type="button" onClick={() => void updateUser(target, { isActive: !target.isActive })} disabled={target.id === user.id}>{target.isActive ? "Disable" : "Enable"}</button>
                      <button type="button" onClick={() => void deleteUser(target)} disabled={target.id === user.id}>Delete</button>
                    </>}
                  </td>
                </tr>
              ))}</tbody>
            </table>
          )}
        </div>
        {user.role === "SUPER_ADMIN" && (
          <details className="audit-section">
            <summary>Recent audit events</summary>
            {audit.isPending ? <p className="admin-loading">Loading audit events…</p> : audit.error ? <p className="auth-error">{audit.error.message}</p> : (
              <ul>{audit.data.events.map((event) => <li key={event.id}><strong>{event.action}</strong><span>{new Date(event.createdAt).toLocaleString()}</span></li>)}</ul>
            )}
          </details>
        )}
      </section>
    </div>
  );
}

export default function App() {
  const queryClient = useQueryClient();
  const auth = useQuery({
    queryKey: ["auth"],
    queryFn: () => apiRequest<{ user: User }>("/api/auth/me"),
    retry: false
  });
  const user = auth.data?.user;
  const [activeWorkspaceId, setActiveWorkspaceId] = useState("");
  const [activeChatId, setActiveChatId] = useState("");
  const [pendingMessages, setPendingMessages] = useState<{ chatId: string; messages: Message[] } | null>(null);
  const [prompt, setPrompt] = useState("");
  const [search, setSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [darkMode, setDarkMode] = useState(() => {
    const savedTheme = localStorage.getItem("freehand-theme") ?? localStorage.getItem("mygpt-theme");
    return savedTheme !== "light";
  });
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState("");
  const [copiedId, setCopiedId] = useState("");
  const [screenStream, setScreenStream] = useState<MediaStream | null>(null);
  const [listening, setListening] = useState(false);
  const [pendingPrompt, setPendingPrompt] = useState("");
  const [speakingMessageId, setSpeakingMessageId] = useState("");
  const [autoSpeak, setAutoSpeak] = useState(false);
  const autoSpeakRef = useRef(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const screenVideoRef = useRef<HTMLVideoElement>(null);
  const speechRecognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const speechBaseRef = useRef("");
  const workspacesQuery = useQuery({
    queryKey: ["workspaces"],
    queryFn: () => apiRequest<{ workspaces: Workspace[] }>("/api/workspaces"),
    enabled: Boolean(user)
  });
  const workspaces = workspacesQuery.data?.workspaces ?? [];
  const activeWorkspace = workspaces.find((workspace) => workspace.id === activeWorkspaceId) ?? workspaces[0];
  const conversationsQuery = useQuery({
    queryKey: ["conversations", activeWorkspace?.id],
    queryFn: () => apiRequest<{ conversations: Chat[] }>(`/api/conversations?workspaceId=${encodeURIComponent(activeWorkspace!.id)}`),
    enabled: Boolean(activeWorkspace)
  });
  const chats = conversationsQuery.data?.conversations ?? [];
  const activeChat = chats.find((chat) => chat.id === activeChatId) ?? chats[0];
  const conversationQuery = useQuery({
    queryKey: ["conversation", activeChat?.id],
    queryFn: () => apiRequest<{ conversation: { messages: Message[] } }>(`/api/conversations/${activeChat!.id}`),
    enabled: Boolean(activeChat)
  });
  const messages = pendingMessages && pendingMessages.chatId === activeChat?.id
    ? pendingMessages.messages
    : conversationQuery.data?.conversation.messages ?? [];
  const health = useQuery({
    queryKey: ["api-health"],
    queryFn: async () => {
      const response = await fetch("/api/health");
      if (!response.ok) throw new Error("API unavailable");
      return response.json() as Promise<{ status: string; modelConfigured?: boolean }>;
    },
    refetchInterval: 30_000
  });
  const createChat = useCallback(async () => {
    if (!activeWorkspace) {
      setError("Create or select a workspace before starting a chat.");
      return;
    }
    try {
      const result = await apiRequest<{ conversation: Chat }>("/api/conversations", {
        method: "POST",
        body: JSON.stringify({ workspaceId: activeWorkspace.id })
      });
      setActiveChatId(result.conversation.id);
      setPendingMessages(null);
      await queryClient.invalidateQueries({ queryKey: ["conversations", activeWorkspace.id] });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create a chat.");
    }
  }, [activeWorkspace, queryClient]);

  useEffect(() => {
    if (workspaces.length && !workspaces.some((workspace) => workspace.id === activeWorkspaceId)) setActiveWorkspaceId(workspaces[0].id);
  }, [workspaces, activeWorkspaceId]);
  useEffect(() => {
    if (conversationsQuery.isFetching) return;
    if (chats.length && (!activeChatId || !chats.some((chat) => chat.id === activeChatId))) setActiveChatId(chats[0].id);
    if (!chats.length) setActiveChatId("");
  }, [chats, activeChatId, conversationsQuery.isFetching]);

  useEffect(() => {
    document.documentElement.dataset.theme = darkMode ? "dark" : "light";
    localStorage.setItem("freehand-theme", darkMode ? "dark" : "light");
    localStorage.removeItem("mygpt-theme");
  }, [darkMode]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: streaming ? "smooth" : "instant" });
  }, [messages, streaming]);

  useEffect(() => {
    const video = screenVideoRef.current;
    if (!video) return;
    video.srcObject = screenStream;
    return () => {
      if (video.srcObject === screenStream) video.srcObject = null;
    };
  }, [screenStream]);

  useEffect(() => () => {
    screenStream?.getTracks().forEach((track) => track.stop());
    speechRecognitionRef.current?.stop();
    window.speechSynthesis?.cancel();
  }, [screenStream]);

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearchOpen((open) => !open);
      }
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "o") {
        event.preventDefault();
        createChat();
      }
      if (event.key === "Escape") {
        setSearchOpen(false);
        setPendingPrompt("");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [createChat]);

  const createWorkspace = async () => {
    const name = window.prompt("Name your new workspace");
    if (!name?.trim()) return;
    try {
      const result = await apiRequest<{ workspace: Workspace }>("/api/workspaces", {
        method: "POST",
        body: JSON.stringify({ name: name.trim() })
      });
      setActiveWorkspaceId(result.workspace.id);
      setActiveChatId("");
      setAccountMenuOpen(false);
      await queryClient.invalidateQueries({ queryKey: ["workspaces"] });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create workspace.");
    }
  };

  const renameWorkspace = async () => {
    if (!activeWorkspace) return;
    const name = window.prompt("Rename workspace", activeWorkspace.name);
    if (!name?.trim() || name.trim() === activeWorkspace.name) return;
    try {
      await apiRequest(`/api/workspaces/${activeWorkspace.id}`, {
        method: "PATCH",
        body: JSON.stringify({ name: name.trim() })
      });
      await queryClient.invalidateQueries({ queryKey: ["workspaces"] });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not rename workspace.");
    }
  };

  const deleteWorkspace = async () => {
    if (!activeWorkspace || !window.confirm(`Permanently delete "${activeWorkspace.name}" and all its chats? This cannot be undone.`)) return;
    try {
      await apiRequest(`/api/workspaces/${activeWorkspace.id}`, { method: "DELETE" });
      setActiveChatId("");
      setPendingMessages(null);
      await queryClient.invalidateQueries({ queryKey: ["workspaces"] });
      await queryClient.invalidateQueries({ queryKey: ["conversations"] });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not delete workspace.");
    }
  };

  const deleteChat = async (chat: Chat) => {
    if (!window.confirm(`Delete "${chat.title}"? This will remove its saved messages.`)) return;
    try {
      await apiRequest(`/api/conversations/${chat.id}`, { method: "DELETE" });
      if (activeChatId === chat.id) setActiveChatId("");
      await queryClient.invalidateQueries({ queryKey: ["conversations", activeWorkspace?.id] });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not delete chat.");
    }
  };

  const signOut = async () => {
    try {
      await apiRequest("/api/auth/logout", { method: "POST" });
      setAccountMenuOpen(false);
      setPendingMessages(null);
      setActiveChatId("");
      setActiveWorkspaceId("");
      await queryClient.clear();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not sign out.");
    }
  };

  const send = async (text = prompt, reviewed = false) => {
    const content = text.trim();
    if (!content || streaming) return;
    window.speechSynthesis?.cancel(); setSpeakingMessageId("");
    if (!reviewed && needsActionReview(content)) {
      speechRecognitionRef.current?.stop();
      setListening(false);
      setPendingPrompt(content);
      return;
    }
    speechRecognitionRef.current?.stop();
    setListening(false);
    setError("");
    setPrompt("");
    if (textareaRef.current) textareaRef.current.style.height = "auto";
    const controller = new AbortController();
    abortRef.current = controller;
    setStreaming(true);

    try {
      if (!activeWorkspace) throw new Error("Create or select a workspace before starting a chat.");
      let chat = activeChat;
      if (!chat) {
        const result = await apiRequest<{ conversation: Chat }>("/api/conversations", {
          method: "POST",
          body: JSON.stringify({ workspaceId: activeWorkspace.id })
        });
        chat = result.conversation;
        setActiveChatId(chat.id);
        await queryClient.invalidateQueries({ queryKey: ["conversations", activeWorkspace.id] });
      }
      const userMessage: Message = { id: crypto.randomUUID(), role: "user", content };
      const assistantId = crypto.randomUUID();
      const nextMessages = [...(chat.id === activeChat?.id ? messages : []), userMessage, { id: assistantId, role: "assistant" as const, content: "" }];
      setPendingMessages({ chatId: chat.id, messages: nextMessages });
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ conversationId: chat.id, content }),
        signal: controller.signal
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: { message?: string } } | null;
        throw new Error(body?.error?.message ?? `The chat request failed (HTTP ${response.status}).`);
      }
      let output = "";
      for await (const event of readEvents(response)) {
        if (event.event === "message.delta" && typeof event.data.content === "string") {
          output += event.data.content;
          setPendingMessages((current) => current?.chatId === chat!.id
            ? { ...current, messages: current.messages.map((message) => message.id === assistantId ? { ...message, content: output } : message) }
            : current);
        } else if (event.event === "error") {
          throw new Error(typeof event.data.message === "string" ? event.data.message : "The model stream failed.");
        }
      }
      if (output.trim() && autoSpeakRef.current && !controller.signal.aborted && window.speechSynthesis) { window.speechSynthesis.cancel(); window.speechSynthesis.speak(new SpeechSynthesisUtterance(output)); }
      if (!output) {
        setPendingMessages((current) => current?.chatId === chat!.id
          ? { ...current, messages: current.messages.map((message) => message.id === assistantId ? { ...message, content: "The model returned an empty response." } : message) }
          : current);
      }
      setPendingMessages(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["conversation", chat.id] }),
        queryClient.invalidateQueries({ queryKey: ["conversations", activeWorkspace.id] })
      ]);
    } catch (caught) {
      if (caught instanceof DOMException && caught.name === "AbortError") {
        setPendingMessages(null);
        void queryClient.invalidateQueries({ queryKey: ["conversation", activeChat?.id] });
        return;
      }
      const message = caught instanceof Error ? caught.message : "Something went wrong while generating a response.";
      setError(message);
      setPendingMessages(null);
    } finally {
      abortRef.current = null;
      setStreaming(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void send();
  };

  const toggleScreenShare = async () => {
    if (screenStream) {
      screenStream.getTracks().forEach((track) => track.stop());
      setScreenStream(null);
      return;
    }
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setError("Screen sharing isn't supported in this browser. Try a current version of Chrome, Edge, or Firefox.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      stream.getVideoTracks()[0]?.addEventListener("ended", () => setScreenStream(null), { once: true });
      setScreenStream(stream);
      setError("");
    } catch (caught) {
      if (caught instanceof DOMException && caught.name === "NotAllowedError") return;
      setError(caught instanceof Error ? `Couldn't start screen view: ${caught.message}` : "Couldn't start screen view.");
    }
  };

  const toggleListening = () => {
    if (listening) {
      speechRecognitionRef.current?.stop();
      setListening(false);
      return;
    }
    const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition;
    if (!Recognition) {
      setError("Voice input isn't supported in this browser. You can still type your message.");
      return;
    }
    window.speechSynthesis?.cancel(); setSpeakingMessageId("");
    const recognition = new Recognition();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = navigator.language;
    speechBaseRef.current = prompt.trim() ? `${prompt.trim()} ` : "";
    recognition.onresult = (event) => {
      const transcript = Array.from(event.results).map((result) => result[0]?.transcript ?? "").join("").trim();
      setPrompt(`${speechBaseRef.current}${transcript}`.trimStart());
    };
    recognition.onerror = (event) => {
      setListening(false);
      if (event.error !== "no-speech" && event.error !== "aborted") {
        setError(`Voice input stopped: ${event.error}. You can continue by typing.`);
      }
    };
    recognition.onend = () => setListening(false);
    speechRecognitionRef.current = recognition;
    try {
      recognition.start();
      setError("");
      setListening(true);
    } catch (caught) {
      speechRecognitionRef.current = null;
      setError(caught instanceof Error ? `Couldn't start voice input: ${caught.message}` : "Couldn't start voice input.");
    }
  };

  const toggleReadAloud = (message: Message) => {
    if (!window.speechSynthesis) {
      setError("Read aloud isn't supported in this browser.");
      return;
    }
    if (speakingMessageId === message.id) {
      window.speechSynthesis.cancel();
      setSpeakingMessageId("");
      return;
    }
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(message.content);
    utterance.onend = () => setSpeakingMessageId("");
    utterance.onerror = () => setSpeakingMessageId("");
    window.speechSynthesis.speak(utterance);
    setSpeakingMessageId(message.id);
  };

  const onComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void send();
    }
  };

  const visibleChats = chats.filter((chat) =>
    chat.title.toLocaleLowerCase().includes(search.toLocaleLowerCase())
  );
  const promptNeedsReview = needsActionReview(prompt);

  if (auth.isPending) return <main className="auth-page"><p>Loading your workspace…</p></main>;
  if (!user) return <AuthScreen onAuthenticated={() => void queryClient.invalidateQueries({ queryKey: ["auth"] })} />;

  return (
    <div className="app-shell">
      {sidebarOpen && (
        <aside className="sidebar">
          <div className="sidebar-top">
            <a className="brand" href="#" aria-label="FreeHand home">
              <span className="brand-mark"><Sparkles size={17} /></span>
              <span>FreeHand</span>
            </a>
            <button className="icon-button" aria-label="Close sidebar" onClick={() => setSidebarOpen(false)}>
              <PanelLeftClose size={18} />
            </button>
          </div>
          <button className="side-action active" onClick={createChat}><Plus size={17} /> New chat</button>
          <button className="side-action" onClick={() => setSearchOpen(true)}><Search size={17} /> Search chats <kbd>⌘ K</kbd></button>
          <div className="nav-label">Explore</div>
          <button className="side-action"><Image size={17} /> Images</button>
          <button className="side-action"><AudioLines size={17} /> Voice</button>
          <button className="side-action"><FileText size={17} /> Projects</button>
          {(user.role === "ADMIN" || user.role === "SUPER_ADMIN") && (
            <button className="side-action" onClick={() => setAdminOpen(true)}><ShieldCheck size={17} /> Admin dashboard</button>
          )}
          <div className="history-heading">
            <span>Your chats</span>
            <button className="icon-button" aria-label="Workspace options" onClick={() => setAccountMenuOpen((open) => !open)}><MoreHorizontal size={17} /></button>
          </div>
          <nav className="chat-list" aria-label="Chat history">
            {visibleChats.map((chat) => (
              <div className={`chat-row ${chat.id === activeChat?.id ? "selected" : ""}`} key={chat.id}>
                <button className="chat-link" onClick={() => setActiveChatId(chat.id)}>
                  <MessageSquare size={15} /><span>{chat.title}</span>
                </button>
                <button className="chat-options" aria-label={`Delete ${chat.title}`} title="Delete chat" onClick={() => void deleteChat(chat)}>
                  <MoreHorizontal size={15} />
                </button>
              </div>
            ))}
            {visibleChats.length === 0 && <p className="empty-search">No matching chats</p>}
          </nav>
          <button className="account-card" onClick={() => setAccountMenuOpen((open) => !open)} aria-expanded={accountMenuOpen}>
            <div className="avatar">{user.email.slice(0, 1).toUpperCase()}</div>
            <div className="account-copy"><strong>{user.email}</strong><span>{activeWorkspace?.name ?? "No workspace"}</span></div>
            <MoreHorizontal size={18} />
          </button>
          {accountMenuOpen && (
            <div className="workspace-menu">
              <strong>Workspaces</strong>
              {workspaces.map((workspace) => (
                <button key={workspace.id} className={workspace.id === activeWorkspace?.id ? "current" : ""} onClick={() => {
                  setActiveWorkspaceId(workspace.id);
                  setActiveChatId("");
                  setPendingMessages(null);
                  setAccountMenuOpen(false);
                }}>{workspace.name}</button>
              ))}
              <button onClick={() => void createWorkspace()}>+ Create workspace</button>
              {activeWorkspace?.role === "OWNER" && <>
                <button onClick={() => void renameWorkspace()}>Rename workspace</button>
                <button disabled={workspaces.length <= 1} onClick={() => void deleteWorkspace()}>Delete workspace</button>
              </>}
              <hr />
              {(user.role === "ADMIN" || user.role === "SUPER_ADMIN") && <button onClick={() => { setAdminOpen(true); setAccountMenuOpen(false); }}>Admin dashboard</button>}
              <button onClick={() => void signOut()}>Sign out</button>
            </div>
          )}
        </aside>
      )}

      <main className="main-panel">
        <header className="topbar">
          <div className="topbar-left">
            {!sidebarOpen && <button className="icon-button" aria-label="Open sidebar" onClick={() => setSidebarOpen(true)}><Menu size={19} /></button>}
            <button className="model-select" aria-label="Selected model">
              FreeHand <span className="model-muted">· Auto</span><ChevronDown size={15} />
            </button>
          </div>
          <div className="topbar-right">
            <span className="safety-indicator"><ShieldCheck size={14} /> Action review on</span>
            <span className={`connection ${health.isSuccess ? "online" : "offline"}`} title={health.isSuccess ? "API connected" : "API not connected"} />
            <button className="icon-button theme-toggle" aria-label={`Switch to ${darkMode ? "light" : "dark"} theme`} onClick={() => setDarkMode((value) => !value)}>
              {darkMode ? <Sun size={18} /> : <Moon size={18} />}
            </button>
            <button className="share-button"><ArrowDown size={15} /> Share</button>
            <button className="avatar small" aria-label="Open account menu" onClick={() => { setSidebarOpen(true); setAccountMenuOpen((open) => !open); }}>{user.email.slice(0, 1).toUpperCase()}</button>
          </div>
        </header>

        <section className={`conversation ${messages.length === 0 ? "empty-conversation" : ""}`} aria-label="Conversation">
          {screenStream && (
            <section className="screen-preview" aria-label="Live screen view">
              <div className="screen-preview-heading">
                <span className="live-dot" /> Live screen view
                <button type="button" className="screen-stop" onClick={() => void toggleScreenShare()}><X size={14} /> Stop sharing</button>
              </div>
              <video ref={screenVideoRef} autoPlay muted playsInline aria-label="Shared screen preview" />
              <p>Your screen is previewed locally in this tab. FreeHand doesn't record or upload this video.</p>
            </section>
          )}
          {messages.length === 0 ? (
            <div className="welcome">
              <div className="welcome-icon"><Sparkles size={25} /></div>
              <p className="eyebrow">YOUR AI WORKSPACE</p>
              <h1>What can I help with?</h1>
              <p className="welcome-subtitle">A clear thought is a great place to start.</p>
              <div className="suggestions">
                <button onClick={() => void send("Help me plan my week with a simple, realistic schedule.")}><span className="suggestion-icon blue"><Command size={17} /></span><span><strong>Plan my week</strong><small>Make a schedule that works</small></span><ArrowUp size={15} /></button>
                <button onClick={() => void send("Explain a complex topic to me in simple terms.")}><span className="suggestion-icon violet"><Sparkles size={17} /></span><span><strong>Explain something</strong><small>Make a difficult idea click</small></span><ArrowUp size={15} /></button>
                <button onClick={() => void send("Help me write a polished email. Ask me for the context you need.")}><span className="suggestion-icon amber"><FileText size={17} /></span><span><strong>Write something</strong><small>Start a draft from scratch</small></span><ArrowUp size={15} /></button>
              </div>
              <div className="feature-notes">
                <span><Mic size={14} /> Speak or type</span>
                <span><Monitor size={14} /> Share your screen</span>
                <span><ShieldCheck size={14} /> Review sensitive requests</span>
              </div>
            </div>
          ) : (
            <div className="message-list">
              {messages.map((message) => (
                <article className={`message ${message.role}`} key={message.id}>
                  {message.role === "assistant" && <div className="assistant-avatar"><Sparkles size={15} /></div>}
                  <div className="message-body">
                    <div className="message-author">{message.role === "user" ? "You" : "FreeHand"}</div>
                    <p className="message-content">{message.content || (streaming ? <span className="typing-indicator"><i /><i /><i /></span> : "")}</p>
                    {message.role === "assistant" && message.content && (
                      <div className="message-actions">
                        <button aria-label="Copy response" onClick={() => { void navigator.clipboard.writeText(message.content); setCopiedId(message.id); window.setTimeout(() => setCopiedId(""), 1200); }}>
                          {copiedId === message.id ? <Check size={15} /> : <Copy size={15} />}{copiedId === message.id ? "Copied" : "Copy"}
                        </button>
                        <button aria-label={speakingMessageId === message.id ? "Stop reading aloud" : "Read response aloud"} onClick={() => toggleReadAloud(message)}>
                          <AudioLines size={15} /> {speakingMessageId === message.id ? "Stop reading" : "Read aloud"}
                        </button>
                      </div>
                    )}
                  </div>
                </article>
              ))}
              <div ref={bottomRef} />
            </div>
          )}
        </section>

        <footer className="composer-area">
          {error && <div className="error-banner" role="alert"><span>{error}</span><button aria-label="Dismiss error" onClick={() => setError("")}><X size={15} /></button></div>}
          {listening && <div className="voice-status" role="status"><span className="live-dot" /> Listening… Speak naturally, then press the mic to stop.</div>}
          {promptNeedsReview && <div className="review-hint" role="status"><ShieldCheck size={14} /> We’ll ask you to review this request before sending.</div>}
          <form className="composer" onSubmit={submit}>
            <textarea
              ref={textareaRef}
              value={prompt}
              onChange={(event) => {
                setPrompt(event.target.value);
                event.target.style.height = "auto";
                event.target.style.height = `${Math.min(event.target.scrollHeight, 192)}px`;
              }}
              onKeyDown={onComposerKeyDown}
              placeholder="Message FreeHand"
              rows={1}
              maxLength={20_000}
              aria-label="Message FreeHand"
              disabled={streaming}
            />
            <div className="composer-tools">
              <div className="composer-left">
                <button type="button" className="attach-button" aria-label="Attach files"><Plus size={19} /></button>
                <button type="button" className={`tool-button screen-toggle ${screenStream ? "selected" : ""}`} onClick={() => void toggleScreenShare()} aria-pressed={Boolean(screenStream)}>
                  <Monitor size={15} /> {screenStream ? "Screen live" : "View screen"}
                </button>
              </div>
              <div className="composer-right">
                <span className="char-count">{prompt.length > 0 ? `${prompt.length}/20000` : ""}</span>
                <button type="button" className={`tool-button ${autoSpeak ? "selected" : ""}`} aria-pressed={autoSpeak} onClick={() => { if (!window.speechSynthesis) { setError("Voice replies are not supported in this browser."); return; } const next = !autoSpeakRef.current; autoSpeakRef.current = next; setAutoSpeak(next); if (!next) { window.speechSynthesis.cancel(); setSpeakingMessageId(""); } }}>Voice replies {autoSpeak ? "on" : "off"}</button>
                <button type="button" className={`voice-button ${listening ? "listening" : ""}`} aria-label={listening ? "Stop voice input" : "Start voice input"} aria-pressed={listening} onClick={toggleListening} disabled={streaming}>
                  {listening ? <AudioLines size={17} /> : <Mic size={17} />}
                </button>
                {streaming ? (
                  <button type="button" className="send-button stop-button" aria-label="Stop generating" onClick={() => abortRef.current?.abort()}><span /></button>
                ) : (
                  <button type="submit" className="send-button" aria-label="Send message" disabled={!prompt.trim()}><ArrowUp size={18} /></button>
                )}
              </div>
            </div>
          </form>
          <p className="disclaimer">FreeHand can make mistakes. Check important information. Screen view stays local; browser voice recognition may process audio according to your browser's privacy settings.</p>
        </footer>
      </main>

      {pendingPrompt && (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setPendingPrompt(""); }}>
          <section className="review-modal" role="dialog" aria-modal="true" aria-labelledby="review-title">
            <div className="review-icon"><ShieldCheck size={21} /></div>
            <h2 id="review-title">Review before sending</h2>
            <p>This request may involve an external or hard-to-undo action. Check the wording before sharing it with FreeHand. Nothing will happen unless you choose to continue.</p>
            <blockquote>{pendingPrompt}</blockquote>
            <div className="review-actions">
              <button type="button" className="review-cancel" onClick={() => setPendingPrompt("")}>Go back</button>
              <button type="button" className="review-confirm" onClick={() => { const text = pendingPrompt; setPendingPrompt(""); void send(text, true); }}>Send to FreeHand</button>
            </div>
          </section>
        </div>
      )}

      {searchOpen && (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setSearchOpen(false); }}>
          <section className="search-modal" role="dialog" aria-modal="true" aria-label="Search chats">
            <div className="search-input-wrap"><Search size={18} /><input autoFocus placeholder="Search your chats" value={search} onChange={(event) => setSearch(event.target.value)} /><kbd>ESC</kbd><button className="icon-button" aria-label="Close search" onClick={() => setSearchOpen(false)}><X size={17} /></button></div>
            <div className="search-results">
              {visibleChats.map((chat) => <button key={chat.id} onClick={() => { setActiveChatId(chat.id); setSearchOpen(false); }}><MessageSquare size={16} /><span>{chat.title}</span></button>)}
              {visibleChats.length === 0 && <p>Search your conversation history by title.</p>}
            </div>
            <div className="search-foot"><span><kbd>↑</kbd><kbd>↓</kbd> to navigate</span><span><kbd>↵</kbd> to select</span></div>
          </section>
        </div>
      )}
      {adminOpen && <AdminDashboard user={user} onClose={() => setAdminOpen(false)} />}
    </div>
  );
}
