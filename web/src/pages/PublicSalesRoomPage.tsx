import React, { useEffect, useRef, useState } from 'react';
import DailyIframe, { type DailyCall } from '@daily-co/daily-js';
import {
  ArrowLeft,
  Calendar,
  CheckCircle2,
  Download,
  ExternalLink,
  MessageSquare,
  Mic,
  MicOff,
  PhoneOff,
  Send,
  ShieldCheck,
  Sparkles,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { NexoraIcon } from '../components/NexoraLogo';

const API_BASE =
  (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_BASE_URL || '';

interface PublicSalesRoomData {
  id: string;
  salesRoomSlug: string;
  salesRoomUrl: string;
  companyName: string;
  ownerName: string;
  websiteUrl?: string;
  bookingLink?: string;
  targetCustomer: string;
  targetRegion?: string;
  representativeTwinEnabled: boolean;
  representativeFaceId?: string;
  representativeFaceName: string;
  representativeFaceThumbnailUrl?: string;
  representativeVoiceId?: string;
  representativeVoiceName?: string;
  representativeMaxMinutesPerCall: number;
  outreachKit: {
    headline: string;
    valueProposition: string;
    services: string[];
    proofPoints: string[];
    pricingSummary?: string;
    faqRules: Array<{ id: string; question: string; approvedAnswer: string }>;
    brochurePdf?: {
      fileName: string;
      downloadUrl: string;
      fileSizeBytes: number;
      estimatedPages: number;
      docLabel?: string;
    };
  };
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
}

interface PublicSalesRoomPageProps {
  slug: string;
  onNavigate: (to: string) => void;
}

const panelStyle: React.CSSProperties = {
  background: 'rgba(15, 23, 42, 0.88)',
  border: '1px solid rgba(148, 163, 184, 0.18)',
  borderRadius: '16px',
  padding: '18px',
};

const inputStyle: React.CSSProperties = {
  width: '100%',
  boxSizing: 'border-box',
  padding: '9px 12px',
  borderRadius: '9px',
  border: '1px solid rgba(148, 163, 184, 0.25)',
  background: 'rgba(2, 6, 23, 0.85)',
  color: '#f8fafc',
  fontSize: '13px',
  outline: 'none',
};

export const PublicSalesRoomPage: React.FC<PublicSalesRoomPageProps> = ({ slug, onNavigate }) => {
  const [room, setRoom] = useState<PublicSalesRoomData | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isMobile, setIsMobile] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth <= 960 : false,
  );

  // AI Twin Mode: Video vs Chat
  const [twinMode, setTwinMode] = useState<'video' | 'chat'>('chat');
  const [visitorName, setVisitorName] = useState('');

  // Chat & Voice Q&A state
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [questionInput, setQuestionInput] = useState('');
  const [asking, setAsking] = useState(false);
  const [suggestions, setSuggestions] = useState<string[]>([
    'Walk me through what you offer and who you help',
    'How does your pricing work?',
    'How quickly can our team get started?',
  ]);
  const [autoSpeak, setAutoSpeak] = useState(false);
  const [listening, setListening] = useState(false);
  const recognitionRef = useRef<any>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  // Live Tavus Video state
  const [videoCallState, setVideoCallState] = useState<'idle' | 'connecting' | 'live' | 'error'>('idle');
  const [videoError, setVideoError] = useState('');
  const [videoEndNotice, setVideoEndNotice] = useState('');
  const [videoElapsedSec, setVideoElapsedSec] = useState(0);
  const [videoMaxDurationSec, setVideoMaxDurationSec] = useState(300);
  const [videoMicMuted, setVideoMicMuted] = useState(false);
  const [videoCamOn, setVideoCamOn] = useState(true);
  const dailyCallRef = useRef<DailyCall | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const tavusConvIdRef = useRef<string | null>(null);
  const aiWrapUpTimerRef = useRef<number | null>(null);

  // Callback / Booking Request Form
  const [bookName, setBookName] = useState('');
  const [bookEmail, setBookEmail] = useState('');
  const [bookCompany, setBookCompany] = useState('');
  const [bookPhone, setBookPhone] = useState('');
  const [bookNotes, setBookNotes] = useState('');
  const [bookingBusy, setBookingBusy] = useState(false);
  const [bookingSuccess, setBookingSuccess] = useState<string | null>(null);
  const [bookingError, setBookingError] = useState<string | null>(null);

  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth <= 960);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setErrorMsg(null);
    fetch(`${API_BASE}/api/v1/sales-room/${encodeURIComponent(slug)}`)
      .then((res) => res.json().then((json) => ({ ok: res.ok, json })))
      .then(({ ok, json }) => {
        if (!active) return;
        if (!ok || !json?.ok || !json?.data) {
          setErrorMsg(json?.error || 'This Sales Meeting Room could not be found.');
          setRoom(null);
          return;
        }
        const loaded: PublicSalesRoomData = json.data;
        setRoom(loaded);
        setTwinMode(loaded.representativeTwinEnabled ? 'video' : 'chat');
        setVideoMaxDurationSec((loaded.representativeMaxMinutesPerCall || 5) * 60);
        setMessages([
          {
            id: 'welcome-1',
            role: 'assistant',
            content: `Hi there! I'm ${loaded.representativeFaceName || loaded.ownerName}'s AI Representative for ${loaded.companyName}. ${loaded.outreachKit.headline}. Ask me anything about our services, pricing, or how we help ${loaded.targetCustomer} — or launch a live face-to-face video call with me anytime.`,
          },
        ]);
      })
      .catch(() => {
        if (active) setErrorMsg('Could not connect to Nexora AI Sales Room.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [slug]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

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
      fetch(`${API_BASE}/api/v1/sales-room/${encodeURIComponent(slug)}/tavus/end`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: convId }),
      }).catch(() => undefined);
    }
  };

  useEffect(() => {
    return () => {
      void endLiveVideoTwin();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (videoCallState !== 'live') return;
    const id = window.setInterval(() => {
      setVideoElapsedSec((prev) => {
        const next = prev + 1;
        if (next >= videoMaxDurationSec) {
          setVideoEndNotice('Session time cap reached — call ended automatically.');
          void endLiveVideoTwin();
        }
        return next;
      });
    }, 1000);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoCallState, videoMaxDurationSec]);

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
      const res = await fetch(`${API_BASE}/api/v1/sales-room/${encodeURIComponent(slug)}/tavus/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          visitorName: visitorName.trim() || bookName.trim() || 'Valued Guest',
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok || !json.data?.conversationUrl) {
        setVideoError(
          json?.error || 'Could not start live video call. You can switch to Chat & Voice anytime.',
        );
        setVideoCallState('error');
        return;
      }

      const maxSec =
        Number(json.data.maxDurationSeconds) || (room.representativeMaxMinutesPerCall || 5) * 60;
      setVideoMaxDurationSec(maxSec);
      tavusConvIdRef.current = json.data.conversationId || null;

      const call = DailyIframe.createCallObject({ audioSource: true, videoSource: true });
      dailyCallRef.current = call;

      call.on('participant-joined', () => attachRemoteMediaTracks(call));
      call.on('participant-updated', () => attachRemoteMediaTracks(call));
      call.on('track-started', () => attachRemoteMediaTracks(call));
      call.on('app-message', (ev: any) => {
        const data = ev?.data;
        if (!data || data.event_type !== 'conversation.utterance') return;
        const role = String(data.properties?.role || '').toLowerCase();
        const speech = String(data.properties?.speech || '');
        if (
          role === 'replica' &&
          /\b(ending our session now|ending the call now|ending this call now|goodbye for now)\b/i.test(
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
      call.on('left-meeting', () => setVideoCallState('idle'));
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
      setVideoError(err?.message || 'Failed to connect live video AI Representative.');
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

  const speakText = (text: string) => {
    if (!autoSpeak || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.rate = 1.02;
      window.speechSynthesis.speak(utter);
    } catch {
      // ignore
    }
  };

  const handleSendQuestion = async (rawQuestion?: string) => {
    const q = (rawQuestion ?? questionInput).trim();
    if (!q || !room || asking) return;
    if (!rawQuestion) setQuestionInput('');

    const userMsg: ChatMessage = { id: `u-${Date.now()}`, role: 'user', content: q };
    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    setAsking(true);

    try {
      const res = await fetch(`${API_BASE}/api/v1/sales-room/${encodeURIComponent(slug)}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question: q,
          visitorName: visitorName.trim() || bookName.trim() || undefined,
          history: nextHistory.slice(-6).map((m) => ({ role: m.role, content: m.content })),
        }),
      });
      const json = await res.json().catch(() => null);
      const answer =
        json?.data?.answer ||
        `Thanks for asking! ${room.outreachKit.valueProposition} You can also submit the follow-up form to speak directly with ${room.ownerName}.`;
      setMessages((prev) => [
        ...prev,
        { id: `a-${Date.now()}`, role: 'assistant', content: answer },
      ]);
      if (Array.isArray(json?.data?.suggestedActions) && json.data.suggestedActions.length > 0) {
        setSuggestions(json.data.suggestedActions);
      }
      speakText(answer);
    } finally {
      setAsking(false);
    }
  };

  const toggleVoiceInput = () => {
    if (typeof window === 'undefined') return;
    const SpeechRec =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) return;

    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }

    const rec = new SpeechRec();
    rec.lang = 'en-US';
    rec.interimResults = false;
    rec.onresult = (event: any) => {
      const transcript = event?.results?.[0]?.[0]?.transcript || '';
      if (transcript.trim()) {
        void handleSendQuestion(transcript.trim());
      }
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  };

  const handleBookCallback = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bookName.trim() || !bookEmail.trim()) {
      setBookingError('Please enter your name and email address.');
      return;
    }
    setBookingBusy(true);
    setBookingError(null);
    setBookingSuccess(null);
    try {
      const res = await fetch(`${API_BASE}/api/v1/sales-room/${encodeURIComponent(slug)}/book`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: bookName.trim(),
          email: bookEmail.trim(),
          company: bookCompany.trim() || undefined,
          phone: bookPhone.trim() || undefined,
          notes: bookNotes.trim() || undefined,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) {
        setBookingError(json?.error || 'Could not submit request.');
        return;
      }
      setBookingSuccess(
        `Request confirmed! ${room?.ownerName || 'Our team'} has been notified and will follow up shortly.`,
      );
      setBookNotes('');
    } catch {
      setBookingError('Network error while submitting request.');
    } finally {
      setBookingBusy(false);
    }
  };

  const resolveUrl = (u: string) => {
    if (!u) return '#';
    if (u.startsWith('http://') || u.startsWith('https://')) return u;
    return `${API_BASE}${u.startsWith('/') ? '' : '/'}${u}`;
  };

  if (loading) {
    return (
      <div
        style={{
          minHeight: '100vh',
          background: '#050814',
          color: '#e2e8f0',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: '14px',
        }}
      >
        Loading Live AI Sales Meeting Room...
      </div>
    );
  }

  if (errorMsg || !room) {
    return (
      <div
        style={{
          minHeight: '100vh',
          background: '#050814',
          color: '#f8fafc',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '24px',
          gap: '14px',
        }}
      >
        <div style={{ fontSize: '18px', fontWeight: 800 }}>Sales Meeting Room Unavailable</div>
        <div style={{ fontSize: '13px', color: '#94a3b8' }}>
          {errorMsg || 'Room not found.'}
        </div>
        <button
          type="button"
          onClick={() => onNavigate('/')}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '8px',
            padding: '10px 16px',
            borderRadius: '10px',
            background: '#1e293b',
            border: '1px solid rgba(148,163,184,0.3)',
            color: '#fff',
            fontWeight: 700,
            cursor: 'pointer',
          }}
        >
          <ArrowLeft size={16} /> Back to Nexora AI
        </button>
      </div>
    );
  }

  return (
    <div
      style={{
        minHeight: '100vh',
        background: 'radial-gradient(circle at top left, #0f172a, #050814 60%)',
        color: '#f8fafc',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      {/* Top Header */}
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '14px 22px',
          borderBottom: '1px solid rgba(148, 163, 184, 0.14)',
          background: 'rgba(2, 6, 23, 0.86)',
          gap: '12px',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <NexoraIcon size={32} />
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '16px', fontWeight: 800, color: '#ffffff' }}>
                {room.companyName}
              </span>
              <span
                style={{
                  fontSize: '10.5px',
                  fontWeight: 800,
                  padding: '2px 9px',
                  borderRadius: '999px',
                  background: 'rgba(16, 185, 129, 0.18)',
                  border: '1px solid rgba(16, 185, 129, 0.4)',
                  color: '#6ee7b7',
                }}
              >
                LIVE AI SALES ROOM
              </span>
            </div>
            <div style={{ fontSize: '12px', color: '#94a3b8', marginTop: '2px' }}>
              Interactive Product Briefing with {room.representativeFaceName} (AI Representative)
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          {room.outreachKit.brochurePdf && (
            <a
              href={resolveUrl(room.outreachKit.brochurePdf.downloadUrl)}
              target="_blank"
              rel="noreferrer"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '8px 12px',
                borderRadius: '9px',
                background: 'rgba(14, 165, 233, 0.16)',
                border: '1px solid rgba(56, 189, 248, 0.35)',
                color: '#7dd3fc',
                fontSize: '12px',
                fontWeight: 700,
                textDecoration: 'none',
              }}
            >
              <Download size={14} /> Download 1-Page Brochure
            </a>
          )}
          {room.bookingLink && (
            <a
              href={room.bookingLink}
              target="_blank"
              rel="noreferrer"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '8px 13px',
                borderRadius: '9px',
                background: 'linear-gradient(135deg, #10b981, #0ea5e9)',
                color: '#fff',
                fontSize: '12px',
                fontWeight: 800,
                textDecoration: 'none',
              }}
            >
              <Calendar size={14} /> Book Calendar Slot
            </a>
          )}
        </div>
      </header>

      {/* Main 2-Column Interactive Layout */}
      <main
        style={{
          flex: 1,
          maxWidth: '1320px',
          width: '100%',
          margin: '0 auto',
          padding: isMobile ? '16px' : '22px',
          boxSizing: 'border-box',
          display: 'grid',
          gridTemplateColumns: isMobile ? '1fr' : 'minmax(0, 1.15fr) minmax(0, 0.95fr)',
          gap: '18px',
          alignItems: 'start',
        }}
      >
        {/* LEFT COLUMN: Company Offer, Services, Proof & Callback Form */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <div
            style={{
              ...panelStyle,
              background: 'linear-gradient(145deg, rgba(16,185,129,0.12), rgba(15,23,42,0.94))',
              borderColor: 'rgba(16, 185, 129, 0.3)',
            }}
          >
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '10px' }}>
              <span
                style={{
                  fontSize: '11px',
                  fontWeight: 700,
                  padding: '3px 10px',
                  borderRadius: '999px',
                  background: 'rgba(56, 189, 248, 0.16)',
                  color: '#7dd3fc',
                }}
              >
                Built for: {room.targetCustomer}
              </span>
              {room.targetRegion && (
                <span
                  style={{
                    fontSize: '11px',
                    fontWeight: 700,
                    padding: '3px 10px',
                    borderRadius: '999px',
                    background: 'rgba(16, 185, 129, 0.16)',
                    color: '#6ee7b7',
                  }}
                >
                  {room.targetRegion}
                </span>
              )}
              {room.websiteUrl && (
                <a
                  href={room.websiteUrl}
                  target="_blank"
                  rel="noreferrer"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    fontSize: '11px',
                    color: '#cbd5e1',
                    textDecoration: 'underline',
                  }}
                >
                  {room.websiteUrl} <ExternalLink size={11} />
                </a>
              )}
            </div>

            <h1 style={{ fontSize: '22px', fontWeight: 800, color: '#ffffff', margin: '0 0 10px', lineHeight: 1.25 }}>
              {room.outreachKit.headline}
            </h1>
            <p style={{ fontSize: '13.5px', color: '#cbd5e1', lineHeight: 1.6, margin: 0 }}>
              {room.outreachKit.valueProposition}
            </p>
          </div>

          {/* Core Services & Proof Points */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr',
              gap: '14px',
            }}
          >
            <div style={panelStyle}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '7px', fontSize: '13px', fontWeight: 800, marginBottom: '10px', color: '#6ee7b7' }}>
                <Sparkles size={15} /> Core Services &amp; Capabilities
              </div>
              <ul style={{ margin: 0, paddingLeft: '18px', display: 'flex', flexDirection: 'column', gap: '7px' }}>
                {room.outreachKit.services.map((s, idx) => (
                  <li key={idx} style={{ fontSize: '12.5px', color: '#e2e8f0', lineHeight: 1.45 }}>
                    {s}
                  </li>
                ))}
              </ul>
            </div>

            <div style={panelStyle}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '7px', fontSize: '13px', fontWeight: 800, marginBottom: '10px', color: '#7dd3fc' }}>
                <ShieldCheck size={15} /> Why Teams Choose {room.companyName}
              </div>
              <ul style={{ margin: 0, paddingLeft: '18px', display: 'flex', flexDirection: 'column', gap: '7px' }}>
                {room.outreachKit.proofPoints.map((p, idx) => (
                  <li key={idx} style={{ fontSize: '12.5px', color: '#e2e8f0', lineHeight: 1.45 }}>
                    {p}
                  </li>
                ))}
              </ul>
              {room.outreachKit.pricingSummary && (
                <div
                  style={{
                    marginTop: '12px',
                    padding: '9px 11px',
                    borderRadius: '9px',
                    background: 'rgba(16, 185, 129, 0.1)',
                    border: '1px solid rgba(16, 185, 129, 0.25)',
                    fontSize: '12px',
                    color: '#a7f3d0',
                    lineHeight: 1.45,
                  }}
                >
                  <strong>Pricing &amp; Engagement:</strong> {room.outreachKit.pricingSummary}
                </div>
              )}
            </div>
          </div>

          {/* Approved FAQs */}
          {room.outreachKit.faqRules.length > 0 && (
            <div style={panelStyle}>
              <div style={{ fontSize: '13.5px', fontWeight: 800, color: '#ffffff', marginBottom: '10px' }}>
                Common Questions Answered
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {room.outreachKit.faqRules.map((faq) => (
                  <div
                    key={faq.id}
                    style={{
                      padding: '10px 12px',
                      borderRadius: '10px',
                      background: 'rgba(2, 6, 23, 0.72)',
                      border: '1px solid rgba(148, 163, 184, 0.14)',
                    }}
                  >
                    <div style={{ fontSize: '12px', fontWeight: 700, color: '#7dd3fc' }}>
                      {faq.question}
                    </div>
                    <div style={{ fontSize: '12px', color: '#cbd5e1', marginTop: '4px', lineHeight: 1.45 }}>
                      {faq.approvedAnswer}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Request Proposal / Book Follow-Up */}
          <form onSubmit={handleBookCallback} style={panelStyle}>
            <div style={{ fontSize: '14px', fontWeight: 800, color: '#ffffff', marginBottom: '4px' }}>
              Request a Proposal or Book Human Follow-Up
            </div>
            <div style={{ fontSize: '12px', color: '#94a3b8', marginBottom: '12px' }}>
              Leave your details and {room.ownerName} will send a tailored proposal or calendar invite directly.
            </div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
                gap: '10px',
                marginBottom: '10px',
              }}
            >
              <input
                value={bookName}
                onChange={(e) => setBookName(e.target.value)}
                placeholder="Your Name *"
                style={inputStyle}
                required
              />
              <input
                type="email"
                value={bookEmail}
                onChange={(e) => setBookEmail(e.target.value)}
                placeholder="Work Email *"
                style={inputStyle}
                required
              />
              <input
                value={bookCompany}
                onChange={(e) => setBookCompany(e.target.value)}
                placeholder="Company Name"
                style={inputStyle}
              />
              <input
                value={bookPhone}
                onChange={(e) => setBookPhone(e.target.value)}
                placeholder="Phone / WhatsApp"
                style={inputStyle}
              />
            </div>
            <textarea
              rows={2}
              value={bookNotes}
              onChange={(e) => setBookNotes(e.target.value)}
              placeholder="What would you like help with or when is a good time to connect?"
              style={{ ...inputStyle, marginBottom: '10px', resize: 'vertical' }}
            />
            {bookingError && (
              <div style={{ fontSize: '12px', color: '#fca5a5', marginBottom: '8px' }}>
                {bookingError}
              </div>
            )}
            {bookingSuccess && (
              <div
                style={{
                  fontSize: '12px',
                  color: '#6ee7b7',
                  background: 'rgba(16, 185, 129, 0.14)',
                  border: '1px solid rgba(16, 185, 129, 0.35)',
                  padding: '8px 11px',
                  borderRadius: '8px',
                  marginBottom: '8px',
                }}
              >
                {bookingSuccess}
              </div>
            )}
            <button
              type="submit"
              disabled={bookingBusy}
              style={{
                width: '100%',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '8px',
                padding: '10px 14px',
                borderRadius: '10px',
                border: 'none',
                background: 'linear-gradient(135deg, #10b981, #0ea5e9)',
                color: '#fff',
                fontWeight: 800,
                fontSize: '13px',
                cursor: 'pointer',
              }}
            >
              <CheckCircle2 size={16} />
              <span>{bookingBusy ? 'Submitting...' : 'Confirm Proposal & Follow-Up Request'}</span>
            </button>
          </form>
        </div>

        {/* RIGHT COLUMN: Representative AI Twin (Live Video Call + Interactive Chat) */}
        <div
          style={{
            ...panelStyle,
            padding: 0,
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
            height: isMobile ? '620px' : 'calc(100vh - 108px)',
            position: isMobile ? 'static' : 'sticky',
            top: '20px',
            borderColor: 'rgba(99, 102, 241, 0.38)',
          }}
        >
          {/* Twin Profile Bar */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '14px 16px',
              background: 'rgba(30, 41, 59, 0.72)',
              borderBottom: '1px solid rgba(148, 163, 184, 0.14)',
              gap: '10px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '11px' }}>
              {room.representativeFaceThumbnailUrl ? (
                <img
                  src={room.representativeFaceThumbnailUrl}
                  alt={room.representativeFaceName}
                  style={{
                    width: '44px',
                    height: '44px',
                    borderRadius: '50%',
                    objectFit: 'cover',
                    border: '2px solid #10b981',
                  }}
                />
              ) : (
                <div
                  style={{
                    width: '44px',
                    height: '44px',
                    borderRadius: '50%',
                    background: 'linear-gradient(135deg, #6366f1, #10b981)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontWeight: 800,
                    fontSize: '16px',
                    color: '#fff',
                  }}
                >
                  {(room.representativeFaceName || 'A')[0]}
                </div>
              )}
              <div>
                <div style={{ fontSize: '14px', fontWeight: 800, color: '#fff' }}>
                  {room.representativeFaceName} · AI Twin
                </div>
                <div style={{ fontSize: '11.5px', color: '#6ee7b7', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <span
                    style={{
                      width: '7px',
                      height: '7px',
                      borderRadius: '50%',
                      background: '#10b981',
                      display: 'inline-block',
                    }}
                  />
                  Online Now · Explains &amp; pitches {room.companyName}
                </div>
              </div>
            </div>

            {twinMode === 'chat' && (
              <button
                type="button"
                onClick={() => setAutoSpeak((v) => !v)}
                title={autoSpeak ? 'Mute AI voice output' : 'Speak AI answers aloud'}
                style={{
                  background: autoSpeak ? 'rgba(16,185,129,0.2)' : 'rgba(255,255,255,0.06)',
                  border: '1px solid rgba(148,163,184,0.25)',
                  borderRadius: '8px',
                  padding: '6px 9px',
                  color: autoSpeak ? '#6ee7b7' : '#cbd5e1',
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                }}
              >
                {autoSpeak ? <Volume2 size={16} /> : <VolumeX size={16} />}
              </button>
            )}
          </div>

          {/* Mode Tabs when Live Video Twin is enabled */}
          {room.representativeTwinEnabled && (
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
                onClick={() => setTwinMode('video')}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '6px',
                  padding: '8px 10px',
                  borderRadius: '9px',
                  fontSize: '12px',
                  fontWeight: 700,
                  cursor: 'pointer',
                  border:
                    twinMode === 'video'
                      ? '1px solid rgba(99,102,241,0.55)'
                      : '1px solid rgba(255,255,255,0.08)',
                  background:
                    twinMode === 'video' ? 'rgba(99,102,241,0.24)' : 'rgba(255,255,255,0.03)',
                  color: twinMode === 'video' ? '#c7d2fe' : '#94a3b8',
                }}
              >
                <Video size={14} /> Live Video Call
              </button>
              <button
                type="button"
                onClick={() => setTwinMode('chat')}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '6px',
                  padding: '8px 10px',
                  borderRadius: '9px',
                  fontSize: '12px',
                  fontWeight: 700,
                  cursor: 'pointer',
                  border:
                    twinMode === 'chat'
                      ? '1px solid rgba(16,185,129,0.5)'
                      : '1px solid rgba(255,255,255,0.08)',
                  background:
                    twinMode === 'chat' ? 'rgba(16,185,129,0.2)' : 'rgba(255,255,255,0.03)',
                  color: twinMode === 'chat' ? '#6ee7b7' : '#94a3b8',
                }}
              >
                <MessageSquare size={14} /> Chat &amp; Voice Q&amp;A
              </button>
            </div>
          )}

          {/* LIVE VIDEO VIEW */}
          {room.representativeTwinEnabled && twinMode === 'video' ? (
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
              <div
                style={{
                  position: 'relative',
                  flex: 1,
                  minHeight: 0,
                  borderRadius: '14px',
                  overflow: 'hidden',
                  background: 'radial-gradient(circle at top, #1e1b4b, #020617)',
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
                      background: '#020617',
                      zIndex: 5,
                    }}
                  >
                    <video
                      ref={localVideoRef}
                      autoPlay
                      playsInline
                      muted
                      style={{ width: '100%', height: '100%', objectFit: 'cover', transform: 'scaleX(-1)' }}
                    />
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
                      background: 'rgba(2, 6, 23, 0.75)',
                      border: '1px solid rgba(16,185,129,0.45)',
                      color: '#6ee7b7',
                      fontSize: '11px',
                      fontWeight: 700,
                    }}
                  >
                    LIVE · {Math.floor(Math.max(0, videoMaxDurationSec - videoElapsedSec) / 60)}:
                    {String(Math.max(0, videoMaxDurationSec - videoElapsedSec) % 60).padStart(2, '0')} left
                  </div>
                )}

                {videoCallState !== 'live' && (
                  <div style={{ textAlign: 'center', padding: '20px', maxWidth: '320px' }}>
                    {room.representativeFaceThumbnailUrl ? (
                      <img
                        src={room.representativeFaceThumbnailUrl}
                        alt={room.representativeFaceName}
                        style={{
                          width: '84px',
                          height: '84px',
                          borderRadius: '50%',
                          objectFit: 'cover',
                          margin: '0 auto 12px',
                          border: '2px solid rgba(99, 102, 241, 0.7)',
                        }}
                      />
                    ) : null}
                    <div style={{ fontSize: '14.5px', fontWeight: 800, color: '#fff', marginBottom: '6px' }}>
                      {videoCallState === 'connecting'
                        ? `Connecting ${room.representativeFaceName}...`
                        : `Meet ${room.representativeFaceName} Live`}
                    </div>
                    <p style={{ fontSize: '12px', color: '#94a3b8', lineHeight: 1.5, margin: '0 0 12px' }}>
                      {videoCallState === 'connecting'
                        ? `Preparing live AI sales walkthrough for ${room.companyName}...`
                        : `Click below to start a face-to-face session where ${room.representativeFaceName}'s AI Twin explains how ${room.companyName} helps and answers your questions.`}
                    </p>
                    <input
                      value={visitorName}
                      onChange={(e) => setVisitorName(e.target.value)}
                      placeholder="Your name (optional)"
                      style={{ ...inputStyle, textAlign: 'center', marginBottom: '8px' }}
                    />
                    {videoEndNotice && (
                      <div
                        style={{
                          marginTop: '8px',
                          padding: '8px 10px',
                          borderRadius: '8px',
                          background: 'rgba(16,185,129,0.14)',
                          border: '1px solid rgba(16,185,129,0.35)',
                          color: '#6ee7b7',
                          fontSize: '11.5px',
                        }}
                      >
                        {videoEndNotice}
                      </div>
                    )}
                    {videoError && (
                      <div
                        style={{
                          marginTop: '8px',
                          padding: '8px 10px',
                          borderRadius: '8px',
                          background: 'rgba(239,68,68,0.14)',
                          border: '1px solid rgba(239,68,68,0.35)',
                          color: '#fca5a5',
                          fontSize: '11.5px',
                        }}
                      >
                        {videoError}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {videoCallState !== 'live' ? (
                <button
                  type="button"
                  disabled={videoCallState === 'connecting'}
                  onClick={() => void startLiveVideoTwin()}
                  style={{
                    width: '100%',
                    padding: '12px 14px',
                    borderRadius: '10px',
                    background: 'linear-gradient(135deg, #6366f1, #10b981)',
                    color: '#fff',
                    border: 'none',
                    fontSize: '13px',
                    fontWeight: 800,
                    cursor: videoCallState === 'connecting' ? 'wait' : 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '8px',
                  }}
                >
                  <Video size={16} />
                  {videoCallState === 'connecting'
                    ? 'Launching AI Representative...'
                    : `Start Live Video Call with ${room.representativeFaceName}`}
                </button>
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
                    {videoMicMuted ? <MicOff size={15} /> : <Mic size={15} />}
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
                    {videoCamOn ? <Video size={15} /> : <VideoOff size={15} />}
                    {videoCamOn ? 'Cam On' : 'Cam Off'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void endLiveVideoTwin()}
                    style={{
                      padding: '10px 14px',
                      borderRadius: '10px',
                      background: 'rgba(239,68,68,0.85)',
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
                    <PhoneOff size={15} /> End Call
                  </button>
                </div>
              )}
            </div>
          ) : (
            /* CHAT & VOICE Q&A VIEW */
            <div
              style={{
                flex: 1,
                minHeight: 0,
                display: 'flex',
                flexDirection: 'column',
              }}
            >
              <div
                style={{
                  flex: 1,
                  minHeight: 0,
                  overflowY: 'auto',
                  padding: '14px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '10px',
                }}
              >
                {messages.map((m) => (
                  <div
                    key={m.id}
                    style={{
                      alignSelf: m.role === 'user' ? 'flex-end' : 'flex-start',
                      maxWidth: '88%',
                      padding: '10px 13px',
                      borderRadius: '12px',
                      background:
                        m.role === 'user'
                          ? 'linear-gradient(135deg, #2563eb, #0ea5e9)'
                          : 'rgba(30, 41, 59, 0.85)',
                      border:
                        m.role === 'user'
                          ? 'none'
                          : '1px solid rgba(148, 163, 184, 0.18)',
                      color: '#f8fafc',
                      fontSize: '12.8px',
                      lineHeight: 1.5,
                      whiteSpace: 'pre-wrap',
                    }}
                  >
                    {m.content}
                  </div>
                ))}
                {asking && (
                  <div style={{ fontSize: '12px', color: '#94a3b8' }}>
                    {room.representativeFaceName} is typing...
                  </div>
                )}
                <div ref={chatEndRef} />
              </div>

              {/* Starter Question Chips */}
              {suggestions.length > 0 && (
                <div
                  style={{
                    padding: '0 14px 8px',
                    display: 'flex',
                    gap: '6px',
                    flexWrap: 'wrap',
                  }}
                >
                  {suggestions.map((s, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => void handleSendQuestion(s)}
                      style={{
                        padding: '5px 10px',
                        borderRadius: '999px',
                        background: 'rgba(30, 41, 59, 0.8)',
                        border: '1px solid rgba(148, 163, 184, 0.22)',
                        color: '#cbd5e1',
                        fontSize: '11px',
                        cursor: 'pointer',
                      }}
                    >
                      {s}
                    </button>
                  ))}
                </div>
              )}

              {/* Chat Input Bar */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleSendQuestion();
                }}
                style={{
                  display: 'flex',
                  gap: '8px',
                  padding: '12px 14px',
                  borderTop: '1px solid rgba(148, 163, 184, 0.14)',
                  background: 'rgba(2, 6, 23, 0.72)',
                }}
              >
                <button
                  type="button"
                  onClick={toggleVoiceInput}
                  title="Speak your question"
                  style={{
                    padding: '9px 11px',
                    borderRadius: '9px',
                    background: listening ? 'rgba(239,68,68,0.22)' : 'rgba(30,41,59,0.85)',
                    border: '1px solid rgba(148,163,184,0.25)',
                    color: listening ? '#fca5a5' : '#cbd5e1',
                    cursor: 'pointer',
                  }}
                >
                  <Mic size={16} />
                </button>
                <input
                  value={questionInput}
                  onChange={(e) => setQuestionInput(e.target.value)}
                  placeholder={`Ask ${room.representativeFaceName} about ${room.companyName}...`}
                  style={{ ...inputStyle, flex: 1 }}
                />
                <button
                  type="submit"
                  disabled={asking || !questionInput.trim()}
                  style={{
                    padding: '9px 14px',
                    borderRadius: '9px',
                    border: 'none',
                    background: 'linear-gradient(135deg, #10b981, #0ea5e9)',
                    color: '#fff',
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                  }}
                >
                  <Send size={15} />
                </button>
              </form>
            </div>
          )}
        </div>
      </main>
    </div>
  );
};
