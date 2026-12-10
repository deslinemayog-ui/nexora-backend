import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  CalendarClock,
  Check,
  Clock,
  CreditCard,
  FileText,
  Mic,
  MicOff,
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
  Volume2,
  X,
} from 'lucide-react';
import { loadOrSeedFirestoreAgents } from '../firebase';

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

interface StockVoice {
  voiceId: string;
  voiceName: string;
  description: string;
  tags: string[];
}

interface ClonedVoice {
  id: string;
  voiceId: string;
  voiceName: string;
  description?: string;
  sourceAudioUrl: string;
  status: 'started' | 'completed' | 'error';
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
  voiceId?: string;
  voiceName?: string;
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
  voiceName?: string;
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
  transcript?: Array<{ role: 'user' | 'assistant' | 'system'; content: string }>;
  summary?: string;
  errorMessage?: string;
  createdAt: string;
}

interface ChatLogItem {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: string;
  kind?: 'composer' | 'meeting-result' | 'text';
  meeting?: HireMeeting;
}

export interface MeetingAgentChatViewProps {
  userUid: string | null;
  userEmail: string;
  userName: string;
  walletBalanceDollars: string;
  apiFetch: (path: string, init?: RequestInit) => Promise<Response>;
  onBalanceChanged: (newBalanceDollars: string) => void;
  onOpenTopUp: () => void;
  onRequireAuth: () => void;
  onClose?: () => void;
}

const DEFAULT_HOURLY_RATE_CENTS = 2900;
const CUSTOM_AVATAR_FEE_CENTS = 4900;
const DURATION_OPTIONS = [15, 30, 60, 90, 120];

const PROMPT_CHIPS = [
  {
    id: 'demo',
    label: 'Host my client product demo on Google Meet',
    title: 'Client Product Demo & Discovery Call',
    duration: 30,
    instructions:
      'Represent our company warmly on this client product demo. Ask about their current workflow pain points, walk them through our solution benefits clearly, handle pricing or timeline questions honestly, and confirm next steps.',
  },
  {
    id: 'standup',
    label: 'Join my team standup & take structured notes',
    title: 'Team Sync & Action Items',
    duration: 15,
    instructions:
      'Attend the standup as an attentive AI colleague. Listen carefully to everyone, speak concisely when addressed, track completed items, priorities, and blockers, and deliver a clear recap at the end.',
  },
  {
    id: 'sales',
    label: 'Run a Zoom / Teams sales qualification call',
    title: 'Sales Qualification & Onboarding Call',
    duration: 30,
    instructions:
      'Welcome the prospect, qualify their team size, timeline, and budget naturally, highlight how our product solves their bottleneck, and propose a follow-up technical call.',
  },
  {
    id: 'calendar',
    label: 'Save a reusable AI agent preset for future meetings',
    title: '',
    duration: 30,
    instructions: '',
    openCalendarStudio: true,
  },
];

function formatPlatformName(platform: HireMeeting['platform']): string {
  switch (platform) {
    case 'GOOGLE_MEET':
      return 'Google Meet';
    case 'ZOOM':
      return 'Zoom';
    case 'TEAMS':
      return 'Microsoft Teams';
    case 'TAVUS_ROOM':
    default:
      return 'Nexora Video Room';
  }
}

function estimateCostCents(minutes: number, hourlyRateCents = DEFAULT_HOURLY_RATE_CENTS): number {
  return Math.ceil((minutes / 60) * hourlyRateCents);
}

function formatCents(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function detectPlatformBadge(url: string): { label: string; color: string } {
  const clean = url.trim().toLowerCase();
  if (!clean) return { label: 'Nexora Instant Video Room', color: '#a78bfa' };
  if (clean.includes('meet.google.com')) return { label: 'Google Meet', color: '#34d399' };
  if (clean.includes('zoom.us') || clean.includes('zoom.com')) return { label: 'Zoom', color: '#38bdf8' };
  if (clean.includes('teams.microsoft.com') || clean.includes('teams.live.com')) {
    return { label: 'Microsoft Teams', color: '#818cf8' };
  }
  return { label: 'External Meeting Link', color: '#fbbf24' };
}

function defaultScheduleDateTime(): string {
  const d = new Date(Date.now() + 30 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const MeetingAgentChatView: React.FC<MeetingAgentChatViewProps> = ({
  userUid,
  userEmail,
  userName,
  walletBalanceDollars,
  apiFetch,
  onBalanceChanged,
  onOpenTopUp,
  onRequireAuth,
  onClose,
}) => {
  const [subTab, setSubTab] = useState<'chat' | 'studio' | 'meetings'>('chat');
  const [stockFaces, setStockFaces] = useState<StockFace[]>([]);
  const [customAvatars, setCustomAvatars] = useState<CustomAvatar[]>([]);
  const [stockVoices, setStockVoices] = useState<StockVoice[]>([]);
  const [clonedVoices, setClonedVoices] = useState<ClonedVoice[]>([]);
  const [savedAgents, setSavedAgents] = useState<SavedAgent[]>([]);
  const [meetings, setMeetings] = useState<HireMeeting[]>([]);
  const [hourlyRateCents, setHourlyRateCents] = useState<number>(DEFAULT_HOURLY_RATE_CENTS);
  const [loading, setLoading] = useState(false);

  const [toast, setToast] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [previewVideo, setPreviewVideo] = useState<{ name: string; url: string } | null>(null);
  const [activeVideoRoom, setActiveVideoRoom] = useState<{ title: string; url: string; meetingId: string } | null>(null);
  const [expandedTranscriptId, setExpandedTranscriptId] = useState<string | null>(null);

  // Selected Face + Voice in Chat
  const [selectedFaceId, setSelectedFaceId] = useState('');
  const [selectedVoiceId, setSelectedVoiceId] = useState(''); // empty = face's default voice
  const [selectedAgentId, setSelectedAgentId] = useState('');
  const [agentName, setAgentName] = useState('');

  // Chat Thread & Mission Composer State
  const [chatInput, setChatInput] = useState('');
  const [chatLog, setChatLog] = useState<ChatLogItem[]>([]);
  const [showComposerCard, setShowComposerCard] = useState(false);
  const [meetingTitle, setMeetingTitle] = useState('');
  const [meetingUrl, setMeetingUrl] = useState('');
  const [dispatchMode, setDispatchMode] = useState<'NOW' | 'SCHEDULED'>('NOW');
  const [scheduledForLocal, setScheduledForLocal] = useState(defaultScheduleDateTime);
  const [maxDurationMinutes, setMaxDurationMinutes] = useState(30);
  const [instructions, setInstructions] = useState('');
  const [greeting, setGreeting] = useState('');
  const [disclosureEnabled, setDisclosureEnabled] = useState(true);
  const [dispatching, setDispatching] = useState(false);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  // Custom Avatar Creator State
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
  const photoInputRef = useRef<HTMLInputElement | null>(null);

  // Voice Cloning (Mic Recorder + Audio Upload) State
  const [voiceName, setVoiceName] = useState('');
  const [voiceDescription, setVoiceDescription] = useState('');
  const [voiceAudioUrl, setVoiceAudioUrl] = useState('');
  const [voiceAudioBase64, setVoiceAudioBase64] = useState('');
  const [voiceAudioMime, setVoiceAudioMime] = useState('audio/webm');
  const [voiceAudioPreviewUrl, setVoiceAudioPreviewUrl] = useState('');
  const [voiceConsent, setVoiceConsent] = useState(false);
  const [cloningVoice, setCloningVoice] = useState(false);
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const recordTimerRef = useRef<number | null>(null);
  const audioFileInputRef = useRef<HTMLInputElement | null>(null);

  // Reusable Saved Agent (Calendar Email) State
  const [newAgentName, setNewAgentName] = useState('');
  const [newAgentRole, setNewAgentRole] = useState('AI Meeting Delegate');
  const [newAgentPrompt, setNewAgentPrompt] = useState('');
  const [creatingAgent, setCreatingAgent] = useState(false);
  const [busyMeetingId, setBusyMeetingId] = useState<string | null>(null);

  const showToast = useCallback((type: 'success' | 'error', text: string) => {
    setToast({ type, text });
    window.setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 6000);
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const uidQuery = userUid ? `?userUid=${encodeURIComponent(userUid)}` : '';
      const promises: Promise<any>[] = [
        apiFetch(`/api/v1/hire-agent/faces${uidQuery}`),
        apiFetch(`/api/v1/hire-agent/voices${uidQuery}`),
        loadOrSeedFirestoreAgents().catch(() => []),
        apiFetch('/api/v1/hire-agent/config'),
      ];
      if (userUid) {
        const dashQs = new URLSearchParams({
          userUid,
          email: userEmail || '',
          displayName: userName || '',
        });
        promises.push(apiFetch(`/api/v1/hire-agent/dashboard?${dashQs.toString()}`));
      }

      const [facesRes, voicesRes, fsAgents, cfgRes, dashRes] = await Promise.all(promises);
      const facesJson = await facesRes?.json().catch(() => null);
      const voicesJson = await voicesRes?.json().catch(() => null);
      const cfgJson = await cfgRes?.json().catch(() => null);
      const dashJson = dashRes ? await dashRes.json().catch(() => null) : null;

      const fsMeeting = Array.isArray(fsAgents)
        ? fsAgents.find((a: any) => a.agentType === 'MEETING_AGENT')
        : null;
      if (fsMeeting && typeof fsMeeting.costPerSubmissionCents === 'number' && fsMeeting.costPerSubmissionCents > 0) {
        setHourlyRateCents(Math.round(fsMeeting.costPerSubmissionCents));
      } else if (typeof dashJson?.data?.config?.hourlyRateCents === 'number' && dashJson.data.config.hourlyRateCents > 0) {
        setHourlyRateCents(Math.round(dashJson.data.config.hourlyRateCents));
      } else if (typeof cfgJson?.data?.hourlyRateCents === 'number' && cfgJson.data.config.hourlyRateCents > 0) {
        setHourlyRateCents(Math.round(cfgJson.data.hourlyRateCents));
      }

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

      if (voicesJson?.ok && voicesJson.data) {
        setStockVoices(voicesJson.data.stockVoices || []);
        setClonedVoices(voicesJson.data.clonedVoices || []);
      }

      if (dashJson?.ok && dashJson.data) {
        setSavedAgents(dashJson.data.agents || []);
        setMeetings(dashJson.data.meetings || []);
        if (dashJson.data.wallet?.balanceDollars) {
          onBalanceChanged(dashJson.data.wallet.balanceDollars);
        }
      }
    } catch {
      // non-fatal
    } finally {
      setLoading(false);
    }
  }, [apiFetch, onBalanceChanged, userEmail, userName, userUid]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    return () => {
      if (recordTimerRef.current) window.clearInterval(recordTimerRef.current);
      mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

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

  const selectableVoices = useMemo(() => {
    const readyCloned = clonedVoices
      .filter((v) => v.status === 'completed')
      .map((v) => ({
        voiceId: v.voiceId,
        voiceName: v.voiceName,
        label: `${v.voiceName} (My Cloned Voice)`,
        isCloned: true,
      }));
    const catalog = stockVoices.map((v) => ({
      voiceId: v.voiceId,
      voiceName: v.voiceName,
      label: `${v.voiceName}${v.tags.length ? ` • ${v.tags.slice(0, 2).join(', ')}` : ''}`,
      isCloned: false,
    }));
    return [...readyCloned, ...catalog];
  }, [clonedVoices, stockVoices]);

  const selectedVoice = useMemo(
    () => selectableVoices.find((v) => v.voiceId === selectedVoiceId) || null,
    [selectableVoices, selectedVoiceId],
  );

  const walletCents = Math.round((parseFloat(walletBalanceDollars || '0') || 0) * 100);
  const hourlyRateUsd = hourlyRateCents / 100;
  const hourlyRateLabel = Number.isInteger(hourlyRateUsd)
    ? String(hourlyRateUsd)
    : hourlyRateUsd.toFixed(2);
  const estimatedCostCents = estimateCostCents(maxDurationMinutes, hourlyRateCents);
  const hasEnoughBalance = walletCents >= estimatedCostCents;
  const platformBadge = detectPlatformBadge(meetingUrl);
  const remainingMinutes = Math.floor((walletCents / Math.max(1, hourlyRateCents)) * 60);

  const scrollChatBottom = () => {
    window.setTimeout(() => {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }, 60);
  };

  const handlePromptChip = (chip: (typeof PROMPT_CHIPS)[number]) => {
    if (chip.openCalendarStudio) {
      setSubTab('meetings');
      return;
    }
    const faceLabel = selectedFace?.faceName || 'your AI agent';
    setMeetingTitle(chip.title);
    setMaxDurationMinutes(chip.duration);
    setInstructions(chip.instructions);
    setShowComposerCard(true);
    setChatLog((prev) => [
      ...prev,
      {
        id: `u_${Date.now()}`,
        role: 'user',
        text: chip.label,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      },
      {
        id: `a_${Date.now() + 1}`,
        role: 'assistant',
        text: `Got it! I prepared **${faceLabel}** for "${chip.title}". Paste your Google Meet, Zoom, or Microsoft Teams link below (or leave blank for an instant video room), adjust the instructions, and launch.`,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        kind: 'composer',
      },
    ]);
    scrollChatBottom();
  };

  const handleChatSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const text = chatInput.trim();
    if (!text) return;
    setChatInput('');

    // Extract any meeting link typed directly in chat
    const urlMatch = text.match(/https?:\/\/[^\s]+/i);
    if (urlMatch) {
      setMeetingUrl(urlMatch[0]);
    }

    // Extract duration hint (e.g. "15 min", "60 minutes", "1 hour")
    const minMatch = text.match(/\b(\d{1,3})\s*(?:min|mins|minutes)\b/i);
    const hrMatch = text.match(/\b(\d)\s*(?:hr|hrs|hour|hours)\b/i);
    if (minMatch) {
      const parsed = Math.max(15, Math.min(120, Number(minMatch[1])));
      const nearest = DURATION_OPTIONS.reduce((a, b) =>
        Math.abs(b - parsed) < Math.abs(a - parsed) ? b : a,
      );
      setMaxDurationMinutes(nearest);
    } else if (hrMatch) {
      const parsed = Math.min(120, Number(hrMatch[1]) * 60);
      setMaxDurationMinutes(parsed >= 120 ? 120 : 60);
    }

    const cleanedInstructions = urlMatch ? text.replace(urlMatch[0], '').trim() : text;
    if (cleanedInstructions.length >= 6) {
      setInstructions(cleanedInstructions);
    }
    if (!meetingTitle.trim()) {
      setMeetingTitle(`${selectedFace?.faceName || 'AI Agent'} Meeting`);
    }

    setShowComposerCard(true);
    setChatLog((prev) => [
      ...prev,
      {
        id: `u_${Date.now()}`,
        role: 'user',
        text,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      },
      {
        id: `a_${Date.now() + 1}`,
        role: 'assistant',
        text: urlMatch
          ? `Detected your **${detectPlatformBadge(urlMatch[0]).label}** link and loaded your instructions for **${selectedFace?.faceName || 'your AI agent'}**. Confirm the duration and click Send below!`
          : `Ready to brief **${selectedFace?.faceName || 'your AI agent'}**! Add your Google Meet, Zoom, or Teams link below (or leave blank for an instant Nexora Video Room) and launch.`,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        kind: 'composer',
      },
    ]);
    scrollChatBottom();
  };

  const handleDispatchMeeting = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userUid) {
      onRequireAuth();
      return;
    }
    if (!selectedFace) return;
    if (!instructions.trim()) {
      showToast('error', 'Please describe what your AI agent should do in the meeting.');
      return;
    }
    if (!hasEnoughBalance) {
      onOpenTopUp();
      showToast(
        'error',
        `Need ${formatCents(estimatedCostCents)} in credits (balance: $${walletBalanceDollars}). Unused minutes are auto-refunded!`,
      );
      return;
    }

    setDispatching(true);
    try {
      const scheduledIso =
        dispatchMode === 'SCHEDULED' && scheduledForLocal
          ? new Date(scheduledForLocal).toISOString()
          : undefined;

      const res = await apiFetch('/api/v1/hire-agent/meetings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userUid,
          userEmail: userEmail || `${userUid}@nexora.local`,
          agentId: selectedAgentId || undefined,
          agentName: (agentName || selectedFace.faceName).trim(),
          faceId: selectedFace.faceId,
          faceName: selectedFace.faceName,
          faceThumbnailUrl: selectedFace.thumbnailImageUrl,
          voiceId: selectedVoice?.voiceId || undefined,
          voiceName: selectedVoice?.voiceName || undefined,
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
      setChatLog((prev) => [
        ...prev,
        {
          id: `res_${Date.now()}`,
          role: 'assistant',
          text:
            created.status === 'FAILED'
              ? `Could not dispatch ${created.agentName}: ${created.errorMessage || 'Please check your meeting link and try again.'} Your ${formatCents(created.reservedCentsUsd)} was automatically refunded.`
              : created.status === 'SCHEDULED'
                ? `${created.agentName} is scheduled for ${new Date(created.scheduledFor || '').toLocaleString()} (${formatPlatformName(created.platform)}).`
                : created.meetingUrl
                  ? `${created.agentName} is joining your ${formatPlatformName(created.platform)} call now! Admit them from the waiting room if prompted.`
                  : `${created.agentName} is live in your Nexora Video Room!`,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          kind: 'meeting-result',
          meeting: created,
        },
      ]);
      setShowComposerCard(false);
      setMeetingUrl('');
      await loadAll();
      scrollChatBottom();
    } catch (err: any) {
      showToast('error', err?.message || 'Could not dispatch AI agent.');
    } finally {
      setDispatching(false);
    }
  };

  // ==================== IN-BROWSER MIC VOICE RECORDER ====================
  const startVoiceRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      const preferredMime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/mp4')
          ? 'audio/mp4'
          : 'audio/webm';
      const recorder = new MediaRecorder(stream, { mimeType: preferredMime });
      const chunks: Blob[] = [];

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };
      recorder.onstop = () => {
        const cleanMime = preferredMime.split(';')[0] || 'audio/webm';
        const blob = new Blob(chunks, { type: cleanMime });
        const preview = URL.createObjectURL(blob);
        setVoiceAudioPreviewUrl(preview);
        setVoiceAudioMime(cleanMime);
        setVoiceAudioUrl('');
        const reader = new FileReader();
        reader.onload = () => {
          setVoiceAudioBase64(String(reader.result || ''));
        };
        reader.readAsDataURL(blob);
        stream.getTracks().forEach((t) => t.stop());
      };

      recorder.start(250);
      mediaRecorderRef.current = recorder;
      setIsRecordingVoice(true);
      setRecordingSeconds(0);
      recordTimerRef.current = window.setInterval(() => {
        setRecordingSeconds((s) => s + 1);
      }, 1000);
    } catch {
      showToast('error', 'Microphone access was blocked. Allow microphone permission or upload an audio file.');
    }
  };

  const stopVoiceRecording = () => {
    if (recordTimerRef.current) {
      window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
    setIsRecordingVoice(false);
  };

  const handleAudioFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 18 * 1024 * 1024) {
      showToast('error', 'Audio file must be under 18 MB.');
      return;
    }
    setVoiceAudioMime(file.type || 'audio/mpeg');
    setVoiceAudioPreviewUrl(URL.createObjectURL(file));
    setVoiceAudioUrl('');
    const reader = new FileReader();
    reader.onload = () => {
      setVoiceAudioBase64(String(reader.result || ''));
    };
    reader.readAsDataURL(file);
  };

  const handleCloneVoice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userUid) {
      onRequireAuth();
      return;
    }
    setCloningVoice(true);
    try {
      const res = await apiFetch('/api/v1/hire-agent/voices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userUid,
          email: userEmail || '',
          voiceName: voiceName.trim(),
          description: voiceDescription.trim() || undefined,
          trainingAudioUrl: voiceAudioUrl.trim() || undefined,
          audioBase64: !voiceAudioUrl.trim() ? voiceAudioBase64 || undefined : undefined,
          audioMimeType: voiceAudioMime,
          voiceConsentConfirmed: voiceConsent,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) {
        throw new Error(json?.error || 'Could not clone voice.');
      }
      showToast(
        'success',
        `Voice "${voiceName}" is being trained by Nexora AI! It takes ~1–3 minutes to become ready, then you can pair it with any face.`,
      );
      setVoiceName('');
      setVoiceDescription('');
      setVoiceAudioUrl('');
      setVoiceAudioBase64('');
      setVoiceAudioPreviewUrl('');
      setVoiceConsent(false);
      await loadAll();
    } catch (err: any) {
      showToast('error', err?.message || 'Voice cloning failed.');
    } finally {
      setCloningVoice(false);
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
    if (!userUid) {
      onRequireAuth();
      return;
    }
    if (walletCents < CUSTOM_AVATAR_FEE_CENTS) {
      onOpenTopUp();
      showToast('error', 'Custom avatar training costs $49.00 from your Nexora credits.');
      return;
    }
    setCreatingAvatar(true);
    try {
      const res = await apiFetch('/api/v1/hire-agent/avatars', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userUid,
          email: userEmail || '',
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
      showToast('success', `Custom avatar "${avatarName}" started training in Nexora AI Studio!`);
      setAvatarName('');
      setAvatarImageBase64('');
      setAvatarImagePreview('');
      setAvatarImageUrl('');
      setAvatarVideoUrl('');
      setAvatarConsent(false);
      await loadAll();
    } catch (err: any) {
      showToast('error', err?.message || 'Custom avatar training failed.');
    } finally {
      setCreatingAvatar(false);
    }
  };

  const handleCreateSavedAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userUid) {
      onRequireAuth();
      return;
    }
    if (!selectedFace) return;
    setCreatingAgent(true);
    try {
      const res = await apiFetch('/api/v1/hire-agent/agents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userUid,
          email: userEmail || '',
          name: newAgentName.trim(),
          roleTitle: newAgentRole.trim(),
          faceId: selectedFace.faceId,
          faceName: selectedFace.faceName,
          faceThumbnailUrl: selectedFace.thumbnailImageUrl,
          voiceId: selectedVoice?.voiceId || undefined,
          voiceName: selectedVoice?.voiceName || undefined,
          systemPrompt: newAgentPrompt.trim(),
          disclosureEnabled: true,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) {
        throw new Error(json?.error || 'Could not create calendar agent.');
      }
      showToast('success', `Saved AI agent "${newAgentName}" for quick reuse in future meetings!`);
      setNewAgentName('');
      setNewAgentPrompt('');
      await loadAll();
    } catch (err: any) {
      showToast('error', err?.message || 'Could not save agent.');
    } finally {
      setCreatingAgent(false);
    }
  };

  const handleDeleteAgent = async (agentId: string) => {
    if (!userUid) return;
    await apiFetch(
      `/api/v1/hire-agent/agents/${encodeURIComponent(agentId)}?userUid=${encodeURIComponent(userUid)}`,
      { method: 'DELETE' },
    ).catch(() => undefined);
    await loadAll();
  };

  const handleMeetingAction = async (meetingId: string, action: 'join-now' | 'end' | 'sync') => {
    if (!userUid) return;
    setBusyMeetingId(meetingId);
    try {
      const res = await apiFetch(
        `/api/v1/hire-agent/meetings/${encodeURIComponent(meetingId)}/${action}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userUid }),
        },
      );
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) {
        throw new Error(json?.error || 'Action failed');
      }
      if (action === 'end') {
        const m: HireMeeting = json.data;
        showToast(
          'success',
          m.refundedCentsUsd > 0
            ? `Meeting ended. Refunded ${formatCents(m.refundedCentsUsd)} back to your Nexora credits.`
            : 'Meeting ended.',
        );
      } else if (action === 'join-now') {
        showToast('success', 'AI agent dispatched to your meeting now!');
      } else {
        showToast('success', 'Meeting status & transcript refreshed.');
      }
      await loadAll();
    } catch (err: any) {
      showToast('error', err?.message || 'Action failed.');
    } finally {
      setBusyMeetingId(null);
    }
  };

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        minHeight: 0,
        position: 'relative',
        color: '#f1f5f9',
      }}
    >
      {/* Toast */}
      {toast && (
        <div
          style={{
            position: 'fixed',
            top: '70px',
            right: '20px',
            zIndex: 90,
            maxWidth: '400px',
            padding: '12px 16px',
            borderRadius: '12px',
            background: toast.type === 'success' ? 'rgba(6, 78, 59, 0.96)' : 'rgba(127, 29, 29, 0.96)',
            border: `1px solid ${toast.type === 'success' ? '#34d399' : '#f87171'}`,
            color: '#fff',
            fontSize: '12.5px',
            fontWeight: 600,
            boxShadow: '0 14px 36px rgba(0,0,0,0.45)',
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
          }}
        >
          <span>{toast.text}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            style={{ background: 'none', border: 'none', color: '#cbd5e1', cursor: 'pointer', marginLeft: 'auto' }}
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Workspace Sub-Header */}
      <div
        style={{
          padding: '12px 20px',
          borderBottom: '1px solid rgba(255,255,255,0.08)',
          background: 'rgba(15, 23, 42, 0.65)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '7px',
              fontSize: '14px',
              fontWeight: 800,
              color: '#f8fafc',
            }}
          >
            <Video size={16} color="#c4b5fd" />
            <span>AI Meeting Agent</span>
          </div>
          <span
            style={{
              fontSize: '11px',
              fontWeight: 700,
              padding: '3px 9px',
              borderRadius: '999px',
              background: 'rgba(139, 92, 246, 0.16)',
              border: '1px solid rgba(139, 92, 246, 0.35)',
              color: '#c4b5fd',
            }}
          >
            ${hourlyRateLabel}/hr • Shared Credits (~{remainingMinutes}m available)
          </span>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              fontSize: '11px',
              color: '#94a3b8',
            }}
          >
            <ShieldCheck size={12} color="#34d399" /> For client demos, sales &amp; team meetings
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
          {[
            { id: 'chat' as const, label: 'Avatars & Chat' },
            { id: 'studio' as const, label: 'Add Face / Clone Voice' },
            { id: 'meetings' as const, label: `Meetings (${meetings.length})` },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              style={{
                padding: '6px 12px',
                borderRadius: '9px',
                border: subTab === t.id ? '1px solid rgba(167, 139, 250, 0.55)' : '1px solid rgba(255,255,255,0.1)',
                background: subTab === t.id ? 'rgba(139, 92, 246, 0.22)' : 'rgba(255,255,255,0.04)',
                color: subTab === t.id ? '#fff' : '#94a3b8',
                fontSize: '12px',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              {t.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => void loadAll()}
            disabled={loading}
            title="Refresh"
            style={{
              padding: '6px 8px',
              borderRadius: '8px',
              border: '1px solid rgba(255,255,255,0.1)',
              background: 'rgba(255,255,255,0.04)',
              color: '#cbd5e1',
              cursor: 'pointer',
            }}
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
          </button>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              title="Back to main agents"
              style={{
                padding: '6px 8px',
                borderRadius: '8px',
                border: '1px solid rgba(255,255,255,0.1)',
                background: 'rgba(255,255,255,0.04)',
                color: '#cbd5e1',
                cursor: 'pointer',
              }}
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>

      {/* ==================== SUB-TAB 1: CHAT FIRST WITH AVATARS ==================== */}
      {subTab === 'chat' && (
        <>
          <div
            style={{
              flex: 1,
              overflowY: 'auto',
              padding: '20px',
              display: 'flex',
              flexDirection: 'column',
              gap: '18px',
              maxWidth: '980px',
              width: '100%',
              margin: '0 auto',
            }}
          >
            {/* Assistant Opening Bubble with Live AI Avatars FIRST */}
            <div style={{ display: 'flex', gap: '12px', alignItems: 'flex-start' }}>
              <div
                style={{
                  width: '34px',
                  height: '34px',
                  borderRadius: '10px',
                  background: 'linear-gradient(135deg, #8b5cf6 0%, #10b981 100%)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <Sparkles size={16} color="#fff" />
              </div>

              <div style={{ flex: 1, minWidth: 0 }}>
                <div
                  style={{
                    padding: '16px 18px',
                    borderRadius: '16px',
                    background: 'rgba(15, 23, 42, 0.78)',
                    border: '1px solid rgba(255,255,255,0.09)',
                  }}
                >
                  <div style={{ fontSize: '14px', lineHeight: 1.55, color: '#e2e8f0', marginBottom: '14px' }}>
                    Hi <strong>{userName || 'there'}</strong>! Choose a photorealistic AI human avatar below (or add
                    your own face &amp; clone your voice), then pick a prompt or type what your AI agent should do in
                    your Google Meet, Zoom, or Teams call.
                  </div>

                  {/* Interactive Avatar Strip FIRST inside Chat */}
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fill, minmax(118px, 1fr))',
                      gap: '10px',
                      marginBottom: '14px',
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
                            borderRadius: '12px',
                            overflow: 'hidden',
                            cursor: 'pointer',
                            background: 'rgba(2, 6, 23, 0.85)',
                            border: isSelected ? '2px solid #34d399' : '1px solid rgba(255,255,255,0.1)',
                            boxShadow: isSelected ? '0 0 0 3px rgba(52, 211, 153, 0.16)' : 'none',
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
                                  top: '5px',
                                  left: '5px',
                                  fontSize: '9px',
                                  fontWeight: 800,
                                  padding: '2px 6px',
                                  borderRadius: '999px',
                                  background: '#8b5cf6',
                                  color: '#fff',
                                }}
                              >
                                Yours
                              </span>
                            )}
                            {isSelected && (
                              <span
                                style={{
                                  position: 'absolute',
                                  top: '5px',
                                  right: '5px',
                                  width: '20px',
                                  height: '20px',
                                  borderRadius: '50%',
                                  background: '#10b981',
                                  color: '#022c22',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                }}
                              >
                                <Check size={12} strokeWidth={3} />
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
                                  right: '5px',
                                  bottom: '5px',
                                  width: '24px',
                                  height: '24px',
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
                                <Play size={10} />
                              </button>
                            )}
                          </div>
                          <div
                            style={{
                              padding: '6px 8px',
                              fontSize: '11.5px',
                              fontWeight: 700,
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {face.faceName}
                          </div>
                        </div>
                      );
                    })}

                    {/* Add Your Own Face Tile */}
                    <button
                      type="button"
                      onClick={() => setSubTab('studio')}
                      style={{
                        borderRadius: '12px',
                        padding: '10px',
                        border: '1px dashed rgba(167, 139, 250, 0.5)',
                        background: 'rgba(139, 92, 246, 0.1)',
                        color: '#ddd6fe',
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '6px',
                        minHeight: '110px',
                        textAlign: 'center',
                      }}
                    >
                      <Plus size={18} color="#c4b5fd" />
                      <span style={{ fontSize: '11.5px', fontWeight: 700 }}>Add Your Face</span>
                      <span style={{ fontSize: '10px', color: '#a78bfa' }}>$49 one-time</span>
                    </button>

                    {/* Clone Your Voice Tile */}
                    <button
                      type="button"
                      onClick={() => setSubTab('studio')}
                      style={{
                        borderRadius: '12px',
                        padding: '10px',
                        border: '1px dashed rgba(52, 211, 153, 0.5)',
                        background: 'rgba(16, 185, 129, 0.08)',
                        color: '#a7f3d0',
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '6px',
                        minHeight: '110px',
                        textAlign: 'center',
                      }}
                    >
                      <Mic size={18} color="#6ee7b7" />
                      <span style={{ fontSize: '11.5px', fontWeight: 700 }}>Clone Voice</span>
                      <span style={{ fontSize: '10px', color: '#6ee7b7' }}>Free • 30s mic</span>
                    </button>
                  </div>

                  {/* Voice Picker Row */}
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '10px',
                      flexWrap: 'wrap',
                      padding: '10px 12px',
                      borderRadius: '12px',
                      background: 'rgba(2, 6, 23, 0.65)',
                      border: '1px solid rgba(255,255,255,0.07)',
                      marginBottom: '14px',
                    }}
                  >
                    <Volume2 size={15} color="#6ee7b7" />
                    <span style={{ fontSize: '12px', fontWeight: 700, color: '#cbd5e1' }}>Voice:</span>
                    <select
                      value={selectedVoiceId}
                      onChange={(e) => setSelectedVoiceId(e.target.value)}
                      style={{
                        flex: 1,
                        minWidth: '200px',
                        padding: '7px 10px',
                        borderRadius: '8px',
                        border: '1px solid rgba(255,255,255,0.12)',
                        background: 'rgba(15, 23, 42, 0.9)',
                        color: '#f8fafc',
                        fontSize: '12.5px',
                      }}
                    >
                      <option value="">Use {selectedFace?.faceName || 'Avatar'}&apos;s Default Voice</option>
                      {selectableVoices.map((v) => (
                        <option key={v.voiceId} value={v.voiceId}>
                          {v.label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => setSubTab('studio')}
                      style={{
                        padding: '6px 10px',
                        borderRadius: '8px',
                        border: '1px solid rgba(52, 211, 153, 0.35)',
                        background: 'rgba(16, 185, 129, 0.12)',
                        color: '#6ee7b7',
                        fontSize: '11.5px',
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      + Clone My Voice
                    </button>
                  </div>

                  {/* Quick Clickable Prompts */}
                  <div style={{ fontSize: '11px', fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase', marginBottom: '8px' }}>
                    Or click a quick prompt to configure {selectedFace?.faceName || 'your agent'}:
                  </div>
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    {PROMPT_CHIPS.map((chip) => (
                      <button
                        key={chip.id}
                        type="button"
                        onClick={() => handlePromptChip(chip)}
                        style={{
                          padding: '8px 13px',
                          borderRadius: '999px',
                          border: '1px solid rgba(167, 139, 250, 0.35)',
                          background: 'rgba(139, 92, 246, 0.12)',
                          color: '#ede9fe',
                          fontSize: '12px',
                          fontWeight: 600,
                          cursor: 'pointer',
                          textAlign: 'left',
                        }}
                      >
                        {chip.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* Dynamic Chat Turns */}
            {chatLog.map((item) => (
              <div
                key={item.id}
                style={{
                  display: 'flex',
                  justifyContent: item.role === 'user' ? 'flex-end' : 'flex-start',
                  gap: '10px',
                }}
              >
                {item.role === 'assistant' && (
                  <div
                    style={{
                      width: '32px',
                      height: '32px',
                      borderRadius: '10px',
                      background: 'rgba(139, 92, 246, 0.25)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    <Bot size={15} color="#c4b5fd" />
                  </div>
                )}
                <div
                  style={{
                    maxWidth: item.role === 'user' ? '72%' : '86%',
                    padding: '12px 15px',
                    borderRadius: '14px',
                    background:
                      item.role === 'user'
                        ? 'linear-gradient(135deg, #005c4b 0%, #059669 100%)'
                        : 'rgba(15, 23, 42, 0.8)',
                    border:
                      item.role === 'user'
                        ? '1px solid rgba(52, 211, 153, 0.35)'
                        : '1px solid rgba(255,255,255,0.09)',
                    fontSize: '13.5px',
                    lineHeight: 1.55,
                  }}
                >
                  <div>{item.text.replace(/\*\*/g, '')}</div>

                  {item.kind === 'meeting-result' && item.meeting && (
                    <div
                      style={{
                        marginTop: '10px',
                        padding: '12px',
                        borderRadius: '10px',
                        background: 'rgba(2, 6, 23, 0.75)',
                        border: '1px solid rgba(255,255,255,0.08)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '10px',
                        flexWrap: 'wrap',
                      }}
                    >
                      <div style={{ fontSize: '12px', color: '#cbd5e1' }}>
                        <strong>{item.meeting.title}</strong> • {item.meeting.status} •{' '}
                        {formatCents(item.meeting.reservedCentsUsd)} reserved
                      </div>
                      <div style={{ display: 'flex', gap: '8px' }}>
                        {item.meeting.tavusConversationUrl && !item.meeting.meetingUrl && (
                          <button
                            type="button"
                            onClick={() =>
                              setActiveVideoRoom({
                                title: item.meeting!.title,
                                url: item.meeting!.tavusConversationUrl!,
                                meetingId: item.meeting!.id,
                              })
                            }
                            style={{
                              padding: '6px 10px',
                              borderRadius: '8px',
                              border: 'none',
                              background: '#10b981',
                              color: '#022c22',
                              fontSize: '11.5px',
                              fontWeight: 700,
                              cursor: 'pointer',
                            }}
                          >
                            Enter Nexora Room
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setSubTab('meetings')}
                          style={{
                            padding: '6px 10px',
                            borderRadius: '8px',
                            border: '1px solid rgba(255,255,255,0.14)',
                            background: 'rgba(255,255,255,0.06)',
                            color: '#e2e8f0',
                            fontSize: '11.5px',
                            fontWeight: 600,
                            cursor: 'pointer',
                          }}
                        >
                          Manage &amp; Transcript
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            ))}

            {/* Inline Meeting Dispatch Composer Card inside Chat */}
            {showComposerCard && selectedFace && (
              <form
                onSubmit={handleDispatchMeeting}
                style={{
                  padding: '18px 20px',
                  borderRadius: '16px',
                  background: 'rgba(15, 23, 42, 0.88)',
                  border: '1px solid rgba(52, 211, 153, 0.35)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '12px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    {selectedFace.thumbnailImageUrl && (
                      <img
                        src={selectedFace.thumbnailImageUrl}
                        alt={selectedFace.faceName}
                        style={{ width: '40px', height: '40px', borderRadius: '10px', objectFit: 'cover' }}
                      />
                    )}
                    <div>
                      <div style={{ fontSize: '14px', fontWeight: 800 }}>
                        Configure {agentName || selectedFace.faceName}
                      </div>
                      <div style={{ fontSize: '11.5px', color: '#94a3b8' }}>
                        Voice: {selectedVoice ? selectedVoice.voiceName : `${selectedFace.faceName} (Default)`} •{' '}
                        <span style={{ color: platformBadge.color, fontWeight: 700 }}>{platformBadge.label}</span>
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowComposerCard(false)}
                    style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer' }}
                  >
                    <X size={16} />
                  </button>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 600, color: '#cbd5e1', marginBottom: '4px' }}>
                      Meeting Title
                    </label>
                    <input
                      value={meetingTitle}
                      onChange={(e) => setMeetingTitle(e.target.value)}
                      placeholder="e.g. Client Product Demo"
                      required
                      style={{
                        width: '100%',
                        padding: '9px 11px',
                        borderRadius: '9px',
                        border: '1px solid rgba(255,255,255,0.12)',
                        background: 'rgba(2, 6, 23, 0.8)',
                        color: '#f8fafc',
                        fontSize: '13px',
                        boxSizing: 'border-box',
                      }}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 600, color: '#cbd5e1', marginBottom: '4px' }}>
                      Google Meet / Zoom / Teams URL
                    </label>
                    <input
                      value={meetingUrl}
                      onChange={(e) => setMeetingUrl(e.target.value)}
                      placeholder="https://meet.google.com/abc-defg-hij (or blank for instant room)"
                      style={{
                        width: '100%',
                        padding: '9px 11px',
                        borderRadius: '9px',
                        border: '1px solid rgba(255,255,255,0.12)',
                        background: 'rgba(2, 6, 23, 0.8)',
                        color: '#f8fafc',
                        fontSize: '13px',
                        boxSizing: 'border-box',
                      }}
                    />
                  </div>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 600, color: '#cbd5e1', marginBottom: '4px' }}>
                    What should {agentName || selectedFace.faceName} do in this meeting?
                  </label>
                  <textarea
                    value={instructions}
                    onChange={(e) => setInstructions(e.target.value)}
                    rows={3}
                    required
                    style={{
                      width: '100%',
                      padding: '9px 11px',
                      borderRadius: '9px',
                      border: '1px solid rgba(255,255,255,0.12)',
                      background: 'rgba(2, 6, 23, 0.8)',
                      color: '#f8fafc',
                      fontSize: '13px',
                      lineHeight: 1.5,
                      boxSizing: 'border-box',
                    }}
                  />
                </div>

                <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    {(['NOW', 'SCHEDULED'] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setDispatchMode(mode)}
                        style={{
                          padding: '7px 11px',
                          borderRadius: '8px',
                          border: dispatchMode === mode ? '1px solid #34d399' : '1px solid rgba(255,255,255,0.12)',
                          background: dispatchMode === mode ? 'rgba(16, 185, 129, 0.16)' : 'rgba(2,6,23,0.6)',
                          color: dispatchMode === mode ? '#6ee7b7' : '#94a3b8',
                          fontSize: '12px',
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        {mode === 'NOW' ? 'Join Now' : 'Schedule Later'}
                      </button>
                    ))}
                  </div>

                  {dispatchMode === 'SCHEDULED' && (
                    <input
                      type="datetime-local"
                      value={scheduledForLocal}
                      onChange={(e) => setScheduledForLocal(e.target.value)}
                      required
                      style={{
                        padding: '7px 10px',
                        borderRadius: '8px',
                        border: '1px solid rgba(255,255,255,0.12)',
                        background: 'rgba(2, 6, 23, 0.8)',
                        color: '#f8fafc',
                        fontSize: '12px',
                      }}
                    />
                  )}

                  <div style={{ display: 'flex', gap: '5px', flexWrap: 'wrap', marginLeft: 'auto' }}>
                    {DURATION_OPTIONS.map((mins) => (
                      <button
                        key={mins}
                        type="button"
                        onClick={() => setMaxDurationMinutes(mins)}
                        style={{
                          padding: '6px 9px',
                          borderRadius: '8px',
                          border: maxDurationMinutes === mins ? '1px solid #a78bfa' : '1px solid rgba(255,255,255,0.1)',
                          background: maxDurationMinutes === mins ? 'rgba(139, 92, 246, 0.22)' : 'rgba(2,6,23,0.6)',
                          color: maxDurationMinutes === mins ? '#fff' : '#94a3b8',
                          fontSize: '11.5px',
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        {mins}m ({formatCents(estimateCostCents(mins, hourlyRateCents))})
                      </button>
                    ))}
                  </div>
                </div>

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '12px',
                    flexWrap: 'wrap',
                    paddingTop: '8px',
                    borderTop: '1px solid rgba(255,255,255,0.08)',
                  }}
                >
                  <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11.5px', color: '#94a3b8', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={disclosureEnabled}
                      onChange={(e) => setDisclosureEnabled(e.target.checked)}
                    />
                    Transparent AI disclosure (unused minutes auto-refunded)
                  </label>

                  {hasEnoughBalance ? (
                    <button
                      type="submit"
                      disabled={dispatching}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '7px',
                        padding: '10px 18px',
                        borderRadius: '10px',
                        border: 'none',
                        background: 'linear-gradient(135deg, #10b981 0%, #059669 100%)',
                        color: '#022c22',
                        fontSize: '13px',
                        fontWeight: 800,
                        cursor: dispatching ? 'wait' : 'pointer',
                      }}
                    >
                      <Send size={14} />
                      {dispatching
                        ? 'Dispatching...'
                        : dispatchMode === 'NOW'
                          ? `Send ${selectedFace.faceName} Now (${formatCents(estimatedCostCents)})`
                          : `Schedule (${formatCents(estimatedCostCents)})`}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={onOpenTopUp}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '7px',
                        padding: '10px 16px',
                        borderRadius: '10px',
                        border: 'none',
                        background: 'linear-gradient(135deg, #8b5cf6 0%, #6366f1 100%)',
                        color: '#fff',
                        fontSize: '13px',
                        fontWeight: 800,
                        cursor: 'pointer',
                      }}
                    >
                      <CreditCard size={14} /> Top Up Credits (Need {formatCents(estimatedCostCents)})
                    </button>
                  )}
                </div>
              </form>
            )}

            <div ref={chatEndRef} />
          </div>

          {/* Bottom Chat Bar */}
          <form
            onSubmit={handleChatSubmit}
            style={{
              padding: '12px 20px 16px',
              borderTop: '1px solid rgba(255,255,255,0.08)',
              background: 'rgba(5, 9, 14, 0.92)',
            }}
          >
            <div
              style={{
                maxWidth: '940px',
                margin: '0 auto',
                display: 'flex',
                gap: '10px',
                alignItems: 'center',
                background: 'rgba(15, 23, 42, 0.85)',
                border: '1px solid rgba(255,255,255,0.12)',
                borderRadius: '14px',
                padding: '6px 8px 6px 14px',
              }}
            >
              <input
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                placeholder={`Tell ${selectedFace?.faceName || 'your AI agent'} what to do (paste a Google Meet/Zoom/Teams link + instructions)...`}
                style={{
                  flex: 1,
                  background: 'transparent',
                  border: 'none',
                  outline: 'none',
                  color: '#f8fafc',
                  fontSize: '13.5px',
                }}
              />
              <button
                type="submit"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '9px 15px',
                  borderRadius: '10px',
                  border: 'none',
                  background: 'linear-gradient(135deg, #8b5cf6 0%, #10b981 100%)',
                  color: '#fff',
                  fontSize: '12.5px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                <Send size={13} /> Brief Agent
              </button>
            </div>
          </form>
        </>
      )}

      {/* ==================== SUB-TAB 2: ADD YOUR FACE & CLONE YOUR VOICE ==================== */}
      {subTab === 'studio' && (
        <div
          style={{
            flex: 1,
            overflowY: 'auto',
            padding: '20px',
            maxWidth: '1080px',
            width: '100%',
            margin: '0 auto',
          }}
        >
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 330px), 1fr))', gap: '20px' }}>
            {/* VOICE CLONING STUDIO (Browser Mic + Audio Upload) */}
            <form
              onSubmit={handleCloneVoice}
              style={{
                padding: '20px',
                borderRadius: '16px',
                background: 'rgba(15, 23, 42, 0.72)',
                border: '1px solid rgba(52, 211, 153, 0.3)',
                display: 'flex',
                flexDirection: 'column',
                gap: '13px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <Mic size={17} color="#6ee7b7" /> Clone Your Own Voice
                </h3>
                <span
                  style={{
                    fontSize: '11px',
                    fontWeight: 700,
                    padding: '3px 9px',
                    borderRadius: '999px',
                    background: 'rgba(16, 185, 129, 0.16)',
                    color: '#6ee7b7',
                  }}
                >
                  Free • Ready in ~2 min
                </span>
              </div>

              <p style={{ margin: 0, fontSize: '12.5px', color: '#94a3b8', lineHeight: 1.5 }}>
                Record 20–60 seconds of clear speech in a quiet room (or upload an MP3/WAV clip). Pair your cloned
                voice with any of the 16 stock faces or your own portrait photo!
              </p>

              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: '10px',
                  background: 'rgba(2, 6, 23, 0.7)',
                  border: '1px solid rgba(255,255,255,0.07)',
                  fontSize: '11.5px',
                  color: '#cbd5e1',
                  lineHeight: 1.5,
                }}
              >
                <strong style={{ color: '#6ee7b7' }}>Sample script to read aloud:</strong> &ldquo;Hi everyone, thanks
                so much for joining today&apos;s call. I&apos;m excited to walk you through our plan, answer your
                questions clearly, and make sure we leave with concrete next steps for the week.&rdquo;
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#cbd5e1', marginBottom: '5px' }}>
                  Voice Name
                </label>
                <input
                  value={voiceName}
                  onChange={(e) => setVoiceName(e.target.value)}
                  placeholder="e.g. Lameck Natural Voice"
                  required
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: '10px',
                    border: '1px solid rgba(255,255,255,0.12)',
                    background: 'rgba(2, 6, 23, 0.78)',
                    color: '#f8fafc',
                    fontSize: '13px',
                    boxSizing: 'border-box',
                  }}
                />
              </div>

              {/* Record vs Upload Audio Controls */}
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                {!isRecordingVoice ? (
                  <button
                    type="button"
                    onClick={() => void startVoiceRecording()}
                    style={{
                      flex: 1,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '7px',
                      padding: '11px 14px',
                      borderRadius: '10px',
                      border: '1px solid rgba(52, 211, 153, 0.45)',
                      background: 'rgba(16, 185, 129, 0.16)',
                      color: '#6ee7b7',
                      fontSize: '12.5px',
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    <Mic size={15} /> Record Mic Sample
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={stopVoiceRecording}
                    style={{
                      flex: 1,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '7px',
                      padding: '11px 14px',
                      borderRadius: '10px',
                      border: '1px solid #f87171',
                      background: 'rgba(239, 68, 68, 0.25)',
                      color: '#fecaca',
                      fontSize: '12.5px',
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    <MicOff size={15} /> Stop Recording ({recordingSeconds}s)
                  </button>
                )}

                <input
                  ref={audioFileInputRef}
                  type="file"
                  accept="audio/*,video/mp4"
                  onChange={handleAudioFileSelected}
                  style={{ display: 'none' }}
                />
                <button
                  type="button"
                  onClick={() => audioFileInputRef.current?.click()}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    padding: '11px 14px',
                    borderRadius: '10px',
                    border: '1px solid rgba(255,255,255,0.14)',
                    background: 'rgba(255,255,255,0.05)',
                    color: '#e2e8f0',
                    fontSize: '12.5px',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  <Upload size={14} /> Upload Audio
                </button>
              </div>

              {voiceAudioPreviewUrl && (
                <audio controls src={voiceAudioPreviewUrl} style={{ width: '100%', height: '36px' }} />
              )}

              <div>
                <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 600, color: '#94a3b8', marginBottom: '5px' }}>
                  Or Paste Public Audio/MP4 URL
                </label>
                <input
                  value={voiceAudioUrl}
                  onChange={(e) => setVoiceAudioUrl(e.target.value)}
                  placeholder="https://.../voice-sample.mp3"
                  style={{
                    width: '100%',
                    padding: '9px 11px',
                    borderRadius: '9px',
                    border: '1px solid rgba(255,255,255,0.12)',
                    background: 'rgba(2, 6, 23, 0.78)',
                    color: '#f8fafc',
                    fontSize: '12.5px',
                    boxSizing: 'border-box',
                  }}
                />
              </div>

              <label style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', fontSize: '11.5px', color: '#cbd5e1', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={voiceConsent}
                  onChange={(e) => setVoiceConsent(e.target.checked)}
                  required
                  style={{ marginTop: '2px' }}
                />
                <span>I confirm this is my own voice (or I hold written permission to clone it).</span>
              </label>

              <button
                type="submit"
                disabled={cloningVoice}
                style={{
                  padding: '11px 16px',
                  borderRadius: '10px',
                  border: 'none',
                  background: 'linear-gradient(135deg, #10b981 0%, #059669 100%)',
                  color: '#022c22',
                  fontSize: '13.5px',
                  fontWeight: 800,
                  cursor: cloningVoice ? 'wait' : 'pointer',
                }}
              >
                {cloningVoice ? 'Cloning Voice...' : 'Clone Voice Now'}
              </button>

              {clonedVoices.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '4px' }}>
                  <div style={{ fontSize: '11px', fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase' }}>
                    Your Cloned Voices
                  </div>
                  {clonedVoices.map((v) => (
                    <div
                      key={v.id}
                      style={{
                        padding: '8px 10px',
                        borderRadius: '9px',
                        background: 'rgba(2,6,23,0.75)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        fontSize: '12px',
                      }}
                    >
                      <div>
                        <strong>{v.voiceName}</strong>{' '}
                        <span
                          style={{
                            color: v.status === 'completed' ? '#6ee7b7' : v.status === 'error' ? '#fca5a5' : '#fcd34d',
                          }}
                        >
                          ({v.status})
                        </span>
                      </div>
                      {v.status === 'completed' && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedVoiceId(v.voiceId);
                            setAvatarVoiceId(v.voiceId);
                            setSubTab('chat');
                          }}
                          style={{
                            padding: '4px 8px',
                            borderRadius: '6px',
                            border: 'none',
                            background: '#10b981',
                            color: '#022c22',
                            fontSize: '11px',
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          Use Voice
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </form>

            {/* CUSTOM AVATAR CREATOR (Photo or 2-Min Video) */}
            <form
              onSubmit={handleCreateCustomAvatar}
              style={{
                padding: '20px',
                borderRadius: '16px',
                background: 'rgba(15, 23, 42, 0.72)',
                border: '1px solid rgba(139, 92, 246, 0.35)',
                display: 'flex',
                flexDirection: 'column',
                gap: '13px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <UserCircle2 size={17} color="#c4b5fd" /> Add Your Own Avatar
                </h3>
                <span
                  style={{
                    fontSize: '11px',
                    fontWeight: 700,
                    padding: '3px 9px',
                    borderRadius: '999px',
                    background: 'rgba(139, 92, 246, 0.18)',
                    color: '#c4b5fd',
                  }}
                >
                  $49 from Credits
                </span>
              </div>

              <p style={{ margin: 0, fontSize: '12.5px', color: '#94a3b8', lineHeight: 1.5 }}>
                Upload a front-facing portrait photo and attach your cloned voice (fastest!) — or provide a 2-minute
                training video URL for full likeness &amp; native voice capture.
              </p>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                {[
                  { id: 'image' as const, label: 'Portrait Photo + Voice' },
                  { id: 'video' as const, label: '2-Min Video URL' },
                ].map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setAvatarSourceType(m.id)}
                    style={{
                      padding: '8px',
                      borderRadius: '9px',
                      border: avatarSourceType === m.id ? '1px solid #a78bfa' : '1px solid rgba(255,255,255,0.12)',
                      background: avatarSourceType === m.id ? 'rgba(139, 92, 246, 0.22)' : 'rgba(2,6,23,0.6)',
                      color: avatarSourceType === m.id ? '#fff' : '#94a3b8',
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
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#cbd5e1', marginBottom: '5px' }}>
                  Avatar Name
                </label>
                <input
                  value={avatarName}
                  onChange={(e) => setAvatarName(e.target.value)}
                  placeholder="e.g. Lameck Digital Twin"
                  required
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: '10px',
                    border: '1px solid rgba(255,255,255,0.12)',
                    background: 'rgba(2, 6, 23, 0.78)',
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
                      ref={photoInputRef}
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      onChange={handleAvatarFileSelected}
                      style={{ display: 'none' }}
                    />
                    <button
                      type="button"
                      onClick={() => photoInputRef.current?.click()}
                      style={{
                        width: '100%',
                        padding: '12px',
                        borderRadius: '10px',
                        border: '1px dashed rgba(167, 139, 250, 0.5)',
                        background: 'rgba(139, 92, 246, 0.08)',
                        color: '#e2e8f0',
                        fontSize: '12.5px',
                        fontWeight: 600,
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '7px',
                      }}
                    >
                      <Upload size={14} />
                      {avatarImagePreview ? 'Change Portrait Photo' : 'Upload Portrait Photo (JPG / PNG)'}
                    </button>
                    {avatarImagePreview && (
                      <img
                        src={avatarImagePreview}
                        alt="Preview"
                        style={{
                          marginTop: '8px',
                          width: '84px',
                          height: '84px',
                          borderRadius: '10px',
                          objectFit: 'cover',
                        }}
                      />
                    )}
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#cbd5e1', marginBottom: '5px' }}>
                      Pair with Voice (Cloned or Stock)
                    </label>
                    <select
                      value={avatarVoiceId}
                      onChange={(e) => setAvatarVoiceId(e.target.value)}
                      style={{
                        width: '100%',
                        padding: '9px 11px',
                        borderRadius: '9px',
                        border: '1px solid rgba(255,255,255,0.12)',
                        background: 'rgba(2, 6, 23, 0.85)',
                        color: '#f8fafc',
                        fontSize: '12.5px',
                      }}
                    >
                      {selectableVoices.map((v) => (
                        <option key={v.voiceId} value={v.voiceId}>
                          {v.label}
                        </option>
                      ))}
                      {stockFaces
                        .filter((s) => s.defaultVoiceId)
                        .map((s) => (
                          <option key={s.faceId} value={s.defaultVoiceId || ''}>
                            {s.faceName} Default Voice
                          </option>
                        ))}
                    </select>
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 600, color: '#94a3b8', marginBottom: '5px' }}>
                      Or Paste Public Image URL
                    </label>
                    <input
                      value={avatarImageUrl}
                      onChange={(e) => setAvatarImageUrl(e.target.value)}
                      placeholder="https://.../portrait.jpg"
                      style={{
                        width: '100%',
                        padding: '9px 11px',
                        borderRadius: '9px',
                        border: '1px solid rgba(255,255,255,0.12)',
                        background: 'rgba(2, 6, 23, 0.78)',
                        color: '#f8fafc',
                        fontSize: '12.5px',
                        boxSizing: 'border-box',
                      }}
                    />
                  </div>
                </>
              ) : (
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: '#cbd5e1', marginBottom: '5px' }}>
                    Direct Public MP4 Video URL (2 min well-lit speaking clip)
                  </label>
                  <input
                    value={avatarVideoUrl}
                    onChange={(e) => setAvatarVideoUrl(e.target.value)}
                    placeholder="https://.../training-video.mp4"
                    required
                    style={{
                      width: '100%',
                      padding: '10px 12px',
                      borderRadius: '10px',
                      border: '1px solid rgba(255,255,255,0.12)',
                      background: 'rgba(2, 6, 23, 0.78)',
                      color: '#f8fafc',
                      fontSize: '13px',
                      boxSizing: 'border-box',
                    }}
                  />
                </div>
              )}

              <label style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', fontSize: '11.5px', color: '#cbd5e1', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={avatarConsent}
                  onChange={(e) => setAvatarConsent(e.target.checked)}
                  required
                  style={{ marginTop: '2px' }}
                />
                <span>I confirm this is my own likeness (or I hold written consent) and agree to Nexora AI likeness &amp; consent terms.</span>
              </label>

              <button
                type="submit"
                disabled={creatingAvatar}
                style={{
                  padding: '11px 16px',
                  borderRadius: '10px',
                  border: 'none',
                  background: 'linear-gradient(135deg, #8b5cf6 0%, #6366f1 100%)',
                  color: '#fff',
                  fontSize: '13.5px',
                  fontWeight: 800,
                  cursor: creatingAvatar ? 'wait' : 'pointer',
                }}
              >
                {creatingAvatar ? 'Training Custom Avatar...' : 'Train Custom Avatar ($49 Credits)'}
              </button>

              {customAvatars.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '4px' }}>
                  <div style={{ fontSize: '11px', fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase' }}>
                    Your Custom Avatars
                  </div>
                  {customAvatars.map((av) => (
                    <div
                      key={av.id}
                      style={{
                        padding: '8px 10px',
                        borderRadius: '9px',
                        background: 'rgba(2,6,23,0.75)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        fontSize: '12px',
                      }}
                    >
                      <div>
                        <strong>{av.faceName}</strong>{' '}
                        <span style={{ color: av.status === 'completed' ? '#6ee7b7' : '#fcd34d' }}>
                          ({av.status}{av.trainingProgress ? ` ${av.trainingProgress}` : ''})
                        </span>
                      </div>
                      {av.status === 'completed' && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedFaceId(av.faceId);
                            setAgentName(av.faceName);
                            setSubTab('chat');
                          }}
                          style={{
                            padding: '4px 8px',
                            borderRadius: '6px',
                            border: 'none',
                            background: '#8b5cf6',
                            color: '#fff',
                            fontSize: '11px',
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          Use Avatar
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </form>
          </div>
        </div>
      )}

      {/* ==================== SUB-TAB 3: MEETINGS, TRANSCRIPTS & CALENDAR AGENTS ==================== */}
      {subTab === 'meetings' && (
        <div
          style={{
            flex: 1,
            overflowY: 'auto',
            padding: '20px',
            maxWidth: '1080px',
            width: '100%',
            margin: '0 auto',
            display: 'flex',
            flexDirection: 'column',
            gap: '20px',
          }}
        >
          {/* Saved Reusable Agents */}
          <form
            onSubmit={handleCreateSavedAgent}
            style={{
              padding: '18px',
              borderRadius: '16px',
              background: 'rgba(15, 23, 42, 0.7)',
              border: '1px solid rgba(52, 211, 153, 0.25)',
              display: 'flex',
              flexDirection: 'column',
              gap: '10px',
            }}
          >
            <div style={{ fontSize: '15px', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '8px' }}>
              <CalendarClock size={16} color="#6ee7b7" /> Saved Reusable AI Agents
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '8px' }}>
              <input
                value={newAgentName}
                onChange={(e) => setNewAgentName(e.target.value)}
                placeholder="Agent Name (e.g. Sarah Sales AI)"
                required
                style={{
                  padding: '9px 11px',
                  borderRadius: '9px',
                  border: '1px solid rgba(255,255,255,0.12)',
                  background: 'rgba(2, 6, 23, 0.8)',
                  color: '#f8fafc',
                  fontSize: '12.5px',
                }}
              />
              <input
                value={newAgentRole}
                onChange={(e) => setNewAgentRole(e.target.value)}
                placeholder="Role (e.g. Demo Specialist)"
                style={{
                  padding: '9px 11px',
                  borderRadius: '9px',
                  border: '1px solid rgba(255,255,255,0.12)',
                  background: 'rgba(2, 6, 23, 0.8)',
                  color: '#f8fafc',
                  fontSize: '12.5px',
                }}
              />
              <input
                value={newAgentPrompt}
                onChange={(e) => setNewAgentPrompt(e.target.value)}
                placeholder="Default instructions for this agent..."
                required
                style={{
                  padding: '9px 11px',
                  borderRadius: '9px',
                  border: '1px solid rgba(255,255,255,0.12)',
                  background: 'rgba(2, 6, 23, 0.8)',
                  color: '#f8fafc',
                  fontSize: '12.5px',
                }}
              />
              <button
                type="submit"
                disabled={creatingAgent}
                style={{
                  padding: '9px 14px',
                  borderRadius: '9px',
                  border: 'none',
                  background: '#10b981',
                  color: '#022c22',
                  fontSize: '12.5px',
                  fontWeight: 800,
                  cursor: creatingAgent ? 'wait' : 'pointer',
                }}
              >
                {creatingAgent ? 'Creating...' : `Create (${selectedFace?.faceName || 'Avatar'})`}
              </button>
            </div>

            {savedAgents.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '4px' }}>
                {savedAgents.map((ag) => (
                  <div
                    key={ag.id}
                    style={{
                      padding: '8px 12px',
                      borderRadius: '10px',
                      background: 'rgba(2, 6, 23, 0.78)',
                      border: '1px solid rgba(255,255,255,0.1)',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '10px',
                      fontSize: '12px',
                    }}
                  >
                    <div>
                      <strong>{ag.name}</strong> ({ag.faceName}
                      {ag.voiceName ? ` • ${ag.voiceName}` : ''})
                      <div style={{ fontSize: '11px', color: '#94a3b8', marginTop: '2px' }}>{ag.roleTitle}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedAgentId(ag.id);
                        setSelectedFaceId(ag.faceId);
                        if (ag.voiceId) setSelectedVoiceId(ag.voiceId);
                        setAgentName(ag.name);
                        setInstructions(ag.systemPrompt);
                        setShowComposerCard(true);
                        setSubTab('chat');
                      }}
                      style={{
                        padding: '4px 8px',
                        borderRadius: '6px',
                        border: '1px solid rgba(52, 211, 153, 0.4)',
                        background: 'rgba(16, 185, 129, 0.14)',
                        color: '#6ee7b7',
                        fontSize: '11px',
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      Use
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteAgent(ag.id)}
                      style={{ background: 'none', border: 'none', color: '#fca5a5', cursor: 'pointer', padding: '2px' }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </form>

          {/* Meetings List */}
          {meetings.length === 0 ? (
            <div
              style={{
                padding: '40px',
                borderRadius: '16px',
                textAlign: 'center',
                background: 'rgba(15, 23, 42, 0.6)',
                border: '1px solid rgba(255,255,255,0.08)',
              }}
            >
              <div style={{ fontSize: '15px', fontWeight: 700, marginBottom: '6px' }}>No AI agent meetings yet</div>
              <div style={{ fontSize: '12.5px', color: '#94a3b8', marginBottom: '14px' }}>
                Go back to Avatars &amp; Chat to pick a face and dispatch your first agent.
              </div>
              <button
                type="button"
                onClick={() => setSubTab('chat')}
                style={{
                  padding: '9px 16px',
                  borderRadius: '9px',
                  border: 'none',
                  background: '#10b981',
                  color: '#022c22',
                  fontSize: '12.5px',
                  fontWeight: 800,
                  cursor: 'pointer',
                }}
              >
                Pick an Avatar
              </button>
            </div>
          ) : (
            meetings.map((m) => {
              const isBusy = busyMeetingId === m.id;
              return (
                <div
                  key={m.id}
                  style={{
                    padding: '16px 18px',
                    borderRadius: '14px',
                    background: 'rgba(15, 23, 42, 0.72)',
                    border: `1px solid ${m.status === 'LIVE' ? 'rgba(52, 211, 153, 0.5)' : 'rgba(255,255,255,0.08)'}`,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px', flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', gap: '12px' }}>
                      {m.faceThumbnailUrl && (
                        <img
                          src={m.faceThumbnailUrl}
                          alt={m.faceName}
                          style={{ width: '48px', height: '48px', borderRadius: '10px', objectFit: 'cover' }}
                        />
                      )}
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                          <strong style={{ fontSize: '15px' }}>{m.title}</strong>
                          <span
                            style={{
                              fontSize: '10.5px',
                              fontWeight: 700,
                              padding: '2px 8px',
                              borderRadius: '999px',
                              background: 'rgba(139, 92, 246, 0.2)',
                              color: m.status === 'LIVE' ? '#6ee7b7' : m.status === 'FAILED' ? '#fca5a5' : '#c4b5fd',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px',
                            }}
                          >
                            {m.status === 'LIVE' && <Radio size={10} />}
                            {m.status}
                          </span>
                          <span style={{ fontSize: '11px', color: '#94a3b8' }}>{formatPlatformName(m.platform)}</span>
                        </div>
                        <div style={{ fontSize: '12px', color: '#94a3b8', marginTop: '4px' }}>
                          {m.agentName} ({m.faceName}
                          {m.voiceName ? ` • Voice: ${m.voiceName}` : ''}) • {m.maxDurationMinutes}m cap (
                          {formatCents(m.reservedCentsUsd)} reserved
                          {m.refundedCentsUsd > 0 ? `, ${formatCents(m.refundedCentsUsd)} refunded` : ''})
                        </div>
                        {m.scheduledFor && m.status === 'SCHEDULED' && (
                          <div style={{ fontSize: '11.5px', color: '#38bdf8', marginTop: '4px', display: 'flex', alignItems: 'center', gap: '4px' }}>
                            <Clock size={11} /> Scheduled: {new Date(m.scheduledFor).toLocaleString()}
                          </div>
                        )}
                        {m.errorMessage && (
                          <div style={{ fontSize: '12px', color: '#fca5a5', marginTop: '5px' }}>{m.errorMessage}</div>
                        )}
                      </div>
                    </div>

                    <div style={{ display: 'flex', gap: '7px', flexWrap: 'wrap' }}>
                      {m.status === 'LIVE' && m.tavusConversationUrl && !m.meetingUrl && (
                        <button
                          type="button"
                          onClick={() =>
                            setActiveVideoRoom({
                              title: m.title,
                              url: m.tavusConversationUrl!,
                              meetingId: m.id,
                            })
                          }
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '5px',
                            padding: '7px 10px',
                            borderRadius: '8px',
                            border: 'none',
                            background: '#10b981',
                            color: '#022c22',
                            fontSize: '11.5px',
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          <Video size={12} /> Enter Nexora Room
                        </button>
                      )}
                      {m.status === 'SCHEDULED' && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleMeetingAction(m.id, 'join-now')}
                          style={{
                            padding: '7px 10px',
                            borderRadius: '8px',
                            border: 'none',
                            background: '#10b981',
                            color: '#022c22',
                            fontSize: '11.5px',
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          Join Now
                        </button>
                      )}
                      {(m.status === 'LIVE' || m.status === 'SCHEDULED') && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleMeetingAction(m.id, 'end')}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '5px',
                            padding: '7px 10px',
                            borderRadius: '8px',
                            border: '1px solid rgba(248, 113, 113, 0.4)',
                            background: 'rgba(239, 68, 68, 0.14)',
                            color: '#fca5a5',
                            fontSize: '11.5px',
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          <Square size={10} /> {m.status === 'SCHEDULED' ? 'Cancel & Refund' : 'End Call'}
                        </button>
                      )}
                      {m.tavusConversationId && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleMeetingAction(m.id, 'sync')}
                          style={{
                            padding: '7px 10px',
                            borderRadius: '8px',
                            border: '1px solid rgba(255,255,255,0.12)',
                            background: 'rgba(255,255,255,0.05)',
                            color: '#cbd5e1',
                            fontSize: '11.5px',
                            cursor: 'pointer',
                          }}
                        >
                          Sync
                        </button>
                      )}
                      {(m.transcript?.length || m.summary) && (
                        <button
                          type="button"
                          onClick={() => setExpandedTranscriptId((prev) => (prev === m.id ? null : m.id))}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '5px',
                            padding: '7px 10px',
                            borderRadius: '8px',
                            border: '1px solid rgba(139, 92, 246, 0.4)',
                            background: 'rgba(139, 92, 246, 0.16)',
                            color: '#c4b5fd',
                            fontSize: '11.5px',
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          <FileText size={11} /> Transcript
                        </button>
                      )}
                    </div>
                  </div>

                  {expandedTranscriptId === m.id && (
                    <div
                      style={{
                        marginTop: '12px',
                        padding: '12px',
                        borderRadius: '10px',
                        background: 'rgba(2, 6, 23, 0.85)',
                        fontSize: '12.5px',
                      }}
                    >
                      {m.summary && (
                        <div style={{ marginBottom: '10px', color: '#e2e8f0' }}>
                          <strong style={{ color: '#6ee7b7' }}>Summary:</strong> {m.summary}
                        </div>
                      )}
                      {m.transcript?.map((line, i) => (
                        <div key={i} style={{ marginBottom: '6px', lineHeight: 1.45 }}>
                          <strong style={{ color: line.role === 'assistant' ? '#6ee7b7' : '#93c5fd' }}>
                            {line.role === 'assistant' ? m.agentName : 'Participant'}:
                          </strong>{' '}
                          {line.content}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* White-Label Embedded Nexora Video Room Modal */}
      {activeVideoRoom && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 96,
            background: 'rgba(2, 6, 23, 0.92)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
          }}
        >
          <div
            style={{
              width: '100%',
              maxWidth: '980px',
              height: '82vh',
              borderRadius: '18px',
              overflow: 'hidden',
              background: '#05090e',
              border: '1px solid rgba(52, 211, 153, 0.35)',
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '12px 18px',
                borderBottom: '1px solid rgba(255,255,255,0.08)',
                background: 'rgba(15, 23, 42, 0.9)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Radio size={14} color="#34d399" />
                <strong style={{ fontSize: '14px' }}>Nexora AI Video Room — {activeVideoRoom.title}</strong>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <button
                  type="button"
                  onClick={() => {
                    const mid = activeVideoRoom.meetingId;
                    setActiveVideoRoom(null);
                    void handleMeetingAction(mid, 'end');
                  }}
                  style={{
                    padding: '6px 12px',
                    borderRadius: '8px',
                    border: '1px solid rgba(248, 113, 113, 0.45)',
                    background: 'rgba(239, 68, 68, 0.18)',
                    color: '#fecaca',
                    fontSize: '12px',
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  End Call &amp; Refund Unused
                </button>
                <button
                  type="button"
                  onClick={() => setActiveVideoRoom(null)}
                  style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer' }}
                >
                  <X size={18} />
                </button>
              </div>
            </div>
            <iframe
              src={activeVideoRoom.url}
              title={activeVideoRoom.title}
              allow="camera; microphone; autoplay; display-capture; fullscreen"
              style={{ flex: 1, width: '100%', border: 'none', background: '#000' }}
            />
          </div>
        </div>
      )}

      {/* Preview Video Modal */}
      {previewVideo && (
        <div
          onClick={() => setPreviewVideo(null)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 95,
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
              maxWidth: '500px',
              width: '100%',
              borderRadius: '16px',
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
              <strong style={{ fontSize: '13.5px' }}>{previewVideo.name} — Live Replica Preview</strong>
              <button
                type="button"
                onClick={() => setPreviewVideo(null)}
                style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer' }}
              >
                <X size={17} />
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
