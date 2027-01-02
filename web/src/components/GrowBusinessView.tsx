import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Globe,
  Inbox,
  Mail,
  MessageCircle,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  TrendingUp,
  UploadCloud,
  Video,
  Volume2,
  X,
} from 'lucide-react';
import { PdfViewer } from './PdfViewer';
import { loadOrSeedFirestoreAgents } from '../firebase';

interface TwinFaceOption {
  faceId: string;
  faceName: string;
  thumbnailImageUrl?: string;
  thumbnailVideoUrl?: string;
  defaultVoiceId?: string | null;
  isCustom?: boolean;
  modelName?: string;
}

interface TwinVoiceOption {
  voiceId: string;
  voiceName: string;
  sourceAudioUrl?: string;
  isCustom?: boolean;
}

export interface GrowBusinessCampaignItem {
  id: string;
  userUid: string;
  ownerName: string;
  ownerEmail: string;
  ownerWhatsApp?: string;
  companyName: string;
  websiteUrl?: string;
  uploadedProfileFileName?: string;
  companyKnowledgeText: string;
  targetCustomer: string;
  targetRegion?: string;
  bookingLink?: string;
  salesRoomSlug?: string;
  salesRoomUrl?: string;
  representativeTwinEnabled?: boolean;
  representativeFaceId?: string;
  representativeFaceName?: string;
  representativeFaceThumbnailUrl?: string;
  representativeVoiceId?: string;
  representativeVoiceName?: string;
  representativeMaxMinutesPerCall?: number;
  outreachMode: 'REVIEW_BEFORE_SEND' | 'AUTO_SEND';
  autoReplyMode: 'DRAFT_FOR_APPROVAL' | 'AUTO_REPLY';
  dailyLimit: number;
  status: 'ACTIVE' | 'PAUSED' | 'DRAFT';
  reportHourLocal: number;
  lastDiscoveryDate?: string;
  lastReportDate?: string;
  outreachKit?: {
    headline: string;
    valueProposition: string;
    services: string[];
    proofPoints: string[];
    pricingSummary?: string;
    emailSequence: Array<{
      step: 1 | 2 | 3;
      delayDays: number;
      label: string;
      subject: string;
      body: string;
    }>;
    faqRules: Array<{ id: string; question: string; approvedAnswer: string }>;
    doNotPromiseRules: string[];
    brochurePdf?: {
      fileName: string;
      downloadUrl: string;
      fileSizeBytes: number;
      estimatedPages: number;
      docLabel?: string;
    };
  };
  stats: {
    leadsDiscovered: number;
    pendingReview: number;
    emailsSent: number;
    formsSubmitted?: number;
    followUpsSent: number;
    repliesReceived: number;
    interestedLeads: number;
    meetingsBooked: number;
    optedOutCount: number;
  };
  createdAt: string;
  updatedAt: string;
}

export interface GrowBusinessLeadItem {
  id: string;
  campaignId: string;
  receiptId: string;
  companyName: string;
  websiteUrl?: string;
  contactEmail: string;
  emailVerificationStatus?: 'VERIFIED' | 'UNVERIFIED';
  contactName?: string;
  phone?: string;
  location?: string;
  source: string;
  snippet?: string;
  fitScore: number;
  fitReason: string;
  status:
    | 'PENDING_REVIEW'
    | 'SENT'
    | 'FOLLOWED_UP'
    | 'REPLIED'
    | 'INTERESTED'
    | 'MEETING_BOOKED'
    | 'OPTED_OUT'
    | 'BOUNCED'
    | 'SKIPPED';
  sequenceStepSent: number;
  draftSubject: string;
  draftBody: string;
  formProof?: {
    formDetectedOnLiveSite: boolean;
    registrationCompleted: boolean;
    submitTriggered: boolean;
    finalUrl?: string;
    screenshotFileName?: string;
    screenshotUrl?: string;
    confirmationText?: string;
    blockedReason?: string;
    fieldsFilledCount?: number;
    submittedAt: string;
  };
  lastSentAt?: string;
  nextFollowUpAt?: string;
  bounceRefundedAt?: string;
  bounceRefundedCents?: number;
  pendingReplyDraft?: {
    subject: string;
    body: string;
    intent: 'INTERESTED' | 'MEETING_REQUEST' | 'QUESTION';
    generatedAt: string;
  };
  thread: Array<{
    id: string;
    direction: 'OUTBOUND' | 'INBOUND';
    from: string;
    to: string;
    subject: string;
    body: string;
    createdAt: string;
    intent?: string;
  }>;
}

interface GrowBusinessViewProps {
  userUid: string | null;
  userEmail: string;
  userName: string;
  apiFetch: (path: string, init?: RequestInit) => Promise<Response>;
  resolveApiUrl: (url: string) => string;
  onClose: () => void;
}

const cardStyle: React.CSSProperties = {
  background: 'rgba(22, 27, 38, 0.92)',
  border: '1px solid rgba(148, 163, 184, 0.16)',
  borderRadius: '14px',
  padding: '16px',
};

const inputStyle: React.CSSProperties = {
  width: '100%',
  boxSizing: 'border-box',
  padding: '9px 12px',
  borderRadius: '8px',
  border: '1px solid rgba(148, 163, 184, 0.25)',
  background: 'rgba(15, 23, 42, 0.85)',
  color: '#f8fafc',
  fontSize: '13px',
  outline: 'none',
};

const primaryBtnStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '7px',
  padding: '9px 14px',
  borderRadius: '9px',
  border: 'none',
  background: 'linear-gradient(135deg, #10b981, #0ea5e9)',
  color: '#ffffff',
  fontWeight: 700,
  fontSize: '12.5px',
  cursor: 'pointer',
};

const secondaryBtnStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '6px',
  padding: '8px 12px',
  borderRadius: '9px',
  border: '1px solid rgba(148, 163, 184, 0.28)',
  background: 'rgba(30, 41, 59, 0.85)',
  color: '#e2e8f0',
  fontWeight: 600,
  fontSize: '12.5px',
  cursor: 'pointer',
};

function leadStatusBadgeStyle(status: string): React.CSSProperties {
  if (status === 'PENDING_REVIEW') {
    return {
      background: 'rgba(245, 158, 11, 0.18)',
      border: '1px solid rgba(251, 191, 36, 0.4)',
      color: '#fde68a',
    };
  }
  if (status === 'MEETING_BOOKED' || status === 'INTERESTED') {
    return {
      background: 'rgba(16, 185, 129, 0.2)',
      border: '1px solid rgba(52, 211, 153, 0.45)',
      color: '#6ee7b7',
    };
  }
  if (status === 'OPTED_OUT' || status === 'BOUNCED' || status === 'SKIPPED') {
    return {
      background: 'rgba(239, 68, 68, 0.16)',
      border: '1px solid rgba(248, 113, 113, 0.35)',
      color: '#fca5a5',
    };
  }
  return {
    background: 'rgba(56, 189, 248, 0.16)',
    border: '1px solid rgba(56, 189, 248, 0.35)',
    color: '#7dd3fc',
  };
}

export const GrowBusinessView: React.FC<GrowBusinessViewProps> = ({
  userUid,
  userEmail,
  userName,
  apiFetch,
  resolveApiUrl,
  onClose,
}) => {
  const [campaigns, setCampaigns] = useState<GrowBusinessCampaignItem[]>([]);
  const [viewMode, setViewMode] = useState<'list' | 'create' | 'detail'>('list');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [leads, setLeads] = useState<GrowBusinessLeadItem[]>([]);
  const [activeTab, setActiveTab] = useState<'pending' | 'sent' | 'kit' | 'inbox'>('pending');
  const [loading, setLoading] = useState(false);
  const [promoPosts, setPromoPosts] = useState<{
    linkedin: string;
    facebook: string;
    whatsapp: string;
    x: string;
  } | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [createProgress, setCreateProgress] = useState<{
    step: number;
    phase: string;
    detail: string;
    percent: number;
  }>({
    step: 0,
    phase: 'Starting Nexora AI Agent',
    detail: 'Preparing campaign builder...',
    percent: 8,
  });
  const [notice, setNotice] = useState<{ text: string; tone: 'info' | 'error' } | null>(null);

  // Create form state
  const [createStep, setCreateStep] = useState<'website-gate' | 'form'>('website-gate');
  const [gateUrlInput, setGateUrlInput] = useState('');
  const [analyzingSite, setAnalyzingSite] = useState(false);
  const [companyName, setCompanyName] = useState('');
  const [senderName, setSenderName] = useState(userName || '');
  const [websiteUrl, setWebsiteUrl] = useState('');
  const [targetCustomer, setTargetCustomer] = useState('');
  const [targetRegion, setTargetRegion] = useState('South Africa');
  const [bookingLink, setBookingLink] = useState('');
  const [ownerWhatsApp, setOwnerWhatsApp] = useState('');
  const [companyProfileText, setCompanyProfileText] = useState('');
  const [outreachMode, setOutreachMode] = useState<'REVIEW_BEFORE_SEND' | 'AUTO_SEND'>(
    'REVIEW_BEFORE_SEND',
  );
  const [autoReplyMode, setAutoReplyMode] = useState<'DRAFT_FOR_APPROVAL' | 'AUTO_REPLY'>(
    'DRAFT_FOR_APPROVAL',
  );
  const [dailyLimit, setDailyLimit] = useState(10);
  const [uploadedFile, setUploadedFile] = useState<{
    fileName: string;
    mimeType: string;
    contentBase64: string;
  } | null>(null);

  // No-brochure quick-fill builder state
  const [knowledgeInputMode, setKnowledgeInputMode] = useState<'standard' | 'no-brochure'>(
    'standard',
  );
  const [quickWhatWeSell, setQuickWhatWeSell] = useState('');
  const [quickPricing, setQuickPricing] = useState('');
  const [quickProof, setQuickProof] = useState('');

  // Representative AI Twin catalog + create-form state
  const [twinFaces, setTwinFaces] = useState<TwinFaceOption[]>([]);
  const [twinVoices, setTwinVoices] = useState<TwinVoiceOption[]>([]);
  const [loadingFaces, setLoadingFaces] = useState(false);
  const [twinHourlyRateUsd, setTwinHourlyRateUsd] = useState<number | null>(null);
  const [previewVideo, setPreviewVideo] = useState<{ name: string; url: string } | null>(null);

  const [newTwinEnabled, setNewTwinEnabled] = useState(true);
  const [newTwinFaceId, setNewTwinFaceId] = useState('');
  const [newTwinVoiceId, setNewTwinVoiceId] = useState('');
  const [newTwinMaxMin, setNewTwinMaxMin] = useState(5);

  // Selected campaign AI Twin + targeting edit state
  const [editTwinEnabled, setEditTwinEnabled] = useState(false);
  const [editTwinFaceId, setEditTwinFaceId] = useState('');
  const [editTwinVoiceId, setEditTwinVoiceId] = useState('');
  const [editTwinMaxMin, setEditTwinMaxMin] = useState(5);
  const [editTargetCustomer, setEditTargetCustomer] = useState('');
  const [editTargetRegion, setEditTargetRegion] = useState('');
  const [editOwnerName, setEditOwnerName] = useState('');
  const [editOwnerWhatsApp, setEditOwnerWhatsApp] = useState('');
  const [editCompanyKnowledgeText, setEditCompanyKnowledgeText] = useState('');
  const [editAppendContext, setEditAppendContext] = useState('');
  const [editDailyLimit, setEditDailyLimit] = useState<number>(10);
  const [showManualEmailsBox, setShowManualEmailsBox] = useState(false);
  const [manualEmailsInput, setManualEmailsInput] = useState('');
  const [addingManualLeads, setAddingManualLeads] = useState(false);
  const [editOutreachMode, setEditOutreachMode] = useState<'REVIEW_BEFORE_SEND' | 'AUTO_SEND'>(
    'REVIEW_BEFORE_SEND',
  );
  const [editAutoReplyMode, setEditAutoReplyMode] = useState<'DRAFT_FOR_APPROVAL' | 'AUTO_REPLY'>(
    'DRAFT_FOR_APPROVAL',
  );
  const [editModalCampaignId, setEditModalCampaignId] = useState<string | null>(null);
  const [showTargetingEditor, setShowTargetingEditor] = useState(false);

  // In-app Boss Report Preview Modal
  const [bossReportModal, setBossReportModal] = useState<{
    companyName: string;
    reportText: string;
    sent: boolean;
    ownerWhatsApp?: string;
  } | null>(null);
  const [copiedBossReport, setCopiedBossReport] = useState(false);

  // Leads selection, newly discovered IDs, expand/collapse & draft overrides
  const [selectedLeadIds, setSelectedLeadIds] = useState<Set<string>>(new Set());
  const [newlyDiscoveredIds, setNewlyDiscoveredIds] = useState<Set<string>>(new Set());
  const [expandedLeadIds, setExpandedLeadIds] = useState<Set<string>>(new Set());
  const [draftEdits, setDraftEdits] = useState<
    Record<string, { contactEmail: string; subject: string; body: string }>
  >({});
  const [replyEdits, setReplyEdits] = useState<
    Record<string, { subject: string; body: string }>
  >({});

  // Editable Outreach Kit state
  const [seqEdits, setSeqEdits] = useState<
    Array<{ step: 1 | 2 | 3; delayDays: number; label: string; subject: string; body: string }>
  >([]);
  const [faqEdits, setFaqEdits] = useState<
    Array<{ id: string; question: string; approvedAnswer: string }>
  >([]);
  const [newFaqQ, setNewFaqQ] = useState('');
  const [newFaqA, setNewFaqA] = useState('');

  // In-app Brochure PDF Review Modal
  const [brochureModal, setBrochureModal] = useState<{
    companyName: string;
    fileName: string;
    downloadUrl: string;
    docLabel?: string;
  } | null>(null);
  const [brochurePdfBytes, setBrochurePdfBytes] = useState<ArrayBuffer | null>(null);
  const [brochureLoading, setBrochureLoading] = useState(false);
  const [brochureError, setBrochureError] = useState<string | null>(null);
  const autoPolledCampaignsRef = useRef<Set<string>>(new Set());

  const selectedCampaign = campaigns.find((c) => c.id === selectedId) || null;

  const showInfo = (text: string) => setNotice({ text, tone: 'info' });
  const showError = (text: string) => setNotice({ text, tone: 'error' });

  const openBrochureReviewer = async (campaign: GrowBusinessCampaignItem) => {
    const pdf = campaign.outreachKit?.brochurePdf;
    if (!pdf?.downloadUrl) {
      showError('No Brochure PDF generated for this campaign yet — click Rebuild Kit to generate one.');
      return;
    }
    setBrochureModal({
      companyName: campaign.companyName,
      fileName: pdf.fileName,
      downloadUrl: pdf.downloadUrl,
      docLabel: pdf.docLabel,
    });
    setBrochurePdfBytes(null);
    setBrochureError(null);
    setBrochureLoading(true);
    try {
      const res = await apiFetch(pdf.downloadUrl);
      if (!res.ok) {
        setBrochureError(`Could not load brochure PDF (HTTP ${res.status}).`);
        return;
      }
      const buf = await res.arrayBuffer();
      setBrochurePdfBytes(buf);
    } catch (err: any) {
      setBrochureError(err?.message || 'Failed to fetch brochure PDF.');
    } finally {
      setBrochureLoading(false);
    }
  };

  const loadCampaigns = async (preferId?: string, opts?: { initial?: boolean }) => {
    setLoading(true);
    try {
      const q = userUid ? `?userUid=${encodeURIComponent(userUid)}` : '';
      const res = await apiFetch(`/api/v1/grow-business/campaigns${q}`);
      if (res.ok) {
        const json = await res.json();
        const list: GrowBusinessCampaignItem[] = json.data || [];
        setCampaigns((prev) => {
          if (preferId && !list.some((c) => c.id === preferId)) {
            const localMatch = prev.find((c) => c.id === preferId);
            return localMatch ? [localMatch, ...list] : list;
          }
          return list;
        });
        if (preferId) {
          setSelectedId(preferId);
        } else if (selectedId && list.some((c) => c.id === selectedId)) {
          // keep current selection
        } else {
          setSelectedId(list[0]?.id || null);
        }
        if (opts?.initial && !preferId) {
          setViewMode(list.length === 0 ? 'create' : 'list');
        }
      }
    } finally {
      setLoading(false);
    }
  };

  const loadLeads = async (campaignId: string) => {
    const res = await apiFetch(`/api/v1/grow-business/campaigns/${encodeURIComponent(campaignId)}/leads`);
    if (res.ok) {
      const json = await res.json();
      const rows: GrowBusinessLeadItem[] = json.data || [];
      setLeads(rows);
      const pending = rows
        .filter((l) => l.status === 'PENDING_REVIEW' && l.emailVerificationStatus !== 'UNVERIFIED')
        .map((l) => l.id);
      setSelectedLeadIds(new Set(pending));
    }
  };

  useEffect(() => {
    void loadCampaigns(undefined, { initial: true });
  }, [userUid]);

  useEffect(() => {
    let active = true;
    setLoadingFaces(true);
    const uidQ = userUid ? `?userUid=${encodeURIComponent(userUid)}` : '';
    Promise.all([
      apiFetch(`/api/v1/hire-agent/faces${uidQ}`).then((r) => r.json()).catch(() => null),
      apiFetch(`/api/v1/hire-agent/voices${uidQ}`).then((r) => r.json()).catch(() => null),
      loadOrSeedFirestoreAgents().catch(() => []),
      apiFetch('/api/v1/pricing').then((r) => r.json()).catch(() => null),
    ])
      .then(([facesJson, voicesJson, fsAgents, pricingJson]) => {
        if (!active) return;
        const customFaces: TwinFaceOption[] = Array.isArray(facesJson?.data?.customAvatars)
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
        const stockFaces: TwinFaceOption[] = Array.isArray(facesJson?.data?.stockFaces)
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
        const merged = [...customFaces, ...stockFaces];
        setTwinFaces(merged);
        if (merged.length > 0 && !newTwinFaceId) {
          setNewTwinFaceId(merged[0]!.faceId);
        }

        const clonedVoices: TwinVoiceOption[] = Array.isArray(voicesJson?.data?.clonedVoices)
          ? voicesJson.data.clonedVoices.map((v: any) => ({
              voiceId: String(v.voiceId || v.id),
              voiceName: `${v.voiceName || v.name || 'Cloned Voice'} (Your Cloned Voice)`,
              sourceAudioUrl: String(v.sourceAudioUrl || ''),
              isCustom: true,
            }))
          : [];
        const stockVoices: TwinVoiceOption[] = Array.isArray(voicesJson?.data?.stockVoices)
          ? voicesJson.data.stockVoices.map((v: any) => ({
              voiceId: String(v.voiceId || v.id),
              voiceName: String(v.voiceName || v.name || 'Voice'),
              sourceAudioUrl: String(v.previewAudioUrl || v.sourceAudioUrl || ''),
              isCustom: false,
            }))
          : [];
        setTwinVoices([...clonedVoices, ...stockVoices]);

        const fsMeeting = Array.isArray(fsAgents)
          ? fsAgents.find((a: any) => a.agentType === 'MEETING_AGENT')
          : null;
        if (fsMeeting && typeof fsMeeting.costPerSubmissionCents === 'number') {
          setTwinHourlyRateUsd(fsMeeting.costPerSubmissionCents / 100);
        } else if (typeof pricingJson?.data?.tavusHourlyRateUsd === 'number') {
          setTwinHourlyRateUsd(pricingJson.data.tavusHourlyRateUsd);
        }
      })
      .finally(() => {
        if (active) setLoadingFaces(false);
      });
    return () => {
      active = false;
    };
  }, [userUid]);

  useEffect(() => {
    if (selectedCampaign) {
      void loadLeads(selectedCampaign.id);
      setSeqEdits(selectedCampaign.outreachKit?.emailSequence || []);
      setFaqEdits(selectedCampaign.outreachKit?.faqRules || []);
      setEditTwinEnabled(Boolean(selectedCampaign.representativeTwinEnabled));
      setEditTwinFaceId(selectedCampaign.representativeFaceId || twinFaces[0]?.faceId || '');
      setEditTwinVoiceId(selectedCampaign.representativeVoiceId || '');
      setEditTwinMaxMin(selectedCampaign.representativeMaxMinutesPerCall || 5);
      setEditTargetCustomer(selectedCampaign.targetCustomer || '');
      setEditTargetRegion(selectedCampaign.targetRegion || '');
      setEditOwnerName(selectedCampaign.ownerName || '');
      setEditOwnerWhatsApp(selectedCampaign.ownerWhatsApp || '');
      setEditCompanyKnowledgeText(selectedCampaign.companyKnowledgeText || '');
      setEditAppendContext('');
      setEditDailyLimit(selectedCampaign.dailyLimit || 10);
      setEditOutreachMode(selectedCampaign.outreachMode || 'REVIEW_BEFORE_SEND');
      setEditAutoReplyMode(selectedCampaign.autoReplyMode || 'DRAFT_FOR_APPROVAL');
      setShowTargetingEditor(false);
    } else {
      setLeads([]);
    }
  }, [
    selectedCampaign?.id,
    selectedCampaign?.representativeTwinEnabled,
    selectedCampaign?.representativeFaceId,
    selectedCampaign?.targetCustomer,
    selectedCampaign?.targetRegion,
    selectedCampaign?.ownerName,
    selectedCampaign?.ownerWhatsApp,
    selectedCampaign?.dailyLimit,
    selectedCampaign?.outreachMode,
    selectedCampaign?.autoReplyMode,
  ]);

  // Automatically check IMAP once when opening a campaign with sent emails or switching to Inbox
  useEffect(() => {
    if (viewMode !== 'detail' || !selectedCampaign) return;
    if (selectedCampaign.stats.emailsSent <= 0 && activeTab !== 'inbox') return;
    const key = `${selectedCampaign.id}:${activeTab === 'inbox' ? 'inbox' : 'init'}`;
    if (autoPolledCampaignsRef.current.has(key)) return;
    autoPolledCampaignsRef.current.add(key);
    void handlePollInbox({ silent: activeTab !== 'inbox' });
  }, [viewMode, selectedCampaign?.id, activeTab]);

  const handleFilePick = async (file: File | null) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1]! : dataUrl;
      setUploadedFile({
        fileName: file.name,
        mimeType: file.type || 'application/octet-stream',
        contentBase64: base64,
      });
    };
    reader.readAsDataURL(file);
  };

  const handleAnalyzeWebsite = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const raw = gateUrlInput.trim() || websiteUrl.trim();
    if (!raw) {
      setNotice({ text: 'Enter your website URL or click "I don\'t have a website".', tone: 'error' });
      return;
    }
    setAnalyzingSite(true);
    setNotice(null);
    try {
      const res = await apiFetch('/api/v1/grow-business/analyze-website', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ websiteUrl: raw }),
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.ok && json.data) {
        const d = json.data;
        if (d.websiteUrl) setWebsiteUrl(d.websiteUrl);
        if (d.companyName) setCompanyName(d.companyName);
        if (d.targetCustomer) setTargetCustomer(d.targetCustomer);
        if (d.targetRegion) setTargetRegion(d.targetRegion);
        setCompanyProfileText(d.whatWeSell || '');
        setQuickWhatWeSell(d.whatWeSell || '');
        setQuickPricing(d.pricingSummary || '');
        setQuickProof(d.proofPoints || '');
        setCreateStep('form');
        setNotice({
          text: 'Website analyzed! Your company details and 3-step brochure prompts are pre-filled below.',
          tone: 'info',
        });
      } else {
        setWebsiteUrl(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
        setCreateStep('form');
        setNotice({
          text: 'Could not read that site automatically — fill in your details below to continue.',
          tone: 'info',
        });
      }
    } catch {
      setWebsiteUrl(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
      setCreateStep('form');
    } finally {
      setAnalyzingSite(false);
    }
  };

  const handleCreateCampaign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!companyName.trim() || !targetCustomer.trim()) {
      showError('Please enter your company name and ideal target customer.');
      return;
    }
    setBusyAction('create');
    setCreateProgress({
      step: 0,
      phase: 'Starting Nexora AI Agent',
      detail: `Initializing campaign for ${companyName.trim()}...`,
      percent: 8,
    });
    setNotice(null);
    const composedProfileText =
      knowledgeInputMode === 'no-brochure'
        ? [
            quickWhatWeSell.trim() ? `What We Offer: ${quickWhatWeSell.trim()}` : '',
            quickPricing.trim() ? `Pricing / Packages: ${quickPricing.trim()}` : '',
            quickProof.trim() ? `Why Clients Choose Us / Results: ${quickProof.trim()}` : '',
          ]
            .filter(Boolean)
            .join('\n') || companyProfileText.trim()
        : companyProfileText.trim();

    const selectedFace = twinFaces.find((f) => f.faceId === newTwinFaceId);
    const selectedVoice = twinVoices.find((v) => v.voiceId === newTwinVoiceId);

    try {
      const res = await apiFetch('/api/v1/grow-business/campaigns', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userUid: userUid || 'guest-user',
          ownerName: senderName.trim() || companyName.trim(),
          ownerEmail: userEmail || 'owner@company.com',
          ownerWhatsApp: ownerWhatsApp.trim() || undefined,
          companyName: companyName.trim(),
          websiteUrl: websiteUrl.trim() || undefined,
          companyProfileText: composedProfileText || undefined,
          uploadedFile: uploadedFile || undefined,
          targetCustomer: targetCustomer.trim(),
          targetRegion: targetRegion.trim() || undefined,
          bookingLink: bookingLink.trim() || undefined,
          representativeTwinEnabled: newTwinEnabled,
          representativeFaceId: newTwinEnabled ? selectedFace?.faceId || newTwinFaceId || undefined : undefined,
          representativeFaceName: newTwinEnabled ? selectedFace?.faceName || userName || undefined : undefined,
          representativeFaceThumbnailUrl: newTwinEnabled ? selectedFace?.thumbnailImageUrl || undefined : undefined,
          representativeVoiceId: newTwinEnabled ? selectedVoice?.voiceId || newTwinVoiceId || undefined : undefined,
          representativeVoiceName: newTwinEnabled ? selectedVoice?.voiceName || undefined : undefined,
          representativeMaxMinutesPerCall: newTwinMaxMin,
          outreachMode,
          autoReplyMode,
          dailyLimit,
          async: true,
        }),
      });
      const json = await res.json().catch(() => null);
      let created: GrowBusinessCampaignItem | null = null;

      if (res.ok && json?.async && json?.jobId) {
        const jobId = String(json.jobId);
        for (let attempt = 0; attempt < 150; attempt += 1) {
          await new Promise((resolve) => window.setTimeout(resolve, 750));
          const pollRes = await apiFetch(`/api/v1/grow-business/campaigns/jobs/${encodeURIComponent(jobId)}`);
          const pollJson = await pollRes.json().catch(() => null);
          if (!pollRes.ok || !pollJson?.ok) continue;
          if (pollJson.phase) {
            setCreateProgress({
              step: Number(pollJson.step ?? 0),
              phase: String(pollJson.phase),
              detail: String(pollJson.detail || ''),
              percent: Number(pollJson.percent ?? 15),
            });
          }
          if (pollJson.status === 'DONE' && pollJson.data) {
            created = pollJson.data as GrowBusinessCampaignItem;
            break;
          }
          if (pollJson.status === 'ERROR') {
            throw new Error(pollJson.error || 'Could not create campaign.');
          }
        }
      } else if (res.ok && json?.data) {
        created = json.data as GrowBusinessCampaignItem;
      } else {
        showError(json?.error?.message || json?.error || `Could not create campaign (HTTP ${res.status}).`);
      }

      if (created) {
        setCampaigns((prev) => [created!, ...prev.filter((c) => c.id !== created!.id)]);
        setSelectedId(created.id);
        setNewlyDiscoveredIds(new Set());
        setCompanyName('');
        setWebsiteUrl('');
        setTargetCustomer('');
        setCompanyProfileText('');
        setQuickWhatWeSell('');
        setQuickPricing('');
        setQuickProof('');
        setUploadedFile(null);
        setViewMode('detail');
        setActiveTab('kit');
        showInfo(`Created "${created.companyName}" Outreach Kit, AI Twin Sales Room, and 2-Page Brochure PDF.`);
      }
    } catch (err: any) {
      showError(err?.message || 'Network error while creating campaign.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteCampaign = async (campaign: GrowBusinessCampaignItem) => {
    setBusyAction(`delete-${campaign.id}`);
    try {
      const res = await apiFetch(`/api/v1/grow-business/campaigns/${encodeURIComponent(campaign.id)}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        const remaining = campaigns.filter((c) => c.id !== campaign.id);
        setCampaigns(remaining);
        if (selectedId === campaign.id) {
          setSelectedId(remaining[0]?.id || null);
          setViewMode('list');
        }
        showInfo(`Deleted campaign "${campaign.companyName}".`);
      } else {
        showError('Failed to delete campaign.');
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleDiscoverLeads = async () => {
    if (!selectedCampaign) return;
    setBusyAction('discover');
    setNotice(null);
    setActiveTab('pending');
    try {
      const res = await apiFetch(
        `/api/v1/grow-business/campaigns/${encodeURIComponent(selectedCampaign.id)}/discover`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ limit: selectedCampaign.dailyLimit, async: true }),
        },
      );
      let json = await res.json().catch(() => null);
      if (!res.ok) {
        showError(json?.error || `Lead discovery failed (HTTP ${res.status}).`);
        return;
      }

      if (json?.async && json?.jobId) {
        const jobId = String(json.jobId);
        const deadline = Date.now() + 240_000;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 2500));
          const pollRes = await apiFetch(
            `/api/v1/grow-business/campaigns/${encodeURIComponent(selectedCampaign.id)}/discover/${encodeURIComponent(jobId)}`,
          );
          const pollJson = await pollRes.json().catch(() => null);
          if (!pollRes.ok) {
            showError(pollJson?.error || `Lead discovery failed (HTTP ${pollRes.status}).`);
            return;
          }
          if (pollJson?.status === 'DONE') {
            json = pollJson;
            break;
          }
          if (pollJson?.status === 'ERROR') {
            showError(pollJson?.error || 'Lead discovery failed.');
            return;
          }
        }
        if (json?.status === 'RUNNING') {
          await Promise.all([loadCampaigns(selectedCampaign.id), loadLeads(selectedCampaign.id)]);
          showInfo('Lead discovery is still running in the background — click Refresh Leads in a moment.');
          return;
        }
      }

      const freshRows: Array<any> = Array.isArray(json?.data?.discovered) ? json.data.discovered : [];
      const freshIds = new Set<string>(freshRows.map((d: any) => String(d.id)));
      setNewlyDiscoveredIds(freshIds);
      if (freshIds.size > 0) {
        const firstNewId =
          freshRows.find((d: any) => d.emailVerificationStatus === 'UNVERIFIED')?.id ||
          Array.from(freshIds)[0]!;
        setExpandedLeadIds(new Set([String(firstNewId)]));
      }

      await Promise.all([loadCampaigns(selectedCampaign.id), loadLeads(selectedCampaign.id)]);

      if (json?.data?.autoSentCount > 0 && freshIds.size === json.data.autoSentCount) {
        setActiveTab('sent');
      } else {
        setActiveTab('pending');
      }

      const serverMsg = json?.data?.message;
      if (freshIds.size > 0) {
        showInfo(serverMsg || `Discovered ${freshIds.size} new verified B2B lead(s) in Pending Review.`);
      } else {
        showError(
          serverMsg ||
            'No new verified leads found right now. Try broadening Target Customer to 2–4 keywords.',
        );
      }
    } catch (err: any) {
      showError(err?.message || 'Lead discovery request failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleApproveAndSend = async () => {
    if (!selectedCampaign || selectedLeadIds.size === 0) return;
    setBusyAction('approve');
    setNotice(null);
    try {
      const res = await apiFetch(
        `/api/v1/grow-business/campaigns/${encodeURIComponent(selectedCampaign.id)}/leads/approve`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            leadIds: Array.from(selectedLeadIds),
            overrides: draftEdits,
          }),
        },
      );
      const json = await res.json().catch(() => null);
      if (res.ok) {
        setNewlyDiscoveredIds(new Set());
        await Promise.all([loadCampaigns(selectedCampaign.id), loadLeads(selectedCampaign.id)]);
        const sentCount = json?.data?.sentCount || 0;
        const errors: string[] = json?.data?.errors || [];
        if (errors.length > 0 && sentCount === 0) {
          showError(`Email dispatch failed: ${errors.join('; ')}`);
        } else {
          showInfo(`Sent ${sentCount} personalized outreach email(s) with 2-page brochure attached.`);
        }
      } else {
        showError(json?.error || `Failed to send outreach emails (HTTP ${res.status}).`);
      }
    } catch (err: any) {
      showError(err?.message || 'Network error while sending emails.');
    } finally {
      setBusyAction(null);
    }
  };

  const openEditSettingsModal = (campaign: GrowBusinessCampaignItem) => {
    setEditModalCampaignId(campaign.id);
    setEditTargetCustomer(campaign.targetCustomer || '');
    setEditTargetRegion(campaign.targetRegion || '');
    setEditOwnerName(campaign.ownerName || '');
    setEditOwnerWhatsApp(campaign.ownerWhatsApp || '');
    setEditCompanyKnowledgeText(campaign.companyKnowledgeText || '');
    setEditAppendContext('');
    setEditDailyLimit(campaign.dailyLimit || 10);
    setEditOutreachMode(campaign.outreachMode || 'REVIEW_BEFORE_SEND');
    setEditAutoReplyMode(campaign.autoReplyMode || 'DRAFT_FOR_APPROVAL');
    setShowTargetingEditor(true);
  };

  const handleSaveTargeting = async (
    e?: React.FormEvent,
    opts?: { regenerateKit?: boolean },
  ) => {
    if (e) e.preventDefault();
    const targetId = editModalCampaignId || selectedCampaign?.id;
    if (!targetId) return;
    if (!editTargetCustomer.trim()) {
      showError('Please enter an Ideal Target Customer before saving.');
      return;
    }
    await handleSaveKitAndModes(
      {
        targetCustomer: editTargetCustomer.trim(),
        targetRegion: editTargetRegion.trim(),
        ownerName: editOwnerName.trim() || undefined,
        ownerWhatsApp: editOwnerWhatsApp.trim(),
        companyKnowledgeText: editCompanyKnowledgeText.trim() || undefined,
        appendContext: editAppendContext.trim() || undefined,
        regenerateKit: Boolean(opts?.regenerateKit),
        dailyLimit: Math.max(1, Math.min(50, Math.round(editDailyLimit || 10))),
        outreachMode: editOutreachMode,
        autoReplyMode: editAutoReplyMode,
      },
      targetId,
    );
    setEditAppendContext('');
    setDraftEdits({});
    setShowTargetingEditor(false);
    setEditModalCampaignId(null);
  };

  const handleAddManualLeads = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!selectedCampaign) return;
    if (!manualEmailsInput.trim()) {
      showError('Please enter at least one email address.');
      return;
    }
    setAddingManualLeads(true);
    setNotice(null);
    try {
      const res = await apiFetch(
        `/api/v1/grow-business/campaigns/${encodeURIComponent(selectedCampaign.id)}/leads/manual`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rawEmails: manualEmailsInput }),
        },
      );
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        showError(json?.error || 'Failed to add target email(s).');
        return;
      }
      const data = json?.data || {};
      const addedList: Array<any> = Array.isArray(data.added) ? data.added : [];
      if (addedList.length > 0) {
        setNewlyDiscoveredIds(new Set(addedList.map((l: any) => String(l.id))));
        setExpandedLeadIds(new Set([String(addedList[0].id)]));
      }
      await Promise.all([loadCampaigns(selectedCampaign.id), loadLeads(selectedCampaign.id)]);
      setManualEmailsInput('');
      setShowManualEmailsBox(false);
      if (addedList.length > 0) {
        showInfo(data.message || `Added ${addedList.length} target lead(s).`);
      } else {
        showError(data.message || 'No new valid email addresses were added.');
      }
    } catch (err: any) {
      showError(err?.message || 'Network error while adding target emails.');
    } finally {
      setAddingManualLeads(false);
    }
  };

  const handlePollInbox = async (opts?: { silent?: boolean }) => {
    if (!selectedCampaign) return;
    if (!opts?.silent) {
      setBusyAction('poll');
      setNotice(null);
    }
    try {
      const res = await apiFetch(
        `/api/v1/grow-business/campaigns/${encodeURIComponent(selectedCampaign.id)}/poll-inbox`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
      );
      const json = await res.json().catch(() => null);
      if (res.ok) {
        await Promise.all([loadCampaigns(selectedCampaign.id), loadLeads(selectedCampaign.id)]);
        if (!opts?.silent) setActiveTab('inbox');
        const d = json?.data || {};
        if (d.imapError) {
          showError(`IMAP check failed: ${d.imapError}`);
        } else if (!opts?.silent || (d.repliesProcessed || 0) > 0 || (d.refundedCount || 0) > 0) {
          const refundPart =
            (d.refundedCount || 0) > 0
              ? ` · Refunded $${((d.refundedCents || 0) / 100).toFixed(2)} for ${d.refundedCount} bounced email(s).`
              : '';
          showInfo(
            `Inbox checked: ${d.repliesProcessed || 0} new reply(ies), ${d.autoRepliedCount || 0} auto-sent, ${d.draftedReplyCount || 0} queued for approval${refundPart}`,
          );
        }
      } else if (!opts?.silent) {
        showError(json?.error || `Inbox check failed (HTTP ${res.status}).`);
      }
    } finally {
      if (!opts?.silent) setBusyAction(null);
    }
  };

  const handleApproveReply = async (leadId: string) => {
    if (!selectedCampaign) return;
    setBusyAction(`reply-${leadId}`);
    try {
      const ov = replyEdits[leadId];
      const res = await apiFetch(
        `/api/v1/grow-business/campaigns/${encodeURIComponent(selectedCampaign.id)}/leads/${encodeURIComponent(leadId)}/approve-reply`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(ov || {}),
        },
      );
      if (res.ok) {
        await Promise.all([loadCampaigns(selectedCampaign.id), loadLeads(selectedCampaign.id)]);
        showInfo('Approved reply dispatched and logged.');
      } else {
        showError('Failed to send reply.');
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleSendWhatsAppReport = async () => {
    if (!selectedCampaign) return;
    setBusyAction('report');
    setCopiedBossReport(false);
    try {
      const res = await apiFetch(
        `/api/v1/grow-business/campaigns/${encodeURIComponent(selectedCampaign.id)}/whatsapp-report`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
      );
      const json = await res.json().catch(() => null);
      if (res.ok && json?.data) {
        const sent = Boolean(json.data.sent);
        const reportText = String(json.data.reportText || '');
        setBossReportModal({
          companyName: selectedCampaign.companyName,
          reportText,
          sent,
          ownerWhatsApp: selectedCampaign.ownerWhatsApp,
        });
        showInfo(
          sent
            ? `Daily Boss Report generated & sent to WhatsApp (${selectedCampaign.ownerWhatsApp}).`
            : 'Generated Daily Boss Report (add your WhatsApp number in Campaign Settings to auto-deliver).',
        );
      } else {
        showError(json?.error || `Could not generate Boss Report (HTTP ${res.status}).`);
      }
    } catch (err: any) {
      showError(err?.message || 'Failed to generate Boss Report.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveKitAndModes = async (
    patch: Record<string, any>,
    targetCampaignId?: string,
  ) => {
    const campaignId = targetCampaignId || selectedCampaign?.id;
    if (!campaignId) return;
    setBusyAction('save-kit');
    try {
      const res = await apiFetch(
        `/api/v1/grow-business/campaigns/${encodeURIComponent(campaignId)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        },
      );
      if (res.ok) {
        await Promise.all([
          loadCampaigns(selectedCampaign?.id || campaignId),
          loadLeads(selectedCampaign?.id || campaignId),
        ]);
        showInfo('Campaign context, rules & outreach kit saved.');
      } else {
        showError('Could not save campaign changes.');
      }
    } finally {
      setBusyAction(null);
    }
  };

  const toggleExpandedLead = (leadId: string) => {
    setExpandedLeadIds((prev) => {
      const next = new Set(prev);
      if (next.has(leadId)) next.delete(leadId);
      else next.add(leadId);
      return next;
    });
  };

  const pendingLeads = leads
    .filter((l) => l.status === 'PENDING_REVIEW')
    .sort((a, b) => {
      const aNew = newlyDiscoveredIds.has(a.id) ? 1 : 0;
      const bNew = newlyDiscoveredIds.has(b.id) ? 1 : 0;
      return bNew - aNew;
    });
  const sentPipelineLeads = leads.filter((l) => l.status !== 'PENDING_REVIEW');
  const inboxLeads = leads.filter(
    (l) => l.pendingReplyDraft || l.thread.some((t) => t.direction === 'INBOUND'),
  );

  const renderRepresentativeTwinSelector = (opts: {
    enabled: boolean;
    onToggleEnabled: (next: boolean) => void;
    faceId: string;
    onSelectFace: (face: TwinFaceOption) => void;
    voiceId: string;
    onSelectVoice: (nextVoiceId: string) => void;
    maxMinutes: number;
    onChangeMaxMinutes: (next: number) => void;
    salesRoomUrl?: string;
    footerAction?: React.ReactNode;
  }) => (
    <div
      style={{
        padding: '16px',
        borderRadius: '14px',
        background: 'linear-gradient(135deg, rgba(99,102,241,0.12), rgba(16,185,129,0.08))',
        border: '1px solid rgba(129,140,248,0.35)',
        display: 'flex',
        flexDirection: 'column',
        gap: '12px',
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '12px',
          flexWrap: 'wrap',
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13.5px', fontWeight: 800, color: '#fff' }}>
            <Video className="w-4 h-4 text-indigo-300" />
            <span>Representative AI Twin (Live Video Sales Room)</span>
          </div>
          <p style={{ fontSize: '11.5px', color: '#cbd5e1', margin: '4px 0 0', lineHeight: 1.45 }}>
            Choose an AI Representative just like Pitch Studio. When enabled, outbound emails automatically invite prospects:{' '}
            <em>&ldquo;If you are ready to hear more, please click the meeting link below...&rdquo;</em> — bringing them to Nexora AI where your selected AI Twin explains &amp; sells your product live.
          </p>
        </div>

        <label
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '8px',
            padding: '6px 12px',
            borderRadius: '999px',
            background: opts.enabled ? 'rgba(16,185,129,0.2)' : 'rgba(255,255,255,0.06)',
            border: opts.enabled
              ? '1px solid rgba(16,185,129,0.5)'
              : '1px solid rgba(255,255,255,0.15)',
            color: opts.enabled ? '#6ee7b7' : '#cbd5e1',
            fontSize: '12px',
            fontWeight: 700,
            cursor: 'pointer',
          }}
        >
          <input
            type="checkbox"
            checked={opts.enabled}
            onChange={(e) => opts.onToggleEnabled(e.target.checked)}
          />
          {opts.enabled ? 'AI Twin Sales Room ON' : 'AI Twin OFF'}
        </label>
      </div>

      {opts.enabled && (
        <>
          <div
            style={{
              padding: '9px 12px',
              borderRadius: '9px',
              background: 'rgba(245,158,11,0.12)',
              border: '1px solid rgba(251,191,36,0.32)',
              color: '#fde68a',
              fontSize: '11.5px',
              lineHeight: 1.45,
            }}
          >
            <strong>Billing &amp; Protection Notice:</strong> Live video sessions with prospects bill your credit wallet at{' '}
            <strong>
              {twinHourlyRateUsd !== null ? `$${twinHourlyRateUsd.toFixed(2)}/hr` : 'the active hourly rate'}
            </strong>{' '}
            (pro-rated per minute), while text/voice Sales Room Q&amp;A is included free. Calls auto-end at your minute limit or when the conversation wraps up.
          </div>

          {opts.salesRoomUrl && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '10px',
                flexWrap: 'wrap',
                padding: '10px 12px',
                borderRadius: '10px',
                background: 'rgba(2, 6, 23, 0.72)',
                border: '1px solid rgba(56, 189, 248, 0.3)',
              }}
            >
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontSize: '11px', fontWeight: 700, color: '#7dd3fc' }}>
                  Generated Prospect Meeting Link (Auto-inserted into Outreach Emails &amp; Brochure)
                </div>
                <div
                  style={{
                    fontSize: '12px',
                    color: '#e2e8f0',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    marginTop: '2px',
                  }}
                >
                  {opts.salesRoomUrl}
                </div>
              </div>
              <div style={{ display: 'flex', gap: '8px', flexShrink: 0 }}>
                <button
                  type="button"
                  onClick={() => {
                    if (typeof navigator !== 'undefined' && navigator.clipboard) {
                      void navigator.clipboard.writeText(opts.salesRoomUrl!);
                      showInfo('Copied Sales Meeting Room link to clipboard.');
                    }
                  }}
                  style={secondaryBtnStyle}
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copy Link</span>
                </button>
                <a
                  href={opts.salesRoomUrl}
                  target="_blank"
                  rel="noreferrer"
                  style={{ ...primaryBtnStyle, textDecoration: 'none' }}
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>Preview Sales Room</span>
                </a>
              </div>
            </div>
          )}

          {/* Max Call Duration */}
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
            }}
          >
            <div>
              <div style={{ fontSize: '12px', fontWeight: 800, color: '#fff' }}>
                Max Video Call Duration Per Prospect
              </div>
              <div style={{ fontSize: '11px', color: '#94a3b8', marginTop: '2px' }}>
                Auto-ends call at limit to protect your credits
                {twinHourlyRateUsd !== null && (
                  <strong style={{ color: '#6ee7b7', marginLeft: '6px' }}>
                    (Max ~${((twinHourlyRateUsd / 60) * opts.maxMinutes).toFixed(2)} / call)
                  </strong>
                )}
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
              {[2, 5, 10, 15].map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => opts.onChangeMaxMinutes(m)}
                  style={{
                    padding: '5px 10px',
                    borderRadius: '8px',
                    fontSize: '11.5px',
                    fontWeight: 800,
                    cursor: 'pointer',
                    border:
                      opts.maxMinutes === m
                        ? '1px solid #34d399'
                        : '1px solid rgba(255,255,255,0.12)',
                    background:
                      opts.maxMinutes === m ? 'rgba(16,185,129,0.2)' : 'rgba(255,255,255,0.05)',
                    color: opts.maxMinutes === m ? '#6ee7b7' : '#cbd5e1',
                  }}
                >
                  {m}m
                </button>
              ))}
            </div>
          </div>

          {/* Face Grid */}
          <div>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: '8px',
                flexWrap: 'wrap',
                gap: '8px',
              }}
            >
              <span style={{ fontSize: '11.5px', fontWeight: 700, color: '#cbd5e1' }}>
                Select Your Representative AI Twin Face ({twinFaces.length} from Get an AI Agent)
              </span>
              <a
                href="/hire-agent"
                target="_blank"
                rel="noopener noreferrer"
                style={{ fontSize: '11px', color: '#7dd3fc', fontWeight: 700, textDecoration: 'underline' }}
              >
                + Train Your Own Face or Clone Voice in Get an AI Agent →
              </a>
            </div>

            {loadingFaces ? (
              <div style={{ fontSize: '12px', color: '#94a3b8', padding: '10px 0' }}>
                Loading faces &amp; voices...
              </div>
            ) : (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(135px, 1fr))',
                  gap: '10px',
                  maxHeight: '240px',
                  overflowY: 'auto',
                  padding: '4px 2px',
                }}
              >
                {twinFaces.map((f) => {
                  const selected = opts.faceId === f.faceId;
                  return (
                    <div
                      key={f.faceId}
                      onClick={() => opts.onSelectFace(f)}
                      style={{
                        borderRadius: '12px',
                        overflow: 'hidden',
                        background: selected ? 'rgba(99,102,241,0.22)' : 'rgba(15, 23, 42, 0.8)',
                        border: selected
                          ? '2px solid #34d399'
                          : '1px solid rgba(255,255,255,0.1)',
                        cursor: 'pointer',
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
                              setPreviewVideo({ name: f.faceName, url: f.thumbnailVideoUrl! });
                            }}
                            style={{
                              position: 'absolute',
                              right: '6px',
                              bottom: '6px',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px',
                              padding: '3px 8px',
                              borderRadius: '999px',
                              border: '1px solid rgba(52,211,153,0.45)',
                              background: 'rgba(2, 6, 23, 0.85)',
                              color: '#6ee7b7',
                              fontSize: '10px',
                              fontWeight: 800,
                              cursor: 'pointer',
                            }}
                          >
                            <Play size={10} /> Preview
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
                        <div
                          style={{
                            fontSize: '11.5px',
                            fontWeight: 700,
                            color: '#f8fafc',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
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

          {/* Voice Picker */}
          <div style={{ display: 'flex', gap: '10px', alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <label style={{ flex: 1, minWidth: '220px', fontSize: '11px', fontWeight: 700, color: '#94a3b8' }}>
              Voice (Stock or Your Cloned Voice)
              <select
                value={opts.voiceId}
                onChange={(e) => opts.onSelectVoice(e.target.value)}
                style={{ ...inputStyle, marginTop: '5px' }}
              >
                <option value="">Default Face Voice</option>
                {twinVoices.map((v) => (
                  <option key={v.voiceId} value={v.voiceId}>
                    {v.voiceName}
                  </option>
                ))}
              </select>
            </label>
            {(() => {
              const activeV = twinVoices.find((v) => v.voiceId === opts.voiceId);
              if (!activeV?.sourceAudioUrl) return null;
              return (
                <button
                  type="button"
                  onClick={() => {
                    const a = new Audio(activeV.sourceAudioUrl);
                    void a.play().catch(() => undefined);
                  }}
                  style={secondaryBtnStyle}
                >
                  <Volume2 className="w-3.5 h-3.5" />
                  <span>Listen Voice</span>
                </button>
              );
            })()}
            {opts.footerAction}
          </div>
        </>
      )}
    </div>
  );

  return (
    <div
      style={{
        flex: 1,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        background: '#0b0f19',
        color: '#f8fafc',
        overflow: 'hidden',
      }}
    >
      {/* Top Bar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '13px 22px',
          borderBottom: '1px solid rgba(148, 163, 184, 0.14)',
          background: 'rgba(15, 23, 42, 0.88)',
          gap: '12px',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
          {viewMode !== 'list' && campaigns.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setViewMode('list');
                setNotice(null);
              }}
              style={secondaryBtnStyle}
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>All Campaigns ({campaigns.length})</span>
            </button>
          )}
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div
              style={{
                width: '34px',
                height: '34px',
                borderRadius: '10px',
                background: 'linear-gradient(135deg, rgba(16,185,129,0.25), rgba(14,165,233,0.25))',
                border: '1px solid rgba(16, 185, 129, 0.4)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <TrendingUp className="w-4 h-4 text-emerald-400" />
            </div>
            <div>
              <div style={{ fontSize: '15px', fontWeight: 800, color: '#ffffff' }}>
                {viewMode === 'create'
                  ? 'New Business Growth Campaign'
                  : viewMode === 'detail' && selectedCampaign
                    ? selectedCampaign.companyName
                    : 'Grow My Business — AI Sales & Marketing'}
              </div>
              <div style={{ fontSize: '11.5px', color: '#94a3b8' }}>
                {viewMode === 'detail' && selectedCampaign
                  ? `${selectedCampaign.targetCustomer}${selectedCampaign.targetRegion ? ` · ${selectedCampaign.targetRegion}` : ''}`
                  : 'Lead Discovery • 2-Page Brochure • AI Twin Sales Room • Inbox Auto-Reply'}
              </div>
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          {viewMode === 'detail' && campaigns.length > 1 && selectedCampaign && (
            <select
              value={selectedCampaign.id}
              onChange={(e) => {
                setSelectedId(e.target.value);
                setNewlyDiscoveredIds(new Set());
                setExpandedLeadIds(new Set());
                setActiveTab('pending');
              }}
              style={{ ...inputStyle, width: 'auto', minWidth: '170px', fontSize: '12px' }}
              title="Switch active campaign"
            >
              {campaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.companyName} ({c.status})
                </option>
              ))}
            </select>
          )}
          {viewMode !== 'create' && (
            <button
              type="button"
              onClick={() => {
                setCreateStep('website-gate');
                setViewMode('create');
                setNotice(null);
              }}
              style={primaryBtnStyle}
            >
              <Plus className="w-4 h-4" />
              <span>New Campaign</span>
            </button>
          )}
          <button type="button" onClick={onClose} style={secondaryBtnStyle}>
            <X className="w-4 h-4" />
            <span>Back to Chat</span>
          </button>
        </div>
      </div>

      {/* Persistent Notice Banner (Always Visible Outside Scroll Container) */}
      {notice && (
        <div
          style={{
            padding: '10px 22px',
            background:
              notice.tone === 'error' ? 'rgba(239, 68, 68, 0.16)' : 'rgba(16, 185, 129, 0.15)',
            borderBottom:
              notice.tone === 'error'
                ? '1px solid rgba(248, 113, 113, 0.35)'
                : '1px solid rgba(16, 185, 129, 0.35)',
            color: notice.tone === 'error' ? '#fca5a5' : '#a7f3d0',
            fontSize: '12.5px',
            fontWeight: 600,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '12px',
          }}
        >
          <span>{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            style={{
              background: 'transparent',
              border: 'none',
              color: notice.tone === 'error' ? '#fca5a5' : '#a7f3d0',
              cursor: 'pointer',
              fontSize: '16px',
              lineHeight: 1,
            }}
          >
            ×
          </button>
        </div>
      )}

      {/* Main Scrollable Screen */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          padding: '20px 22px',
          display: 'flex',
          flexDirection: 'column',
          gap: '16px',
        }}
      >
        {/* SCREEN 1: CAMPAIGNS DIRECTORY */}
        {viewMode === 'list' && (
          <>
            {loading && campaigns.length === 0 ? (
              <div style={{ color: '#94a3b8', fontSize: '13px' }}>Loading campaigns...</div>
            ) : campaigns.length === 0 ? (
              <div style={{ ...cardStyle, textAlign: 'center', padding: '36px 20px' }}>
                <div style={{ fontSize: '16px', fontWeight: 800, color: '#fff', marginBottom: '6px' }}>
                  No Business Growth Campaigns Yet
                </div>
                <p style={{ fontSize: '13px', color: '#94a3b8', maxWidth: '480px', margin: '0 auto 16px' }}>
                  Launch an autonomous AI Sales &amp; Marketing Agent with its own 2-page Brochure PDF, personalized B2B outreach, and a live Representative AI Twin Sales Room.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setCreateStep('website-gate');
                    setViewMode('create');
                  }}
                  style={primaryBtnStyle}
                >
                  <Plus className="w-4 h-4" />
                  <span>Create Your First Campaign</span>
                </button>
              </div>
            ) : (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 320px), 1fr))',
                  gap: '14px',
                }}
              >
                {campaigns.map((c) => (
                  <div
                    key={c.id}
                    style={{
                      ...cardStyle,
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'space-between',
                      gap: '12px',
                      borderColor:
                        c.status === 'ACTIVE'
                          ? 'rgba(16, 185, 129, 0.28)'
                          : 'rgba(148, 163, 184, 0.16)',
                    }}
                  >
                    <div>
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'flex-start',
                          gap: '8px',
                        }}
                      >
                        <div>
                          <div style={{ fontSize: '15.5px', fontWeight: 800, color: '#ffffff' }}>
                            {c.companyName}
                          </div>
                          <div style={{ fontSize: '12px', color: '#94a3b8', marginTop: '3px' }}>
                            {c.targetCustomer}
                            {c.targetRegion ? ` · ${c.targetRegion}` : ''}
                          </div>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '5px', flexShrink: 0 }}>
                          <span
                            style={{
                              fontSize: '10.5px',
                              fontWeight: 800,
                              padding: '3px 9px',
                              borderRadius: '999px',
                              background:
                                c.status === 'ACTIVE'
                                  ? 'rgba(16, 185, 129, 0.18)'
                                  : 'rgba(100, 116, 139, 0.22)',
                              color: c.status === 'ACTIVE' ? '#6ee7b7' : '#cbd5e1',
                            }}
                          >
                            {c.status}
                          </span>
                          <span
                            style={{
                              fontSize: '10px',
                              fontWeight: 700,
                              padding: '2px 8px',
                              borderRadius: '999px',
                              background:
                                c.outreachMode === 'AUTO_SEND'
                                  ? 'rgba(14, 165, 233, 0.16)'
                                  : 'rgba(245, 158, 11, 0.15)',
                              border:
                                c.outreachMode === 'AUTO_SEND'
                                  ? '1px solid rgba(56, 189, 248, 0.35)'
                                  : '1px solid rgba(251, 191, 36, 0.3)',
                              color: c.outreachMode === 'AUTO_SEND' ? '#7dd3fc' : '#fde68a',
                            }}
                          >
                            {c.outreachMode === 'AUTO_SEND' ? 'Auto-Send' : 'Review Mode'} · {c.dailyLimit || 10}/day
                          </span>
                        </div>
                      </div>

                      {c.representativeTwinEnabled && (
                        <div
                          style={{
                            marginTop: '10px',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '7px',
                            padding: '4px 10px',
                            borderRadius: '999px',
                            background: 'rgba(99, 102, 241, 0.16)',
                            border: '1px solid rgba(129, 140, 248, 0.35)',
                            color: '#c7d2fe',
                            fontSize: '11px',
                            fontWeight: 700,
                          }}
                        >
                          <Video className="w-3 h-3" />
                          <span>AI Twin: {c.representativeFaceName || c.ownerName}</span>
                        </div>
                      )}

                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: 'repeat(4, 1fr)',
                          gap: '6px',
                          marginTop: '12px',
                        }}
                      >
                        {[
                          ['Pending', c.stats.pendingReview, '#fbbf24'],
                          ['Sent', c.stats.emailsSent, '#10b981'],
                          ['Replies', c.stats.repliesReceived, '#60a5fa'],
                          ['Booked', c.stats.meetingsBooked, '#f472b6'],
                        ].map(([lbl, num, clr]) => (
                          <div
                            key={String(lbl)}
                            style={{
                              background: 'rgba(15, 23, 42, 0.78)',
                              borderRadius: '8px',
                              padding: '7px 8px',
                              textAlign: 'center',
                              border: '1px solid rgba(148, 163, 184, 0.12)',
                            }}
                          >
                            <div style={{ fontSize: '10px', color: '#94a3b8' }}>{lbl}</div>
                            <div style={{ fontSize: '15px', fontWeight: 800, color: String(clr) }}>
                              {num}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '8px',
                        flexWrap: 'wrap',
                        paddingTop: '10px',
                        borderTop: '1px solid rgba(148, 163, 184, 0.12)',
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedId(c.id);
                          setActiveTab(c.stats.pendingReview > 0 ? 'pending' : 'kit');
                          setNewlyDiscoveredIds(new Set());
                          setViewMode('detail');
                          setNotice(null);
                        }}
                        style={primaryBtnStyle}
                      >
                        <span>Open Workspace</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditSettingsModal(c)}
                        style={secondaryBtnStyle}
                        title="Edit outreach mode, daily limit & lead targeting"
                      >
                        <Pencil className="w-3.5 h-3.5 text-sky-400" />
                        <span>Edit Settings</span>
                      </button>
                      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                        {c.outreachKit?.brochurePdf && (
                          <button
                            type="button"
                            onClick={() => void openBrochureReviewer(c)}
                            style={secondaryBtnStyle}
                            title="Review generated 2-Page Brochure PDF"
                          >
                            <Eye className="w-3.5 h-3.5 text-sky-400" />
                            <span>Brochure</span>
                          </button>
                        )}
                        {c.representativeTwinEnabled && c.salesRoomUrl && (
                          <a
                            href={c.salesRoomUrl}
                            target="_blank"
                            rel="noreferrer"
                            style={{ ...secondaryBtnStyle, textDecoration: 'none' }}
                            title="Open live AI Twin Sales Room"
                          >
                            <ExternalLink className="w-3.5 h-3.5 text-indigo-300" />
                          </a>
                        )}
                        <button
                          type="button"
                          disabled={busyAction === `delete-${c.id}`}
                          onClick={() => void handleDeleteCampaign(c)}
                          style={{
                            ...secondaryBtnStyle,
                            padding: '8px 10px',
                            color: '#fca5a5',
                            borderColor: 'rgba(248, 113, 113, 0.25)',
                          }}
                          title="Delete campaign"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {/* SCREEN 2A: INSTANT WEBSITE GATE (EXPLEE-STYLE 1-INPUT START) */}
        {viewMode === 'create' && createStep === 'website-gate' && (
          <form
            onSubmit={(e) => void handleAnalyzeWebsite(e)}
            style={{
              ...cardStyle,
              maxWidth: '580px',
              width: '100%',
              margin: '24px auto',
              padding: '28px',
              borderColor: 'rgba(16, 185, 129, 0.38)',
              display: 'flex',
              flexDirection: 'column',
              gap: '16px',
              textAlign: 'center',
            }}
          >
            <div>
              <div style={{ fontSize: '18px', fontWeight: 800, color: '#ffffff' }}>
                Enter your website to auto-fill your campaign
              </div>
              <div style={{ fontSize: '12.5px', color: '#94a3b8', marginTop: '6px', lineHeight: 1.5 }}>
                Nexora will read your site, pre-fill what you sell, suggest ideal clients, and prepare your 2-page brochure prompts automatically.
              </div>
            </div>

            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <input
                value={gateUrlInput}
                onChange={(e) => setGateUrlInput(e.target.value)}
                placeholder="https://yourcompany.com"
                style={{ ...inputStyle, flex: 1, minWidth: '220px', fontSize: '13.5px', padding: '11px 14px' }}
                autoFocus
              />
              <button
                type="submit"
                disabled={analyzingSite}
                style={{ ...primaryBtnStyle, padding: '11px 18px', fontSize: '13px' }}
              >
                <Search className="w-4 h-4" />
                <span>{analyzingSite ? 'Analyzing...' : 'Search & Auto-Fill'}</span>
              </button>
            </div>

            <div style={{ display: 'flex', justifyContent: 'center', gap: '12px', flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => {
                  setKnowledgeInputMode('no-brochure');
                  setCreateStep('form');
                }}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: '#7dd3fc',
                  fontSize: '12.5px',
                  fontWeight: 700,
                  cursor: 'pointer',
                  textDecoration: 'underline',
                }}
              >
                I don&apos;t have a website
              </button>
              {campaigns.length > 0 && (
                <button
                  type="button"
                  onClick={() => setViewMode('list')}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: '#94a3b8',
                    fontSize: '12.5px',
                    cursor: 'pointer',
                  }}
                >
                  Cancel
                </button>
              )}
            </div>
          </form>
        )}

        {/* SCREEN 2B: DEDICATED CREATE CAMPAIGN VIEW (CALM, PROGRESSIVE FLOW) */}
        {viewMode === 'create' && createStep === 'form' && (
          <form
            onSubmit={handleCreateCampaign}
            style={{
              ...cardStyle,
              maxWidth: '860px',
              width: '100%',
              margin: '0 auto',
              borderColor: 'rgba(16, 185, 129, 0.35)',
              display: 'flex',
              flexDirection: 'column',
              gap: '16px',
              padding: '22px',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px', flexWrap: 'wrap' }}>
              <div>
                <div style={{ fontSize: '16px', fontWeight: 800, color: '#ffffff' }}>
                  Launch Your AI Sales &amp; Lead Agent in 30 Seconds
                </div>
                <div style={{ fontSize: '12.5px', color: '#94a3b8', marginTop: '4px', lineHeight: 1.5 }}>
                  Review your details below. We&apos;ll research prospects, build your 2-page Brochure PDF, and draft emails for your review before anything sends.
                </div>
              </div>
              <button
                type="button"
                onClick={() => setCreateStep('website-gate')}
                style={{ ...secondaryBtnStyle, fontSize: '11.5px', padding: '6px 10px' }}
              >
                <Globe className="w-3.5 h-3.5 text-sky-400" />
                <span>Analyze Another Site</span>
              </button>
            </div>

            {/* Step 1: The 4 Essential Inputs */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))',
                gap: '12px',
              }}
            >
              <div>
                <div style={{ fontSize: '11.5px', color: '#cbd5e1', fontWeight: 600, marginBottom: '5px' }}>
                  1. Your Company Name *
                </div>
                <input
                  value={companyName}
                  onChange={(e) => setCompanyName(e.target.value)}
                  placeholder="e.g. Nexora AI"
                  style={inputStyle}
                  required
                />
              </div>
              <div>
                <div style={{ fontSize: '11.5px', color: '#cbd5e1', fontWeight: 600, marginBottom: '5px' }}>
                  2. Company Website URL (Recommended)
                </div>
                <input
                  value={websiteUrl}
                  onChange={(e) => setWebsiteUrl(e.target.value)}
                  placeholder="https://yourcompany.com"
                  style={inputStyle}
                />
              </div>
              <div>
                <div style={{ fontSize: '11.5px', color: '#cbd5e1', fontWeight: 600, marginBottom: '5px' }}>
                  3. Who Are Your Ideal Clients? *
                </div>
                <input
                  value={targetCustomer}
                  onChange={(e) => setTargetCustomer(e.target.value)}
                  placeholder="e.g. Marketing agencies & SaaS founders"
                  style={inputStyle}
                  required
                />
              </div>
              <div>
                <div style={{ fontSize: '11.5px', color: '#cbd5e1', fontWeight: 600, marginBottom: '5px' }}>
                  4. Target City / Country
                </div>
                <input
                  value={targetRegion}
                  onChange={(e) => setTargetRegion(e.target.value)}
                  placeholder="Cape Town, South Africa (or Global)"
                  style={inputStyle}
                />
              </div>
            </div>

            <div>
              <div style={{ fontSize: '11.5px', color: '#cbd5e1', fontWeight: 600, marginBottom: '5px' }}>
                What do you sell? <span style={{ color: '#94a3b8', fontWeight: 400 }}>(Optional if you entered a website URL)</span>
              </div>
              <textarea
                rows={2}
                value={companyProfileText}
                onChange={(e) => {
                  const val = e.target.value;
                  setCompanyProfileText(val);
                  if (!quickWhatWeSell.trim() || quickWhatWeSell === companyProfileText) {
                    setQuickWhatWeSell(val);
                  }
                }}
                placeholder="In 1–2 sentences, describe your service, starting price, or why clients choose you..."
                style={{ ...inputStyle, resize: 'vertical' }}
              />
            </div>

            {/* Optional Advanced Setup (Collapsed by default so the screen stays calm) */}
            <details
              open={knowledgeInputMode === 'no-brochure' || undefined}
              style={{
                borderRadius: '12px',
                border: '1px solid rgba(148, 163, 184, 0.2)',
                background: 'rgba(15, 23, 42, 0.55)',
                padding: '12px 14px',
              }}
            >
              <summary
                style={{
                  cursor: 'pointer',
                  fontSize: '12.5px',
                  fontWeight: 700,
                  color: '#7dd3fc',
                  listStyle: 'none',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '10px',
                }}
              >
                <span>⚙️ Optional: Customize Brochure, AI Twin Sales Room, WhatsApp Reports &amp; Limits</span>
                <span style={{ fontSize: '11px', color: '#94a3b8', fontWeight: 500 }}>
                  Default: Review Before Send · 10/day
                </span>
              </summary>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', marginTop: '14px' }}>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                    gap: '12px',
                  }}
                >
                  <div>
                    <div style={{ fontSize: '11.5px', color: '#94a3b8', marginBottom: '5px' }}>
                      Sender / Sign-Off Name *
                    </div>
                    <input
                      value={senderName}
                      onChange={(e) => setSenderName(e.target.value)}
                      placeholder="e.g. Lameck Ndhlovu"
                      style={inputStyle}
                      required
                    />
                  </div>
                  <div>
                    <div style={{ fontSize: '11.5px', color: '#94a3b8', marginBottom: '5px' }}>
                      Backup Calendar Link (Calendly / Cal.com)
                    </div>
                    <input
                      value={bookingLink}
                      onChange={(e) => setBookingLink(e.target.value)}
                      placeholder="https://cal.com/your-team/15min"
                      style={inputStyle}
                    />
                  </div>
                  <div>
                    <div style={{ fontSize: '11.5px', color: '#94a3b8', marginBottom: '5px' }}>
                      Owner WhatsApp (for Daily Boss Report)
                    </div>
                    <input
                      value={ownerWhatsApp}
                      onChange={(e) => setOwnerWhatsApp(e.target.value)}
                      placeholder="+27 82 000 0000"
                      style={inputStyle}
                    />
                  </div>
                  <div>
                    <div style={{ fontSize: '11.5px', color: '#94a3b8', marginBottom: '5px' }}>
                      Outbound Approval Mode
                    </div>
                    <select
                      value={outreachMode}
                      onChange={(e) => setOutreachMode(e.target.value as any)}
                      style={inputStyle}
                    >
                      <option value="REVIEW_BEFORE_SEND">Review Before Sending (Recommended)</option>
                      <option value="AUTO_SEND">Auto-Send Daily Matched Leads</option>
                    </select>
                  </div>
                  <div>
                    <div style={{ fontSize: '11.5px', color: '#94a3b8', marginBottom: '5px' }}>
                      Inbox Reply &amp; Meeting Mode
                    </div>
                    <select
                      value={autoReplyMode}
                      onChange={(e) => setAutoReplyMode(e.target.value as any)}
                      style={inputStyle}
                    >
                      <option value="DRAFT_FOR_APPROVAL">Draft AI Reply for 1-Tap Approval</option>
                      <option value="AUTO_REPLY">Auto-Reply Using Approved FAQs &amp; Booking Link</option>
                    </select>
                  </div>
                  <div>
                    <div style={{ fontSize: '11.5px', color: '#94a3b8', marginBottom: '5px' }}>
                      Daily Lead Limit (1–50)
                    </div>
                    <input
                      type="number"
                      min={1}
                      max={50}
                      value={dailyLimit}
                      onChange={(e) => setDailyLimit(Math.max(1, Math.min(50, Number(e.target.value) || 10)))}
                      style={inputStyle}
                    />
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: '11.5px', color: '#94a3b8', marginBottom: '5px' }}>
                      Upload Existing Brochure / Profile <span style={{ color: '#6ee7b7' }}>(Optional)</span>
                    </div>
                    <div style={{ display: 'flex', gap: '6px', alignItems: 'center', minWidth: 0, width: '100%' }}>
                      <label
                        title={uploadedFile ? uploadedFile.fileName : 'Upload Brochure (Optional)'}
                        style={{
                          ...secondaryBtnStyle,
                          flex: 1,
                          minWidth: 0,
                          maxWidth: '100%',
                          overflow: 'hidden',
                          boxSizing: 'border-box',
                          justifyContent: 'flex-start',
                        }}
                      >
                        <UploadCloud className="w-4 h-4 text-sky-400" style={{ flexShrink: 0 }} />
                        <span
                          style={{
                            flex: 1,
                            minWidth: 0,
                            display: 'block',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {uploadedFile ? uploadedFile.fileName : 'Upload Brochure (Optional)'}
                        </span>
                        <input
                          type="file"
                          accept=".pdf,.docx,.txt,.md"
                          onChange={(e) => void handleFilePick(e.target.files?.[0] || null)}
                          style={{ display: 'none' }}
                        />
                      </label>
                      {uploadedFile && (
                        <button
                          type="button"
                          onClick={() => setUploadedFile(null)}
                          style={{ ...secondaryBtnStyle, padding: '8px 10px', flexShrink: 0 }}
                          title="Remove uploaded brochure"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Quick 3-Step No-Brochure Builder */}
                <div
                  style={{
                    padding: '12px 14px',
                    borderRadius: '12px',
                    background: 'rgba(15, 23, 42, 0.72)',
                    border: '1px solid rgba(56, 189, 248, 0.25)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '10px',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                    <div style={{ fontSize: '12px', color: '#cbd5e1' }}>
                      <Sparkles className="w-3.5 h-3.5 text-emerald-400" style={{ display: 'inline', marginRight: '6px' }} />
                      Want Nexora to build a structured <strong>2-Page Visual Brochure PDF</strong> from 3 quick prompts?
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const nextMode = knowledgeInputMode === 'standard' ? 'no-brochure' : 'standard';
                        if (nextMode === 'no-brochure' && !quickWhatWeSell.trim() && companyProfileText.trim()) {
                          setQuickWhatWeSell(companyProfileText.trim());
                        }
                        setKnowledgeInputMode(nextMode);
                      }}
                      style={{
                        padding: '5px 10px',
                        borderRadius: '8px',
                        fontSize: '11px',
                        fontWeight: 700,
                        cursor: 'pointer',
                        border: '1px solid rgba(56,189,248,0.5)',
                        background:
                          knowledgeInputMode === 'no-brochure' ? 'rgba(56,189,248,0.18)' : 'transparent',
                        color: '#7dd3fc',
                      }}
                    >
                      {knowledgeInputMode === 'no-brochure' ? 'Hide 3-Step Builder' : 'Open 3-Step Brochure Builder'}
                    </button>
                  </div>

                  {knowledgeInputMode === 'no-brochure' && (
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                        gap: '10px',
                      }}
                    >
                      <div>
                        <div style={{ fontSize: '11px', color: '#94a3b8', marginBottom: '4px' }}>
                          1. What do you sell &amp; problem solved?
                        </div>
                        <textarea
                          rows={2}
                          value={quickWhatWeSell}
                          onChange={(e) => setQuickWhatWeSell(e.target.value)}
                          placeholder="e.g. Monthly SARS bookkeeping & payroll automation so founders save 12 hrs/week."
                          style={{ ...inputStyle, resize: 'vertical' }}
                        />
                      </div>
                      <div>
                        <div style={{ fontSize: '11px', color: '#94a3b8', marginBottom: '4px' }}>
                          2. Starting Price / Packages (Optional)
                        </div>
                        <textarea
                          rows={2}
                          value={quickPricing}
                          onChange={(e) => setQuickPricing(e.target.value)}
                          placeholder="e.g. Retainers start from R2,500/month with zero lock-in."
                          style={{ ...inputStyle, resize: 'vertical' }}
                        />
                      </div>
                      <div>
                        <div style={{ fontSize: '11px', color: '#94a3b8', marginBottom: '4px' }}>
                          3. Key Proof / Turnaround Time
                        </div>
                        <textarea
                          rows={2}
                          value={quickProof}
                          onChange={(e) => setQuickProof(e.target.value)}
                          placeholder="e.g. 48-hour onboarding, 40+ active SME clients across Western Cape."
                          style={{ ...inputStyle, resize: 'vertical' }}
                        />
                      </div>
                    </div>
                  )}
                </div>

                {renderRepresentativeTwinSelector({
                  enabled: newTwinEnabled,
                  onToggleEnabled: setNewTwinEnabled,
                  faceId: newTwinFaceId,
                  onSelectFace: (f) => {
                    setNewTwinFaceId(f.faceId);
                    if (f.defaultVoiceId && !newTwinVoiceId) {
                      setNewTwinVoiceId(f.defaultVoiceId);
                    }
                  },
                  voiceId: newTwinVoiceId,
                  onSelectVoice: setNewTwinVoiceId,
                  maxMinutes: newTwinMaxMin,
                  onChangeMaxMinutes: setNewTwinMaxMin,
                })}
              </div>
            </details>

            {busyAction === 'create' && (
              <div
                role="dialog"
                aria-modal="true"
                aria-label="Campaign creation progress"
                style={{
                  position: 'fixed',
                  inset: 0,
                  zIndex: 1200,
                  background: 'rgba(2, 6, 23, 0.82)',
                  backdropFilter: 'blur(10px)',
                  WebkitBackdropFilter: 'blur(10px)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: '20px',
                }}
              >
                <div
                  style={{
                    width: 'min(480px, 100%)',
                    background: 'linear-gradient(155deg, #0f172a 0%, #0b1120 100%)',
                    border: '1px solid rgba(52, 211, 153, 0.38)',
                    borderRadius: '20px',
                    padding: '26px',
                    boxShadow: '0 30px 90px rgba(0, 0, 0, 0.65)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '16px',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                      <div
                        style={{
                          width: '38px',
                          height: '38px',
                          borderRadius: '12px',
                          background: 'linear-gradient(135deg, rgba(16,185,129,0.25), rgba(14,165,233,0.25))',
                          border: '1px solid rgba(52, 211, 153, 0.45)',
                          display: 'grid',
                          placeItems: 'center',
                        }}
                      >
                        <RefreshCw className="w-5 h-5 text-emerald-400 animate-spin" />
                      </div>
                      <div>
                        <div style={{ fontSize: '15px', fontWeight: 800, color: '#ffffff' }}>
                          {createProgress.phase}
                        </div>
                        <div style={{ fontSize: '11.5px', color: '#94a3b8', marginTop: '2px' }}>
                          Live server progress · {createProgress.percent}%
                        </div>
                      </div>
                    </div>
                    <span
                      style={{
                        padding: '4px 10px',
                        borderRadius: '999px',
                        background: 'rgba(16, 185, 129, 0.16)',
                        border: '1px solid rgba(52, 211, 153, 0.35)',
                        color: '#6ee7b7',
                        fontSize: '11px',
                        fontWeight: 700,
                      }}
                    >
                      LIVE
                    </span>
                  </div>

                  {/* Animated Progress Bar */}
                  <div
                    style={{
                      width: '100%',
                      height: '8px',
                      borderRadius: '999px',
                      background: 'rgba(148, 163, 184, 0.15)',
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        width: `${Math.max(8, Math.min(100, createProgress.percent))}%`,
                        height: '100%',
                        borderRadius: '999px',
                        background: 'linear-gradient(90deg, #10b981 0%, #38bdf8 100%)',
                        transition: 'width 0.45s cubic-bezier(0.22, 1, 0.36, 1)',
                      }}
                    />
                  </div>

                  {createProgress.detail && (
                    <div
                      style={{
                        padding: '10px 12px',
                        borderRadius: '10px',
                        background: 'rgba(15, 23, 42, 0.85)',
                        border: '1px solid rgba(148, 163, 184, 0.15)',
                        fontSize: '12px',
                        color: '#cbd5e1',
                        lineHeight: 1.45,
                      }}
                    >
                      {createProgress.detail}
                    </div>
                  )}

                  {/* Real Server Step Checklist */}
                  <div style={{ display: 'grid', gap: '8px', fontSize: '12.5px' }}>
                    {[
                      'Analyzing website & company profile',
                      'Crafting 3-step outreach emails & FAQs',
                      'Designing 2-Page Visual Brochure PDF',
                      'Saving campaign & AI Twin Sales Room',
                    ].map((label, idx) => {
                      const done = idx < createProgress.step;
                      const active = idx === createProgress.step;
                      return (
                        <div
                          key={label}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '10px',
                            padding: '8px 10px',
                            borderRadius: '10px',
                            background: active ? 'rgba(16, 185, 129, 0.1)' : 'transparent',
                            border: active ? '1px solid rgba(52, 211, 153, 0.28)' : '1px solid transparent',
                            color: done ? '#6ee7b7' : active ? '#ffffff' : '#64748b',
                            fontWeight: active ? 700 : 500,
                            transition: 'all 0.25s ease',
                          }}
                        >
                          {done ? (
                            <CheckCircle2 className="w-4 h-4 text-emerald-400" style={{ flexShrink: 0 }} />
                          ) : active ? (
                            <RefreshCw className="w-4 h-4 text-sky-400 animate-spin" style={{ flexShrink: 0 }} />
                          ) : (
                            <span style={{ width: '16px', textAlign: 'center', fontSize: '12px' }}>○</span>
                          )}
                          <span>{label}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end', alignItems: 'center' }}>
              {campaigns.length > 0 && (
                <button
                  type="button"
                  onClick={() => setViewMode('list')}
                  style={secondaryBtnStyle}
                >
                  Cancel
                </button>
              )}
              <button
                type="submit"
                disabled={busyAction === 'create'}
                style={{ ...primaryBtnStyle, padding: '11px 18px', fontSize: '13px' }}
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>
                  {busyAction === 'create'
                    ? 'Building Outreach Kit & Brochure...'
                    : 'Build Outreach Kit & Find Leads'}
                </span>
              </button>
            </div>
          </form>
        )}

        {/* SCREEN 3: SINGLE CAMPAIGN FOCUSED WORKSPACE */}
        {viewMode === 'detail' && selectedCampaign && (
          <>
            {/* Campaign Action & KPI Card */}
            <div style={cardStyle}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '12px',
                  flexWrap: 'wrap',
                  marginBottom: '12px',
                }}
              >
                <div style={{ fontSize: '12px', color: '#94a3b8', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <span>
                    Mode:{' '}
                    <strong style={{ color: '#6ee7b7' }}>
                      {selectedCampaign.outreachMode === 'AUTO_SEND'
                        ? 'Auto-Send'
                        : 'Review Before Sending'}
                    </strong>
                    {' · '}
                    Inbox:{' '}
                    <strong style={{ color: '#7dd3fc' }}>
                      {selectedCampaign.autoReplyMode === 'AUTO_REPLY'
                        ? 'Auto-Reply'
                        : 'Draft for Approval'}
                    </strong>
                    {' · '}
                    Limit: <strong style={{ color: '#e2e8f0' }}>{selectedCampaign.dailyLimit}/day</strong>
                  </span>
                  {selectedCampaign.outreachMode === 'REVIEW_BEFORE_SEND' && (
                    <button
                      type="button"
                      disabled={busyAction === 'save-kit'}
                      onClick={() => void handleSaveKitAndModes({ outreachMode: 'AUTO_SEND' })}
                      style={{
                        padding: '3px 9px',
                        borderRadius: '999px',
                        border: '1px solid rgba(56, 189, 248, 0.45)',
                        background: 'rgba(14, 165, 233, 0.16)',
                        color: '#7dd3fc',
                        fontSize: '11px',
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      Switch to Auto-Send
                    </button>
                  )}
                </div>

                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  {selectedCampaign.outreachKit?.brochurePdf && (
                    <button
                      type="button"
                      onClick={() => void openBrochureReviewer(selectedCampaign)}
                      style={{
                        ...secondaryBtnStyle,
                        borderColor: 'rgba(56, 189, 248, 0.45)',
                        color: '#7dd3fc',
                      }}
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>Review Brochure PDF</span>
                    </button>
                  )}
                  {selectedCampaign.representativeTwinEnabled && selectedCampaign.salesRoomUrl && (
                    <a
                      href={selectedCampaign.salesRoomUrl}
                      target="_blank"
                      rel="noreferrer"
                      style={{
                        ...secondaryBtnStyle,
                        borderColor: 'rgba(129, 140, 248, 0.5)',
                        color: '#c7d2fe',
                        textDecoration: 'none',
                      }}
                    >
                      <Video className="w-3.5 h-3.5 text-indigo-300" />
                      <span>AI Twin Sales Room</span>
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleDiscoverLeads()}
                    disabled={busyAction === 'discover'}
                    style={primaryBtnStyle}
                  >
                    <Search className="w-3.5 h-3.5" />
                    <span>
                      {busyAction === 'discover' ? 'Discovering Leads...' : 'Discover Leads Now'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handlePollInbox()}
                    disabled={busyAction === 'poll'}
                    style={secondaryBtnStyle}
                  >
                    <Inbox className="w-3.5 h-3.5 text-sky-400" />
                    <span>{busyAction === 'poll' ? 'Checking Inbox...' : 'Check Inbox'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSendWhatsAppReport()}
                    disabled={busyAction === 'report'}
                    style={secondaryBtnStyle}
                  >
                    <MessageCircle className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Boss Report</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openEditSettingsModal(selectedCampaign)}
                    style={{
                      ...secondaryBtnStyle,
                      ...(showTargetingEditor
                        ? { borderColor: 'rgba(56, 189, 248, 0.55)', color: '#7dd3fc' }
                        : {}),
                    }}
                  >
                    <Pencil className="w-3.5 h-3.5 text-sky-400" />
                    <span>Campaign Settings</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void handleSaveKitAndModes({
                        status: selectedCampaign.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE',
                      })
                    }
                    style={secondaryBtnStyle}
                  >
                    {selectedCampaign.status === 'ACTIVE' ? (
                      <>
                        <Pause className="w-3.5 h-3.5 text-amber-400" />
                        <span>Pause</span>
                      </>
                    ) : (
                      <>
                        <Play className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Activate</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(115px, 1fr))',
                  gap: '10px',
                }}
              >
                {[
                  ['Leads Found', selectedCampaign.stats.leadsDiscovered, '#38bdf8'],
                  ['Pending Review', selectedCampaign.stats.pendingReview, '#fbbf24'],
                  ['Emails Sent', selectedCampaign.stats.emailsSent, '#10b981'],
                  ['Follow-Ups', selectedCampaign.stats.followUpsSent, '#a78bfa'],
                  ['Replies', selectedCampaign.stats.repliesReceived, '#60a5fa'],
                  ['Interested', selectedCampaign.stats.interestedLeads, '#34d399'],
                  ['Booked', selectedCampaign.stats.meetingsBooked, '#f472b6'],
                ].map(([label, val, color]) => (
                  <div
                    key={String(label)}
                    style={{
                      background: 'rgba(15, 23, 42, 0.75)',
                      border: '1px solid rgba(148, 163, 184, 0.14)',
                      borderRadius: '10px',
                      padding: '9px 12px',
                    }}
                  >
                    <div style={{ fontSize: '10.5px', color: '#94a3b8', fontWeight: 600 }}>
                      {label}
                    </div>
                    <div style={{ fontSize: '18px', fontWeight: 800, color: String(color) }}>
                      {val}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* 4 Cleanly Separated Workspace Tabs */}
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              {[
                { id: 'pending', label: `Pending Review (${pendingLeads.length})` },
                { id: 'sent', label: `Sent & Pipeline (${sentPipelineLeads.length})` },
                { id: 'kit', label: 'Outreach Kit, Brochure & AI Twin' },
                { id: 'inbox', label: `Inbox & Replies (${inboxLeads.length})` },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveTab(t.id as any)}
                  style={{
                    padding: '8px 14px',
                    borderRadius: '9px',
                    border:
                      activeTab === t.id
                        ? '1px solid rgba(56, 189, 248, 0.6)'
                        : '1px solid rgba(148, 163, 184, 0.2)',
                    background:
                      activeTab === t.id ? 'rgba(37, 99, 235, 0.24)' : 'rgba(22, 27, 38, 0.75)',
                    color: activeTab === t.id ? '#ffffff' : '#94a3b8',
                    fontSize: '12.5px',
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {/* TAB 1: PENDING REVIEW ONLY */}
            {activeTab === 'pending' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                  <div style={{ fontSize: '12px', color: '#94a3b8' }}>
                    Discover new prospects automatically or paste specific email addresses to target directly.
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowManualEmailsBox((v) => !v)}
                    style={secondaryBtnStyle}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{showManualEmailsBox ? 'Close Manual Emails' : 'Add Target Emails'}</span>
                  </button>
                </div>

                {showManualEmailsBox && (
                  <form
                    onSubmit={(e) => void handleAddManualLeads(e)}
                    style={{
                      ...cardStyle,
                      borderColor: 'rgba(16, 185, 129, 0.35)',
                      background: 'rgba(16, 185, 129, 0.06)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '10px',
                    }}
                  >
                    <div style={{ fontSize: '12.5px', fontWeight: 700, color: '#a7f3d0' }}>
                      Target Specific Email Addresses
                    </div>
                    <div style={{ fontSize: '11.5px', color: '#cbd5e1' }}>
                      Paste one or more emails (comma or newline separated). We automatically derive the company &amp; greeting (e.g. <code>info@empirelabs.digital</code> → <em>"Hi Empire Labs Team,"</em> or <code>Sarah Moyo &lt;sarah@acme.co.za&gt;</code> → <em>"Hi Sarah Moyo,"</em>).
                    </div>
                    <textarea
                      rows={3}
                      value={manualEmailsInput}
                      onChange={(e) => setManualEmailsInput(e.target.value)}
                      placeholder={'info@empirelabs.digital\nSarah Moyo <sarah@acme.co.za>'}
                      style={{ ...inputStyle, resize: 'vertical', fontFamily: 'inherit' }}
                    />
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                      <button
                        type="button"
                        onClick={() => {
                          setShowManualEmailsBox(false);
                          setManualEmailsInput('');
                        }}
                        style={secondaryBtnStyle}
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={addingManualLeads}
                        style={primaryBtnStyle}
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>{addingManualLeads ? 'Verifying & Drafting...' : 'Add & Draft Emails'}</span>
                      </button>
                    </div>
                  </form>
                )}
                {busyAction === 'discover' && (
                  <div
                    style={{
                      ...cardStyle,
                      borderColor: 'rgba(56, 189, 248, 0.45)',
                      background: 'rgba(14, 165, 233, 0.12)',
                      color: '#bae6fd',
                      fontSize: '13px',
                      fontWeight: 600,
                      display: 'flex',
                      alignItems: 'center',
                      gap: '10px',
                    }}
                  >
                    <RefreshCw className="w-4 h-4" />
                    <span>
                      Scanning business directories &amp; company websites for{' '}
                      <strong>{selectedCampaign.targetCustomer}</strong>...
                    </span>
                  </div>
                )}

                {pendingLeads.length > 0 && (
                  <div
                    style={{
                      ...cardStyle,
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: '10px',
                      borderColor: 'rgba(251, 191, 36, 0.35)',
                    }}
                  >
                    <div style={{ fontSize: '12.5px', color: '#fde68a', fontWeight: 600 }}>
                      {selectedLeadIds.size} of {pendingLeads.length} pending lead(s) ready to receive your email + 2-page Brochure PDF
                    </div>
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                      {selectedCampaign.outreachKit?.brochurePdf && (
                        <button
                          type="button"
                          onClick={() => void openBrochureReviewer(selectedCampaign)}
                          style={{
                            ...secondaryBtnStyle,
                            borderColor: 'rgba(56, 189, 248, 0.45)',
                            color: '#7dd3fc',
                          }}
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Review Attached Brochure</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setSelectedLeadIds(new Set(pendingLeads.map((l) => l.id)))}
                        style={secondaryBtnStyle}
                      >
                        Select All ({pendingLeads.length})
                      </button>
                      {selectedLeadIds.size > 0 && (
                        <button
                          type="button"
                          onClick={() => setSelectedLeadIds(new Set())}
                          style={secondaryBtnStyle}
                        >
                          Deselect All
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busyAction === 'approve' || selectedLeadIds.size === 0}
                        onClick={() => void handleApproveAndSend()}
                        style={primaryBtnStyle}
                      >
                        <Send className="w-3.5 h-3.5" />
                        <span>
                          {busyAction === 'approve'
                            ? 'Sending...'
                            : `Approve & Send (${selectedLeadIds.size})`}
                        </span>
                      </button>
                    </div>
                  </div>
                )}

                {pendingLeads.length === 0 ? (
                  <div style={{ ...cardStyle, textAlign: 'center', color: '#94a3b8', fontSize: '13px', padding: '28px 18px' }}>
                    No leads waiting in <strong>Pending Review</strong>. Click{' '}
                    <strong>Discover Leads Now</strong> above to find fresh decision-makers
                    {sentPipelineLeads.length > 0
                      ? ` (or open the Sent & Pipeline (${sentPipelineLeads.length}) tab to see dispatched leads).`
                      : '.'}
                  </div>
                ) : (
                  pendingLeads.map((lead) => {
                    const isChecked = selectedLeadIds.has(lead.id);
                    const isNew = newlyDiscoveredIds.has(lead.id);
                    const isUnverified = lead.emailVerificationStatus === 'UNVERIFIED';
                    const isExpanded = expandedLeadIds.has(lead.id);
                    const draft = draftEdits[lead.id] || {
                      contactEmail: lead.contactEmail,
                      subject: lead.draftSubject,
                      body: lead.draftBody,
                    };
                    return (
                      <div
                        key={lead.id}
                        style={{
                          ...cardStyle,
                          opacity: isChecked ? 1 : 0.72,
                          borderColor: isNew
                            ? 'rgba(16, 185, 129, 0.55)'
                            : isUnverified
                              ? 'rgba(245, 158, 11, 0.38)'
                              : 'rgba(148, 163, 184, 0.16)',
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: '12px',
                            flexWrap: 'wrap',
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                            <input
                              type="checkbox"
                              checked={isChecked}
                              style={{ cursor: 'pointer' }}
                              title={isChecked ? 'Selected for outreach (click to deselect)' : 'Not selected (click to include)'}
                              onChange={(e) => {
                                const next = new Set(selectedLeadIds);
                                if (e.target.checked) next.add(lead.id);
                                else next.delete(lead.id);
                                setSelectedLeadIds(next);
                              }}
                            />
                            <div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '7px', flexWrap: 'wrap' }}>
                                <span style={{ fontSize: '14px', fontWeight: 700, color: '#ffffff' }}>
                                  {lead.companyName}
                                </span>
                                {isUnverified && (
                                  <span
                                    style={{
                                      fontSize: '10px',
                                      fontWeight: 800,
                                      padding: '2px 7px',
                                      borderRadius: '999px',
                                      background: 'rgba(245, 158, 11, 0.18)',
                                      border: '1px solid rgba(245, 158, 11, 0.45)',
                                      color: '#fde68a',
                                    }}
                                  >
                                    Unverified Email — Confirm
                                  </span>
                                )}
                                {isNew && (
                                  <span
                                    style={{
                                      fontSize: '10px',
                                      fontWeight: 800,
                                      padding: '2px 7px',
                                      borderRadius: '999px',
                                      background: '#10b981',
                                      color: '#022c22',
                                    }}
                                  >
                                    NEW
                                  </span>
                                )}
                              </div>
                              <div style={{ fontSize: '12px', color: isUnverified ? '#fbbf24' : '#38bdf8' }}>
                                {draft.contactEmail}
                                {lead.phone ? ` · ${lead.phone}` : ''}
                                {lead.location ? ` · ${lead.location}` : ''}
                                {lead.websiteUrl ? ` · ${lead.websiteUrl}` : ''}
                              </div>
                            </div>
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                            <button
                              type="button"
                              onClick={() => toggleExpandedLead(lead.id)}
                              style={{ ...secondaryBtnStyle, padding: '5px 10px', fontSize: '11.5px' }}
                            >
                              {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                              <span>{isExpanded ? 'Hide Email Draft' : 'Edit / Preview Email'}</span>
                            </button>
                          </div>
                        </div>

                        {isExpanded && (
                          <div
                            style={{
                              display: 'flex',
                              flexDirection: 'column',
                              gap: '8px',
                              marginTop: '12px',
                              paddingTop: '12px',
                              borderTop: '1px solid rgba(148, 163, 184, 0.14)',
                            }}
                          >
                            <div>
                              <label
                                style={{
                                  display: 'block',
                                  fontSize: '11px',
                                  fontWeight: 700,
                                  color: isUnverified ? '#fde68a' : '#94a3b8',
                                  marginBottom: '4px',
                                }}
                              >
                                Recipient Email {isUnverified ? '(Unverified — confirm or edit before sending)' : ''}
                              </label>
                              <input
                                type="email"
                                value={draft.contactEmail}
                                onChange={(e) =>
                                  setDraftEdits((prev) => ({
                                    ...prev,
                                    [lead.id]: { ...draft, contactEmail: e.target.value },
                                  }))
                                }
                                placeholder="name@company.com"
                                style={inputStyle}
                              />
                            </div>
                            <input
                              value={draft.subject}
                              onChange={(e) =>
                                setDraftEdits((prev) => ({
                                  ...prev,
                                  [lead.id]: { ...draft, subject: e.target.value },
                                }))
                              }
                              style={inputStyle}
                            />
                            <textarea
                              rows={5}
                              value={draft.body}
                              onChange={(e) =>
                                setDraftEdits((prev) => ({
                                  ...prev,
                                  [lead.id]: { ...draft, body: e.target.value },
                                }))
                              }
                              style={{ ...inputStyle, resize: 'vertical' }}
                            />
                            {selectedCampaign.outreachKit?.brochurePdf && (
                              <div
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  gap: '10px',
                                  padding: '8px 11px',
                                  borderRadius: '8px',
                                  background: 'rgba(14, 165, 233, 0.1)',
                                  border: '1px solid rgba(56, 189, 248, 0.25)',
                                  fontSize: '12px',
                                  color: '#bae6fd',
                                }}
                              >
                                <span>
                                  Attachment: <strong>{selectedCampaign.outreachKit.brochurePdf.fileName}</strong>
                                </span>
                                <button
                                  type="button"
                                  onClick={() => void openBrochureReviewer(selectedCampaign)}
                                  style={{ ...secondaryBtnStyle, padding: '4px 10px', fontSize: '11px' }}
                                >
                                  <Eye className="w-3 h-3" /> Preview Brochure
                                </button>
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

            {/* TAB 2: SENT & PIPELINE LEADS */}
            {activeTab === 'sent' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {sentPipelineLeads.length === 0 ? (
                  <div style={{ ...cardStyle, textAlign: 'center', color: '#94a3b8', fontSize: '13px', padding: '28px 18px' }}>
                    No leads have been sent or processed yet. Approve leads from <strong>Pending Review</strong> first.
                  </div>
                ) : (
                  sentPipelineLeads.map((lead) => {
                    const isExpanded = expandedLeadIds.has(lead.id);
                    return (
                      <div key={lead.id} style={cardStyle}>
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: '12px',
                            flexWrap: 'wrap',
                          }}
                        >
                          <div>
                            <div style={{ fontSize: '14px', fontWeight: 700, color: '#ffffff' }}>
                              {lead.companyName}
                            </div>
                            <div style={{ fontSize: '12px', color: '#38bdf8' }}>
                              {lead.contactEmail}
                              {lead.location ? ` · ${lead.location}` : ''}
                            </div>
                            <div style={{ fontSize: '11px', color: '#94a3b8', marginTop: '2px' }}>
                              Ref: {lead.receiptId}
                              {lead.lastSentAt
                                ? ` · Sent ${new Date(lead.lastSentAt).toLocaleString()}`
                                : ''}
                            </div>
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                            {lead.formProof?.registrationCompleted && (
                              <a
                                href={
                                  lead.formProof.screenshotFileName
                                    ? resolveApiUrl(
                                        lead.formProof.screenshotUrl ||
                                          `/api/v1/screenshots/${lead.formProof.screenshotFileName}`,
                                      )
                                    : lead.formProof.finalUrl || lead.websiteUrl
                                }
                                target="_blank"
                                rel="noreferrer"
                                style={{
                                  fontSize: '10.5px',
                                  fontWeight: 700,
                                  padding: '3px 9px',
                                  borderRadius: '999px',
                                  background: 'rgba(16, 185, 129, 0.16)',
                                  border: '1px solid rgba(16, 185, 129, 0.45)',
                                  color: '#6ee7b7',
                                  textDecoration: 'none',
                                }}
                                title={lead.formProof.confirmationText || 'Website contact form submitted'}
                              >
                                Web Form Filled ({lead.formProof.fieldsFilledCount ?? 0} fields)
                              </a>
                            )}
                            {lead.status === 'BOUNCED' && lead.bounceRefundedAt && (
                              <span
                                style={{
                                  fontSize: '10.5px',
                                  fontWeight: 700,
                                  padding: '3px 9px',
                                  borderRadius: '999px',
                                  background: 'rgba(16, 185, 129, 0.16)',
                                  border: '1px solid rgba(16, 185, 129, 0.45)',
                                  color: '#6ee7b7',
                                }}
                              >
                                Refunded{typeof lead.bounceRefundedCents === 'number' ? ` ($${(lead.bounceRefundedCents / 100).toFixed(2)})` : ''}
                              </span>
                            )}
                            <span
                              style={{
                                fontSize: '10.5px',
                                fontWeight: 800,
                                padding: '3px 9px',
                                borderRadius: '999px',
                                ...leadStatusBadgeStyle(lead.status),
                              }}
                            >
                              {lead.status} · Step {lead.sequenceStepSent}/3
                            </span>
                            {lead.thread.length > 0 && (
                              <button
                                type="button"
                                onClick={() => toggleExpandedLead(lead.id)}
                                style={{ ...secondaryBtnStyle, padding: '5px 10px', fontSize: '11.5px' }}
                              >
                                {isExpanded ? 'Hide Thread' : `View Thread (${lead.thread.length})`}
                              </button>
                            )}
                          </div>
                        </div>

                        {isExpanded && lead.thread.length > 0 && (
                          <div
                            style={{
                              display: 'flex',
                              flexDirection: 'column',
                              gap: '8px',
                              marginTop: '12px',
                              paddingTop: '12px',
                              borderTop: '1px solid rgba(148, 163, 184, 0.14)',
                            }}
                          >
                            {lead.thread.map((msg) => (
                              <div
                                key={msg.id}
                                style={{
                                  padding: '9px 12px',
                                  borderRadius: '8px',
                                  background:
                                    msg.direction === 'INBOUND'
                                      ? 'rgba(37, 99, 235, 0.14)'
                                      : 'rgba(15, 23, 42, 0.75)',
                                  border: '1px solid rgba(148, 163, 184, 0.16)',
                                }}
                              >
                                <div style={{ fontSize: '11px', fontWeight: 700, color: '#94a3b8', marginBottom: '4px' }}>
                                  {msg.direction === 'INBOUND' ? `Reply from ${msg.from}` : `Sent to ${msg.to}`} · {msg.subject}
                                </div>
                                <div style={{ fontSize: '12px', color: '#e2e8f0', whiteSpace: 'pre-wrap' }}>
                                  {msg.body}
                                </div>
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

            {/* TAB 3: OUTREACH KIT, BROCHURE & AI TWIN */}
            {activeTab === 'kit' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                <form
                  onSubmit={(e) => void handleSaveTargeting(e)}
                  style={{
                    ...cardStyle,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '10px',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <Globe className="w-4 h-4 text-sky-400" />
                      <h4 style={{ fontSize: '14px', fontWeight: 700, color: '#ffffff', margin: 0 }}>
                        Campaign Settings, Targeting &amp; Automation
                      </h4>
                    </div>
                    <button
                      type="submit"
                      disabled={busyAction === 'save-kit'}
                      style={primaryBtnStyle}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>{busyAction === 'save-kit' ? 'Saving...' : 'Save Campaign Settings'}</span>
                    </button>
                  </div>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                      gap: '10px',
                    }}
                  >
                    <div>
                      <label style={{ display: 'block', fontSize: '11px', fontWeight: 700, color: '#cbd5e1', marginBottom: '4px' }}>
                        Ideal Target Customer *
                      </label>
                      <input
                        required
                        value={editTargetCustomer}
                        onChange={(e) => setEditTargetCustomer(e.target.value)}
                        placeholder="e.g. job recruiters, small businesses"
                        style={inputStyle}
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: '11px', fontWeight: 700, color: '#cbd5e1', marginBottom: '4px' }}>
                        Target Country / Region
                      </label>
                      <input
                        value={editTargetRegion}
                        onChange={(e) => setEditTargetRegion(e.target.value)}
                        placeholder="e.g. South Africa / United Kingdom / Remote"
                        style={inputStyle}
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: '11px', fontWeight: 700, color: '#cbd5e1', marginBottom: '4px' }}>
                        Boss Report WhatsApp Number
                      </label>
                      <input
                        type="tel"
                        value={editOwnerWhatsApp}
                        onChange={(e) => setEditOwnerWhatsApp(e.target.value)}
                        placeholder="+27 82 000 1122"
                        style={inputStyle}
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: '11px', fontWeight: 700, color: '#cbd5e1', marginBottom: '4px' }}>
                        Daily Lead Limit (1–25/day)
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={25}
                        value={editDailyLimit}
                        onChange={(e) =>
                          setEditDailyLimit(Math.max(1, Math.min(25, Number(e.target.value) || 1)))
                        }
                        style={inputStyle}
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: '11px', fontWeight: 700, color: '#cbd5e1', marginBottom: '4px' }}>
                        Outreach Automation Mode
                      </label>
                      <select
                        value={editOutreachMode}
                        onChange={(e) =>
                          setEditOutreachMode(e.target.value as 'REVIEW_BEFORE_SEND' | 'AUTO_SEND')
                        }
                        style={inputStyle}
                      >
                        <option value="REVIEW_BEFORE_SEND">
                          Review Before Sending (Drafts daily for your approval)
                        </option>
                        <option value="AUTO_SEND">
                          Auto-Send (Fully autonomous discovery, emails &amp; follow-ups)
                        </option>
                      </select>
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: '11px', fontWeight: 700, color: '#cbd5e1', marginBottom: '4px' }}>
                        Inbox Reply Mode
                      </label>
                      <select
                        value={editAutoReplyMode}
                        onChange={(e) =>
                          setEditAutoReplyMode(e.target.value as 'DRAFT_FOR_APPROVAL' | 'AUTO_REPLY')
                        }
                        style={inputStyle}
                      >
                        <option value="DRAFT_FOR_APPROVAL">Draft Replies for Approval</option>
                        <option value="AUTO_REPLY">Auto-Reply using Approved FAQs</option>
                      </select>
                    </div>
                  </div>
                </form>

                {renderRepresentativeTwinSelector({
                  enabled: editTwinEnabled,
                  onToggleEnabled: (next) => {
                    setEditTwinEnabled(next);
                    const face = twinFaces.find((f) => f.faceId === editTwinFaceId);
                    const voice = twinVoices.find((v) => v.voiceId === editTwinVoiceId);
                    void handleSaveKitAndModes({
                      representativeTwinEnabled: next,
                      representativeFaceId: face?.faceId || editTwinFaceId || undefined,
                      representativeFaceName: face?.faceName || undefined,
                      representativeFaceThumbnailUrl: face?.thumbnailImageUrl || undefined,
                      representativeVoiceId: voice?.voiceId || editTwinVoiceId || undefined,
                      representativeVoiceName: voice?.voiceName || undefined,
                      representativeMaxMinutesPerCall: editTwinMaxMin,
                    });
                  },
                  faceId: editTwinFaceId,
                  onSelectFace: (f) => {
                    setEditTwinFaceId(f.faceId);
                    const nextV = f.defaultVoiceId && !editTwinVoiceId ? f.defaultVoiceId : editTwinVoiceId;
                    if (nextV !== editTwinVoiceId) setEditTwinVoiceId(nextV);
                    const voice = twinVoices.find((v) => v.voiceId === nextV);
                    void handleSaveKitAndModes({
                      representativeTwinEnabled: true,
                      representativeFaceId: f.faceId,
                      representativeFaceName: f.faceName,
                      representativeFaceThumbnailUrl: f.thumbnailImageUrl || undefined,
                      representativeVoiceId: nextV || undefined,
                      representativeVoiceName: voice?.voiceName || undefined,
                      representativeMaxMinutesPerCall: editTwinMaxMin,
                    });
                    setEditTwinEnabled(true);
                  },
                  voiceId: editTwinVoiceId,
                  onSelectVoice: (nextV) => {
                    setEditTwinVoiceId(nextV);
                    const voice = twinVoices.find((v) => v.voiceId === nextV);
                    void handleSaveKitAndModes({
                      representativeVoiceId: nextV || '',
                      representativeVoiceName: voice?.voiceName || '',
                    });
                  },
                  maxMinutes: editTwinMaxMin,
                  onChangeMaxMinutes: (m) => {
                    setEditTwinMaxMin(m);
                    void handleSaveKitAndModes({ representativeMaxMinutesPerCall: m });
                  },
                  salesRoomUrl: selectedCampaign.salesRoomUrl,
                  footerAction: (
                    <button
                      type="button"
                      disabled={busyAction === 'rebuild'}
                      onClick={async () => {
                        setBusyAction('rebuild');
                        try {
                          await apiFetch(
                            `/api/v1/grow-business/campaigns/${encodeURIComponent(selectedCampaign.id)}/rebuild-kit`,
                            { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
                          );
                          setDraftEdits({});
                          await Promise.all([
                            loadCampaigns(selectedCampaign.id),
                            loadLeads(selectedCampaign.id),
                          ]);
                          showInfo('Updated emails, pending lead drafts & 2-Page Brochure with your AI Twin Meeting Link.');
                        } finally {
                          setBusyAction(null);
                        }
                      }}
                      style={primaryBtnStyle}
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Sync Twin Link into Emails &amp; Brochure</span>
                    </button>
                  ),
                })}

                {selectedCampaign.outreachKit?.brochurePdf && (
                  <div
                    style={{
                      ...cardStyle,
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: '12px',
                      borderColor: 'rgba(56, 189, 248, 0.35)',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                      <FileText className="w-6 h-6 text-sky-400" />
                      <div>
                        <div style={{ fontSize: '14px', fontWeight: 700, color: '#ffffff' }}>
                          {selectedCampaign.outreachKit.brochurePdf.docLabel || '2-Page Company Brochure PDF'}
                        </div>
                        <div style={{ fontSize: '12px', color: '#94a3b8' }}>
                          {selectedCampaign.outreachKit.brochurePdf.fileName} ·{' '}
                          {selectedCampaign.outreachKit.brochurePdf.estimatedPages} pages · attached automatically to initial B2B outreach
                        </div>
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        onClick={() => void openBrochureReviewer(selectedCampaign)}
                        style={primaryBtnStyle}
                      >
                        <Eye className="w-4 h-4" />
                        <span>Review Brochure PDF</span>
                      </button>
                      <a
                        href={resolveApiUrl(selectedCampaign.outreachKit.brochurePdf.downloadUrl)}
                        target="_blank"
                        rel="noreferrer"
                        style={{ ...secondaryBtnStyle, textDecoration: 'none' }}
                      >
                        <Download className="w-4 h-4" />
                        <span>Download</span>
                      </a>
                      <button
                        type="button"
                        onClick={async () => {
                          setBusyAction('rebuild');
                          try {
                            await apiFetch(
                              `/api/v1/grow-business/campaigns/${encodeURIComponent(selectedCampaign.id)}/rebuild-kit`,
                              { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
                            );
                            setDraftEdits({});
                            await Promise.all([
                              loadCampaigns(selectedCampaign.id),
                              loadLeads(selectedCampaign.id),
                            ]);
                            showInfo('Rebuilt Outreach Kit, refreshed pending lead drafts & 2-Page Brochure PDF.');
                          } finally {
                            setBusyAction(null);
                          }
                        }}
                        style={secondaryBtnStyle}
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>{busyAction === 'rebuild' ? 'Rebuilding...' : 'Rebuild Kit'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={busyAction === 'social'}
                        onClick={async () => {
                          setBusyAction('social');
                          try {
                            const res = await apiFetch(
                              `/api/v1/grow-business/campaigns/${encodeURIComponent(selectedCampaign.id)}/social-posts`,
                              { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
                            );
                            const j = await res.json().catch(() => null);
                            if (res.ok && j?.data) {
                              setPromoPosts(j.data);
                              showInfo('Generated LinkedIn, Facebook, WhatsApp & X promo posts.');
                            }
                          } finally {
                            setBusyAction(null);
                          }
                        }}
                        style={secondaryBtnStyle}
                      >
                        <Sparkles className="w-3.5 h-3.5 text-sky-400" />
                        <span>{busyAction === 'social' ? 'Generating...' : 'Generate Promo Posts'}</span>
                      </button>
                    </div>
                  </div>
                )}

                {promoPosts && (
                  <div style={cardStyle}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                      <strong style={{ fontSize: '14px', color: '#fff' }}>
                        Self-Advertising Social Promo Posts
                      </strong>
                      <button
                        type="button"
                        onClick={() => setPromoPosts(null)}
                        style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer', fontSize: '12px' }}
                      >
                        Hide
                      </button>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '10px' }}>
                      {(
                        [
                          ['LinkedIn', promoPosts.linkedin],
                          ['Facebook', promoPosts.facebook],
                          ['WhatsApp Status / Channel', promoPosts.whatsapp],
                          ['X / Twitter', promoPosts.x],
                        ] as const
                      ).map(([label, text]) => (
                        <div
                          key={label}
                          style={{
                            background: 'rgba(15, 23, 42, 0.78)',
                            border: '1px solid rgba(148, 163, 184, 0.16)',
                            borderRadius: '10px',
                            padding: '10px',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '8px',
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span style={{ fontSize: '11.5px', fontWeight: 700, color: '#7dd3fc' }}>{label}</span>
                            <button
                              type="button"
                              onClick={() => {
                                void navigator.clipboard?.writeText(text);
                                showInfo(`Copied ${label} post.`);
                              }}
                              style={{ ...secondaryBtnStyle, padding: '3px 8px', fontSize: '11px' }}
                            >
                              Copy
                            </button>
                          </div>
                          <div style={{ fontSize: '11.5px', color: '#cbd5e1', whiteSpace: 'pre-wrap', lineHeight: 1.45 }}>
                            {text}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Cold Email Sequence */}
                <div style={cardStyle}>
                  <div style={{ fontSize: '14px', fontWeight: 700, marginBottom: '10px' }}>
                    3-Step Cold Email Sequence (Days 0, 3 &amp; 7)
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                    {seqEdits.map((step, idx) => (
                      <div
                        key={step.step}
                        style={{
                          background: 'rgba(15, 23, 42, 0.75)',
                          borderRadius: '10px',
                          padding: '12px',
                          border: '1px solid rgba(148, 163, 184, 0.14)',
                        }}
                      >
                        <div style={{ fontSize: '12px', fontWeight: 700, color: '#6ee7b7', marginBottom: '6px' }}>
                          Step {step.step} · Day {step.delayDays} ({step.label})
                        </div>
                        <input
                          value={step.subject}
                          onChange={(e) => {
                            const next = [...seqEdits];
                            next[idx] = { ...step, subject: e.target.value };
                            setSeqEdits(next);
                          }}
                          style={{ ...inputStyle, marginBottom: '8px' }}
                        />
                        <textarea
                          rows={4}
                          value={step.body}
                          onChange={(e) => {
                            const next = [...seqEdits];
                            next[idx] = { ...step, body: e.target.value };
                            setSeqEdits(next);
                          }}
                          style={{ ...inputStyle, resize: 'vertical' }}
                        />
                      </div>
                    ))}
                    <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                      <button
                        type="button"
                        onClick={() => void handleSaveKitAndModes({ emailSequence: seqEdits })}
                        style={primaryBtnStyle}
                      >
                        Save Email Sequence
                      </button>
                    </div>
                  </div>
                </div>

                {/* FAQ & Guardrails */}
                <div style={cardStyle}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '8px',
                      fontSize: '14px',
                      fontWeight: 700,
                      marginBottom: '10px',
                    }}
                  >
                    <ShieldCheck className="w-4 h-4 text-emerald-400" />
                    <span>Approved FAQ Guardrails (Used For Inbox Auto-Replies)</span>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {faqEdits.map((faq, idx) => (
                      <div
                        key={faq.id || idx}
                        style={{
                          background: 'rgba(15, 23, 42, 0.75)',
                          padding: '10px 12px',
                          borderRadius: '8px',
                          border: '1px solid rgba(148, 163, 184, 0.14)',
                        }}
                      >
                        <div style={{ fontSize: '12px', fontWeight: 700, color: '#7dd3fc' }}>
                          Q: {faq.question}
                        </div>
                        <div style={{ fontSize: '12px', color: '#e2e8f0', marginTop: '4px' }}>
                          A: {faq.approvedAnswer}
                        </div>
                      </div>
                    ))}
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: '1fr 1.5fr auto',
                        gap: '8px',
                        marginTop: '6px',
                      }}
                    >
                      <input
                        value={newFaqQ}
                        onChange={(e) => setNewFaqQ(e.target.value)}
                        placeholder="Add FAQ question..."
                        style={inputStyle}
                      />
                      <input
                        value={newFaqA}
                        onChange={(e) => setNewFaqA(e.target.value)}
                        placeholder="Approved factual answer..."
                        style={inputStyle}
                      />
                      <button
                        type="button"
                        onClick={() => {
                          if (!newFaqQ.trim() || !newFaqA.trim()) return;
                          const next = [
                            ...faqEdits,
                            {
                              id: `faq-${Date.now()}`,
                              question: newFaqQ.trim(),
                              approvedAnswer: newFaqA.trim(),
                            },
                          ];
                          setFaqEdits(next);
                          setNewFaqQ('');
                          setNewFaqA('');
                          void handleSaveKitAndModes({ faqRules: next });
                        }}
                        style={secondaryBtnStyle}
                      >
                        Add Rule
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* TAB 4: INBOX & AUTO-REPLIES */}
            {activeTab === 'inbox' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                {inboxLeads.length === 0 ? (
                  <div style={{ ...cardStyle, textAlign: 'center', color: '#94a3b8', fontSize: '13px' }}>
                    No lead replies detected yet. Click <strong>Check Inbox</strong> to poll IMAP and draft or send FAQ-grounded replies.
                  </div>
                ) : (
                  inboxLeads.map((lead) => (
                    <div key={lead.id} style={cardStyle}>
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          marginBottom: '10px',
                        }}
                      >
                        <div>
                          <div style={{ fontSize: '14px', fontWeight: 700, color: '#ffffff' }}>
                            {lead.companyName} ({lead.contactEmail})
                          </div>
                          <div style={{ fontSize: '11px', color: '#94a3b8' }}>
                            Receipt: {lead.receiptId}
                          </div>
                        </div>
                        <span
                          style={{
                            fontSize: '11px',
                            fontWeight: 700,
                            padding: '3px 10px',
                            borderRadius: '999px',
                            ...leadStatusBadgeStyle(lead.status),
                          }}
                        >
                          {lead.status}
                        </span>
                      </div>

                      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                        {lead.thread.map((msg) => (
                          <div
                            key={msg.id}
                            style={{
                              padding: '10px 12px',
                              borderRadius: '8px',
                              background:
                                msg.direction === 'INBOUND'
                                  ? 'rgba(37, 99, 235, 0.14)'
                                  : 'rgba(15, 23, 42, 0.75)',
                              border: '1px solid rgba(148, 163, 184, 0.16)',
                            }}
                          >
                            <div style={{ fontSize: '11px', fontWeight: 700, color: '#94a3b8', marginBottom: '4px' }}>
                              <Mail className="w-3 h-3" style={{ display: 'inline', marginRight: '5px' }} />
                              {msg.direction === 'INBOUND' ? `Reply from ${msg.from}` : `Sent to ${msg.to}`} · {msg.subject}
                            </div>
                            <div style={{ fontSize: '12.5px', color: '#e2e8f0', whiteSpace: 'pre-wrap' }}>
                              {msg.body}
                            </div>
                          </div>
                        ))}
                      </div>

                      {lead.pendingReplyDraft && (
                        <div
                          style={{
                            marginTop: '12px',
                            padding: '12px',
                            borderRadius: '10px',
                            background: 'rgba(16, 185, 129, 0.1)',
                            border: '1px solid rgba(16, 185, 129, 0.35)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '8px',
                          }}
                        >
                          <div style={{ fontSize: '12px', fontWeight: 700, color: '#6ee7b7' }}>
                            AI Drafted Reply ({lead.pendingReplyDraft.intent}) — Review &amp; Approve
                          </div>
                          <input
                            value={replyEdits[lead.id]?.subject ?? lead.pendingReplyDraft.subject}
                            onChange={(e) =>
                              setReplyEdits((prev) => ({
                                ...prev,
                                [lead.id]: {
                                  subject: e.target.value,
                                  body: prev[lead.id]?.body ?? lead.pendingReplyDraft!.body,
                                },
                              }))
                            }
                            style={inputStyle}
                          />
                          <textarea
                            rows={4}
                            value={replyEdits[lead.id]?.body ?? lead.pendingReplyDraft.body}
                            onChange={(e) =>
                              setReplyEdits((prev) => ({
                                ...prev,
                                [lead.id]: {
                                  subject: prev[lead.id]?.subject ?? lead.pendingReplyDraft!.subject,
                                  body: e.target.value,
                                },
                              }))
                            }
                            style={{ ...inputStyle, resize: 'vertical' }}
                          />
                          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                            <button
                              type="button"
                              disabled={busyAction === `reply-${lead.id}`}
                              onClick={() => void handleApproveReply(lead.id)}
                              style={primaryBtnStyle}
                            >
                              <Send className="w-3.5 h-3.5" />
                              <span>Approve &amp; Send Reply</span>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* In-App Brochure PDF Review Modal */}
      {brochureModal && (
        <div
          onClick={() => setBrochureModal(null)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 95,
            background: 'rgba(2, 6, 23, 0.85)',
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
              maxWidth: '780px',
              height: '86vh',
              borderRadius: '16px',
              overflow: 'hidden',
              background: '#0f172a',
              border: '1px solid rgba(56, 189, 248, 0.4)',
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <div
              style={{
                padding: '12px 16px',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '10px',
                borderBottom: '1px solid rgba(255,255,255,0.08)',
                background: 'rgba(15, 23, 42, 0.96)',
              }}
            >
              <div>
                <strong style={{ fontSize: '14px', color: '#fff' }}>
                  {brochureModal.companyName} — {brochureModal.docLabel || '2-Page Company Brochure PDF'}
                </strong>
                <div style={{ fontSize: '11.5px', color: '#94a3b8' }}>
                  {brochureModal.fileName}
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <a
                  href={resolveApiUrl(brochureModal.downloadUrl)}
                  target="_blank"
                  rel="noreferrer"
                  style={{ ...secondaryBtnStyle, textDecoration: 'none', padding: '6px 11px', fontSize: '12px' }}
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download PDF</span>
                </a>
                <button
                  type="button"
                  onClick={() => setBrochureModal(null)}
                  style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer', padding: '4px' }}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div style={{ flex: 1, minHeight: 0, overflow: 'hidden', position: 'relative' }}>
              {brochureLoading ? (
                <div style={{ padding: '32px', textAlign: 'center', color: '#94a3b8', fontSize: '13px' }}>
                  Loading 2-Page Brochure PDF preview...
                </div>
              ) : brochureError ? (
                <div style={{ padding: '32px', textAlign: 'center', color: '#fca5a5', fontSize: '13px' }}>
                  {brochureError}
                </div>
              ) : (
                <PdfViewer pdfData={brochurePdfBytes} fileName={brochureModal.fileName} />
              )}
            </div>
          </div>
        </div>
      )}

      {/* Twin Video Preview Modal */}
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
              maxWidth: '520px',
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
                AI Representative Preview — {previewVideo.name}
              </strong>
              <button
                type="button"
                onClick={() => setPreviewVideo(null)}
                style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer' }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <video
              src={previewVideo.url}
              controls
              autoPlay
              playsInline
              style={{ width: '100%', maxHeight: '340px', background: '#020617', display: 'block', objectFit: 'cover' }}
            />
          </div>
        </div>
      )}

      {/* Boss Report Preview Modal */}
      {bossReportModal && (
        <div
          onClick={() => setBossReportModal(null)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 95,
            background: 'rgba(2, 6, 23, 0.8)',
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
              maxWidth: '580px',
              maxHeight: '90vh',
              overflowY: 'auto',
              borderRadius: '16px',
              background: '#0f172a',
              border: '1px solid rgba(52, 211, 153, 0.4)',
              padding: '20px',
              display: 'flex',
              flexDirection: 'column',
              gap: '14px',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <MessageCircle className="w-5 h-5 text-emerald-400" />
                <strong style={{ fontSize: '15px', color: '#ffffff' }}>
                  Daily Boss Report — {bossReportModal.companyName}
                </strong>
              </div>
              <button
                type="button"
                onClick={() => setBossReportModal(null)}
                style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer' }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {bossReportModal.sent ? (
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: '10px',
                  background: 'rgba(16, 185, 129, 0.14)',
                  border: '1px solid rgba(16, 185, 129, 0.38)',
                  color: '#a7f3d0',
                  fontSize: '12px',
                  lineHeight: 1.45,
                }}
              >
                <strong>Sent to WhatsApp ({bossReportModal.ownerWhatsApp})</strong> — Note: WhatsApp Cloud API delivers outbound messages immediately when you have messaged the Nexora WhatsApp bot within the last 24 hours.
              </div>
            ) : (
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: '10px',
                  background: 'rgba(245, 158, 11, 0.14)',
                  border: '1px solid rgba(245, 158, 11, 0.4)',
                  color: '#fde68a',
                  fontSize: '12px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '10px',
                  flexWrap: 'wrap',
                }}
              >
                <span>
                  Preview Only — add your WhatsApp number in Campaign Settings to auto-deliver daily reports.
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setBossReportModal(null);
                    setShowTargetingEditor(true);
                  }}
                  style={{ ...secondaryBtnStyle, padding: '5px 10px', fontSize: '11.5px', borderColor: 'rgba(251, 191, 36, 0.5)', color: '#fde68a' }}
                >
                  Add WhatsApp Number
                </button>
              </div>
            )}

            <pre
              style={{
                margin: 0,
                padding: '14px',
                borderRadius: '12px',
                background: 'rgba(2, 6, 23, 0.72)',
                border: '1px solid rgba(148, 163, 184, 0.2)',
                color: '#e2e8f0',
                fontSize: '12.5px',
                lineHeight: 1.55,
                whiteSpace: 'pre-wrap',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                overflowX: 'auto',
              }}
            >
              {bossReportModal.reportText}
            </pre>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(bossReportModal.reportText);
                  setCopiedBossReport(true);
                  window.setTimeout(() => setCopiedBossReport(false), 2000);
                }}
                style={secondaryBtnStyle}
              >
                <Copy className="w-3.5 h-3.5" />
                <span>{copiedBossReport ? 'Copied ✓' : 'Copy Report'}</span>
              </button>
              <button
                type="button"
                onClick={() => setBossReportModal(null)}
                style={primaryBtnStyle}
              >
                <span>Close</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Campaign & Lead Settings Modal */}
      {showTargetingEditor && (() => {
        const modalCampaign =
          campaigns.find((c) => c.id === editModalCampaignId) || selectedCampaign;
        if (!modalCampaign) return null;
        return (
          <div
            onClick={() => {
              setShowTargetingEditor(false);
              setEditModalCampaignId(null);
            }}
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 95,
              background: 'rgba(2, 6, 23, 0.82)',
              backdropFilter: 'blur(6px)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '16px',
            }}
          >
            <form
              onSubmit={(e) => void handleSaveTargeting(e)}
              onClick={(e) => e.stopPropagation()}
              style={{
                width: '100%',
                maxWidth: '640px',
                maxHeight: '90vh',
                overflowY: 'auto',
                borderRadius: '16px',
                background: '#0f172a',
                border: '1px solid rgba(56, 189, 248, 0.42)',
                padding: '22px',
                display: 'flex',
                flexDirection: 'column',
                gap: '16px',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '9px' }}>
                  <Pencil className="w-4 h-4 text-sky-400" />
                  <strong style={{ fontSize: '15.5px', color: '#ffffff' }}>
                    Edit Campaign &amp; Lead Settings — {modalCampaign.companyName}
                  </strong>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setShowTargetingEditor(false);
                    setEditModalCampaignId(null);
                  }}
                  style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer' }}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))',
                  gap: '12px',
                }}
              >
                <div>
                  <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 700, color: '#cbd5e1', marginBottom: '5px' }}>
                    Ideal Target Customer *
                  </label>
                  <input
                    required
                    value={editTargetCustomer}
                    onChange={(e) => setEditTargetCustomer(e.target.value)}
                    placeholder="e.g. job recruiters, small businesses"
                    style={inputStyle}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 700, color: '#cbd5e1', marginBottom: '5px' }}>
                    Target Country / Region
                  </label>
                  <input
                    value={editTargetRegion}
                    onChange={(e) => setEditTargetRegion(e.target.value)}
                    placeholder="e.g. South Africa, Zimbabwe, Nigeria, Zambia, India"
                    style={inputStyle}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 700, color: '#cbd5e1', marginBottom: '5px' }}>
                    Sender / Sign-Off Name
                  </label>
                  <input
                    value={editOwnerName}
                    onChange={(e) => setEditOwnerName(e.target.value)}
                    placeholder="e.g. Lameck Ndhlovu"
                    style={inputStyle}
                  />
                </div>
              </div>

              {/* Visual 2-card Outreach Mode selector */}
              <div>
                <div style={{ fontSize: '11.5px', fontWeight: 700, color: '#cbd5e1', marginBottom: '6px' }}>
                  Outreach Mode
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px' }}>
                  {[
                    {
                      value: 'REVIEW_BEFORE_SEND' as const,
                      title: 'Review Before Sending',
                      desc: 'Discovers leads & drafts daily emails for your 1-click approval before dispatch.',
                    },
                    {
                      value: 'AUTO_SEND' as const,
                      title: 'Auto-Send (Autonomous)',
                      desc: 'Automatically discovers matched leads, sends daily outreach & schedules follow-ups.',
                    },
                  ].map((opt) => {
                    const active = editOutreachMode === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setEditOutreachMode(opt.value)}
                        style={{
                          textAlign: 'left',
                          padding: '12px',
                          borderRadius: '11px',
                          cursor: 'pointer',
                          border: active
                            ? '1.5px solid #38bdf8'
                            : '1px solid rgba(148, 163, 184, 0.2)',
                          background: active
                            ? 'rgba(14, 165, 233, 0.16)'
                            : 'rgba(15, 23, 42, 0.72)',
                          color: '#f8fafc',
                        }}
                      >
                        <div style={{ fontSize: '12.5px', fontWeight: 800, color: active ? '#7dd3fc' : '#ffffff', marginBottom: '3px' }}>
                          {opt.title}
                        </div>
                        <div style={{ fontSize: '11px', color: '#94a3b8', lineHeight: 1.45 }}>
                          {opt.desc}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Daily Submissions Limit with presets */}
              <div>
                <div style={{ fontSize: '11.5px', fontWeight: 700, color: '#cbd5e1', marginBottom: '6px' }}>
                  Daily Submissions Limit (1–50 / day)
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={editDailyLimit}
                    onChange={(e) =>
                      setEditDailyLimit(Math.max(1, Math.min(50, Number(e.target.value) || 1)))
                    }
                    style={{ ...inputStyle, width: '110px' }}
                  />
                  {[5, 10, 20, 30, 50].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setEditDailyLimit(preset)}
                      style={{
                        padding: '7px 12px',
                        borderRadius: '8px',
                        fontSize: '12px',
                        fontWeight: 700,
                        cursor: 'pointer',
                        border:
                          editDailyLimit === preset
                            ? '1px solid #34d399'
                            : '1px solid rgba(148, 163, 184, 0.22)',
                        background:
                          editDailyLimit === preset
                            ? 'rgba(16, 185, 129, 0.2)'
                            : 'rgba(255, 255, 255, 0.05)',
                        color: editDailyLimit === preset ? '#6ee7b7' : '#cbd5e1',
                      }}
                    >
                      {preset}/day
                    </button>
                  ))}
                </div>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))',
                  gap: '12px',
                }}
              >
                <div>
                  <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 700, color: '#cbd5e1', marginBottom: '5px' }}>
                    Inbox Reply Mode
                  </label>
                  <select
                    value={editAutoReplyMode}
                    onChange={(e) =>
                      setEditAutoReplyMode(e.target.value as 'DRAFT_FOR_APPROVAL' | 'AUTO_REPLY')
                    }
                    style={inputStyle}
                  >
                    <option value="DRAFT_FOR_APPROVAL">Draft Replies for Approval</option>
                    <option value="AUTO_REPLY">Auto-Reply using Approved FAQs</option>
                  </select>
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 700, color: '#cbd5e1', marginBottom: '5px' }}>
                    Boss Report WhatsApp Number
                  </label>
                  <input
                    type="tel"
                    value={editOwnerWhatsApp}
                    onChange={(e) => setEditOwnerWhatsApp(e.target.value)}
                    placeholder="+27 82 000 1122"
                    style={inputStyle}
                  />
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 700, color: '#cbd5e1', marginBottom: '5px' }}>
                    Campaign Context / Offer Knowledge
                  </label>
                  <textarea
                    rows={4}
                    value={editCompanyKnowledgeText}
                    onChange={(e) => setEditCompanyKnowledgeText(e.target.value)}
                    placeholder="Describe your product, offer, proof points, and what makes this campaign compelling..."
                    style={{ ...inputStyle, resize: 'vertical', fontFamily: 'inherit' }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 700, color: '#cbd5e1', marginBottom: '5px' }}>
                    Add Extra Context (Optional)
                  </label>
                  <input
                    value={editAppendContext}
                    onChange={(e) => setEditAppendContext(e.target.value)}
                    placeholder="e.g. Mention our new 14-day pilot for South African youth funds..."
                    style={inputStyle}
                  />
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', flexWrap: 'wrap', paddingTop: '4px' }}>
                <button
                  type="button"
                  onClick={() => {
                    setShowTargetingEditor(false);
                    setEditModalCampaignId(null);
                  }}
                  style={secondaryBtnStyle}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busyAction === 'save-kit'}
                  onClick={() => void handleSaveTargeting(undefined, { regenerateKit: true })}
                  style={secondaryBtnStyle}
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>{busyAction === 'save-kit' ? 'Regenerating...' : 'Save & Regenerate Content'}</span>
                </button>
                <button
                  type="submit"
                  disabled={busyAction === 'save-kit'}
                  style={primaryBtnStyle}
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>{busyAction === 'save-kit' ? 'Saving...' : 'Save Settings'}</span>
                </button>
              </div>
            </form>
          </div>
        );
      })()}
    </div>
  );
};
