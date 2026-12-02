import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Award,
  CheckCircle2,
  ExternalLink,
  FileText,
  Flame,
  Lock,
  Mic,
  MicOff,
  Play,
  Send,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Volume2,
  VolumeX,
  X,
  Zap,
} from 'lucide-react';

import { loadOrSeedFirestoreAgents } from '../firebase';

const API_BASE =
  (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_BASE_URL || '';

interface InvestmentCommitteeSimulatorProps {
  open?: boolean;
  userUid: string;
  initialPitchRoomId?: string;
  onNavigate?: (to: string) => void;
  onUpdateDocumentsWithKnowledge?: (prompt: string, companyName?: string) => void;
  startupContext?: {
    companyName?: string;
    industry?: string;
    fundingStage?: string;
    targetRaise?: string;
    targetRegion?: string;
    traction?: string;
    summary?: string;
  };
  onClose: () => void;
}

const PARTNERS = [
  { id: 'marcus', name: 'Marcus Vance', role: 'Unit-Economics Hawk', color: '#f97316' },
  { id: 'priya', name: 'Dr. Priya Nair', role: 'Deep-Tech & Moat Skeptic', color: '#a855f7' },
  { id: 'david', name: 'David Okafor', role: 'GTM & Distribution Operator', color: '#38bdf8' },
];

export const InvestmentCommitteeSimulator: React.FC<InvestmentCommitteeSimulatorProps> = ({
  open = true,
  userUid,
  initialPitchRoomId,
  onNavigate,
  onUpdateDocumentsWithKnowledge,
  startupContext,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<'ic' | 'shield' | 'telemetry'>('ic');
  const [rooms, setRooms] = useState<any[]>([]);
  const [selectedRoom, setSelectedRoom] = useState<any | null>(null);
  const [loadingRooms, setLoadingRooms] = useState(true);

  // IC Grill State
  const [grillHistory, setGrillHistory] = useState<
    Array<{ role: 'partner' | 'founder'; partnerName?: string; partnerRole?: string; content: string; weaknessFlag?: string }>
  >([]);
  const [partnerIdx, setPartnerIdx] = useState(0);
  const [founderReply, setFounderReply] = useState('');
  const [grilling, setGrilling] = useState(false);
  const [evaluating, setEvaluating] = useState(false);
  const [hardening, setHardening] = useState(false);
  const [hardenedNotice, setHardenedNotice] = useState('');
  const [voiceSpeak, setVoiceSpeak] = useState(false);
  const [micOn, setMicOn] = useState(false);
  const grillEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (grillHistory.length > 0) {
      grillEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [grillHistory.length, grilling]);

  // Conflict Shield State
  const [shieldItems, setShieldItems] = useState<any[]>([]);
  const [shieldSummary, setShieldSummary] = useState<any>(null);
  const [loadingShield, setLoadingShield] = useState(false);
  const [expandedVc, setExpandedVc] = useState<string | null>(null);

  // Owner-Only Tavus Video Founder Twin Settings & Live Dynamic Pricing (Firestore/Backend)
  const [tavusHourlyRateUsd, setTavusHourlyRateUsd] = useState<number | null>(null);
  const [tavusFaces, setTavusFaces] = useState<
    Array<{
      faceId: string;
      faceName: string;
      thumbnailImageUrl?: string;
      thumbnailVideoUrl?: string;
      defaultVoiceId?: string | null;
      isCustom?: boolean;
      modelName?: string;
    }>
  >([]);
  const [tavusVoices, setTavusVoices] = useState<
    Array<{
      voiceId: string;
      voiceName: string;
      sourceAudioUrl?: string;
      description?: string;
      isCustom?: boolean;
    }>
  >([]);
  const [loadingFaces, setLoadingFaces] = useState(false);
  const [ownerVideoEnabled, setOwnerVideoEnabled] = useState<boolean>(false);
  const [ownerReplicaId, setOwnerReplicaId] = useState<string>('');
  const [ownerVoiceId, setOwnerVoiceId] = useState<string>('');
  const [ownerMaxMinutes, setOwnerMaxMinutes] = useState<number>(5);
  const [savingAvatar, setSavingAvatar] = useState(false);
  const [avatarSaveMsg, setAvatarSaveMsg] = useState('');
  const [previewVideo, setPreviewVideo] = useState<{ faceId: string; name: string; url: string } | null>(null);
  const [playingVoiceAudio, setPlayingVoiceAudio] = useState<HTMLAudioElement | null>(null);

  const buildTwinPreviewIntro = (name: string) =>
    `Hello, I am ${name}. I can be your AI CEO to represent ${selectedRoom?.companyName || 'your project'} to investors. You can tell me more about your project and I will do the talking.`;

  useEffect(() => {
    return () => {
      if (playingVoiceAudio) {
        playingVoiceAudio.pause();
      }
    };
  }, [playingVoiceAudio]);

  useEffect(() => {
    if (!open) return;
    loadOrSeedFirestoreAgents()
      .then((agents) => {
        const meeting = agents.find((a) => a.agentType === 'MEETING_AGENT');
        if (meeting && typeof meeting.costPerSubmissionCents === 'number') {
          setTavusHourlyRateUsd(meeting.costPerSubmissionCents / 100);
          return;
        }
        return fetch(`${API_BASE}/api/v1/pricing`)
          .then((r) => r.json())
          .then((json) => {
            if (json?.ok && typeof json.data?.tavusHourlyRateUsd === 'number') {
              setTavusHourlyRateUsd(json.data.tavusHourlyRateUsd);
            }
          });
      })
      .catch(() => undefined);

    setLoadingFaces(true);
    Promise.all([
      fetch(`${API_BASE}/api/v1/hire-agent/faces?userUid=${encodeURIComponent(userUid)}`).then((r) => r.json()).catch(() => null),
      fetch(`${API_BASE}/api/v1/hire-agent/voices?userUid=${encodeURIComponent(userUid)}`).then((r) => r.json()).catch(() => null),
    ])
      .then(([facesJson, voicesJson]) => {
        const customFaces = Array.isArray(facesJson?.data?.customAvatars)
          ? facesJson.data.customAvatars
              .filter((a: any) => a.faceId && a.status !== 'failed')
              .map((a: any) => ({
                faceId: String(a.faceId),
                faceName: String(a.faceName || 'My Trained Avatar'),
                thumbnailImageUrl: String(a.thumbnailImageUrl || ''),
                thumbnailVideoUrl: String(a.thumbnailVideoUrl || ''),
                defaultVoiceId: a.defaultVoiceId || null,
                isCustom: true,
                modelName: 'Custom Trained',
              }))
          : [];
        const stockFaces = Array.isArray(facesJson?.data?.stockFaces)
          ? facesJson.data.stockFaces.map((f: any) => ({
              faceId: String(f.faceId),
              faceName: String(f.faceName || 'AI Twin'),
              thumbnailImageUrl: String(f.thumbnailImageUrl || ''),
              thumbnailVideoUrl: String(f.thumbnailVideoUrl || ''),
              defaultVoiceId: f.defaultVoiceId || null,
              isCustom: false,
              modelName: String(f.modelName || 'phoenix-4.5'),
            }))
          : [];
        const mergedFaces = [...customFaces, ...stockFaces];
        setTavusFaces(mergedFaces);
        if (!selectedRoom?.tavusReplicaId && !ownerReplicaId && mergedFaces.length > 0) {
          setOwnerReplicaId(mergedFaces[0].faceId);
        }

        const clonedVoices = Array.isArray(voicesJson?.data?.clonedVoices)
          ? voicesJson.data.clonedVoices.map((v: any) => ({
              voiceId: String(v.voiceId || v.id),
              voiceName: `${v.voiceName || v.name || 'Cloned Voice'} (Your Cloned Voice)`,
              sourceAudioUrl: String(v.sourceAudioUrl || ''),
              description: String(v.description || ''),
              isCustom: true,
            }))
          : [];
        const stockVoices = Array.isArray(voicesJson?.data?.stockVoices)
          ? voicesJson.data.stockVoices.map((v: any) => ({
              voiceId: String(v.voiceId || v.id),
              voiceName: String(v.voiceName || v.name || 'Voice'),
              sourceAudioUrl: String(v.previewAudioUrl || v.sourceAudioUrl || ''),
              description: String(v.description || ''),
              isCustom: false,
            }))
          : [];
        setTavusVoices([...clonedVoices, ...stockVoices]);
      })
      .finally(() => setLoadingFaces(false));
  }, [open, userUid]);

  useEffect(() => {
    if (selectedRoom) {
      setOwnerVideoEnabled(Boolean(selectedRoom.tavusVideoEnabled));
      setOwnerReplicaId(selectedRoom.tavusReplicaId || '');
      setOwnerVoiceId(selectedRoom.tavusVoiceId || '');
      setOwnerMaxMinutes(Number(selectedRoom.tavusMaxMinutesPerCall) || 5);
      setAvatarSaveMsg('');
    }
  }, [selectedRoom?.id]);

  const persistOwnerVideoTwin = async (
    nextEnabled: boolean,
    nextReplicaId: string,
    nextVoiceId: string,
    nextMaxMinutes: number = ownerMaxMinutes,
  ) => {
    if (!selectedRoom) return;
    setSavingAvatar(true);
    setAvatarSaveMsg('');
    try {
      const clampedMins = Math.max(1, Math.min(30, Math.round(nextMaxMinutes || 5)));
      const chosenFace = tavusFaces.find((f) => f.faceId === nextReplicaId);
      const chosenVoice = tavusVoices.find((v) => v.voiceId === nextVoiceId);
      const res = await fetch(`${API_BASE}/api/v1/pitch-rooms/${encodeURIComponent(selectedRoom.id)}/avatar`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userUid,
          tavusVideoEnabled: nextEnabled,
          replicaId: nextReplicaId || undefined,
          replicaName: chosenFace?.faceName || nextReplicaId || undefined,
          voiceId: nextVoiceId,
          voiceName: chosenVoice?.voiceName || nextVoiceId || undefined,
          maxMinutesPerCall: clampedMins,
        }),
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.ok) {
        const patch = {
          tavusVideoEnabled: nextEnabled,
          tavusReplicaId: nextReplicaId,
          tavusReplicaName: chosenFace?.faceName || nextReplicaId,
          tavusVoiceId: nextVoiceId,
          tavusVoiceName: chosenVoice?.voiceName || nextVoiceId,
          tavusMaxMinutesPerCall: clampedMins,
        };
        setSelectedRoom((prev: any) => (prev ? { ...prev, ...patch } : prev));
        setRooms((prev) => prev.map((r) => (r.id === selectedRoom.id ? { ...r, ...patch } : r)));
        setAvatarSaveMsg(
          nextEnabled
            ? `Saved! Live Video Twin active (${clampedMins} min max/call • ${chosenFace?.faceName || 'your chosen face'}).`
            : `Saved! Selection stored (${clampedMins} min cap — Live Video Twin currently OFF).`,
        );
      } else {
        setAvatarSaveMsg('Could not save settings. Please try again.');
      }
    } finally {
      setSavingAvatar(false);
    }
  };

  const handleSaveOwnerVideoTwin = () =>
    persistOwnerVideoTwin(ownerVideoEnabled, ownerReplicaId, ownerVoiceId, ownerMaxMinutes);

  const handlePlayVoicePreview = (audioUrl: string) => {
    if (!audioUrl) return;
    if (playingVoiceAudio) {
      playingVoiceAudio.pause();
      setPlayingVoiceAudio(null);
    }
    const audio = new Audio(audioUrl);
    audio.onended = () => setPlayingVoiceAudio(null);
    setPlayingVoiceAudio(audio);
    void audio.play().catch(() => setPlayingVoiceAudio(null));
  };

  const loadRooms = async () => {
    setLoadingRooms(true);
    try {
      const normalizedUid = (userUid || '').trim();
      if (!normalizedUid || normalizedUid === 'guest-user' || normalizedUid === 'guest-founder') {
        setRooms([]);
        setSelectedRoom(null);
        return;
      }

      // Strictly fetch ONLY projects belonging to the signed-in account (never merge other users' public projects)
      const mineRes = await fetch(
        `${API_BASE}/api/v1/pitch-rooms/mine?userUid=${encodeURIComponent(normalizedUid)}`,
      );
      const mineJson = await mineRes.json().catch(() => null);
      const mineList = Array.isArray(mineJson?.data) ? mineJson.data : [];
      const seen = new Set<string>();
      const list = mineList.filter((r: any) => {
        if (!r?.id || seen.has(r.id)) return false;
        if (r.userUid && r.userUid !== normalizedUid) return false;
        seen.add(r.id);
        return true;
      });
      setRooms(list);
      if (list.length === 0) {
        setSelectedRoom(null);
        return;
      }
      if (initialPitchRoomId) {
        const target = list.find((r: any) => r.id === initialPitchRoomId || r.slug === initialPitchRoomId);
        if (target) {
          setSelectedRoom(target);
          return;
        }
      }
      if (!selectedRoom || !list.some((r: any) => r.id === selectedRoom.id)) {
        setSelectedRoom(list[0]);
      } else {
        const refreshed = list.find((r: any) => r.id === selectedRoom.id);
        if (refreshed) setSelectedRoom(refreshed);
      }
    } finally {
      setLoadingRooms(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    void loadRooms();
  }, [userUid, initialPitchRoomId, open]);

  const speak = (text: string) => {
    if (!voiceSpeak || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.rate = 1.03;
      window.speechSynthesis.speak(u);
    } catch {}
  };

  const runGrillTurn = async (founderText?: string) => {
    if (!selectedRoom || grilling) return;
    const nextHist = founderText
      ? [...grillHistory, { role: 'founder' as const, content: founderText }]
      : grillHistory;
    if (founderText) {
      setGrillHistory(nextHist);
      setFounderReply('');
    }
    setGrilling(true);
    try {
      const res = await fetch(`${API_BASE}/api/v1/pitch-rooms/${encodeURIComponent(selectedRoom.id)}/ic/grill`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userUid,
          founderResponse: founderText,
          partnerIndex: partnerIdx,
          history: nextHist.map((h) => ({
            role: h.role,
            partnerName: h.partnerName,
            content: h.content,
          })),
        }),
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.ok && json.data) {
        const turn = json.data;
        setGrillHistory((prev) => [
          ...prev,
          {
            role: 'partner',
            partnerName: turn.partner?.name || 'VC Partner',
            partnerRole: turn.partner?.role || '',
            content: turn.question,
            weaknessFlag: turn.weaknessFlag,
          },
        ]);
        setPartnerIdx(turn.nextPartnerIndex ?? (partnerIdx + 1) % 3);
        speak(turn.question);
      }
    } finally {
      setGrilling(false);
    }
  };

  const runFullAudit = async () => {
    if (!selectedRoom || evaluating) return;
    setEvaluating(true);
    try {
      const res = await fetch(`${API_BASE}/api/v1/pitch-rooms/${encodeURIComponent(selectedRoom.id)}/ic/evaluate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userUid,
          grillTranscript: grillHistory.map((h) => ({
            role: h.role,
            partnerName: h.partnerName,
            content: h.content,
          })),
        }),
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.ok && json.data) {
        setSelectedRoom((prev: any) => (prev ? { ...prev, icEvaluation: json.data } : prev));
      }
    } finally {
      setEvaluating(false);
    }
  };

  const runAutoHarden = async () => {
    if (!selectedRoom || hardening) return;
    setHardening(true);
    setHardenedNotice('');
    try {
      const defenses = grillHistory
        .filter((h) => h.role === 'founder')
        .map((h) => h.content)
        .join('\n');
      const res = await fetch(`${API_BASE}/api/v1/pitch-rooms/${encodeURIComponent(selectedRoom.id)}/ic/harden`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userUid, founderDefenses: defenses || undefined }),
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.ok && json.data) {
        setSelectedRoom(json.data.room);
        setHardenedNotice(
          `Pitch Room hardened! New IC Fundability Score: ${json.data.newScore}/100. Added an IC-Hardened Diligence Slide & upgraded your Founder Twin AI answers.`,
        );
      }
    } finally {
      setHardening(false);
    }
  };

  const handleUpdateDocumentsWithNewKnowledge = () => {
    if (!selectedRoom) return;
    const companyName = selectedRoom.companyName || startupContext?.companyName || 'My Startup';
    const industry = selectedRoom.industry || startupContext?.industry || 'Technology & AI';
    const fundingStage = selectedRoom.fundingStage || startupContext?.fundingStage || 'Pre-Seed / Seed';
    const targetRaise = selectedRoom.targetRaise || startupContext?.targetRaise || '$250,000';
    const targetRegion = selectedRoom.location || startupContext?.targetRegion || 'Global';
    const websiteUrl = selectedRoom.websiteUrl || '';

    // Pair every founder defense with the partner question & flagged deck gap it answered
    const qaLines: string[] = [];
    for (let i = 0; i < grillHistory.length; i++) {
      const item = grillHistory[i];
      if (item.role === 'founder') {
        const prevPartner = i > 0 && grillHistory[i - 1].role === 'partner' ? grillHistory[i - 1] : null;
        if (prevPartner) {
          qaLines.push(
            `- **Investor Question (${prevPartner.partnerName || 'Partner'}):** ${prevPartner.content}` +
              (prevPartner.weaknessFlag ? `\n  - *Flagged Deck Gap:* ${prevPartner.weaknessFlag}` : '') +
              `\n  - **Verified Founder Answer / New Knowledge:** ${item.content}`,
          );
        } else {
          qaLines.push(`- **Verified Founder Clarification / New Knowledge:** ${item.content}`);
        }
      }
    }

    const flaggedGaps = Array.from(
      new Set([
        ...grillHistory.filter((h) => h.weaknessFlag).map((h) => h.weaknessFlag as string),
        ...((selectedRoom.icEvaluation?.dealKillers || []) as string[]),
      ]),
    ).slice(0, 8);

    const kbText = String(selectedRoom.privateKnowledgeBase || '');
    const hardenedIdx = kbText.indexOf('[IC-HARDENED DILIGENCE DEFENSES]');
    const hardenedNotes = hardenedIdx >= 0 ? kbText.slice(hardenedIdx).trim().slice(0, 2500) : '';

    const promptSections: string[] = [
      `[UPDATE_INVESTOR_DOCUMENTS]`,
      `Please edit and regenerate my Pitch Deck PDF, Business Plan PDF, and Interactive Pitch Room for **${companyName}** (Industry: ${industry}, Funding Stage: ${fundingStage}, Target Raise: ${targetRaise}, Target Region: ${targetRegion}${websiteUrl ? `, Website: ${websiteUrl}` : ''}) using all of the new verified founder knowledge and Investor Challenge takeaways below.`,
    ];

    if (qaLines.length > 0) {
      promptSections.push(`## Verified Founder Answers & New Knowledge from Investor Challenge\n${qaLines.join('\n')}`);
    }

    if (flaggedGaps.length > 0) {
      promptSections.push(
        `## Investor Deal-Killers & Deck Gaps to Patch\n${flaggedGaps.map((g) => `- ${g}`).join('\n')}`,
      );
    }

    if (hardenedNotes) {
      promptSections.push(`## Previously Hardened Diligence Notes\n${hardenedNotes}`);
    }

    promptSections.push(
      `## Document Edit Instructions\n- Weave all verified founder clarifications (business model, monetization mechanics, GTM flywheel, enterprise conversion path, defensibility/moat, and verified traction) directly into both the 12-Slide Pitch Deck PDF and the Comprehensive Business Plan PDF.\n- Stay strictly truthful to the founder's real numbers and mechanisms — never fabricate metrics.\n- Save the updated PDFs to my Supporting Documents vault and sync my Interactive Pitch Room & AI Founder Twin.`,
    );

    const prompt = promptSections.join('\n\n');

    if (onUpdateDocumentsWithKnowledge) {
      onClose();
      onUpdateDocumentsWithKnowledge(prompt, companyName);
      return;
    }

    try {
      sessionStorage.setItem(
        'nexora_update_investor_docs_payload',
        JSON.stringify({ prompt, companyName, createdAt: Date.now() }),
      );
    } catch {
      // ignore storage errors
    }
    onClose();
    if (onNavigate) {
      onNavigate('/app');
    } else if (typeof window !== 'undefined') {
      window.location.href = '/app';
    }
  };

  const runConflictShield = async () => {
    setLoadingShield(true);
    try {
      const res = await fetch(`${API_BASE}/api/v1/investor/conflict-check`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyName: selectedRoom?.companyName || startupContext?.companyName || 'Nexora AI',
          industry: selectedRoom?.industry || startupContext?.industry || 'AI & SaaS',
          fundingStage: selectedRoom?.fundingStage || startupContext?.fundingStage || 'Seed',
          targetRaise: selectedRoom?.targetRaise || startupContext?.targetRaise || '$500,000',
          targetRegion: selectedRoom?.location || startupContext?.targetRegion || 'South Africa / Global',
          traction: startupContext?.traction,
          summary: selectedRoom?.tagline || startupContext?.summary,
          limit: 8,
        }),
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.ok) {
        setShieldItems(json.data || []);
        setShieldSummary(json.summary || null);
      }
    } finally {
      setLoadingShield(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'shield' && shieldItems.length === 0 && !loadingShield) {
      void runConflictShield();
    }
  }, [activeTab]);

  const handleRevokeToken = async (token: string) => {
    if (!selectedRoom) return;
    await fetch(`${API_BASE}/api/v1/pitch-rooms/${encodeURIComponent(selectedRoom.id)}/revoke-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userUid, token }),
    });
    await loadRooms();
  };

  const toggleMic = () => {
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) return;
    const rec = new SR();
    rec.lang = 'en-US';
    rec.onresult = (evt: any) => {
      const txt = evt.results?.[0]?.[0]?.transcript || '';
      setMicOn(false);
      if (txt.trim()) {
        setVoiceSpeak(true);
        void runGrillTurn(txt.trim());
      }
    };
    rec.onerror = () => setMicOn(false);
    rec.onend = () => setMicOn(false);
    setMicOn(true);
    rec.start();
  };

  // Aggregate per-slide dwell heatmap for Telemetry Tab
  const slideHeatmap = (selectedRoom?.slides || []).map((s: any, idx: number) => {
    const hits = (selectedRoom?.telemetry || []).filter((t: any) => t.slideIndex === idx);
    const totalSec = hits.reduce((acc: number, h: any) => acc + (h.secondsSpent || 0), 0);
    return { idx, title: s.title, views: hits.length, totalSec };
  });
  const maxHeatSec = Math.max(1, ...slideHeatmap.map((h: any) => h.totalSec));

  if (!open) return null;

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 70,
        background: 'rgba(2, 6, 23, 0.82)',
        backdropFilter: 'blur(8px)',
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
          maxWidth: '980px',
          height: activeTab === 'ic' ? 'min(88vh, 780px)' : undefined,
          maxHeight: '90vh',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          borderRadius: '20px',
          background: '#0b1220',
          border: '1px solid rgba(16, 185, 129, 0.35)',
          boxShadow: '0 24px 70px rgba(0,0,0,0.65)',
          color: '#f1f5f9',
        }}
      >
        {/* Modal Header */}
        <div
          style={{
            padding: '18px 22px',
            borderBottom: '1px solid rgba(255,255,255,0.08)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
            flexWrap: 'wrap',
            background: 'linear-gradient(135deg, rgba(16,185,129,0.12), rgba(99,102,241,0.14))',
          }}
        >
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Flame className="w-5 h-5 text-amber-400" />
              <h2 style={{ fontSize: '17px', fontWeight: 800, margin: 0 }}>
                Investor Readiness &amp; Pitch Studio
              </h2>
            </div>
            <p style={{ fontSize: '12px', color: '#94a3b8', margin: '3px 0 0' }}>
              Mock Investor Panel • Investor Conflict Shield • Pitch Room Analytics &amp; Access
            </p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            {selectedRoom && (
              <a
                href={`/pitch-room/${selectedRoom.slug}`}
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                  padding: '7px 12px',
                  borderRadius: '9px',
                  background: '#10b981',
                  color: '#022c22',
                  fontSize: '12px',
                  fontWeight: 800,
                  textDecoration: 'none',
                }}
              >
                Open Live Pitch Room
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
            <button
              type="button"
              onClick={onClose}
              style={{
                padding: '7px',
                borderRadius: '8px',
                background: 'rgba(255,255,255,0.08)',
                border: 'none',
                color: '#cbd5e1',
                cursor: 'pointer',
              }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Project Selector + Sub-Tabs */}
        <div
          style={{
            padding: '12px 22px',
            borderBottom: '1px solid rgba(255,255,255,0.07)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            {[
              { id: 'ic', label: '🎯 Mock Investor Panel' },
              { id: 'shield', label: '🛡️ Investor Conflict Shield' },
              { id: 'telemetry', label: '📊 Pitch Room Analytics & Access' },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id as any)}
                style={{
                  padding: '8px 14px',
                  borderRadius: '10px',
                  background: activeTab === t.id ? 'rgba(16,185,129,0.2)' : 'rgba(255,255,255,0.05)',
                  border: activeTab === t.id ? '1px solid rgba(16,185,129,0.5)' : '1px solid rgba(255,255,255,0.08)',
                  color: activeTab === t.id ? '#6ee7b7' : '#cbd5e1',
                  fontSize: '12px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {t.label}
              </button>
            ))}
          </div>

          {rooms.length > 0 && (
            <select
              value={selectedRoom?.id || ''}
              onChange={(e) => {
                const found = rooms.find((r) => r.id === e.target.value);
                if (found) setSelectedRoom(found);
              }}
              style={{
                background: '#111827',
                border: '1px solid rgba(255,255,255,0.14)',
                borderRadius: '9px',
                padding: '7px 10px',
                color: '#fff',
                fontSize: '12px',
                fontWeight: 600,
              }}
            >
              {rooms.map((r) => (
                <option key={r.id} value={r.id}>
                  Project: {r.companyName} ({r.targetRaise})
                </option>
              ))}
            </select>
          )}
        </div>

        {/* TAB BODY */}
        <div
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: activeTab === 'ic' ? 'hidden' : 'auto',
            padding: activeTab === 'ic' ? '16px 22px' : '20px 22px',
            display: activeTab === 'ic' ? 'flex' : 'block',
            flexDirection: 'column',
          }}
          className={activeTab === 'ic' ? 'max-md:!overflow-y-auto max-md:!block' : undefined}
        >
          {loadingRooms && <div style={{ color: '#94a3b8', fontSize: '13px' }}>Loading your projects...</div>}

          {!loadingRooms && rooms.length === 0 && (
            <div
              style={{
                padding: '44px 20px',
                textAlign: 'center',
                borderRadius: '14px',
                background: 'rgba(255,255,255,0.03)',
                border: '1px solid rgba(255,255,255,0.08)',
              }}
            >
              <Flame className="w-10 h-10 text-amber-400 mx-auto mb-3" />
              <div style={{ fontSize: '15px', fontWeight: 800, color: '#fff', marginBottom: '6px' }}>
                No Investor Projects Found in Your Account Yet
              </div>
              <p style={{ fontSize: '12.5px', color: '#94a3b8', maxWidth: '460px', margin: '0 auto 14px', lineHeight: 1.55 }}>
                Only projects created under your signed-in account appear here. Start a <strong>Find Investors</strong> task and generate your Pitch Deck or Business Plan to launch your private Pitch Room &amp; Investor Challenge.
              </p>
              <button
                type="button"
                onClick={onClose}
                style={{
                  padding: '9px 18px',
                  borderRadius: '10px',
                  background: 'linear-gradient(135deg, #10b981, #059669)',
                  color: '#022c22',
                  fontWeight: 800,
                  fontSize: '12.5px',
                  border: 'none',
                  cursor: 'pointer',
                }}
              >
                Back to Workspace
              </button>
            </div>
          )}

          {/* ==================== TAB 1: 3-PARTNER AI IC GRILL ==================== */}
          {!loadingRooms && activeTab === 'ic' && selectedRoom && (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1.35fr 1fr',
                gap: '18px',
                flex: 1,
                minHeight: 0,
                height: '100%',
              }}
              className="max-md:!grid-cols-1 max-md:!h-auto"
            >
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '10px',
                  minHeight: 0,
                  height: '100%',
                  overflow: 'hidden',
                }}
                className="max-md:!h-auto max-md:!overflow-visible"
              >
                {/* 3 Partner Cards */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px', flexShrink: 0 }}>
                  {PARTNERS.map((p, idx) => (
                    <div
                      key={p.id}
                      style={{
                        padding: '10px 11px',
                        borderRadius: '11px',
                        background: partnerIdx === idx ? 'rgba(255,255,255,0.09)' : 'rgba(255,255,255,0.03)',
                        border: partnerIdx === idx ? `1px solid ${p.color}` : '1px solid rgba(255,255,255,0.08)',
                      }}
                    >
                      <div style={{ fontSize: '12px', fontWeight: 800, color: p.color }}>{p.name}</div>
                      <div style={{ fontSize: '10.5px', color: '#94a3b8', marginTop: '2px' }}>{p.role}</div>
                    </div>
                  ))}
                </div>

                {/* Grill Transcript (Independent scroll area; reply box stays pinned in modal footer below) */}
                <div
                  style={{
                    flex: 1,
                    minHeight: '220px',
                    overflowY: 'auto',
                    padding: '14px',
                    borderRadius: '14px',
                    background: 'rgba(0,0,0,0.35)',
                    border: '1px solid rgba(255,255,255,0.08)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '10px',
                  }}
                >
                  {grillHistory.length === 0 ? (
                    <div style={{ textAlign: 'center', padding: '44px 16px' }}>
                      <Flame className="w-9 h-9 text-amber-400 mx-auto mb-2" />
                      <div style={{ fontSize: '14px', fontWeight: 700, color: '#fff', marginBottom: '6px' }}>
                        Stress-Test {selectedRoom.companyName} Before Pitching Real VCs
                      </div>
                      <p style={{ fontSize: '12px', color: '#94a3b8', marginBottom: '14px' }}>
                        Our 3 AI Partners will grill your unit economics, AI moat, and go-to-market plan — then auto-harden your Pitch Room.
                      </p>
                      <button
                        type="button"
                        onClick={() => void runGrillTurn()}
                        disabled={grilling}
                        style={{
                          padding: '9px 18px',
                          borderRadius: '10px',
                          background: 'linear-gradient(135deg, #f59e0b, #ea580c)',
                          color: '#fff',
                          fontWeight: 800,
                          fontSize: '12.5px',
                          border: 'none',
                          cursor: 'pointer',
                        }}
                      >
                        {grilling ? 'Entering IC Boardroom...' : 'Start 3-Partner IC Grill'}
                      </button>
                    </div>
                  ) : (
                    grillHistory.map((m, idx) => (
                      <div
                        key={idx}
                        style={{
                          alignSelf: m.role === 'founder' ? 'flex-end' : 'flex-start',
                          maxWidth: '92%',
                          padding: '10px 13px',
                          borderRadius: '11px',
                          background: m.role === 'founder' ? '#2563eb' : 'rgba(255,255,255,0.06)',
                          border: m.role === 'founder' ? 'none' : '1px solid rgba(255,255,255,0.1)',
                          fontSize: '12.5px',
                          lineHeight: 1.55,
                        }}
                      >
                        {m.partnerName && (
                          <div style={{ fontSize: '10.5px', fontWeight: 800, color: '#fbbf24', marginBottom: '3px' }}>
                            {m.partnerName} • {m.partnerRole}
                          </div>
                        )}
                        <div>{m.content}</div>
                        {m.weaknessFlag && (
                          <div style={{ marginTop: '6px', fontSize: '10.5px', color: '#fca5a5', fontWeight: 700 }}>
                            ⚠️ Deck Gap Flagged: {m.weaknessFlag}
                          </div>
                        )}
                      </div>
                    ))
                  )}
                  <div ref={grillEndRef} />
                </div>
              </div>

              {/* Right Column: Fundability Score + Deal-Killers + 1-Click Auto-Harden (Scrolls independently) */}
              <div
                style={{
                  padding: '16px',
                  borderRadius: '14px',
                  background: 'rgba(255,255,255,0.03)',
                  border: '1px solid rgba(255,255,255,0.09)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '12px',
                  minHeight: 0,
                  overflowY: 'auto',
                }}
                className="max-md:!overflow-visible"
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: '12px', fontWeight: 800, color: '#cbd5e1', textTransform: 'uppercase' }}>
                    Fundability Audit
                  </span>
                  <button
                    type="button"
                    onClick={() => void runFullAudit()}
                    disabled={evaluating}
                    style={{
                      padding: '6px 11px',
                      borderRadius: '8px',
                      background: 'rgba(99,102,241,0.2)',
                      border: '1px solid rgba(129,140,248,0.45)',
                      color: '#c7d2fe',
                      fontSize: '11.5px',
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    {evaluating ? 'Scoring...' : 'Run Full IC Score'}
                  </button>
                </div>

                {selectedRoom.icEvaluation ? (
                  <>
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: '10px' }}>
                      <span style={{ fontSize: '34px', fontWeight: 900, color: '#34d399' }}>
                        {selectedRoom.icEvaluation.score}
                      </span>
                      <span style={{ fontSize: '13px', color: '#94a3b8' }}>/ 100 Fundability Score</span>
                    </div>
                    <div style={{ fontSize: '12px', color: '#e2e8f0', fontWeight: 600 }}>
                      {selectedRoom.icEvaluation.verdict}
                    </div>

                    {/* 5 Axis Bars */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '7px' }}>
                      {Object.entries(selectedRoom.icEvaluation.breakdown || {}).map(([k, v]) => (
                        <div key={k} style={{ fontSize: '11px' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', color: '#94a3b8', marginBottom: '2px' }}>
                            <span style={{ textTransform: 'capitalize' }}>{k}</span>
                            <strong style={{ color: '#fff' }}>{String(v)}/100</strong>
                          </div>
                          <div style={{ height: '6px', borderRadius: '999px', background: 'rgba(255,255,255,0.08)' }}>
                            <div
                              style={{
                                width: `${Number(v)}%`,
                                height: '100%',
                                borderRadius: '999px',
                                background: 'linear-gradient(90deg, #6366f1, #10b981)',
                              }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>

                    {/* Top Deal-Killers */}
                    <div>
                      <div style={{ fontSize: '11px', fontWeight: 800, color: '#fca5a5', marginBottom: '6px' }}>
                        TOP DEAL-KILLERS TO PATCH:
                      </div>
                      <ul style={{ margin: 0, paddingLeft: '16px', fontSize: '11.5px', color: '#cbd5e1', lineHeight: 1.5 }}>
                        {(selectedRoom.icEvaluation.dealKillers || []).slice(0, 5).map((dk: string, i: number) => (
                          <li key={i} style={{ marginBottom: '4px' }}>
                            {dk}
                          </li>
                        ))}
                      </ul>
                    </div>

                    <button
                      type="button"
                      onClick={() => void runAutoHarden()}
                      disabled={hardening}
                      style={{
                        marginTop: '4px',
                        padding: '11px 14px',
                        borderRadius: '10px',
                        background: 'linear-gradient(135deg, #10b981, #059669)',
                        color: '#022c22',
                        fontWeight: 800,
                        fontSize: '12.5px',
                        border: 'none',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '7px',
                      }}
                    >
                      <Zap className="w-4 h-4" />
                      {hardening ? 'Auto-Hardening Pitch Room...' : '1-Click Auto-Harden Pitch Room'}
                    </button>

                    {hardenedNotice && (
                      <div style={{ padding: '10px', borderRadius: '9px', background: 'rgba(16,185,129,0.14)', color: '#a7f3d0', fontSize: '11.5px' }}>
                        {hardenedNotice}
                      </div>
                    )}
                  </>
                ) : (
                  <div style={{ fontSize: '12px', color: '#94a3b8', lineHeight: 1.6 }}>
                    Click <strong>Run Full IC Score</strong> or answer 1–2 partner grill questions to generate your 0–100 Fundability Score and unlock 1-Click Auto-Hardening.
                  </div>
                )}

                {/* Always-visible bridge to edit & regenerate Pitch Deck + Business Plan PDFs in Chat */}
                <div
                  style={{
                    marginTop: '4px',
                    paddingTop: '12px',
                    borderTop: '1px solid rgba(255,255,255,0.08)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '6px',
                  }}
                >
                  <button
                    type="button"
                    onClick={handleUpdateDocumentsWithNewKnowledge}
                    style={{
                      width: '100%',
                      padding: '11px 14px',
                      borderRadius: '10px',
                      background: 'linear-gradient(135deg, #2563eb, #4f46e5)',
                      color: '#ffffff',
                      fontWeight: 800,
                      fontSize: '12.5px',
                      border: '1px solid rgba(96, 165, 250, 0.5)',
                      boxShadow: '0 4px 16px rgba(37, 99, 235, 0.28)',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '7px',
                    }}
                  >
                    <FileText className="w-4 h-4" />
                    <span>Update Your Documents with New Knowledge</span>
                  </button>
                  <div style={{ fontSize: '10.5px', color: '#94a3b8', lineHeight: 1.45, textAlign: 'center' }}>
                    Opens your Investor Agent chat to edit &amp; regenerate your Pitch Deck PDF and Business Plan PDF with{' '}
                    {grillHistory.filter((h) => h.role === 'founder').length > 0
                      ? `${grillHistory.filter((h) => h.role === 'founder').length} founder defense${grillHistory.filter((h) => h.role === 'founder').length === 1 ? '' : 's'} & flagged gaps`
                      : 'your Pitch Studio findings'}
                    .
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ==================== TAB 2: COMPETITOR CONFLICT SHIELD & POLYMORPHIC DECKS ==================== */}
          {!loadingRooms && activeTab === 'shield' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
                <div>
                  <h3 style={{ fontSize: '15px', fontWeight: 800, margin: 0 }}>
                    Competitor Conflict-of-Interest Shield &amp; Per-VC Polymorphic Deck Preview
                  </h3>
                  <p style={{ fontSize: '12px', color: '#94a3b8', margin: '3px 0 0' }}>
                    Automatically scans matched VCs for competing portfolio companies BEFORE you pitch — and mutates Slide 2 to match each fund’s exact thesis.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void runConflictShield()}
                  disabled={loadingShield}
                  style={{
                    padding: '8px 14px',
                    borderRadius: '9px',
                    background: '#6366f1',
                    color: '#fff',
                    fontSize: '12px',
                    fontWeight: 700,
                    border: 'none',
                    cursor: 'pointer',
                  }}
                >
                  {loadingShield ? 'Scanning VC Portfolios...' : 'Re-Scan VC Portfolios'}
                </button>
              </div>

              {shieldSummary && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '10px' }}>
                  <div style={{ padding: '10px 12px', borderRadius: '10px', background: 'rgba(255,255,255,0.04)' }}>
                    <div style={{ fontSize: '10px', color: '#94a3b8' }}>VCS SCANNED</div>
                    <div style={{ fontSize: '18px', fontWeight: 800 }}>{shieldSummary.totalScanned}</div>
                  </div>
                  <div style={{ padding: '10px 12px', borderRadius: '10px', background: 'rgba(16,185,129,0.1)' }}>
                    <div style={{ fontSize: '10px', color: '#6ee7b7' }}>CLEAR TO PITCH</div>
                    <div style={{ fontSize: '18px', fontWeight: 800, color: '#34d399' }}>{shieldSummary.clearCount}</div>
                  </div>
                  <div style={{ padding: '10px 12px', borderRadius: '10px', background: 'rgba(245,158,11,0.1)' }}>
                    <div style={{ fontSize: '10px', color: '#fde68a' }}>ADJACENT OVERLAP</div>
                    <div style={{ fontSize: '18px', fontWeight: 800, color: '#fbbf24' }}>{shieldSummary.mediumCount}</div>
                  </div>
                  <div style={{ padding: '10px 12px', borderRadius: '10px', background: 'rgba(239,68,68,0.1)' }}>
                    <div style={{ fontSize: '10px', color: '#fca5a5' }}>HIGH CONFLICT BLOCKED</div>
                    <div style={{ fontSize: '18px', fontWeight: 800, color: '#f87171' }}>{shieldSummary.highConflictBlocked}</div>
                  </div>
                </div>
              )}

              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {shieldItems.map((vc) => {
                  const isHigh = vc.conflictStatus === 'HIGH';
                  const isMed = vc.conflictStatus === 'MEDIUM';
                  if (!open) return null;

  return (
                    <div
                      key={vc.name}
                      style={{
                        padding: '14px 16px',
                        borderRadius: '12px',
                        background: 'rgba(255,255,255,0.03)',
                        border: isHigh
                          ? '1px solid rgba(239,68,68,0.45)'
                          : isMed
                            ? '1px solid rgba(245,158,11,0.4)'
                            : '1px solid rgba(16,185,129,0.28)',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                        <div>
                          <div style={{ fontSize: '13.5px', fontWeight: 800, color: '#fff' }}>{vc.name}</div>
                          <div style={{ fontSize: '11.5px', color: '#94a3b8' }}>
                            {vc.category} • {vc.checkSizeOrBenefit} • Thesis Fit: <strong style={{ color: '#6ee7b7' }}>{vc.thesisAlignmentScore}%</strong>
                          </div>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <span
                            style={{
                              padding: '4px 10px',
                              borderRadius: '999px',
                              fontSize: '10.5px',
                              fontWeight: 800,
                              background: isHigh ? 'rgba(239,68,68,0.2)' : isMed ? 'rgba(245,158,11,0.2)' : 'rgba(16,185,129,0.2)',
                              color: isHigh ? '#fca5a5' : isMed ? '#fde68a' : '#6ee7b7',
                            }}
                          >
                            {isHigh ? '🚫 HIGH CONFLICT (BLOCKED)' : isMed ? '⚠️ ADJACENT OVERLAP' : '🛡️ CLEAR'}
                          </span>
                          <button
                            type="button"
                            onClick={() => setExpandedVc(expandedVc === vc.name ? null : vc.name)}
                            style={{
                              padding: '5px 10px',
                              borderRadius: '8px',
                              background: 'rgba(255,255,255,0.07)',
                              border: '1px solid rgba(255,255,255,0.12)',
                              color: '#38bdf8',
                              fontSize: '11px',
                              fontWeight: 700,
                              cursor: 'pointer',
                            }}
                          >
                            {expandedVc === vc.name ? 'Hide Custom Slide' : '✨ Preview Polymorphic Slide'}
                          </button>
                        </div>
                      </div>
                      <div style={{ fontSize: '11.5px', color: '#cbd5e1', marginTop: '6px' }}>{vc.conflictReason}</div>

                      {expandedVc === vc.name && vc.customThesisSlide && (
                        <div
                          style={{
                            marginTop: '12px',
                            padding: '14px',
                            borderRadius: '10px',
                            background: 'linear-gradient(135deg, rgba(14,165,233,0.12), rgba(16,185,129,0.1))',
                            border: '1px solid rgba(56,189,248,0.3)',
                          }}
                        >
                          <div style={{ fontSize: '10px', fontWeight: 800, color: '#38bdf8', letterSpacing: '1px' }}>
                            {vc.customThesisSlide.kicker}
                          </div>
                          <div style={{ fontSize: '14px', fontWeight: 800, color: '#fff', marginTop: '4px' }}>
                            {vc.customThesisSlide.title}
                          </div>
                          <ul style={{ margin: '8px 0 0 18px', fontSize: '12px', color: '#e2e8f0', lineHeight: 1.55 }}>
                            {(vc.customThesisSlide.bullets || []).map((b: string, i: number) => (
                              <li key={i}>{b}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* ==================== TAB 3: LIVE TELEMETRY & ACCESS KILL-SWITCH ==================== */}
          {!loadingRooms && activeTab === 'telemetry' && selectedRoom && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              {/* Owner-Only Live Video Founder Twin (Tavus) Configuration & Dynamic Billing Notice */}
              <div
                style={{
                  padding: '16px',
                  borderRadius: '14px',
                  background: 'linear-gradient(135deg, rgba(99,102,241,0.12), rgba(16,185,129,0.08))',
                  border: '1px solid rgba(129,140,248,0.35)',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap', marginBottom: '10px' }}>
                  <div>
                    <h3 style={{ fontSize: '13.5px', fontWeight: 800, margin: 0, color: '#fff' }}>
                      🎥 Live Video Founder Twin (Owner Settings Only)
                    </h3>
                    <p style={{ fontSize: '11.5px', color: '#cbd5e1', margin: '3px 0 0' }}>
                      Investors cannot choose or switch avatars. You control whether Live Video Twin is active for{' '}
                      <strong>{selectedRoom.companyName}</strong> and which avatar represents you.
                    </p>
                  </div>
                  <label
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '8px',
                      padding: '6px 12px',
                      borderRadius: '999px',
                      background: ownerVideoEnabled ? 'rgba(16,185,129,0.2)' : 'rgba(255,255,255,0.06)',
                      border: ownerVideoEnabled ? '1px solid rgba(16,185,129,0.5)' : '1px solid rgba(255,255,255,0.15)',
                      color: ownerVideoEnabled ? '#6ee7b7' : '#cbd5e1',
                      fontSize: '12px',
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={ownerVideoEnabled}
                      onChange={(e) => {
                        const next = e.target.checked;
                        setOwnerVideoEnabled(next);
                        void persistOwnerVideoTwin(next, ownerReplicaId, ownerVoiceId);
                      }}
                    />
                    {ownerVideoEnabled ? 'Live Video Twin ON' : 'Live Video Twin OFF'}
                  </label>
                </div>

                <div
                  style={{
                    padding: '9px 12px',
                    borderRadius: '9px',
                    background: 'rgba(245,158,11,0.12)',
                    border: '1px solid rgba(251,191,36,0.35)',
                    color: '#fde68a',
                    fontSize: '11.5px',
                    lineHeight: 1.45,
                    marginBottom: '12px',
                  }}
                >
                  <strong>Project Owner Billing Notice:</strong> Enabling Live Video Founder Twin bills your project owner credit wallet at{' '}
                  <strong>
                    {tavusHourlyRateUsd !== null ? `$${tavusHourlyRateUsd.toFixed(2)}/hr` : 'the active hourly rate'}
                  </strong>{' '}
                  (pro-rated per minute) while investors are on a live video call. Calls automatically end when your minute cap is reached <strong>or</strong> as soon as the AI detects the conversation is over.
                </div>

                {/* Owner-Controlled Max Minutes Per Investor Call */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '12px',
                    flexWrap: 'wrap',
                    padding: '10px 12px',
                    borderRadius: '10px',
                    background: 'rgba(15, 23, 42, 0.72)',
                    border: '1px solid rgba(255,255,255,0.1)',
                    marginBottom: '12px',
                  }}
                >
                  <div>
                    <div style={{ fontSize: '12px', fontWeight: 800, color: '#fff' }}>
                      ⏱️ Max Call Duration Per Investor
                    </div>
                    <div style={{ fontSize: '11px', color: '#94a3b8', marginTop: '2px' }}>
                      Auto-ends call at limit to protect your credits
                      {tavusHourlyRateUsd !== null && (
                        <strong style={{ color: '#6ee7b7', marginLeft: '6px' }}>
                          (Max ~${((tavusHourlyRateUsd / 60) * ownerMaxMinutes).toFixed(2)} / call)
                        </strong>
                      )}
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                    {[2, 5, 10, 15].map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => {
                          setOwnerMaxMinutes(m);
                          void persistOwnerVideoTwin(ownerVideoEnabled, ownerReplicaId, ownerVoiceId, m);
                        }}
                        style={{
                          padding: '5px 10px',
                          borderRadius: '8px',
                          fontSize: '11.5px',
                          fontWeight: 800,
                          cursor: 'pointer',
                          border: ownerMaxMinutes === m ? '1px solid #34d399' : '1px solid rgba(255,255,255,0.12)',
                          background: ownerMaxMinutes === m ? 'rgba(16,185,129,0.2)' : 'rgba(255,255,255,0.05)',
                          color: ownerMaxMinutes === m ? '#6ee7b7' : '#cbd5e1',
                        }}
                      >
                        {m}m
                      </button>
                    ))}
                    <input
                      type="number"
                      min={1}
                      max={30}
                      value={ownerMaxMinutes}
                      onChange={(e) => {
                        const val = Math.max(1, Math.min(30, Number(e.target.value) || 1));
                        setOwnerMaxMinutes(val);
                      }}
                      onBlur={() => void persistOwnerVideoTwin(ownerVideoEnabled, ownerReplicaId, ownerVoiceId, ownerMaxMinutes)}
                      style={{
                        width: '60px',
                        padding: '5px 8px',
                        borderRadius: '8px',
                        background: '#020617',
                        border: '1px solid rgba(255,255,255,0.18)',
                        color: '#fff',
                        fontSize: '12px',
                        fontWeight: 700,
                        textAlign: 'center',
                      }}
                      title="Custom minutes (1–30)"
                    />
                    <span style={{ fontSize: '11px', color: '#94a3b8' }}>min</span>
                  </div>
                </div>

                {/* Visual Face Picker from Get an AI Agent Catalog */}
                <div style={{ marginBottom: '12px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', flexWrap: 'wrap', gap: '8px' }}>
                    <span style={{ fontSize: '11.5px', fontWeight: 700, color: '#cbd5e1' }}>
                      Select Your Founder Twin Face ({tavusFaces.length} from Get an AI Agent)
                    </span>
                    <a
                      href="/app?view=meeting-agent"
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{ fontSize: '11px', color: '#7dd3fc', fontWeight: 700, textDecoration: 'underline' }}
                    >
                      + Train Your Own Face or Clone Voice in Get an AI Agent →
                    </a>
                  </div>

                  {loadingFaces ? (
                    <div style={{ fontSize: '12px', color: '#94a3b8', padding: '12px 0' }}>
                      Loading faces &amp; voices from Get an AI Agent...
                    </div>
                  ) : (
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))',
                        gap: '10px',
                        maxHeight: '260px',
                        overflowY: 'auto',
                        padding: '4px 2px',
                      }}
                    >
                      {tavusFaces.map((f) => {
                        const selected = ownerReplicaId === f.faceId;
                        return (
                          <div
                            key={f.faceId}
                            onClick={() => {
                              const nextVoice = f.defaultVoiceId && !ownerVoiceId ? f.defaultVoiceId : ownerVoiceId;
                              setOwnerReplicaId(f.faceId);
                              if (nextVoice !== ownerVoiceId) setOwnerVoiceId(nextVoice);
                              void persistOwnerVideoTwin(ownerVideoEnabled, f.faceId, nextVoice);
                            }}
                            style={{
                              borderRadius: '12px',
                              overflow: 'hidden',
                              background: selected ? 'rgba(99,102,241,0.22)' : 'rgba(15, 23, 42, 0.8)',
                              border: selected
                                ? '2px solid #34d399'
                                : '1px solid rgba(255,255,255,0.1)',
                              cursor: 'pointer',
                              transition: 'border-color 0.15s ease',
                            }}
                          >
                            <div style={{ position: 'relative', aspectRatio: '4 / 3', background: '#0f172a' }}>
                              {f.thumbnailImageUrl ? (
                                <img
                                  src={f.thumbnailImageUrl}
                                  alt={f.faceName}
                                  style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                                />
                              ) : (
                                <div
                                  style={{
                                    width: '100%',
                                    height: '100%',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    fontSize: '20px',
                                    fontWeight: 800,
                                    color: '#94a3b8',
                                  }}
                                >
                                  {f.faceName[0]}
                                </div>
                              )}
                              {f.thumbnailVideoUrl && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setPreviewVideo({ faceId: f.faceId, name: f.faceName, url: f.thumbnailVideoUrl! });
                                  }}
                                  title={`Watch & listen to ${f.faceName} preview video`}
                                  style={{
                                    position: 'absolute',
                                    right: '6px',
                                    bottom: '6px',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '4px',
                                    padding: '4px 8px',
                                    borderRadius: '999px',
                                    border: '1px solid rgba(52,211,153,0.45)',
                                    background: 'rgba(2, 6, 23, 0.85)',
                                    color: '#6ee7b7',
                                    fontSize: '10px',
                                    fontWeight: 800,
                                    cursor: 'pointer',
                                  }}
                                >
                                  <Play size={11} />
                                  Preview
                                </button>
                              )}
                              {selected && (
                                <span
                                  style={{
                                    position: 'absolute',
                                    left: '6px',
                                    top: '6px',
                                    padding: '2px 7px',
                                    borderRadius: '999px',
                                    background: '#10b981',
                                    color: '#022c22',
                                    fontSize: '9.5px',
                                    fontWeight: 800,
                                  }}
                                >
                                  ✓ Selected
                                </span>
                              )}
                            </div>
                            <div style={{ padding: '7px 9px' }}>
                              <div style={{ fontSize: '11.5px', fontWeight: 700, color: '#f8fafc', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                {f.faceName}
                              </div>
                              <div style={{ fontSize: '10px', color: f.isCustom ? '#6ee7b7' : '#94a3b8' }}>
                                {f.isCustom ? 'My Trained Avatar' : f.modelName || 'Phoenix-4.5'}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div style={{ display: 'flex', gap: '10px', alignItems: 'flex-end', flexWrap: 'wrap' }}>
                  <label style={{ flex: 1, minWidth: '220px', fontSize: '11px', fontWeight: 700, color: '#94a3b8' }}>
                    Voice (Stock or Your Cloned Voice)
                    <select
                      value={ownerVoiceId}
                      onChange={(e) => {
                        const nextV = e.target.value;
                        setOwnerVoiceId(nextV);
                        void persistOwnerVideoTwin(ownerVideoEnabled, ownerReplicaId, nextV);
                      }}
                      style={{
                        width: '100%',
                        marginTop: '4px',
                        padding: '8px 10px',
                        borderRadius: '9px',
                        background: '#0f172a',
                        border: '1px solid rgba(255,255,255,0.15)',
                        color: '#fff',
                        fontSize: '12px',
                      }}
                    >
                      <option value="">Default Face Voice</option>
                      {tavusVoices.map((v) => (
                        <option key={v.voiceId} value={v.voiceId}>
                          {v.voiceName}
                        </option>
                      ))}
                    </select>
                  </label>
                  {(() => {
                    const activeVoice = tavusVoices.find((v) => v.voiceId === ownerVoiceId);
                    if (!activeVoice?.sourceAudioUrl) return null;
                    return (
                      <button
                        type="button"
                        onClick={() => handlePlayVoicePreview(activeVoice.sourceAudioUrl!)}
                        style={{
                          padding: '9px 12px',
                          borderRadius: '9px',
                          background: 'rgba(16,185,129,0.16)',
                          border: '1px solid rgba(16,185,129,0.4)',
                          color: '#6ee7b7',
                          fontSize: '12px',
                          fontWeight: 700,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '5px',
                        }}
                      >
                        <Volume2 className="w-3.5 h-3.5" />
                        Listen
                      </button>
                    );
                  })()}
                  <button
                    type="button"
                    disabled={savingAvatar}
                    onClick={() => void handleSaveOwnerVideoTwin()}
                    style={{
                      padding: '9px 16px',
                      borderRadius: '9px',
                      background: 'linear-gradient(135deg, #6366f1, #10b981)',
                      border: 'none',
                      color: '#fff',
                      fontSize: '12px',
                      fontWeight: 800,
                      cursor: savingAvatar ? 'wait' : 'pointer',
                    }}
                  >
                    {savingAvatar ? 'Saving...' : 'Save Settings'}
                  </button>
                </div>

                {/* Live Video Preview Modal for watching & hearing the Twin before selecting */}
                {previewVideo && (
                  <div
                    onClick={() => setPreviewVideo(null)}
                    style={{
                      position: 'fixed',
                      inset: 0,
                      zIndex: 90,
                      background: 'rgba(2, 6, 23, 0.82)',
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
                        maxWidth: '540px',
                        borderRadius: '16px',
                        overflow: 'hidden',
                        background: '#0f172a',
                        border: '1px solid rgba(129,140,248,0.4)',
                      }}
                    >
                      <div
                        style={{
                          padding: '12px 16px',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          borderBottom: '1px solid rgba(255,255,255,0.08)',
                        }}
                      >
                        <strong style={{ fontSize: '13.5px', color: '#fff' }}>
                          Founder Twin Preview — {previewVideo.name}
                        </strong>
                        <button
                          type="button"
                          onClick={() => setPreviewVideo(null)}
                          style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer' }}
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                      <div style={{ position: 'relative', background: '#020617' }}>
                        <video
                          src={previewVideo.url}
                          controls
                          autoPlay
                          playsInline
                          style={{ width: '100%', maxHeight: '340px', background: '#020617', display: 'block', objectFit: 'cover' }}
                        />
                      </div>
                      <div
                        style={{
                          padding: '12px 16px',
                          background: 'rgba(15, 23, 42, 0.95)',
                          borderTop: '1px solid rgba(255,255,255,0.08)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '10px',
                        }}
                      >
                        <div
                          style={{
                            padding: '10px 13px',
                            borderRadius: '10px',
                            background: 'rgba(16, 185, 129, 0.1)',
                            border: '1px solid rgba(52, 211, 153, 0.35)',
                            color: '#e2e8f0',
                            fontSize: '12.5px',
                            lineHeight: 1.5,
                          }}
                        >
                          &ldquo;{buildTwinPreviewIntro(previewVideo.name)}&rdquo;
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                          <button
                            type="button"
                            onClick={() => {
                              const f = tavusFaces.find((x) => x.faceId === previewVideo.faceId);
                              const nextVoice = f?.defaultVoiceId && !ownerVoiceId ? f.defaultVoiceId : ownerVoiceId;
                              setOwnerReplicaId(previewVideo.faceId);
                              if (nextVoice !== ownerVoiceId) setOwnerVoiceId(nextVoice);
                              void persistOwnerVideoTwin(ownerVideoEnabled, previewVideo.faceId, nextVoice);
                              setPreviewVideo(null);
                            }}
                            style={{
                              padding: '8px 14px',
                              borderRadius: '9px',
                              background: 'linear-gradient(135deg, #6366f1, #10b981)',
                              border: 'none',
                              color: '#fff',
                              fontSize: '12px',
                              fontWeight: 800,
                              cursor: 'pointer',
                            }}
                          >
                            ✓ Select {previewVideo.name} as My AI CEO
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                )}
                {avatarSaveMsg && (
                  <div style={{ marginTop: '8px', fontSize: '11.5px', color: '#6ee7b7', fontWeight: 600 }}>
                    ✓ {avatarSaveMsg}
                  </div>
                )}
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '18px' }} className="max-md:!grid-cols-1">
              <div style={{ padding: '16px', borderRadius: '14px', background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.08)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '7px', marginBottom: '12px' }}>
                  <Activity className="w-4 h-4 text-emerald-400" />
                  <h3 style={{ fontSize: '13.5px', fontWeight: 800, margin: 0 }}>Per-Slide Investor Attention Heatmap</h3>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '9px' }}>
                  {slideHeatmap.map((h: any) => (
                    <div key={h.idx} style={{ fontSize: '11.5px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', color: '#cbd5e1', marginBottom: '3px' }}>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '72%' }}>
                          Slide {h.idx + 1}: {h.title}
                        </span>
                        <span style={{ color: '#6ee7b7', fontWeight: 700 }}>
                          {h.totalSec}s ({h.views} views)
                        </span>
                      </div>
                      <div style={{ height: '7px', borderRadius: '999px', background: 'rgba(255,255,255,0.07)' }}>
                        <div
                          style={{
                            width: `${Math.max(4, Math.round((h.totalSec / maxHeatSec) * 100))}%`,
                            height: '100%',
                            borderRadius: '999px',
                            background: 'linear-gradient(90deg, #38bdf8, #10b981)',
                          }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                <div style={{ padding: '16px', borderRadius: '14px', background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.08)' }}>
                  <h3 style={{ fontSize: '13.5px', fontWeight: 800, margin: '0 0 10px' }}>
                    🔐 Per-VC Watermarked Links &amp; Instant Kill-Switch ({(selectedRoom.recipientTokens || []).length})
                  </h3>
                  {(selectedRoom.recipientTokens || []).length === 0 ? (
                    <div style={{ fontSize: '12px', color: '#94a3b8' }}>
                      Submit your investor pitch via Find Investors with &ldquo;Attach Interactive AI Pitch Room&rdquo; checked to mint watermarked links here.
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      {(selectedRoom.recipientTokens || []).map((t: any) => (
                        <div
                          key={t.token}
                          style={{
                            padding: '9px 11px',
                            borderRadius: '9px',
                            background: 'rgba(255,255,255,0.04)',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: '8px',
                          }}
                        >
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontSize: '12px', fontWeight: 700, color: t.revoked ? '#94a3b8' : '#fff' }}>
                              {t.vcName} {t.revoked && '(REVOKED)'}
                            </div>
                            <a
                              href={`/pitch-room/${t.token}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              style={{ fontSize: '11px', color: '#38bdf8', textDecoration: 'none' }}
                            >
                              /pitch-room/{t.token}
                            </a>
                          </div>
                          {!t.revoked && (
                            <button
                              type="button"
                              onClick={() => void handleRevokeToken(t.token)}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '4px',
                                padding: '5px 9px',
                                borderRadius: '7px',
                                background: 'rgba(239,68,68,0.18)',
                                border: '1px solid rgba(239,68,68,0.4)',
                                color: '#fca5a5',
                                fontSize: '11px',
                                fontWeight: 700,
                                cursor: 'pointer',
                              }}
                            >
                              <Trash2 className="w-3 h-3" />
                              Revoke
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div style={{ padding: '16px', borderRadius: '14px', background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.08)' }}>
                  <h3 style={{ fontSize: '13.5px', fontWeight: 800, margin: '0 0 10px' }}>
                    💬 Recent Investor Questions ({(selectedRoom.qaLogs || []).length}) &amp; Signed NDAs ({(selectedRoom.ndaUnlocks || []).length})
                  </h3>
                  {(selectedRoom.ndaUnlocks || []).map((n: any) => (
                    <div key={n.id} style={{ fontSize: '11.5px', color: '#6ee7b7', marginBottom: '6px' }}>
                      ✅ Mutual NDA Signed: <strong>{n.signerName}</strong> ({n.signerFirm} • {n.signerEmail})
                    </div>
                  ))}
                  {(selectedRoom.qaLogs || []).slice(0, 5).map((q: any) => (
                    <div key={q.id} style={{ padding: '7px 9px', borderRadius: '8px', background: 'rgba(255,255,255,0.04)', marginBottom: '6px', fontSize: '11.5px' }}>
                      <strong style={{ color: '#38bdf8' }}>{q.viewerLabel}:</strong> {q.question}
                    </div>
                  ))}
                  {(selectedRoom.qaLogs || []).length === 0 && (selectedRoom.ndaUnlocks || []).length === 0 && (
                    <div style={{ fontSize: '12px', color: '#94a3b8' }}>
                      Live investor questions and NDA signatures will stream in here automatically.
                    </div>
                  )}
                </div>
              </div>
              </div>
            </div>
          )}
        </div>

        {/* Fixed Bottom Reply Composer for Mock Investor Panel (never scrolls) */}
        {!loadingRooms && activeTab === 'ic' && selectedRoom && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (founderReply.trim()) void runGrillTurn(founderReply.trim());
            }}
            style={{
              flexShrink: 0,
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              padding: '12px 22px',
              borderTop: '1px solid rgba(255,255,255,0.09)',
              background: '#0f172a',
            }}
          >
            <button
              type="button"
              onClick={toggleMic}
              title={micOn ? 'Stop voice input' : 'Speak your answer'}
              style={{
                padding: '9px 11px',
                borderRadius: '10px',
                background: micOn ? '#ef4444' : 'rgba(255,255,255,0.07)',
                border: '1px solid rgba(255,255,255,0.12)',
                color: '#fff',
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              {micOn ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={() => setVoiceSpeak(!voiceSpeak)}
              title={voiceSpeak ? 'Mute partner voice' : 'Read partner questions aloud'}
              style={{
                padding: '9px 11px',
                borderRadius: '10px',
                background: voiceSpeak ? 'rgba(16,185,129,0.2)' : 'rgba(255,255,255,0.07)',
                border: '1px solid rgba(255,255,255,0.12)',
                color: voiceSpeak ? '#6ee7b7' : '#94a3b8',
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              {voiceSpeak ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
            </button>
            <input
              value={founderReply}
              onChange={(e) => setFounderReply(e.target.value)}
              placeholder="Defend your metrics, moat, or GTM strategy..."
              className="auth-input"
              style={{ flex: 1, minWidth: 0 }}
            />
            <button
              type="submit"
              disabled={grilling || !founderReply.trim()}
              style={{
                padding: '9px 16px',
                borderRadius: '10px',
                background: '#10b981',
                color: '#022c22',
                fontWeight: 800,
                border: 'none',
                cursor: grilling || !founderReply.trim() ? 'not-allowed' : 'pointer',
                opacity: grilling || !founderReply.trim() ? 0.55 : 1,
                flexShrink: 0,
              }}
            >
              <Send className="w-4 h-4" />
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
