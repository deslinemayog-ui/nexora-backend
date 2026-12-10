import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import {
  ArrowLeft,
  Bot,
  CalendarClock,
  Check,
  Clock,
  Copy,
  CreditCard,
  ExternalLink,
  FileText,
  LogOut,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Upload,
  UserCircle2,
  Video,
  Wallet,
  X,
} from 'lucide-react';
import { auth, googleProvider } from '../firebase';
import { NexoraLogo } from '../components/NexoraLogo';

interface HireAgentPortalProps {
  onNavigate: (path: string) => void;
}

interface StockFace {
  faceId: string;
  faceName: string;
  defaultVoiceId: string | null;
  thumbnailImageUrl: string;
  thumbnailVideoUrl: string;
  modelName: string;
}

interface CustomAvatar {
  id: string;
  faceId: string;
  faceName: string;
  sourceType: 'image' | 'video';
  sourceUrl: string;
  voiceId?: string;
  status: 'started' | 'completed' | 'error';
  trainingProgress?: string;
  thumbnailImageUrl?: string;
  thumbnailVideoUrl?: string;
  errorMessage?: string;
  createdAt: string;
}

interface SavedAgent {
  id: string;
  name: string;
  roleTitle: string;
  faceId: string;
  faceName: string;
  faceThumbnailUrl?: string;
  palId: string;
  conferencingEmail?: string;
  systemPrompt: string;
  greeting: string;
  disclosureEnabled: boolean;
  createdAt: string;
}

interface HireMeeting {
  id: string;
  agentName: string;
  faceId: string;
  faceName: string;
  faceThumbnailUrl?: string;
  conferencingEmail?: string;
  title: string;
  meetingUrl: string;
  platform: 'GOOGLE_MEET' | 'ZOOM' | 'TEAMS' | 'TAVUS_ROOM';
  dispatchMode: 'NOW' | 'SCHEDULED';
  scheduledFor?: string;
  maxDurationMinutes: number;
  reservedCentsUsd: number;
  billedCentsUsd: number;
  refundedCentsUsd: number;
  instructions: string;
  greeting: string;
  status: 'SCHEDULED' | 'DISPATCHING' | 'LIVE' | 'COMPLETED' | 'CANCELLED' | 'FAILED';
  tavusConversationId?: string;
  tavusConversationUrl?: string;
  startedAt?: string;
  endedAt?: string;
  actualDurationSeconds?: number;
  transcript?: Array<{ role: 'user' | 'assistant' | 'system'; content: string }>;
  summary?: string;
  errorMessage?: string;
  createdAt: string;
}

interface CreditPackage {
  id: string;
  name: string;
  creditCents: number;
  creditDollars: string;
  minutesEstimate: number;
  tagline: string;
  popular?: boolean;
}

interface HireTransaction {
  id: string;
  type: 'TOPUP' | 'MEETING_RESERVE' | 'MEETING_REFUND' | 'AVATAR_TRAINING' | 'AVATAR_REFUND';
  amountCentsUsd: number;
  reference?: string;
  description: string;
  status: string;
  createdAt: string;
}

interface HireConfig {
  hourlyRateUsd: number;
  hourlyRateCents: number;
  perMinuteUsd: number;
  customAvatarFeeUsd: number;
  customAvatarFeeCents: number;
  packages: CreditPackage[];
  tavusConfigured: boolean;
  paystackConfigured: boolean;
  paystackCurrency: string;
  usdToZarRate: number;
}

interface DashboardWallet {
  balanceCentsUsd: number;
  balanceDollars: string;
  remainingMinutes: number;
  totalPurchasedCentsUsd: number;
  totalSpentCentsUsd: number;
}

const API_BASE = (
  (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_BASE_URL || ''
)
  .trim()
  .replace(/\/+$/, '');

async function hireFetch(path: string, init?: RequestInit): Promise<Response> {
  const url = path.startsWith('http') ? path : `${API_BASE}${path}`;
  return fetch(url, init);
}

const INSTRUCTION_TEMPLATES = [
  {
    label: 'Sales & Product Demo',
    title: 'Product Walkthrough & Discovery Call',
    instructions:
      'Represent our company warmly on this discovery call. Start by asking the prospect about their main workflow pain points, walk them through our solution benefits clearly, answer pricing/timeline questions honestly, and confirm next steps for a follow-up proposal.',
  },
  {
    label: 'Meeting Note-Taker & Q&A',
    title: 'Team Sync & Action Items',
    instructions:
      'Attend the meeting as an attentive AI colleague. Listen carefully to every speaker, stay quiet unless addressed or asked to clarify something, capture key decisions and blockers, and summarize clear action items with owners at the end of the call.',
  },
  {
    label: 'Client Standup Host',
    title: 'Daily Project Standup',
    instructions:
      'Run a crisp 15-minute standup. Greet the team, ask each attendee what they completed since last sync, what they are working on next, and whether anything is blocked. Keep the pace friendly and wrap up with a concise recap.',
  },
  {
    label: 'First-Round Interviewer',
    title: 'Candidate Screening Call',
    instructions:
      'Conduct a warm, structured 20-minute first-round interview. Ask the candidate to introduce their recent hands-on projects, probe their problem-solving approach with 2 follow-up questions, answer their questions about the role, and thank them warmly.',
  },
];

const DURATION_OPTIONS = [15, 30, 60, 90, 120];

function detectPlatformLabel(url: string): { label: string; color: string } {
  const clean = url.trim().toLowerCase();
  if (!clean) return { label: 'Instant Tavus Video Room', color: '#a78bfa' };
  if (clean.includes('meet.google.com')) return { label: 'Google Meet', color: '#34d399' };
  if (clean.includes('zoom.us') || clean.includes('zoom.com')) return { label: 'Zoom', color: '#38bdf8' };
  if (clean.includes('teams.microsoft.com') || clean.includes('teams.live.com')) {
    return { label: 'Microsoft Teams', color: '#818cf8' };
  }
  return { label: 'External Meeting Link', color: '#fbbf24' };
}

function estimateCostCents(minutes: number, hourlyRateCents = 2900): number {
  return Math.ceil((minutes / 60) * hourlyRateCents);
}

function formatCents(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function defaultScheduleDateTime(): string {
  const d = new Date(Date.now() + 30 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const HireAgentPortal: React.FC<HireAgentPortalProps> = ({ onNavigate }) => {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<'schedule' | 'avatars' | 'meetings' | 'credits'>('schedule');
  const [config, setConfig] = useState<HireConfig | null>(null);
  const [wallet, setWallet] = useState<DashboardWallet | null>(null);
  const [transactions, setTransactions] = useState<HireTransaction[]>([]);
  const [stockFaces, setStockFaces] = useState<StockFace[]>([]);
  const [customAvatars, setCustomAvatars] = useState<CustomAvatar[]>([]);
  const [savedAgents, setSavedAgents] = useState<SavedAgent[]>([]);
  const [meetings, setMeetings] = useState<HireMeeting[]>([]);
  const [loadingDash, setLoadingDash] = useState(false);

  const [toast, setToast] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [previewVideo, setPreviewVideo] = useState<{ name: string; url: string } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [expandedTranscriptId, setExpandedTranscriptId] = useState<string | null>(null);

  // Schedule / Dispatch Meeting Form
  const [selectedFaceId, setSelectedFaceId] = useState('');
  const [selectedAgentId, setSelectedAgentId] = useState('');
  const [agentName, setAgentName] = useState('');
  const [meetingTitle, setMeetingTitle] = useState('');
  const [meetingUrl, setMeetingUrl] = useState('');
  const [dispatchMode, setDispatchMode] = useState<'NOW' | 'SCHEDULED'>('NOW');
  const [scheduledForLocal, setScheduledForLocal] = useState(defaultScheduleDateTime);
  const [maxDurationMinutes, setMaxDurationMinutes] = useState(30);
  const [instructions, setInstructions] = useState('');
  const [greeting, setGreeting] = useState('');
  const [disclosureEnabled, setDisclosureEnabled] = useState(true);
  const [dispatching, setDispatching] = useState(false);

  // Custom Avatar Form
  const [avatarName, setAvatarName] = useState('');
  const [avatarSourceType, setAvatarSourceType] = useState<'image' | 'video'>('image');
  const [avatarImageUrl, setAvatarImageUrl] = useState('');
  const [avatarVideoUrl, setAvatarVideoUrl] = useState('');
  const [avatarImageBase64, setAvatarImageBase64] = useState('');
  const [avatarImageMime, setAvatarImageMime] = useState('image/jpeg');
  const [avatarImagePreview, setAvatarImagePreview] = useState('');
  const [avatarVoiceId, setAvatarVoiceId] = useState('');
  const [avatarConsent, setAvatarConsent] = useState(false);
  const [creatingAvatar, setCreatingAvatar] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Reusable Saved Agent Form
  const [newAgentName, setNewAgentName] = useState('');
  const [newAgentRole, setNewAgentRole] = useState('AI Meeting Representative');
  const [newAgentPrompt, setNewAgentPrompt] = useState('');
  const [newAgentGreeting, setNewAgentGreeting] = useState('');
  const [creatingAgent, setCreatingAgent] = useState(false);

  // Credits Checkout State
  const [checkingOutPkg, setCheckingOutPkg] = useState<string | null>(null);
  const [busyMeetingId, setBusyMeetingId] = useState<string | null>(null);

  const showToast = useCallback((type: 'success' | 'error', text: string) => {
    setToast({ type, text });
    window.setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 6500);
  }, []);

  // Load public faces + config right away (even before Google login)
  const loadPublicCatalog = useCallback(async (uid?: string) => {
    try {
      const [cfgRes, facesRes] = await Promise.all([
        hireFetch('/api/v1/hire-agent/config'),
        hireFetch(`/api/v1/hire-agent/faces${uid ? `?userUid=${encodeURIComponent(uid)}` : ''}`),
      ]);
      const cfgJson = await cfgRes.json().catch(() => null);
      const facesJson = await facesRes.json().catch(() => null);
      if (cfgJson?.ok && cfgJson.data) setConfig(cfgJson.data);
      if (facesJson?.ok && facesJson.data) {
        const stocks: StockFace[] = facesJson.data.stockFaces || [];
        const customs: CustomAvatar[] = facesJson.data.customAvatars || [];
        setStockFaces(stocks);
        setCustomAvatars(customs);
        if (stocks.length > 0) {
          setSelectedFaceId((prev) => prev || stocks[0].faceId);
          setAgentName((prev) => prev || stocks[0].faceName);
          const firstVoice = stocks.find((s) => s.defaultVoiceId)?.defaultVoiceId || '';
          setAvatarVoiceId((prev) => prev || firstVoice);
        }
      }
    } catch {
      // non-fatal
    }
  }, []);

  const loadDashboard = useCallback(
    async (u: User) => {
      setLoadingDash(true);
      try {
        const qs = new URLSearchParams({
          userUid: u.uid,
          email: u.email || '',
          displayName: u.displayName || '',
          photoUrl: u.photoURL || '',
        });
        const [dashRes] = await Promise.all([
          hireFetch(`/api/v1/hire-agent/dashboard?${qs.toString()}`),
          loadPublicCatalog(u.uid),
        ]);
        const dashJson = await dashRes.json().catch(() => null);
        if (dashJson?.ok && dashJson.data) {
          setWallet(dashJson.data.wallet);
          setTransactions(dashJson.data.transactions || []);
          setSavedAgents(dashJson.data.agents || []);
          setMeetings(dashJson.data.meetings || []);
          if (dashJson.data.avatars) setCustomAvatars(dashJson.data.avatars);
          if (dashJson.data.config) setConfig(dashJson.data.config);
        }
      } catch (err: any) {
        showToast('error', err?.message || 'Could not refresh Hire Agent dashboard.');
      } finally {
        setLoadingDash(false);
      }
    },
    [loadPublicCatalog, showToast],
  );

  // Initial auth & public catalog mount
  useEffect(() => {
    void loadPublicCatalog();
    const unsub = onAuthStateChanged(auth, (u) => {
      setUser(u);
      setAuthReady(true);
      if (u) {
        void loadDashboard(u);
      }
    });
    return () => unsub();
  }, [loadPublicCatalog, loadDashboard]);

  // Auto-verify Paystack redirect (?reference=... or ?trxref=...)
  useEffect(() => {
    if (!user) return;
    const params = new URLSearchParams(window.location.search);
    const ref = params.get('reference') || params.get('trxref');
    if (!ref) return;

    const cleanUrl = window.location.pathname;
    window.history.replaceState({}, '', cleanUrl);

    (async () => {
      try {
        const res = await hireFetch('/api/v1/hire-agent/credits/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            userUid: user.uid,
            email: user.email || '',
            reference: ref,
          }),
        });
        const json = await res.json().catch(() => null);
        if (res.ok && json?.ok && json.data?.paid) {
          showToast(
            'success',
            json.data.alreadyCredited
              ? `Payment ${ref} was already credited to your balance.`
              : `Added ${formatCents(json.data.creditedCents)} (~${json.data.remainingMinutes} min available)!`,
          );
          await loadDashboard(user);
        } else {
          showToast('error', json?.error || 'Could not confirm Paystack payment yet.');
        }
      } catch (err: any) {
        showToast('error', err?.message || 'Error verifying Paystack payment.');
      }
    })();
  }, [user, loadDashboard, showToast]);

  // Periodic light refresh when there are LIVE or SCHEDULED meetings
  useEffect(() => {
    if (!user) return;
    const hasActive = meetings.some(
      (m) => m.status === 'LIVE' || m.status === 'SCHEDULED' || m.status === 'DISPATCHING',
    );
    if (!hasActive) return;
    const timer = window.setInterval(() => {
      void loadDashboard(user);
    }, 20_000);
    return () => window.clearInterval(timer);
  }, [user, meetings, loadDashboard]);

  const handleGoogleSignIn = async () => {
    setAuthLoading(true);
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err: any) {
      setAuthError(err?.message || 'Google Sign-In was cancelled or blocked.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
    setWallet(null);
    setMeetings([]);
    setSavedAgents([]);
    setTransactions([]);
  };

  // Unified list of selectable faces (Ready Custom Avatars first, then all 16 Tavus Stock Faces)
  const selectableFaces = useMemo(() => {
    const readyCustom = customAvatars
      .filter((a) => a.status === 'completed')
      .map((a) => ({
        faceId: a.faceId,
        faceName: a.faceName,
        thumbnailImageUrl: a.thumbnailImageUrl || a.sourceUrl,
        thumbnailVideoUrl: a.thumbnailVideoUrl || '',
        isCustom: true,
      }));
    const stocks = stockFaces.map((s) => ({
      faceId: s.faceId,
      faceName: s.faceName,
      thumbnailImageUrl: s.thumbnailImageUrl,
      thumbnailVideoUrl: s.thumbnailVideoUrl,
      isCustom: false,
    }));
    return [...readyCustom, ...stocks];
  }, [customAvatars, stockFaces]);

  const selectedFace = useMemo(
    () => selectableFaces.find((f) => f.faceId === selectedFaceId) || selectableFaces[0] || null,
    [selectableFaces, selectedFaceId],
  );

  const estimatedCostCents = useMemo(
    () => estimateCostCents(maxDurationMinutes, config?.hourlyRateCents || 2900),
    [maxDurationMinutes, config],
  );

  const hasEnoughBalance = (wallet?.balanceCentsUsd || 0) >= estimatedCostCents;
  const platformBadge = detectPlatformLabel(meetingUrl);

  const copyText = (id: string, text: string) => {
    void navigator.clipboard.writeText(text);
    setCopiedId(id);
    window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
  };

  const handleDispatchMeeting = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !selectedFace) return;
    if (!instructions.trim()) {
      showToast('error', 'Please tell your AI agent what to do in the meeting.');
      return;
    }
    if (!hasEnoughBalance) {
      setActiveTab('credits');
      showToast('error', `Top up at least ${formatCents(estimatedCostCents)} to run this meeting.`);
      return;
    }

    setDispatching(true);
    try {
      const scheduledIso =
        dispatchMode === 'SCHEDULED' && scheduledForLocal
          ? new Date(scheduledForLocal).toISOString()
          : undefined;

      const res = await hireFetch('/api/v1/hire-agent/meetings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userUid: user.uid,
          userEmail: user.email || `${user.uid}@nexora.local`,
          agentId: selectedAgentId || undefined,
          agentName: (agentName || selectedFace.faceName).trim(),
          faceId: selectedFace.faceId,
          faceName: selectedFace.faceName,
          faceThumbnailUrl: selectedFace.thumbnailImageUrl,
          title: (meetingTitle || `${selectedFace.faceName} Meeting`).trim(),
          meetingUrl: meetingUrl.trim(),
          dispatchMode,
          scheduledFor: scheduledIso,
          maxDurationMinutes,
          instructions: instructions.trim(),
          greeting: greeting.trim() || undefined,
          disclosureEnabled,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) {
        throw new Error(json?.error || `Failed to dispatch meeting (${res.status})`);
      }

      const created: HireMeeting = json.data;
      if (created.status === 'FAILED') {
        showToast(
          'error',
          `Agent could not join: ${created.errorMessage || 'Check meeting link.'} Credits were auto-refunded.`,
        );
      } else if (created.status === 'SCHEDULED') {
        showToast('success', `Meeting "${created.title}" scheduled! Your agent will join automatically.`);
      } else {
        showToast(
          'success',
          created.meetingUrl
            ? `${created.agentName} is joining your ${platformBadge.label} call now! (Admit from waiting room if prompted.)`
            : `${created.agentName} is live in your instant video room!`,
        );
      }
      setMeetingTitle('');
      setMeetingUrl('');
      setActiveTab('meetings');
      await loadDashboard(user);
    } catch (err: any) {
      showToast('error', err?.message || 'Could not dispatch AI agent.');
    } finally {
      setDispatching(false);
    }
  };

  const handleCheckoutPackage = async (pkg: CreditPackage) => {
    if (!user) return;
    setCheckingOutPkg(pkg.id);
    try {
      const res = await hireFetch('/api/v1/hire-agent/credits/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userUid: user.uid,
          email: user.email || `${user.uid}@nexora.local`,
          packageId: pkg.id,
          callbackUrl: `${window.location.origin}/hire-agent`,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok || !json.data?.authorizationUrl) {
        throw new Error(json?.error || 'Could not initialize Paystack checkout.');
      }
      window.location.href = json.data.authorizationUrl;
    } catch (err: any) {
      showToast('error', err?.message || 'Paystack checkout failed.');
      setCheckingOutPkg(null);
    }
  };

  const handleAvatarFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 12 * 1024 * 1024) {
      showToast('error', 'Portrait image must be under 12 MB.');
      return;
    }
    setAvatarImageMime(file.type || 'image/jpeg');
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      setAvatarImageBase64(dataUrl);
      setAvatarImagePreview(dataUrl);
      setAvatarImageUrl('');
    };
    reader.readAsDataURL(file);
  };

  const handleCreateCustomAvatar = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    const feeCents = config?.customAvatarFeeCents || 4900;
    if ((wallet?.balanceCentsUsd || 0) < feeCents) {
      setActiveTab('credits');
      showToast('error', `Custom avatar training requires ${formatCents(feeCents)} in credits.`);
      return;
    }
    setCreatingAvatar(true);
    try {
      const res = await hireFetch('/api/v1/hire-agent/avatars', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userUid: user.uid,
          email: user.email || '',
          faceName: avatarName.trim(),
          sourceType: avatarSourceType,
          trainImageUrl: avatarSourceType === 'image' ? avatarImageUrl.trim() || undefined : undefined,
          trainVideoUrl: avatarSourceType === 'video' ? avatarVideoUrl.trim() || undefined : undefined,
          imageBase64: avatarSourceType === 'image' && !avatarImageUrl.trim() ? avatarImageBase64 || undefined : undefined,
          imageMimeType: avatarImageMime,
          defaultVoiceId: avatarVoiceId || undefined,
          likenessConsentConfirmed: avatarConsent,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) {
        throw new Error(json?.error || 'Custom avatar training failed.');
      }
      showToast('success', `Custom avatar "${avatarName}" submitted to Tavus Phoenix-4.5!`);
      setAvatarName('');
      setAvatarImageBase64('');
      setAvatarImagePreview('');
      setAvatarImageUrl('');
      setAvatarVideoUrl('');
      setAvatarConsent(false);
      await loadDashboard(user);
    } catch (err: any) {
      showToast('error', err?.message || 'Could not start custom avatar training.');
    } finally {
      setCreatingAvatar(false);
    }
  };

  const handleCreateSavedAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !selectedFace) return;
    setCreatingAgent(true);
    try {
      const res = await hireFetch('/api/v1/hire-agent/agents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userUid: user.uid,
          email: user.email || '',
          name: newAgentName.trim(),
          roleTitle: newAgentRole.trim(),
          faceId: selectedFace.faceId,
          faceName: selectedFace.faceName,
          faceThumbnailUrl: selectedFace.thumbnailImageUrl,
          systemPrompt: newAgentPrompt.trim(),
          greeting: newAgentGreeting.trim() || undefined,
          disclosureEnabled: true,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) {
        throw new Error(json?.error || 'Could not create saved agent.');
      }
      showToast(
        'success',
        json.data?.conferencingEmail
          ? `Agent "${newAgentName}" created with calendar email ${json.data.conferencingEmail}!`
          : `Agent "${newAgentName}" saved!`,
      );
      setNewAgentName('');
      setNewAgentPrompt('');
      setNewAgentGreeting('');
      await loadDashboard(user);
    } catch (err: any) {
      showToast('error', err?.message || 'Failed to save agent.');
    } finally {
      setCreatingAgent(false);
    }
  };

  const handleDeleteAgent = async (agentId: string) => {
    if (!user) return;
    try {
      await hireFetch(`/api/v1/hire-agent/agents/${encodeURIComponent(agentId)}?userUid=${encodeURIComponent(user.uid)}`, {
        method: 'DELETE',
      });
      await loadDashboard(user);
    } catch {
      showToast('error', 'Could not delete agent.');
    }
  };

  const handleMeetingAction = async (meetingId: string, action: 'join-now' | 'end' | 'sync') => {
    if (!user) return;
    setBusyMeetingId(meetingId);
    try {
      const res = await hireFetch(`/api/v1/hire-agent/meetings/${encodeURIComponent(meetingId)}/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userUid: user.uid }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) {
        throw new Error(json?.error || `Action failed (${res.status})`);
      }
      if (action === 'end') {
        const m: HireMeeting = json.data;
        showToast(
          'success',
          m.refundedCentsUsd > 0
            ? `Meeting ended. Refunded ${formatCents(m.refundedCentsUsd)} in unused credits.`
            : 'Meeting ended and synced.',
        );
      } else if (action === 'join-now') {
        showToast('success', 'AI agent dispatched to your meeting now!');
      } else {
        showToast('success', 'Meeting status and transcript synced.');
      }
      await loadDashboard(user);
    } catch (err: any) {
      showToast('error', err?.message || 'Action failed.');
    } finally {
      setBusyMeetingId(null);
    }
  };

  const hourlyRate = config?.hourlyRateUsd ?? 29;
  const zarRate = config?.usdToZarRate ?? 18;

  // ==================== PUBLIC SIGN-IN GATE ====================
  if (!authReady) {
    return (
      <div
        style={{
          minHeight: '100vh',
          background: '#05090e',
          color: '#f1f5f9',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontFamily: "'Montserrat', -apple-system, BlinkMacSystemFont, sans-serif",
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', color: '#94a3b8' }}>
          <RefreshCw size={18} className="animate-spin" />
          Loading Hire AI Agent Portal...
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div
        style={{
          minHeight: '100vh',
          background: '#05090e',
          color: '#f1f5f9',
          fontFamily: "'Montserrat', -apple-system, BlinkMacSystemFont, sans-serif",
          position: 'relative',
          overflowX: 'hidden',
        }}
      >
        {/* Ambient Glow */}
        <div
          style={{
            position: 'fixed',
            top: '-180px',
            left: '50%',
            transform: 'translateX(-50%)',
            width: '920px',
            height: '520px',
            borderRadius: '50%',
            background:
              'radial-gradient(circle, rgba(139, 92, 246, 0.2) 0%, rgba(16, 185, 129, 0.12) 45%, transparent 72%)',
            filter: 'blur(42px)',
            pointerEvents: 'none',
          }}
        />

        {/* Top Bar */}
        <header
          style={{
            position: 'sticky',
            top: 0,
            zIndex: 30,
            backdropFilter: 'blur(16px)',
            background: 'rgba(5, 9, 14, 0.82)',
            borderBottom: '1px solid rgba(255,255,255,0.08)',
          }}
        >
          <div
            style={{
              maxWidth: '1160px',
              margin: '0 auto',
              padding: '14px 20px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '16px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
              <a
                href="/"
                onClick={(e) => {
                  e.preventDefault();
                  onNavigate('/');
                }}
                style={{ textDecoration: 'none', color: 'inherit' }}
              >
                <NexoraLogo size="sm" showSubtitle={false} />
              </a>
              <span
                style={{
                  fontSize: '11px',
                  fontWeight: 700,
                  letterSpacing: '0.06em',
                  textTransform: 'uppercase',
                  padding: '4px 10px',
                  borderRadius: '999px',
                  background: 'rgba(139, 92, 246, 0.16)',
                  border: '1px solid rgba(139, 92, 246, 0.35)',
                  color: '#c4b5fd',
                }}
              >
                Hire AI Agent
              </span>
            </div>

            <button
              onClick={() => onNavigate('/')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                background: 'rgba(255,255,255,0.05)',
                border: '1px solid rgba(255,255,255,0.12)',
                color: '#cbd5e1',
                borderRadius: '10px',
                padding: '8px 14px',
                fontSize: '13px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <ArrowLeft size={14} /> Back to Nexora
            </button>
          </div>
        </header>

        {/* Focused Hero + Single Google Login */}
        <main style={{ maxWidth: '1080px', margin: '0 auto', padding: '56px 20px 80px', position: 'relative', zIndex: 2 }}>
          <div style={{ textAlign: 'center', maxWidth: '760px', margin: '0 auto' }}>
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                padding: '6px 14px',
                borderRadius: '999px',
                background: 'rgba(16, 185, 129, 0.12)',
                border: '1px solid rgba(16, 185, 129, 0.3)',
                color: '#6ee7b7',
                fontSize: '12px',
                fontWeight: 700,
                marginBottom: '20px',
              }}
            >
              <Sparkles size={14} /> Powered by Tavus Phoenix-4.5 • Google Meet, Zoom &amp; Teams
            </div>

            <h1
              style={{
                fontSize: 'clamp(34px, 5vw, 54px)',
                fontWeight: 800,
                lineHeight: 1.08,
                letterSpacing: '-0.03em',
                margin: '0 0 18px',
                background: 'linear-gradient(135deg, #ffffff 0%, #c4b5fd 55%, #6ee7b7 100%)',
                WebkitBackgroundClip: 'text',
                WebkitTextFillColor: 'transparent',
              }}
            >
              Hire a Lifelike AI Agent to Join Your Live Meetings — ${hourlyRate}/hr
            </h1>

            <p style={{ fontSize: '16px', lineHeight: 1.65, color: '#94a3b8', margin: '0 auto 30px', maxWidth: '640px' }}>
              Pick from 16 photorealistic human faces or train your own avatar, tell your AI agent what to do, paste
              your Google Meet / Zoom / Teams link, and only pay for the exact minutes used.
            </p>

            {/* Single Google Login Card */}
            <div
              style={{
                maxWidth: '440px',
                margin: '0 auto 44px',
                padding: '24px',
                borderRadius: '20px',
                background: 'rgba(15, 23, 42, 0.72)',
                border: '1px solid rgba(139, 92, 246, 0.28)',
                boxShadow: '0 24px 60px rgba(0,0,0,0.45)',
              }}
            >
              <button
                onClick={handleGoogleSignIn}
                disabled={authLoading}
                style={{
                  width: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '12px',
                  padding: '14px 20px',
                  borderRadius: '12px',
                  border: 'none',
                  background: '#ffffff',
                  color: '#0f172a',
                  fontSize: '15px',
                  fontWeight: 700,
                  cursor: authLoading ? 'wait' : 'pointer',
                  boxShadow: '0 8px 24px rgba(255,255,255,0.14)',
                }}
              >
                <svg width="20" height="20" viewBox="0 0 48 48">
                  <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                  <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                  <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                  <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                </svg>
                {authLoading ? 'Signing in...' : 'Continue with Google'}
              </button>

              {authError && (
                <div style={{ marginTop: '12px', fontSize: '12px', color: '#fca5a5' }}>{authError}</div>
              )}

              <div
                style={{
                  marginTop: '14px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '14px',
                  fontSize: '12px',
                  color: '#94a3b8',
                  flexWrap: 'wrap',
                }}
              >
                <span>✓ Instant dashboard</span>
                <span>✓ Pay-as-you-go Paystack credits</span>
                <span>✓ Unused minutes refunded</span>
              </div>
            </div>
          </div>

          {/* Live Stock Faces Showcase */}
          {stockFaces.length > 0 && (
            <div style={{ marginTop: '12px' }}>
              <div style={{ textAlign: 'center', marginBottom: '18px' }}>
                <span style={{ fontSize: '12px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em', color: '#6ee7b7' }}>
                  {stockFaces.length} Ready-to-Hire Photorealistic Faces + Custom Avatar Support
                </span>
              </div>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))',
                  gap: '14px',
                }}
              >
                {stockFaces.slice(0, 8).map((face) => (
                  <div
                    key={face.faceId}
                    style={{
                      borderRadius: '16px',
                      overflow: 'hidden',
                      background: 'rgba(15, 23, 42, 0.7)',
                      border: '1px solid rgba(255,255,255,0.08)',
                    }}
                  >
                    <div style={{ position: 'relative', aspectRatio: '4 / 3', background: '#0f172a' }}>
                      {face.thumbnailImageUrl && (
                        <img
                          src={face.thumbnailImageUrl}
                          alt={face.faceName}
                          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                        />
                      )}
                      {face.thumbnailVideoUrl && (
                        <button
                          type="button"
                          onClick={() => setPreviewVideo({ name: face.faceName, url: face.thumbnailVideoUrl })}
                          style={{
                            position: 'absolute',
                            right: '8px',
                            bottom: '8px',
                            width: '30px',
                            height: '30px',
                            borderRadius: '50%',
                            border: 'none',
                            background: 'rgba(5, 9, 14, 0.82)',
                            color: '#6ee7b7',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            cursor: 'pointer',
                          }}
                          title={`Preview ${face.faceName}`}
                        >
                          <Play size={13} />
                        </button>
                      )}
                    </div>
                    <div style={{ padding: '10px 12px' }}>
                      <div style={{ fontSize: '13px', fontWeight: 700, color: '#f8fafc' }}>{face.faceName}</div>
                      <div style={{ fontSize: '11px', color: '#94a3b8' }}>Phoenix-4.5 • ${hourlyRate}/hr</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 3-Step How It Works */}
          <div
            style={{
              marginTop: '48px',
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
              gap: '16px',
            }}
          >
            {[
              {
                icon: <UserCircle2 size={20} color="#c4b5fd" />,
                title: '1. Choose Face or Your Own Avatar',
                desc: 'Pick from 16 photorealistic AI humans immediately, or upload a portrait/video ($49) to train your own digital twin.',
              },
              {
                icon: <Wallet size={20} color="#6ee7b7" />,
                title: `2. Top Up Credits ($${hourlyRate}/hr)`,
                desc: 'Pay securely via Paystack in minutes. Every call enforces your duration cap and auto-refunds unused minutes.',
              },
              {
                icon: <Video size={20} color="#38bdf8" />,
                title: '3. Send to Google Meet, Zoom or Teams',
                desc: 'Paste your meeting link, write instructions for what the agent should do, and get the full transcript afterward.',
              },
            ].map((item) => (
              <div
                key={item.title}
                style={{
                  padding: '20px',
                  borderRadius: '16px',
                  background: 'rgba(15, 23, 42, 0.55)',
                  border: '1px solid rgba(255,255,255,0.08)',
                }}
              >
                <div style={{ marginBottom: '10px' }}>{item.icon}</div>
                <div style={{ fontSize: '15px', fontWeight: 700, marginBottom: '6px' }}>{item.title}</div>
                <div style={{ fontSize: '13px', color: '#94a3b8', lineHeight: 1.55 }}>{item.desc}</div>
              </div>
            ))}
          </div>
        </main>

        {/* Preview Video Modal */}
        {previewVideo && (
          <div
            onClick={() => setPreviewVideo(null)}
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 80,
              background: 'rgba(0,0,0,0.8)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '20px',
            }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              style={{
                maxWidth: '520px',
                width: '100%',
                borderRadius: '18px',
                overflow: 'hidden',
                background: '#0f172a',
                border: '1px solid rgba(255,255,255,0.14)',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '12px 16px',
                  borderBottom: '1px solid rgba(255,255,255,0.08)',
                }}
              >
                <span style={{ fontWeight: 700, fontSize: '14px' }}>{previewVideo.name} — Live Replica Preview</span>
                <button
                  onClick={() => setPreviewVideo(null)}
                  style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer' }}
                >
                  <X size={18} />
                </button>
              </div>
              <video
                src={previewVideo.url}
                controls
                autoPlay
                loop
                style={{ width: '100%', display: 'block', maxHeight: '420px', background: '#000' }}
              />
            </div>
          </div>
        )}
      </div>
    );
  }

  // ==================== SIGNED-IN DASHBOARD ====================
  return (
    <div
      style={{
        minHeight: '100vh',
        background: '#05090e',
        color: '#f1f5f9',
        fontFamily: "'Montserrat', -apple-system, BlinkMacSystemFont, sans-serif",
      }}
    >
      {/* Toast Notification */}
      {toast && (
        <div
          style={{
            position: 'fixed',
            top: '76px',
            right: '20px',
            zIndex: 90,
            maxWidth: '420px',
            padding: '14px 18px',
            borderRadius: '14px',
            background: toast.type === 'success' ? 'rgba(6, 78, 59, 0.95)' : 'rgba(127, 29, 29, 0.95)',
            border: `1px solid ${toast.type === 'success' ? 'rgba(52, 211, 153, 0.45)' : 'rgba(248, 113, 113, 0.45)'}`,
            color: '#f8fafc',
            fontSize: '13px',
            fontWeight: 600,
            boxShadow: '0 16px 40px rgba(0,0,0,0.45)',
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
          }}
        >
          <span>{toast.text}</span>
          <button
            onClick={() => setToast(null)}
            style={{ background: 'none', border: 'none', color: '#cbd5e1', cursor: 'pointer', marginLeft: 'auto' }}
          >
            <X size={15} />
          </button>
        </div>
      )}

      {/* Top Navigation Bar */}
      <header
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 40,
          backdropFilter: 'blur(16px)',
          background: 'rgba(5, 9, 14, 0.88)',
          borderBottom: '1px solid rgba(255,255,255,0.08)',
        }}
      >
        <div
          style={{
            maxWidth: '1220px',
            margin: '0 auto',
            padding: '12px 20px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '14px',
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <a
              href="/"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/');
              }}
              style={{ textDecoration: 'none', color: 'inherit' }}
            >
              <NexoraLogo size="sm" showSubtitle={false} />
            </a>
            <span
              style={{
                fontSize: '11px',
                fontWeight: 700,
                textTransform: 'uppercase',
                letterSpacing: '0.06em',
                padding: '4px 10px',
                borderRadius: '999px',
                background: 'rgba(139, 92, 246, 0.16)',
                border: '1px solid rgba(139, 92, 246, 0.35)',
                color: '#c4b5fd',
              }}
            >
              Hire AI Agent • ${hourlyRate}/hr
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            <button
              onClick={() => setActiveTab('credits')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                padding: '8px 14px',
                borderRadius: '12px',
                background: 'rgba(16, 185, 129, 0.12)',
                border: '1px solid rgba(16, 185, 129, 0.32)',
                color: '#6ee7b7',
                fontSize: '13px',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              <Wallet size={15} />
              <span>${wallet?.balanceDollars || '0.00'}</span>
              <span style={{ fontSize: '11px', color: '#a7f3d0', fontWeight: 500 }}>
                (~{wallet?.remainingMinutes ?? 0} min)
              </span>
              <Plus size={14} />
            </button>

            <button
              onClick={() => void loadDashboard(user)}
              disabled={loadingDash}
              title="Refresh"
              style={{
                padding: '8px 10px',
                borderRadius: '10px',
                background: 'rgba(255,255,255,0.05)',
                border: '1px solid rgba(255,255,255,0.1)',
                color: '#cbd5e1',
                cursor: 'pointer',
              }}
            >
              <RefreshCw size={15} className={loadingDash ? 'animate-spin' : ''} />
            </button>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                padding: '5px 10px 5px 6px',
                borderRadius: '999px',
                background: 'rgba(255,255,255,0.05)',
                border: '1px solid rgba(255,255,255,0.1)',
              }}
            >
              {user.photoURL ? (
                <img
                  src={user.photoURL}
                  alt=""
                  style={{ width: '24px', height: '24px', borderRadius: '50%', objectFit: 'cover' }}
                />
              ) : (
                <UserCircle2 size={22} color="#94a3b8" />
              )}
              <span style={{ fontSize: '12px', fontWeight: 600, color: '#e2e8f0' }}>
                {user.displayName?.split(' ')[0] || user.email?.split('@')[0]}
              </span>
              <button
                onClick={handleSignOut}
                title="Sign out"
                style={{
                  background: 'none',
                  border: 'none',
                  color: '#94a3b8',
                  cursor: 'pointer',
                  display: 'flex',
                  padding: '2px',
                }}
              >
                <LogOut size={14} />
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* Main Content Container */}
      <main style={{ maxWidth: '1220px', margin: '0 auto', padding: '24px 20px 64px' }}>
        {/* Navigation Tabs */}
        <div
          style={{
            display: 'flex',
            gap: '8px',
            flexWrap: 'wrap',
            marginBottom: '24px',
            borderBottom: '1px solid rgba(255,255,255,0.08)',
            paddingBottom: '14px',
          }}
        >
          {[
            { id: 'schedule' as const, label: 'Schedule / Send Agent', icon: <CalendarClock size={15} /> },
            { id: 'avatars' as const, label: `Faces & Custom Avatars (${selectableFaces.length})`, icon: <UserCircle2 size={15} /> },
            { id: 'meetings' as const, label: `My Meetings (${meetings.length})`, icon: <Video size={15} /> },
            { id: 'credits' as const, label: 'Buy Credits', icon: <CreditCard size={15} /> },
          ].map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '8px',
                  padding: '10px 16px',
                  borderRadius: '12px',
                  border: active ? '1px solid rgba(139, 92, 246, 0.5)' : '1px solid rgba(255,255,255,0.08)',
                  background: active ? 'rgba(139, 92, 246, 0.18)' : 'rgba(15, 23, 42, 0.55)',
                  color: active ? '#f8fafc' : '#94a3b8',
                  fontSize: '13px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {tab.icon}
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* ==================== TAB 1: SCHEDULE / SEND AGENT ==================== */}
        {activeTab === 'schedule' && (
          <form onSubmit={handleDispatchMeeting} style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '20px' }}>
            {/* Step 1: Pick Face or Saved Agent */}
            <section
              style={{
                padding: '22px',
                borderRadius: '18px',
                background: 'rgba(15, 23, 42, 0.65)',
                border: '1px solid rgba(255,255,255,0.08)',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '12px',
                  flexWrap: 'wrap',
                  marginBottom: '16px',
                }}
              >
                <div>
                  <h2 style={{ margin: 0, fontSize: '17px', fontWeight: 700 }}>1. Select Your AI Agent&apos;s Face</h2>
                  <p style={{ margin: '4px 0 0', fontSize: '13px', color: '#94a3b8' }}>
                    Choose a photorealistic Phoenix-4.5 face or one of your trained custom avatars.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTab('avatars')}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    padding: '8px 14px',
                    borderRadius: '10px',
                    background: 'rgba(139, 92, 246, 0.14)',
                    border: '1px solid rgba(139, 92, 246, 0.35)',
                    color: '#c4b5fd',
                    fontSize: '12px',
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  <Upload size={13} /> Use Your Own Avatar (${config?.customAvatarFeeUsd ?? 49})
                </button>
              </div>

              {/* Optional Saved Agent Quick-Picker */}
              {savedAgents.length > 0 && (
                <div style={{ marginBottom: '16px' }}>
                  <div style={{ fontSize: '11px', fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase', marginBottom: '8px' }}>
                    Saved Agents (with @tavusinvite.com calendar email)
                  </div>
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    {savedAgents.map((ag) => (
                      <button
                        key={ag.id}
                        type="button"
                        onClick={() => {
                          setSelectedAgentId(ag.id);
                          setSelectedFaceId(ag.faceId);
                          setAgentName(ag.name);
                          setInstructions(ag.systemPrompt);
                          setGreeting(ag.greeting);
                        }}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '8px',
                          padding: '7px 12px',
                          borderRadius: '10px',
                          border:
                            selectedAgentId === ag.id
                              ? '1px solid #34d399'
                              : '1px solid rgba(255,255,255,0.12)',
                          background:
                            selectedAgentId === ag.id
                              ? 'rgba(16, 185, 129, 0.15)'
                              : 'rgba(255,255,255,0.04)',
                          color: '#f1f5f9',
                          fontSize: '12px',
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        <Bot size={14} color="#6ee7b7" />
                        {ag.name} ({ag.faceName})
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Face Grid */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(136px, 1fr))',
                  gap: '12px',
                }}
              >
                {selectableFaces.map((face) => {
                  const isSelected = selectedFace?.faceId === face.faceId;
                  return (
                    <div
                      key={face.faceId}
                      onClick={() => {
                        setSelectedFaceId(face.faceId);
                        setSelectedAgentId('');
                        setAgentName(face.faceName);
                      }}
                      style={{
                        borderRadius: '14px',
                        overflow: 'hidden',
                        cursor: 'pointer',
                        background: 'rgba(2, 6, 23, 0.75)',
                        border: isSelected ? '2px solid #34d399' : '1px solid rgba(255,255,255,0.09)',
                        boxShadow: isSelected ? '0 0 0 3px rgba(52, 211, 153, 0.18)' : 'none',
                        transition: 'transform 0.15s ease',
                      }}
                    >
                      <div style={{ position: 'relative', aspectRatio: '4 / 3', background: '#0f172a' }}>
                        {face.thumbnailImageUrl && (
                          <img
                            src={face.thumbnailImageUrl}
                            alt={face.faceName}
                            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                          />
                        )}
                        {face.isCustom && (
                          <span
                            style={{
                              position: 'absolute',
                              top: '6px',
                              left: '6px',
                              fontSize: '10px',
                              fontWeight: 700,
                              padding: '2px 7px',
                              borderRadius: '999px',
                              background: 'rgba(139, 92, 246, 0.9)',
                              color: '#fff',
                            }}
                          >
                            My Avatar
                          </span>
                        )}
                        {isSelected && (
                          <span
                            style={{
                              position: 'absolute',
                              top: '6px',
                              right: '6px',
                              width: '22px',
                              height: '22px',
                              borderRadius: '50%',
                              background: '#10b981',
                              color: '#052e16',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                            }}
                          >
                            <Check size={13} strokeWidth={3} />
                          </span>
                        )}
                        {face.thumbnailVideoUrl && (
                          <button
                            type="button"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              setPreviewVideo({ name: face.faceName, url: face.thumbnailVideoUrl });
                            }}
                            style={{
                              position: 'absolute',
                              right: '6px',
                              bottom: '6px',
                              width: '26px',
                              height: '26px',
                              borderRadius: '50%',
                              border: 'none',
                              background: 'rgba(5, 9, 14, 0.85)',
                              color: '#6ee7b7',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              cursor: 'pointer',
                            }}
                            title={`Preview ${face.faceName}`}
                          >
                            <Play size={11} />
                          </button>
                        )}
                      </div>
                      <div style={{ padding: '8px 10px' }}>
                        <div style={{ fontSize: '12px', fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {face.faceName}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Step 2 & 3 Side by Side */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 340px), 1fr))', gap: '20px' }}>
              {/* Step 2: Meeting Link & Schedule */}
              <section
                style={{
                  padding: '22px',
                  borderRadius: '18px',
                  background: 'rgba(15, 23, 42, 0.65)',
                  border: '1px solid rgba(255,255,255,0.08)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '14px',
                }}
              >
                <h2 style={{ margin: 0, fontSize: '17px', fontWeight: 700 }}>2. Meeting Link &amp; Schedule</h2>

                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#cbd5e1', marginBottom: '6px' }}>
                    Meeting Title
                  </label>
                  <input
                    value={meetingTitle}
                    onChange={(e) => setMeetingTitle(e.target.value)}
                    placeholder="e.g. Q4 Client Demo with Acme Corp"
                    required
                    style={{
                      width: '100%',
                      padding: '11px 13px',
                      borderRadius: '10px',
                      border: '1px solid rgba(255,255,255,0.12)',
                      background: 'rgba(2, 6, 23, 0.75)',
                      color: '#f8fafc',
                      fontSize: '14px',
                      boxSizing: 'border-box',
                    }}
                  />
                </div>

                <div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px' }}>
                    <label style={{ fontSize: '12px', fontWeight: 600, color: '#cbd5e1' }}>
                      Google Meet / Zoom / Teams URL
                    </label>
                    <span
                      style={{
                        fontSize: '11px',
                        fontWeight: 700,
                        color: platformBadge.color,
                      }}
                    >
                      {platformBadge.label}
                    </span>
                  </div>
                  <input
                    value={meetingUrl}
                    onChange={(e) => setMeetingUrl(e.target.value)}
                    placeholder="https://meet.google.com/abc-defg-hij (or leave blank for instant room)"
                    style={{
                      width: '100%',
                      padding: '11px 13px',
                      borderRadius: '10px',
                      border: '1px solid rgba(255,255,255,0.12)',
                      background: 'rgba(2, 6, 23, 0.75)',
                      color: '#f8fafc',
                      fontSize: '14px',
                      boxSizing: 'border-box',
                    }}
                  />
                  <div style={{ fontSize: '11px', color: '#94a3b8', marginTop: '5px' }}>
                    Tip: In Google Meet, admit the agent from the waiting room if external guest approval is on.
                  </div>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#cbd5e1', marginBottom: '6px' }}>
                    Agent Display Name in Call
                  </label>
                  <input
                    value={agentName}
                    onChange={(e) => setAgentName(e.target.value)}
                    placeholder="e.g. Maya — Nexora AI"
                    required
                    style={{
                      width: '100%',
                      padding: '11px 13px',
                      borderRadius: '10px',
                      border: '1px solid rgba(255,255,255,0.12)',
                      background: 'rgba(2, 6, 23, 0.75)',
                      color: '#f8fafc',
                      fontSize: '14px',
                      boxSizing: 'border-box',
                    }}
                  />
                </div>

                {/* Join Now vs Schedule */}
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#cbd5e1', marginBottom: '6px' }}>
                    When should the agent join?
                  </label>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                    {[
                      { id: 'NOW' as const, label: 'Join Right Now' },
                      { id: 'SCHEDULED' as const, label: 'Schedule Date & Time' },
                    ].map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setDispatchMode(opt.id)}
                        style={{
                          padding: '10px',
                          borderRadius: '10px',
                          border:
                            dispatchMode === opt.id
                              ? '1px solid #34d399'
                              : '1px solid rgba(255,255,255,0.12)',
                          background:
                            dispatchMode === opt.id
                              ? 'rgba(16, 185, 129, 0.16)'
                              : 'rgba(2, 6, 23, 0.6)',
                          color: dispatchMode === opt.id ? '#6ee7b7' : '#94a3b8',
                          fontSize: '13px',
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {dispatchMode === 'SCHEDULED' && (
                  <div>
                    <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#cbd5e1', marginBottom: '6px' }}>
                      Scheduled Start Time (Your Local Time)
                    </label>
                    <input
                      type="datetime-local"
                      value={scheduledForLocal}
                      onChange={(e) => setScheduledForLocal(e.target.value)}
                      required
                      style={{
                        width: '100%',
                        padding: '11px 13px',
                        borderRadius: '10px',
                        border: '1px solid rgba(255,255,255,0.12)',
                        background: 'rgba(2, 6, 23, 0.75)',
                        color: '#f8fafc',
                        fontSize: '14px',
                        boxSizing: 'border-box',
                      }}
                    />
                  </div>
                )}

                {/* Max Duration */}
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#cbd5e1', marginBottom: '6px' }}>
                    Max Call Duration (${hourlyRate}/hr — unused minutes auto-refunded)
                  </label>
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    {DURATION_OPTIONS.map((mins) => {
                      const active = maxDurationMinutes === mins;
                      const cost = estimateCostCents(mins, config?.hourlyRateCents || 2900);
                      return (
                        <button
                          key={mins}
                          type="button"
                          onClick={() => setMaxDurationMinutes(mins)}
                          style={{
                            padding: '8px 12px',
                            borderRadius: '10px',
                            border: active ? '1px solid #a78bfa' : '1px solid rgba(255,255,255,0.12)',
                            background: active ? 'rgba(139, 92, 246, 0.2)' : 'rgba(2, 6, 23, 0.6)',
                            color: active ? '#f8fafc' : '#94a3b8',
                            fontSize: '12px',
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          {mins}m • {formatCents(cost)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </section>

              {/* Step 3: Tell Your AI Agent What to Do */}
              <section
                style={{
                  padding: '22px',
                  borderRadius: '18px',
                  background: 'rgba(15, 23, 42, 0.65)',
                  border: '1px solid rgba(255,255,255,0.08)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '14px',
                }}
              >
                <h2 style={{ margin: 0, fontSize: '17px', fontWeight: 700 }}>3. Tell Your AI Agent What to Do</h2>

                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  {INSTRUCTION_TEMPLATES.map((tpl) => (
                    <button
                      key={tpl.label}
                      type="button"
                      onClick={() => {
                        setInstructions(tpl.instructions);
                        if (!meetingTitle.trim()) setMeetingTitle(tpl.title);
                      }}
                      style={{
                        padding: '6px 10px',
                        borderRadius: '8px',
                        border: '1px solid rgba(255,255,255,0.12)',
                        background: 'rgba(255,255,255,0.04)',
                        color: '#cbd5e1',
                        fontSize: '11px',
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      + {tpl.label}
                    </button>
                  ))}
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#cbd5e1', marginBottom: '6px' }}>
                    Meeting Agenda, Role &amp; Instructions *
                  </label>
                  <textarea
                    value={instructions}
                    onChange={(e) => setInstructions(e.target.value)}
                    rows={6}
                    required
                    placeholder="Describe who the agent represents, what topics/questions to cover, talking points, pricing/facts to know, and how to wrap up..."
                    style={{
                      width: '100%',
                      padding: '12px 13px',
                      borderRadius: '10px',
                      border: '1px solid rgba(255,255,255,0.12)',
                      background: 'rgba(2, 6, 23, 0.75)',
                      color: '#f8fafc',
                      fontSize: '13px',
                      lineHeight: 1.55,
                      resize: 'vertical',
                      boxSizing: 'border-box',
                    }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#cbd5e1', marginBottom: '6px' }}>
                    Opening Greeting (Optional)
                  </label>
                  <input
                    value={greeting}
                    onChange={(e) => setGreeting(e.target.value)}
                    placeholder="Hi everyone! I'm joining on behalf of Lameck to run today's walkthrough..."
                    style={{
                      width: '100%',
                      padding: '11px 13px',
                      borderRadius: '10px',
                      border: '1px solid rgba(255,255,255,0.12)',
                      background: 'rgba(2, 6, 23, 0.75)',
                      color: '#f8fafc',
                      fontSize: '13px',
                      boxSizing: 'border-box',
                    }}
                  />
                </div>

                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', color: '#cbd5e1', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={disclosureEnabled}
                    onChange={(e) => setDisclosureEnabled(e.target.checked)}
                  />
                  <ShieldCheck size={14} color="#34d399" />
                  Transparent AI disclosure (recommended for POPIA/GDPR &amp; Tavus compliance)
                </label>

                {/* Cost Summary & Submit */}
                <div
                  style={{
                    marginTop: 'auto',
                    padding: '14px 16px',
                    borderRadius: '14px',
                    background: 'rgba(2, 6, 23, 0.85)',
                    border: '1px solid rgba(255,255,255,0.1)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '12px',
                    flexWrap: 'wrap',
                  }}
                >
                  <div>
                    <div style={{ fontSize: '12px', color: '#94a3b8' }}>
                      Reserved Credit ({maxDurationMinutes} min cap)
                    </div>
                    <div style={{ fontSize: '20px', fontWeight: 800, color: hasEnoughBalance ? '#6ee7b7' : '#fca5a5' }}>
                      {formatCents(estimatedCostCents)}
                    </div>
                  </div>

                  {hasEnoughBalance ? (
                    <button
                      type="submit"
                      disabled={dispatching || !selectedFace}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '8px',
                        padding: '12px 20px',
                        borderRadius: '12px',
                        border: 'none',
                        background: 'linear-gradient(135deg, #10b981 0%, #059669 100%)',
                        color: '#022c22',
                        fontSize: '14px',
                        fontWeight: 800,
                        cursor: dispatching ? 'wait' : 'pointer',
                      }}
                    >
                      <Send size={15} />
                      {dispatching
                        ? 'Dispatching...'
                        : dispatchMode === 'NOW'
                          ? 'Send AI Agent Now'
                          : 'Schedule AI Agent'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setActiveTab('credits')}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '8px',
                        padding: '12px 18px',
                        borderRadius: '12px',
                        border: 'none',
                        background: 'linear-gradient(135deg, #8b5cf6 0%, #6366f1 100%)',
                        color: '#ffffff',
                        fontSize: '13px',
                        fontWeight: 800,
                        cursor: 'pointer',
                      }}
                    >
                      <CreditCard size={15} /> Buy Credits First
                    </button>
                  )}
                </div>
              </section>
            </div>
          </form>
        )}

        {/* ==================== TAB 2: FACES & CUSTOM AVATARS ==================== */}
        {activeTab === 'avatars' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '22px' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 340px), 1fr))', gap: '20px' }}>
              {/* Custom Avatar Training Card */}
              <form
                onSubmit={handleCreateCustomAvatar}
                style={{
                  padding: '22px',
                  borderRadius: '18px',
                  background: 'rgba(15, 23, 42, 0.68)',
                  border: '1px solid rgba(139, 92, 246, 0.3)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '14px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
                  <h2 style={{ margin: 0, fontSize: '17px', fontWeight: 700 }}>Use Your Own Avatar</h2>
                  <span
                    style={{
                      padding: '4px 10px',
                      borderRadius: '999px',
                      background: 'rgba(139, 92, 246, 0.18)',
                      color: '#c4b5fd',
                      fontSize: '12px',
                      fontWeight: 700,
                    }}
                  >
                    ${config?.customAvatarFeeUsd ?? 49} one-time
                  </span>
                </div>
                <p style={{ margin: 0, fontSize: '13px', color: '#94a3b8', lineHeight: 1.5 }}>
                  Train a personal Phoenix-4.5 digital twin from a single portrait photo (fast) or a 2-minute training
                  video (captures your own voice &amp; expressions).
                </p>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                  {[
                    { id: 'image' as const, label: 'Portrait Photo (Fast)' },
                    { id: 'video' as const, label: '2-Min Video URL' },
                  ].map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setAvatarSourceType(m.id)}
                      style={{
                        padding: '9px',
                        borderRadius: '10px',
                        border: avatarSourceType === m.id ? '1px solid #a78bfa' : '1px solid rgba(255,255,255,0.12)',
                        background: avatarSourceType === m.id ? 'rgba(139, 92, 246, 0.2)' : 'rgba(2,6,23,0.6)',
                        color: avatarSourceType === m.id ? '#f8fafc' : '#94a3b8',
                        fontSize: '12px',
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#cbd5e1', marginBottom: '6px' }}>
                    Avatar Name
                  </label>
                  <input
                    value={avatarName}
                    onChange={(e) => setAvatarName(e.target.value)}
                    placeholder="e.g. Lameck Executive Twin"
                    required
                    style={{
                      width: '100%',
                      padding: '10px 12px',
                      borderRadius: '10px',
                      border: '1px solid rgba(255,255,255,0.12)',
                      background: 'rgba(2, 6, 23, 0.75)',
                      color: '#f8fafc',
                      fontSize: '13px',
                      boxSizing: 'border-box',
                    }}
                  />
                </div>

                {avatarSourceType === 'image' ? (
                  <>
                    <div>
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        onChange={handleAvatarFileSelected}
                        style={{ display: 'none' }}
                      />
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        style={{
                          width: '100%',
                          padding: '14px',
                          borderRadius: '12px',
                          border: '1px dashed rgba(139, 92, 246, 0.45)',
                          background: 'rgba(139, 92, 246, 0.08)',
                          color: '#e2e8f0',
                          fontSize: '13px',
                          fontWeight: 600,
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '8px',
                        }}
                      >
                        <Upload size={15} />
                        {avatarImagePreview ? 'Change Portrait Photo' : 'Upload Front-Facing Portrait (JPG / PNG)'}
                      </button>
                      {avatarImagePreview && (
                        <img
                          src={avatarImagePreview}
                          alt="Avatar preview"
                          style={{
                            marginTop: '10px',
                            width: '100px',
                            height: '100px',
                            objectFit: 'cover',
                            borderRadius: '12px',
                            border: '1px solid rgba(255,255,255,0.15)',
                          }}
                        />
                      )}
                    </div>

                    <div>
                      <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#cbd5e1', marginBottom: '6px' }}>
                        Or Paste Public Image URL
                      </label>
                      <input
                        value={avatarImageUrl}
                        onChange={(e) => setAvatarImageUrl(e.target.value)}
                        placeholder="https://..."
                        style={{
                          width: '100%',
                          padding: '10px 12px',
                          borderRadius: '10px',
                          border: '1px solid rgba(255,255,255,0.12)',
                          background: 'rgba(2, 6, 23, 0.75)',
                          color: '#f8fafc',
                          fontSize: '13px',
                          boxSizing: 'border-box',
                        }}
                      />
                    </div>

                    <div>
                      <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#cbd5e1', marginBottom: '6px' }}>
                        Voice Preset
                      </label>
                      <select
                        value={avatarVoiceId}
                        onChange={(e) => setAvatarVoiceId(e.target.value)}
                        style={{
                          width: '100%',
                          padding: '10px 12px',
                          borderRadius: '10px',
                          border: '1px solid rgba(255,255,255,0.12)',
                          background: 'rgba(2, 6, 23, 0.85)',
                          color: '#f8fafc',
                          fontSize: '13px',
                        }}
                      >
                        {stockFaces
                          .filter((s) => s.defaultVoiceId)
                          .map((s) => (
                            <option key={s.faceId} value={s.defaultVoiceId || ''}>
                              {s.faceName} Voice
                            </option>
                          ))}
                      </select>
                    </div>
                  </>
                ) : (
                  <div>
                    <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#cbd5e1', marginBottom: '6px' }}>
                      Direct Public MP4 Video URL (2 min well-lit speaking footage)
                    </label>
                    <input
                      value={avatarVideoUrl}
                      onChange={(e) => setAvatarVideoUrl(e.target.value)}
                      placeholder="https://.../my-training-video.mp4"
                      required
                      style={{
                        width: '100%',
                        padding: '10px 12px',
                        borderRadius: '10px',
                        border: '1px solid rgba(255,255,255,0.12)',
                        background: 'rgba(2, 6, 23, 0.75)',
                        color: '#f8fafc',
                        fontSize: '13px',
                        boxSizing: 'border-box',
                      }}
                    />
                  </div>
                )}

                <label style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', fontSize: '12px', color: '#cbd5e1', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={avatarConsent}
                    onChange={(e) => setAvatarConsent(e.target.checked)}
                    required
                    style={{ marginTop: '2px' }}
                  />
                  <span>
                    I confirm this is my own likeness (or I have explicit written consent) and agree to Tavus &amp;
                    Nexora likeness policies.
                  </span>
                </label>

                <button
                  type="submit"
                  disabled={creatingAvatar}
                  style={{
                    padding: '12px 16px',
                    borderRadius: '12px',
                    border: 'none',
                    background: 'linear-gradient(135deg, #8b5cf6 0%, #6366f1 100%)',
                    color: '#fff',
                    fontSize: '14px',
                    fontWeight: 700,
                    cursor: creatingAvatar ? 'wait' : 'pointer',
                  }}
                >
                  {creatingAvatar
                    ? 'Submitting to Tavus Phoenix-4.5...'
                    : `Train Custom Avatar ($${config?.customAvatarFeeUsd ?? 49} from Credits)`}
                </button>

                {/* User's Custom Avatars Status List */}
                {customAvatars.length > 0 && (
                  <div style={{ marginTop: '8px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    <div style={{ fontSize: '11px', fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase' }}>
                      Your Custom Avatars
                    </div>
                    {customAvatars.map((av) => (
                      <div
                        key={av.id}
                        style={{
                          padding: '10px 12px',
                          borderRadius: '12px',
                          background: 'rgba(2,6,23,0.75)',
                          border: '1px solid rgba(255,255,255,0.08)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '10px',
                        }}
                      >
                        <div>
                          <div style={{ fontSize: '13px', fontWeight: 700 }}>{av.faceName}</div>
                          <div style={{ fontSize: '11px', color: '#94a3b8' }}>
                            Status: <strong style={{ color: av.status === 'completed' ? '#6ee7b7' : av.status === 'error' ? '#fca5a5' : '#fcd34d' }}>{av.status}</strong>
                            {av.trainingProgress ? ` (${av.trainingProgress})` : ''}
                          </div>
                        </div>
                        {av.status === 'completed' && (
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedFaceId(av.faceId);
                              setAgentName(av.faceName);
                              setActiveTab('schedule');
                            }}
                            style={{
                              padding: '6px 10px',
                              borderRadius: '8px',
                              border: 'none',
                              background: '#10b981',
                              color: '#022c22',
                              fontSize: '11px',
                              fontWeight: 700,
                              cursor: 'pointer',
                            }}
                          >
                            Use Now
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </form>

              {/* Save Reusable Agent + @tavusinvite.com Calendar Identity */}
              <form
                onSubmit={handleCreateSavedAgent}
                style={{
                  padding: '22px',
                  borderRadius: '18px',
                  background: 'rgba(15, 23, 42, 0.68)',
                  border: '1px solid rgba(16, 185, 129, 0.25)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '14px',
                }}
              >
                <div>
                  <h2 style={{ margin: 0, fontSize: '17px', fontWeight: 700 }}>
                    Create Reusable Agent + Calendar Email
                  </h2>
                  <p style={{ margin: '4px 0 0', fontSize: '13px', color: '#94a3b8', lineHeight: 1.5 }}>
                    Save an agent with its own <code style={{ color: '#6ee7b7' }}>@tavusinvite.com</code> address so
                    you can invite it straight from Google Calendar or reuse it across meetings.
                  </p>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#cbd5e1', marginBottom: '6px' }}>
                    Face Selected: <strong style={{ color: '#6ee7b7' }}>{selectedFace?.faceName || 'Select below'}</strong>
                  </label>
                  <select
                    value={selectedFace?.faceId || ''}
                    onChange={(e) => setSelectedFaceId(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '10px 12px',
                      borderRadius: '10px',
                      border: '1px solid rgba(255,255,255,0.12)',
                      background: 'rgba(2, 6, 23, 0.85)',
                      color: '#f8fafc',
                      fontSize: '13px',
                    }}
                  >
                    {selectableFaces.map((f) => (
                      <option key={f.faceId} value={f.faceId}>
                        {f.faceName} {f.isCustom ? '(Custom Avatar)' : '(Stock Phoenix-4.5)'}
                      </option>
                    ))}
                  </select>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#cbd5e1', marginBottom: '6px' }}>
                      Agent Name
                    </label>
                    <input
                      value={newAgentName}
                      onChange={(e) => setNewAgentName(e.target.value)}
                      placeholder="e.g. Sarah Sales AI"
                      required
                      style={{
                        width: '100%',
                        padding: '10px 12px',
                        borderRadius: '10px',
                        border: '1px solid rgba(255,255,255,0.12)',
                        background: 'rgba(2, 6, 23, 0.75)',
                        color: '#f8fafc',
                        fontSize: '13px',
                        boxSizing: 'border-box',
                      }}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#cbd5e1', marginBottom: '6px' }}>
                      Role / Title
                    </label>
                    <input
                      value={newAgentRole}
                      onChange={(e) => setNewAgentRole(e.target.value)}
                      placeholder="Solutions Specialist"
                      style={{
                        width: '100%',
                        padding: '10px 12px',
                        borderRadius: '10px',
                        border: '1px solid rgba(255,255,255,0.12)',
                        background: 'rgba(2, 6, 23, 0.75)',
                        color: '#f8fafc',
                        fontSize: '13px',
                        boxSizing: 'border-box',
                      }}
                    />
                  </div>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#cbd5e1', marginBottom: '6px' }}>
                    Default Instructions &amp; Knowledge
                  </label>
                  <textarea
                    value={newAgentPrompt}
                    onChange={(e) => setNewAgentPrompt(e.target.value)}
                    rows={4}
                    required
                    placeholder="What should this agent always know and do in every meeting?"
                    style={{
                      width: '100%',
                      padding: '10px 12px',
                      borderRadius: '10px',
                      border: '1px solid rgba(255,255,255,0.12)',
                      background: 'rgba(2, 6, 23, 0.75)',
                      color: '#f8fafc',
                      fontSize: '13px',
                      boxSizing: 'border-box',
                    }}
                  />
                </div>

                <button
                  type="submit"
                  disabled={creatingAgent}
                  style={{
                    padding: '12px 16px',
                    borderRadius: '12px',
                    border: 'none',
                    background: 'linear-gradient(135deg, #10b981 0%, #059669 100%)',
                    color: '#022c22',
                    fontSize: '14px',
                    fontWeight: 800,
                    cursor: creatingAgent ? 'wait' : 'pointer',
                  }}
                >
                  {creatingAgent ? 'Provisioning Tavus Agent...' : 'Save Agent & Generate Calendar Email'}
                </button>

                {/* Saved Agents List */}
                {savedAgents.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginTop: '6px' }}>
                    {savedAgents.map((ag) => (
                      <div
                        key={ag.id}
                        style={{
                          padding: '12px',
                          borderRadius: '12px',
                          background: 'rgba(2,6,23,0.75)',
                          border: '1px solid rgba(255,255,255,0.08)',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                          <div>
                            <div style={{ fontSize: '14px', fontWeight: 700 }}>
                              {ag.name} <span style={{ fontSize: '12px', color: '#94a3b8', fontWeight: 500 }}>• {ag.faceName}</span>
                            </div>
                            {ag.conferencingEmail && (
                              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '4px' }}>
                                <code style={{ fontSize: '11px', color: '#6ee7b7' }}>{ag.conferencingEmail}</code>
                                <button
                                  type="button"
                                  onClick={() => copyText(ag.id, ag.conferencingEmail!)}
                                  style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer', padding: '2px' }}
                                >
                                  {copiedId === ag.id ? <Check size={12} color="#34d399" /> : <Copy size={12} />}
                                </button>
                              </div>
                            )}
                          </div>
                          <div style={{ display: 'flex', gap: '6px' }}>
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedAgentId(ag.id);
                                setSelectedFaceId(ag.faceId);
                                setAgentName(ag.name);
                                setInstructions(ag.systemPrompt);
                                setGreeting(ag.greeting);
                                setActiveTab('schedule');
                              }}
                              style={{
                                padding: '6px 10px',
                                borderRadius: '8px',
                                border: '1px solid rgba(52, 211, 153, 0.35)',
                                background: 'rgba(16, 185, 129, 0.14)',
                                color: '#6ee7b7',
                                fontSize: '11px',
                                fontWeight: 700,
                                cursor: 'pointer',
                              }}
                            >
                              Schedule
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteAgent(ag.id)}
                              style={{
                                padding: '6px 8px',
                                borderRadius: '8px',
                                border: '1px solid rgba(248, 113, 113, 0.25)',
                                background: 'rgba(239, 68, 68, 0.1)',
                                color: '#fca5a5',
                                cursor: 'pointer',
                              }}
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </form>
            </div>
          </div>
        )}

        {/* ==================== TAB 3: MY MEETINGS & TRANSCRIPTS ==================== */}
        {activeTab === 'meetings' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            {meetings.length === 0 ? (
              <div
                style={{
                  padding: '48px 24px',
                  borderRadius: '18px',
                  textAlign: 'center',
                  background: 'rgba(15, 23, 42, 0.6)',
                  border: '1px solid rgba(255,255,255,0.08)',
                }}
              >
                <Video size={34} color="#64748b" style={{ marginBottom: '12px' }} />
                <div style={{ fontSize: '16px', fontWeight: 700, marginBottom: '6px' }}>No AI agent meetings yet</div>
                <div style={{ fontSize: '13px', color: '#94a3b8', marginBottom: '18px' }}>
                  Schedule or dispatch your first photorealistic AI agent to Google Meet, Zoom, or Teams.
                </div>
                <button
                  onClick={() => setActiveTab('schedule')}
                  style={{
                    padding: '10px 18px',
                    borderRadius: '10px',
                    border: 'none',
                    background: '#10b981',
                    color: '#022c22',
                    fontSize: '13px',
                    fontWeight: 800,
                    cursor: 'pointer',
                  }}
                >
                  Schedule First Meeting
                </button>
              </div>
            ) : (
              meetings.map((m) => {
                const statusColor =
                  m.status === 'LIVE'
                    ? '#34d399'
                    : m.status === 'SCHEDULED'
                      ? '#38bdf8'
                      : m.status === 'COMPLETED'
                        ? '#a78bfa'
                        : m.status === 'FAILED'
                          ? '#f87171'
                          : '#94a3b8';
                const isBusy = busyMeetingId === m.id;
                return (
                  <div
                    key={m.id}
                    style={{
                      padding: '18px 20px',
                      borderRadius: '16px',
                      background: 'rgba(15, 23, 42, 0.68)',
                      border: `1px solid ${m.status === 'LIVE' ? 'rgba(52, 211, 153, 0.45)' : 'rgba(255,255,255,0.08)'}`,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        justifyContent: 'space-between',
                        gap: '16px',
                        flexWrap: 'wrap',
                      }}
                    >
                      <div style={{ display: 'flex', gap: '14px', alignItems: 'flex-start' }}>
                        {m.faceThumbnailUrl ? (
                          <img
                            src={m.faceThumbnailUrl}
                            alt={m.faceName}
                            style={{
                              width: '54px',
                              height: '54px',
                              borderRadius: '12px',
                              objectFit: 'cover',
                              border: '1px solid rgba(255,255,255,0.12)',
                            }}
                          />
                        ) : (
                          <div
                            style={{
                              width: '54px',
                              height: '54px',
                              borderRadius: '12px',
                              background: 'rgba(139,92,246,0.2)',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                            }}
                          >
                            <Bot size={22} color="#c4b5fd" />
                          </div>
                        )}

                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                            <span style={{ fontSize: '16px', fontWeight: 700 }}>{m.title}</span>
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '4px',
                                fontSize: '11px',
                                fontWeight: 700,
                                padding: '3px 9px',
                                borderRadius: '999px',
                                background: `${statusColor}20`,
                                color: statusColor,
                                border: `1px solid ${statusColor}55`,
                              }}
                            >
                              {m.status === 'LIVE' && <Radio size={11} />}
                              {m.status}
                            </span>
                            <span
                              style={{
                                fontSize: '11px',
                                fontWeight: 600,
                                padding: '3px 8px',
                                borderRadius: '999px',
                                background: 'rgba(255,255,255,0.06)',
                                color: '#cbd5e1',
                              }}
                            >
                              {m.platform.replace('_', ' ')}
                            </span>
                          </div>

                          <div style={{ fontSize: '12px', color: '#94a3b8', marginTop: '5px', display: 'flex', gap: '14px', flexWrap: 'wrap' }}>
                            <span>Agent: <strong style={{ color: '#e2e8f0' }}>{m.agentName}</strong> ({m.faceName})</span>
                            <span>Cap: {m.maxDurationMinutes}m ({formatCents(m.reservedCentsUsd)} reserved)</span>
                            {m.billedCentsUsd > 0 && <span>Billed: {formatCents(m.billedCentsUsd)}</span>}
                            {m.refundedCentsUsd > 0 && (
                              <span style={{ color: '#6ee7b7' }}>Refunded: {formatCents(m.refundedCentsUsd)}</span>
                            )}
                          </div>

                          {m.scheduledFor && m.status === 'SCHEDULED' && (
                            <div style={{ fontSize: '12px', color: '#38bdf8', marginTop: '5px', display: 'flex', alignItems: 'center', gap: '5px' }}>
                              <Clock size={12} /> Scheduled for {new Date(m.scheduledFor).toLocaleString()}
                            </div>
                          )}

                          {m.meetingUrl && (
                            <div style={{ fontSize: '12px', marginTop: '5px' }}>
                              <a
                                href={m.meetingUrl}
                                target="_blank"
                                rel="noreferrer"
                                style={{ color: '#93c5fd', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                              >
                                {m.meetingUrl.slice(0, 68)} <ExternalLink size={11} />
                              </a>
                            </div>
                          )}

                          {m.errorMessage && (
                            <div style={{ marginTop: '8px', fontSize: '12px', color: '#fca5a5' }}>
                              Error: {m.errorMessage}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Action Buttons */}
                      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                        {m.status === 'LIVE' && m.tavusConversationUrl && !m.meetingUrl && (
                          <a
                            href={m.tavusConversationUrl}
                            target="_blank"
                            rel="noreferrer"
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '6px',
                              padding: '8px 12px',
                              borderRadius: '10px',
                              background: 'rgba(16, 185, 129, 0.16)',
                              border: '1px solid rgba(52, 211, 153, 0.4)',
                              color: '#6ee7b7',
                              fontSize: '12px',
                              fontWeight: 700,
                              textDecoration: 'none',
                            }}
                          >
                            <ExternalLink size={13} /> Open Video Room
                          </a>
                        )}

                        {m.status === 'SCHEDULED' && (
                          <button
                            disabled={isBusy}
                            onClick={() => void handleMeetingAction(m.id, 'join-now')}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '6px',
                              padding: '8px 12px',
                              borderRadius: '10px',
                              border: 'none',
                              background: '#10b981',
                              color: '#022c22',
                              fontSize: '12px',
                              fontWeight: 700,
                              cursor: 'pointer',
                            }}
                          >
                            <Play size={12} /> Join Now
                          </button>
                        )}

                        {(m.status === 'LIVE' || m.status === 'SCHEDULED') && (
                          <button
                            disabled={isBusy}
                            onClick={() => void handleMeetingAction(m.id, 'end')}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '6px',
                              padding: '8px 12px',
                              borderRadius: '10px',
                              border: '1px solid rgba(248, 113, 113, 0.4)',
                              background: 'rgba(239, 68, 68, 0.14)',
                              color: '#fca5a5',
                              fontSize: '12px',
                              fontWeight: 700,
                              cursor: 'pointer',
                            }}
                          >
                            <Square size={11} /> {m.status === 'SCHEDULED' ? 'Cancel & Refund' : 'End Call'}
                          </button>
                        )}

                        {m.tavusConversationId && (
                          <button
                            disabled={isBusy}
                            onClick={() => void handleMeetingAction(m.id, 'sync')}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '6px',
                              padding: '8px 12px',
                              borderRadius: '10px',
                              border: '1px solid rgba(255,255,255,0.12)',
                              background: 'rgba(255,255,255,0.05)',
                              color: '#cbd5e1',
                              fontSize: '12px',
                              fontWeight: 600,
                              cursor: 'pointer',
                            }}
                          >
                            <RefreshCw size={12} className={isBusy ? 'animate-spin' : ''} /> Sync
                          </button>
                        )}

                        {(m.transcript?.length || m.summary) && (
                          <button
                            onClick={() =>
                              setExpandedTranscriptId((prev) => (prev === m.id ? null : m.id))
                            }
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '6px',
                              padding: '8px 12px',
                              borderRadius: '10px',
                              border: '1px solid rgba(139, 92, 246, 0.4)',
                              background: 'rgba(139, 92, 246, 0.16)',
                              color: '#c4b5fd',
                              fontSize: '12px',
                              fontWeight: 700,
                              cursor: 'pointer',
                            }}
                          >
                            <FileText size={12} /> Transcript
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Expandable Transcript & Summary */}
                    {expandedTranscriptId === m.id && (
                      <div
                        style={{
                          marginTop: '14px',
                          padding: '14px',
                          borderRadius: '12px',
                          background: 'rgba(2, 6, 23, 0.8)',
                          border: '1px solid rgba(255,255,255,0.08)',
                        }}
                      >
                        {m.summary && (
                          <div style={{ marginBottom: '12px' }}>
                            <div style={{ fontSize: '11px', fontWeight: 700, color: '#6ee7b7', textTransform: 'uppercase', marginBottom: '4px' }}>
                              Meeting Summary
                            </div>
                            <div style={{ fontSize: '13px', color: '#e2e8f0', lineHeight: 1.55 }}>{m.summary}</div>
                          </div>
                        )}
                        {m.transcript && m.transcript.length > 0 && (
                          <div>
                            <div style={{ fontSize: '11px', fontWeight: 700, color: '#c4b5fd', textTransform: 'uppercase', marginBottom: '8px' }}>
                              Conversation Transcript
                            </div>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '280px', overflowY: 'auto' }}>
                              {m.transcript.map((line, idx) => (
                                <div key={idx} style={{ fontSize: '13px', lineHeight: 1.5 }}>
                                  <strong style={{ color: line.role === 'assistant' ? '#6ee7b7' : '#93c5fd' }}>
                                    {line.role === 'assistant' ? m.agentName : 'Participant'}:
                                  </strong>{' '}
                                  <span style={{ color: '#e2e8f0' }}>{line.content}</span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* ==================== TAB 4: BUY CREDITS (PAYSTACK) ==================== */}
        {activeTab === 'credits' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '22px' }}>
            {/* Balance Overview */}
            <div
              style={{
                padding: '24px',
                borderRadius: '18px',
                background: 'linear-gradient(135deg, rgba(16,185,129,0.14) 0%, rgba(139,92,246,0.14) 100%)',
                border: '1px solid rgba(52, 211, 153, 0.28)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: '16px',
              }}
            >
              <div>
                <div style={{ fontSize: '12px', fontWeight: 700, color: '#6ee7b7', textTransform: 'uppercase' }}>
                  Available Meeting Credits
                </div>
                <div style={{ fontSize: '36px', fontWeight: 800, marginTop: '4px' }}>
                  ${wallet?.balanceDollars || '0.00'}
                </div>
                <div style={{ fontSize: '13px', color: '#cbd5e1', marginTop: '4px' }}>
                  ~<strong>{wallet?.remainingMinutes ?? 0} minutes</strong> of photorealistic meeting time at ${hourlyRate}/hr
                </div>
              </div>
              <div style={{ display: 'flex', gap: '20px', fontSize: '13px', color: '#cbd5e1' }}>
                <div>
                  <div style={{ fontSize: '11px', color: '#94a3b8' }}>Total Topped Up</div>
                  <div style={{ fontWeight: 700, fontSize: '16px' }}>
                    {formatCents(wallet?.totalPurchasedCentsUsd || 0)}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: '11px', color: '#94a3b8' }}>Total Spent</div>
                  <div style={{ fontWeight: 700, fontSize: '16px' }}>
                    {formatCents(wallet?.totalSpentCentsUsd || 0)}
                  </div>
                </div>
              </div>
            </div>

            {/* Credit Pack Grid */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
                gap: '14px',
              }}
            >
              {(config?.packages || []).map((pkg) => {
                const zarEst = Math.round((pkg.creditCents / 100) * zarRate);
                const isLoading = checkingOutPkg === pkg.id;
                return (
                  <div
                    key={pkg.id}
                    style={{
                      padding: '20px',
                      borderRadius: '16px',
                      background: 'rgba(15, 23, 42, 0.72)',
                      border: pkg.popular
                        ? '1px solid rgba(52, 211, 153, 0.55)'
                        : '1px solid rgba(255,255,255,0.09)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '10px',
                      position: 'relative',
                    }}
                  >
                    {pkg.popular && (
                      <span
                        style={{
                          position: 'absolute',
                          top: '12px',
                          right: '12px',
                          fontSize: '10px',
                          fontWeight: 800,
                          padding: '3px 8px',
                          borderRadius: '999px',
                          background: '#10b981',
                          color: '#022c22',
                        }}
                      >
                        MOST POPULAR
                      </span>
                    )}
                    <div style={{ fontSize: '15px', fontWeight: 700 }}>{pkg.name}</div>
                    <div>
                      <span style={{ fontSize: '28px', fontWeight: 800 }}>${pkg.creditDollars}</span>
                      <span style={{ fontSize: '12px', color: '#94a3b8', marginLeft: '6px' }}>
                        (~R{zarEst.toLocaleString()})
                      </span>
                    </div>
                    <div style={{ fontSize: '12px', color: '#6ee7b7', fontWeight: 600 }}>
                      ≈ {pkg.minutesEstimate} meeting minutes
                    </div>
                    <div style={{ fontSize: '12px', color: '#94a3b8', lineHeight: 1.45, flex: 1 }}>
                      {pkg.tagline}
                    </div>
                    <button
                      onClick={() => void handleCheckoutPackage(pkg)}
                      disabled={Boolean(checkingOutPkg)}
                      style={{
                        marginTop: '6px',
                        padding: '11px 14px',
                        borderRadius: '10px',
                        border: 'none',
                        background: pkg.popular
                          ? 'linear-gradient(135deg, #10b981 0%, #059669 100%)'
                          : 'rgba(139, 92, 246, 0.25)',
                        color: pkg.popular ? '#022c22' : '#f8fafc',
                        fontSize: '13px',
                        fontWeight: 800,
                        cursor: isLoading ? 'wait' : 'pointer',
                      }}
                    >
                      {isLoading ? 'Opening Paystack...' : 'Buy with Paystack'}
                    </button>
                  </div>
                );
              })}
            </div>

            {/* Transaction Ledger */}
            <section
              style={{
                padding: '20px',
                borderRadius: '16px',
                background: 'rgba(15, 23, 42, 0.6)',
                border: '1px solid rgba(255,255,255,0.08)',
              }}
            >
              <h3 style={{ margin: '0 0 14px', fontSize: '15px', fontWeight: 700 }}>Billing &amp; Credit History</h3>
              {transactions.length === 0 ? (
                <div style={{ fontSize: '13px', color: '#94a3b8' }}>No transactions yet.</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {transactions.map((tx) => (
                    <div
                      key={tx.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '12px',
                        padding: '10px 12px',
                        borderRadius: '10px',
                        background: 'rgba(2, 6, 23, 0.65)',
                        fontSize: '13px',
                      }}
                    >
                      <div>
                        <div style={{ fontWeight: 600, color: '#e2e8f0' }}>{tx.description}</div>
                        <div style={{ fontSize: '11px', color: '#64748b' }}>
                          {new Date(tx.createdAt).toLocaleString()} {tx.reference ? `• ${tx.reference}` : ''}
                        </div>
                      </div>
                      <div
                        style={{
                          fontWeight: 800,
                          color: tx.amountCentsUsd >= 0 ? '#6ee7b7' : '#fca5a5',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {tx.amountCentsUsd >= 0 ? '+' : '-'}
                        {formatCents(Math.abs(tx.amountCentsUsd))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
      </main>

      {/* Preview Video Modal */}
      {previewVideo && (
        <div
          onClick={() => setPreviewVideo(null)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 80,
            background: 'rgba(0,0,0,0.82)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '20px',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              maxWidth: '520px',
              width: '100%',
              borderRadius: '18px',
              overflow: 'hidden',
              background: '#0f172a',
              border: '1px solid rgba(255,255,255,0.14)',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '12px 16px',
                borderBottom: '1px solid rgba(255,255,255,0.08)',
              }}
            >
              <span style={{ fontWeight: 700, fontSize: '14px' }}>{previewVideo.name} — Live Replica Preview</span>
              <button
                onClick={() => setPreviewVideo(null)}
                style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer' }}
              >
                <X size={18} />
              </button>
            </div>
            <video
              src={previewVideo.url}
              controls
              autoPlay
              loop
              style={{ width: '100%', display: 'block', maxHeight: '420px', background: '#000' }}
            />
          </div>
        </div>
      )}
    </div>
  );
};
