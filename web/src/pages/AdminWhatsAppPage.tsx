import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  AlertCircle,
  ArrowLeft,
  Bot,
  Check,
  CheckCheck,
  KeyRound,
  Lock,
  LogOut,
  MessageSquare,
  Paperclip,
  Phone,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  UserCheck,
  X,
} from 'lucide-react';
import { auth, googleProvider } from '../firebase';

const API_BASE =
  (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_BASE_URL || '';

const ADMIN_KEY_STORAGE_KEY = 'nexora_wa_admin_key_v1';

interface WhatsAppThread {
  id: string;
  phoneDigits: string;
  phoneE164: string;
  displayName: string;
  email?: string;
  userUid?: string;
  lastMessageText: string;
  lastMessageDirection: 'INBOUND' | 'OUTBOUND';
  lastMessageSenderKind: 'USER' | 'AI' | 'ADMIN';
  lastMessageAt: string;
  unreadCount: number;
  aiPaused: boolean;
  updatedAt: string;
}

interface WhatsAppInboxMessage {
  id: string;
  phoneDigits: string;
  phoneE164: string;
  direction: 'INBOUND' | 'OUTBOUND';
  senderKind: 'USER' | 'AI' | 'ADMIN';
  senderName?: string;
  messageType: string;
  text: string;
  fileName?: string;
  externalMessageId?: string;
  status: 'RECEIVED' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED';
  createdAt: string;
}

type ThreadFilter = 'ALL' | 'UNREAD' | 'PAUSED';

const CHAT_DOODLE_BG = `url("data:image/svg+xml,%3Csvg width='120' height='120' viewBox='0 0 120 120' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='none' stroke='%238696a0' stroke-opacity='0.06' stroke-width='1.3'%3E%3Ccircle cx='22' cy='24' r='9'/%3E%3Cpath d='M78 16h24v18H84l-6 5z'/%3E%3Cpath d='M18 82l12-10 10 12-12 10z'/%3E%3Cpath d='M72 78c8-10 22-10 30 0'/%3E%3Ccircle cx='58' cy='54' r='4'/%3E%3C/g%3E%3C/svg%3E")`;

function getInitials(name: string, phone: string): string {
  const clean = (name || '').trim();
  if (clean && !clean.startsWith('+')) {
    const parts = clean.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) return `${parts[0]![0]}${parts[1]![0]}`.toUpperCase();
    return clean.slice(0, 2).toUpperCase();
  }
  const digits = phone.replace(/\D/g, '');
  return digits.slice(-2) || 'WA';
}

function getAvatarColor(seed: string): string {
  const palette = ['#00a884', '#0284c7', '#7c3aed', '#d97706', '#059669', '#db2777', '#4f46e5'];
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return palette[hash % palette.length] || '#00a884';
}

function formatSidebarTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const isSameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (isSameDay) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate()
  ) {
    return 'Yesterday';
  }
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
}

function formatBubbleTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

function formatDateBadge(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Recent';
  const now = new Date();
  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();
  if (sameDay(d, now)) return 'Today';
  const yest = new Date(now);
  yest.setDate(now.getDate() - 1);
  if (sameDay(d, yest)) return 'Yesterday';
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}

function renderFormattedWhatsAppLine(line: string, keyPrefix: string): React.ReactNode {
  const tokenRegex = /(\*[^*\n]+\*|`[^`\n]+`|_[^_\n]+_|https?:\/\/[^\s)]+)/g;
  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let tokenIdx = 0;

  while ((match = tokenRegex.exec(line)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(line.slice(lastIndex, match.index));
    }
    const token = match[0]!;
    if (token.startsWith('*') && token.endsWith('*') && token.length > 2) {
      nodes.push(
        <strong key={`${keyPrefix}-b-${tokenIdx}`} style={{ fontWeight: 700, color: '#f1f5f9' }}>
          {token.slice(1, -1)}
        </strong>,
      );
    } else if (token.startsWith('`') && token.endsWith('`') && token.length > 2) {
      nodes.push(
        <code
          key={`${keyPrefix}-c-${tokenIdx}`}
          style={{
            background: 'rgba(11, 20, 26, 0.55)',
            padding: '1px 6px',
            borderRadius: '4px',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
            fontSize: '0.88em',
            color: '#7dd3fc',
          }}
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('_') && token.endsWith('_') && token.length > 2) {
      nodes.push(
        <em key={`${keyPrefix}-i-${tokenIdx}`} style={{ fontStyle: 'italic', color: '#cbd5e1' }}>
          {token.slice(1, -1)}
        </em>,
      );
    } else if (/^https?:\/\//i.test(token)) {
      nodes.push(
        <a
          key={`${keyPrefix}-u-${tokenIdx}`}
          href={token}
          target="_blank"
          rel="noopener noreferrer"
          style={{ color: '#53bdeb', textDecoration: 'underline', wordBreak: 'break-all' }}
        >
          {token}
        </a>,
      );
    } else {
      nodes.push(token);
    }
    lastIndex = match.index + token.length;
    tokenIdx += 1;
  }

  if (lastIndex < line.length) {
    nodes.push(line.slice(lastIndex));
  }
  return nodes.length > 0 ? nodes : line;
}

function renderMessageBody(text: string): React.ReactNode {
  const lines = String(text || '').split('\n');
  return lines.map((line, idx) => {
    const trimmed = line.trim();
    if (/^[─━]{4,}$/.test(trimmed)) {
      return (
        <div
          key={`hr-${idx}`}
          style={{
            height: '1px',
            background: 'rgba(255, 255, 255, 0.12)',
            margin: '6px 0',
          }}
        />
      );
    }
    if (trimmed.startsWith('> ')) {
      return (
        <div
          key={`bq-${idx}`}
          style={{
            borderLeft: '3px solid #00a884',
            paddingLeft: '8px',
            margin: '3px 0',
            color: '#d1d7db',
          }}
        >
          {renderFormattedWhatsAppLine(trimmed.slice(2), `bq-${idx}`)}
        </div>
      );
    }
    return (
      <div key={`ln-${idx}`} style={{ minHeight: trimmed ? undefined : '10px' }}>
        {renderFormattedWhatsAppLine(line, `ln-${idx}`)}
      </div>
    );
  });
}

export const AdminWhatsAppPage: React.FC = () => {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [adminApiKey, setAdminApiKey] = useState<string>(() => {
    try {
      return sessionStorage.getItem(ADMIN_KEY_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });
  const [manualKeyInput, setManualKeyInput] = useState('');
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [showKeyForm, setShowKeyForm] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [authorized, setAuthorized] = useState(false);

  const [threads, setThreads] = useState<WhatsAppThread[]>([]);
  const [businessNumber, setBusinessNumber] = useState('+27 10 510 2699');
  const [selectedPhone, setSelectedPhone] = useState<string | null>(null);
  const [activeThread, setActiveThread] = useState<WhatsAppThread | null>(null);
  const [messages, setMessages] = useState<WhatsAppInboxMessage[]>([]);
  const [loadingThreads, setLoadingThreads] = useState(false);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [sending, setSending] = useState(false);
  const [togglingAi, setTogglingAi] = useState(false);
  const [composerText, setComposerText] = useState('');
  const [pauseAiOnSend, setPauseAiOnSend] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<ThreadFilter>('ALL');
  const [actionError, setActionError] = useState<string | null>(null);

  const [showNewChatModal, setShowNewChatModal] = useState(false);
  const [newChatPhone, setNewChatPhone] = useState('');
  const [isCompactViewport, setIsCompactViewport] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth <= 860 : false,
  );

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const prevMsgCountRef = useRef<number>(0);

  // Prevent search engine indexing on hidden admin route
  useEffect(() => {
    document.title = 'WhatsApp Console · Nexora Admin';
    const existing = document.querySelector('meta[name="robots"]');
    const meta = existing || document.createElement('meta');
    meta.setAttribute('name', 'robots');
    meta.setAttribute('content', 'noindex, nofollow');
    if (!existing) document.head.appendChild(meta);
    return () => {
      if (!existing && meta.parentNode) meta.parentNode.removeChild(meta);
    };
  }, []);

  useEffect(() => {
    const onResize = () => setIsCompactViewport(window.innerWidth <= 860);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => {
      setFirebaseUser(u);
      setAuthReady(true);
      setAuthError(null);
    });
    return () => unsub();
  }, []);

  const buildAuthHeaders = useCallback(async (): Promise<Record<string, string>> => {
    if (adminApiKey.trim()) {
      return { 'x-admin-api-key': adminApiKey.trim() };
    }
    if (firebaseUser) {
      const token = await firebaseUser.getIdToken();
      return { Authorization: `Bearer ${token}` };
    }
    return {};
  }, [adminApiKey, firebaseUser]);

  const fetchThreads = useCallback(
    async (silent = false) => {
      if (!firebaseUser && !adminApiKey.trim()) {
        setAuthorized(false);
        return;
      }
      if (!silent) setLoadingThreads(true);
      try {
        const headers = await buildAuthHeaders();
        const res = await fetch(`${API_BASE}/api/v1/admin/whatsapp/threads`, { headers });
        if (res.status === 401 || res.status === 403) {
          setAuthorized(false);
          const json = (await res.json().catch(() => null)) as { message?: string } | null;
          setAuthError(
            json?.message ||
              (firebaseUser
                ? `Signed in as ${firebaseUser.email}, which is not on the Nexora Admin allowlist.`
                : 'Invalid administrative credentials.'),
          );
          return;
        }
        const json = (await res.json()) as {
          ok?: boolean;
          data?: { threads: WhatsAppThread[]; businessNumber?: string };
        };
        if (json?.ok && json.data) {
          setAuthorized(true);
          setAuthError(null);
          setThreads(json.data.threads || []);
          if (json.data.businessNumber) setBusinessNumber(json.data.businessNumber);
        }
      } catch {
        if (!silent) setActionError('Could not reach backend WhatsApp inbox service.');
      } finally {
        if (!silent) setLoadingThreads(false);
      }
    },
    [adminApiKey, buildAuthHeaders, firebaseUser],
  );

  const fetchMessages = useCallback(
    async (phoneDigits: string, silent = false, markRead = true) => {
      if (!phoneDigits || !authorized) return;
      if (!silent) setLoadingMessages(true);
      try {
        const headers = await buildAuthHeaders();
        const res = await fetch(
          `${API_BASE}/api/v1/admin/whatsapp/threads/${encodeURIComponent(phoneDigits)}/messages?markRead=${markRead ? 'true' : 'false'}`,
          { headers },
        );
        if (!res.ok) return;
        const json = (await res.json()) as {
          ok?: boolean;
          data?: { thread: WhatsAppThread; messages: WhatsAppInboxMessage[] };
        };
        if (json?.ok && json.data) {
          setActiveThread(json.data.thread);
          setMessages(json.data.messages || []);
          if (markRead) {
            setThreads((prev) =>
              prev.map((t) =>
                t.phoneDigits === phoneDigits ? { ...t, unreadCount: 0 } : t,
              ),
            );
          }
        }
      } catch {
        // silent poll failure is non-fatal
      } finally {
        if (!silent) setLoadingMessages(false);
      }
    },
    [authorized, buildAuthHeaders],
  );

  useEffect(() => {
    if (!authReady) return;
    if (firebaseUser || adminApiKey.trim()) {
      void fetchThreads(false);
    } else {
      setAuthorized(false);
      setThreads([]);
    }
  }, [authReady, firebaseUser, adminApiKey, fetchThreads]);

  useEffect(() => {
    if (!selectedPhone || !authorized) {
      setActiveThread(null);
      setMessages([]);
      return;
    }
    prevMsgCountRef.current = 0;
    void fetchMessages(selectedPhone, false, true);
  }, [selectedPhone, authorized, fetchMessages]);

  // Live 4-second polling while tab is visible
  useEffect(() => {
    if (!authorized) return;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void fetchThreads(true);
      if (selectedPhone) {
        void fetchMessages(selectedPhone, true, true);
      }
    }, 4000);
    return () => window.clearInterval(timer);
  }, [authorized, selectedPhone, fetchThreads, fetchMessages]);

  // Auto-scroll when new messages arrive
  useEffect(() => {
    if (messages.length !== prevMsgCountRef.current) {
      prevMsgCountRef.current = messages.length;
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages]);

  const handleGoogleLogin = async () => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err: any) {
      setAuthError(err?.message || 'Google sign-in cancelled.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleEmailLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!emailInput.trim() || !passwordInput) return;
    setAuthBusy(true);
    setAuthError(null);
    try {
      await signInWithEmailAndPassword(auth, emailInput.trim(), passwordInput);
    } catch (err: any) {
      setAuthError(err?.message || 'Invalid email or password.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleApiKeyUnlock = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = manualKeyInput.trim();
    if (!cleaned) return;
    try {
      sessionStorage.setItem(ADMIN_KEY_STORAGE_KEY, cleaned);
    } catch {
      // ignore storage errors
    }
    setAdminApiKey(cleaned);
    setAuthError(null);
  };

  const handleLogout = async () => {
    try {
      sessionStorage.removeItem(ADMIN_KEY_STORAGE_KEY);
    } catch {
      // ignore
    }
    setAdminApiKey('');
    setAuthorized(false);
    setThreads([]);
    setSelectedPhone(null);
    if (firebaseUser) {
      await signOut(auth).catch(() => undefined);
    }
  };

  const handleSendReply = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!selectedPhone || !composerText.trim() || sending) return;
    const textToSend = composerText.trim();
    setSending(true);
    setActionError(null);

    try {
      const headers = {
        ...(await buildAuthHeaders()),
        'Content-Type': 'application/json',
      };
      const res = await fetch(
        `${API_BASE}/api/v1/admin/whatsapp/threads/${encodeURIComponent(selectedPhone)}/send`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            text: textToSend,
            pauseAi: pauseAiOnSend ? true : undefined,
          }),
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
        data?: { thread?: WhatsAppThread };
      } | null;

      if (!res.ok || !json?.ok) {
        setActionError(json?.message || 'Failed to deliver WhatsApp message via Meta Cloud API.');
        return;
      }

      setComposerText('');
      if (json.data?.thread) setActiveThread(json.data.thread);
      await Promise.all([fetchMessages(selectedPhone, true, true), fetchThreads(true)]);
    } catch (err: any) {
      setActionError(err?.message || 'Network error sending WhatsApp message.');
    } finally {
      setSending(false);
    }
  };

  const handleToggleAiMode = async () => {
    if (!selectedPhone || !activeThread || togglingAi) return;
    const nextPaused = !activeThread.aiPaused;
    setTogglingAi(true);
    setActionError(null);
    try {
      const headers = {
        ...(await buildAuthHeaders()),
        'Content-Type': 'application/json',
      };
      const res = await fetch(
        `${API_BASE}/api/v1/admin/whatsapp/threads/${encodeURIComponent(selectedPhone)}/ai-mode`,
        {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ aiPaused: nextPaused }),
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { thread: WhatsAppThread };
      } | null;
      if (json?.ok && json.data?.thread) {
        setActiveThread(json.data.thread);
        setThreads((prev) =>
          prev.map((t) => (t.phoneDigits === selectedPhone ? json.data!.thread : t)),
        );
      }
    } catch {
      setActionError('Failed to toggle AI auto-reply state.');
    } finally {
      setTogglingAi(false);
    }
  };

  const handleStartNewChat = (e: React.FormEvent) => {
    e.preventDefault();
    const digits = newChatPhone.replace(/\D/g, '');
    if (digits.length < 7) return;
    setShowNewChatModal(false);
    setNewChatPhone('');
    setSelectedPhone(digits);
    if (!threads.some((t) => t.phoneDigits === digits)) {
      const now = new Date().toISOString();
      setThreads((prev) => [
        {
          id: digits,
          phoneDigits: digits,
          phoneE164: `+${digits}`,
          displayName: `+${digits}`,
          lastMessageText: '',
          lastMessageDirection: 'OUTBOUND',
          lastMessageSenderKind: 'ADMIN',
          lastMessageAt: now,
          unreadCount: 0,
          aiPaused: true,
          updatedAt: now,
        },
        ...prev,
      ]);
    }
  };

  const filteredThreads = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return threads.filter((t) => {
      if (filterMode === 'UNREAD' && t.unreadCount <= 0) return false;
      if (filterMode === 'PAUSED' && !t.aiPaused) return false;
      if (!q) return true;
      return (
        t.displayName.toLowerCase().includes(q) ||
        t.phoneE164.toLowerCase().includes(q) ||
        t.phoneDigits.includes(q) ||
        (t.email || '').toLowerCase().includes(q) ||
        t.lastMessageText.toLowerCase().includes(q)
      );
    });
  }, [threads, filterMode, searchQuery]);

  const totalUnread = useMemo(
    () => threads.reduce((acc, t) => acc + (t.unreadCount || 0), 0),
    [threads],
  );

  if (!authReady || (authReady && !authorized)) {
    return (
      <div
        style={{
          minHeight: '100vh',
          background: '#0b141a',
          color: '#e9edef',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '24px',
          fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
        }}
      >
        <div
          style={{
            width: '100%',
            maxWidth: '430px',
            background: '#111b21',
            border: '1px solid #222e35',
            borderRadius: '16px',
            padding: '28px',
            boxShadow: '0 24px 60px rgba(0,0,0,0.55)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '16px' }}>
            <div
              style={{
                width: '44px',
                height: '44px',
                borderRadius: '12px',
                background: 'rgba(0, 168, 132, 0.16)',
                border: '1px solid rgba(0, 168, 132, 0.4)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#00a884',
              }}
            >
              <Lock size={20} />
            </div>
            <div>
              <div style={{ fontSize: '18px', fontWeight: 700, color: '#e9edef' }}>
                Nexora WhatsApp Console
              </div>
              <div style={{ fontSize: '12px', color: '#8696a0' }}>
                Restricted Administrative Inbox · {businessNumber}
              </div>
            </div>
          </div>

          {!authReady ? (
            <div style={{ padding: '24px 0', textAlign: 'center', color: '#8696a0', fontSize: '14px' }}>
              Verifying administrative session…
            </div>
          ) : (
            <>
              {authError && (
                <div
                  style={{
                    background: 'rgba(239, 68, 68, 0.12)',
                    border: '1px solid rgba(239, 68, 68, 0.35)',
                    color: '#fca5a5',
                    borderRadius: '10px',
                    padding: '10px 12px',
                    fontSize: '13px',
                    marginBottom: '16px',
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: '8px',
                  }}
                >
                  <ShieldAlert size={16} style={{ flexShrink: 0, marginTop: '2px' }} />
                  <span>{authError}</span>
                </div>
              )}

              {firebaseUser ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  <div
                    style={{
                      background: '#202c33',
                      borderRadius: '10px',
                      padding: '12px 14px',
                      fontSize: '13px',
                      color: '#d1d7db',
                    }}
                  >
                    Signed in as <strong>{firebaseUser.email}</strong>
                  </div>
                  <button
                    type="button"
                    onClick={() => void fetchThreads(false)}
                    style={{
                      width: '100%',
                      padding: '11px 16px',
                      borderRadius: '10px',
                      border: 'none',
                      background: '#00a884',
                      color: '#0b141a',
                      fontWeight: 700,
                      fontSize: '14px',
                      cursor: 'pointer',
                    }}
                  >
                    Retry Verification
                  </button>
                  <button
                    type="button"
                    onClick={handleLogout}
                    style={{
                      width: '100%',
                      padding: '10px 16px',
                      borderRadius: '10px',
                      border: '1px solid #2a3942',
                      background: 'transparent',
                      color: '#e9edef',
                      fontWeight: 600,
                      fontSize: '13px',
                      cursor: 'pointer',
                    }}
                  >
                    Sign Out & Switch Account
                  </button>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  <button
                    type="button"
                    disabled={authBusy}
                    onClick={handleGoogleLogin}
                    style={{
                      width: '100%',
                      padding: '11px 16px',
                      borderRadius: '10px',
                      border: 'none',
                      background: '#00a884',
                      color: '#0b141a',
                      fontWeight: 700,
                      fontSize: '14px',
                      cursor: authBusy ? 'not-allowed' : 'pointer',
                    }}
                  >
                    {authBusy ? 'Signing in…' : 'Continue with Admin Google Account'}
                  </button>

                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '10px',
                      color: '#8696a0',
                      fontSize: '12px',
                      margin: '4px 0',
                    }}
                  >
                    <div style={{ flex: 1, height: '1px', background: '#222e35' }} />
                    <span>or email login</span>
                    <div style={{ flex: 1, height: '1px', background: '#222e35' }} />
                  </div>

                  <form
                    onSubmit={handleEmailLogin}
                    style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}
                  >
                    <input
                      type="email"
                      placeholder="Admin email"
                      value={emailInput}
                      onChange={(e) => setEmailInput(e.target.value)}
                      required
                      style={{
                        padding: '10px 12px',
                        borderRadius: '10px',
                        border: '1px solid #2a3942',
                        background: '#202c33',
                        color: '#e9edef',
                        fontSize: '14px',
                        outline: 'none',
                      }}
                    />
                    <input
                      type="password"
                      placeholder="Password"
                      value={passwordInput}
                      onChange={(e) => setPasswordInput(e.target.value)}
                      required
                      style={{
                        padding: '10px 12px',
                        borderRadius: '10px',
                        border: '1px solid #2a3942',
                        background: '#202c33',
                        color: '#e9edef',
                        fontSize: '14px',
                        outline: 'none',
                      }}
                    />
                    <button
                      type="submit"
                      disabled={authBusy}
                      style={{
                        padding: '10px 16px',
                        borderRadius: '10px',
                        border: '1px solid #00a884',
                        background: 'rgba(0, 168, 132, 0.14)',
                        color: '#00a884',
                        fontWeight: 700,
                        fontSize: '14px',
                        cursor: authBusy ? 'not-allowed' : 'pointer',
                      }}
                    >
                      Sign In with Email
                    </button>
                  </form>
                </div>
              )}

              <div style={{ marginTop: '16px', borderTop: '1px solid #222e35', paddingTop: '12px' }}>
                <button
                  type="button"
                  onClick={() => setShowKeyForm((v) => !v)}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: '#8696a0',
                    fontSize: '12px',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    padding: 0,
                  }}
                >
                  <KeyRound size={13} />
                  {showKeyForm ? 'Hide Admin API Key unlock' : 'Use Admin API Key instead'}
                </button>
                {showKeyForm && (
                  <form
                    onSubmit={handleApiKeyUnlock}
                    style={{ display: 'flex', gap: '8px', marginTop: '10px' }}
                  >
                    <input
                      type="password"
                      placeholder="x-admin-api-key"
                      value={manualKeyInput}
                      onChange={(e) => setManualKeyInput(e.target.value)}
                      style={{
                        flex: 1,
                        padding: '9px 11px',
                        borderRadius: '8px',
                        border: '1px solid #2a3942',
                        background: '#202c33',
                        color: '#e9edef',
                        fontSize: '13px',
                        outline: 'none',
                      }}
                    />
                    <button
                      type="submit"
                      style={{
                        padding: '9px 14px',
                        borderRadius: '8px',
                        border: 'none',
                        background: '#00a884',
                        color: '#0b141a',
                        fontWeight: 700,
                        fontSize: '13px',
                        cursor: 'pointer',
                      }}
                    >
                      Unlock
                    </button>
                  </form>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    );
  }

  const showSidebarPane = !isCompactViewport || !selectedPhone;
  const showChatPane = !isCompactViewport || Boolean(selectedPhone);

  return (
    <div
      style={{
        height: '100vh',
        width: '100vw',
        background: '#0b141a',
        color: '#e9edef',
        display: 'flex',
        overflow: 'hidden',
        fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      }}
    >
      {/* Left Sidebar: Chat List */}
      {showSidebarPane && (
        <aside
          style={{
            width: isCompactViewport ? '100%' : '370px',
            minWidth: isCompactViewport ? undefined : '320px',
            background: '#111b21',
            borderRight: '1px solid #222e35',
            display: 'flex',
            flexDirection: 'column',
            height: '100%',
          }}
        >
          {/* Sidebar Header */}
          <div
            style={{
              height: '62px',
              padding: '0 16px',
              background: '#202c33',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              borderBottom: '1px solid #222e35',
              flexShrink: 0,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <div
                style={{
                  width: '38px',
                  height: '38px',
                  borderRadius: '50%',
                  background: '#00a884',
                  color: '#0b141a',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontWeight: 800,
                  fontSize: '14px',
                }}
              >
                NX
              </div>
              <div>
                <div style={{ fontSize: '15px', fontWeight: 700, color: '#e9edef', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  Nexora WhatsApp
                  <span
                    style={{
                      width: '8px',
                      height: '8px',
                      borderRadius: '50%',
                      background: '#00e676',
                      display: 'inline-block',
                    }}
                    title="Connected Live"
                  />
                </div>
                <div style={{ fontSize: '11px', color: '#8696a0' }}>{businessNumber}</div>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <button
                type="button"
                title="New WhatsApp chat"
                onClick={() => setShowNewChatModal(true)}
                style={{
                  width: '34px',
                  height: '34px',
                  borderRadius: '50%',
                  border: 'none',
                  background: 'transparent',
                  color: '#aebac1',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Plus size={19} />
              </button>
              <button
                type="button"
                title="Refresh chats"
                onClick={() => void fetchThreads(false)}
                style={{
                  width: '34px',
                  height: '34px',
                  borderRadius: '50%',
                  border: 'none',
                  background: 'transparent',
                  color: '#aebac1',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <RefreshCw size={17} />
              </button>
              <button
                type="button"
                title="Sign out"
                onClick={handleLogout}
                style={{
                  width: '34px',
                  height: '34px',
                  borderRadius: '50%',
                  border: 'none',
                  background: 'transparent',
                  color: '#aebac1',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <LogOut size={17} />
              </button>
            </div>
          </div>

          {/* Search & Filters */}
          <div style={{ padding: '10px 12px 8px', borderBottom: '1px solid #222e35', flexShrink: 0 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                background: '#202c33',
                borderRadius: '8px',
                padding: '7px 12px',
              }}
            >
              <Search size={15} color="#8696a0" />
              <input
                type="text"
                placeholder="Search name, phone, or message"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                style={{
                  flex: 1,
                  background: 'transparent',
                  border: 'none',
                  color: '#e9edef',
                  fontSize: '13.5px',
                  outline: 'none',
                }}
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: '#8696a0',
                    cursor: 'pointer',
                    padding: 0,
                  }}
                >
                  <X size={14} />
                </button>
              )}
            </div>

            <div style={{ display: 'flex', gap: '6px', marginTop: '8px' }}>
              {(
                [
                  { id: 'ALL', label: `All (${threads.length})` },
                  { id: 'UNREAD', label: `Unread${totalUnread > 0 ? ` (${totalUnread})` : ''}` },
                  { id: 'PAUSED', label: 'AI Paused' },
                ] as const
              ).map((tab) => {
                const active = filterMode === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setFilterMode(tab.id)}
                    style={{
                      padding: '5px 11px',
                      borderRadius: '999px',
                      border: 'none',
                      fontSize: '12px',
                      fontWeight: 600,
                      cursor: 'pointer',
                      background: active ? 'rgba(0, 168, 132, 0.2)' : '#202c33',
                      color: active ? '#00a884' : '#8696a0',
                    }}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Conversations List */}
          <div style={{ flex: 1, overflowY: 'auto' }}>
            {loadingThreads && threads.length === 0 ? (
              <div style={{ padding: '28px 16px', textAlign: 'center', color: '#8696a0', fontSize: '13px' }}>
                Loading WhatsApp conversations…
              </div>
            ) : filteredThreads.length === 0 ? (
              <div style={{ padding: '32px 20px', textAlign: 'center', color: '#8696a0', fontSize: '13px' }}>
                No conversations match this filter yet.
              </div>
            ) : (
              filteredThreads.map((t) => {
                const isSelected = selectedPhone === t.phoneDigits;
                const initials = getInitials(t.displayName, t.phoneE164);
                const avatarBg = getAvatarColor(t.phoneDigits);
                return (
                  <button
                    key={t.phoneDigits}
                    type="button"
                    onClick={() => setSelectedPhone(t.phoneDigits)}
                    style={{
                      width: '100%',
                      textAlign: 'left',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '12px',
                      padding: '12px 14px',
                      border: 'none',
                      borderBottom: '1px solid rgba(34, 46, 53, 0.65)',
                      background: isSelected ? '#2a3942' : 'transparent',
                      cursor: 'pointer',
                    }}
                  >
                    <div
                      style={{
                        width: '46px',
                        height: '46px',
                        borderRadius: '50%',
                        background: avatarBg,
                        color: '#ffffff',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontWeight: 700,
                        fontSize: '15px',
                        flexShrink: 0,
                      }}
                    >
                      {initials}
                    </div>

                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: '8px',
                        }}
                      >
                        <span
                          style={{
                            fontSize: '15px',
                            fontWeight: 600,
                            color: '#e9edef',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {t.displayName}
                        </span>
                        <span
                          style={{
                            fontSize: '11.5px',
                            color: t.unreadCount > 0 ? '#00a884' : '#8696a0',
                            flexShrink: 0,
                          }}
                        >
                          {formatSidebarTime(t.lastMessageAt)}
                        </span>
                      </div>

                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: '8px',
                          marginTop: '3px',
                        }}
                      >
                        <span
                          style={{
                            fontSize: '13px',
                            color: '#8696a0',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {t.lastMessageDirection === 'OUTBOUND'
                            ? `${t.lastMessageSenderKind === 'ADMIN' ? 'You: ' : 'AI: '}${t.lastMessageText || '—'}`
                            : t.lastMessageText || t.phoneE164}
                        </span>

                        <div style={{ display: 'flex', alignItems: 'center', gap: '5px', flexShrink: 0 }}>
                          {t.aiPaused && (
                            <span
                              style={{
                                fontSize: '10px',
                                fontWeight: 700,
                                padding: '1px 6px',
                                borderRadius: '4px',
                                background: 'rgba(245, 158, 11, 0.16)',
                                color: '#fbbf24',
                              }}
                            >
                              PAUSED
                            </span>
                          )}
                          {t.unreadCount > 0 && (
                            <span
                              style={{
                                minWidth: '20px',
                                height: '20px',
                                padding: '0 6px',
                                borderRadius: '999px',
                                background: '#00a884',
                                color: '#0b141a',
                                fontSize: '11px',
                                fontWeight: 700,
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                              }}
                            >
                              {t.unreadCount}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>
      )}

      {/* Right Chat Pane */}
      {showChatPane && (
        <main
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            height: '100%',
            backgroundColor: '#0b141a',
            backgroundImage: CHAT_DOODLE_BG,
            position: 'relative',
          }}
        >
          {!selectedPhone ? (
            <div
              style={{
                flex: 1,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                textAlign: 'center',
                padding: '32px',
              }}
            >
              <div
                style={{
                  width: '72px',
                  height: '72px',
                  borderRadius: '50%',
                  background: 'rgba(0, 168, 132, 0.14)',
                  border: '1px solid rgba(0, 168, 132, 0.35)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: '#00a884',
                  marginBottom: '18px',
                }}
              >
                <MessageSquare size={32} />
              </div>
              <div style={{ fontSize: '24px', fontWeight: 300, color: '#e9edef', marginBottom: '8px' }}>
                Nexora WhatsApp Business Inbox
              </div>
              <div style={{ fontSize: '14px', color: '#8696a0', maxWidth: '460px', lineHeight: 1.6 }}>
                Select any conversation on the left to read customer messages sent to{' '}
                <strong style={{ color: '#e9edef' }}>{businessNumber}</strong>, pause AI auto-replies
                for live human takeover, or reply directly.
              </div>
            </div>
          ) : (
            <>
              {/* Chat Header */}
              <div
                style={{
                  height: '62px',
                  padding: '0 16px',
                  background: '#202c33',
                  borderBottom: '1px solid #222e35',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '12px',
                  flexShrink: 0,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0 }}>
                  {isCompactViewport && (
                    <button
                      type="button"
                      onClick={() => setSelectedPhone(null)}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        color: '#e9edef',
                        cursor: 'pointer',
                        padding: '4px',
                        display: 'flex',
                        alignItems: 'center',
                      }}
                    >
                      <ArrowLeft size={20} />
                    </button>
                  )}
                  <div
                    style={{
                      width: '40px',
                      height: '40px',
                      borderRadius: '50%',
                      background: getAvatarColor(selectedPhone),
                      color: '#ffffff',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontWeight: 700,
                      fontSize: '14px',
                      flexShrink: 0,
                    }}
                  >
                    {getInitials(activeThread?.displayName || selectedPhone, `+${selectedPhone}`)}
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: '15px',
                        fontWeight: 600,
                        color: '#e9edef',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {activeThread?.displayName || `+${selectedPhone}`}
                    </div>
                    <div
                      style={{
                        fontSize: '12px',
                        color: '#8696a0',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                        flexWrap: 'wrap',
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                        <Phone size={11} /> +{selectedPhone}
                      </span>
                      {activeThread?.email && (
                        <span style={{ color: '#00a884' }}>· {activeThread.email}</span>
                      )}
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
                  <button
                    type="button"
                    disabled={togglingAi || !activeThread}
                    onClick={handleToggleAiMode}
                    title={
                      activeThread?.aiPaused
                        ? 'AI auto-replies are paused. Click to resume AI bot.'
                        : 'AI auto-replies are active. Click to pause AI and handle manually.'
                    }
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      padding: '6px 12px',
                      borderRadius: '999px',
                      border: activeThread?.aiPaused
                        ? '1px solid rgba(245, 158, 11, 0.5)'
                        : '1px solid rgba(0, 168, 132, 0.45)',
                      background: activeThread?.aiPaused
                        ? 'rgba(245, 158, 11, 0.14)'
                        : 'rgba(0, 168, 132, 0.14)',
                      color: activeThread?.aiPaused ? '#fbbf24' : '#00a884',
                      fontSize: '12px',
                      fontWeight: 700,
                      cursor: togglingAi ? 'wait' : 'pointer',
                    }}
                  >
                    {activeThread?.aiPaused ? <UserCheck size={14} /> : <Bot size={14} />}
                    {activeThread?.aiPaused ? 'Human Mode · AI Paused' : 'AI Bot Active'}
                  </button>
                </div>
              </div>

              {actionError && (
                <div
                  style={{
                    background: 'rgba(239, 68, 68, 0.16)',
                    borderBottom: '1px solid rgba(239, 68, 68, 0.35)',
                    color: '#fecaca',
                    padding: '8px 16px',
                    fontSize: '12.5px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '10px',
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                    <AlertCircle size={14} /> {actionError}
                  </span>
                  <button
                    type="button"
                    onClick={() => setActionError(null)}
                    style={{ background: 'transparent', border: 'none', color: '#fecaca', cursor: 'pointer' }}
                  >
                    <X size={14} />
                  </button>
                </div>
              )}

              {/* Messages Viewport */}
              <div
                style={{
                  flex: 1,
                  overflowY: 'auto',
                  padding: '18px 5% 14px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '6px',
                }}
              >
                {loadingMessages && messages.length === 0 ? (
                  <div style={{ margin: 'auto', color: '#8696a0', fontSize: '13.5px' }}>
                    Loading message history…
                  </div>
                ) : messages.length === 0 ? (
                  <div
                    style={{
                      margin: 'auto',
                      background: '#182229',
                      border: '1px solid #222e35',
                      borderRadius: '10px',
                      padding: '12px 16px',
                      color: '#8696a0',
                      fontSize: '13px',
                      textAlign: 'center',
                    }}
                  >
                    No messages recorded in this thread yet. Send a message below to reach +{selectedPhone}.
                  </div>
                ) : (
                  messages.map((msg, idx) => {
                    const prev = idx > 0 ? messages[idx - 1] : null;
                    const dateLabel = formatDateBadge(msg.createdAt);
                    const prevDateLabel = prev ? formatDateBadge(prev.createdAt) : '';
                    const showDateDivider = dateLabel !== prevDateLabel;
                    const isOutbound = msg.direction === 'OUTBOUND';
                    const isAdmin = msg.senderKind === 'ADMIN';

                    return (
                      <React.Fragment key={msg.id}>
                        {showDateDivider && (
                          <div style={{ display: 'flex', justifyContent: 'center', margin: '10px 0' }}>
                            <span
                              style={{
                                background: '#182229',
                                color: '#8696a0',
                                fontSize: '11.5px',
                                fontWeight: 500,
                                padding: '5px 12px',
                                borderRadius: '8px',
                                boxShadow: '0 1px 2px rgba(0,0,0,0.3)',
                              }}
                            >
                              {dateLabel}
                            </span>
                          </div>
                        )}

                        <div
                          style={{
                            display: 'flex',
                            justifyContent: isOutbound ? 'flex-end' : 'flex-start',
                            marginBottom: '2px',
                          }}
                        >
                          <div
                            style={{
                              maxWidth: 'min(76%, 640px)',
                              padding: '7px 11px 6px',
                              borderRadius: isOutbound ? '10px 0 10px 10px' : '0 10px 10px 10px',
                              background: isOutbound
                                ? isAdmin
                                  ? '#025144'
                                  : '#005c4b'
                                : '#202c33',
                              border: isAdmin ? '1px solid rgba(52, 211, 153, 0.35)' : '1px solid rgba(255,255,255,0.04)',
                              boxShadow: '0 1px 1.5px rgba(0,0,0,0.28)',
                              color: '#e9edef',
                              fontSize: '14px',
                              lineHeight: 1.45,
                              wordBreak: 'break-word',
                            }}
                          >
                            {isOutbound && (
                              <div
                                style={{
                                  fontSize: '10.5px',
                                  fontWeight: 700,
                                  color: isAdmin ? '#6ee7b7' : '#a7f3d0',
                                  marginBottom: '2px',
                                  letterSpacing: '0.02em',
                                }}
                              >
                                {isAdmin ? 'You (Admin)' : 'Nexora AI'}
                              </div>
                            )}

                            {msg.fileName && (
                              <div
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '6px',
                                  background: 'rgba(11, 20, 26, 0.4)',
                                  border: '1px solid rgba(255,255,255,0.1)',
                                  borderRadius: '6px',
                                  padding: '5px 9px',
                                  marginBottom: '5px',
                                  fontSize: '12.5px',
                                  color: '#f8fafc',
                                }}
                              >
                                <Paperclip size={13} color="#00a884" />
                                <span>{msg.fileName}</span>
                              </div>
                            )}

                            <div>{renderMessageBody(msg.text)}</div>

                            <div
                              style={{
                                display: 'flex',
                                justifyContent: 'flex-end',
                                alignItems: 'center',
                                gap: '4px',
                                marginTop: '3px',
                                fontSize: '10.5px',
                                color: 'rgba(233, 237, 239, 0.65)',
                              }}
                            >
                              <span>{formatBubbleTime(msg.createdAt)}</span>
                              {isOutbound && (
                                <>
                                  {msg.status === 'READ' ? (
                                    <CheckCheck size={14} color="#53bdeb" />
                                  ) : msg.status === 'DELIVERED' ? (
                                    <CheckCheck size={14} color="rgba(233,237,239,0.65)" />
                                  ) : msg.status === 'FAILED' ? (
                                    <AlertCircle size={13} color="#f87171" />
                                  ) : (
                                    <Check size={13} color="rgba(233,237,239,0.65)" />
                                  )}
                                </>
                              )}
                            </div>
                          </div>
                        </div>
                      </React.Fragment>
                    );
                  })
                )}
                <div ref={messagesEndRef} />
              </div>

              {/* Message Composer Footer */}
              <form
                onSubmit={handleSendReply}
                style={{
                  background: '#202c33',
                  borderTop: '1px solid #222e35',
                  padding: '10px 14px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '8px',
                  flexShrink: 0,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'flex-end', gap: '10px' }}>
                  <textarea
                    rows={1}
                    placeholder={`Reply as Nexora Admin to +${selectedPhone}…`}
                    value={composerText}
                    onChange={(e) => setComposerText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        void handleSendReply();
                      }
                    }}
                    style={{
                      flex: 1,
                      background: '#2a3942',
                      border: 'none',
                      borderRadius: '10px',
                      padding: '10px 14px',
                      color: '#e9edef',
                      fontSize: '14.5px',
                      lineHeight: 1.4,
                      resize: 'none',
                      maxHeight: '130px',
                      outline: 'none',
                      fontFamily: 'inherit',
                    }}
                  />
                  <button
                    type="submit"
                    disabled={sending || !composerText.trim()}
                    title="Send WhatsApp message"
                    style={{
                      width: '42px',
                      height: '42px',
                      borderRadius: '50%',
                      border: 'none',
                      background: composerText.trim() && !sending ? '#00a884' : '#2a3942',
                      color: composerText.trim() && !sending ? '#0b141a' : '#8696a0',
                      cursor: composerText.trim() && !sending ? 'pointer' : 'not-allowed',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    <Send size={18} />
                  </button>
                </div>

                <label
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '7px',
                    fontSize: '12px',
                    color: '#8696a0',
                    cursor: 'pointer',
                    userSelect: 'none',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={pauseAiOnSend}
                    onChange={(e) => setPauseAiOnSend(e.target.checked)}
                    style={{ accentColor: '#00a884' }}
                  />
                  Pause AI auto-replies for this user when I reply manually
                </label>
              </form>
            </>
          )}
        </main>
      )}

      {/* New Chat Modal */}
      {showNewChatModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(11, 20, 26, 0.78)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '20px',
            zIndex: 50,
          }}
        >
          <div
            style={{
              width: '100%',
              maxWidth: '380px',
              background: '#111b21',
              border: '1px solid #2a3942',
              borderRadius: '14px',
              padding: '20px',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
              <span style={{ fontSize: '16px', fontWeight: 700 }}>New WhatsApp Chat</span>
              <button
                type="button"
                onClick={() => setShowNewChatModal(false)}
                style={{ background: 'transparent', border: 'none', color: '#8696a0', cursor: 'pointer' }}
              >
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleStartNewChat} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <input
                type="tel"
                placeholder="Phone with country code (e.g. +27821234567)"
                value={newChatPhone}
                onChange={(e) => setNewChatPhone(e.target.value)}
                required
                style={{
                  padding: '10px 12px',
                  borderRadius: '8px',
                  border: '1px solid #2a3942',
                  background: '#202c33',
                  color: '#e9edef',
                  fontSize: '14px',
                  outline: 'none',
                }}
              />
              <button
                type="submit"
                style={{
                  padding: '10px 14px',
                  borderRadius: '8px',
                  border: 'none',
                  background: '#00a884',
                  color: '#0b141a',
                  fontWeight: 700,
                  fontSize: '14px',
                  cursor: 'pointer',
                }}
              >
                Open Chat
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
