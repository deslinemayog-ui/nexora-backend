import React, { useEffect, useMemo, useRef, useState } from 'react';
import DailyIframe, { type DailyCall } from '@daily-co/daily-js';
import {
  ArrowLeft,
  ArrowRight,
  Award,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileText,
  Flame,
  HeartHandshake,
  Lock,
  MessageSquare,
  Mic,
  MicOff,
  PhoneOff,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Sparkles,
  Unlock,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { NexoraLogo } from '../components/NexoraLogo';
import { InvestmentCommitteeSimulator } from '../components/InvestmentCommitteeSimulator';
import {
  loadUserCreditBalance,
  saveUserCreditBalanceCents,
  subscribeToAuthChanges,
} from '../firebase';
import type { User } from 'firebase/auth';

const API_BASE =
  (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_BASE_URL || '';

interface PitchSlide {
  kicker: string;
  title: string;
  subtitle?: string;
  bullets?: string[];
  metrics?: Array<{ label: string; value: string; note?: string }>;
  tableData?: { headers: string[]; rows: string[][] };
  callout?: string;
}

interface PitchRoomData {
  id: string;
  slug: string;
  userUid?: string;
  isFounderOwner?: boolean;
  companyName: string;
  tagline: string;
  industry: string;
  category: string;
  fundingStage: string;
  targetRaise: string;
  targetRaiseUsd: number;
  raisedUsd: number;
  pledgedUsd?: number;
  backerCount: number;
  founderName: string;
  founderEmail?: string;
  location: string;
  websiteUrl?: string;
  tavusVideoEnabled?: boolean;
  tavusReplicaId?: string;
  tavusReplicaName?: string;
  tavusMaxMinutesPerCall?: number;
  isPublic: boolean;
  acceptsDonations: boolean;
  pitchDeckPdfUrl?: string;
  pitchDeckFileName?: string;
  ndaUnlocked: boolean;
  businessPlanPdfUrl?: string;
  businessPlanFileName?: string;
  financialAssumptions?: {
    startingMrrUsd: number;
    monthlyGrowthPct: number;
    monthlyChurnPct: number;
    monthlyBurnUsd: number;
    arpuUsd: number;
    targetRaiseUsd: number;
  };
  slides: PitchSlide[];
  icEvaluation?: {
    score: number;
    verdict: string;
    breakdown: { market: number; moat: number; unitEconomics: number; traction: number; gtm: number };
    hardenedAt?: string;
  };
  watermarkText?: string;
  recipientVcName?: string;
  recipient?: {
    vcName: string;
    watermarkText: string;
    conflictStatus: string;
    hasPolymorphicSlide: boolean;
  };
  recentDonations?: Array<{
    id: string;
    donorName: string;
    amountUsd: number;
    supportType: string;
    message?: string;
    createdAt: string;
  }>;
}

interface QaMessage {
  role: 'investor' | 'founder';
  text: string;
  citedSlideIndex?: number;
  citedSlideTitle?: string;
}

interface InteractivePitchRoomPageProps {
  tokenOrSlug: string;
  onNavigate: (to: string) => void;
}

export const InteractivePitchRoomPage: React.FC<InteractivePitchRoomPageProps> = ({
  tokenOrSlug,
  onNavigate,
}) => {
  const [room, setRoom] = useState<PitchRoomData | null>(null);
  const [paystackConfigured, setPaystackConfigured] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [revoked, setRevoked] = useState(false);

  const [slideIdx, setSlideIdx] = useState(0);
  const [showPitchStudio, setShowPitchStudio] = useState(false);

  // Tavus CVI Live Video Founder Twin state (configured exclusively by the project owner)
  const [twinMode, setTwinMode] = useState<'chat' | 'video'>('chat');
  const [videoCallState, setVideoCallState] = useState<'idle' | 'connecting' | 'live' | 'error'>('idle');
  const [videoError, setVideoError] = useState('');
  const [videoMicMuted, setVideoMicMuted] = useState(false);
  const [videoCamOn, setVideoCamOn] = useState(true);
  const [videoElapsedSec, setVideoElapsedSec] = useState(0);
  const [videoMaxDurationSec, setVideoMaxDurationSec] = useState(300);
  const [videoEndNotice, setVideoEndNotice] = useState('');
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const dailyCallRef = useRef<DailyCall | null>(null);
  const tavusConvIdRef = useRef<string | null>(null);
  const aiWrapUpTimerRef = useRef<number | null>(null);

  const [authUser, setAuthUser] = useState<User | null>(null);
  const [walletBalanceDollars, setWalletBalanceDollars] = useState<string | null>(null);

  useEffect(() => {
    const unsub = subscribeToAuthChanges((u) => {
      setAuthUser(u);
      if (u) {
        setDonateForm((prev) => ({
          ...prev,
          donorName: prev.donorName || u.displayName || u.email?.split('@')[0] || '',
          donorEmail: prev.donorEmail || u.email || '',
        }));
        void loadUserCreditBalance(u.uid).then((bal) => {
          if (bal !== null) setWalletBalanceDollars(bal);
        });
      } else {
        setWalletBalanceDollars(null);
      }
    });
    return () => unsub();
  }, []);

  const redirectToLoginAndReturn = () => {
    try {
      sessionStorage.setItem(
        'nexora_auth_return_to',
        `${window.location.pathname}${window.location.search}`,
      );
    } catch {
      // ignore
    }
    onNavigate('/app?auth=1');
  };

  const openDonateModal = () => {
    if (!authUser) {
      redirectToLoginAndReturn();
      return;
    }
    setDonateSuccess('');
    setShowDonateModal(true);
  };

  const currentUserUid = authUser?.uid || '';
  const isOwner = Boolean(
    authUser?.uid && (room?.isFounderOwner || (room?.userUid && room.userUid === authUser.uid)),
  );

  // Live call duration timer + hard auto-cutoff when founder's minute limit is reached
  useEffect(() => {
    if (videoCallState !== 'live') return;
    const id = window.setInterval(() => {
      setVideoElapsedSec((prev) => {
        const next = prev + 1;
        if (next >= videoMaxDurationSec) {
          setVideoEndNotice('Call ended automatically — session time limit reached.');
          void endLiveVideoTwin();
        }
        return next;
      });
    }, 1000);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoCallState, videoMaxDurationSec]);

  const endLiveVideoTwin = async () => {
    if (aiWrapUpTimerRef.current) {
      window.clearTimeout(aiWrapUpTimerRef.current);
      aiWrapUpTimerRef.current = null;
    }
    const convId = tavusConvIdRef.current;
    tavusConvIdRef.current = null;
    if (dailyCallRef.current) {
      try {
        await dailyCallRef.current.leave();
        await dailyCallRef.current.destroy();
      } catch {
        // ignore
      }
      dailyCallRef.current = null;
    }
    if (remoteVideoRef.current) remoteVideoRef.current.srcObject = null;
    if (remoteAudioRef.current) remoteAudioRef.current.srcObject = null;
    if (localVideoRef.current) localVideoRef.current.srcObject = null;
    setVideoCallState('idle');
    setVideoElapsedSec(0);
    if (convId) {
      fetch(`${API_BASE}/api/v1/pitch-rooms/${encodeURIComponent(tokenOrSlug)}/tavus/end`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: convId }),
      }).catch(() => undefined);
    }
  };

  // Cleanup active Tavus call on unmount
  useEffect(() => {
    return () => {
      void endLiveVideoTwin();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const attachRemoteMediaTracks = (call: DailyCall) => {
    const participants = call.participants();
    const local = participants.local;
    if (local?.tracks?.video?.persistentTrack && localVideoRef.current) {
      localVideoRef.current.srcObject = new MediaStream([local.tracks.video.persistentTrack]);
      void localVideoRef.current.play().catch(() => undefined);
    }
    const remote = Object.values(participants).find((p) => !p.local);
    if (!remote) return;
    if (remote.tracks?.video?.persistentTrack && remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = new MediaStream([remote.tracks.video.persistentTrack]);
      void remoteVideoRef.current.play().catch(() => undefined);
    }
    if (remote.tracks?.audio?.persistentTrack && remoteAudioRef.current) {
      remoteAudioRef.current.srcObject = new MediaStream([remote.tracks.audio.persistentTrack]);
      void remoteAudioRef.current.play().catch(() => undefined);
    }
  };

  const startLiveVideoTwin = async () => {
    if (!room || videoCallState === 'connecting' || videoCallState === 'live') return;
    setVideoCallState('connecting');
    setVideoError('');
    setVideoEndNotice('');
    setVideoElapsedSec(0);
    try {
      const res = await fetch(`${API_BASE}/api/v1/pitch-rooms/${encodeURIComponent(tokenOrSlug)}/tavus/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          viewerLabel: room.recipientVcName || 'Investor',
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok || !json.data?.conversationUrl) {
        setVideoError(json?.error || 'Could not start live video Founder Twin.');
        setVideoCallState('error');
        return;
      }

      const maxSec = Number(json.data.maxDurationSeconds) || (room.tavusMaxMinutesPerCall || 5) * 60;
      setVideoMaxDurationSec(maxSec);
      tavusConvIdRef.current = json.data.conversationId || null;
      const call = DailyIframe.createCallObject({ audioSource: true, videoSource: true });
      dailyCallRef.current = call;

      call.on('participant-joined', () => attachRemoteMediaTracks(call));
      call.on('participant-updated', () => attachRemoteMediaTracks(call));
      call.on('track-started', () => attachRemoteMediaTracks(call));
      // Smart AI auto-end: listen for Tavus utterance wrap-up phrases to end the call early and save credits
      call.on('app-message', (ev: any) => {
        const data = ev?.data;
        if (!data || data.event_type !== 'conversation.utterance') return;
        const role = String(data.properties?.role || '').toLowerCase();
        const speech = String(data.properties?.speech || '');
        if (
          role === 'replica' &&
          /\b(ending our session now|ending the call now|ending this call now|goodbye for now|great speaking with you.*take care)\b/i.test(
            speech,
          ) &&
          !aiWrapUpTimerRef.current
        ) {
          aiWrapUpTimerRef.current = window.setTimeout(() => {
            setVideoEndNotice('Call ended automatically after conversation wrapped up.');
            void endLiveVideoTwin();
          }, 3500);
        }
      });
      call.on('left-meeting', () => {
        setVideoCallState('idle');
      });
      call.on('error', (ev: any) => {
        setVideoError(ev?.errorMsg || 'Live video connection interrupted.');
        setVideoCallState('error');
      });

      await call.join({ url: json.data.conversationUrl });
      attachRemoteMediaTracks(call);
      setVideoMicMuted(false);
      setVideoCamOn(true);
      setVideoCallState('live');
    } catch (err: any) {
      setVideoError(err?.message || 'Failed to connect live video avatar.');
      setVideoCallState('error');
    }
  };

  const toggleVideoMic = () => {
    const call = dailyCallRef.current;
    if (!call) return;
    const nextMuted = !videoMicMuted;
    call.setLocalAudio(!nextMuted);
    setVideoMicMuted(nextMuted);
  };

  const toggleVideoCam = () => {
    const call = dailyCallRef.current;
    if (!call) return;
    const nextCam = !videoCamOn;
    call.setLocalVideo(nextCam);
    setVideoCamOn(nextCam);
  };
  const [slideHighlightPulse, setSlideHighlightPulse] = useState(false);
  const slideEnteredAtRef = useRef<number>(Date.now());
  const currentSlideRef = useRef<number>(0);

  // Founder Twin AI Q&A state
  const [qaMessages, setQaMessages] = useState<QaMessage[]>([]);
  const [questionInput, setQuestionInput] = useState('');
  const [asking, setAsking] = useState(false);
  const [suggestions, setSuggestions] = useState<string[]>([
    'Walk me through your unit economics and CAC payback',
    'What is your defensible moat against incumbents or Big Tech?',
    'How will the target funding round be deployed over 18 months?',
  ]);
  const [autoSpeak, setAutoSpeak] = useState(false);
  const [listening, setListening] = useState(false);
  const recognitionRef = useRef<any>(null);
  const qaEndRef = useRef<HTMLDivElement | null>(null);

  // 1-Click Mutual NDA Modal
  const [showNdaModal, setShowNdaModal] = useState(false);
  const [ndaForm, setNdaForm] = useState({ signerName: '', signerFirm: '', signerEmail: '', agreed: true });
  const [signingNda, setSigningNda] = useState(false);
  const [ndaError, setNdaError] = useState('');

  // Interactive Financial Sandbox Sliders (unlocked after NDA!)
  const [finGrowth, setFinGrowth] = useState(18);
  const [finChurn, setFinChurn] = useState(4.5);
  const [finBurn, setFinBurn] = useState(20000);
  const [finStartMrr, setFinStartMrr] = useState(10000);

  // Donate / Back Project Modal
  const [showDonateModal, setShowDonateModal] = useState(false);
  const [donateForm, setDonateForm] = useState({
    donorName: '',
    donorEmail: '',
    amountUsd: 100,
    supportType: 'DONATION' as 'DONATION' | 'ANGEL_PLEDGE' | 'GRANT',
    message: '',
  });
  const [donating, setDonating] = useState(false);
  const [donateSuccess, setDonateSuccess] = useState('');

  const sendTelemetryBeacon = (idx: number, elapsedSec: number) => {
    if (!tokenOrSlug || elapsedSec < 1) return;
    fetch(`${API_BASE}/api/v1/pitch-rooms/${encodeURIComponent(tokenOrSlug)}/telemetry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slideIndex: idx,
        secondsSpent: Math.round(elapsedSec),
        viewerLabel: room?.recipientVcName || 'Pitch Room Visitor',
      }),
      keepalive: true,
    }).catch(() => undefined);
  };

  useEffect(() => {
    let active = true;
    (async () => {
      setLoading(true);
      setError('');
      setRevoked(false);
      try {
        // Verify Paystack donation callback if present in URL
        const params = new URLSearchParams(window.location.search);
        const backedRef = params.get('backed') || params.get('reference');
        if (backedRef && backedRef.startsWith('nx')) {
          await fetch(`${API_BASE}/api/v1/pitch-rooms/donations/verify/${encodeURIComponent(backedRef)}`).catch(
            () => undefined,
          );
        }

        const savedEmail = localStorage.getItem('nexora_pitch_nda_email') || '';
        const qs = new URLSearchParams();
        if (savedEmail) qs.set('viewerEmail', savedEmail);
        if (authUser?.uid) qs.set('userUid', authUser.uid);
        const querySuffix = qs.toString() ? `?${qs.toString()}` : '';
        const res = await fetch(
          `${API_BASE}/api/v1/pitch-rooms/${encodeURIComponent(tokenOrSlug)}${querySuffix}`,
        );
        const json = await res.json().catch(() => null);
        if (!active) return;
        if (res.status === 403 && json?.revoked) {
          setRevoked(true);
          setError(json.error || 'Access revoked by founder.');
          return;
        }
        if (!res.ok || !json?.ok || !json.data) {
          setError(json?.error || 'Interactive Pitch Room not found.');
          return;
        }
        const d: PitchRoomData = json.data;
        setRoom(d);
        setPaystackConfigured(Boolean(json.meta?.paystackConfigured));
        if (d.financialAssumptions) {
          setFinStartMrr(d.financialAssumptions.startingMrrUsd);
          setFinGrowth(d.financialAssumptions.monthlyGrowthPct);
          setFinChurn(d.financialAssumptions.monthlyChurnPct);
          setFinBurn(d.financialAssumptions.monthlyBurnUsd);
        }
        setQaMessages([
          {
            role: 'founder',
            text: `Welcome to ${d.companyName}’s Interactive AI Pitch Room${d.recipientVcName ? ` — prepared exclusively for ${d.recipientVcName}` : ''}. Ask me anything about our business model, traction, moat, or use of funds, and I’ll walk you straight to the supporting slide.`,
            citedSlideIndex: 0,
            citedSlideTitle: d.slides[0]?.title,
          },
        ]);
      } finally {
        if (active) setLoading(false);
      }
    })();

    return () => {
      active = false;
      const elapsed = (Date.now() - slideEnteredAtRef.current) / 1000;
      sendTelemetryBeacon(currentSlideRef.current, elapsed);
    };
  }, [tokenOrSlug]);

  const goToSlide = (nextIdx: number) => {
    if (!room) return;
    const bounded = Math.max(0, Math.min(room.slides.length - 1, nextIdx));
    const elapsed = (Date.now() - slideEnteredAtRef.current) / 1000;
    if (elapsed >= 2) {
      sendTelemetryBeacon(currentSlideRef.current, elapsed);
    }
    currentSlideRef.current = bounded;
    slideEnteredAtRef.current = Date.now();
    setSlideIdx(bounded);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (['INPUT', 'TEXTAREA'].includes((e.target as HTMLElement)?.tagName)) return;
      if (e.key === 'ArrowRight') goToSlide(currentSlideRef.current + 1);
      if (e.key === 'ArrowLeft') goToSlide(currentSlideRef.current - 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [room]);

  useEffect(() => {
    qaEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [qaMessages, asking]);

  const speakText = (text: string) => {
    if (!autoSpeak || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.rate = 1.03;
      window.speechSynthesis.speak(utter);
    } catch {
      // ignore speech synthesis issues
    }
  };

  const handleAsk = async (qOverride?: string) => {
    const q = (qOverride ?? questionInput).trim();
    if (!q || asking || !room) return;
    setQuestionInput('');
    setQaMessages((prev) => [...prev, { role: 'investor', text: q }]);
    setAsking(true);

    try {
      const res = await fetch(`${API_BASE}/api/v1/pitch-rooms/${encodeURIComponent(tokenOrSlug)}/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question: q,
          currentSlideIndex: slideIdx,
          viewerLabel: room.recipientVcName || 'Investor',
        }),
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.ok && json.data) {
        const { answer, jumpToSlideIndex, citedSlideTitle, followUpSuggestions } = json.data;
        setQaMessages((prev) => [
          ...prev,
          { role: 'founder', text: answer, citedSlideIndex: jumpToSlideIndex, citedSlideTitle },
        ]);
        if (Array.isArray(followUpSuggestions) && followUpSuggestions.length > 0) {
          setSuggestions(followUpSuggestions);
        }
        if (typeof jumpToSlideIndex === 'number' && jumpToSlideIndex !== slideIdx) {
          goToSlide(jumpToSlideIndex);
          setSlideHighlightPulse(true);
          setTimeout(() => setSlideHighlightPulse(false), 1400);
        }
        speakText(answer);
      } else {
        setQaMessages((prev) => [
          ...prev,
          { role: 'founder', text: 'I hit a quick network snag — please ask that again.' },
        ]);
      }
    } finally {
      setAsking(false);
    }
  };

  const toggleVoiceMic = () => {
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) {
      alert('Voice input requires Chrome, Edge, or Safari.');
      return;
    }
    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }
    const rec = new SR();
    rec.lang = 'en-US';
    rec.interimResults = false;
    rec.onresult = (evt: any) => {
      const transcript = evt.results?.[0]?.[0]?.transcript || '';
      setListening(false);
      if (transcript.trim()) {
        setAutoSpeak(true);
        void handleAsk(transcript.trim());
      }
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  };

  const handleSignNda = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ndaForm.agreed) return;
    setSigningNda(true);
    setNdaError('');
    try {
      const res = await fetch(`${API_BASE}/api/v1/pitch-rooms/${encodeURIComponent(tokenOrSlug)}/nda`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          signerName: ndaForm.signerName,
          signerFirm: ndaForm.signerFirm,
          signerEmail: ndaForm.signerEmail,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) {
        setNdaError(json?.error || 'Could not complete NDA unlock.');
        return;
      }
      localStorage.setItem('nexora_pitch_nda_email', ndaForm.signerEmail.trim().toLowerCase());
      const unlocked = json.data;
      setRoom((prev) =>
        prev
          ? {
              ...prev,
              ndaUnlocked: true,
              businessPlanPdfUrl: unlocked.businessPlanPdfUrl || prev.businessPlanPdfUrl,
              financialAssumptions: unlocked.financialAssumptions || prev.financialAssumptions,
            }
          : prev,
      );
      if (unlocked.financialAssumptions) {
        setFinStartMrr(unlocked.financialAssumptions.startingMrrUsd);
        setFinGrowth(unlocked.financialAssumptions.monthlyGrowthPct);
        setFinChurn(unlocked.financialAssumptions.monthlyChurnPct);
        setFinBurn(unlocked.financialAssumptions.monthlyBurnUsd);
      }
      setShowNdaModal(false);
    } finally {
      setSigningNda(false);
    }
  };

  const handleDonate = async (mode: 'wallet' | 'paystack') => {
    if (!room) return;
    if (!authUser) {
      redirectToLoginAndReturn();
      return;
    }
    if (!donateForm.donorName.trim() || !donateForm.donorEmail.trim()) return;
    setDonating(true);
    setDonateSuccess('');
    try {
      const currentWalletCents =
        walletBalanceDollars !== null ? Math.round(Number(walletBalanceDollars) * 100) : undefined;
      const res = await fetch(`${API_BASE}/api/v1/pitch-rooms/${encodeURIComponent(room.id)}/donate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          donorName: donateForm.donorName,
          donorEmail: donateForm.donorEmail,
          amountUsd: Number(donateForm.amountUsd) || 25,
          supportType: donateForm.supportType,
          message: donateForm.message || undefined,
          useWallet: mode === 'wallet',
          userUid: authUser.uid,
          currentWalletCents,
          usePaystack: mode === 'paystack',
          callbackUrl: window.location.href.split('?')[0],
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) {
        alert(json?.error || 'Could not process backing.');
        return;
      }
      if (json.data?.paystackCheckoutUrl) {
        window.location.href = json.data.paystackCheckoutUrl;
        return;
      }
      if (typeof json.data?.donorRemainingBalanceCents === 'number') {
        setWalletBalanceDollars(json.data.donorRemainingBalanceDollars);
        void saveUserCreditBalanceCents(authUser.uid, json.data.donorRemainingBalanceCents);
      }
      setRoom((prev) =>
        prev
          ? {
              ...prev,
              raisedUsd: json.data.updatedRaisedUsd ?? prev.raisedUsd,
              pledgedUsd: json.data.updatedPledgedUsd ?? prev.pledgedUsd,
              backerCount: json.data.updatedBackerCount ?? prev.backerCount,
              recentDonations: [json.data.donation, ...(prev.recentDonations || [])].slice(0, 12),
            }
          : prev,
      );
      setDonateSuccess(
        `Thank you, ${donateForm.donorName}! $${Number(donateForm.amountUsd).toLocaleString()} was transferred from your Nexora wallet to ${room.companyName}.`,
      );
    } finally {
      setDonating(false);
    }
  };

  // Interactive 36-Month Financial Sandbox Projection (when NDA unlocked)
  const projection = useMemo(() => {
    const netGrowthRate = Math.max(-0.1, (finGrowth - finChurn) / 100);
    const months: Array<{ month: number; mrr: number; arr: number }> = [];
    let mrr = Math.max(500, finStartMrr);
    let breakEvenMonth: number | null = null;
    for (let m = 1; m <= 36; m++) {
      if (m > 1) mrr = Math.min(5_000_000, mrr * (1 + netGrowthRate));
      if (breakEvenMonth === null && mrr * 0.8 >= finBurn) {
        breakEvenMonth = m;
      }
      months.push({ month: m, mrr: Math.round(mrr), arr: Math.round(mrr * 12) });
    }
    const y1Arr = months[11]?.arr || 0;
    const y2Arr = months[23]?.arr || 0;
    const y3Arr = months[35]?.arr || 0;
    const raiseUsd = room?.targetRaiseUsd || 250_000;
    const runwayMonths = finBurn > 0 ? Math.min(60, Math.round(raiseUsd / finBurn)) : 36;
    return { y1Arr, y2Arr, y3Arr, breakEvenMonth, runwayMonths, bars: [months[5]!, months[11]!, months[17]!, months[23]!, months[29]!, months[35]!] };
  }, [finStartMrr, finGrowth, finChurn, finBurn, room?.targetRaiseUsd]);

  const currentSlide = room?.slides[slideIdx];
  const pctFunded = room
    ? Math.min(100, Math.round(((room.raisedUsd || 0) / Math.max(1, room.targetRaiseUsd)) * 100))
    : 0;

  return (
    <div
      style={{
        minHeight: '100vh',
        background: '#05090e',
        color: '#f1f5f9',
        fontFamily: "'Montserrat', -apple-system, BlinkMacSystemFont, sans-serif",
      }}
    >
      {/* Top Bar */}
      <header
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 40,
          backdropFilter: 'blur(16px)',
          background: 'rgba(5, 9, 14, 0.85)',
          borderBottom: '1px solid rgba(255,255,255,0.08)',
          padding: '12px 20px',
        }}
      >
        <div
          style={{
            maxWidth: '1340px',
            margin: '0 auto',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
            <button
              type="button"
              onClick={() => onNavigate('/projects')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                background: 'rgba(255,255,255,0.06)',
                border: '1px solid rgba(255,255,255,0.1)',
                color: '#cbd5e1',
                borderRadius: '9px',
                padding: '7px 12px',
                fontSize: '12px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              All Projects
            </button>
            <a
              href="/"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/');
              }}
              style={{ textDecoration: 'none' }}
            >
              <NexoraLogo size="sm" showSubtitle={false} />
            </a>
          </div>

          {room && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              {authUser && walletBalanceDollars !== null && (
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px',
                    padding: '6px 11px',
                    borderRadius: '10px',
                    background: 'rgba(16, 185, 129, 0.14)',
                    border: '1px solid rgba(16, 185, 129, 0.35)',
                    color: '#6ee7b7',
                    fontSize: '11.5px',
                    fontWeight: 800,
                  }}
                >
                  Wallet: ${walletBalanceDollars}
                </span>
              )}
              {isOwner && (
                <button
                  type="button"
                  onClick={() => setShowPitchStudio(true)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    padding: '7px 12px',
                    borderRadius: '10px',
                    background: 'rgba(139, 92, 246, 0.16)',
                    border: '1px solid rgba(167, 139, 250, 0.4)',
                    color: '#ddd6fe',
                    fontSize: '12px',
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  Pitch Studio &amp; Analytics
                </button>
              )}

              {room.icEvaluation && (
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    padding: '6px 11px',
                    borderRadius: '999px',
                    background: 'rgba(16, 185, 129, 0.14)',
                    border: '1px solid rgba(16, 185, 129, 0.35)',
                    color: '#6ee7b7',
                    fontSize: '11.5px',
                    fontWeight: 700,
                  }}
                >
                  <Award className="w-3.5 h-3.5" />
                  Readiness: {room.icEvaluation.score}/100
                </span>
              )}

              {!room.ndaUnlocked ? (
                <button
                  type="button"
                  onClick={() => setShowNdaModal(true)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    padding: '8px 14px',
                    borderRadius: '10px',
                    background: 'rgba(99, 102, 241, 0.2)',
                    border: '1px solid rgba(129, 140, 248, 0.45)',
                    color: '#c7d2fe',
                    fontSize: '12px',
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  <Lock className="w-3.5 h-3.5" />
                  Unlock NDA Vault &amp; Financials
                </button>
              ) : (
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    padding: '7px 12px',
                    borderRadius: '10px',
                    background: 'rgba(16, 185, 129, 0.15)',
                    border: '1px solid rgba(16, 185, 129, 0.4)',
                    color: '#a7f3d0',
                    fontSize: '12px',
                    fontWeight: 700,
                  }}
                >
                  <Unlock className="w-3.5 h-3.5" />
                  NDA Data Room Unlocked
                </span>
              )}

              {room.acceptsDonations && (
                <button
                  type="button"
                  onClick={() => {
                    setDonateSuccess('');
                    openDonateModal();
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    padding: '8px 16px',
                    borderRadius: '10px',
                    background: 'linear-gradient(135deg, #10b981 0%, #059669 100%)',
                    border: 'none',
                    color: '#022c22',
                    fontSize: '12.5px',
                    fontWeight: 800,
                    cursor: 'pointer',
                  }}
                >
                  <HeartHandshake className="w-4 h-4" />
                  Donate / Back Project
                </button>
              )}
            </div>
          )}
        </div>
      </header>

      <main style={{ maxWidth: '1340px', margin: '0 auto', padding: '22px 20px 60px' }}>
        {loading && (
          <div style={{ padding: '80px 0', textAlign: 'center', color: '#94a3b8' }}>
            <Sparkles className="w-8 h-8 text-emerald-400 mx-auto mb-3 animate-pulse" />
            Loading Living Interactive AI Pitch Room...
          </div>
        )}

        {!loading && revoked && (
          <div
            style={{
              maxWidth: '560px',
              margin: '60px auto',
              padding: '32px',
              borderRadius: '18px',
              background: 'rgba(239, 68, 68, 0.08)',
              border: '1px solid rgba(239, 68, 68, 0.35)',
              textAlign: 'center',
            }}
          >
            <ShieldAlert className="w-12 h-12 text-red-400 mx-auto mb-3" />
            <h1 style={{ fontSize: '20px', fontWeight: 800, color: '#fecaca', marginBottom: '8px' }}>
              Pitch Room Access Revoked
            </h1>
            <p style={{ fontSize: '13.5px', color: '#cbd5e1', lineHeight: 1.6 }}>{error}</p>
          </div>
        )}

        {!loading && error && !revoked && (
          <div
            style={{
              maxWidth: '560px',
              margin: '60px auto',
              padding: '28px',
              borderRadius: '16px',
              background: 'rgba(255,255,255,0.04)',
              border: '1px solid rgba(255,255,255,0.1)',
              textAlign: 'center',
            }}
          >
            <p style={{ color: '#fca5a5', marginBottom: '14px' }}>{error}</p>
            <button
              type="button"
              onClick={() => onNavigate('/projects')}
              style={{
                padding: '9px 18px',
                borderRadius: '9px',
                background: '#10b981',
                color: '#022c22',
                fontWeight: 700,
                border: 'none',
                cursor: 'pointer',
              }}
            >
              Browse All Projects
            </button>
          </div>
        )}

        {room && currentSlide && (
          <>
            {/* Per-VC Confidentiality Watermark Strip */}
            {room.watermarkText && (
              <div
                style={{
                  marginBottom: '14px',
                  padding: '9px 14px',
                  borderRadius: '10px',
                  background: 'rgba(16, 185, 129, 0.1)',
                  border: '1px solid rgba(16, 185, 129, 0.3)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '10px',
                  flexWrap: 'wrap',
                  fontSize: '11.5px',
                  color: '#a7f3d0',
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '7px', fontWeight: 700 }}>
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                  {room.watermarkText}
                </span>
                {room.recipient?.hasPolymorphicSlide && (
                  <span style={{ color: '#38bdf8', fontWeight: 700 }}>
                    ✨ Includes Polymorphic Thesis-Fit Slide for {room.recipientVcName}
                  </span>
                )}
              </div>
            )}

            {/* Main 2-Column Layout: Slide Canvas (Left) + Talk to Founder AI (Right) */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))',
                gap: '20px',
                alignItems: 'start',
              }}
              className="max-lg:!grid-cols-1"
            >
              {/* LEFT COLUMN */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
                {/* 16:9 Interactive Executive Slide Stage */}
                <div
                  style={{
                    position: 'relative',
                    borderRadius: '18px',
                    background:
                      slideIdx === 0
                        ? 'linear-gradient(135deg, #0b1222 0%, #172554 55%, #064e3b 100%)'
                        : 'linear-gradient(145deg, #0c1424 0%, #111c33 65%, #0f172a 100%)',
                    border: slideHighlightPulse
                      ? '2px solid #10b981'
                      : '1px solid rgba(255,255,255,0.12)',
                    boxShadow: slideHighlightPulse
                      ? '0 0 32px rgba(16,185,129,0.3)'
                      : '0 20px 50px rgba(0,0,0,0.45)',
                    padding: '32px 34px 26px',
                    minHeight: '430px',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    transition: 'border-color 0.25s ease, box-shadow 0.25s ease',
                  }}
                >
                  <div>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        marginBottom: '14px',
                        gap: '10px',
                      }}
                    >
                      <span
                        style={{
                          fontSize: '10.5px',
                          fontWeight: 800,
                          letterSpacing: '1.4px',
                          textTransform: 'uppercase',
                          color: currentSlide.kicker.includes('TAILORED')
                            ? '#38bdf8'
                            : currentSlide.kicker.includes('IC-HARDENED')
                              ? '#fbbf24'
                              : '#34d399',
                          background: 'rgba(255,255,255,0.07)',
                          border: '1px solid rgba(255,255,255,0.12)',
                          padding: '4px 11px',
                          borderRadius: '999px',
                        }}
                      >
                        {currentSlide.kicker}
                      </span>
                      <span style={{ fontSize: '11.5px', color: '#94a3b8', fontWeight: 700 }}>
                        Slide {slideIdx + 1} / {room.slides.length}
                      </span>
                    </div>

                    <h1
                      style={{
                        fontSize: '26px',
                        fontWeight: 800,
                        lineHeight: 1.24,
                        letterSpacing: '-0.4px',
                        color: '#ffffff',
                        margin: '0 0 10px 0',
                      }}
                    >
                      {currentSlide.title}
                    </h1>

                    {currentSlide.subtitle && (
                      <p
                        style={{
                          fontSize: '14px',
                          color: '#cbd5e1',
                          lineHeight: 1.6,
                          margin: '0 0 18px 0',
                        }}
                      >
                        {currentSlide.subtitle}
                      </p>
                    )}

                    {/* Metrics Cards */}
                    {currentSlide.metrics && currentSlide.metrics.length > 0 && (
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: `repeat(${Math.min(3, currentSlide.metrics.length)}, minmax(0, 1fr))`,
                          gap: '12px',
                          marginBottom: '18px',
                        }}
                      >
                        {currentSlide.metrics.map((m, i) => (
                          <div
                            key={i}
                            style={{
                              padding: '14px 16px',
                              borderRadius: '12px',
                              background: 'rgba(255,255,255,0.05)',
                              border: '1px solid rgba(255,255,255,0.1)',
                            }}
                          >
                            <div
                              style={{
                                fontSize: '10px',
                                fontWeight: 700,
                                textTransform: 'uppercase',
                                letterSpacing: '0.8px',
                                color: '#94a3b8',
                              }}
                            >
                              {m.label}
                            </div>
                            <div
                              style={{
                                fontSize: '22px',
                                fontWeight: 800,
                                color: '#34d399',
                                marginTop: '4px',
                              }}
                            >
                              {m.value}
                            </div>
                            {m.note && (
                              <div style={{ fontSize: '11px', color: '#cbd5e1', marginTop: '3px' }}>
                                {m.note}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Bullets */}
                    {currentSlide.bullets && currentSlide.bullets.length > 0 && (
                      <ul
                        style={{
                          margin: '0 0 16px 0',
                          padding: 0,
                          listStyle: 'none',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '10px',
                        }}
                      >
                        {currentSlide.bullets.map((b, i) => (
                          <li
                            key={i}
                            style={{
                              display: 'flex',
                              alignItems: 'flex-start',
                              gap: '10px',
                              fontSize: '13.5px',
                              color: '#e2e8f0',
                              lineHeight: 1.55,
                            }}
                          >
                            <CheckCircle2
                              className="w-4 h-4 text-emerald-400 shrink-0"
                              style={{ marginTop: '3px' }}
                            />
                            <span>{b}</span>
                          </li>
                        ))}
                      </ul>
                    )}

                    {/* Table Data */}
                    {currentSlide.tableData && (
                      <div style={{ overflowX: 'auto', marginBottom: '16px' }}>
                        <table
                          style={{
                            width: '100%',
                            borderCollapse: 'collapse',
                            fontSize: '12.5px',
                            background: 'rgba(15,23,42,0.7)',
                            borderRadius: '10px',
                            overflow: 'hidden',
                          }}
                        >
                          <thead>
                            <tr>
                              {currentSlide.tableData.headers.map((h, i) => (
                                <th
                                  key={i}
                                  style={{
                                    textAlign: 'left',
                                    padding: '9px 12px',
                                    background: 'rgba(16,185,129,0.16)',
                                    color: '#a7f3d0',
                                    fontWeight: 700,
                                    fontSize: '11px',
                                    textTransform: 'uppercase',
                                  }}
                                >
                                  {h}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {currentSlide.tableData.rows.map((row, rIdx) => (
                              <tr key={rIdx} style={{ borderTop: '1px solid rgba(255,255,255,0.07)' }}>
                                {row.map((cell, cIdx) => (
                                  <td
                                    key={cIdx}
                                    style={{
                                      padding: '9px 12px',
                                      color: cIdx === 0 ? '#ffffff' : '#cbd5e1',
                                      fontWeight: cIdx === 0 ? 700 : 500,
                                    }}
                                  >
                                    {cell}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {/* Callout */}
                    {currentSlide.callout && (
                      <div
                        style={{
                          padding: '12px 15px',
                          borderRadius: '10px',
                          background: 'rgba(56, 189, 248, 0.1)',
                          borderLeft: '3px solid #38bdf8',
                          color: '#bae6fd',
                          fontSize: '12.5px',
                          fontWeight: 600,
                        }}
                      >
                        {currentSlide.callout}
                      </div>
                    )}
                  </div>

                  {/* Slide Footer Controls */}
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      marginTop: '20px',
                      paddingTop: '14px',
                      borderTop: '1px solid rgba(255,255,255,0.08)',
                      gap: '10px',
                      flexWrap: 'wrap',
                    }}
                  >
                    <div style={{ fontSize: '11.5px', color: '#94a3b8' }}>
                      <strong style={{ color: '#e2e8f0' }}>{room.companyName}</strong> • {room.fundingStage} •{' '}
                      {room.targetRaise} • {room.location}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      {room.pitchDeckPdfUrl && (
                        <a
                          href={room.pitchDeckPdfUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '5px',
                            padding: '6px 11px',
                            borderRadius: '8px',
                            background: 'rgba(255,255,255,0.07)',
                            color: '#e2e8f0',
                            fontSize: '11.5px',
                            fontWeight: 600,
                            textDecoration: 'none',
                          }}
                        >
                          <Download className="w-3.5 h-3.5 text-emerald-400" />
                          Teaser Deck PDF
                        </a>
                      )}
                      <button
                        type="button"
                        disabled={slideIdx === 0}
                        onClick={() => goToSlide(slideIdx - 1)}
                        style={{
                          padding: '7px 11px',
                          borderRadius: '8px',
                          background: 'rgba(255,255,255,0.08)',
                          border: '1px solid rgba(255,255,255,0.12)',
                          color: '#fff',
                          cursor: slideIdx === 0 ? 'not-allowed' : 'pointer',
                          opacity: slideIdx === 0 ? 0.4 : 1,
                        }}
                      >
                        <ChevronLeft className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        disabled={slideIdx >= room.slides.length - 1}
                        onClick={() => goToSlide(slideIdx + 1)}
                        style={{
                          padding: '7px 11px',
                          borderRadius: '8px',
                          background: '#10b981',
                          border: 'none',
                          color: '#022c22',
                          fontWeight: 700,
                          cursor: slideIdx >= room.slides.length - 1 ? 'not-allowed' : 'pointer',
                          opacity: slideIdx >= room.slides.length - 1 ? 0.4 : 1,
                        }}
                      >
                        <ChevronRight className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>

                {/* Clickable Slide Thumbnail Strip */}
                <div style={{ display: 'flex', gap: '8px', overflowX: 'auto', paddingBottom: '4px' }}>
                  {room.slides.map((s, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => goToSlide(idx)}
                      style={{
                        minWidth: '132px',
                        textAlign: 'left',
                        padding: '9px 11px',
                        borderRadius: '10px',
                        background: idx === slideIdx ? 'rgba(16, 185, 129, 0.16)' : 'rgba(255,255,255,0.03)',
                        border:
                          idx === slideIdx
                            ? '1px solid rgba(16, 185, 129, 0.55)'
                            : '1px solid rgba(255,255,255,0.08)',
                        cursor: 'pointer',
                        flexShrink: 0,
                      }}
                    >
                      <div style={{ fontSize: '9.5px', fontWeight: 800, color: idx === slideIdx ? '#6ee7b7' : '#64748b' }}>
                        {String(idx + 1).padStart(2, '0')} · {s.kicker.slice(0, 14)}
                      </div>
                      <div
                        style={{
                          fontSize: '11px',
                          fontWeight: 600,
                          color: idx === slideIdx ? '#ffffff' : '#cbd5e1',
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          marginTop: '3px',
                        }}
                      >
                        {s.title}
                      </div>
                    </button>
                  ))}
                </div>

                {/* NDA-Unlocked Interactive 3-Year Financial Sandbox & Full Business Plan */}
                {room.ndaUnlocked ? (
                  <div
                    style={{
                      padding: '22px',
                      borderRadius: '16px',
                      background: 'rgba(15, 23, 42, 0.85)',
                      border: '1px solid rgba(16, 185, 129, 0.35)',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '10px',
                        flexWrap: 'wrap',
                        marginBottom: '16px',
                      }}
                    >
                      <div>
                        <div style={{ fontSize: '10.5px', fontWeight: 800, color: '#6ee7b7', letterSpacing: '1px' }}>
                          NDA VAULT UNLOCKED • INTERACTIVE FINANCIAL SANDBOX
                        </div>
                        <h2 style={{ fontSize: '17px', fontWeight: 800, color: '#fff', margin: '4px 0 0' }}>
                          Stress-Test {room.companyName}’s 3-Year Revenue &amp; Runway Model
                        </h2>
                      </div>
                      {room.businessPlanPdfUrl && (
                        <a
                          href={room.businessPlanPdfUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px',
                            padding: '8px 14px',
                            borderRadius: '9px',
                            background: '#6366f1',
                            color: '#fff',
                            fontSize: '12px',
                            fontWeight: 700,
                            textDecoration: 'none',
                          }}
                        >
                          <FileText className="w-4 h-4" />
                          Download Full Business Plan PDF
                        </a>
                      )}
                    </div>

                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
                        gap: '10px',
                        marginBottom: '18px',
                      }}
                      className="max-sm:!grid-cols-2"
                    >
                      <div style={{ padding: '12px', borderRadius: '10px', background: 'rgba(255,255,255,0.04)' }}>
                        <div style={{ fontSize: '10px', color: '#94a3b8', fontWeight: 700 }}>YEAR 1 ARR</div>
                        <div style={{ fontSize: '18px', fontWeight: 800, color: '#38bdf8' }}>
                          ${projection.y1Arr.toLocaleString()}
                        </div>
                      </div>
                      <div style={{ padding: '12px', borderRadius: '10px', background: 'rgba(255,255,255,0.04)' }}>
                        <div style={{ fontSize: '10px', color: '#94a3b8', fontWeight: 700 }}>YEAR 2 ARR</div>
                        <div style={{ fontSize: '18px', fontWeight: 800, color: '#818cf8' }}>
                          ${projection.y2Arr.toLocaleString()}
                        </div>
                      </div>
                      <div style={{ padding: '12px', borderRadius: '10px', background: 'rgba(255,255,255,0.04)' }}>
                        <div style={{ fontSize: '10px', color: '#94a3b8', fontWeight: 700 }}>YEAR 3 ARR</div>
                        <div style={{ fontSize: '18px', fontWeight: 800, color: '#34d399' }}>
                          ${projection.y3Arr.toLocaleString()}
                        </div>
                      </div>
                      <div style={{ padding: '12px', borderRadius: '10px', background: 'rgba(255,255,255,0.04)' }}>
                        <div style={{ fontSize: '10px', color: '#94a3b8', fontWeight: 700 }}>RUNWAY / BREAKEVEN</div>
                        <div style={{ fontSize: '15px', fontWeight: 800, color: '#fbbf24' }}>
                          {projection.runwayMonths}m • {projection.breakEvenMonth ? `Mo ${projection.breakEvenMonth}` : '36m+'}
                        </div>
                      </div>
                    </div>

                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: '1fr 1fr',
                        gap: '14px',
                      }}
                      className="max-sm:!grid-cols-1"
                    >
                      <label style={{ fontSize: '12px', color: '#cbd5e1' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
                          <span>Starting MRR</span>
                          <strong>${finStartMrr.toLocaleString()}/mo</strong>
                        </div>
                        <input
                          type="range"
                          min={1000}
                          max={100000}
                          step={500}
                          value={finStartMrr}
                          onChange={(e) => setFinStartMrr(Number(e.target.value))}
                          style={{ width: '100%' }}
                        />
                      </label>
                      <label style={{ fontSize: '12px', color: '#cbd5e1' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
                          <span>Monthly Growth Rate</span>
                          <strong>{finGrowth}% / mo</strong>
                        </div>
                        <input
                          type="range"
                          min={2}
                          max={35}
                          step={1}
                          value={finGrowth}
                          onChange={(e) => setFinGrowth(Number(e.target.value))}
                          style={{ width: '100%' }}
                        />
                      </label>
                      <label style={{ fontSize: '12px', color: '#cbd5e1' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
                          <span>Monthly Churn</span>
                          <strong>{finChurn}% / mo</strong>
                        </div>
                        <input
                          type="range"
                          min={0.5}
                          max={15}
                          step={0.5}
                          value={finChurn}
                          onChange={(e) => setFinChurn(Number(e.target.value))}
                          style={{ width: '100%' }}
                        />
                      </label>
                      <label style={{ fontSize: '12px', color: '#cbd5e1' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
                          <span>Monthly Operating Burn</span>
                          <strong>${finBurn.toLocaleString()}/mo</strong>
                        </div>
                        <input
                          type="range"
                          min={3000}
                          max={120000}
                          step={1000}
                          value={finBurn}
                          onChange={(e) => setFinBurn(Number(e.target.value))}
                          style={{ width: '100%' }}
                        />
                      </label>
                    </div>
                  </div>
                ) : (
                  <div
                    style={{
                      padding: '18px 20px',
                      borderRadius: '14px',
                      background: 'rgba(99, 102, 241, 0.08)',
                      border: '1px dashed rgba(129, 140, 248, 0.45)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '14px',
                      flexWrap: 'wrap',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                      <Sliders className="w-6 h-6 text-indigo-400 shrink-0" />
                      <div>
                        <div style={{ fontSize: '13.5px', fontWeight: 700, color: '#fff' }}>
                          Full Business Plan &amp; Interactive 3-Year Financial Sandbox Locked (IP-Safe Vault)
                        </div>
                        <div style={{ fontSize: '12px', color: '#94a3b8', marginTop: '2px' }}>
                          Sign our 1-click electronic Mutual NDA to stress-test growth/burn sliders and download the complete Business Plan.
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowNdaModal(true)}
                      style={{
                        padding: '9px 16px',
                        borderRadius: '9px',
                        background: '#6366f1',
                        color: '#fff',
                        border: 'none',
                        fontSize: '12.5px',
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      Sign 1-Click Mutual NDA
                    </button>
                  </div>
                )}

                {/* Funding & Community Backing Progress Bar */}
                <div
                  style={{
                    padding: '20px 22px',
                    borderRadius: '16px',
                    background: 'rgba(255,255,255,0.03)',
                    border: '1px solid rgba(255,255,255,0.09)',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'baseline',
                      gap: '10px',
                      flexWrap: 'wrap',
                      marginBottom: '10px',
                    }}
                  >
                    <div>
                      <span style={{ fontSize: '22px', fontWeight: 800, color: '#34d399' }}>
                        ${(room.raisedUsd || 0).toLocaleString()}
                      </span>
                      <span style={{ fontSize: '13px', color: '#94a3b8', marginLeft: '8px' }}>
                        verified raised of ${(room.targetRaiseUsd || 250000).toLocaleString()} goal ({pctFunded}%)
                      </span>
                      {(room.pledgedUsd || 0) > 0 && (
                        <span
                          style={{
                            fontSize: '12px',
                            color: '#fbbf24',
                            marginLeft: '10px',
                            fontWeight: 700,
                          }}
                        >
                          + ${(room.pledgedUsd || 0).toLocaleString()} pledged
                        </span>
                      )}
                    </div>
                    <span style={{ fontSize: '12.5px', color: '#cbd5e1', fontWeight: 600 }}>
                      {room.backerCount || 0} Supporter{(room.backerCount || 0) === 1 ? '' : 's'} &amp; Angels
                    </span>
                  </div>
                  <div
                    style={{
                      height: '10px',
                      borderRadius: '999px',
                      background: 'rgba(255,255,255,0.08)',
                      overflow: 'hidden',
                      marginBottom: '14px',
                    }}
                  >
                    <div
                      style={{
                        width: `${Math.max(4, pctFunded)}%`,
                        height: '100%',
                        background: 'linear-gradient(90deg, #10b981 0%, #38bdf8 100%)',
                        borderRadius: '999px',
                        transition: 'width 0.4s ease',
                      }}
                    />
                  </div>
                  {room.recentDonations && room.recentDonations.length > 0 && (
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                      {room.recentDonations.slice(0, 6).map((d) => (
                        <span
                          key={d.id}
                          style={{
                            fontSize: '11.5px',
                            padding: '5px 10px',
                            borderRadius: '999px',
                            background: 'rgba(16,185,129,0.1)',
                            border: '1px solid rgba(16,185,129,0.25)',
                            color: '#a7f3d0',
                          }}
                        >
                          💚 {d.donorName} backed <strong>${d.amountUsd.toLocaleString()}</strong>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* RIGHT COLUMN: Fixed Full-Height Talk to the Founder Twin AI */}
              <div
                style={{
                  borderRadius: '18px',
                  background: '#0b1220',
                  border: '1px solid rgba(255,255,255,0.1)',
                  display: 'flex',
                  flexDirection: 'column',
                  height: 'calc(100vh - 88px)',
                  maxHeight: 'calc(100vh - 88px)',
                  overflow: 'hidden',
                  position: 'sticky',
                  top: '72px',
                }}
              >
                <div
                  style={{
                    padding: '15px 18px',
                    background: 'linear-gradient(135deg, rgba(16,185,129,0.16), rgba(99,102,241,0.16))',
                    borderBottom: '1px solid rgba(255,255,255,0.08)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '7px' }}>
                      <Sparkles className="w-4 h-4 text-emerald-400" />
                      <span style={{ fontSize: '13.5px', fontWeight: 800, color: '#fff' }}>
                        Talk to the Founder Twin
                      </span>
                    </div>
                    <div style={{ fontSize: '11px', color: '#94a3b8', marginTop: '2px' }}>
                      {twinMode === 'video'
                        ? `Live Video Avatar for ${room.founderName}`
                        : `Live Diligence Twin for ${room.founderName} (${room.companyName})`}
                    </div>
                  </div>
                  {twinMode === 'chat' && (
                    <button
                      type="button"
                      onClick={() => {
                        const next = !autoSpeak;
                        setAutoSpeak(next);
                        if (!next && 'speechSynthesis' in window) window.speechSynthesis.cancel();
                      }}
                      title="Toggle Voice Readout"
                      style={{
                        padding: '6px 9px',
                        borderRadius: '8px',
                        background: autoSpeak ? 'rgba(16,185,129,0.2)' : 'rgba(255,255,255,0.06)',
                        border: '1px solid rgba(255,255,255,0.12)',
                        color: autoSpeak ? '#6ee7b7' : '#94a3b8',
                        cursor: 'pointer',
                      }}
                    >
                      {autoSpeak ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
                    </button>
                  )}
                </div>

                {/* Mode Switcher: Shown ONLY when project owner enabled Live Video Twin */}
                {room.tavusVideoEnabled && (
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '1fr 1fr',
                      gap: '6px',
                      padding: '8px 12px',
                      background: 'rgba(255,255,255,0.03)',
                      borderBottom: '1px solid rgba(255,255,255,0.07)',
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => setTwinMode('chat')}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '6px',
                        padding: '7px 10px',
                        borderRadius: '9px',
                        fontSize: '11.5px',
                        fontWeight: 700,
                        cursor: 'pointer',
                        border:
                          twinMode === 'chat'
                            ? '1px solid rgba(16,185,129,0.45)'
                            : '1px solid rgba(255,255,255,0.08)',
                        background:
                          twinMode === 'chat' ? 'rgba(16,185,129,0.18)' : 'rgba(255,255,255,0.03)',
                        color: twinMode === 'chat' ? '#6ee7b7' : '#94a3b8',
                      }}
                    >
                      <MessageSquare className="w-3.5 h-3.5" />
                      Chat &amp; Voice
                    </button>
                    <button
                      type="button"
                      onClick={() => setTwinMode('video')}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '6px',
                        padding: '7px 10px',
                        borderRadius: '9px',
                        fontSize: '11.5px',
                        fontWeight: 700,
                        cursor: 'pointer',
                        border:
                          twinMode === 'video'
                            ? '1px solid rgba(99,102,241,0.5)'
                            : '1px solid rgba(255,255,255,0.08)',
                        background:
                          twinMode === 'video' ? 'rgba(99,102,241,0.22)' : 'rgba(255,255,255,0.03)',
                        color: twinMode === 'video' ? '#c7d2fe' : '#94a3b8',
                      }}
                    >
                      <Video className="w-3.5 h-3.5" />
                      Live Video Twin
                    </button>
                  </div>
                )}

                {room.tavusVideoEnabled && twinMode === 'video' ? (
                  <div
                    style={{
                      flex: 1,
                      minHeight: 0,
                      display: 'flex',
                      flexDirection: 'column',
                      padding: '12px',
                      gap: '10px',
                      overflow: 'hidden',
                    }}
                  >
                    {/* White-labeled Tavus CVI Video Viewport (fills remaining height with zero scroll) */}
                    <div
                      style={{
                        position: 'relative',
                        flex: 1,
                        minHeight: 0,
                        borderRadius: '14px',
                        overflow: 'hidden',
                        background: 'radial-gradient(circle at top, #172554, #020617)',
                        border: '1px solid rgba(255,255,255,0.1)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <video
                        ref={remoteVideoRef}
                        autoPlay
                        playsInline
                        style={{
                          width: '100%',
                          height: '100%',
                          objectFit: 'cover',
                          display: videoCallState === 'live' ? 'block' : 'none',
                        }}
                      />
                      <audio ref={remoteAudioRef} autoPlay />

                      {/* Investor Self-View Overlay Webcam (PiP) */}
                      {videoCallState === 'live' && videoCamOn && (
                        <div
                          style={{
                            position: 'absolute',
                            right: '10px',
                            bottom: '10px',
                            width: '108px',
                            height: '80px',
                            borderRadius: '10px',
                            overflow: 'hidden',
                            border: '2px solid rgba(99, 102, 241, 0.75)',
                            boxShadow: '0 6px 18px rgba(0,0,0,0.6)',
                            background: '#020617',
                            zIndex: 5,
                          }}
                        >
                          <video
                            ref={localVideoRef}
                            autoPlay
                            playsInline
                            muted
                            style={{
                              width: '100%',
                              height: '100%',
                              objectFit: 'cover',
                              transform: 'scaleX(-1)',
                            }}
                          />
                          <span
                            style={{
                              position: 'absolute',
                              left: '5px',
                              bottom: '4px',
                              fontSize: '9px',
                              fontWeight: 800,
                              color: '#fff',
                              background: 'rgba(2,6,23,0.72)',
                              padding: '1px 5px',
                              borderRadius: '4px',
                            }}
                          >
                            You
                          </span>
                        </div>
                      )}

                      {videoCallState === 'live' && (
                        <div
                          style={{
                            position: 'absolute',
                            top: '10px',
                            left: '10px',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px',
                            padding: '4px 10px',
                            borderRadius: '999px',
                            background: 'rgba(2, 6, 23, 0.72)',
                            border: '1px solid rgba(16,185,129,0.45)',
                            color: '#6ee7b7',
                            fontSize: '11px',
                            fontWeight: 700,
                          }}
                        >
                          <span
                            style={{
                              width: '7px',
                              height: '7px',
                              borderRadius: '50%',
                              background: '#10b981',
                            }}
                          />
                          LIVE · {Math.floor(Math.max(0, videoMaxDurationSec - videoElapsedSec) / 60)}:
                          {String(Math.max(0, videoMaxDurationSec - videoElapsedSec) % 60).padStart(2, '0')} left
                        </div>
                      )}

                      {videoCallState !== 'live' && (
                        <div style={{ textAlign: 'center', padding: '24px 18px', maxWidth: '300px' }}>
                          <div
                            style={{
                              width: '62px',
                              height: '62px',
                              borderRadius: '50%',
                              margin: '0 auto 12px',
                              background: 'linear-gradient(135deg, rgba(99,102,241,0.3), rgba(16,185,129,0.28))',
                              border: '1px solid rgba(165,180,252,0.45)',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                            }}
                          >
                            <Video className="w-7 h-7 text-indigo-300" />
                          </div>
                          <div style={{ fontSize: '14px', fontWeight: 800, color: '#fff', marginBottom: '6px' }}>
                            {videoCallState === 'connecting'
                              ? 'Connecting Live Founder Twin...'
                              : `Face-to-Face Video Pitch with ${room.founderName}'s AI Twin`}
                          </div>
                          <p style={{ fontSize: '11.5px', color: '#94a3b8', lineHeight: 1.5, margin: 0 }}>
                            {videoCallState === 'connecting'
                              ? 'Spinning up photorealistic real-time video avatar trained on this Pitch Deck & Business Plan...'
                              : 'Speak naturally with a real-time photorealistic avatar grounded strictly in this startup’s Pitch Room & IP-safe diligence brief.'}
                          </p>
                          {videoEndNotice && (
                            <div
                              style={{
                                marginTop: '10px',
                                padding: '8px 10px',
                                borderRadius: '8px',
                                background: 'rgba(16,185,129,0.14)',
                                border: '1px solid rgba(16,185,129,0.35)',
                                color: '#6ee7b7',
                                fontSize: '11px',
                              }}
                            >
                              {videoEndNotice}
                            </div>
                          )}
                          {videoError && (
                            <div
                              style={{
                                marginTop: '10px',
                                padding: '8px 10px',
                                borderRadius: '8px',
                                background: 'rgba(239,68,68,0.14)',
                                border: '1px solid rgba(239,68,68,0.35)',
                                color: '#fca5a5',
                                fontSize: '11px',
                              }}
                            >
                              {videoError}
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Call Controls (Avatar is pre-configured by project owner) */}
                    {videoCallState !== 'live' ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                        <button
                          type="button"
                          disabled={videoCallState === 'connecting'}
                          onClick={() => void startLiveVideoTwin()}
                          style={{
                            width: '100%',
                            padding: '11px 14px',
                            borderRadius: '10px',
                            background: 'linear-gradient(135deg, #6366f1, #10b981)',
                            color: '#fff',
                            border: 'none',
                            fontSize: '12.5px',
                            fontWeight: 800,
                            cursor: videoCallState === 'connecting' ? 'wait' : 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: '8px',
                          }}
                        >
                          <Video className="w-4 h-4" />
                          {videoCallState === 'connecting'
                            ? 'Launching Video Twin...'
                            : `Start Live Video Call with ${room.founderName}'s AI Twin`}
                        </button>
                      </div>
                    ) : (
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '10px' }}>
                        <button
                          type="button"
                          onClick={toggleVideoMic}
                          style={{
                            padding: '10px 14px',
                            borderRadius: '10px',
                            background: videoMicMuted ? 'rgba(239,68,68,0.2)' : 'rgba(255,255,255,0.08)',
                            border: '1px solid rgba(255,255,255,0.14)',
                            color: '#fff',
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px',
                            fontSize: '12px',
                            fontWeight: 700,
                          }}
                        >
                          {videoMicMuted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                          {videoMicMuted ? 'Unmute' : 'Mic On'}
                        </button>
                        <button
                          type="button"
                          onClick={toggleVideoCam}
                          style={{
                            padding: '10px 14px',
                            borderRadius: '10px',
                            background: !videoCamOn ? 'rgba(239,68,68,0.2)' : 'rgba(255,255,255,0.08)',
                            border: '1px solid rgba(255,255,255,0.14)',
                            color: '#fff',
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px',
                            fontSize: '12px',
                            fontWeight: 700,
                          }}
                        >
                          {videoCamOn ? <Video className="w-4 h-4" /> : <VideoOff className="w-4 h-4" />}
                          {videoCamOn ? 'Cam On' : 'Cam Off'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void endLiveVideoTwin()}
                          style={{
                            padding: '10px 16px',
                            borderRadius: '10px',
                            background: '#ef4444',
                            border: 'none',
                            color: '#fff',
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px',
                            fontSize: '12px',
                            fontWeight: 800,
                          }}
                        >
                          <PhoneOff className="w-4 h-4" />
                          End Call
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <>
                    {/* Chat Transcript */}
                <div
                  style={{
                    flex: 1,
                    overflowY: 'auto',
                    padding: '16px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '12px',
                  }}
                >
                  {qaMessages.map((m, idx) => (
                    <div
                      key={idx}
                      style={{
                        alignSelf: m.role === 'investor' ? 'flex-end' : 'flex-start',
                        maxWidth: '92%',
                        padding: '11px 13px',
                        borderRadius: '12px',
                        background:
                          m.role === 'investor'
                            ? 'linear-gradient(135deg, #2563eb, #4f46e5)'
                            : 'rgba(255,255,255,0.05)',
                        border:
                          m.role === 'investor'
                            ? 'none'
                            : '1px solid rgba(255,255,255,0.08)',
                        fontSize: '12.5px',
                        lineHeight: 1.55,
                        color: '#f1f5f9',
                      }}
                    >
                      <div>{m.text}</div>
                      {m.role === 'founder' && typeof m.citedSlideIndex === 'number' && (
                        <button
                          type="button"
                          onClick={() => goToSlide(m.citedSlideIndex!)}
                          style={{
                            marginTop: '8px',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '5px',
                            padding: '4px 9px',
                            borderRadius: '999px',
                            background: 'rgba(16,185,129,0.15)',
                            border: '1px solid rgba(16,185,129,0.35)',
                            color: '#6ee7b7',
                            fontSize: '10.5px',
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          <ArrowRight className="w-3 h-3" />
                          Slide {m.citedSlideIndex + 1}: {(m.citedSlideTitle || '').slice(0, 32)}
                        </button>
                      )}
                    </div>
                  ))}
                  {asking && (
                    <div style={{ fontSize: '12px', color: '#6ee7b7', fontStyle: 'italic' }}>
                      Founder AI reviewing Business Plan &amp; pulling supporting slide...
                    </div>
                  )}
                  <div ref={qaEndRef} />
                </div>

                {/* Suggested Hard VC Questions */}
                <div
                  style={{
                    padding: '8px 14px',
                    borderTop: '1px solid rgba(255,255,255,0.06)',
                    display: 'flex',
                    gap: '6px',
                    overflowX: 'auto',
                  }}
                >
                  {suggestions.map((s, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => void handleAsk(s)}
                      style={{
                        whiteSpace: 'nowrap',
                        fontSize: '11px',
                        padding: '5px 10px',
                        borderRadius: '999px',
                        background: 'rgba(255,255,255,0.06)',
                        border: '1px solid rgba(255,255,255,0.1)',
                        color: '#cbd5e1',
                        cursor: 'pointer',
                      }}
                    >
                      {s}
                    </button>
                  ))}
                </div>

                {/* Composer + Voice Mic */}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleAsk();
                  }}
                  style={{
                    padding: '12px 14px',
                    borderTop: '1px solid rgba(255,255,255,0.08)',
                    display: 'flex',
                    gap: '8px',
                  }}
                >
                  <button
                    type="button"
                    onClick={toggleVoiceMic}
                    title="Speak question to Founder AI"
                    style={{
                      padding: '9px 11px',
                      borderRadius: '10px',
                      background: listening ? '#ef4444' : 'rgba(255,255,255,0.07)',
                      border: '1px solid rgba(255,255,255,0.12)',
                      color: '#fff',
                      cursor: 'pointer',
                    }}
                  >
                    {listening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                  </button>
                  <input
                    type="text"
                    value={questionInput}
                    onChange={(e) => setQuestionInput(e.target.value)}
                    placeholder="Ask about CAC, moat, traction, runway..."
                    style={{
                      flex: 1,
                      background: 'rgba(255,255,255,0.05)',
                      border: '1px solid rgba(255,255,255,0.12)',
                      borderRadius: '10px',
                      padding: '9px 12px',
                      color: '#fff',
                      fontSize: '12.5px',
                      outline: 'none',
                    }}
                  />
                  <button
                    type="submit"
                    disabled={asking || !questionInput.trim()}
                    style={{
                      padding: '9px 13px',
                      borderRadius: '10px',
                      background: '#10b981',
                      border: 'none',
                      color: '#022c22',
                      fontWeight: 800,
                      cursor: 'pointer',
                    }}
                  >
                    <Send className="w-4 h-4" />
                  </button>
                </form>
                  </>
                )}
              </div>
            </div>
          </>
        )}
      </main>

      {/* ==================== 1-CLICK MUTUAL NDA MODAL ==================== */}
      {showNdaModal && room && (
        <div
          onClick={() => setShowNdaModal(false)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 60,
            background: 'rgba(0,0,0,0.75)',
            backdropFilter: 'blur(6px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
          }}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleSignNda}
            style={{
              width: '100%',
              maxWidth: '470px',
              background: '#0f172a',
              border: '1px solid rgba(129, 140, 248, 0.4)',
              borderRadius: '18px',
              padding: '24px',
              display: 'flex',
              flexDirection: 'column',
              gap: '12px',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <ShieldCheck className="w-5 h-5 text-indigo-400" />
                <h3 style={{ fontSize: '16px', fontWeight: 800, margin: 0 }}>
                  1-Click Mutual NDA &amp; Data Room Unlock
                </h3>
              </div>
              <button type="button" onClick={() => setShowNdaModal(false)} style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer' }}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <p style={{ fontSize: '12px', color: '#94a3b8', lineHeight: 1.55, margin: 0 }}>
              Unlock <strong>{room.companyName}</strong>’s full Business Plan PDF and Live 3-Year Financial Model Sandbox. Your access is watermarked and logged for IP protection.
            </p>
            <input
              required
              placeholder="Your Full Name *"
              value={ndaForm.signerName}
              onChange={(e) => setNdaForm({ ...ndaForm, signerName: e.target.value })}
              className="auth-input"
            />
            <input
              required
              placeholder="VC Fund / Organization / Angel Group *"
              value={ndaForm.signerFirm}
              onChange={(e) => setNdaForm({ ...ndaForm, signerFirm: e.target.value })}
              className="auth-input"
            />
            <input
              required
              type="email"
              placeholder="Work / Fund Email *"
              value={ndaForm.signerEmail}
              onChange={(e) => setNdaForm({ ...ndaForm, signerEmail: e.target.value })}
              className="auth-input"
            />
            <label style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', fontSize: '11.5px', color: '#cbd5e1' }}>
              <input
                type="checkbox"
                checked={ndaForm.agreed}
                onChange={(e) => setNdaForm({ ...ndaForm, agreed: e.target.checked })}
                style={{ marginTop: '3px' }}
              />
              <span>
                I agree to keep {room.companyName}’s confidential Business Plan, financial model, and strategy strictly for investment evaluation and not distribute it to competing ventures.
              </span>
            </label>
            {ndaError && <div style={{ fontSize: '12px', color: '#fca5a5' }}>{ndaError}</div>}
            <button
              type="submit"
              disabled={signingNda || !ndaForm.agreed}
              style={{
                padding: '11px',
                borderRadius: '10px',
                background: 'linear-gradient(135deg, #6366f1, #4f46e5)',
                color: '#fff',
                fontWeight: 800,
                border: 'none',
                cursor: 'pointer',
              }}
            >
              {signingNda ? 'Unlocking Data Room...' : 'Sign Electronic Mutual NDA & Unlock'}
            </button>
          </form>
        </div>
      )}

      {/* ==================== DONATE / BACK PROJECT MODAL ==================== */}
      {showDonateModal && room && (
        <div
          onClick={() => setShowDonateModal(false)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 60,
            background: 'rgba(0,0,0,0.75)',
            backdropFilter: 'blur(6px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: '470px',
              background: '#0f172a',
              border: '1px solid rgba(16, 185, 129, 0.4)',
              borderRadius: '18px',
              padding: '24px',
              display: 'flex',
              flexDirection: 'column',
              gap: '12px',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <HeartHandshake className="w-5 h-5 text-emerald-400" />
                <h3 style={{ fontSize: '16px', fontWeight: 800, margin: 0 }}>
                  Donate / Back {room.companyName}
                </h3>
              </div>
              <button type="button" onClick={() => setShowDonateModal(false)} style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer' }}>
                <X className="w-4 h-4" />
              </button>
            </div>

            {donateSuccess ? (
              <div style={{ padding: '16px', borderRadius: '12px', background: 'rgba(16,185,129,0.14)', color: '#a7f3d0', fontSize: '13px', lineHeight: 1.55 }}>
                <CheckCircle2 className="w-6 h-6 text-emerald-400 mb-2" />
                {donateSuccess}
              </div>
            ) : (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '8px' }}>
                  {[25, 100, 250, 500].map((amt) => (
                    <button
                      key={amt}
                      type="button"
                      onClick={() => setDonateForm({ ...donateForm, amountUsd: amt })}
                      style={{
                        padding: '9px 6px',
                        borderRadius: '9px',
                        background: donateForm.amountUsd === amt ? '#10b981' : 'rgba(255,255,255,0.06)',
                        color: donateForm.amountUsd === amt ? '#022c22' : '#e2e8f0',
                        fontWeight: 800,
                        border: 'none',
                        cursor: 'pointer',
                      }}
                    >
                      ${amt}
                    </button>
                  ))}
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                  <input
                    type="number"
                    min={1}
                    value={donateForm.amountUsd}
                    onChange={(e) => setDonateForm({ ...donateForm, amountUsd: Number(e.target.value) })}
                    placeholder="Custom USD Amount"
                    className="auth-input"
                  />
                  <select
                    value={donateForm.supportType}
                    onChange={(e) => setDonateForm({ ...donateForm, supportType: e.target.value as any })}
                    className="auth-input"
                  >
                    <option value="DONATION">Community Donation</option>
                    <option value="ANGEL_PLEDGE">Angel Backing Pledge</option>
                    <option value="GRANT">Ecosystem / Impact Grant</option>
                  </select>
                </div>
                <input
                  required
                  placeholder="Your Name / Organization *"
                  value={donateForm.donorName}
                  onChange={(e) => setDonateForm({ ...donateForm, donorName: e.target.value })}
                  className="auth-input"
                />
                <input
                  required
                  type="email"
                  placeholder="Your Email *"
                  value={donateForm.donorEmail}
                  onChange={(e) => setDonateForm({ ...donateForm, donorEmail: e.target.value })}
                  className="auth-input"
                />
                <textarea
                  rows={2}
                  placeholder="Optional message to the founder..."
                  value={donateForm.message}
                  onChange={(e) => setDonateForm({ ...donateForm, message: e.target.value })}
                  className="auth-input"
                />
                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: '10px',
                    background: 'rgba(16,185,129,0.1)',
                    border: '1px solid rgba(16,185,129,0.35)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    fontSize: '12px',
                    color: '#a7f3d0',
                  }}
                >
                  <span>Your Nexora Wallet Balance</span>
                  <strong>${walletBalanceDollars ?? '0.00'}</strong>
                </div>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    disabled={donating}
                    onClick={() => void handleDonate('wallet')}
                    style={{
                      flex: 1,
                      padding: '11px',
                      borderRadius: '10px',
                      background: 'linear-gradient(135deg, #10b981, #059669)',
                      color: '#022c22',
                      fontWeight: 800,
                      border: 'none',
                      cursor: 'pointer',
                    }}
                  >
                    {donating ? 'Processing...' : `Donate $${donateForm.amountUsd} from Wallet`}
                  </button>
                  {paystackConfigured && (
                    <button
                      type="button"
                      disabled={donating}
                      onClick={() => void handleDonate('paystack')}
                      style={{
                        flex: 1,
                        padding: '11px',
                        borderRadius: '10px',
                        background: 'rgba(255,255,255,0.08)',
                        color: '#fff',
                        fontWeight: 800,
                        border: '1px solid rgba(255,255,255,0.14)',
                        cursor: 'pointer',
                      }}
                    >
                      {donating ? 'Processing...' : `Pay $${donateForm.amountUsd} via Paystack`}
                    </button>
                  )}
                </div>
                {walletBalanceDollars !== null && Number(walletBalanceDollars) < Number(donateForm.amountUsd) && (
                  <button
                    type="button"
                    onClick={() => {
                      try {
                        sessionStorage.setItem('nexora_auth_return_to', `${window.location.pathname}${window.location.search}`);
                      } catch {}
                      onNavigate('/app');
                    }}
                    style={{
                      padding: '8px',
                      borderRadius: '9px',
                      background: 'rgba(245,158,11,0.14)',
                      border: '1px solid rgba(251,191,36,0.4)',
                      color: '#fde68a',
                      fontSize: '11.5px',
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Insufficient wallet balance (${walletBalanceDollars}). Top Up Credits in Nexora →
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {room && isOwner && (
        <InvestmentCommitteeSimulator
          open={showPitchStudio}
          onClose={() => setShowPitchStudio(false)}
          userUid={currentUserUid}
          initialPitchRoomId={room.id}
          onNavigate={onNavigate}
        />
      )}
    </div>
  );
};
