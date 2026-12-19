import { useQuery } from "@tanstack/react-query";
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
import { FormEvent, KeyboardEvent, useEffect, useRef, useState } from "react";
import { create } from "zustand";

type Message = { id: string; role: "user" | "assistant"; content: string };
type Chat = { id: string; title: string; messages: Message[] };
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
type ChatState = {
  chats: Chat[];
  activeChatId: string;
  addMessage: (message: Message) => void;
  createChat: () => void;
  setAssistantText: (id: string, content: string) => void;
};

const createEmptyChat = (): Chat => ({ id: crypto.randomUUID(), title: "New chat", messages: [] });

const useChatStore = create<ChatState>((set) => {
  const initialChat = createEmptyChat();
  return {
    chats: [initialChat],
    activeChatId: initialChat.id,
    addMessage: (message) =>
      set((state) => ({
        chats: state.chats.map((chat) => {
          if (chat.id !== state.activeChatId) return chat;
          const messages = [...chat.messages, message];
          const title = chat.title === "New chat" && message.role === "user"
            ? message.content.slice(0, 38)
            : chat.title;
          return { ...chat, title, messages };
        })
      })),
    createChat: () => {
      const chat = createEmptyChat();
      set((state) => ({ chats: [chat, ...state.chats], activeChatId: chat.id }));
    },
    setAssistantText: (id, content) =>
      set((state) => ({
        chats: state.chats.map((chat) => ({
          ...chat,
          messages: chat.messages.map((message) =>
            message.id === id ? { ...message, content } : message
          )
        }))
      }))
  };
});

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

export default function App() {
  const chats = useChatStore((state) => state.chats);
  const activeChatId = useChatStore((state) => state.activeChatId);
  const addMessage = useChatStore((state) => state.addMessage);
  const createChat = useChatStore((state) => state.createChat);
  const setAssistantText = useChatStore((state) => state.setAssistantText);
  const activeChat = chats.find((chat) => chat.id === activeChatId) ?? chats[0];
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
  const abortRef = useRef<AbortController | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const screenVideoRef = useRef<HTMLVideoElement>(null);
  const speechRecognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const speechBaseRef = useRef("");
  const health = useQuery({
    queryKey: ["api-health"],
    queryFn: async () => {
      const response = await fetch("/api/health");
      if (!response.ok) throw new Error("API unavailable");
      return response.json() as Promise<{ status: string }>;
      },
    refetchInterval: 30_000
  });

  useEffect(() => {
    document.documentElement.dataset.theme = darkMode ? "dark" : "light";
    localStorage.setItem("freehand-theme", darkMode ? "dark" : "light");
    localStorage.removeItem("mygpt-theme");
  }, [darkMode]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: streaming ? "smooth" : "instant" });
  }, [activeChat.messages, streaming]);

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

  const send = async (text = prompt, reviewed = false) => {
    const content = text.trim();
    if (!content || streaming) return;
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
    const userMessage: Message = { id: crypto.randomUUID(), role: "user", content };
    const assistantId = crypto.randomUUID();
    const history = [...activeChat.messages, userMessage];
    addMessage(userMessage);
    addMessage({ id: assistantId, role: "assistant", content: "" });
    const controller = new AbortController();
    abortRef.current = controller;
    setStreaming(true);

    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages: history.map(({ role, content: message }) => ({ role, content: message })) }),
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
          setAssistantText(assistantId, output);
        } else if (event.event === "error") {
          throw new Error(typeof event.data.message === "string" ? event.data.message : "The model stream failed.");
        }
      }
      if (!output) setAssistantText(assistantId, "The model returned an empty response.");
    } catch (caught) {
      if (caught instanceof DOMException && caught.name === "AbortError") {
        return;
      }
      const message = caught instanceof Error ? caught.message : "Something went wrong while generating a response.";
      setError(message);
      setAssistantText(assistantId, "I couldn't finish that response. Please check the model connection and try again.");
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
          <div className="history-heading"><span>Your chats</span><MoreHorizontal size={17} /></div>
          <nav className="chat-list" aria-label="Chat history">
            {visibleChats.map((chat) => (
              <button
                key={chat.id}
                className={`chat-link ${chat.id === activeChatId ? "selected" : ""}`}
                onClick={() => useChatStore.setState({ activeChatId: chat.id })}
              >
                <MessageSquare size={15} /><span>{chat.title}</span>
              </button>
            ))}
            {visibleChats.length === 0 && <p className="empty-search">No matching chats</p>}
          </nav>
          <div className="account-card">
            <div className="avatar">M</div>
            <div className="account-copy"><strong>My workspace</strong><span>Personal</span></div>
            <MoreHorizontal size={18} />
          </div>
        </aside>
      )}

      <main className="main-panel">
        <header className="topbar">
          <div className="topbar-left">
            {!sidebarOpen && <button className="icon-button" aria-label="Open sidebar" onClick={() => setSidebarOpen(true)}><Menu size={19} /></button>}
            <button className="model-select"             aria-label="Selected model">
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
            <button className="avatar small">M</button>
          </div>
        </header>

        <section className={`conversation ${activeChat.messages.length === 0 ? "empty-conversation" : ""}`} aria-label="Conversation">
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
          {activeChat.messages.length === 0 ? (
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
              {activeChat.messages.map((message) => (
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
              {visibleChats.map((chat) => <button key={chat.id} onClick={() => { useChatStore.setState({ activeChatId: chat.id }); setSearchOpen(false); }}><MessageSquare size={16} /><span>{chat.title}</span></button>)}
              {visibleChats.length === 0 && <p>Search your conversation history by title.</p>}
            </div>
            <div className="search-foot"><span><kbd>↑</kbd><kbd>↓</kbd> to navigate</span><span><kbd>↵</kbd> to select</span></div>
          </section>
        </div>
      )}
    </div>
  );
}
