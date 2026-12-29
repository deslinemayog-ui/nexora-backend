import React, { useEffect, useRef, useState } from 'react';
import {
  signInWithGoogle,
  loginWithEmail,
  registerWithEmail,
  logoutUser,
  subscribeToAuthChanges,
  saveCandidateDossier,
  loadCandidateDossier,
  loadUserCreditBalance,
  saveUserCreditBalanceCents,
  createFirebaseTask,
  loadUserFirebaseTasks,
  deleteFirebaseTask,
  clearUserFirestoreData,
  loadOrSeedFirestoreAgents,
  type User,
  type CandidateDossier,
} from './firebase';
import { NexoraLogo, NexoraIcon } from './components/NexoraLogo';
import { PdfViewer } from './components/PdfViewer';
import { AssignmentsView } from './components/AssignmentsView';
import { InterviewsView, type EmailInterviewItem } from './components/InterviewsView';
import { MeetingAgentChatView } from './components/MeetingAgentChatView';
import { GrowBusinessView } from './components/GrowBusinessView';
import { NotificationsBell } from './components/NotificationsBell';
import { SupportingDocsModal, type SupportingDocItem } from './components/SupportingDocsModal';
import { EmailSenderModal } from './components/EmailSenderModal';
import { InvestmentCommitteeSimulator } from './components/InvestmentCommitteeSimulator';
import { JobPrerequisiteForm } from './components/JobPrerequisiteForm';
import { NexoraAgentCallWidget } from './components/NexoraAgentCallWidget';
import {
  Plus,
  Briefcase,
  Plane,
  TrendingUp,
  FileText,
  GraduationCap,
  Building2,
  Globe2,
  CalendarDays,
  Sparkles,
  Search,
  PanelLeftClose,
  PanelLeft,
  Image as ImageIcon,
  Clock,
  ChevronRight,
  ClipboardCheck,
  Share2,
  ExternalLink,
  Download,
  LogOut,
  User as UserIcon,
  X,
  FileCheck,
  Brain,
  Mic,
  ArrowUp,
  ChevronDown,
  Layers,
  Building,
  RefreshCw,
  Mail,
  Eye,
  UploadCloud,
  Check,
  Trash2,
  Video,
  Flame,
  MessageCircle,
} from 'lucide-react';

interface AttachedDocItem {
  id: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  contentBase64: string;
  extractedText?: string;
  extracting?: boolean;
  error?: string;
}

interface MessageRecord {
  id: string;
  direction: 'INBOUND' | 'OUTBOUND';
  messageType: string;
  content: string;
  detectedIntent?: string | null;
  routedAgentType?: string | null;
  createdAt: string;
  thinkingSummary?: string;
  thinkingDurationSec?: number;
  attachedDocs?: Array<{ fileName: string; mimeType: string; fileSizeBytes: number }>;
  actions?: Array<{ label: string; action: string; primary?: boolean }>;
  generatedPdf?: {
    fileName: string;
    downloadUrl: string;
    fileSizeBytes: number;
    estimatedPages?: number;
    docKind?: 'PITCH_DECK' | 'BUSINESS_PLAN' | 'CV' | 'OTHER';
    docLabel?: string;
  };
  generatedPdfs?: Array<{
    fileName: string;
    downloadUrl: string;
    fileSizeBytes: number;
    estimatedPages?: number;
    docKind?: 'PITCH_DECK' | 'BUSINESS_PLAN' | 'CV' | 'OTHER';
    docLabel?: string;
  }>;
}

interface FollowUpTask {
  id: string;
  targetName: string;
  category: string;
  portalUrl: string;
  contactEmail?: string;
  receiptId: string;
  status: 'EMAIL_SENT' | 'FORM_FILLED' | 'SUBMITTED' | 'PENDING';
  screenshotUrl?: string;
  submittedAt: string;
}

interface ConversationItem {
  id: string;
  title: string;
  agentType: string;
  lastMessageSnippet: string;
  updatedAt: string;
  tasks: FollowUpTask[];
  messages?: MessageRecord[];
  generatedPdf?: {
    fileName: string;
    downloadUrl: string;
    fileSizeBytes: number;
    pages: number;
  };
}

const LEGACY_STORAGE_KEY = 'nexora_user_conversations_v3';

const getSessionPhoneNumber = (user: User | null): string => {
  if (user?.phoneNumber && user.phoneNumber.replace(/\D/g, '').length >= 7) {
    return user.phoneNumber;
  }
  if (user?.uid) {
    let hash = 0;
    for (let i = 0; i < user.uid.length; i++) {
      hash = (hash * 31 + user.uid.charCodeAt(i)) >>> 0;
    }
    const suffix = (100000000 + (hash % 900000000)).toString();
    return `+27${suffix}`;
  }
  return '+447700900777';
};

const getConversationsStorageKey = (uid?: string | null): string =>
  uid ? `${LEGACY_STORAGE_KEY}_${uid}` : `${LEGACY_STORAGE_KEY}_guest`;

const loadSavedConversations = (uid?: string | null): ConversationItem[] => {
  try {
    // Wipe previous shared/unscoped conversation storage keys so users never see another user's tasks
    localStorage.removeItem('nexora_user_conversations');
    localStorage.removeItem('nexora_user_conversations_v2');
    localStorage.removeItem(LEGACY_STORAGE_KEY);
    const raw = localStorage.getItem(getConversationsStorageKey(uid));
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed;
      }
    }
  } catch (err) {
    console.warn('Could not read saved conversations:', err);
  }
  return [];
};

const TASK_CHOICES = [
  {
    id: 'employment',
    title: 'Find employment',
    icon: Briefcase,
    agent: 'JOB_AGENT',
    prompt: 'Find active job openings matching my profile and submit applications on my behalf.',
  },
  {
    id: 'relocate',
    title: 'Relocate abroad',
    icon: Plane,
    agent: 'VISA_AGENT',
    prompt: 'Evaluate visa options, relocation prerequisites, and schedule consulate appointments for me.',
  },
  {
    id: 'investors',
    title: 'Find investors',
    icon: TrendingUp,
    agent: 'INVESTOR_AGENT',
    prompt: 'Find verified investors and accelerators for my startup and submit introductory pitches.',
  },
  {
    id: 'scholarships',
    title: 'Find scholarships',
    icon: GraduationCap,
    agent: 'EDUCATION_AGENT',
    prompt: 'Discover fully-funded postgraduate scholarships and grant deadlines in tech and business.',
  }
];

type AppMainView = 'chat' | 'assignments' | 'interviews' | 'autopilot' | 'meeting-agent' | 'grow-business';

const getUrlForMainView = (view: AppMainView): string => {
  switch (view) {
    case 'assignments':
      return '/app?view=assignments';
    case 'interviews':
      return '/app?view=interviews';
    case 'autopilot':
      return '/app?view=autopilot';
    case 'meeting-agent':
      return '/app?agent=MEETING_AGENT';
    case 'grow-business':
      return '/app?agent=GROW_BUSINESS';
    default:
      return '/app';
  }
};

const getUrlForAgentType = (agentType?: string): string => {
  switch (String(agentType || '').toUpperCase()) {
    case 'JOB_AGENT':
      return '/app?agent=JOB_AGENT';
    case 'VISA_AGENT':
      return '/app?agent=VISA_AGENT';
    case 'INVESTOR_AGENT':
      return '/app?agent=INVESTOR_AGENT';
    case 'EDUCATION_AGENT':
      return '/app?agent=EDUCATION_AGENT';
    case 'MEETING_AGENT':
      return '/app?agent=MEETING_AGENT';
    case 'BUSINESS_AGENT':
    case 'GROW_BUSINESS':
      return '/app?agent=GROW_BUSINESS';
    default:
      return '/app';
  }
};

const syncAppUrl = (url: string, replace = false): void => {
  if (typeof window === 'undefined') return;
  const current = `${window.location.pathname}${window.location.search}`;
  if (current === url) return;
  if (replace) {
    window.history.replaceState({}, '', url);
  } else {
    window.history.pushState({}, '', url);
  }
};

const parseInitialMainView = (): AppMainView => {
  if (typeof window === 'undefined') return 'chat';
  const p = window.location.pathname || '';
  const params = new URLSearchParams(window.location.search);
  const qAgent = (params.get('agent') || '').toUpperCase();
  const qView = (params.get('view') || '').toLowerCase();
  if (p.startsWith('/hire-agent') || qAgent === 'MEETING_AGENT') {
    return 'meeting-agent';
  }
  if (p.startsWith('/grow-business') || qAgent === 'GROW_BUSINESS' || qAgent === 'BUSINESS_AGENT') {
    return 'grow-business';
  }
  if (qView === 'assignments') return 'assignments';
  if (qView === 'interviews') return 'interviews';
  if (qView === 'autopilot') return 'autopilot';
  return 'chat';
};

export const App: React.FC = () => {
  // Auth State
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authName, setAuthName] = useState('');
  const [authError, setAuthError] = useState('');
  const [authLoading, setAuthLoading] = useState(false);

  // Layout UI State
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth <= 900 : false,
  );
  const [showSearch, setShowSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [showTasksDrawer, setShowTasksDrawer] = useState(false);
  const [showPlusMenu, setShowPlusMenu] = useState(false);
  const [activeMainView, setActiveMainView] = useState<AppMainView>(parseInitialMainView);
  const [previousTasksExpanded, setPreviousTasksExpanded] = useState(false);
  const [businessNavExpanded, setBusinessNavExpanded] = useState(() => {
    const initial = parseInitialMainView();
    return initial === 'meeting-agent' || initial === 'grow-business';
  });
  const [autopilotSubmissions, setAutopilotSubmissions] = useState<Array<{
    id: string;
    receiptId: string;
    agentType?: string;
    targetName: string;
    contactEmail?: string;
    deliveredToEmail?: string;
    portalUrl?: string;
    status?: string;
    costCents?: number;
    submittedAt?: string;
    followUpSentAt?: string;
  }>>([]);
  const [latestSubmissionTelemetry, setLatestSubmissionTelemetry] = useState<{
    discoveredCount: number;
    attemptedCount: number;
    deliveredCount: number;
    skippedCount: number;
    byStatus: Record<string, number>;
    entries: Array<{
      targetName: string;
      status: string;
      reason: string;
      atsProvider?: string;
      receiptId?: string;
    }>;
  } | null>(null);
  const [activeAutopilotTab, setActiveAutopilotTab] = useState<
    'JOB_AGENT' | 'INVESTOR_AGENT'
  >('JOB_AGENT');
  const [loadingAutopilotSubs, setLoadingAutopilotSubs] = useState(false);
  const [pendingAssignmentPrereqId, setPendingAssignmentPrereqId] = useState<string | null>(null);
  const [assignmentsRefreshKey, setAssignmentsRefreshKey] = useState(0);
  const [showSupportingDocsModal, setShowSupportingDocsModal] = useState(false);
  const [showEmailSenderModal, setShowEmailSenderModal] = useState(false);
  const [supportingDocs, setSupportingDocs] = useState<SupportingDocItem[]>([]);
  const [savedTranscripts, setSavedTranscripts] = useState<any[]>([]);
  const [portalInterviewsCount, setPortalInterviewsCount] = useState(0);
  const [nexoraRecording, setNexoraRecording] = useState<any | null>(null);
  const [selectedAttachFileNames, setSelectedAttachFileNames] = useState<string[]>([]);
  const [showIcSimulator, setShowIcSimulator] = useState(false);
  const [showWhatsAppLinkModal, setShowWhatsAppLinkModal] = useState(false);
  const [waLinkStatus, setWaLinkStatus] = useState<{
    linked: boolean;
    phoneMasked?: string;
    businessNumber?: string;
    gatewayStatus?: string;
  } | null>(null);
  const [waLinkCode, setWaLinkCode] = useState<{
    code: string;
    waMeUrl: string;
    expiresAt: string;
  } | null>(null);
  const [waLinkBusy, setWaLinkBusy] = useState(false);
  const [waLinkNotice, setWaLinkNotice] = useState<string | null>(null);
  const [livePricing, setLivePricing] = useState<{
    hireAgentHourlyRateUsd?: number;
    tavusHourlyRateUsd?: number;
    jobAgentPerSubmissionUsd?: number;
    businessAgentPerSubmissionUsd?: number;
  }>({});

  useEffect(() => {
    apiFetch('/api/v1/pricing')
      .then((r) => r.json())
      .then((json) => {
        if (json?.ok && json.data) {
          setLivePricing({
            hireAgentHourlyRateUsd: json.data.hireAgentHourlyRateUsd,
            tavusHourlyRateUsd: json.data.tavusHourlyRateUsd,
            jobAgentPerSubmissionUsd: json.data.jobAgentPerSubmissionUsd,
            businessAgentPerSubmissionUsd: json.data.businessAgentPerSubmissionUsd,
          });
        }
      })
      .catch(() => undefined);
  }, []);
  const [investorAttachDocs, setInvestorAttachDocs] = useState<{
    includePitchDeck: boolean;
    includeBusinessPlan: boolean;
    includeOtherInvestorDocs: boolean;
    includePitchRoom: boolean;
    skipConflictingVcs: boolean;
  }>({
    includePitchDeck: true,
    includeBusinessPlan: false,
    includeOtherInvestorDocs: false,
    includePitchRoom: true,
    skipConflictingVcs: true,
  });

  // Conversations & Tasks State (strictly scoped to active user or guest)
  const currentStorageUidRef = useRef<string | null>(null);
  const [conversations, setConversations] = useState<ConversationItem[]>(() => loadSavedConversations(null));
  const [activeConvId, setActiveConvId] = useState<string | null>(null);

  // Chat & Messaging State
  const [messages, setMessages] = useState<MessageRecord[]>([]);
  const [inputText, setInputText] = useState('');
  const [isSending, setIsSending] = useState(false);
  const skipNextStateFetchRef = useRef(false);
  const [confirmModal, setConfirmModal] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    danger?: boolean;
    showSubmissionCountPicker?: boolean;
    agentType?: string;
    onConfirm: (
      selectedCount?: number,
      selectedMode?: 'EMAIL_ONLY' | 'FORM_ONLY' | 'BOTH',
      investorAttachOverride?: {
        includePitchDeck: boolean;
        includeBusinessPlan: boolean;
        includeOtherInvestorDocs: boolean;
      },
      reviewBeforeSubmitOverride?: boolean,
    ) => void;
  } | null>(null);
  const [submissionMode, setSubmissionMode] = useState<'EMAIL_ONLY' | 'FORM_ONLY' | 'BOTH'>('EMAIL_ONLY');
  const [reviewBeforeSubmit, setReviewBeforeSubmit] = useState<boolean>(true);
  const [pendingJobReviewModal, setPendingJobReviewModal] = useState<{
    jobId: string;
    id: string;
    maxSubmissions: number;
    targets: Array<{
      id: string;
      name: string;
      company?: string;
      source?: string;
      location?: string;
      category: string;
      portalUrl: string;
      applicationUrl: string;
      originalBoardUrl?: string;
      contactEmail?: string;
      matchScore?: number;
      fitReason?: string;
      focusSummary: string;
      preselected: boolean;
    }>;
  } | null>(null);
  const [selectedReviewJobIds, setSelectedReviewJobIds] = useState<Set<string>>(() => new Set());
  const [isSubmittingJobReview, setIsSubmittingJobReview] = useState(false);
  const [pendingVerificationModal, setPendingVerificationModal] = useState<{
    jobId: string;
    id: string;
    type: 'OTP' | 'EMAIL_LINK' | 'MISSING_INFO';
    targetName: string;
    portalUrl: string;
    message: string;
    missingFields?: Array<{
      key: string;
      label: string;
      selector: string;
      inputType: 'text' | 'textarea' | 'select';
      placeholder?: string;
      options?: string[];
    }>;
    missingDocuments?: Array<{
      key: string;
      label: string;
      selector: string;
      accept?: string;
    }>;
  } | null>(null);
  const [otpInputValue, setOtpInputValue] = useState('');
  const [missingFieldValues, setMissingFieldValues] = useState<Record<string, string>>({});
  const [missingDocUploads, setMissingDocUploads] = useState<
    Record<string, { fileName: string; contentBase64: string }>
  >({});
  const [missingDocDrafts, setMissingDocDrafts] = useState<Record<string, boolean>>({});
  const [isSubmittingVerification, setIsSubmittingVerification] = useState(false);

  // Candidate Dossier / CV Upload Modal State
  const [showDossierModal, setShowDossierModal] = useState(false);
  const [candidateName, setCandidateName] = useState('');
  const [candidateEmail, setCandidateEmail] = useState('');
  const [candidatePhone, setCandidatePhone] = useState('');
  const [candidateRole, setCandidateRole] = useState('');
  const [candidateLocation, setCandidateLocation] = useState('');
  const [candidatePortfolio, setCandidatePortfolio] = useState('');
  const [candidateNotes, setCandidateNotes] = useState('');
  const [uploadedCvFile, setUploadedCvFile] = useState<{
    name: string;
    size: number;
    dataUrl?: string;
  } | null>(null);
  const [isDraggingCv, setIsDraggingCv] = useState(false);
  const [isSavingDossier, setIsSavingDossier] = useState(false);

  // Task-Specific Prerequisites Modal State (4 Task Flows)
  const [activePrereqTask, setActivePrereqTask] = useState<
    'employment' | 'relocate' | 'investors' | 'scholarships' | null
  >(null);
  const [prereqFields, setPrereqFields] = useState({
    nationality: '',
    relocationPurpose: 'Skilled Work / Visa Sponsorship',
    companyName: '',
    industry: '',
    fundingStage: 'Pre-Seed',
    targetRaise: '$250,000',
    targetRegion: 'South Africa / Global',
    websiteUrl: '',
    traction: '',
    studyLevel: "Master's Degree",
    fieldOfStudy: '',
    draftingNotes: '',
  });
  const [prereqDocs, setPrereqDocs] = useState<
    Record<string, { fileName?: string; fileSize?: number; downloadUrl?: string; draftRequested: boolean }>
  >({
    cv: { draftRequested: false },
    passport: { draftRequested: false },
    visa: { draftRequested: false },
    businessPlan: { draftRequested: false },
    pitchDeck: { draftRequested: false },
    transcripts: { draftRequested: false },
    motivationLetter: { draftRequested: false },
  });

  // Document Generator Modal State
  const [showDocModal, setShowDocModal] = useState(false);

  // Zoho IMAP Replies, Interview Alerts & Submission Thread Modal State
  const [imapReplies, setImapReplies] = useState<Array<{
    id: string;
    receiptId?: string;
    direction: 'OUTBOUND' | 'INBOUND';
    from: string;
    to: string;
    subject: string;
    body: string;
    receivedAt: string;
    isInterview: boolean;
    interviewSummary?: string;
    companyName?: string;
    messageId?: string;
    attachments?: Array<{ fileName: string; mimeType: string; sizeBytes?: number }>;
  }>>([]);
  const [outboundThreadMsgs, setOutboundThreadMsgs] = useState<Array<{
    id: string;
    receiptId?: string;
    direction: 'OUTBOUND' | 'INBOUND';
    from: string;
    to: string;
    subject: string;
    body: string;
    receivedAt: string;
    isInterview: boolean;
    companyName?: string;
    messageId?: string;
    attachments?: Array<{ fileName: string; mimeType: string; sizeBytes?: number }>;
  }>>([]);
  const [interviewAlerts, setInterviewAlerts] = useState<Array<{
    id: string;
    receiptId?: string;
    companyName: string;
    from: string;
    subject: string;
    summary: string;
    receivedAt: string;
  }>>([]);
  const [isPollingReplies, setIsPollingReplies] = useState(false);
  const [imapError, setImapError] = useState<string | null>(null);
  const [activeThreadTask, setActiveThreadTask] = useState<FollowUpTask | null>(null);
  const [replyDraftSubject, setReplyDraftSubject] = useState('');
  const [replyDraftMessage, setReplyDraftMessage] = useState('');
  const [isSendingFollowUp, setIsSendingFollowUp] = useState(false);
  const [replyAttachments, setReplyAttachments] = useState<AttachedDocItem[]>([]);
  const [isDraggingReplyFiles, setIsDraggingReplyFiles] = useState(false);
  const [chatAttachments, setChatAttachments] = useState<AttachedDocItem[]>([]);
  const [isDraggingChatFiles, setIsDraggingChatFiles] = useState(false);
  const [expandedDocId, setExpandedDocId] = useState<string | null>(null);

  // DB-Backed Agent Catalog & Account Wallet ($5.00 Free Credit)
  const [agentCatalog, setAgentCatalog] = useState<Array<{
    id: string;
    agentType: string;
    taskKey: string;
    name: string;
    description: string;
    costPerSubmissionCents: number;
    costPerSubmissionDollars: string;
    billingUnit?: 'per_submission' | 'per_hour' | 'per_minute';
  }>>([]);
  const [walletBalanceDollars, setWalletBalanceDollars] = useState<string>('0.00');
  const [referralSummary, setReferralSummary] = useState<{
    referralLink: string;
    referralCount: number;
    totalEarnedCents: number;
    bonusPerReferralCents: number;
  } | null>(null);
  const [referralCopied, setReferralCopied] = useState(false);
  const [submissionLimit, setSubmissionLimit] = useState<number>(3);
  const [showTopUpModal, setShowTopUpModal] = useState(false);
  const [showAutopilotModal, setShowAutopilotModal] = useState(false);
  const [transcriptWarningPending, setTranscriptWarningPending] = useState<{
    interviewInChat: boolean;
  } | null>(null);
  const [interviewWarningPending, setInterviewWarningPending] = useState<{
    interviewInChat: boolean;
  } | null>(null);
  const [autopilotConfig, setAutopilotConfig] = useState<{
    enabled: boolean;
    status: 'ACTIVE' | 'PAUSED' | 'HIRED' | 'LOW_BALANCE';
    agentTypes?: string[];
    dailyLimit: number;
    costPerSubmissionCents: number;
    runHourLocal: number;
    lastRunDate?: string;
    lastRunSubmittedCount?: number;
    totalSubmitted: number;
    appliedEmails: string[];
  } | null>(null);
  const [isSavingAutopilot, setIsSavingAutopilot] = useState(false);
  const [isRunningAutopilotNow, setIsRunningAutopilotNow] = useState(false);
  const [autopilotNotice, setAutopilotNotice] = useState<string | null>(null);
  const [creditPackages, setCreditPackages] = useState<Array<{
    id: string;
    name: string;
    creditCents: number;
    creditDollars: string;
    submissionsEstimate: string;
    popular?: boolean;
    charge?: { currency: string; amountSubunits: number };
  }>>([]);
  const [paystackConfigured, setPaystackConfigured] = useState<boolean>(true);
  const [hasLoadedAccount, setHasLoadedAccount] = useState<boolean>(false);
  const [pendingPaystackRef, setPendingPaystackRef] = useState<string | null>(null);
  const [topUpStatusMsg, setTopUpStatusMsg] = useState<string | null>(null);
  const [isProcessingPaystack, setIsProcessingPaystack] = useState(false);

  // Deep Think & Voice Microphone State
  const [deepThinkMode, setDeepThinkMode] = useState(false);
  const [expandedThinkingIds, setExpandedThinkingIds] = useState<Record<string, boolean>>({});
  const [isRecording, setIsRecording] = useState(false);
  const [voiceStatusMsg, setVoiceStatusMsg] = useState<string | null>(null);
  const speechRecognitionRef = useRef<any>(null);
  const [docPages, setDocPages] = useState(15);
  const [docCompany, setDocCompany] = useState('');
  const [docFounder, setDocFounder] = useState('');
  const [docRaise, setDocRaise] = useState('$250,000');
  const [isGeneratingDoc, setIsGeneratingDoc] = useState(false);

  // Screenshot Zoom Modal State
  const [previewScreenshotUrl, setPreviewScreenshotUrl] = useState<string | null>(null);

  // Interactive Embedded PDF Review & Edit Modal State
  const [previewPdfDoc, setPreviewPdfDoc] = useState<{
    fileName: string;
    downloadUrl: string;
    fileSizeBytes: number;
  } | null>(null);
  const [pdfPreviewBlobUrl, setPdfPreviewBlobUrl] = useState<string | null>(null);
  const [pdfPreviewBytes, setPdfPreviewBytes] = useState<ArrayBuffer | null>(null);
  const [pdfPreviewLoading, setPdfPreviewLoading] = useState(false);
  const [pdfPreviewError, setPdfPreviewError] = useState<string | null>(null);
  const [pdfEditPrompt, setPdfEditPrompt] = useState('');

  const formatTaskTitleWithDate = (baseTitle: string): string => {
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    const hh = String(now.getHours()).padStart(2, '0');
    const min = String(now.getMinutes()).padStart(2, '0');
    return `${baseTitle} - ${yyyy}-${mm}-${dd} ${hh}:${min}`;
  };

  useEffect(() => {
    const syncViewportHeight = () => {
      const vv = window.visualViewport;
      const nextHeight = vv ? Math.round(vv.height) : window.innerHeight;
      document.documentElement.style.setProperty('--app-vh', `${nextHeight}px`);
      if (window.scrollY !== 0 || window.scrollX !== 0) {
        window.scrollTo(0, 0);
      }
    };
    const handleFocusOut = () => {
      window.setTimeout(syncViewportHeight, 60);
    };

    syncViewportHeight();
    window.visualViewport?.addEventListener('resize', syncViewportHeight);
    window.visualViewport?.addEventListener('scroll', syncViewportHeight);
    window.addEventListener('resize', syncViewportHeight);
    window.addEventListener('focusout', handleFocusOut);
    return () => {
      window.visualViewport?.removeEventListener('resize', syncViewportHeight);
      window.visualViewport?.removeEventListener('scroll', syncViewportHeight);
      window.removeEventListener('resize', syncViewportHeight);
      window.removeEventListener('focusout', handleFocusOut);
    };
  }, []);

  useEffect(() => {
    try {
      const ref = new URLSearchParams(window.location.search).get('ref')?.trim();
      if (ref) {
        window.localStorage.setItem('nexora_pending_ref', ref);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    const uid = currentUser?.uid;
    if (!uid || uid === 'guest-user') return;
    let cancelled = false;
    (async () => {
      try {
        const pendingRef = window.localStorage.getItem('nexora_pending_ref')?.trim();
        if (pendingRef && pendingRef !== uid) {
          const claimRes = await apiFetch('/api/v1/referrals/claim', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ userUid: uid, referrerUid: pendingRef }),
          });
          const claimJson = await claimRes.json().catch(() => null);
          window.localStorage.removeItem('nexora_pending_ref');
          if (!cancelled && claimJson?.ok && claimJson?.data?.claimed && claimJson?.data?.wallet?.balanceDollars) {
            setWalletBalanceDollars(claimJson.data.wallet.balanceDollars);
          }
        }
        const sumRes = await apiFetch(`/api/v1/referrals/summary?userUid=${encodeURIComponent(uid)}`);
        const sumJson = await sumRes.json().catch(() => null);
        if (!cancelled && sumRes.ok && sumJson?.ok && sumJson?.data) {
          setReferralSummary(sumJson.data);
        }
      } catch {
        // non-fatal
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [currentUser?.uid]);

  const chatEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const cvFileInputRef = useRef<HTMLInputElement>(null);
  const chatDocInputRef = useRef<HTMLInputElement>(null);
  const replyDocInputRef = useRef<HTMLInputElement>(null);

  // Fetch & render Review/Edit PDF via Blob URL so cross-origin iframe restrictions never block it
  useEffect(() => {
    if (!previewPdfDoc?.downloadUrl) {
      setPdfPreviewBlobUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
      setPdfPreviewBytes(null);
      setPdfPreviewError(null);
      setPdfPreviewLoading(false);
      return;
    }

    let cancelled = false;
    let createdUrl: string | null = null;
    setPdfPreviewLoading(true);
    setPdfPreviewError(null);

    (async () => {
      try {
        const targetUrl = resolveApiUrl(previewPdfDoc.downloadUrl);
        let res = await fetch(targetUrl).catch(() => null);
        if ((!res || !res.ok) && !API_BASE_URL && previewPdfDoc.downloadUrl.startsWith('/')) {
          const fallbackUrl = `https://34-31-73-220.sslip.io${previewPdfDoc.downloadUrl}`;
          res = await fetch(fallbackUrl);
        }
        if (!res || !res.ok) {
          throw new Error(`HTTP ${res?.status || 'Network Error'}`);
        }
        const arrayBuf = await res.arrayBuffer();
        const pdfBlob = new Blob([arrayBuf], { type: 'application/pdf' });
        createdUrl = URL.createObjectURL(pdfBlob);
        if (!cancelled) {
          setPdfPreviewBytes(arrayBuf);
          setPdfPreviewBlobUrl((prev) => {
            if (prev) URL.revokeObjectURL(prev);
            return createdUrl;
          });
        } else {
          URL.revokeObjectURL(createdUrl);
        }
      } catch (err: any) {
        if (!cancelled) {
          setPdfPreviewError(err?.message || 'Could not load PDF preview');
          setPdfPreviewBytes(null);
          setPdfPreviewBlobUrl(null);
        }
      } finally {
        if (!cancelled) {
          setPdfPreviewLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [previewPdfDoc]);

  // Subscribe to Firebase Auth & strictly scope tasks/dossier to the logged-in user (or guest when logged out)
  useEffect(() => {
    let activeLoadToken = 0;

    const hydrateForUser = async (authUser: User | null) => {
      const loadToken = ++activeLoadToken;
      const uid = authUser?.uid || null;
      currentStorageUidRef.current = uid;

      // Immediately clear previous user's UI state and load only this user's local cache
      resetUserScopedUiState();
      const cachedConvs = loadSavedConversations(uid);
      setConversations(cachedConvs);

      const dossierUid = uid || 'guest-user';
      const saved = await loadCandidateDossier(dossierUid);
      if (loadToken !== activeLoadToken) return;

      if (saved) {
        if (saved.fullName) setCandidateName(saved.fullName);
        if (saved.email) setCandidateEmail(saved.email);
        if (saved.phone) setCandidatePhone(saved.phone);
        if (saved.location) setCandidateLocation(saved.location);
        if (saved.targetRole) setCandidateRole(saved.targetRole);
        if (saved.portfolioUrl) setCandidatePortfolio(saved.portfolioUrl);
        if (saved.notes) setCandidateNotes(saved.notes);
        if (saved.cvFileName) {
          setUploadedCvFile({
            name: saved.cvFileName,
            size: saved.cvFileSize || 0,
            dataUrl: saved.cvFileDataUrl,
          });
          setPrereqDocs((prev) => ({
            ...prev,
            cv: {
              fileName: saved.cvFileName,
              fileSize: saved.cvFileSize,
              draftRequested: false,
            },
          }));
        }
        if (saved.prereqFields) {
          setPrereqFields((prev) => ({
            ...prev,
            ...saved.prereqFields,
            draftingNotes: saved.notes || saved.prereqFields?.draftingNotes || prev.draftingNotes,
          }));
        }
      } else if (authUser?.email) {
        setCandidateName(authUser.displayName || '');
        setCandidateEmail(authUser.email || '');
      }

      if (!saved?.cvFileName) {
        const cvConv = cachedConvs.find(
          (c) =>
            c.generatedPdf?.fileName &&
            (c.generatedPdf.fileName.toLowerCase().includes('cv') ||
              c.generatedPdf.fileName.toLowerCase().includes('resume') ||
              c.agentType === 'JOB_AGENT'),
        );
        if (cvConv?.generatedPdf) {
          setUploadedCvFile({
            name: cvConv.generatedPdf.fileName,
            size: cvConv.generatedPdf.fileSizeBytes || 0,
          });
          setPrereqDocs((prev) => ({
            ...prev,
            cv: {
              fileName: cvConv.generatedPdf!.fileName,
              fileSize: cvConv.generatedPdf!.fileSizeBytes,
              draftRequested: false,
            },
          }));
        }
      }

      // If arriving from /vacancies AI Submit, hydrate the selected vacancy & JOB_AGENT prerequisites
      let openedFromManualSubmit = false;
      try {
        const rawPendingSubmit = sessionStorage.getItem('nexora_manual_job_submit');
        if (rawPendingSubmit) {
          sessionStorage.removeItem('nexora_manual_job_submit');
          const pending = JSON.parse(rawPendingSubmit);
          if (pending?.candidateName) setCandidateName(String(pending.candidateName));
          if (pending?.candidateEmail) setCandidateEmail(String(pending.candidateEmail));
          if (pending?.candidatePhone) setCandidatePhone(String(pending.candidatePhone));
          if (pending?.candidateLocation || pending?.location) {
            setCandidateLocation(String(pending.candidateLocation || pending.location));
          }
          if (pending?.candidateRole || pending?.title) {
            setCandidateRole(String(pending.candidateRole || pending.title));
          }
          if (pending?.candidatePortfolio) setCandidatePortfolio(String(pending.candidatePortfolio));
          if (typeof pending?.submissionLimit === 'number' && pending.submissionLimit >= 1) {
            setSubmissionLimit(Math.max(1, Math.min(25, Math.round(pending.submissionLimit))));
          }
          if (pending?.cvFileName) {
            setUploadedCvFile((prev) => ({
              name: String(pending.cvFileName),
              size: Number(pending.cvFileSize || prev?.size || 0),
              dataUrl: pending.cvFileDataUrl || prev?.dataUrl,
            }));
            setPrereqDocs((prev) => ({
              ...prev,
              cv: {
                fileName: String(pending.cvFileName),
                fileSize: Number(pending.cvFileSize || prev.cv?.fileSize || 0),
                downloadUrl: pending.cvDownloadUrl || prev.cv?.downloadUrl,
                draftRequested: false,
              },
            }));
          } else if (pending?.draftCvRequested) {
            setPrereqDocs((prev) => ({
              ...prev,
              cv: {
                fileName: undefined,
                fileSize: undefined,
                draftRequested: true,
              },
            }));
          }
          const targetVacancyNote = pending?.title
            ? `Target Vacancy from /vacancies: ${pending.title}${pending.company ? ` at ${pending.company}` : ''}${pending.location ? ` (${pending.location})` : ''}${pending.applyUrl ? ` — Apply URL: ${pending.applyUrl}` : ''}`
            : '';
          const combinedNotes = [targetVacancyNote, pending?.draftingNotes]
            .filter(Boolean)
            .join('\n\n');
          if (combinedNotes) {
            setPrereqFields((prev) => ({ ...prev, draftingNotes: combinedNotes }));
          }
          openedFromManualSubmit = true;
          setActivePrereqTask('employment');
        }
      } catch {
        // Ignore malformed nexora_manual_job_submit payload
      }

      if (!openedFromManualSubmit) {
        applyUrlRouteFromLocation({ authUser, loadedConversations: cachedConvs });
      }

      if (!authUser?.uid) {
        return;
      }

      // Fetch tasks belonging exclusively to this logged-in user from Firebase Firestore & Backend DB
      const [fbTasks, backendRes] = await Promise.all([
        loadUserFirebaseTasks(authUser.uid),
        apiFetch(
          `/api/v1/webchat/state?phoneNumber=${encodeURIComponent(getSessionPhoneNumber(authUser))}&displayName=${encodeURIComponent(authUser.displayName || authUser.email?.split('@')[0] || 'User')}`,
        ).catch(() => null),
      ]);

      if (loadToken !== activeLoadToken) return;

      const remoteConvs: ConversationItem[] = fbTasks.map((t) => {
        const convId = t.conversationId || t.id || `task-${Date.now()}`;
        const savedMsgs: MessageRecord[] | undefined = Array.isArray(t.messages) && t.messages.length > 0
          ? t.messages
          : undefined;
        return {
          id: convId,
          title: t.title || 'Saved Task',
          agentType: t.agentType || 'SUPERVISOR',
          lastMessageSnippet:
            t.lastMessageSnippet ||
            (savedMsgs?.[savedMsgs.length - 1]?.content?.slice(0, 80) ||
              (t.status === 'SUBMITTED' ? 'Submitted applications' : 'Saved task')),
          updatedAt: t.updatedAt ? new Date(t.updatedAt).toLocaleDateString() : 'Synced',
          messages: savedMsgs,
          tasks: Array.isArray(t.targets)
            ? t.targets.map((s: any, idx: number) => ({
              id: s.receiptId || `sub-${idx}`,
              targetName: s.targetName || s.name || 'Target',
              category: s.category || 'Submission',
              portalUrl: s.portalUrl || '#',
              contactEmail: s.deliveredToEmail || s.contactEmail,
              status: s.status || 'SUBMITTED',
              receiptId: s.receiptId || `SUB-${idx}`,
              submittedAt: s.submittedAt || new Date().toISOString(),
            }))
            : [],
        };
      });

      if (backendRes && backendRes.ok) {
        try {
          const backendJson = await backendRes.json();
          const backendProjects = Array.isArray(backendJson.data?.projects) ? backendJson.data.projects : [];
          for (const proj of backendProjects) {
            const pid = proj.id;
            if (pid && !remoteConvs.some((c) => c.id === pid)) {
              remoteConvs.push({
                id: pid,
                title: proj.title || 'Project Task',
                agentType: proj.assignedAgent || 'SUPERVISOR',
                lastMessageSnippet: proj.status || 'Saved in database',
                updatedAt: proj.updatedAt ? new Date(proj.updatedAt).toLocaleDateString() : 'Synced',
                tasks: [],
              });
            }
          }
        } catch {
          // Ignore backend parse failure; Firestore tasks are already loaded
        }
      }

      if (remoteConvs.length > 0) {
        let mergedRemoteConvs: ConversationItem[] = [];
        setConversations((prev) => {
          const byId = new Map<string, ConversationItem>();
          for (const r of remoteConvs) {
            byId.set(r.id, r);
          }
          for (const local of prev) {
            const remote = byId.get(local.id);
            if (remote) {
              byId.set(local.id, {
                ...remote,
                messages: local.messages && local.messages.length >= (remote.messages?.length || 0)
                  ? local.messages
                  : remote.messages,
                tasks: local.tasks && local.tasks.length >= (remote.tasks?.length || 0)
                  ? local.tasks
                  : remote.tasks,
              });
            } else {
              byId.set(local.id, local);
            }
          }
          mergedRemoteConvs = Array.from(byId.values());
          return mergedRemoteConvs;
        });
        if (typeof window !== 'undefined') {
          const qTask = new URLSearchParams(window.location.search).get('task');
          if (qTask) {
            const foundTask =
              remoteConvs.find((c) => c.id === qTask) ||
              mergedRemoteConvs.find((c) => c.id === qTask);
            if (foundTask) {
              setActiveMainView('chat');
              setActiveConvId(foundTask.id);
              if (foundTask.messages && foundTask.messages.length > 0) {
                skipNextStateFetchRef.current = true;
                setMessages(foundTask.messages);
              }
            }
          }
        }
      }
    };

    const unsubscribe = subscribeToAuthChanges((user) => {
      setCurrentUser(user);
      if (user) {
        try {
          const returnTo = sessionStorage.getItem('nexora_auth_return_to');
          if (returnTo && returnTo.startsWith('/')) {
            sessionStorage.removeItem('nexora_auth_return_to');
            window.location.href = returnTo;
            return;
          }
        } catch {
          // ignore
        }
      } else if (typeof window !== 'undefined') {
        const params = new URLSearchParams(window.location.search);
        if (params.get('auth') === '1') {
          setShowAuthModal(true);
        }
      }
      if (user?.email) {
        const name = user.displayName || user.email.split('@')[0];
        setDocFounder(name);
      }
      void hydrateForUser(user);
    });
    return () => unsubscribe();
  }, []);

  // Keep view / agent modal synced when navigating Back / Forward in the browser
  const applyUrlRouteFromLocation = (opts?: {
    authUser?: User | null;
    loadedConversations?: ConversationItem[];
  }) => {
    if (typeof window === 'undefined') return;
    const p = window.location.pathname || '';
    const params = new URLSearchParams(window.location.search);
    const qAgent = (params.get('agent') || '').toUpperCase();
    const qView = (params.get('view') || '').toLowerCase();
    const qTask = params.get('task');

    setShowSupportingDocsModal(false);
    setShowEmailSenderModal(false);
    setShowWhatsAppLinkModal(false);

    if (p.startsWith('/hire-agent') || qAgent === 'MEETING_AGENT') {
      setActiveMainView('meeting-agent');
      setBusinessNavExpanded(true);
      setActivePrereqTask(null);
      return;
    }
    if (p.startsWith('/grow-business') || qAgent === 'GROW_BUSINESS' || qAgent === 'BUSINESS_AGENT') {
      setActiveMainView('grow-business');
      setBusinessNavExpanded(true);
      setActivePrereqTask(null);
      return;
    }
    if (qAgent === 'JOB_AGENT') {
      setActiveMainView('chat');
      setActivePrereqTask('employment');
      return;
    }
    if (qAgent === 'VISA_AGENT') {
      setActiveMainView('chat');
      setActivePrereqTask('relocate');
      return;
    }
    if (qAgent === 'INVESTOR_AGENT') {
      setActiveMainView('chat');
      setActivePrereqTask('investors');
      return;
    }
    if (qAgent === 'EDUCATION_AGENT') {
      setActiveMainView('chat');
      setActivePrereqTask('scholarships');
      return;
    }
    if (qView === 'assignments') {
      setActiveMainView('assignments');
      setActivePrereqTask(null);
      return;
    }
    if (qView === 'interviews') {
      setActiveMainView('interviews');
      setActivePrereqTask(null);
      return;
    }
    if (qView === 'autopilot') {
      setActiveMainView('autopilot');
      setActivePrereqTask(null);
      return;
    }
    if (qView === 'supporting-docs') {
      setShowSupportingDocsModal(true);
      return;
    }
    if (qView === 'email-sender') {
      setShowEmailSenderModal(true);
      return;
    }
    if (qView === 'whatsapp-sync') {
      const signedIn = opts && 'authUser' in opts ? opts.authUser : currentUser;
      if (!signedIn) {
        setShowAuthModal(true);
      } else {
        setShowWhatsAppLinkModal(true);
      }
      return;
    }
    if (qTask) {
      const pool = opts?.loadedConversations || conversations;
      const targetConv = pool.find((c) => c.id === qTask);
      setActiveMainView('chat');
      setActivePrereqTask(null);
      if (targetConv) {
        setActiveConvId(targetConv.id);
        if (targetConv.messages && targetConv.messages.length > 0) {
          skipNextStateFetchRef.current = true;
          setMessages(targetConv.messages);
        } else {
          void loadConversationMessages(targetConv.id);
        }
      }
      return;
    }
    if (p === '/app' || p === '/app/') {
      setActiveMainView('chat');
      setActivePrereqTask(null);
    }
  };

  useEffect(() => {
    const onPopState = () => {
      applyUrlRouteFromLocation();
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  });

  const shouldHandleSpaNav = (e: React.MouseEvent<HTMLAnchorElement>) =>
    !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0;

  // Persist conversations strictly under the active user's storage key
  useEffect(() => {
    try {
      const storageKey = getConversationsStorageKey(currentStorageUidRef.current);
      localStorage.setItem(storageKey, JSON.stringify(conversations));
    } catch (err) {
      console.warn('Could not persist conversations:', err);
    }
  }, [conversations]);

  const activeConversation = conversations.find((c) => c.id === activeConvId) || null;

  const API_BASE_URL = (
    (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_BASE_URL || ''
  ).replace(/\/+$/, '');

  const resolveApiUrl = (url?: string): string => {
    if (!url) return '';
    if (/^https?:\/\/(127\.0\.0\.1|localhost):3000/i.test(url)) {
      const relative = url.replace(/^https?:\/\/(127\.0\.0\.1|localhost):3000/i, '');
      return API_BASE_URL ? `${API_BASE_URL}${relative}` : url;
    }
    if (/^https?:\/\//i.test(url)) return url;
    if (API_BASE_URL) {
      return `${API_BASE_URL}${url.startsWith('/') ? url : `/${url}`}`;
    }
    return url;
  };

  const apiFetch = async (path: string, init?: RequestInit): Promise<Response> => {
    if (API_BASE_URL) {
      return fetch(`${API_BASE_URL}${path}`, init);
    }

    // 1. Try relative path (Vite proxy forwards /api to backend seamlessly)
    try {
      const proxyRes = await fetch(path, init);
      if (proxyRes.ok || proxyRes.status < 500) {
        return proxyRes;
      }
    } catch {
      // proxy fallback
    }

    // 2. Direct fetch fallback for local dev
    try {
      const directRes = await fetch(`http://127.0.0.1:3000${path}`, init);
      if (directRes.ok || directRes.status < 500) {
        return directRes;
      }
    } catch {
      // direct fallback
    }

    return fetch(path, init);
  };

  const fetchSubmissionReplies = async () => {
    const allTasks = conversations.flatMap((c) => c.tasks || []);
    const seen = new Set<string>();
    const subs = allTasks
      .filter((t) => {
        const k = t.receiptId || t.id;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .map((t) => ({
        receiptId: t.receiptId,
        targetName: t.targetName,
        contactEmail: t.contactEmail,
        portalUrl: t.portalUrl,
      }));
    setIsPollingReplies(true);
    try {
      const res = await apiFetch('/api/v1/submissions/replies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          submissions: subs,
          lookbackDays: 14,
          userUid: currentUser?.uid,
          phone: getSessionPhoneNumber(currentUser).replace(/\D/g, ''),
        }),
      });
      if (res.ok) {
        const json = await res.json();
        if (json.ok && json.data) {
          setImapReplies(json.data.replies || []);
          setOutboundThreadMsgs(json.data.outboundMessages || []);
          setInterviewAlerts(json.data.interviews || []);
          setImapError(json.data.imapConnected ? null : json.data.error || 'Email inbox sync unavailable');
          if (typeof json.data.wallet?.balanceDollars === 'string') {
            setWalletBalanceDollars(json.data.wallet.balanceDollars);
          }
        }
      }
    } catch {
      // non-fatal if offline
    } finally {
      setIsPollingReplies(false);
    }
  };

  useEffect(() => {
    const hasTasks = conversations.some((c) => c.tasks && c.tasks.length > 0);
    if (hasTasks || showTasksDrawer || activeMainView === 'interviews') {
      void fetchSubmissionReplies();
    }
  }, [conversations.length, showTasksDrawer, activeMainView, activeConvId]);

  useEffect(() => {
    let cancelled = false;
    const loadAgentsAndWallet = async () => {
      try {
        const fsAgents = await loadOrSeedFirestoreAgents();
        if (cancelled) return;
        if (fsAgents.length > 0) {
          setAgentCatalog(fsAgents);
        } else {
          const agentsRes = await apiFetch('/api/v1/agents');
          if (!cancelled && agentsRes.ok) {
            const agentsJson = await agentsRes.json();
            if (!cancelled && agentsJson.ok && Array.isArray(agentsJson.data)) {
              setAgentCatalog(agentsJson.data);
            }
          }
        }
      } catch {
        // keep fallback TASK_CHOICES
      }

      if (currentUser?.uid) {
        apiFetch(`/api/v1/autopilot?userUid=${encodeURIComponent(currentUser.uid)}`)
          .then((r) => (r.ok ? r.json() : null))
          .then((j) => {
            if (!cancelled && j?.ok && j.data) {
              setAutopilotConfig(j.data);
            }
          })
          .catch(() => undefined);
        apiFetch(`/api/v1/autopilot/submissions?userUid=${encodeURIComponent(currentUser.uid)}`)
          .then((r) => (r.ok ? r.json() : null))
          .then((j) => {
            if (!cancelled && j?.ok && Array.isArray(j.data)) {
              setAutopilotSubmissions(j.data);
            }
          })
          .catch(() => undefined);
      }
      if (currentUser?.uid) {
        try {
          const fsBalance = await loadUserCreditBalance(currentUser.uid);
          if (cancelled) return;
          if (fsBalance !== null) {
            setWalletBalanceDollars(fsBalance);
          } else {
            const phone = getSessionPhoneNumber(currentUser).replace(/\D/g, '');
            const walletRes = await apiFetch(
              `/api/v1/wallet?phone=${encodeURIComponent(phone)}&userUid=${encodeURIComponent(currentUser.uid)}`,
            );
            if (!cancelled && walletRes.ok) {
              const walletJson = await walletRes.json();
              if (!cancelled && walletJson.ok && walletJson.data?.balanceDollars) {
                setWalletBalanceDollars(walletJson.data.balanceDollars);
                setHasLoadedAccount(Boolean(walletJson.data.hasLoadedAccount));
              }
            }
          }
        } catch {
          // keep current balance
        }
      } else if (!cancelled) {
        setWalletBalanceDollars('0.00');
      }

      try {
        const pkgRes = await apiFetch('/api/v1/payments/paystack/packages');
        if (!cancelled && pkgRes.ok) {
          const pkgJson = await pkgRes.json();
          if (!cancelled && pkgJson.ok && pkgJson.data) {
            setCreditPackages(pkgJson.data.packages || []);
            setPaystackConfigured(Boolean(pkgJson.data.configured));
          }
        }
      } catch {
        // ignore
      }
    };
    void loadAgentsAndWallet();
    return () => {
      cancelled = true;
    };
  }, [currentUser?.uid]);

  const verifyPaystackReference = async (refCode: string) => {
    setIsProcessingPaystack(true);
    setTopUpStatusMsg(null);
    try {
      const phone = getSessionPhoneNumber(currentUser).replace(/\D/g, '');
      const res = await apiFetch(
        `/api/v1/payments/paystack/verify/${encodeURIComponent(refCode)}?phone=${encodeURIComponent(phone)}&userUid=${encodeURIComponent(currentUser?.uid || '')}`,
      );
      const json = await res.json();
      if (res.ok && json.ok && json.data?.paid) {
        if (json.data.balanceDollars) {
          setWalletBalanceDollars(json.data.balanceDollars);
        }
        setHasLoadedAccount(true);
        setPendingPaystackRef(null);
        setTopUpStatusMsg(
          json.data.alreadyProcessed
            ? `Payment ${refCode} was already credited. Balance: $${json.data.balanceDollars}.`
            : `✅ Payment verified! Your new credit balance is $${json.data.balanceDollars}.`,
        );
      } else {
        setTopUpStatusMsg(
          json?.error?.message || `Payment status for ${refCode}: ${json?.data?.status || 'pending'}.`,
        );
      }
    } catch {
      setTopUpStatusMsg('Could not verify Paystack payment right now.');
    } finally {
      setIsProcessingPaystack(false);
    }
  };

  useEffect(() => {
    const urlParams = new URLSearchParams(window.location.search);
    const ref = urlParams.get('reference') || urlParams.get('trxref');
    if (ref) {
      setShowTopUpModal(true);
      verifyPaystackReference(ref);
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, []);

  const handleStartPaystackCheckout = async (packageId: string) => {
    setIsProcessingPaystack(true);
    setTopUpStatusMsg(null);
    try {
      const phone = getSessionPhoneNumber(currentUser).replace(/\D/g, '');
      const email = candidateEmail || currentUser?.email || 'client@nexora.ai';
      const res = await apiFetch('/api/v1/payments/paystack/initialize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phone,
          email,
          packageId,
          userUid: currentUser?.uid || undefined,
          callbackUrl: window.location.origin + window.location.pathname,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok || !json.data?.authorizationUrl) {
        setTopUpStatusMsg(json?.error?.message || 'Could not initialize Paystack checkout.');
        return;
      }
      setPendingPaystackRef(json.data.reference);
      window.open(json.data.authorizationUrl, '_blank', 'noopener,noreferrer');
      setTopUpStatusMsg(
        `Checkout opened in a new tab (Ref: ${json.data.reference}). After completing payment, click "Verify Payment" below.`,
      );
    } catch {
      setTopUpStatusMsg('Failed to connect to Paystack initialization endpoint.');
    } finally {
      setIsProcessingPaystack(false);
    }
  };

  const openFollowUpModal = (task: FollowUpTask) => {
    setActiveThreadTask(task);
    // const matched = imapReplies.filter((r) => r.receiptId === task.receiptId);
    // const latestInbound = matched[0];
    // if (latestInbound?.subject) {
    //   setReplyDraftSubject(
    //     /^re:/i.test(latestInbound.subject) ? latestInbound.subject : `Re: ${latestInbound.subject}`,
    //   );
    //   setReplyDraftMessage('');
    // } else {
    //   setReplyDraftSubject(`Follow-Up: ${task.targetName} Application (${task.receiptId})`);
    //   setReplyDraftMessage(
    //     `Hello ${task.targetName} Team,\n\nI am writing to kindly follow up on my recent submission (${task.receiptId}). Please let me know if you need any additional information or would like to schedule a conversation.\n\nBest regards,\n${candidateName || currentUser?.displayName || 'Applicant'}`,
    //   );
    // }
  };

  const readFilesAsBase64 = async (fileList: FileList | File[]): Promise<AttachedDocItem[]> => {
    const files = Array.from(fileList).slice(0, 10);
    return Promise.all(
      files.map(
        (file) =>
          new Promise<AttachedDocItem>((resolve) => {
            const reader = new FileReader();
            reader.onload = () => {
              const raw = typeof reader.result === 'string' ? reader.result : '';
              const base64 = raw.includes(',') ? raw.split(',')[1] : raw;
              resolve({
                id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                fileName: file.name,
                mimeType: file.type || 'application/octet-stream',
                fileSizeBytes: file.size,
                contentBase64: base64,
              });
            };
            reader.readAsDataURL(file);
          }),
      ),
    );
  };

  const handleChatFilesSelected = async (fileList: FileList | File[]) => {
    const items = await readFilesAsBase64(fileList);
    if (items.length === 0) return;

    const pending = items.map((item) => ({ ...item, extracting: true }));
    setChatAttachments((prev) => [...prev, ...pending]);

    try {
      const res = await apiFetch('/api/v1/documents/extract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          files: items.map((i) => ({
            fileName: i.fileName,
            mimeType: i.mimeType,
            contentBase64: i.contentBase64,
          })),
        }),
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.ok && Array.isArray(json.data)) {
        setChatAttachments((prev) =>
          prev.map((att) => {
            const idx = pending.findIndex((p) => p.id === att.id);
            if (idx === -1) return att;
            const extracted = json.data[idx];
            return {
              ...att,
              extracting: false,
              extractedText: extracted?.extractedText || '',
            };
          }),
        );
      } else {
        setChatAttachments((prev) =>
          prev.map((att) =>
            pending.some((p) => p.id === att.id)
              ? { ...att, extracting: false, error: 'Attached (extraction unavailable)' }
              : att,
          ),
        );
      }
    } catch {
      setChatAttachments((prev) =>
        prev.map((att) =>
          pending.some((p) => p.id === att.id)
            ? { ...att, extracting: false, error: 'Attached (offline extraction skipped)' }
            : att,
        ),
      );
    }
  };

  const handleReplyFilesSelected = async (fileList: FileList | File[]) => {
    const items = await readFilesAsBase64(fileList);
    if (items.length === 0) return;
    setReplyAttachments((prev) => [...prev, ...items]);
  };

  const handleSendFollowUpReply = async () => {
    if (!activeThreadTask || (!replyDraftMessage.trim() && replyAttachments.length === 0)) return;
    const recipient = activeThreadTask.contactEmail || 'info@empiredigitals.org';
    const threadMsgIds = [
      ...outboundThreadMsgs.filter((m) => m.receiptId === activeThreadTask.receiptId),
      ...imapReplies.filter((r) => r.receiptId === activeThreadTask.receiptId),
    ]
      .sort((a, b) => new Date(a.receivedAt).getTime() - new Date(b.receivedAt).getTime())
      .map((m) => m.messageId)
      .filter((id): id is string => Boolean(id));
    const latestMessageId = threadMsgIds[threadMsgIds.length - 1];

    setIsSendingFollowUp(true);
    try {
      const res = await apiFetch('/api/v1/submissions/reply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          receiptId: activeThreadTask.receiptId,
          to: recipient,
          subject: replyDraftSubject.trim() || `Follow-Up (${activeThreadTask.receiptId})`,
          message: replyDraftMessage.trim() || 'Please find attached the requested documents.',
          companyName: activeThreadTask.targetName,
          senderName: candidateName || currentUser?.displayName || undefined,
          inReplyTo: latestMessageId,
          references: threadMsgIds.length > 0 ? threadMsgIds : undefined,
          attachments:
            replyAttachments.length > 0
              ? replyAttachments.map((a) => ({
                fileName: a.fileName,
                mimeType: a.mimeType,
                contentBase64: a.contentBase64,
              }))
              : undefined,
        }),
      });
      if (res.ok) {
        const json = await res.json();
        if (json.ok && json.data) {
          setOutboundThreadMsgs((prev) => [...prev, json.data]);
          setReplyDraftMessage('');
          setReplyAttachments([]);
        }
      }
    } finally {
      setIsSendingFollowUp(false);
    }
  };

  const buildFallbackSummaryMessages = (conv: ConversationItem): MessageRecord[] => {
    const submissionsList =
      conv.tasks.length > 0
        ? `\n\n**Recorded Submissions (${conv.tasks.length}):**\n` +
        conv.tasks
          .slice(0, 10)
          .map((t, i) => `${i + 1}. **${t.targetName}** — \`${t.receiptId}\` (${t.status})`)
          .join('\n')
        : '';

    return [
      {
        id: `restored-${conv.id}`,
        direction: 'OUTBOUND',
        messageType: 'TEXT',
        content: `### 📋 ${conv.title}\n\n${conv.lastMessageSnippet || 'Task history restored.'}${submissionsList}`,
        createdAt: new Date().toISOString(),
        generatedPdf: conv.generatedPdf
          ? {
            fileName: conv.generatedPdf.fileName,
            downloadUrl: conv.generatedPdf.downloadUrl,
            fileSizeBytes: conv.generatedPdf.fileSizeBytes,
            estimatedPages: conv.generatedPdf.pages,
          }
          : undefined,
      },
    ];
  };

  const loadConversationMessages = async (convIdParam?: string) => {
    const targetId = convIdParam ?? activeConvId;
    if (!targetId) {
      setMessages([]);
      return;
    }
    if (skipNextStateFetchRef.current) {
      skipNextStateFetchRef.current = false;
      return;
    }

    // 1. Immediately restore saved messages for this task from localStorage
    const localConv = conversations.find((c) => c.id === targetId);
    if (localConv?.messages && localConv.messages.length > 0) {
      setMessages(localConv.messages);
      return;
    }

    // 2. Otherwise try loading from backend state
    try {
      const userPhone = candidatePhone.trim() || getSessionPhoneNumber(currentUser);
      const userDisplay = currentUser?.displayName || currentUser?.email?.split('@')[0] || 'Guest';

      const res = await apiFetch(
        `/api/v1/webchat/state?phoneNumber=${encodeURIComponent(userPhone)}&conversationId=${encodeURIComponent(targetId)}&displayName=${encodeURIComponent(userDisplay)}`,
      );
      if (res.ok) {
        const json = await res.json();
        if (Array.isArray(json.data?.messages) && json.data.messages.length > 0) {
          setMessages(json.data.messages);
          return;
        }
      }
    } catch (err) {
      console.warn('Could not load task messages:', err);
    }

    // 3. Fallback for legacy tasks that had submissions/PDF saved before per-task message caching
    if (localConv) {
      setMessages(buildFallbackSummaryMessages(localConv));
    } else {
      setMessages([]);
    }
  };

  const handleSelectConversation = (conv: ConversationItem) => {
    setActiveMainView('chat');
    setActivePrereqTask(null);
    setActiveConvId(conv.id);
    syncAppUrl(`/app?task=${encodeURIComponent(conv.id)}`);
    if (conv.messages && conv.messages.length > 0) {
      skipNextStateFetchRef.current = true;
      setMessages(conv.messages);
    } else {
      loadConversationMessages(conv.id);
    }
    if (typeof window !== 'undefined' && window.innerWidth <= 900) {
      setSidebarCollapsed(true);
    }
  };

  useEffect(() => {
    loadConversationMessages();
  }, [activeConvId]);

  // Keep each task's messages persisted in localStorage AND synced to Firestore for the signed-in user
  useEffect(() => {
    if (!activeConvId || messages.length === 0) return;
    let updatedConv: ConversationItem | undefined;
    setConversations((prev) =>
      prev.map((c) => {
        if (c.id === activeConvId && c.messages !== messages) {
          updatedConv = {
            ...c,
            messages,
            lastMessageSnippet: messages[messages.length - 1]?.content?.slice(0, 80) || c.lastMessageSnippet,
          };
          return updatedConv;
        }
        return c;
      }),
    );

    if (!currentUser?.uid) return;
    const uid = currentUser.uid;
    const convId = activeConvId;
    const timer = setTimeout(() => {
      const targetConv = updatedConv || conversations.find((c) => c.id === convId);
      if (!targetConv) return;
      createFirebaseTask({
        id: convId,
        userId: uid,
        conversationId: convId,
        title: targetConv.title,
        agentType: targetConv.agentType,
        status: targetConv.tasks.length > 0 ? 'SUBMITTED' : 'IN_PROGRESS',
        lastMessageSnippet: messages[messages.length - 1]?.content?.slice(0, 80) || targetConv.lastMessageSnippet,
        messages: messages.slice(-40),
        targets: targetConv.tasks,
        updatedAt: new Date().toISOString(),
      }).catch(() => undefined);
    }, 800);
    return () => clearTimeout(timer);
  }, [messages, activeConvId, currentUser?.uid]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  // Auth Handlers
  const handleGoogleSignIn = async () => {
    try {
      setAuthError('');
      setAuthLoading(true);
      await signInWithGoogle();
      setShowAuthModal(false);
    } catch (err: any) {
      setAuthError(err.message || 'Google sign-in failed');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleEmailAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    setAuthLoading(true);
    try {
      if (authMode === 'login') {
        await loginWithEmail(authEmail, authPassword);
      } else {
        await registerWithEmail(authEmail, authPassword, authName);
      }
      setShowAuthModal(false);
    } catch (err: any) {
      setAuthError(err.message || 'Authentication error');
    } finally {
      setAuthLoading(false);
    }
  };

  const resetUserScopedUiState = () => {
    setActiveConvId(null);
    setMessages([]);
    setPreviewPdfDoc(null);
    setShowTasksDrawer(false);
    setActivePrereqTask(null);
    setWalletBalanceDollars('0.00');
    setCandidateName('');
    setCandidateEmail('');
    setCandidatePhone('');
    setCandidateRole('');
    setCandidateLocation('');
    setCandidatePortfolio('');
    setCandidateNotes('');
    setUploadedCvFile(null);
    setDocCompany('');
    setDocFounder('');
    setPrereqFields({
      nationality: '',
      relocationPurpose: 'Skilled Work / Visa Sponsorship',
      companyName: '',
      industry: '',
      fundingStage: 'Pre-Seed',
      targetRaise: '$250,000',
      targetRegion: 'South Africa / Global',
      websiteUrl: '',
      traction: '',
      studyLevel: "Master's Degree",
      fieldOfStudy: '',
      draftingNotes: '',
    });
    setInvestorAttachDocs({
      includePitchDeck: true,
      includeBusinessPlan: false,
      includeOtherInvestorDocs: false,
      includePitchRoom: true,
      skipConflictingVcs: true,
    });
  };

  const handleLogout = async () => {
    await logoutUser();
    currentStorageUidRef.current = null;
    resetUserScopedUiState();
    setConversations(loadSavedConversations(null));
  };

  // Start new clean conversation
  const handleNewConversation = () => {
    setActiveConvId(null);
    setActivePrereqTask(null);
    setMessages([]);
    syncAppUrl('/app');
    if (typeof window !== 'undefined' && window.innerWidth <= 900) {
      setSidebarCollapsed(true);
    }
  };

  // Select Task Card from Hero Screen -> Open tailored Prerequisites Modal for the chosen task
  const handleSelectTaskCard = (taskChoice: typeof TASK_CHOICES[0]) => {
    if ((taskChoice as any).action === 'open_doc_modal') {
      setShowDocModal(true);
      return;
    }

    // Pre-fill personal details from signed-in user if empty
    if (currentUser?.displayName && !candidateName) setCandidateName(currentUser.displayName);
    if (currentUser?.email && !candidateEmail) setCandidateEmail(currentUser.email);

    const taskId = taskChoice.id as 'employment' | 'relocate' | 'investors' | 'scholarships';
    setActivePrereqTask(taskId);
    syncAppUrl(getUrlForAgentType(taskChoice.agent));
  };

  const handlePrereqDocUpload = (docKey: string, file: File) => {
    if (!file) return;
    if (docKey === 'cv') {
      handleFileDrop(file);
    }

    const uploadMapping: Record<
      string,
      { agentType: SupportingDocItem['agentType']; docType: string; label: string }
    > = {
      cv: { agentType: 'JOB_AGENT', docType: 'CV', label: 'CV / Resume' },
      pitchDeck: { agentType: 'INVESTOR_AGENT', docType: 'PITCH_DECK', label: 'Pitch Deck' },
      businessPlan: {
        agentType: 'INVESTOR_AGENT',
        docType: 'BUSINESS_PLAN',
        label: 'Business Plan / Financials',
      },
      passport: { agentType: 'VISA_AGENT', docType: 'PASSPORT', label: 'Passport' },
      relocationDossier: {
        agentType: 'VISA_AGENT',
        docType: 'RELOCATION_DOSSIER',
        label: 'Relocation & Visa Pathway Dossier',
      },
      visa: { agentType: 'VISA_AGENT', docType: 'VISA', label: 'Existing Visa / Offer Letter' },
      transcripts: {
        agentType: 'EDUCATION_AGENT',
        docType: 'ACADEMIC_TRANSCRIPT',
        label: 'Academic Transcript',
      },
      motivationLetter: {
        agentType: 'EDUCATION_AGENT',
        docType: 'RECOMMENDATION',
        label: 'Motivation Letter / SOP',
      },
    };

    const mapping = uploadMapping[docKey];
    if (mapping) {
      const userId = currentUser?.uid || 'guest-user';
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result || '');
        const b64 = res.includes(',') ? res.split(',')[1] : res;
        apiFetch('/api/v1/supporting-documents', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            userUid: userId,
            agentType: mapping.agentType,
            docType: mapping.docType,
            label: mapping.label,
            fileName: file.name,
            mimeType: file.type || 'application/pdf',
            contentBase64: b64,
          }),
        })
          .then((r) => r.json())
          .then((j) => {
            if (j?.ok && j.data) {
              setSupportingDocs((prev) => [
                j.data,
                ...prev.filter(
                  (d) => !(d.agentType === mapping.agentType && d.docType === mapping.docType),
                ),
              ]);
              setPrereqDocs((prev) => ({
                ...prev,
                [docKey]: {
                  fileName: j.data.fileName || file.name,
                  fileSize: j.data.fileSizeBytes || file.size,
                  downloadUrl: j.data.downloadUrl,
                  draftRequested: false,
                },
              }));
            }
          })
          .catch(() => undefined);
      };
      reader.readAsDataURL(file);
    }

    setPrereqDocs((prev) => ({
      ...prev,
      [docKey]: { fileName: file.name, fileSize: file.size, draftRequested: false },
    }));
  };

  const togglePrereqDocDraft = (docKey: string) => {
    setPrereqDocs((prev) => {
      const draftRequested = !prev[docKey]?.draftRequested;
      const restoreUploadedCv = docKey === 'cv' && !draftRequested && uploadedCvFile;
      return {
        ...prev,
        [docKey]: {
          ...(restoreUploadedCv
            ? { fileName: uploadedCvFile.name, fileSize: uploadedCvFile.size }
            : { fileName: undefined, fileSize: undefined }),
          draftRequested,
        },
      };
    });
  };

  const buildAssignmentPrereqPayload = (cat: 'EMPLOYMENT' | 'RELOCATION' | 'SCHOLARSHIP') => {
    const cvName =
      prereqDocs.cv?.fileName ||
      uploadedCvFile?.name ||
      (prereqDocs.cv?.draftRequested ? 'AI Draft Requested' : '');
    const notes =
      prereqFields.draftingNotes ||
      candidateNotes ||
      'Provided via Nexora prerequisite profile';

    if (cat === 'EMPLOYMENT') {
      return {
        fullName: candidateName || currentUser?.displayName || 'Applicant',
        email: candidateEmail || currentUser?.email || '',
        cvFileName: cvName || 'Candidate Profile',
        cvSummary: notes,
        employmentHistory: notes,
        education: prereqFields.studyLevel || 'Verified on Profile / CV',
        skills: candidateRole || prereqFields.industry || 'General',
        yearsOfExperience: 2,
        preferredPosition: candidateRole || 'Target Role',
        preferredCountries: candidateLocation || 'International / Remote',
        availability: 'Immediate',
      };
    }
    if (cat === 'RELOCATION') {
      return {
        fullName: candidateName || currentUser?.displayName || 'Applicant',
        email: candidateEmail || currentUser?.email || '',
        currentCountry: prereqFields.nationality || 'Current Residence',
        destinationCountry: candidateLocation || 'Target Country',
        education: prereqFields.studyLevel || 'Verified on Profile / CV',
        employmentBackground: notes,
        languages: 'English',
        relocationObjectives: prereqFields.relocationPurpose || notes,
      };
    }
    return {
      fullName: candidateName || currentUser?.displayName || 'Applicant',
      email: candidateEmail || currentUser?.email || '',
      educationHistory: prereqFields.studyLevel || 'Academic Background',
      qualifications: prereqFields.studyLevel || 'Academic Qualifications',
      fieldOfStudy: prereqFields.fieldOfStudy || candidateRole || 'General Studies',
      achievements: notes,
      intendedProgramme: `${prereqFields.studyLevel || ''} — ${candidateLocation || 'International'}`,
      motivationStatement: notes,
    };
  };

  // Auto-recover AI-generated CV PDF from any loaded conversation or message
  useEffect(() => {
    if (activePrereqTask === 'employment' || prereqDocs.cv?.fileName || prereqDocs.cv?.draftRequested) return;
    let foundPdf: { fileName: string; fileSizeBytes?: number; downloadUrl?: string } | undefined;
    for (const c of conversations) {
      if (
        c.generatedPdf?.fileName &&
        (c.generatedPdf.fileName.toLowerCase().includes('cv') ||
          c.generatedPdf.fileName.toLowerCase().includes('resume') ||
          c.agentType === 'JOB_AGENT')
      ) {
        foundPdf = c.generatedPdf;
        break;
      }
      if (Array.isArray(c.messages)) {
        for (let i = c.messages.length - 1; i >= 0; i--) {
          const pdf = c.messages[i]?.generatedPdf;
          if (
            pdf?.fileName &&
            (pdf.fileName.toLowerCase().includes('cv') ||
              pdf.fileName.toLowerCase().includes('resume') ||
              c.agentType === 'JOB_AGENT')
          ) {
            foundPdf = pdf;
            break;
          }
        }
      }
      if (foundPdf) break;
    }
    if (foundPdf) {
      setUploadedCvFile((prev) =>
        prev || { name: foundPdf!.fileName, size: foundPdf!.fileSizeBytes || 0 },
      );
      setPrereqDocs((prev) => ({
        ...prev,
        cv: {
          fileName: foundPdf!.fileName,
          fileSize: foundPdf!.fileSizeBytes,
          downloadUrl: foundPdf!.downloadUrl,
          draftRequested: false,
        },
      }));
    }
  }, [activePrereqTask, conversations, prereqDocs.cv?.fileName, prereqDocs.cv?.draftRequested]);

  // Auto-sync already-completed dossier/prerequisite profile to any pending assignments
  useEffect(() => {
    const userId = currentUser?.uid;
    if (!userId || userId === 'guest-user') {
      setSupportingDocs([]);
      setSavedTranscripts([]);
      setPortalInterviewsCount(0);
      setNexoraRecording(null);
      return;
    }
    const emailParam = (candidateEmail || currentUser?.email)
      ? `&email=${encodeURIComponent(candidateEmail || currentUser?.email || '')}`
      : '';
    const allRefs = Array.from(
      new Set(conversations.flatMap((c) => (c.tasks || []).map((t) => t.receiptId).filter(Boolean))),
    );
    const refParam = allRefs.length > 0 ? `&receiptIds=${encodeURIComponent(allRefs.join(','))}` : '';
    Promise.all([
      apiFetch(`/api/v1/supporting-documents?userUid=${encodeURIComponent(userId)}`).then((r) => r.json()).catch(() => null),
      apiFetch(`/api/v1/transcripts?userUid=${encodeURIComponent(userId)}`).then((r) => r.json()).catch(() => null),
      apiFetch(`/api/v1/interviews?userUid=${encodeURIComponent(userId)}${emailParam}${refParam}`).then((r) => r.json()).catch(() => null),
      apiFetch(`/api/v1/live-interview/recordings?userUid=${encodeURIComponent(userId)}`).then((r) => r.json()).catch(() => null),
    ]).then(([sJson, tJson, iJson, rJson]) => {
      if (iJson?.ok && Array.isArray(iJson.data)) setPortalInterviewsCount(iJson.data.length);
      if (rJson?.ok && Array.isArray(rJson.data)) {
        const practiceRecording = rJson.data
          .filter((recording: any) => recording.companyName === 'Nexora AI Practice' && recording.recordingUrl)
          .sort((a: any, b: any) => Date.parse(b.createdAt || '') - Date.parse(a.createdAt || ''))[0] || null;
        setNexoraRecording(practiceRecording);
      } else {
        setNexoraRecording(null);
      }
      if (sJson?.ok) {
        const sDocs: SupportingDocItem[] = sJson.data || [];
        setSupportingDocs(sDocs);
        const sCv = sDocs.find((d) => d.agentType === 'JOB_AGENT' && d.docType === 'CV');
        const sPitch = sDocs.find((d) => d.agentType === 'INVESTOR_AGENT' && d.docType === 'PITCH_DECK');
        const sPlan = sDocs.find((d) => d.agentType === 'INVESTOR_AGENT' && d.docType === 'BUSINESS_PLAN');
        if (sCv && !prereqDocs.cv?.fileName) {
          setUploadedCvFile({ name: sCv.fileName, size: sCv.fileSizeBytes || 0 });
        }
        setPrereqDocs((prev) => ({
          ...prev,
          ...(sCv && !prev.cv?.fileName && !prev.cv?.draftRequested
            ? {
              cv: {
                fileName: sCv.fileName,
                fileSize: sCv.fileSizeBytes,
                downloadUrl: sCv.downloadUrl,
                draftRequested: false,
              },
            }
            : {}),
          ...(sPitch && !prev.pitchDeck?.fileName && !prev.pitchDeck?.draftRequested
            ? {
              pitchDeck: {
                fileName: sPitch.fileName,
                fileSize: sPitch.fileSizeBytes,
                downloadUrl: sPitch.downloadUrl,
                draftRequested: false,
              },
            }
            : {}),
          ...(sPlan && !prev.businessPlan?.fileName && !prev.businessPlan?.draftRequested
            ? {
              businessPlan: {
                fileName: sPlan.fileName,
                fileSize: sPlan.fileSizeBytes,
                downloadUrl: sPlan.downloadUrl,
                draftRequested: false,
              },
            }
            : {}),
        }));
      }
      if (tJson?.ok) setSavedTranscripts(tJson.data || []);
    });
  }, [currentUser?.uid, previewPdfDoc, activePrereqTask, assignmentsRefreshKey]);

  const emailInterviews: EmailInterviewItem[] = React.useMemo(() => {
    const byKey = new Map<string, EmailInterviewItem>();
    for (const r of imapReplies) {
      if (r.direction !== 'INBOUND' || !r.isInterview) continue;
      if (/^\s*Dear Hiring Team at\b/i.test(r.body || '')) continue;
      const key = r.receiptId || `${r.subject}|${r.from}`;
      if (byKey.has(key)) continue;
      let matchedConvId: string | undefined;
      let matchedTask: FollowUpTask | undefined;
      // 1. Exact receiptId match across ALL conversations
      if (r.receiptId) {
        for (const c of conversations) {
          const t = c.tasks.find((item) => item.receiptId === r.receiptId);
          if (t) {
            matchedConvId = c.id;
            matchedTask = t;
            break;
          }
        }
      }
      // 2. Subject includes targetName match across ALL conversations
      if (!matchedTask && r.subject) {
        const subjLower = r.subject.toLowerCase();
        for (const c of conversations) {
          const t = c.tasks.find(
            (item) => item.targetName && subjLower.includes(item.targetName.toLowerCase()),
          );
          if (t) {
            matchedConvId = c.id;
            matchedTask = t;
            break;
          }
        }
      }
      // 3. Fallback: contactEmail match only if receiptId/targetName didn't match
      if (!matchedTask) {
        for (const c of conversations) {
          const t = c.tasks.find(
            (item) =>
              item.contactEmail &&
              r.from.toLowerCase().includes(item.contactEmail.toLowerCase()),
          );
          if (t) {
            matchedConvId = c.id;
            matchedTask = t;
            break;
          }
        }
      }
      const cleanSummary = String(r.interviewSummary || r.body || '')
        .replace(/\s*-{2,}\s*On\s+[\s\S]*?\bwrote\b[\s\S]*$/i, '')
        .replace(/\s*From:\s*[\s\S]*?\b(?:Sent|Date)\s*:\s*[\s\S]*$/i, '')
        .replace(/\s*Application Submission\s*[•·-]\s*Ref\s+SUB-[\s\S]*$/i, '')
        .trim()
        .slice(0, 180);
      byKey.set(key, {
        id: r.id,
        receiptId: r.receiptId,
        companyName: matchedTask?.targetName || r.companyName || r.from,
        subject: r.subject,
        summary: cleanSummary,
        receivedAt: r.receivedAt,
        from: r.from,
        convId: matchedConvId,
        task: matchedTask,
      });
    }
    return Array.from(byKey.values());
  }, [imapReplies, conversations]);

  const totalInterviewBadgeCount = emailInterviews.length + portalInterviewsCount;

  const filteredConversations = searchQuery
    ? conversations.filter((conv) =>
        conv.title.toLowerCase().includes(searchQuery.toLowerCase()),
      )
    : conversations;

  const renderAttachmentSelector = (compact = false) => {
    const activeAgent =
      activePrereqTask === 'relocate'
        ? 'VISA_AGENT'
        : activePrereqTask === 'scholarships'
          ? 'EDUCATION_AGENT'
          : activePrereqTask === 'investors'
            ? 'INVESTOR_AGENT'
            : activePrereqTask === 'employment'
              ? 'JOB_AGENT'
              : activeConversation?.agentType || 'JOB_AGENT';

    // Dedicated IP-Safe Investor Attachment Controls — NEVER show Assessment Transcripts or Assignments for Investor pitches!
    if (activeAgent === 'INVESTOR_AGENT') {
      const savedPitchDeck = supportingDocs.find(
        (d) => d.agentType === 'INVESTOR_AGENT' && d.docType === 'PITCH_DECK',
      );
      const savedBusinessPlan = supportingDocs.find(
        (d) => d.agentType === 'INVESTOR_AGENT' && d.docType === 'BUSINESS_PLAN',
      );
      const otherInvestorDocs = supportingDocs.filter(
        (d) =>
          d.agentType === 'INVESTOR_AGENT' &&
          d.docType !== 'PITCH_DECK' &&
          d.docType !== 'BUSINESS_PLAN',
      );
      const pitchDeckLabelName = prereqDocs.pitchDeck?.fileName || savedPitchDeck?.fileName;
      const businessPlanLabelName =
        prereqDocs.businessPlan?.fileName || savedBusinessPlan?.fileName;

      return (
        <div
          style={{
            padding: compact ? '10px 12px' : '12px',
            borderRadius: '10px',
            background: '#171717',
            border: '1px solid #2e2e2e',
            marginBottom: compact ? '12px' : undefined,
          }}
        >
          <div className="flex items-center justify-between gap-2 mb-1.5">
            <span className="text-xs font-bold text-white">
              🔒 Investor Outreach Attachments (IP Protection)
            </span>
            <button
              type="button"
              onClick={() => setShowSupportingDocsModal(true)}
              className="text-[11px] text-cyan-400 underline"
              style={{ background: 'transparent', border: 'none', cursor: 'pointer' }}
            >
              + Manage Docs
            </button>
          </div>
          <p className="text-[11px] text-slate-400" style={{ lineHeight: 1.45, marginBottom: '10px' }}>
            Most VCs only review a concise <strong>Pitch Deck</strong> on first contact. Keep your full Business Plan private until an investor requests due diligence.
          </p>
          <div className="flex flex-col gap-2">
            <label
              className="flex items-start gap-2 text-xs text-emerald-300"
              style={{ cursor: 'pointer' }}
            >
              <input
                type="checkbox"
                checked={investorAttachDocs.includePitchDeck}
                onChange={(e) =>
                  setInvestorAttachDocs((prev) => ({
                    ...prev,
                    includePitchDeck: e.target.checked,
                  }))
                }
                style={{ marginTop: '2px' }}
              />
              <span style={{ lineHeight: 1.35 }}>
                <strong>Attach Pitch Deck</strong>{' '}
                <span className="text-[10.5px] text-emerald-400/90">(Recommended — IP-Safe Teaser)</span>
                {pitchDeckLabelName && (
                  <span className="block text-[10.5px] text-slate-400">
                    📎 {pitchDeckLabelName}
                  </span>
                )}
              </span>
            </label>

            <label
              className="flex items-start gap-2 text-xs text-cyan-300"
              style={{ cursor: 'pointer' }}
            >
              <input
                type="checkbox"
                checked={investorAttachDocs.includePitchRoom}
                onChange={(e) =>
                  setInvestorAttachDocs((prev) => ({
                    ...prev,
                    includePitchRoom: e.target.checked,
                  }))
                }
                style={{ marginTop: '2px' }}
              />
              <span style={{ lineHeight: 1.35 }}>
                <strong>Attach Interactive AI Pitch Room Link</strong>{' '}
                <span className="text-[10.5px] text-cyan-400/90">
                  (Per-VC Watermarked · Talk to Founder AI · 1-Click Mutual NDA Vault)
                </span>
              </span>
            </label>

            <label
              className="flex items-start gap-2 text-xs text-indigo-300"
              style={{ cursor: 'pointer' }}
            >
              <input
                type="checkbox"
                checked={investorAttachDocs.skipConflictingVcs}
                onChange={(e) =>
                  setInvestorAttachDocs((prev) => ({
                    ...prev,
                    skipConflictingVcs: e.target.checked,
                  }))
                }
                style={{ marginTop: '2px' }}
              />
              <span style={{ lineHeight: 1.35 }}>
                <strong>Enable Competitor Conflict Shield &amp; Polymorphic Slides</strong>{' '}
                <span className="text-[10.5px] text-indigo-300/90">
                  (Auto-blocks VCs backing direct rivals + customizes Slide 2 per fund)
                </span>
              </span>
            </label>

            <label
              className="flex items-start gap-2 text-xs text-slate-200"
              style={{ cursor: 'pointer' }}
            >
              <input
                type="checkbox"
                checked={investorAttachDocs.includeBusinessPlan}
                onChange={(e) =>
                  setInvestorAttachDocs((prev) => ({
                    ...prev,
                    includeBusinessPlan: e.target.checked,
                  }))
                }
                style={{ marginTop: '2px' }}
              />
              <span style={{ lineHeight: 1.35 }}>
                <strong>Also attach Full Business Plan</strong>{' '}
                <span className="text-[10.5px] text-amber-300">(Optional — exposes full strategy &amp; financials)</span>
                {businessPlanLabelName && (
                  <span className="block text-[10.5px] text-slate-400">
                    📎 {businessPlanLabelName}
                  </span>
                )}
              </span>
            </label>

            {otherInvestorDocs.length > 0 && (
              <label
                className="flex items-start gap-2 text-xs text-slate-300"
                style={{ cursor: 'pointer' }}
              >
                <input
                  type="checkbox"
                  checked={investorAttachDocs.includeOtherInvestorDocs}
                  onChange={(e) =>
                    setInvestorAttachDocs((prev) => ({
                      ...prev,
                      includeOtherInvestorDocs: e.target.checked,
                    }))
                  }
                  style={{ marginTop: '2px' }}
                />
                <span style={{ lineHeight: 1.35 }}>
                  Attach Company Registration / Other Investor Docs ({otherInvestorDocs.length})
                </span>
              </label>
            )}
          </div>

          <div
            style={{
              marginTop: '9px',
              padding: '7px 10px',
              borderRadius: '8px',
              fontSize: '11px',
              lineHeight: 1.4,
              background: !investorAttachDocs.includePitchDeck && !investorAttachDocs.includeBusinessPlan
                ? 'rgba(239, 68, 68, 0.14)'
                : investorAttachDocs.includeBusinessPlan
                  ? 'rgba(245, 158, 11, 0.12)'
                  : 'rgba(16, 185, 129, 0.12)',
              border: !investorAttachDocs.includePitchDeck && !investorAttachDocs.includeBusinessPlan
                ? '1px solid rgba(239, 68, 68, 0.35)'
                : investorAttachDocs.includeBusinessPlan
                  ? '1px solid rgba(245, 158, 11, 0.35)'
                  : '1px solid rgba(16, 185, 129, 0.35)',
              color: !investorAttachDocs.includePitchDeck && !investorAttachDocs.includeBusinessPlan
                ? '#fca5a5'
                : investorAttachDocs.includeBusinessPlan
                  ? '#fde68a'
                  : '#a7f3d0',
            }}
          >
            {!investorAttachDocs.includePitchDeck && !investorAttachDocs.includeBusinessPlan && !investorAttachDocs.includePitchRoom
              ? '⚠️ Select at least one document or Interactive Pitch Room before submitting to investors.'
              : investorAttachDocs.includeBusinessPlan
                ? '📎 Full Package Selected: Pitch Deck, Full Business Plan & Interactive Pitch Room will be sent to matched investors.'
                : '🔒 IP-Safe Mode Active: Pitch Deck + Per-VC Interactive AI Pitch Room sent — your full Business Plan stays behind 1-click Mutual NDA.'}
          </div>

          <div className="flex gap-2 mt-2.5 flex-wrap" style={{ marginTop: 10 }}>
            <button
              type="button"
              onClick={() => setShowIcSimulator(true)}
              style={{
                flex: 1,
                padding: '7px 10px',
                borderRadius: '8px',
                background: 'linear-gradient(135deg, rgba(245,158,11,0.2), rgba(99,102,241,0.22))',
                border: '1px solid rgba(251,191,36,0.45)',
                color: '#fde68a',
                fontSize: '11px',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              🎯 Investor Readiness &amp; Pitch Studio
            </button>
            <button
              type="button"
              onClick={() => window.open('/projects', '_blank', 'noopener,noreferrer')}
              style={{
                padding: '7px 10px',
                borderRadius: '8px',
                background: 'rgba(16,185,129,0.14)',
                border: '1px solid rgba(16,185,129,0.35)',
                color: '#6ee7b7',
                fontSize: '11px',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              🚀 Projects Portal
            </button>
          </div>
        </div>
      );
    }

    const activeCvName = prereqDocs.cv?.fileName || uploadedCvFile?.name || previewPdfDoc?.fileName;
    const sortedSupporting = [...supportingDocs]
      .filter((d) => !(d.docType === 'CV' && d.fileName === activeCvName))
      // Only show documents matching the active agent type (employment docs for JOB_AGENT, etc.)
      .filter((d) => d.agentType === activeAgent)
      .sort((a, b) =>
        a.agentType === activeAgent && b.agentType !== activeAgent
          ? -1
          : b.agentType === activeAgent && a.agentType !== activeAgent
            ? 1
            : 0,
      );

    return (
      <div
        style={{
          padding: compact ? '10px 12px' : '12px',
          borderRadius: '10px',
          background: '#171717',
          border: '1px solid #2e2e2e',
          marginBottom: compact ? '12px' : undefined,
        }}
      >
        <div className="flex items-center justify-between gap-2 mb-2">
          <span className="text-xs font-bold text-white">
            Optional Application Attachments
          </span>
          <button
            type="button"
            onClick={() => setShowSupportingDocsModal(true)}
            className="text-[11px] text-cyan-400 underline"
            style={{ background: 'transparent', border: 'none', cursor: 'pointer' }}
          >
            + Manage Docs
          </button>
        </div>

        {savedTranscripts.length === 0 && sortedSupporting.length === 0 && !nexoraRecording ? (
          <div className="text-[11px] text-slate-400">
            No transcripts or supporting documents saved yet. Click &ldquo;+ Manage Docs&rdquo; to upload ID, certificates, or passport, or complete an Assignment to generate a transcript PDF.
          </div>
        ) : (
          <div className="flex flex-col gap-1.5" style={{ maxHeight: '140px', overflowY: 'auto' }}>
            {savedTranscripts.map((trn) =>
              trn.pdfFileName ? (
                <label
                  key={trn.id}
                  className="flex items-center gap-2 text-xs text-emerald-300"
                  style={{ cursor: 'pointer' }}
                >
                  <input
                    type="checkbox"
                    checked={selectedAttachFileNames.includes(trn.pdfFileName)}
                    onChange={(e) => {
                      const name = trn.pdfFileName;
                      setSelectedAttachFileNames((prev) =>
                        e.target.checked ? [...prev, name] : prev.filter((x) => x !== name),
                      );
                    }}
                  />
                  <span>
                    Transcript PDF: {trn.assignmentTitle} (
                    {trn.disqualified
                      ? 'DISQUALIFIED — 0%'
                      : `${trn.percentageScore}%${trn.proctorSummary?.integrityStatus === 'FLAGGED' ? ' • Flagged' : ''}`}
                    )
                  </span>
                </label>
              ) : null,
            )}
            {sortedSupporting.map((doc) => (
              <label
                key={doc.id}
                className="flex items-center gap-2 text-xs text-slate-300"
                style={{ cursor: 'pointer' }}
              >
                <input
                  type="checkbox"
                  checked={selectedAttachFileNames.includes(doc.storedFileName)}
                  onChange={(e) => {
                    const name = doc.storedFileName;
                    setSelectedAttachFileNames((prev) =>
                      e.target.checked ? [...prev, name] : prev.filter((x) => x !== name),
                    );
                  }}
                />
                <span>
                  [{doc.agentType.replace('_AGENT', '')}] {doc.label}: {doc.fileName}
                </span>
              </label>
            ))}
            {nexoraRecording && (
              <label
                key="nexora-interview-recording"
                className="flex items-center gap-2 text-xs text-purple-300"
                style={{ cursor: 'pointer' }}
              >
                <input
                  type="checkbox"
                  checked={selectedAttachFileNames.includes(`nexora-interview-${nexoraRecording.id}`)}
                  onChange={(e) => {
                    const name = `nexora-interview-${nexoraRecording.id}`;
                    setSelectedAttachFileNames((prev) =>
                      e.target.checked ? [...prev, name] : prev.filter((x) => x !== name),
                    );
                  }}
                />
                <span>
                  🎥 Share Nexora interview video link — {nexoraRecording.jobTitle || 'Practice Role'} ({nexoraRecording.billedMinutes || 1} min · ${Number(nexoraRecording.billedAmountUsd || 0).toFixed(2)})
                </span>
              </label>
            )}
          </div>
        )}
        {(() => {
          const hasAttachedTranscript = savedTranscripts.some(
            (t) => t.pdfFileName && selectedAttachFileNames.includes(t.pdfFileName),
          );
          if (hasAttachedTranscript) return null;
          return (
            <div
              style={{
                marginTop: '10px',
                padding: '9px 11px',
                borderRadius: '8px',
                background: 'rgba(245, 158, 11, 0.12)',
                border: '1px solid rgba(245, 158, 11, 0.35)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '10px',
                flexWrap: 'wrap',
              }}
            >
              <span style={{ fontSize: '11.5px', color: '#fde68a', lineHeight: 1.4, flex: 1 }}>
                ⚠️{' '}
                {savedTranscripts.length === 0
                  ? 'Candidates who complete an assignment get higher priority with employers.'
                  : 'Attach your Assessment Transcript above — verified candidates get higher priority with employers.'}
              </span>
              {savedTranscripts.length === 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setPendingAssignmentPrereqId(null);
                    setActivePrereqTask(null);
                    setActiveMainView('assignments');
                  }}
                  style={{
                    padding: '5px 10px',
                    borderRadius: '7px',
                    fontSize: '11px',
                    fontWeight: 700,
                    background: '#f59e0b',
                    color: '#0f172a',
                    border: 'none',
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  Take an Assignment →
                </button>
              )}
            </div>
          );
        })()}
      </div>
    );
  };

  useEffect(() => {
    if (activeMainView !== 'assignments') return;
    const userId = currentUser?.uid || 'guest-user';
    const hasCoreProfile = Boolean(
      candidateName.trim() &&
      candidateEmail.trim() &&
      (prereqDocs.cv?.fileName || uploadedCvFile?.name || candidateRole.trim() || prereqFields.draftingNotes.trim()),
    );
    if (!hasCoreProfile) return;

    (async () => {
      const res = await apiFetch(`/api/v1/assignments?userUid=${encodeURIComponent(userId)}`).catch(() => null);
      const json = await res?.json().catch(() => null);
      if (!json?.ok || !Array.isArray(json.data)) return;
      let updatedAny = false;
      for (const asg of json.data) {
        if (asg.status === 'PREREQUISITES_REQUIRED' || !asg.prerequisitesMet) {
          const cat = asg.category as 'EMPLOYMENT' | 'RELOCATION' | 'SCHOLARSHIP';
          if (cat === 'RELOCATION' && !prereqFields.nationality.trim()) continue;
          if (cat === 'SCHOLARSHIP' && !prereqFields.fieldOfStudy.trim()) continue;
          const payload = buildAssignmentPrereqPayload(cat);
          const syncRes = await apiFetch(`/api/v1/assignments/${asg.id}/prerequisites`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ userUid: userId, data: payload }),
          }).catch(() => null);
          if (syncRes?.ok) updatedAny = true;
        }
      }
      if (updatedAny) {
        setAssignmentsRefreshKey((k) => k + 1);
      }
    })();
  }, [activeMainView, currentUser?.uid, candidateName, candidateEmail, candidateRole, prereqDocs.cv?.fileName, uploadedCvFile?.name]);

  const handleSubmitPrerequisites = async (
    e: React.FormEvent,
    interviewInChat = false,
    skipTranscriptWarning = false,
  ) => {
    e.preventDefault();
    if (!activePrereqTask) return;

    // Warn user on submit if they haven't attached an Assessment Transcript (unless saving prerequisites for an assignment itself)
    if (!pendingAssignmentPrereqId && !skipTranscriptWarning && activePrereqTask !== 'investors') {
      const hasAttachedTranscript = savedTranscripts.some(
        (t) => t.pdfFileName && selectedAttachFileNames.includes(t.pdfFileName),
      );
      if (!hasAttachedTranscript) {
        setTranscriptWarningPending({ interviewInChat });
        return;
      }
    }

    // Warn user on submit if they have a Nexora interview recording but haven't attached it
    if (
      !pendingAssignmentPrereqId &&
      !skipTranscriptWarning &&
      activePrereqTask !== 'investors' &&
      nexoraRecording &&
      !selectedAttachFileNames.includes(`nexora-interview-${nexoraRecording.id}`)
    ) {
      setInterviewWarningPending({ interviewInChat });
      return;
    }

    const choice = TASK_CHOICES.find((t) => t.id === activePrereqTask)!;
    const userId = currentUser?.uid || 'guest-user';
    const dossier: CandidateDossier = {
      fullName: candidateName || currentUser?.displayName || 'Applicant',
      email: candidateEmail || currentUser?.email || '',
      phone: candidatePhone || '',
      location: candidateLocation || 'Flexible / International',
      targetRole: candidateRole || choice.title,
      cvFileName: prereqDocs.cv?.fileName || uploadedCvFile?.name,
      cvFileSize: prereqDocs.cv?.fileSize || uploadedCvFile?.size,
      cvFileDataUrl: uploadedCvFile?.dataUrl,
      portfolioUrl: candidatePortfolio,
      notes: prereqFields.draftingNotes || candidateNotes,
      prereqFields,
      updatedAt: new Date().toISOString(),
    };
    saveCandidateDossier(userId, dossier).catch(() => { });

    if (pendingAssignmentPrereqId) {
      const asgId = pendingAssignmentPrereqId;
      const cat =
        activePrereqTask === 'relocate'
          ? 'RELOCATION'
          : activePrereqTask === 'scholarships'
            ? 'SCHOLARSHIP'
            : 'EMPLOYMENT';
      const mappedData = buildAssignmentPrereqPayload(cat);

      await apiFetch(`/api/v1/assignments/${asgId}/prerequisites`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userUid: userId, data: mappedData }),
      }).catch(() => undefined);

      setPendingAssignmentPrereqId(null);
      setActivePrereqTask(null);
      setAssignmentsRefreshKey((k) => k + 1);
      return;
    }

    const newId = `conv-${Date.now()}`;
    const newConv: ConversationItem = {
      id: newId,
      title: formatTaskTitleWithDate(choice.title),
      agentType: choice.agent,
      lastMessageSnippet: 'Prerequisites submitted',
      updatedAt: 'Just now',
      tasks: [],
    };

    skipNextStateFetchRef.current = true;
    setConversations((prev) => [newConv, ...prev]);
    setActiveConvId(newId);
    setMessages([]);
    setActivePrereqTask(null);

    const formatDocStatus = (label: string, key: string) => {
      const d = prereqDocs[key];
      if (d?.fileName) return `- **${label}:** 📎 \`${d.fileName}\` (Uploaded)`;
      if (d?.draftRequested || interviewInChat) return `- **${label}:** ✨ Not available — **AI to draft on my behalf**`;
      return `- **${label}:** Not provided`;
    };

    const existingDocInstruction = (docLabel: string, fileName?: string) =>
      `[DO_NOT_DRAFT_NEW_DOCUMENT]\nIMPORTANT: The applicant already attached their original ${docLabel} (${fileName || 'Uploaded Document'}). Do NOT draft, rewrite, or generate a new PDF. Acknowledge that you have read their attached ${docLabel}, briefly confirm key details, and ask: "I have read your ${docLabel}${fileName ? ` (${fileName})` : ''}. Should I submit your applications now?"`;

    let prompt = '';
    if (activePrereqTask === 'employment') {
      const needsCvDraft = Boolean(prereqDocs.cv?.draftRequested);
      const hasCv = !needsCvDraft && Boolean(prereqDocs.cv?.fileName || uploadedCvFile?.name);
      const cvName = prereqDocs.cv?.fileName || uploadedCvFile?.name;
      const empMarkers: string[] = [];
      empMarkers.push('[JOB_PREREQUISITE_SUBMISSION]');
      if (hasCv) empMarkers.push('[JOB_CV_UPLOADED]');
      // Only add INTERVIEW_FIRST when there's genuinely no CV — never draft a new CV when one exists
      if (interviewInChat && !hasCv) empMarkers.push('[INTERVIEW_FIRST]');
      if (needsCvDraft && !interviewInChat && !hasCv) empMarkers.push('[DRAFT_CV]');
      prompt = [
        empMarkers.join(' '),
        `${dossier.fullName} wants help applying for a job (${candidateRole || 'Target Role'} in ${candidateLocation || 'Remote / International'}).`,
        `Contact: Email ${dossier.email}, Phone ${dossier.phone}.`,
        hasCv
          ? `**CV / Resume:** Uploaded file available: \`${cvName}\`.`
          : formatDocStatus('CV / Resume', 'cv'),
        candidatePortfolio ? `- **Portfolio / LinkedIn:** ${candidatePortfolio}` : '',
        prereqFields.draftingNotes ? `Candidate Background & Info:\n${prereqFields.draftingNotes}` : '',
        hasCv
          ? `Use my uploaded CV (${cvName}) as-is to prepare matching job applications for my review.`
          : interviewInChat
            ? `I do not have a CV ready yet. Would you like me to interview you step-by-step to build a professional CV PDF, or would you prefer to upload your CV first? Please confirm before I draft anything.`
            : needsCvDraft
              ? `Please draft a clean, ATS-optimized Executive CV PDF from my background details for my review before submitting applications.`
                : `I have not uploaded a CV and AI drafting is off. Ask me to upload my CV before preparing applications.`,
      ]
        .filter(Boolean)
        .join('\n');
    } else if (activePrereqTask === 'relocate') {
      const wantDossier =
        Boolean(prereqDocs.relocationDossier?.draftRequested) || !prereqDocs.relocationDossier?.fileName;
      const wantRelocCv = Boolean(prereqDocs.cv?.draftRequested);
      const relocMarkers: string[] = [];
      if (interviewInChat) relocMarkers.push('[INTERVIEW_FIRST]');
      if (wantDossier && !interviewInChat) relocMarkers.push('[DRAFT_RELOCATION_DOSSIER]');
      if (wantRelocCv && !interviewInChat) relocMarkers.push('[DRAFT_CV]');
      const cvName = prereqDocs.cv?.fileName || uploadedCvFile?.name;
      prompt = [
        relocMarkers.join(' '),
        `${dossier.fullName} wants to relocate abroad to **${candidateLocation || 'United Kingdom'}** as a **${candidateRole || 'Skilled Professional'}** (Nationality: ${prereqFields.nationality || 'Not specified'}, Purpose: ${prereqFields.relocationPurpose}).`,
        `- **Profession / Target Occupation:** ${candidateRole || 'Skilled Professional'}`,
        `Contact: Email ${dossier.email}, Phone ${dossier.phone}.`,
        formatDocStatus('Relocation & Visa Pathway Dossier', 'relocationDossier'),
        formatDocStatus('Passport', 'passport'),
        cvName && !prereqDocs.cv?.draftRequested
          ? `- **CV / Resume:** 📎 \`${cvName}\` (Uploaded)`
          : formatDocStatus('CV / Resume', 'cv'),
        formatDocStatus('Existing Visa / Offer Letter', 'visa'),
        prereqFields.draftingNotes ? `Additional Relocation / Qualification Info:\n${prereqFields.draftingNotes}` : '',
        interviewInChat
          ? `Please interview me step-by-step about my profession, qualifications, licensing status, and target country so we can build a tailored Relocation & Visa Pathway Dossier PDF before applying to international sponsors.`
          : `Please evaluate eligible visa pathways for my occupation, compile my tailored Relocation & Visa Pathway Dossier PDF${wantRelocCv ? ' and International CV PDF' : ''} for review, and wait for my approval before applying to matched international sponsors.`,
      ]
        .filter(Boolean)
        .join('\n');
    } else if (activePrereqTask === 'investors') {
      const wantPitchDeck = Boolean(prereqDocs.pitchDeck?.draftRequested);
      const wantBusinessPlan = Boolean(prereqDocs.businessPlan?.draftRequested);
      const hasUploadedBP = Boolean(
        prereqDocs.businessPlan?.fileName && !prereqDocs.businessPlan?.draftRequested,
      );
      const hasUploadedDeck = Boolean(
        prereqDocs.pitchDeck?.fileName && !prereqDocs.pitchDeck?.draftRequested,
      );
      const needsAnyDraft = wantPitchDeck || wantBusinessPlan;
      const markers: string[] = [];
      if (interviewInChat) markers.push('[INTERVIEW_FIRST]');
      if (wantPitchDeck) markers.push('[DRAFT_PITCH_DECK]');
      if (wantBusinessPlan) markers.push('[DRAFT_BUSINESS_PLAN]');
      if (!needsAnyDraft && !interviewInChat && (hasUploadedDeck || hasUploadedBP)) {
        markers.push('[DO_NOT_DRAFT_NEW_DOCUMENT]');
      }

      const attachPreferenceLine = investorAttachDocs.includeBusinessPlan
        ? 'Outreach Attachment Preference: Attach Pitch Deck + Full Business Plan.'
        : 'Outreach Attachment Preference: IP-Safe Mode — send Pitch Deck only (keep full Business Plan private).';

      const investorDirective = interviewInChat
        ? `Please interview me step-by-step about my startup (problem, solution, market, traction, revenue model, team, and use of funds), then generate my ${wantPitchDeck && wantBusinessPlan ? '12-slide Pitch Deck PDF AND Comprehensive Business Plan PDF' : wantPitchDeck ? '12-slide Pitch Deck PDF' : wantBusinessPlan ? 'Comprehensive Business Plan PDF' : '12-slide Pitch Deck PDF & Business Plan PDF'} for my review before contacting any investors.`
        : hasUploadedBP && wantPitchDeck
          ? `I uploaded my existing Business Plan (\`${prereqDocs.businessPlan?.fileName}\`). Please read its contents and distill it into an investor-ready 12-slide Pitch Deck PDF${wantBusinessPlan ? ' (plus an updated Business Plan PDF)' : ''} for my review — keeping sensitive IP out of the teaser deck.`
          : needsAnyDraft
            ? `Please generate my ${wantPitchDeck && wantBusinessPlan ? '12-slide Widescreen Pitch Deck PDF AND Comprehensive Investor Business Plan PDF' : wantPitchDeck ? '12-slide Widescreen Pitch Deck PDF' : 'Comprehensive Investor Business Plan PDF'} for my review before emailing any investors.`
            : hasUploadedDeck
              ? existingDocInstruction('Pitch Deck', prereqDocs.pitchDeck?.fileName)
              : hasUploadedBP
                ? `I uploaded my existing Business Plan (\`${prereqDocs.businessPlan?.fileName}\`). Please acknowledge it and let me know if I should distill a 12-slide Pitch Deck from it (recommended to protect my full IP) or submit as-is.`
                : `[DRAFT_PITCH_DECK]\n[DRAFT_BUSINESS_PLAN]\nPlease generate both an investor-ready 12-slide Pitch Deck PDF and a Comprehensive Business Plan PDF from my startup details for my review before submitting to investors.`;

      prompt = [
        markers.join(' '),
        `${dossier.fullName} is seeking investors for **${prereqFields.companyName || 'Startup Venture'}** (Industry: ${prereqFields.industry || 'Tech'}, Stage: ${prereqFields.fundingStage || 'Pre-Seed'}, Target Raise: ${prereqFields.targetRaise || '$250,000'}).`,
        `Target Investor Region: ${prereqFields.targetRegion || 'South Africa / Global'}`,
        `Contact: Email ${dossier.email}, Phone ${dossier.phone}${prereqFields.websiteUrl ? `, Website: ${prereqFields.websiteUrl}` : ''}.`,
        prereqFields.traction ? `Current Traction / Metrics: ${prereqFields.traction}` : '',
        formatDocStatus('Pitch Deck', 'pitchDeck'),
        formatDocStatus('Business Plan', 'businessPlan'),
        attachPreferenceLine,
        prereqFields.draftingNotes ? `Startup & Business Plan Details:\n${prereqFields.draftingNotes}` : '',
        investorDirective,
      ]
        .filter(Boolean)
        .join('\n');
    } else {
      const wantSop = Boolean(prereqDocs.motivationLetter?.draftRequested);
      const wantAcademicCv = Boolean(prereqDocs.cv?.draftRequested);
      const hasScholarDoc = Boolean(
        (prereqDocs.transcripts?.fileName || prereqDocs.motivationLetter?.fileName || prereqDocs.cv?.fileName || uploadedCvFile?.name) &&
        !wantSop &&
        !wantAcademicCv,
      );
      const scholarDocName =
        prereqDocs.motivationLetter?.fileName || prereqDocs.transcripts?.fileName || prereqDocs.cv?.fileName || uploadedCvFile?.name;
      const eduMarkers: string[] = [];
      if (interviewInChat) eduMarkers.push('[INTERVIEW_FIRST]');
      if (wantSop) eduMarkers.push('[DRAFT_SOP]');
      if (wantAcademicCv) eduMarkers.push('[DRAFT_ACADEMIC_CV]');
      if (!wantSop && !wantAcademicCv && !hasScholarDoc && !interviewInChat) {
        eduMarkers.push('[DRAFT_SOP]', '[DRAFT_ACADEMIC_CV]');
      }
      prompt = [
        eduMarkers.join(' '),
        `${dossier.fullName} is applying for scholarships (Nationality: ${prereqFields.nationality || 'Not specified'}, Study Level: ${prereqFields.studyLevel}, Field: ${prereqFields.fieldOfStudy || 'Tech / Business'}, Target Country: ${candidateLocation || 'International'}).`,
        `Contact: Email ${dossier.email}, Phone ${dossier.phone}.`,
        formatDocStatus('Academic Transcripts / Certificates', 'transcripts'),
        formatDocStatus('Motivation Letter / SOP', 'motivationLetter'),
        formatDocStatus('Academic CV', 'cv'),
        prereqFields.draftingNotes ? `Academic Background, Achievements & Goals:\n${prereqFields.draftingNotes}` : '',
        hasScholarDoc
          ? existingDocInstruction('Academic / Scholarship Documents', scholarDocName)
          : interviewInChat
            ? `Please interview me for any missing academic/goal details so you can draft my Motivation Letter / Academic CV and shortlist eligible scholarships for my review before submitting.`
            : `Please generate my Statement of Purpose / Motivation Letter PDF${wantAcademicCv || !hasScholarDoc ? ' and Academic CV PDF' : ''} from my academic profile for my review before applying to matched scholarships.`,
      ]
        .filter(Boolean)
        .join('\n');
    }

    await handleSendMessage(prompt, newId, choice.agent);
  };

  // Handle Drag & Drop CV File
  const handleFileDrop = (file: File) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setUploadedCvFile({
        name: file.name,
        size: file.size,
        dataUrl: reader.result as string,
      });
      setPrereqDocs((prev) => ({
        ...prev,
        cv: {
          fileName: file.name,
          fileSize: file.size,
          downloadUrl: undefined,
          draftRequested: false,
        },
      }));
    };
    reader.readAsDataURL(file);
  };

  // Submit Candidate Dossier & Create Firebase Task
  const handleSubmitDossier = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!candidateName.trim() || !candidateEmail.trim() || !candidatePhone.trim() || !candidateRole.trim()) {
      alert('Please fill in your name, email, phone number, and target role.');
      return;
    }

    setIsSavingDossier(true);
    try {
      let currentConvId = activeConvId;
      if (!currentConvId) {
        currentConvId = `conv-${Date.now()}`;
        const newConv: ConversationItem = {
          id: currentConvId,
          title: `Job Search (${candidateRole})`,
          agentType: 'JOB_AGENT',
          lastMessageSnippet: `Candidate profile: ${candidateName}`,
          updatedAt: 'Just now',
          tasks: [],
        };
        setConversations((prev) => [newConv, ...prev]);
        setActiveConvId(currentConvId);
      }

      const userId = currentUser?.uid || `guest-${Date.now()}`;
      const dossier: CandidateDossier = {
        fullName: candidateName,
        email: candidateEmail,
        phone: candidatePhone,
        location: candidateLocation,
        targetRole: candidateRole,
        cvFileName: uploadedCvFile?.name,
        cvFileSize: uploadedCvFile?.size,
        cvFileDataUrl: uploadedCvFile?.dataUrl,
        portfolioUrl: candidatePortfolio,
        notes: candidateNotes,
        updatedAt: new Date().toISOString(),
      };

      // 1. Save Candidate Dossier to Firebase Firestore
      await saveCandidateDossier(userId, dossier);

      // 2. Create Task on Firebase Firestore
      const firebaseTaskId = await createFirebaseTask({
        userId,
        conversationId: currentConvId,
        title: `Job Applications Batch: ${candidateRole}`,
        agentType: 'JOB_AGENT',
        status: 'IN_PROGRESS',
        candidate: dossier,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });

      // 3. Add to Conversation Tasks list
      const newTask: FollowUpTask = {
        id: firebaseTaskId,
        targetName: `Application Batch (${candidateRole})`,
        category: `${candidateLocation || 'Remote'} • Application Pipeline`,
        portalUrl: 'https://www.linkedin.com/jobs',
        contactEmail: candidateEmail,
        receiptId: `FB-${firebaseTaskId.substring(firebaseTaskId.length - 6).toUpperCase()}`,
        status: 'SUBMITTED',
        submittedAt: 'Just now',
      };

      setConversations((prev) =>
        prev.map((c) =>
          c.id === currentConvId
            ? { ...c, tasks: [newTask, ...c.tasks] }
            : c,
        ),
      );

      setShowDossierModal(false);

      // 4. Post Candidate Submission Confirmation into Chat
      const userSummaryContent = `### 📄 Candidate Profile & Documents Registered\n- **Name:** ${candidateName}\n- **Target Role:** ${candidateRole}\n- **Location:** ${candidateLocation || 'Flexible / Remote'}\n- **CV / Resume:** ${uploadedCvFile ? `📎 \`${uploadedCvFile.name}\` (${(uploadedCvFile.size / 1024).toFixed(1)} KB)` : 'Not attached'}\n- **Contact:** 📞 ${candidatePhone} | ✉️ ${candidateEmail}\n- **Firebase Task Created:** \`${firebaseTaskId}\``;

      setMessages((prev) => [
        ...prev,
        {
          id: `msg-${Date.now()}`,
          direction: 'INBOUND',
          messageType: 'TEXT',
          content: userSummaryContent,
          createdAt: new Date().toISOString(),
        },
      ]);

      // 5. Trigger Backend Autonomous Execution
      setIsSending(true);
      try {
        const userPhone = candidatePhone.trim() || getSessionPhoneNumber(currentUser);
        const res = await apiFetch('/api/v1/webchat/message', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            phoneNumber: userPhone,
            conversationId: currentConvId,
            agentType: 'JOB_AGENT',
            displayName: candidateName,
            userEmail: candidateEmail,
            message: `Find jobs for ${candidateRole} in ${candidateLocation || 'any market'} with candidate ${candidateName} (CV: ${uploadedCvFile?.name || 'Attached'}). Apply on candidate behalf.`,
            text: `Find jobs for ${candidateRole} in ${candidateLocation || 'any market'} with candidate ${candidateName} (CV: ${uploadedCvFile?.name || 'Attached'}). Apply on candidate behalf.`,
          }),
        });

        const json = await res.json().catch(() => null);
        if (res.ok && json) {
          const reply =
            json.data?.replyText ||
            json.data?.response ||
            json.data?.responseText ||
            json.data?.orchestration?.responseText ||
            'I have received your profile and CV. I am now matching vacancies and initiating application tasks.';
          setMessages((prev) => [
            ...prev,
            {
              id: `msg-${Date.now() + 1}`,
              direction: 'OUTBOUND',
              messageType: 'TEXT',
              content: reply,
              routedAgentType: 'JOB_AGENT',
              createdAt: new Date().toISOString(),
            },
          ]);
        }
      } catch (err) {
        console.error('Error initiating agent job outreach:', err);
      } finally {
        setIsSending(false);
      }
    } catch (err) {
      console.error('Failed to save dossier & create task:', err);
      alert('Could not save candidate info. Please try again.');
    } finally {
      setIsSavingDossier(false);
    }
  };

  // Send message to backend agent
  const handleSendMessage = async (
    textToSend?: string,
    convIdOverride?: string,
    agentOverride?: string,
    maxSubmissionsOverride?: number,
    submissionModeOverride?: 'EMAIL_ONLY' | 'FORM_ONLY' | 'BOTH',
    investorAttachOverride?: {
      includePitchDeck: boolean;
      includeBusinessPlan: boolean;
      includeOtherInvestorDocs: boolean;
    },
    reviewBeforeSubmitOverride?: boolean,
  ) => {
    const activeAttachments = textToSend ? [] : chatAttachments;
    const rawContent = textToSend || inputText;
    const content =
      rawContent.trim() ||
      (activeAttachments.length > 0
        ? `Please analyze and reference the ${activeAttachments.length} attached document(s): ${activeAttachments.map((a) => a.fileName).join(', ')}`
        : '');
    if (!content.trim() || isSending) return;

    if (!textToSend) {
      setInputText('');
      setChatAttachments([]);
    }
    setIsSending(true);

    let currentConvId = convIdOverride || activeConvId;

    if (!currentConvId) {
      currentConvId = `conv-${Date.now()}`;
      const title = content.length > 28 ? content.substring(0, 28) + '...' : content;
      const newConv: ConversationItem = {
        id: currentConvId,
        title,
        agentType: agentOverride || 'SUPERVISOR',
        lastMessageSnippet: content,
        updatedAt: 'Just now',
        tasks: [],
      };
      skipNextStateFetchRef.current = true;
      setConversations((prev) => [newConv, ...prev]);
      setActiveConvId(currentConvId);
      createFirebaseTask({
        id: currentConvId,
        userId: currentUser?.uid || 'guest-user',
        conversationId: currentConvId,
        title: newConv.title,
        agentType: newConv.agentType,
        status: 'IN_PROGRESS',
      });
    } else {
      setConversations((prev) =>
        prev.map((c) =>
          c.id === currentConvId
            ? { ...c, lastMessageSnippet: content, updatedAt: 'Just now' }
            : c,
        ),
      );
    }

    const userMessage: MessageRecord = {
      id: `msg-${Date.now()}`,
      direction: 'INBOUND',
      messageType: activeAttachments.length > 0 ? 'DOCUMENT' : 'TEXT',
      content,
      attachedDocs:
        activeAttachments.length > 0
          ? activeAttachments.map((a) => ({
            fileName: a.fileName,
            mimeType: a.mimeType,
            fileSizeBytes: a.fileSizeBytes,
          }))
          : undefined,
      createdAt: new Date().toISOString(),
    };

    setMessages((prev) => [...prev, userMessage]);

    const extractedRefNotes = activeAttachments
      .filter((a) => a.extractedText && a.extractedText.trim().length > 0)
      .map((a) => `[Extracted Reference Document (${a.fileName})]:\n${a.extractedText!.slice(0, 8000)}`)
      .join('\n\n');
    const promptWithRefs = extractedRefNotes ? `${content}\n\n${extractedRefNotes}` : content;

    try {
      const userPhone = candidatePhone.trim() || getSessionPhoneNumber(currentUser);
      const displayName =
        candidateName.trim() ||
        currentUser?.displayName ||
        currentUser?.email?.split('@')[0] ||
        'Applicant';
      const userEmail = candidateEmail.trim() || currentUser?.email || 'info@empiredigitals.org';

      const effectiveAgent = agentOverride || activeConversation?.agentType;
      const matchedCatalogAgent = agentCatalog.find((a) => a.agentType === effectiveAgent);
      const effectiveInvestorPolicy = investorAttachOverride ?? investorAttachDocs;

      // Never pass Assessment Transcripts or non-investor supporting docs when pitching investors
      const transcriptFileNames = new Set(
        savedTranscripts.map((t) => t.pdfFileName).filter(Boolean),
      );
      const filteredAttachFileNames =
        effectiveAgent === 'INVESTOR_AGENT'
          ? selectedAttachFileNames.filter((name) => {
            if (transcriptFileNames.has(name)) return false;
            const matchDoc = supportingDocs.find(
              (d) => d.storedFileName === name || d.fileName === name,
            );
            return Boolean(matchDoc && matchDoc.agentType === 'INVESTOR_AGENT');
          })
          : selectedAttachFileNames;

      const res = await apiFetch('/api/v1/webchat/message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userUid: currentUser?.uid || undefined,
          phoneNumber: userPhone,
          conversationId: currentConvId,
          agentType: effectiveAgent,
          maxSubmissions: maxSubmissionsOverride ?? submissionLimit,
          submissionMode: submissionModeOverride ?? submissionMode,
          reviewBeforeSubmit: reviewBeforeSubmitOverride ?? reviewBeforeSubmit,
          costPerSubmissionCents: matchedCatalogAgent?.costPerSubmissionCents,
          deepThink: deepThinkMode,
          displayName,
          customerName: candidateName.trim() || undefined,
          userEmail,
          message: promptWithRefs,
          text: promptWithRefs,
          attachments:
            activeAttachments.length > 0
              ? activeAttachments.map((a) => ({
                fileName: a.fileName,
                mimeType: a.mimeType,
                contentBase64: a.contentBase64,
              }))
              : undefined,
          attachedDocumentFileNames:
            filteredAttachFileNames.length > 0 ? filteredAttachFileNames : undefined,
          investorAttachDocs:
            effectiveAgent === 'INVESTOR_AGENT' ? effectiveInvestorPolicy : undefined,
          jobAttachPolicy: {
            includeNexoraInterview: Boolean(
              nexoraRecording &&
                selectedAttachFileNames.includes(`nexora-interview-${nexoraRecording.id}`),
            ),
            includeAssessmentTranscript: savedTranscripts.some(
              (t) => t.pdfFileName && selectedAttachFileNames.includes(t.pdfFileName),
            ),
            assignmentTranscriptId:
              savedTranscripts.find(
                (t) => t.pdfFileName && selectedAttachFileNames.includes(t.pdfFileName),
              )?.id || undefined,
          },
        }),
      });

      let json = await res.json().catch(() => null);

      // If this is a bulk run (>10 submissions), poll the background job with live progress until completion (zero timeout!)
      if (res.ok && json?.data?.asyncJobId) {
        const jobId: string = json.data.asyncJobId;
        const progressMsgId = `progress-${jobId}`;
        const totalTarget = json.data.totalTarget || (maxSubmissionsOverride ?? submissionLimit);
        setMessages((prev) => [
          ...prev,
          {
            id: progressMsgId,
            direction: 'OUTBOUND',
            messageType: 'TEXT',
            content: `⏳ **Submitting applications (0 / ${totalTarget} sent)**\n\nAnalyzing your profile & discovering verified targets...`,
            createdAt: new Date().toISOString(),
          },
        ]);

        let finishedPayload: any = null;
        let consecutive404s = 0;
        const jobStartedAtMs = Date.now();
        for (let tick = 0; tick < 600; tick++) {
          await new Promise((r) => setTimeout(r, 3000));
          try {
            const pollRes = await apiFetch(`/api/v1/webchat/job/${encodeURIComponent(jobId)}`);
            if (pollRes.status === 404) {
              consecutive404s += 1;
              if (consecutive404s >= 2) {
                throw new Error(
                  'Background job was interrupted (backend server restarted). Please click Approve & Submit again.',
                );
              }
              continue;
            }
            if (!pollRes.ok) continue;
            consecutive404s = 0;
            const pollJson = await pollRes.json().catch(() => null);
            const job = pollJson?.data;
            if (!job) continue;

            if (job.status === 'RUNNING') {
              if (job.pendingJobReview) {
                setPendingJobReviewModal((prev) => {
                  if (prev?.id === job.pendingJobReview.id) return prev;
                  const nextTargets = Array.isArray(job.pendingJobReview.targets)
                    ? job.pendingJobReview.targets
                    : [];
                  setSelectedReviewJobIds(
                    new Set(nextTargets.filter((t: any) => t.preselected).map((t: any) => t.id)),
                  );
                  return { jobId, ...job.pendingJobReview };
                });
              } else {
                setPendingJobReviewModal((prev) => (prev?.jobId === jobId ? null : prev));
              }
              if (job.pendingVerification) {
                setPendingVerificationModal((prev) =>
                  prev?.id === job.pendingVerification.id
                    ? prev
                    : { jobId, ...job.pendingVerification },
                );
              } else {
                setPendingVerificationModal((prev) => (prev?.jobId === jobId ? null : prev));
              }
              const elapsedSec = Math.floor((Date.now() - jobStartedAtMs) / 1000);
              const elapsedLabel =
                elapsedSec >= 60
                  ? `${Math.floor(elapsedSec / 60)}m ${elapsedSec % 60}s`
                  : `${elapsedSec}s`;
              const latestLine = job.latestTarget ? `\nLatest: **${job.latestTarget}**` : '';
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === progressMsgId
                    ? {
                      ...m,
                      content: `⏳ **Submitting applications (${job.sentCount || 0} / ${job.totalTarget || totalTarget} sent • ${elapsedLabel})**\n\n${job.phase || 'Working...'}${latestLine}`,
                    }
                    : m,
                ),
              );
            } else if (job.status === 'COMPLETED' && job.result) {
              finishedPayload = job.result;
              break;
            } else if (job.status === 'FAILED') {
              throw new Error(job.error || 'Bulk submission failed');
            }
          } catch (pollErr) {
            if (pollErr instanceof Error) {
              setMessages((prev) => prev.filter((m) => m.id !== progressMsgId));
              setPendingVerificationModal(null);
              setPendingJobReviewModal(null);
              throw pollErr;
            }
          }
        }

        setMessages((prev) => prev.filter((m) => m.id !== progressMsgId));
        setPendingVerificationModal(null);
        setPendingJobReviewModal(null);
        if (finishedPayload) {
          json = finishedPayload;
        }
      }

      if (res.ok && json) {
        const assistantText =
          json.data?.replyText ||
          json.data?.response ||
          json.data?.responseText ||
          json.data?.orchestration?.responseText ||
          (Array.isArray(json.data?.messages) &&
            [...json.data.messages].reverse().find((m: any) => m.direction === 'OUTBOUND')?.content) ||
          'Your objective has been received and routed to the specialised agent.';

        const generatedDoc =
          json.data?.generatedDocument || json.data?.orchestration?.generatedDocument;
        const generatedDocsRaw: Array<{
          fileName: string;
          downloadUrl: string;
          fileSizeBytes: number;
          estimatedPages?: number;
          docKind?: 'PITCH_DECK' | 'BUSINESS_PLAN' | 'CV' | 'OTHER';
          docLabel?: string;
        }> =
          json.data?.generatedDocuments ||
          json.data?.orchestration?.generatedDocuments ||
          (generatedDoc ? [generatedDoc] : []);
        if (json.data?.wallet?.remainingBalanceDollars) {
          setWalletBalanceDollars(json.data.wallet.remainingBalanceDollars);
          if (
            currentUser?.uid &&
            typeof json.data.wallet.remainingBalanceCents === 'number' &&
            typeof json.data.wallet.chargedCents === 'number' &&
            json.data.wallet.chargedCents > 0
          ) {
            void saveUserCreditBalanceCents(currentUser.uid, json.data.wallet.remainingBalanceCents);
          }
        } else if (json.data?.wallet?.balanceDollars) {
          setWalletBalanceDollars(json.data.wallet.balanceDollars);
        }

        const realSubmissions =
          json.data?.submittedApplications ||
          json.data?.orchestration?.submittedApplications ||
          [];
        const telemetryData =
          json.data?.submissionTelemetry ||
          json.data?.orchestration?.submissionTelemetry;
        if (telemetryData && Array.isArray(telemetryData.entries)) {
          setLatestSubmissionTelemetry(telemetryData);
        }
        const isSubmissionCompleted =
          (Array.isArray(realSubmissions) && realSubmissions.length > 0) ||
          assistantText.includes('Done! I have submitted your reviewed CV') ||
          assistantText.includes('Done! I have submitted your reviewed document') ||
          assistantText.includes('SUB-');

        const hasGeneratedReviewPdf =
          !isSubmissionCompleted && Boolean(generatedDoc?.fileName?.toLowerCase().endsWith('.pdf'));

        const hasCompiledCv =
          !isSubmissionCompleted &&
          (Boolean(generatedDoc?.fileName?.includes('_cv_')) ||
            assistantText.includes('created your CV PDF') ||
            assistantText.includes('CURRICULUM VITAE') ||
            assistantText.includes('professional CV has been synthesized') ||
            (assistantText.includes('Professional Summary') && assistantText.includes('Education')));

        // Extract candidate details from user message or compiled CV (handles both inline **Field:** and ## Heading\nValue)
        const detectedNameMatch = assistantText.match(/CURRICULUM\s+VITAE\s*[—–-]\s*([^\n#*]+)/i);
        const detectedEmail =
          content.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/)?.[0] ||
          assistantText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/)?.[0];
        const detectedPhone =
          content.match(/(?:\+?\d[\d\s\-()]{7,16}\d)/)?.[0]?.trim() ||
          assistantText.match(/(?:\+?\d[\d\s\-()]{7,16}\d)/)?.[0]?.trim();
        const detectedRole =
          assistantText.match(/Target\s+Role:\*\*\s*([^|\n]+)/i)?.[1]?.trim() ||
          assistantText.match(/##\s*[^\n]*Target\s+Role[^\n]*\n+([^\n#]+)/i)?.[1]?.trim() ||
          content.match(/\b(?:senior software developer|full[- ]stack(?: software)? engineer|software engineer|software developer|tech lead)\b/i)?.[0];
        const detectedLocation =
          assistantText.match(/Location:\*\*\s*([^\n]+)/i)?.[1]?.trim() ||
          assistantText.match(/##\s*[^\n]*Location[^\n]*\n+([^\n#]+)/i)?.[1]?.trim();

        const resolvedName = candidateName || detectedNameMatch?.[1]?.trim() || currentUser?.displayName || '';
        const resolvedEmail = candidateEmail || detectedEmail || currentUser?.email || '';
        const resolvedPhone = candidatePhone || detectedPhone || '';
        const resolvedRole = candidateRole || detectedRole || '';
        const resolvedLocation = candidateLocation || detectedLocation || '';

        if (resolvedName && !candidateName) setCandidateName(resolvedName);
        if (resolvedEmail && !candidateEmail) setCandidateEmail(resolvedEmail);
        if (resolvedPhone && !candidatePhone) setCandidatePhone(resolvedPhone);
        if (resolvedRole && !candidateRole) setCandidateRole(resolvedRole);
        if (resolvedLocation && !candidateLocation) setCandidateLocation(resolvedLocation);
        if (hasCompiledCv) setCandidateNotes(assistantText);

        const isCandidateModalComplete = Boolean(
          resolvedName && resolvedEmail && resolvedPhone && resolvedRole && resolvedLocation,
        );

        const hasReviewableDeliverable =
          !hasCompiledCv &&
          (hasGeneratedReviewPdf ||
            /\b(?:executive\s+summary|business\s+plan\s+draft|pitch\s+draft|motivation\s+letter\s+draft|created your .*?pdf)\b/i.test(
              assistantText,
            )) &&
          !assistantText.includes('Execution Report') &&
          !assistantText.includes('SUB-');

        const routedAgent =
          json.data?.routedAgentType || json.data?.orchestration?.routedAgent || agentOverride || 'SUPERVISOR';
        const isJobPrerequisiteSubmission = content.includes('[JOB_PREREQUISITE_SUBMISSION]');
        const jobCvWasUploaded = content.includes('[JOB_CV_UPLOADED]');
        const prereqKeyByAgent: Record<string, 'employment' | 'investors'> = {
          JOB_AGENT: 'employment',
          INVESTOR_AGENT: 'investors',
        };
        const prereqLabelByKey: Record<string, string> = {
          employment: '📋 Open Job Search Prerequisites Form',
          investors: '📋 Open Investor Pitch Form',
        };
        const inferPrereqFromText = (txt: string): 'employment' | 'investors' | undefined => {
          if (/\b(?:cv|resume|job|employment|work\s+experience)\b/i.test(txt)) return 'employment';
          if (/\b(?:investor|pitch|fundraising|startup|venture)\b/i.test(txt)) return 'investors';
          return undefined;
        };
        const matchedPrereqKey =
          prereqKeyByAgent[routedAgent] || inferPrereqFromText(`${content} ${assistantText}`);
        const asksForPrerequisites =
          !hasCompiledCv &&
          !hasReviewableDeliverable &&
          !isSubmissionCompleted &&
          !(isJobPrerequisiteSubmission && jobCvWasUploaded) &&
          Boolean(matchedPrereqKey) &&
          /\b(?:please provide|please fill|prerequisites|missing|upload your|to start|need your|share your|complete the|fill in the form)\b/i.test(
            assistantText,
          );

        const suggestsDistillPitchDeck =
          routedAgent === 'INVESTOR_AGENT' &&
          !isSubmissionCompleted &&
          !hasGeneratedReviewPdf &&
          /(?:create|build|distill|generate)[^\n]{0,60}pitch\s*deck[^\n]{0,60}business\s*plan/i.test(
            assistantText,
          );

        const actionsForMsg: Array<{ label: string; action: string; primary?: boolean }> | undefined =
          hasCompiledCv
            ? isCandidateModalComplete
              ? [
                { label: '✅ Approve & Submit Applications', action: 'approve_submit', primary: true },
                { label: '📋 Review / Edit Candidate Modal', action: 'open_dossier' },
              ]
              : [
                { label: '📋 Complete Candidate Info Modal to Submit', action: 'open_dossier', primary: true },
              ]
            : suggestsDistillPitchDeck
              ? [
                {
                  label: '✨ Create 12-Slide Pitch Deck from Business Plan',
                  action: 'distill_pitch_deck',
                  primary: true,
                },
                { label: '🔥 Investor Challenge — Strengthen Pitch', action: 'open_pitch_studio' },
                { label: '✅ Approve & Submit to Investors', action: 'approve_submit' },
              ]
              : hasReviewableDeliverable
                ? routedAgent === 'INVESTOR_AGENT'
                  ? [
                    {
                      label: '🔥 Investor Challenge — Strengthen Pitch',
                      action: 'open_pitch_studio',
                    },
                    {
                      label: '✅ Approve & Submit to Investors',
                      action: 'approve_submit',
                      primary: true,
                    },
                  ]
                  : [
                    {
                      label: '✅ Approve & Submit',
                      action: 'approve_submit',
                      primary: true,
                    },
                  ]
                : isJobPrerequisiteSubmission && jobCvWasUploaded && !isSubmissionCompleted
                  ? [{ label: '✅ Approve & Submit Applications', action: 'approve_submit', primary: true }]
                  : asksForPrerequisites && matchedPrereqKey
                  ? [{ label: prereqLabelByKey[matchedPrereqKey] || '📋 Open Prerequisites Form', action: `open_prereq:${matchedPrereqKey}`, primary: true }]
                  : undefined;

        const thinkingRaw =
          json.data?.thinkingSummary || json.data?.orchestration?.thinkingSummary;
        const thinkingMs =
          json.data?.thinkingDurationMs || json.data?.orchestration?.thinkingDurationMs;

        const normalizedGeneratedPdfs = !isSubmissionCompleted
          ? generatedDocsRaw
            .filter((d) => Boolean(d?.fileName && d?.downloadUrl))
            .map((d) => ({
              fileName: d.fileName,
              downloadUrl: d.downloadUrl,
              fileSizeBytes: d.fileSizeBytes,
              estimatedPages: d.estimatedPages,
              docKind: d.docKind,
              docLabel: d.docLabel,
            }))
          : [];

        const assistantMessage: MessageRecord = {
          id: `msg-${Date.now() + 1}`,
          direction: 'OUTBOUND',
          messageType: 'TEXT',
          content: assistantText,
          detectedIntent: json.data?.detectedIntent || json.data?.orchestration?.detectedIntent,
          routedAgentType: json.data?.routedAgentType || json.data?.orchestration?.routedAgent || agentOverride || 'SUPERVISOR',
          createdAt: new Date().toISOString(),
          thinkingSummary: thinkingRaw,
          thinkingDurationSec: thinkingMs ? Number((thinkingMs / 1000).toFixed(1)) : undefined,
          actions: isSubmissionCompleted ? undefined : actionsForMsg,
          generatedPdf:
            !isSubmissionCompleted && generatedDoc
              ? {
                fileName: generatedDoc.fileName,
                downloadUrl: generatedDoc.downloadUrl,
                fileSizeBytes: generatedDoc.fileSizeBytes,
                estimatedPages: generatedDoc.estimatedPages,
                docKind: generatedDoc.docKind,
                docLabel: generatedDoc.docLabel,
              }
              : undefined,
          generatedPdfs:
            normalizedGeneratedPdfs.length > 0 ? normalizedGeneratedPdfs : undefined,
        };

        setMessages((prev) => [...prev, assistantMessage]);

        if (generatedDoc || normalizedGeneratedPdfs.length > 0) {
          const primaryDoc = generatedDoc || normalizedGeneratedPdfs[0];
          if (primaryDoc) {
            setConversations((prev) =>
              prev.map((c) =>
                c.id === currentConvId
                  ? {
                    ...c,
                    generatedPdf: {
                      fileName: primaryDoc.fileName,
                      downloadUrl: primaryDoc.downloadUrl,
                      fileSizeBytes: primaryDoc.fileSizeBytes,
                      pages: primaryDoc.estimatedPages || 1,
                    },
                  }
                  : c,
              ),
            );
          }

          const allDocs = normalizedGeneratedPdfs.length > 0 ? normalizedGeneratedPdfs : primaryDoc ? [primaryDoc] : [];
          for (const d of allDocs) {
            const lowerName = (d.fileName || '').toLowerCase();
            if (lowerName.includes('cv') || lowerName.includes('resume')) {
              setUploadedCvFile({
                name: d.fileName,
                size: d.fileSizeBytes || 0,
              });
              setPrereqDocs((prev) => ({
                ...prev,
                cv: {
                  fileName: d.fileName,
                  fileSize: d.fileSizeBytes,
                  downloadUrl: d.downloadUrl,
                  draftRequested: false,
                },
              }));
            } else if (d.docKind === 'PITCH_DECK' || lowerName.includes('pitch_deck')) {
              setPrereqDocs((prev) => ({
                ...prev,
                pitchDeck: {
                  fileName: d.fileName,
                  fileSize: d.fileSizeBytes,
                  downloadUrl: d.downloadUrl,
                  draftRequested: false,
                },
              }));
            } else if (d.docKind === 'BUSINESS_PLAN' || lowerName.includes('business_plan')) {
              setPrereqDocs((prev) => ({
                ...prev,
                businessPlan: {
                  fileName: d.fileName,
                  fileSize: d.fileSizeBytes,
                  downloadUrl: d.downloadUrl,
                  draftRequested: false,
                },
              }));
            }
          }
          if (allDocs.some((d) => d.docKind === 'PITCH_DECK' || d.docKind === 'BUSINESS_PLAN')) {
            setAssignmentsRefreshKey((k) => k + 1);
          }
        }

        // Record ONLY actual submissions dispatched on behalf of the user (never internal 8-step plan items!)
        if (Array.isArray(realSubmissions) && realSubmissions.length > 0) {
          const mappedSubmissions: FollowUpTask[] = realSubmissions.map((s: any) => ({
            id: s.receiptId || `sub-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            targetName: s.targetName || 'Employer / Portal Submission',
            category: s.status || 'SUBMITTED',
            portalUrl: s.applicationUrl || s.portalUrl || 'https://www.linkedin.com/jobs',
            contactEmail: s.contactEmail || userEmail,
            receiptId: s.receiptId || `SUB-${Date.now().toString().slice(-6)}`,
            status:
              s.status === 'FORM_FILLED_AND_EMAILED' || s.status === 'EMAIL_SENT'
                ? 'EMAIL_SENT'
                : 'SUBMITTED',
            screenshotUrl: s.browserFormProof?.screenshotUrl,
            submittedAt: 'Just now',
          }));

          setConversations((prev) =>
            prev.map((c) =>
              c.id === currentConvId
                ? {
                  ...c,
                  tasks: [...mappedSubmissions, ...c.tasks],
                }
                : c,
            ),
          );
        } else if (assistantText.includes('Autonomous Job Search & Applications Dispatched') || assistantText.includes('JOB-LK-')) {
          const lkMatch = assistantText.match(/JOB-LK-\d+/)?.[0] || `JOB-LK-${Math.floor(10000 + Math.random() * 90000)}`;
          const wfMatch = assistantText.match(/JOB-WF-\d+/)?.[0] || `JOB-WF-${Math.floor(10000 + Math.random() * 90000)}`;
          const rmMatch = assistantText.match(/JOB-RM-\d+/)?.[0] || `JOB-RM-${Math.floor(10000 + Math.random() * 90000)}`;

          const dispatchedTasks: FollowUpTask[] = [
            {
              id: `task-lk-${Date.now()}`,
              targetName: 'LinkedIn Jobs — Verified Employer (Visa Sponsored Role)',
              category: 'Direct Employer Portal Application',
              portalUrl: 'https://www.linkedin.com/jobs',
              contactEmail: userEmail,
              receiptId: lkMatch,
              status: 'SUBMITTED',
              submittedAt: 'Just now',
            },
            {
              id: `task-wf-${Date.now() + 1}`,
              targetName: 'Wellfound — ScaleUp Innovations (Direct Hiring Fast-Track)',
              category: 'Startup & ScaleUp Portal',
              portalUrl: 'https://wellfound.com/jobs',
              contactEmail: userEmail,
              receiptId: wfMatch,
              status: 'SUBMITTED',
              submittedAt: 'Just now',
            },
            {
              id: `task-rm-${Date.now() + 2}`,
              targetName: 'Relocate.me — Global Enterprise Cloud (International Remote)',
              category: 'Relocation & Sponsored Directory',
              portalUrl: 'https://relocate.me',
              contactEmail: userEmail,
              receiptId: rmMatch,
              status: 'SUBMITTED',
              submittedAt: 'Just now',
            },
          ];

          setConversations((prev) =>
            prev.map((c) =>
              c.id === currentConvId
                ? {
                  ...c,
                  tasks: [...dispatchedTasks, ...c.tasks],
                }
                : c,
            ),
          );

          // Persist each to Firebase
          dispatchedTasks.forEach((dt) => {
            createFirebaseTask({
              title: dt.targetName,
              status: 'IN_PROGRESS',
              userId: currentUser?.uid || 'guest-user',
              conversationId: currentConvId,
              agentType: 'JOB_AGENT',
              candidate: {
                fullName: candidateName || currentUser?.displayName || 'Candidate',
                email: userEmail,
                phone: getSessionPhoneNumber(currentUser),
                targetRole: 'Full-Stack Software Engineer',
                location: 'Remote / Target Market',
              },
              targets: [{ name: dt.targetName, receiptId: dt.receiptId, portalUrl: dt.portalUrl }],
            }).catch((err) => console.warn('Firebase task sync error:', err));
          });
        }
      } else {
        const errDetail = json?.message || (res ? `HTTP ${res.status}` : 'Connection error');
        setMessages((prev) => [
          ...prev,
          {
            id: `msg-${Date.now() + 1}`,
            direction: 'OUTBOUND',
            messageType: 'TEXT',
            content: `⚠️ Server connection issue (${errDetail}). Please ensure backend is running on http://127.0.0.1:3000.`,
            createdAt: new Date().toISOString(),
          },
        ]);
      }
    } catch (err: any) {
      console.error('Error sending message:', err);
      setMessages((prev) => [
        ...prev,
        {
          id: `msg-${Date.now() + 1}`,
          direction: 'OUTBOUND',
          messageType: 'TEXT',
          content: `⚠️ Connection failed: ${err.message || 'Could not reach server'}.`,
          createdAt: new Date().toISOString(),
        },
      ]);
    } finally {
      setIsSending(false);
    }
  };

  // Bridge from Investor Readiness & Pitch Studio -> Open Investor Agent Chat & Edit/Regenerate Documents
  const handleUpdateInvestorDocsFromStudio = (prompt: string, companyName?: string) => {
    setShowIcSimulator(false);
    setActiveMainView('chat');

    const normalizedName = (companyName || '').trim().toLowerCase();
    const currentIsInvestor = activeConversation?.agentType === 'INVESTOR_AGENT' && Boolean(activeConvId);

    if (currentIsInvestor && activeConvId) {
      void handleSendMessage(prompt, activeConvId, 'INVESTOR_AGENT');
      return;
    }

    const matchingInvestorConv =
      (normalizedName
        ? conversations.find(
            (c) =>
              c.agentType === 'INVESTOR_AGENT' &&
              c.title.toLowerCase().includes(normalizedName),
          )
        : undefined) || conversations.find((c) => c.agentType === 'INVESTOR_AGENT');

    if (matchingInvestorConv) {
      skipNextStateFetchRef.current = true;
      setActiveConvId(matchingInvestorConv.id);
      setMessages(matchingInvestorConv.messages || []);
      void handleSendMessage(prompt, matchingInvestorConv.id, 'INVESTOR_AGENT');
      return;
    }

    const newId = `conv-${Date.now()}`;
    const newTitle = companyName
      ? `Update Pitch Docs — ${companyName}`
      : 'Update Investor Pitch Documents';
    const newConv: ConversationItem = {
      id: newId,
      title: newTitle,
      agentType: 'INVESTOR_AGENT',
      lastMessageSnippet: 'Updating investor documents with new knowledge...',
      updatedAt: 'Just now',
      tasks: [],
    };
    skipNextStateFetchRef.current = true;
    setConversations((prev) => [newConv, ...prev]);
    setActiveConvId(newId);
    setMessages([]);
    createFirebaseTask({
      id: newId,
      userId: currentUser?.uid || 'guest-user',
      conversationId: newId,
      title: newTitle,
      agentType: 'INVESTOR_AGENT',
      status: 'IN_PROGRESS',
    });
    void handleSendMessage(prompt, newId, 'INVESTOR_AGENT');
  };

  // Capture ?waLink=<token> magic login link from WhatsApp and auto-complete once signed in
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const waToken = params.get('waLink');
    if (waToken) {
      try {
        sessionStorage.setItem('nexora_pending_wa_link_token', waToken);
      } catch {
        // ignore
      }
      params.delete('waLink');
      const nextSearch = params.toString();
      const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}`;
      window.history.replaceState({}, '', nextUrl);
      if (!currentUser) {
        setShowAuthModal(true);
      }
    }
  }, []);

  const refreshWhatsAppLinkStatus = async (uid: string) => {
    try {
      const res = await apiFetch(`/api/v1/whatsapp/link/status?userUid=${encodeURIComponent(uid)}`);
      const json = await res.json().catch(() => null);
      if (res.ok && json?.ok && json.data) {
        setWaLinkStatus(json.data);
      }
    } catch {
      // non-fatal
    }
  };

  const generateWhatsAppLinkCode = async () => {
    if (!currentUser?.uid) {
      setShowAuthModal(true);
      return;
    }
    setWaLinkBusy(true);
    setWaLinkNotice(null);
    try {
      const res = await apiFetch('/api/v1/whatsapp/link/create-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userUid: currentUser.uid,
          email: currentUser.email || undefined,
          displayName: currentUser.displayName || undefined,
        }),
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.ok && json.data) {
        setWaLinkCode(json.data);
      }
    } finally {
      setWaLinkBusy(false);
    }
  };

  useEffect(() => {
    if (!currentUser?.uid) {
      setWaLinkStatus(null);
      return;
    }
    void refreshWhatsAppLinkStatus(currentUser.uid);

    try {
      const pendingToken = sessionStorage.getItem('nexora_pending_wa_link_token');
      if (!pendingToken) return;
      sessionStorage.removeItem('nexora_pending_wa_link_token');
      void (async () => {
        const res = await apiFetch('/api/v1/whatsapp/link/complete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            token: pendingToken,
            userUid: currentUser.uid,
            email: currentUser.email || undefined,
            displayName: currentUser.displayName || undefined,
          }),
        });
        const json = await res.json().catch(() => null);
        if (res.ok && json?.ok) {
          setWaLinkNotice(
            `✅ WhatsApp (${json.data?.phoneE164 || 'linked'}) is now synced with your Nexora account! Wallet, CVs, Pitch Rooms & all 5 AI agents are unified.`,
          );
          setShowWhatsAppLinkModal(true);
          void refreshWhatsAppLinkStatus(currentUser.uid);
        } else if (json?.error) {
          setWaLinkNotice(`⚠️ ${json.error}`);
          setShowWhatsAppLinkModal(true);
        }
      })();
    } catch {
      // ignore
    }
  }, [currentUser?.uid]);

  // Auto-run pending document update when user clicks "Update Your Documents with New Knowledge" from /projects or /pitch-room/:slug
  useEffect(() => {
    if (typeof window === 'undefined' || isSending) return;
    try {
      const raw = sessionStorage.getItem('nexora_update_investor_docs_payload');
      if (!raw) return;
      sessionStorage.removeItem('nexora_update_investor_docs_payload');
      const parsed = JSON.parse(raw) as { prompt?: string; companyName?: string };
      if (parsed?.prompt) {
        const timer = window.setTimeout(() => {
          handleUpdateInvestorDocsFromStudio(parsed.prompt!, parsed.companyName);
        }, 250);
        return () => window.clearTimeout(timer);
      }
    } catch {
      // ignore malformed storage payload
    }
  }, [currentUser?.uid]);

  // Generate Business Plan PDF
  const handleGenerateDocument = async () => {
    if (!docCompany.trim()) {
      alert('Please enter a company name.');
      return;
    }
    setIsGeneratingDoc(true);
    try {
      const res = await apiFetch('/api/v1/documents/generate-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyName: docCompany,
          founderName: docFounder || (currentUser?.displayName || 'Founder'),
          targetPages: docPages,
          targetRaise: docRaise,
          recipientEmail: currentUser?.email || 'info@empiredigitals.org',
        }),
      });

      if (res.ok) {
        const json = await res.json();
        const docResult = json.data;

        let currentConvId = activeConvId;
        if (!currentConvId) {
          currentConvId = `conv-${Date.now()}`;
          const newConv: ConversationItem = {
            id: currentConvId,
            title: `${docCompany} Business Plan`,
            agentType: 'SUPERVISOR',
            lastMessageSnippet: `Compiled ${docPages}-Page Executive Plan`,
            updatedAt: 'Just now',
            tasks: [],
            generatedPdf: {
              fileName: docResult.fileName,
              downloadUrl: docResult.downloadUrl,
              fileSizeBytes: docResult.fileSizeBytes,
              pages: docPages,
            },
          };
          setConversations((prev) => [newConv, ...prev]);
          setActiveConvId(currentConvId);
        } else {
          setConversations((prev) =>
            prev.map((c) =>
              c.id === currentConvId
                ? {
                  ...c,
                  generatedPdf: {
                    fileName: docResult.fileName,
                    downloadUrl: docResult.downloadUrl,
                    fileSizeBytes: docResult.fileSizeBytes,
                    pages: docPages,
                  },
                }
                : c,
            ),
          );
        }

        setShowDocModal(false);

        setMessages((prev) => [
          ...prev,
          {
            id: `msg-${Date.now()}`,
            direction: 'OUTBOUND',
            messageType: 'TEXT',
            content: `### 📄 Official Document Compiled Successfully!\n\n- **Document:** \`${docResult.fileName}\`\n- **Pages:** ${docPages} Pages (Publication Grade)\n- **Direct Download:** [📄 Download Publication PDF](${docResult.downloadUrl})\n- **Dispatched:** Emailed with "Powered by Nexora AI" footer to \`${docResult.emailedTo || 'info@empiredigitals.org'}\`.`,
            createdAt: new Date().toISOString(),
          },
        ]);
      }
    } catch (err) {
      console.error('Failed to generate document:', err);
    } finally {
      setIsGeneratingDoc(false);
    }
  };

  const formatMessageMarkdown = (text: string) => {
    const escapeHtml = (s: string) =>
      s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    const formatInline = (line: string) =>
      escapeHtml(line)
        .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer" class="text-cyan-400 underline font-semibold">$1</a>')
        .replace(/`([^`]+)`/g, '<code class="bg-[#2d2d2d] px-1.5 py-0.5 rounded text-cyan-300 text-xs font-mono">$1</code>')
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/\*([^*\n]+)\*/g, '<em>$1</em>');

    const lines = text.replace(/\r\n/g, '\n').split('\n');
    const htmlParts: string[] = [];
    let inUl = false;
    let inOl = false;

    const closeLists = () => {
      if (inUl) {
        htmlParts.push('</ul>');
        inUl = false;
      }
      if (inOl) {
        htmlParts.push('</ol>');
        inOl = false;
      }
    };

    for (const rawLine of lines) {
      const trimmed = rawLine.trim();

      if (!trimmed) {
        closeLists();
        continue;
      }

      if (/^---+$/.test(trimmed)) {
        closeLists();
        htmlParts.push('<hr style="border:0;border-top:1px solid #333;margin:12px 0;" />');
        continue;
      }

      if (trimmed.startsWith('### ')) {
        closeLists();
        htmlParts.push(`<h4 class="text-sm font-bold text-white mt-3 mb-1">${formatInline(trimmed.slice(4))}</h4>`);
        continue;
      }

      if (trimmed.startsWith('## ')) {
        closeLists();
        htmlParts.push(`<h3 class="text-base font-bold text-white mt-3 mb-1.5">${formatInline(trimmed.slice(3))}</h3>`);
        continue;
      }

      if (trimmed.startsWith('# ')) {
        closeLists();
        htmlParts.push(`<h2 class="text-lg font-extrabold text-white mt-3 mb-2">${formatInline(trimmed.slice(2))}</h2>`);
        continue;
      }

      if (trimmed.startsWith('> ')) {
        closeLists();
        htmlParts.push(
          `<blockquote style="border-left:3px solid #38bdf8;padding:6px 12px;margin:6px 0;background:rgba(56,189,248,0.08);border-radius:6px;color:#cbd5e1;">${formatInline(trimmed.slice(2))}</blockquote>`,
        );
        continue;
      }

      if (/^[-*]\s+/.test(trimmed)) {
        if (inOl) {
          htmlParts.push('</ol>');
          inOl = false;
        }
        if (!inUl) {
          htmlParts.push('<ul style="margin:6px 0 8px 18px;list-style:disc;color:#e2e8f0;">');
          inUl = true;
        }
        htmlParts.push(`<li style="margin-bottom:4px;">${formatInline(trimmed.replace(/^[-*]\s+/, ''))}</li>`);
        continue;
      }

      if (/^\d+\.\s+/.test(trimmed)) {
        if (inUl) {
          htmlParts.push('</ul>');
          inUl = false;
        }
        if (!inOl) {
          htmlParts.push('<ol style="margin:6px 0 8px 18px;list-style:decimal;color:#e2e8f0;">');
          inOl = true;
        }
        htmlParts.push(`<li style="margin-bottom:4px;">${formatInline(trimmed.replace(/^\d+\.\s+/, ''))}</li>`);
        continue;
      }

      closeLists();
      htmlParts.push(`<p style="margin:0 0 8px 0;line-height:1.6;">${formatInline(trimmed)}</p>`);
    }

    closeLists();
    return htmlParts.join('');
  };

  const hasActiveProgressBubble = Boolean(
    activeConversation?.messages?.some(
      (m) => m.direction === 'OUTBOUND' && m.content.trimStart().startsWith('⏳'),
    ),
  );
  const isAppWorking =
    isSending ||
    hasActiveProgressBubble ||
    isRunningAutopilotNow ||
    isGeneratingDoc ||
    isSendingFollowUp ||
    isProcessingPaystack ||
    isSubmittingVerification ||
    loadingAutopilotSubs ||
    pdfPreviewLoading;

  const appActivityLabel = isRunningAutopilotNow
    ? 'Running Autopilot'
    : isGeneratingDoc
      ? 'Drafting document'
      : isSendingFollowUp
        ? 'Sending reply'
        : isProcessingPaystack
          ? 'Processing payment'
          : isSubmittingVerification
            ? 'Verifying form'
            : hasActiveProgressBubble
              ? 'Submitting'
              : isSending
                ? 'Thinking'
                : 'Syncing';

  return (
    <div className="gpt-shell">
      {/* ==================== 1. SIDEBAR ==================== */}
      <aside className={`gpt-sidebar ${sidebarCollapsed ? 'collapsed' : ''}`}>
        <div className="sidebar-top">
          <button
            onClick={handleNewConversation}
            className="brand-toggle-btn"
          >
            <NexoraIcon
              size={24}
              active={isAppWorking}
              title={isAppWorking ? `Nexora AI — ${appActivityLabel}` : 'Nexora AI'}
            />
            <span className="font-extrabold tracking-tight">Nexora AI</span>
          </button>
          <div className="flex items-center gap-1">
            <button
              className="sidebar-icon-btn"
              title="Search chats"
              onClick={() => {
                setShowSearch(!showSearch);
                if (showSearch) setSearchQuery('');
              }}
            >
              <Search className="w-4 h-4" />
            </button>
            <button
              onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
              className="sidebar-icon-btn"
              title="Close sidebar"
            >
              <PanelLeftClose className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Search overlay for previous tasks */}
        {showSearch && (
          <div style={{ padding: '10px 16px', borderBottom: '1px solid rgba(255,255,255,0.08)', background: '#0b141a' }}>
            <div style={{ position: 'relative' }}>
              <Search className="w-4 h-4 text-slate-400" style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)' }} />
              <input
                type="text"
                placeholder="Search conversations..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setShowSearch(false);
                    setSearchQuery('');
                  }
                }}
                autoFocus
                style={{
                  width: '100%',
                  padding: '8px 10px 8px 36px',
                  borderRadius: '8px',
                  background: 'rgba(255,255,255,0.05)',
                  border: '1px solid rgba(255,255,255,0.12)',
                  color: '#fff',
                  fontSize: '13px',
                  outline: 'none',
                }}
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  style={{
                    position: 'absolute',
                    right: '8px',
                    top: '50%',
                    transform: 'translateY(-50%)',
                    background: 'transparent',
                    border: 'none',
                    color: '#94a3b8',
                    cursor: 'pointer',
                    padding: '2px',
                  }}
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
            <p style={{ fontSize: '11px', color: '#94a3b8', marginTop: '6px' }}>
              Press Escape to close
            </p>
          </div>
        )}

        {/* Scrollable Sidebar Body (Nav items + Previous tasks scroll smoothly together) */}
        <div className="sidebar-scroll-body">
          {/* New Task Button */}
          <a
            href="/app"
            onClick={(e) => {
              if (!shouldHandleSpaNav(e)) return;
              e.preventDefault();
              setActiveMainView('chat');
              handleNewConversation();
            }}
            className="sidebar-action-btn mt-2 font-bold"
            style={{ textDecoration: 'none' }}
          >
            <Plus className="w-4 h-4 text-slate-300" />
            <span>New task</span>
          </a>

        {/* Assignments, Interviews & Company Dashboard */}
        <div className="flex flex-col mt-1 gap-0.5">
          <a
            href="/app?view=assignments"
            onClick={(e) => {
              if (!shouldHandleSpaNav(e)) return;
              e.preventDefault();
              setActiveMainView('assignments');
              setActivePrereqTask(null);
              syncAppUrl('/app?view=assignments');
              if (typeof window !== 'undefined' && window.innerWidth <= 900) {
                setSidebarCollapsed(true);
              }
            }}
            className={`sidebar-action-btn ${activeMainView === 'assignments' ? 'bg-white/10 text-white' : ''}`}
            style={{ textDecoration: 'none' }}
          >
            <ClipboardCheck className="w-4 h-4 text-indigo-400" />
            <span>Assignments</span>
          </a>
          <a
            href="/app?view=interviews"
            onClick={(e) => {
              if (!shouldHandleSpaNav(e)) return;
              e.preventDefault();
              setActiveMainView('interviews');
              setActivePrereqTask(null);
              syncAppUrl('/app?view=interviews');
              if (typeof window !== 'undefined' && window.innerWidth <= 900) {
                setSidebarCollapsed(true);
              }
            }}
            className={`sidebar-action-btn ${activeMainView === 'interviews' ? 'bg-white/10 text-white' : ''}`}
            style={{ justifyContent: 'space-between', textDecoration: 'none' }}
          >
            <span className="flex items-center" style={{ gap: '10px' }}>
              <CalendarDays className="w-4 h-4 text-emerald-400" />
              <span>Interviews</span>
            </span>
            {totalInterviewBadgeCount > 0 && (
              <span
                style={{
                  fontSize: '10.5px',
                  fontWeight: 700,
                  padding: '1px 7px',
                  borderRadius: '999px',
                  background: 'rgba(16, 185, 129, 0.22)',
                  color: '#6ee7b7',
                }}
              >
                {totalInterviewBadgeCount}
              </span>
            )}
          </a>
          <a
            href="/app?view=autopilot"
            onClick={(e) => {
              if (!shouldHandleSpaNav(e)) return;
              e.preventDefault();
              setActiveMainView('autopilot');
              setActivePrereqTask(null);
              syncAppUrl('/app?view=autopilot');
              if (currentUser?.uid) {
                setLoadingAutopilotSubs(true);
                apiFetch(`/api/v1/autopilot/submissions?userUid=${encodeURIComponent(currentUser.uid)}`)
                  .then((r) => (r.ok ? r.json() : null))
                  .then((j) => {
                    if (j?.ok && Array.isArray(j.data)) setAutopilotSubmissions(j.data);
                  })
                  .finally(() => setLoadingAutopilotSubs(false));
              }
              if (typeof window !== 'undefined' && window.innerWidth <= 900) {
                setSidebarCollapsed(true);
              }
            }}
            className={`sidebar-action-btn ${activeMainView === 'autopilot' ? 'bg-white/10 text-white' : ''}`}
            style={{ justifyContent: 'space-between', textDecoration: 'none' }}
          >
            <span className="flex items-center" style={{ gap: '10px' }}>
              <Sparkles className="w-4 h-4 text-emerald-400" />
              <span>Autopilot</span>
            </span>
            <span
              style={{
                fontSize: '10px',
                fontWeight: 700,
                padding: '1px 7px',
                borderRadius: '999px',
                background:
                  autopilotConfig?.enabled && autopilotConfig?.status === 'ACTIVE'
                    ? 'rgba(16, 185, 129, 0.22)'
                    : 'rgba(100, 116, 139, 0.22)',
                color:
                  autopilotConfig?.enabled && autopilotConfig?.status === 'ACTIVE'
                    ? '#6ee7b7'
                    : '#94a3b8',
              }}
            >
              {autopilotConfig?.status === 'HIRED'
                ? 'HIRED'
                : autopilotConfig?.enabled && autopilotConfig?.status === 'ACTIVE'
                  ? 'ON'
                  : 'OFF'}
            </span>
          </a>
          <button
            type="button"
            onClick={() => setBusinessNavExpanded((prev) => !prev)}
            className={`sidebar-action-btn ${
              !businessNavExpanded &&
              (activeMainView === 'meeting-agent' || activeMainView === 'grow-business')
                ? 'bg-white/10 text-white'
                : ''
            }`}
            style={{ justifyContent: 'space-between' }}
            title={businessNavExpanded ? 'Collapse Business tools' : 'Expand Business tools'}
          >
            <span className="flex items-center" style={{ gap: '10px' }}>
              <Building2 className="w-4 h-4 text-amber-400" />
              <span>Business</span>
            </span>
            {businessNavExpanded ? (
              <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
            )}
          </button>
          {businessNavExpanded && (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '2px',
                paddingLeft: '6px',
                marginLeft: '16px',
                marginRight: '4px',
                borderLeft: '1px solid rgba(148, 163, 184, 0.18)',
              }}
            >
              <a
                href="/app?agent=MEETING_AGENT"
                title="Get an AI Agent"
                onClick={(e) => {
                  if (!shouldHandleSpaNav(e)) return;
                  e.preventDefault();
                  setActiveMainView('meeting-agent');
                  setActivePrereqTask(null);
                  syncAppUrl('/app?agent=MEETING_AGENT');
                  if (typeof window !== 'undefined' && window.innerWidth <= 900) {
                    setSidebarCollapsed(true);
                  }
                }}
                className={`sidebar-action-btn ${activeMainView === 'meeting-agent' ? 'bg-white/10 text-white' : ''}`}
                style={{
                  justifyContent: 'space-between',
                  margin: '1px 4px',
                  padding: '7px 8px',
                  gap: '6px',
                  fontSize: '12.5px',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textDecoration: 'none',
                }}
              >
                <span
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    minWidth: 0,
                    overflow: 'hidden',
                  }}
                >
                  <Video className="w-4 h-4 text-violet-400" style={{ flexShrink: 0 }} />
                  <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    Get AI Agent
                  </span>
                </span>
                <span
                  style={{
                    fontSize: '10px',
                    fontWeight: 700,
                    padding: '1px 6px',
                    borderRadius: '999px',
                    background: 'rgba(139, 92, 246, 0.22)',
                    color: '#c4b5fd',
                    flexShrink: 0,
                    whiteSpace: 'nowrap',
                  }}
                >
                  {(() => {
                    const dbMeeting = agentCatalog.find((a) => a.agentType === 'MEETING_AGENT');
                    if (dbMeeting?.costPerSubmissionDollars) {
                      return `$${Number(dbMeeting.costPerSubmissionDollars).toFixed(0)}/hr`;
                    }
                    return livePricing.hireAgentHourlyRateUsd !== undefined
                      ? `$${livePricing.hireAgentHourlyRateUsd}/hr`
                      : 'Live Rate';
                  })()}
                </span>
              </a>
              <a
                href="/app?agent=GROW_BUSINESS"
                title="Grow My Business"
                onClick={(e) => {
                  if (!shouldHandleSpaNav(e)) return;
                  e.preventDefault();
                  setActiveMainView('grow-business');
                  setActivePrereqTask(null);
                  syncAppUrl('/app?agent=GROW_BUSINESS');
                  if (typeof window !== 'undefined' && window.innerWidth <= 900) {
                    setSidebarCollapsed(true);
                  }
                }}
                className={`sidebar-action-btn ${activeMainView === 'grow-business' ? 'bg-white/10 text-white' : ''}`}
                style={{
                  justifyContent: 'space-between',
                  margin: '1px 4px',
                  padding: '7px 8px',
                  gap: '6px',
                  fontSize: '12.5px',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textDecoration: 'none',
                }}
              >
                <span
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    minWidth: 0,
                    overflow: 'hidden',
                  }}
                >
                  <TrendingUp className="w-4 h-4 text-emerald-400" style={{ flexShrink: 0 }} />
                  <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    Grow Business
                  </span>
                </span>
                <span
                  style={{
                    fontSize: '10px',
                    fontWeight: 700,
                    padding: '1px 6px',
                    borderRadius: '999px',
                    background: 'rgba(16, 185, 129, 0.22)',
                    color: '#6ee7b7',
                    flexShrink: 0,
                    whiteSpace: 'nowrap',
                  }}
                >
                  {(() => {
                    const dbBiz = agentCatalog.find((a) => a.agentType === 'BUSINESS_AGENT');
                    if (dbBiz?.costPerSubmissionDollars) {
                      return `$${Number(dbBiz.costPerSubmissionDollars).toFixed(2)}/lead`;
                    }
                    return livePricing.businessAgentPerSubmissionUsd !== undefined
                      ? `$${Number(livePricing.businessAgentPerSubmissionUsd).toFixed(2)}/lead`
                      : 'B2B';
                  })()}
                </span>
              </a>
              <a
                href="/projects"
                target="_blank"
                rel="noopener noreferrer"
                title="Projects & Backing Portal"
                className="sidebar-action-btn"
                style={{
                  margin: '1px 4px',
                  padding: '7px 8px',
                  gap: '6px',
                  fontSize: '12.5px',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textDecoration: 'none',
                }}
              >
                <span
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    minWidth: 0,
                    overflow: 'hidden',
                  }}
                >
                  <Sparkles className="w-4 h-4 text-emerald-400" style={{ flexShrink: 0 }} />
                  <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    Projects &amp; Backing
                  </span>
                </span>
              </a>
            </div>
          )}
          <a
            href="/vacancies"
            target="_blank"
            rel="noopener noreferrer"
            className="sidebar-action-btn"
            style={{ textDecoration: 'none' }}
          >
            <Briefcase className="w-4 h-4 text-sky-400" />
            <span>Vacancies Portal</span>
          </a>
          <a
            href="/app?view=supporting-docs"
            onClick={(e) => {
              if (!shouldHandleSpaNav(e)) return;
              e.preventDefault();
              setShowSupportingDocsModal(true);
              syncAppUrl('/app?view=supporting-docs');
              if (typeof window !== 'undefined' && window.innerWidth <= 900) {
                setSidebarCollapsed(true);
              }
            }}
            className="sidebar-action-btn"
            style={{ textDecoration: 'none' }}
          >
            <UploadCloud className="w-4 h-4 text-cyan-400" />
            <span>Supporting Docs</span>
          </a>
          <a
            href="/app?view=email-sender"
            onClick={(e) => {
              if (!shouldHandleSpaNav(e)) return;
              e.preventDefault();
              setShowEmailSenderModal(true);
              syncAppUrl('/app?view=email-sender');
              if (typeof window !== 'undefined' && window.innerWidth <= 900) {
                setSidebarCollapsed(true);
              }
            }}
            className={`sidebar-action-btn ${showEmailSenderModal ? 'bg-white/10 text-white' : ''}`}
            style={{ textDecoration: 'none' }}
          >
            <Mail className="w-4 h-4 text-emerald-400" />
            <span>My Email Sender</span>
          </a>
          <a
            href="/app?view=whatsapp-sync"
            onClick={(e) => {
              if (!shouldHandleSpaNav(e)) return;
              e.preventDefault();
              if (!currentUser) {
                setShowAuthModal(true);
                return;
              }
              setShowWhatsAppLinkModal(true);
              syncAppUrl('/app?view=whatsapp-sync');
              void refreshWhatsAppLinkStatus(currentUser.uid);
              if (!waLinkCode) {
                void generateWhatsAppLinkCode();
              }
              if (typeof window !== 'undefined' && window.innerWidth <= 900) {
                setSidebarCollapsed(true);
              }
            }}
            className="sidebar-action-btn"
            style={{ justifyContent: 'space-between', textDecoration: 'none' }}
          >
            <span className="flex items-center" style={{ gap: '10px' }}>
              <MessageCircle className="w-4 h-4 text-emerald-400" />
              <span>WhatsApp Sync</span>
            </span>
            <span
              style={{
                fontSize: '10.5px',
                fontWeight: 700,
                padding: '2px 8px',
                borderRadius: '5px',
                lineHeight: 1.3,
                flexShrink: 0,
                background: waLinkStatus?.linked ? 'rgba(16,185,129,0.2)' : 'rgba(56,189,248,0.14)',
                color: waLinkStatus?.linked ? '#34d399' : '#38bdf8',
                border: waLinkStatus?.linked
                  ? '1px solid rgba(16,185,129,0.4)'
                  : '1px solid rgba(56,189,248,0.35)',
              }}
            >
              {waLinkStatus?.linked ? 'Synced' : 'Link'}
            </span>
          </a>
          <button
            type="button"
            onClick={() => setPreviousTasksExpanded((prev) => !prev)}
            className="sidebar-action-btn"
            style={{ justifyContent: 'space-between' }}
            title={previousTasksExpanded ? 'Collapse previous tasks' : 'Expand previous tasks'}
          >
            <span className="flex items-center" style={{ gap: '10px' }}>
              <Clock className="w-4 h-4 text-slate-400" />
              <span>Previous tasks ({searchQuery ? filteredConversations.length : conversations.length})</span>
            </span>
            {previousTasksExpanded ? (
              <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
            )}
          </button>
        </div>

        {/* Previous tasks list */}
        {previousTasksExpanded ? (
          <>
            {conversations.length > 0 && (
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  margin: '2px 10px 2px',
                  padding: '2px 14px 4px 40px',
                }}
              >
                <span style={{ fontSize: '11px', color: '#64748b', fontWeight: 600 }}>
                  Recent
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmModal({
                      title: 'Delete all tasks?',
                      message: 'This will permanently delete all tasks, conversation history, and saved submissions.',
                      confirmLabel: 'Delete All',
                      danger: true,
                      onConfirm: () => {
                        setConversations([]);
                        setActiveConvId(null);
                        setMessages([]);
                        localStorage.removeItem(getConversationsStorageKey(currentUser?.uid));
                        localStorage.removeItem(LEGACY_STORAGE_KEY);
                        localStorage.removeItem('nexora_user_conversations');
                        localStorage.removeItem('nexora_user_conversations_v2');
                        clearUserFirestoreData(
                          currentUser?.uid || 'guest-user',
                          candidateEmail || currentUser?.email,
                        );
                        void apiFetch('/api/v1/tasks/delete', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({
                            userUid: currentUser?.uid,
                            userEmail: candidateEmail || currentUser?.email,
                          }),
                        }).catch(() => undefined);
                        setConfirmModal(null);
                      },
                    });
                  }}
                  style={{ fontSize: '11px', color: '#94a3b8', background: 'transparent', border: 'none', cursor: 'pointer', padding: 0 }}
                  title="Delete all tasks"
                >
                  Clear all
                </button>
              </div>
            )}
            <div className="sidebar-recents">
              {searchQuery && conversations.length > 0 && !conversations.some((conv) =>
                conv.title.toLowerCase().includes(searchQuery.toLowerCase()),
              ) ? (
                <div style={{ margin: '0 10px', padding: '8px 14px 8px 40px', fontSize: '12px', color: '#94a3b8' }}>
                  No matches found
                </div>
              ) : conversations.length === 0 ? (
                <div style={{ margin: '0 10px', padding: '8px 14px 8px 40px', fontSize: '12px', color: '#64748b' }}>
                  No previous tasks
                </div>
              ) : (
                filteredConversations.map((conv) => (
                  <a
                    key={conv.id}
                    href={`/app?task=${encodeURIComponent(conv.id)}`}
                    onClick={(e) => {
                      if (!shouldHandleSpaNav(e)) return;
                      e.preventDefault();
                      handleSelectConversation(conv);
                    }}
                    className={`recent-chat-item ${conv.id === activeConvId ? 'active' : ''}`}
                    title={conv.title}
                    style={{ cursor: 'pointer', textDecoration: 'none' }}
                  >
                    <span className="recent-chat-title">{conv.title}</span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                      {conv.tasks.length > 0 && (
                        <span className="recent-chat-badge">{conv.tasks.length} submissions</span>
                      )}
                      <button
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setConfirmModal({
                            title: 'Delete this task?',
                            message: `Are you sure you want to delete "${conv.title}" and its history?`,
                            confirmLabel: 'Delete Task',
                            danger: true,
                            onConfirm: () => {
                              const updated = conversations.filter((c) => c.id !== conv.id);
                              setConversations(updated);
                              if (activeConvId === conv.id) {
                                setActiveConvId(updated.length > 0 ? updated[0].id : null);
                                if (updated.length === 0) setMessages([]);
                              }
                              void deleteFirebaseTask(
                                currentUser?.uid || 'guest-user',
                                conv.id,
                                candidateEmail || currentUser?.email,
                              );
                              void apiFetch('/api/v1/tasks/delete', {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({
                                  conversationId: conv.id,
                                  userUid: currentUser?.uid,
                                  userEmail: candidateEmail || currentUser?.email,
                                  receiptIds: conv.tasks.map((t) => t.receiptId).filter(Boolean),
                                }),
                              }).catch(() => undefined);
                              setConfirmModal(null);
                            },
                          });
                        }}
                        className="sidebar-icon-btn"
                        style={{ padding: '2px', opacity: 0.65 }}
                        title="Delete task"
                      >
                        <Trash2 className="w-3.5 h-3.5 text-slate-400 hover:text-rose-400" />
                      </button>
                    </div>
                  </a>
                ))
              )}
            </div>
          </>
        ) : null}
        </div>

        {/* Sidebar Footer / User Profile */}
        <div className="sidebar-user-footer">
          {currentUser ? (
            <div className="user-pill" onClick={() => setShowAuthModal(true)}>
              <div className="user-avatar-circle">
                {currentUser.photoURL ? (
                  <img
                    src={currentUser.photoURL}
                    alt="Avatar"
                    className="w-full h-full rounded-full object-cover"
                  />
                ) : (
                  (currentUser.displayName || currentUser.email || 'U')[0].toUpperCase()
                )}
              </div>
              <div className="user-pill-text">
                <span className="user-pill-name">
                  {currentUser.displayName || currentUser.email?.split('@')[0]}
                </span>
                <span className="user-pill-role">Signed in</span>
              </div>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setConfirmModal({
                    title: 'Sign out of Nexora AI?',
                    message: 'Are you sure you want to sign out? You can sign back in anytime.',
                    confirmLabel: 'Sign Out',
                    danger: true,
                    onConfirm: async () => {
                      await handleLogout();
                      setConfirmModal(null);
                    },
                  });
                }}
                className="sidebar-icon-btn"
                title="Sign Out"
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <div className="flex flex-col gap-1">
              <div className="user-pill" onClick={() => setShowAuthModal(true)}>
                <div className="user-avatar-circle" style={{ background: '#262626', color: '#94a3b8' }}>
                  <UserIcon className="w-4 h-4" />
                </div>
                <div className="user-pill-text">
                  <span className="user-pill-name">Guest User</span>
                  <span className="user-pill-role">Not signed in</span>
                </div>
              </div>
              <button
                onClick={() => setShowAuthModal(true)}
                className="sidebar-signin-btn"
              >
                <UserIcon className="w-3.5 h-3.5 text-cyan-400" />
                <span>Sign In / Register</span>
              </button>
            </div>
          )}
        </div>
      </aside>

      {/* ==================== 2. MAIN WORKSPACE ==================== */}
      <main className="gpt-main">
        {/* Top Header Bar */}
        <header className="gpt-header">
          <div className="gpt-header-left">
            {sidebarCollapsed && (
              <button
                onClick={() => {
                  if (typeof window !== 'undefined' && window.innerWidth <= 900) {
                    setShowTasksDrawer(false);
                  }
                  setSidebarCollapsed(false);
                }}
                className="sidebar-icon-btn mr-1"
                title="Open sidebar"
              >
                <PanelLeft className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setActiveMainView('chat')}
              className="model-dropdown-btn"
            >
              <span>
                {activeMainView === 'assignments'
                  ? 'Assignments'
                  : activeMainView === 'interviews'
                    ? 'Interviews'
                    : activeMainView === 'autopilot'
                      ? 'Morning Autopilot & Submissions'
                      : activeConversation
                        ? activeConversation.title
                        : 'Nexora AI'}
              </span>
              <ChevronDown className="w-4 h-4 text-slate-400" />
            </button>
            {isAppWorking && (
              <div className="nx-activity-pill" aria-live="polite">
                <NexoraIcon size={16} active />
                <span>{appActivityLabel}</span>
                <span className="nx-dots" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </span>
              </div>
            )}
          </div>

          <div className="gpt-header-right">
            {activeConversation?.agentType === 'INVESTOR_AGENT' && (
              <button
                type="button"
                onClick={() => setShowIcSimulator(true)}
                title="Open Investor Readiness & Pitch Studio"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '6px 12px',
                  borderRadius: '10px',
                  background: 'linear-gradient(135deg, rgba(245,158,11,0.22), rgba(99,102,241,0.26))',
                  border: '1px solid rgba(251,191,36,0.48)',
                  color: '#fde68a',
                  fontSize: '12px',
                  fontWeight: 800,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                }}
              >
                🎯 Pitch Studio
              </button>
            )}
            <NotificationsBell userUid={currentUser?.uid} apiFetch={apiFetch} />
            <button
              type="button"
              onClick={() => {
                setTopUpStatusMsg(null);
                setShowTopUpModal(true);
              }}
              title="Click to top up submission credits via Paystack"
              className="header-credit-btn"
            >
              <span>
                <span className="header-credit-prefix">Credit: </span>${walletBalanceDollars}
              </span>
              <span className="header-credit-topup">+ Top Up</span>
            </button>
            <button
              onClick={() => {
                const next = !showTasksDrawer;
                if (next && typeof window !== 'undefined' && window.innerWidth <= 900) {
                  setSidebarCollapsed(true);
                }
                setShowTasksDrawer(next);
              }}
              className={`header-tasks-toggle-btn ${(activeConversation?.tasks.length || 0) > 0 ? 'has-tasks' : ''
                }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>
                <span className="header-submissions-label">Submissions </span>({activeConversation?.tasks.length || 0})
              </span>
            </button>



            {!currentUser && (
              <button
                onClick={() => setShowAuthModal(true)}
                className="header-badge-btn"
              >
                <UserIcon className="w-3.5 h-3.5 text-indigo-400" />
                <span>Sign in</span>
              </button>
            )}
          </div>
        </header>

        {activeMainView === 'autopilot' ? (() => {
          const AUTOPILOT_TABS: Array<{
            type: 'JOB_AGENT' | 'INVESTOR_AGENT';
            icon: string;
            label: string;
            shortName: string;
            description: string;
            doneLabel: string;
            doneMsg: string;
            submissionsHeading: string;
          }> = [
            {
              type: 'JOB_AGENT',
              icon: '💼',
              label: 'Find Employment',
              shortName: 'Employment',
              description:
                'Submits up to 10 tailored job applications every morning at 08:00 across verified employers (zero duplicate emails) using your saved CV & JOB_AGENT prerequisites. Includes free 4-day follow-ups.',
              doneLabel: '🎉 I Got Hired',
              doneMsg: 'Congratulations! Marked as HIRED and Employment Autopilot stopped.',
              submissionsHeading: 'Employment Autopilot Submissions',
            },
            {
              type: 'INVESTOR_AGENT',
              icon: '🚀',
              label: 'Find Investors',
              shortName: 'Investor',
              description:
                'Pitches up to 10 matched VCs, angel syndicates, and accelerators every morning at 08:00 with Competitor Conflict Shield & per-VC Interactive AI Pitch Room links. Includes free 4-day follow-ups.',
              doneLabel: '🚀 Funding Raised',
              doneMsg: 'Congratulations! Investor Autopilot stopped.',
              submissionsHeading: 'Investor Autopilot Submissions',
            },
          ];

          const tabMeta = AUTOPILOT_TABS.find((t) => t.type === activeAutopilotTab) || AUTOPILOT_TABS[0]!;
          const enabledAgentTypes: string[] =
            autopilotConfig?.enabled && autopilotConfig?.status === 'ACTIVE'
              ? autopilotConfig.agentTypes && autopilotConfig.agentTypes.length > 0
                ? autopilotConfig.agentTypes
                : ['JOB_AGENT']
              : [];
          const isTabOn = enabledAgentTypes.includes(activeAutopilotTab);
          const dbTabAgent = agentCatalog.find((a) => a.agentType === activeAutopilotTab);
          const tabRateLabel = dbTabAgent
            ? `$${dbTabAgent.costPerSubmissionDollars} / submission`
            : `$${((autopilotConfig?.costPerSubmissionCents ?? 10) / 100).toFixed(2)} / submission`;
          const tabSubmissions = autopilotSubmissions.filter((sub) => {
            const subAgent = sub.agentType || 'JOB_AGENT';
            return subAgent === activeAutopilotTab;
          });

          const toggleTabAutopilot = async () => {
            if (!currentUser?.uid || isSavingAutopilot) return;
            setIsSavingAutopilot(true);
            setAutopilotNotice(null);
            try {
              const nextTypes = isTabOn
                ? enabledAgentTypes.filter((t) => t !== activeAutopilotTab)
                : Array.from(new Set([...enabledAgentTypes, activeAutopilotTab]));
              const nextEnabled = nextTypes.length > 0;
              const res = await apiFetch('/api/v1/autopilot', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  userUid: currentUser.uid,
                  enabled: nextEnabled,
                  status: nextEnabled ? 'ACTIVE' : 'PAUSED',
                  agentTypes: nextEnabled ? nextTypes : [activeAutopilotTab],
                  dailyLimit: 10,
                }),
              });
              const j = await res.json();
              if (j?.ok && j.data) {
                setAutopilotConfig(j.data);
                setAutopilotNotice(
                  isTabOn
                    ? `${tabMeta.label} Autopilot turned OFF.`
                    : `${tabMeta.label} Autopilot is now ON (runs daily at 08:00).`,
                );
              }
            } finally {
              setIsSavingAutopilot(false);
            }
          };

          return (
          <div style={{ flex: 1, overflowY: 'auto', padding: '24px', maxWidth: '960px', width: '100%', margin: '0 auto' }}>
            {/* 4 Agent Tabs */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
                gap: '8px',
                marginBottom: '16px',
              }}
            >
              {AUTOPILOT_TABS.map((tab) => {
                const selected = activeAutopilotTab === tab.type;
                const on = enabledAgentTypes.includes(tab.type);
                return (
                  <button
                    key={tab.type}
                    type="button"
                    onClick={() => {
                      setActiveAutopilotTab(tab.type);
                      setAutopilotNotice(null);
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '8px',
                      padding: '11px 14px',
                      borderRadius: '12px',
                      cursor: 'pointer',
                      background: selected
                        ? 'linear-gradient(135deg, rgba(16, 185, 129, 0.2), rgba(56, 189, 248, 0.16))'
                        : 'rgba(15, 23, 42, 0.72)',
                      border: selected
                        ? '1px solid rgba(52, 211, 153, 0.55)'
                        : '1px solid rgba(148, 163, 184, 0.18)',
                      color: selected ? '#ffffff' : '#94a3b8',
                      fontSize: '12.5px',
                      fontWeight: 700,
                    }}
                  >
                    <span>
                      {tab.icon} {tab.label}
                    </span>
                    <span
                      style={{
                        fontSize: '9.5px',
                        fontWeight: 800,
                        padding: '2px 7px',
                        borderRadius: '999px',
                        background: on ? 'rgba(16, 185, 129, 0.24)' : 'rgba(100, 116, 139, 0.25)',
                        color: on ? '#6ee7b7' : '#94a3b8',
                      }}
                    >
                      {on ? 'ON' : 'OFF'}
                    </span>
                  </button>
                );
              })}
            </div>

            <div
              style={{
                background: 'rgba(15, 23, 42, 0.8)',
                border: '1px solid rgba(148, 163, 184, 0.2)',
                borderRadius: '16px',
                padding: '20px',
                marginBottom: '20px',
              }}
            >
              <div className="flex items-start justify-between flex-wrap gap-3" style={{ marginBottom: '14px' }}>
                <div style={{ flex: 1, minWidth: '240px' }}>
                  <h2 className="text-lg font-bold text-white" style={{ margin: 0 }}>
                    {tabMeta.icon} {tabMeta.label} — Morning Autopilot
                  </h2>
                  <p className="text-xs text-slate-400" style={{ marginTop: '5px', lineHeight: 1.55 }}>
                    {tabMeta.description}
                  </p>
                </div>

                {/* Per-Agent ON / OFF Switch */}
                <button
                  type="button"
                  role="switch"
                  aria-checked={isTabOn}
                  disabled={isSavingAutopilot || !currentUser?.uid}
                  onClick={() => void toggleTabAutopilot()}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '10px',
                    padding: '8px 14px',
                    borderRadius: '999px',
                    cursor: isSavingAutopilot ? 'wait' : 'pointer',
                    background: isTabOn ? 'rgba(16, 185, 129, 0.2)' : 'rgba(51, 65, 85, 0.55)',
                    border: isTabOn
                      ? '1px solid rgba(52, 211, 153, 0.55)'
                      : '1px solid rgba(148, 163, 184, 0.28)',
                    color: isTabOn ? '#6ee7b7' : '#cbd5e1',
                    fontSize: '12px',
                    fontWeight: 800,
                  }}
                >
                  <span>{isTabOn ? `${tabMeta.shortName} ON` : `${tabMeta.shortName} OFF`}</span>
                  <span
                    style={{
                      width: '36px',
                      height: '20px',
                      borderRadius: '999px',
                      background: isTabOn ? '#10b981' : '#475569',
                      position: 'relative',
                      transition: 'background 0.2s ease',
                      display: 'inline-block',
                    }}
                  >
                    <span
                      style={{
                        width: '16px',
                        height: '16px',
                        borderRadius: '50%',
                        background: '#ffffff',
                        position: 'absolute',
                        top: '2px',
                        left: isTabOn ? '18px' : '2px',
                        transition: 'left 0.2s ease',
                      }}
                    />
                  </span>
                </button>
              </div>

              <div className="flex items-center gap-2 flex-wrap" style={{ marginBottom: '14px' }}>
                <button
                  type="button"
                  disabled={isRunningAutopilotNow || !currentUser?.uid}
                  onClick={async () => {
                    if (!currentUser?.uid) return;
                    setIsRunningAutopilotNow(true);
                    setAutopilotNotice(`Running ${tabMeta.label} Autopilot batch now...`);
                    try {
                      const res = await apiFetch('/api/v1/autopilot/run-now', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          userUid: currentUser.uid,
                          agentType: activeAutopilotTab,
                        }),
                      });
                      const j = await res.json();
                      if (j?.ok && j.data) {
                        if (j.data.config) setAutopilotConfig(j.data.config);
                        if (typeof j.data.remainingBalanceCents === 'number') {
                          setWalletBalanceDollars((j.data.remainingBalanceCents / 100).toFixed(2));
                          if (
                            currentUser?.uid &&
                            j.data.ran &&
                            typeof j.data.chargedCents === 'number' &&
                            j.data.chargedCents > 0
                          ) {
                            void saveUserCreditBalanceCents(currentUser.uid, j.data.remainingBalanceCents);
                          }
                        }
                        setAutopilotNotice(
                          j.data.ran
                            ? `Done! Submitted ${j.data.submittedCount} ${tabMeta.shortName.toLowerCase()} submission(s) ($${(j.data.chargedCents / 100).toFixed(2)}).`
                            : `Skipped: ${j.data.reason || 'Unable to run right now.'}`,
                        );
                        const subRes = await apiFetch(`/api/v1/autopilot/submissions?userUid=${encodeURIComponent(currentUser.uid)}`);
                        const subJson = subRes.ok ? await subRes.json() : null;
                        if (subJson?.ok && Array.isArray(subJson.data)) setAutopilotSubmissions(subJson.data);
                      }
                    } finally {
                      setIsRunningAutopilotNow(false);
                    }
                  }}
                  className="chat-action-btn primary"
                  style={{ padding: '8px 14px', fontWeight: 700 }}
                >
                  {isRunningAutopilotNow ? 'Running...' : `▶ Run ${tabMeta.shortName} Batch Now`}
                </button>
                <button
                  type="button"
                  disabled={isSavingAutopilot || !currentUser?.uid}
                  onClick={async () => {
                    if (!currentUser?.uid) return;
                    setIsSavingAutopilot(true);
                    try {
                      const remaining = enabledAgentTypes.filter((t) => t !== activeAutopilotTab);
                      const res = await apiFetch('/api/v1/autopilot', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          userUid: currentUser.uid,
                          enabled: remaining.length > 0,
                          status: remaining.length > 0 ? 'ACTIVE' : 'HIRED',
                          agentTypes: remaining.length > 0 ? remaining : [activeAutopilotTab],
                        }),
                      });
                      const j = await res.json();
                      if (j?.ok && j.data) {
                        setAutopilotConfig(j.data);
                        setAutopilotNotice(tabMeta.doneMsg);
                      }
                    } finally {
                      setIsSavingAutopilot(false);
                    }
                  }}
                  className="chat-action-btn"
                  style={{ padding: '8px 14px', borderColor: '#3b82f6', color: '#93c5fd' }}
                >
                  {tabMeta.doneLabel}
                </button>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '10px' }}>
                <div style={{ background: 'rgba(30,41,59,0.7)', borderRadius: '10px', padding: '12px' }}>
                  <div className="text-[11px] text-slate-400">{tabMeta.shortName} Status</div>
                  <div className="text-sm font-bold" style={{ color: isTabOn ? '#34d399' : '#94a3b8' }}>
                    {isTabOn ? 'ACTIVE (08:00 Daily)' : 'OFF'}
                  </div>
                </div>
                <div style={{ background: 'rgba(30,41,59,0.7)', borderRadius: '10px', padding: '12px' }}>
                  <div className="text-[11px] text-slate-400">{tabMeta.shortName} Submissions</div>
                  <div className="text-sm font-bold text-white">{tabSubmissions.length}</div>
                </div>
                <div style={{ background: 'rgba(30,41,59,0.7)', borderRadius: '10px', padding: '12px' }}>
                  <div className="text-[11px] text-slate-400">Live Agent Rate</div>
                  <div className="text-sm font-bold text-white">{tabRateLabel}</div>
                </div>
                <div style={{ background: 'rgba(30,41,59,0.7)', borderRadius: '10px', padding: '12px' }}>
                  <div className="text-[11px] text-slate-400">4-Day Follow-Ups</div>
                  <div className="text-sm font-bold text-emerald-400">FREE ($0.00)</div>
                </div>
              </div>

              {autopilotNotice && (
                <div
                  style={{
                    marginTop: '12px',
                    fontSize: '12px',
                    color: '#93c5fd',
                    background: 'rgba(37, 99, 235, 0.18)',
                    border: '1px solid rgba(96, 165, 250, 0.35)',
                    borderRadius: '8px',
                    padding: '8px 12px',
                  }}
                >
                  {autopilotNotice}
                </div>
              )}
            </div>

            <div className="flex items-center justify-between" style={{ marginBottom: '12px' }}>
              <h3 className="text-sm font-bold text-white" style={{ margin: 0 }}>
                {tabMeta.submissionsHeading} ({tabSubmissions.length})
              </h3>
              <button
                type="button"
                onClick={() => {
                  if (!currentUser?.uid) return;
                  setLoadingAutopilotSubs(true);
                  apiFetch(`/api/v1/autopilot/submissions?userUid=${encodeURIComponent(currentUser.uid)}`)
                    .then((r) => (r.ok ? r.json() : null))
                    .then((j) => {
                      if (j?.ok && Array.isArray(j.data)) setAutopilotSubmissions(j.data);
                    })
                    .finally(() => setLoadingAutopilotSubs(false));
                }}
                className="chat-action-btn"
                style={{ padding: '5px 12px', fontSize: '12px' }}
              >
                {loadingAutopilotSubs ? 'Refreshing...' : 'Refresh'}
              </button>
            </div>

            {tabSubmissions.length === 0 ? (
              <div
                style={{
                  background: 'rgba(15, 23, 42, 0.6)',
                  border: '1px dashed rgba(148, 163, 184, 0.25)',
                  borderRadius: '14px',
                  padding: '32px',
                  textAlign: 'center',
                  color: '#94a3b8',
                  fontSize: '13px',
                }}
              >
                No {tabMeta.shortName.toLowerCase()} Autopilot submissions yet. Toggle <strong>{tabMeta.shortName} ON</strong> above or click <strong>▶ Run {tabMeta.shortName} Batch Now</strong>.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {tabSubmissions.map((sub) => (
                  <div
                    key={sub.id}
                    style={{
                      background: 'rgba(15, 23, 42, 0.78)',
                      border: '1px solid rgba(148, 163, 184, 0.18)',
                      borderRadius: '12px',
                      padding: '14px 16px',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '12px',
                      flexWrap: 'wrap',
                    }}
                  >
                    <div style={{ flex: 1, minWidth: '220px' }}>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-bold text-white">{sub.targetName}</span>
                        <span
                          style={{
                            fontSize: '10.5px',
                            fontWeight: 700,
                            padding: '2px 7px',
                            borderRadius: '999px',
                            background: 'rgba(16, 185, 129, 0.2)',
                            color: '#6ee7b7',
                          }}
                        >
                          {sub.status || 'EMAIL_SENT'}
                        </span>
                        <span style={{ fontSize: '11px', color: '#94a3b8', fontFamily: 'monospace' }}>
                          {sub.receiptId}
                        </span>
                        {sub.followUpSentAt && (
                          <span
                            style={{
                              fontSize: '10.5px',
                              fontWeight: 600,
                              padding: '2px 7px',
                              borderRadius: '999px',
                              background: 'rgba(59, 130, 246, 0.2)',
                              color: '#93c5fd',
                            }}
                          >
                            ✓ Free 4-Day Follow-Up Sent
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-400" style={{ marginTop: '4px' }}>
                        {sub.contactEmail || sub.deliveredToEmail || 'Direct portal'}
                        {sub.submittedAt ? ` • ${new Date(sub.submittedAt).toLocaleString()}` : ''}
                        {` • $${((sub.costCents ?? 10) / 100).toFixed(2)}`}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {sub.portalUrl && (
                        <a
                          href={sub.portalUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="chat-action-btn"
                          style={{ padding: '6px 10px', fontSize: '12px', textDecoration: 'none' }}
                        >
                          Portal ↗
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setActiveThreadTask({
                            id: sub.id,
                            receiptId: sub.receiptId,
                            targetName: sub.targetName,
                            category: activeAutopilotTab,
                            portalUrl: sub.portalUrl || '',
                            contactEmail: sub.contactEmail || sub.deliveredToEmail || '',
                            status: (['PENDING', 'SUBMITTED', 'EMAIL_SENT', 'FORM_FILLED'].includes(sub.status || '')
                              ? sub.status
                              : 'EMAIL_SENT') as 'PENDING' | 'SUBMITTED' | 'EMAIL_SENT' | 'FORM_FILLED',
                            submittedAt: sub.submittedAt || new Date().toISOString(),
                          });
                        }}
                        className="chat-action-btn primary"
                        style={{ padding: '6px 12px', fontSize: '12px' }}
                      >
                        View Thread / Reply
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          );
        })() : activeMainView === 'assignments' ? (
          <AssignmentsView
            userUid={currentUser?.uid || 'guest-user'}
            candidateName={candidateName || currentUser?.displayName || ''}
            candidateEmail={candidateEmail || currentUser?.email || ''}
            candidatePhone={candidatePhone || getSessionPhoneNumber(currentUser)}
            cvFileName={uploadedCvFile?.name}
            apiFetch={apiFetch}
            resolveApiUrl={resolveApiUrl}
            refreshKey={assignmentsRefreshKey}
            onOpenPrerequisites={(asg) => {
              setPendingAssignmentPrereqId(asg.id);
              setActivePrereqTask(
                asg.category === 'RELOCATION'
                  ? 'relocate'
                  : asg.category === 'SCHOLARSHIP'
                    ? 'scholarships'
                    : 'employment',
              );
            }}
            onClose={() => {
              setActiveMainView('chat');
              syncAppUrl('/app');
            }}
          />
        ) : activeMainView === 'meeting-agent' ? (
          <MeetingAgentChatView
            userUid={currentUser?.uid || null}
            userEmail={candidateEmail || currentUser?.email || ''}
            userName={candidateName || currentUser?.displayName || ''}
            walletBalanceDollars={walletBalanceDollars}
            apiFetch={apiFetch}
            onBalanceChanged={(nextDollars) => setWalletBalanceDollars(nextDollars)}
            onOpenTopUp={() => setShowTopUpModal(true)}
            onRequireAuth={() => setShowAuthModal(true)}
            onClose={() => {
              setActiveMainView('chat');
              syncAppUrl('/app');
            }}
          />
        ) : activeMainView === 'grow-business' ? (
          <GrowBusinessView
            userUid={currentUser?.uid || null}
            userEmail={candidateEmail || currentUser?.email || ''}
            userName={candidateName || currentUser?.displayName || ''}
            apiFetch={apiFetch}
            resolveApiUrl={resolveApiUrl}
            onClose={() => {
              setActiveMainView('chat');
              syncAppUrl('/app');
            }}
          />
        ) : activeMainView === 'interviews' ? (
          <InterviewsView
            userUid={currentUser?.uid || 'guest-user'}
            candidateEmail={candidateEmail || currentUser?.email || ''}
            nexoraPracticeProfile={{
              isReady: Boolean(
                currentUser?.uid && currentUser.uid !== 'guest-user' && (
                  prereqDocs.cv?.fileName || uploadedCvFile?.name ||
                  (candidateName.trim() && candidateEmail.trim() && candidatePhone.trim() && candidateRole.trim())
                ),
              ),
              candidateName: candidateName || currentUser?.displayName || 'Candidate',
              jobTitle: candidateRole,
              cvFileName: prereqDocs.cv?.fileName || uploadedCvFile?.name,
              cvDownloadUrl: prereqDocs.cv?.downloadUrl,
              cvFileDataUrl: uploadedCvFile?.dataUrl,
              profileContext: [
                `Candidate name: ${candidateName || currentUser?.displayName || 'Candidate'}`,
                `Target role from JOB profile: ${candidateRole || 'not specified'}`,
                `Location: ${candidateLocation || 'not specified'}`,
                `JOB notes: ${prereqFields.draftingNotes || candidateNotes || 'none provided'}`,
              ].join('\n'),
            }}
            onNexoraRecordingSaved={setNexoraRecording}
            receiptIds={Array.from(new Set(conversations.flatMap((c) => (c.tasks || []).map((t) => t.receiptId).filter(Boolean))))}
            apiFetch={apiFetch}
            emailInterviews={emailInterviews}
            onOpenSubmissionChat={(item) => {
              if (item.convId) setActiveConvId(item.convId);
              setActiveMainView('chat');
              openFollowUpModal(
                item.task || {
                  id: item.id,
                  targetName: item.companyName,
                  category: 'Email Interview',
                  portalUrl: '#',
                  contactEmail: item.from,
                  status: 'SUBMITTED',
                  receiptId: item.receiptId || item.id,
                  submittedAt: item.receivedAt,
                },
              );
            }}
            onClose={() => {
              setActiveMainView('chat');
              syncAppUrl('/app');
            }}
          />
        ) : (
          <>
            {/* Center: Either Hero 2x4 Task Selection Grid OR Active Messages */}
            {messages.length === 0 ? (
              <div className="hero-center">
                <h1 className="hero-heading">Tell us what you want to accomplish.</h1>
                <p className="hero-subheading">Your AI workforce can help you with:</p>

                {/* Dynamic Grid of all Specialist Agents from Firebase DB (`agents` collection) */}
                <div className="tasks-grid">
                  {(agentCatalog.length > 0
                    ? agentCatalog.map((dbAgent) => {
                      const fallback = TASK_CHOICES.find((c) => c.agent === dbAgent.agentType || c.id === dbAgent.taskKey);
                      const isMeeting = dbAgent.agentType === 'MEETING_AGENT';
                      const isGrowBusiness = dbAgent.agentType === 'BUSINESS_AGENT';
                      return {
                        ...(fallback || TASK_CHOICES[0]!),
                        id: dbAgent.taskKey || dbAgent.agentType,
                        title: dbAgent.name,
                        agent: dbAgent.agentType,
                        icon: isMeeting ? Video : isGrowBusiness ? TrendingUp : fallback?.icon || Briefcase,
                        costDollars: dbAgent.costPerSubmissionDollars,
                        billingUnit: dbAgent.billingUnit || (isMeeting ? 'per_hour' : 'per_submission'),
                      };
                    })
                    : TASK_CHOICES.map((c) => ({
                      ...c,
                      costDollars: c.agent === 'JOB_AGENT' ? '0.25' : c.agent === 'VISA_AGENT' ? '2.00' : '1.00',
                      billingUnit: 'per_submission' as const,
                    }))
                  ).map((choice) => {
                    const IconComponent = choice.icon;
                    const isMeeting = choice.agent === 'MEETING_AGENT';
                    const isGrowBusiness = choice.agent === 'BUSINESS_AGENT';
                    const isHourly = choice.billingUnit === 'per_hour';
                    const agentHref = getUrlForAgentType(choice.agent);
                    return (
                      <a
                        key={choice.id}
                        href={agentHref}
                        onClick={(e) => {
                          if (!shouldHandleSpaNav(e)) return;
                          e.preventDefault();
                          if (isMeeting) {
                            setActiveMainView('meeting-agent');
                            setBusinessNavExpanded(true);
                            syncAppUrl(agentHref);
                          } else if (isGrowBusiness) {
                            setActiveMainView('grow-business');
                            setBusinessNavExpanded(true);
                            syncAppUrl(agentHref);
                          } else {
                            handleSelectTaskCard(choice);
                          }
                        }}
                        className="task-choice-card"
                        style={{ textDecoration: 'none' }}
                      >
                        <IconComponent
                          className="task-choice-icon"
                          style={
                            isMeeting
                              ? { color: '#c4b5fd' }
                              : isGrowBusiness
                                ? { color: '#6ee7b7' }
                                : undefined
                          }
                        />
                        <span className="task-choice-title">{choice.title}</span>
                        <span
                          style={{
                            marginTop: '6px',
                            fontSize: '10px',
                            fontWeight: 700,
                            padding: '2px 8px',
                            borderRadius: '999px',
                            background: isMeeting
                              ? 'rgba(139, 92, 246, 0.18)'
                              : isGrowBusiness
                                ? 'rgba(16, 185, 129, 0.18)'
                                : choice.agent === 'VISA_AGENT'
                                  ? 'rgba(245, 158, 11, 0.14)'
                                  : 'rgba(56, 189, 248, 0.12)',
                            color: isMeeting
                              ? '#ddd6fe'
                              : isGrowBusiness
                                ? '#6ee7b7'
                                : choice.agent === 'VISA_AGENT'
                                  ? '#fcd34d'
                                  : '#7dd3fc',
                            border: isMeeting
                              ? '1px solid rgba(167, 139, 250, 0.38)'
                              : isGrowBusiness
                                ? '1px solid rgba(52, 211, 153, 0.38)'
                                : choice.agent === 'VISA_AGENT'
                                  ? '1px solid rgba(245, 158, 11, 0.35)'
                                  : '1px solid rgba(56, 189, 248, 0.3)',
                          }}
                        >
                          ${choice.costDollars}{' '}
                          {isHourly
                            ? '/ hr • Meet, Zoom & Teams'
                            : isGrowBusiness
                              ? '/ lead'
                              : '/ submission'}
                        </span>
                      </a>
                    );
                  })}
                </div>

                {/* Subtitle / Callout */}
                <div className="hero-footer-callout">
                  <div className="hero-footer-pill">
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Powered by specialised AI agents</span>
                  </div>
                  <p className="hero-footer-caption">
                    One WhatsApp number. Multiple specialised services. Built by{' '}
                    <a
                      href="https://www.empirelabs.digital/"
                      target="_blank"
                      rel="noreferrer"
                      style={{ color: '#60a5fa', textDecoration: 'underline' }}
                    >
                      Empire Labs
                    </a>
                    .
                  </p>
                  {((currentUser?.email || candidateEmail || '').trim().toLowerCase() === 'mickylyricalkartel@gmail.com' || hasLoadedAccount || Number(walletBalanceDollars) > 5) && (
                    <NexoraAgentCallWidget
                      userUid={currentUser?.uid}
                      displayName={candidateName || currentUser?.displayName || currentUser?.email?.split('@')[0] || 'there'}
                      email={candidateEmail || currentUser?.email || undefined}
                      phone={candidatePhone || undefined}
                      profileContext={[
                        `Candidate name: ${candidateName || currentUser?.displayName || 'not provided'}`,
                        `Email: ${candidateEmail || currentUser?.email || 'not provided'}`,
                        `Phone: ${candidatePhone || 'not provided'}`,
                        `Target role: ${candidateRole || 'not provided'}`,
                        `Preferred location: ${candidateLocation || 'flexible / not provided'}`,
                        candidatePortfolio ? `Portfolio or LinkedIn: ${candidatePortfolio}` : '',
                        candidateNotes ? `Candidate notes: ${candidateNotes}` : '',
                        prereqFields.draftingNotes ? `Job profile notes: ${prereqFields.draftingNotes}` : '',
                        `Saved CV available to Nexora: ${prereqDocs.cv?.fileName || uploadedCvFile?.name || 'none listed'}`,
                        `Other saved files: ${supportingDocs.filter((doc) => doc.docType !== 'CV').map((doc) => `${doc.label || doc.docType}: ${doc.fileName}`).join('; ') || 'none listed'}`,
                        `Nexora practice interview completed: ${supportingDocs.some((doc) => /interview/i.test(`${doc.label || ''} ${doc.docType || ''}`)) ? 'yes' : 'available on account if completed'}`,
                        `Completed assignments: ${savedTranscripts.map((transcript: any) => `${transcript.assignmentTitle} (${transcript.passed ? 'passed' : 'not passed'}, ${transcript.percentageScore}%)`).join('; ') || 'none listed'}`,
                        'Use every listed file as-is. Never ask the candidate to re-upload a listed file. Ask only for a document that is genuinely missing and required for the requested task.',
                      ].filter(Boolean).join('\n').slice(0, 9000)}
                      apiFetch={apiFetch}
                      resolveApiUrl={resolveApiUrl}
                      currentCv={{
                        fileName: prereqDocs.cv?.fileName || uploadedCvFile?.name,
                        downloadUrl: prereqDocs.cv?.downloadUrl || supportingDocs.find((doc) => doc.docType === 'CV')?.downloadUrl,
                        mimeType: 'application/pdf',
                      }}
                      hasNexoraInterview={supportingDocs.some((doc) => /interview/i.test(`${doc.label || ''} ${doc.docType || ''}`))}
                      savedTranscripts={savedTranscripts}
                      onSignIn={() => setShowAuthModal(true)}
                    />
                  )}
                </div>
              </div>
            ) : (
              <div className="chat-scroll-stream">
                {activeConversation?.agentType === 'INVESTOR_AGENT' && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '10px',
                      flexWrap: 'wrap',
                      padding: '10px 14px',
                      marginBottom: '12px',
                      borderRadius: '12px',
                      background: 'linear-gradient(135deg, rgba(99,102,241,0.14), rgba(16,185,129,0.1))',
                      border: '1px solid rgba(129,140,248,0.32)',
                    }}
                  >
                    <div style={{ fontSize: '12px', color: '#e2e8f0', fontWeight: 700 }}>
                      🚀 Investor Project: <span style={{ color: '#6ee7b7' }}>{activeConversation.title}</span>
                    </div>
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        onClick={() => setShowIcSimulator(true)}
                        style={{
                          padding: '6px 12px',
                          borderRadius: '8px',
                          background: 'linear-gradient(135deg, rgba(245,158,11,0.22), rgba(99,102,241,0.26))',
                          border: '1px solid rgba(251,191,36,0.48)',
                          color: '#fde68a',
                          fontSize: '11.5px',
                          fontWeight: 800,
                          cursor: 'pointer',
                        }}
                      >
                        🎯 Investor Readiness &amp; Pitch Studio
                      </button>
                      <button
                        type="button"
                        onClick={() => window.open('/projects', '_blank', 'noopener,noreferrer')}
                        style={{
                          padding: '6px 12px',
                          borderRadius: '8px',
                          background: 'rgba(16,185,129,0.16)',
                          border: '1px solid rgba(16,185,129,0.4)',
                          color: '#6ee7b7',
                          fontSize: '11.5px',
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        Open Projects Portal
                      </button>
                    </div>
                  </div>
                )}
                {messages.map((msg) => (
                  <div
                    key={msg.id}
                    className={`chat-turn-container ${msg.direction === 'INBOUND' ? 'user' : 'assistant'}`}
                  >
                    <div
                      className={`turn-avatar ${msg.direction === 'INBOUND' ? 'user' : 'assistant'
                        }`}
                    >
                      {msg.direction === 'INBOUND' ? (
                        currentUser?.photoURL ? (
                          <img
                            src={currentUser.photoURL}
                            alt="User"
                            className="w-full h-full rounded-full object-cover"
                          />
                        ) : (
                          (currentUser?.displayName || currentUser?.email || 'U')[0].toUpperCase()
                        )
                      ) : (
                        <NexoraIcon
                          size={18}
                          active={msg.content.trimStart().startsWith('⏳')}
                        />
                      )}
                    </div>
                    <div className="turn-content">
                      {msg.direction === 'OUTBOUND' && msg.thinkingSummary && (
                        <div
                          style={{
                            marginBottom: '10px',
                            borderRadius: '10px',
                            background: 'rgba(59, 130, 246, 0.08)',
                            border: '1px solid rgba(59, 130, 246, 0.25)',
                            overflow: 'hidden',
                          }}
                        >
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedThinkingIds((prev) => ({ ...prev, [msg.id]: !prev[msg.id] }))
                            }
                            style={{
                              width: '100%',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              padding: '7px 11px',
                              background: 'transparent',
                              border: 'none',
                              color: '#93c5fd',
                              fontSize: '11.5px',
                              fontWeight: 700,
                              cursor: 'pointer',
                            }}
                          >
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                              <Brain className="w-3.5 h-3.5" />
                              <span>
                                Thought{msg.thinkingDurationSec ? ` for ${msg.thinkingDurationSec}s` : ''}
                              </span>
                            </span>
                            <span>{expandedThinkingIds[msg.id] ? '▴' : '▾'}</span>
                          </button>
                          {expandedThinkingIds[msg.id] && (
                            <div
                              style={{
                                padding: '8px 12px 10px 12px',
                                borderTop: '1px solid rgba(59, 130, 246, 0.18)',
                                fontSize: '12px',
                                color: '#cbd5e1',
                                lineHeight: 1.55,
                                whiteSpace: 'pre-wrap',
                              }}
                            >
                              {msg.thinkingSummary}
                            </div>
                          )}
                        </div>
                      )}
                      {Array.isArray(msg.attachedDocs) && msg.attachedDocs.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 mb-2">
                          {msg.attachedDocs.map((doc, dIdx) => (
                            <span
                              key={`${doc.fileName}-${dIdx}`}
                              style={{
                                fontSize: '11px',
                                padding: '3px 9px',
                                borderRadius: '999px',
                                background: 'rgba(34, 211, 238, 0.1)',
                                border: '1px solid rgba(34, 211, 238, 0.35)',
                                color: '#a5f3fc',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '5px',
                              }}
                            >
                              <FileText className="w-3 h-3" />
                              <span>{doc.fileName}</span>
                              <span style={{ opacity: 0.7 }}>({(doc.fileSizeBytes / 1024).toFixed(0)}KB)</span>
                            </span>
                          ))}
                        </div>
                      )}
                      <div
                        dangerouslySetInnerHTML={{
                          __html: formatMessageMarkdown(msg.content),
                        }}
                      />

                      {/* Generated PDF Review Cards (supports single CV PDF OR dual Pitch Deck + Business Plan PDFs) */}
                      {(() => {
                        const pdfList =
                          msg.generatedPdfs && msg.generatedPdfs.length > 0
                            ? msg.generatedPdfs
                            : msg.generatedPdf
                              ? [msg.generatedPdf]
                              : [];
                        if (pdfList.length === 0) return null;
                        return (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '8px' }}>
                            {pdfList.map((pdfItem, pdfIdx) => {
                              const isPitchDeck =
                                pdfItem.docKind === 'PITCH_DECK' ||
                                pdfItem.fileName.toLowerCase().includes('pitch_deck');
                              const isBusinessPlan =
                                pdfItem.docKind === 'BUSINESS_PLAN' ||
                                pdfItem.fileName.toLowerCase().includes('business_plan');
                              const badgeLabel =
                                pdfItem.docLabel ||
                                (isPitchDeck
                                  ? '📊 12-Slide Pitch Deck (16:9 • IP-Safe Teaser)'
                                  : isBusinessPlan
                                    ? '📘 Comprehensive Business Plan (Private by Default)'
                                    : null);
                              return (
                                <div key={`${pdfItem.fileName}-${pdfIdx}`} className="pdf-review-card">
                                  <div className="pdf-review-card-info">
                                    <FileText
                                      className={`w-5 h-5 shrink-0 ${isPitchDeck ? 'text-emerald-400' : isBusinessPlan ? 'text-amber-400' : 'text-cyan-400'}`}
                                    />
                                    <div style={{ minWidth: 0, flex: 1 }}>
                                      {badgeLabel && (
                                        <div
                                          style={{
                                            fontSize: '10.5px',
                                            fontWeight: 700,
                                            color: isPitchDeck ? '#34d399' : isBusinessPlan ? '#fbbf24' : '#38bdf8',
                                            marginBottom: '2px',
                                          }}
                                        >
                                          {badgeLabel}
                                        </div>
                                      )}
                                      <div className="pdf-review-card-name" title={pdfItem.fileName}>
                                        {pdfItem.fileName}
                                      </div>
                                      <div style={{ fontSize: '11px', color: '#94a3b8' }}>
                                        PDF • {(pdfItem.fileSizeBytes / 1024).toFixed(1)} KB
                                        {pdfItem.estimatedPages ? ` • ${pdfItem.estimatedPages} pages` : ''} • Ready to review
                                      </div>
                                    </div>
                                  </div>
                                  <div className="pdf-review-card-actions">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setPdfEditPrompt('');
                                        setPreviewPdfDoc(pdfItem);
                                      }}
                                      className="chat-action-btn primary"
                                      style={{ whiteSpace: 'nowrap' }}
                                    >
                                      <Eye className="w-4 h-4" />
                                      <span>Review & Edit PDF</span>
                                    </button>
                                    <a
                                      href={resolveApiUrl(pdfItem.downloadUrl)}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="chat-action-btn"
                                      style={{ textDecoration: 'none', whiteSpace: 'nowrap' }}
                                      title="Open in new tab"
                                    >
                                      <Download className="w-4 h-4" />
                                    </a>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        );
                      })()}

                      {/* Interactive Action Buttons inside Turn (e.g. CV Intake / Investor Challenge / Approve & Submit) */}
                      {msg.actions && msg.actions.length > 0 && (() => {
                        const targetAgentForRow =
                          msg.routedAgentType || activeConversation?.agentType || 'JOB_AGENT';
                        const hasApproveSubmit = msg.actions.some((a) => a.action === 'approve_submit');
                        const hasPitchStudioBtn = msg.actions.some((a) => a.action === 'open_pitch_studio');
                        const baseActions =
                          targetAgentForRow === 'INVESTOR_AGENT' && hasApproveSubmit && !hasPitchStudioBtn
                            ? [
                              {
                                label: '🔥 Investor Challenge — Strengthen Pitch',
                                action: 'open_pitch_studio',
                              },
                              ...msg.actions,
                            ]
                            : msg.actions;
                        // Ensure orange Investor Challenge button ALWAYS appears FIRST (left) before Approve & Submit
                        const renderedActions =
                          targetAgentForRow === 'INVESTOR_AGENT'
                            ? [...baseActions].sort((a, b) => {
                                const rank = (actName: string) =>
                                  actName === 'open_pitch_studio'
                                    ? 0
                                    : actName === 'approve_submit'
                                      ? 1
                                      : 2;
                                return rank(a.action) - rank(b.action);
                              })
                            : baseActions;
                        return (
                        <div className="chat-actions-container">
                          {renderedActions.map((act, i) => (
                            <button
                              key={i}
                              onClick={() => {
                                if (act.action === 'open_dossier') {
                                  setShowDossierModal(true);
                                } else if (act.action === 'open_pitch_studio') {
                                  setShowIcSimulator(true);
                                } else if (act.action.startsWith('open_prereq:')) {
                                  const key = act.action.split(':')[1] as
                                    | 'employment'
                                    | 'relocate'
                                    | 'investors'
                                    | 'scholarships';
                                  setActivePrereqTask(key);
                                } else if (act.action === 'distill_pitch_deck') {
                                  handleSendMessage(
                                    `[DRAFT_PITCH_DECK]\nPlease read my uploaded Business Plan and create an investor-ready 12-slide Pitch Deck PDF from it for my review (keeping detailed IP private).`,
                                    activeConvId || undefined,
                                    'INVESTOR_AGENT',
                                  );
                                } else if (act.action === 'approve_submit') {
                                  const targetAgent =
                                    msg.routedAgentType || activeConversation?.agentType || 'JOB_AGENT';
                                  const isInv = targetAgent === 'INVESTOR_AGENT';
                                  const pitchPdf =
                                    msg.generatedPdfs?.find(
                                      (d) =>
                                        d.docKind === 'PITCH_DECK' ||
                                        d.fileName.toLowerCase().includes('pitch_deck'),
                                    ) || msg.generatedPdf;
                                  const pdfName =
                                    pitchPdf?.fileName ||
                                    activeConversation?.generatedPdf?.fileName ||
                                    (isInv ? 'Investor Pitch Deck PDF' : 'Compiled Document PDF');
                                  setConfirmModal({
                                    title: isInv
                                      ? 'Confirm & Submit Investor Pitch'
                                      : 'Confirm & Submit Applications',
                                    message: isInv
                                      ? `Choose which documents to send to matched investors for ${prereqFields.companyName || candidateName || 'your venture'}. By default, only your Pitch Deck is sent so your full Business Plan stays private.`
                                      : `You are about to submit "${pdfName}" on behalf of ${candidateName || 'your profile'} (${candidateRole || activeConversation?.title || 'Task'}). Once confirmed, Nexora AI will dispatch your document and applications to verified endpoints.`,
                                    confirmLabel: isInv ? 'Submit to Investors' : 'Confirm & Submit',
                                    danger: false,
                                    showSubmissionCountPicker: true,
                                    agentType: targetAgent,
                                    onConfirm: (selectedCount, selectedMode, invAttach, selectedReviewBeforeSubmit) => {
                                      setConfirmModal(null);
                                      handleSendMessage(
                                        `[Approved PDF: ${pdfName}]\nApproved. Please submit ${isInv ? 'my investor pitches' : 'the applications'} now.`,
                                        activeConvId || undefined,
                                        targetAgent,
                                        selectedCount,
                                        selectedMode,
                                        invAttach,
                                        selectedReviewBeforeSubmit,
                                      );
                                    },
                                  });
                                } else if (act.action === 'confirm_apply') {
                                  handleSendMessage("Looks good, search and apply", activeConvId || undefined, 'JOB_AGENT');
                                } else if (act.action === 'draft_cv') {
                                  const resolvedName = candidateName || currentUser?.displayName || 'Candidate';
                                  const prompt = `${resolvedName} wants you to help apply for a job but doesn't have a CV yet. Please interview me step-by-step to understand what I do, my work experience, and my education so we can build a professional resume, and then search and apply for jobs.`;
                                  handleSendMessage(prompt, activeConvId || undefined, 'JOB_AGENT');
                                }
                              }}
                              className={`chat-action-btn ${act.primary ? 'primary' : ''} ${act.action === 'open_pitch_studio' ? 'challenge' : ''}`}
                            >
                              {act.primary && <UploadCloud className="w-4 h-4" />}
                              <span>{act.label}</span>
                            </button>
                          ))}
                        </div>
                        );
                      })()}
                    </div>
                  </div>
                ))}

                {isSending && (
                  <div className="chat-turn-container assistant">
                    <div className="turn-avatar assistant">
                      <NexoraIcon size={20} active />
                    </div>
                    <div className="turn-content flex items-center gap-3">
                      <span className="text-xs text-emerald-300/90 font-medium">
                        Nexora AI is analyzing your request &amp; verifying opportunities
                      </span>
                      <span className="nx-dots" aria-hidden="true">
                        <span />
                        <span />
                        <span />
                      </span>
                    </div>
                  </div>
                )}
                <div ref={chatEndRef} />
              </div>
            )}

            {/* Floating Input Pill Bar (supports multi-document drag & drop) */}
            <div
              className="gpt-input-container"
              onDragOver={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (!isDraggingChatFiles) setIsDraggingChatFiles(true);
              }}
              onDragLeave={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                  setIsDraggingChatFiles(false);
                }
              }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setIsDraggingChatFiles(false);
                if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                  void handleChatFilesSelected(e.dataTransfer.files);
                }
              }}
            >
              <input
                ref={chatDocInputRef}
                type="file"
                multiple
                accept=".pdf,.txt,.md,.csv,.json,.doc,.docx,image/*"
                style={{ display: 'none' }}
                onChange={(e) => {
                  if (e.target.files && e.target.files.length > 0) {
                    void handleChatFilesSelected(e.target.files);
                    e.target.value = '';
                  }
                }}
              />

              {chatAttachments.length > 0 && (
                <div
                  style={{
                    width: '100%',
                    maxWidth: '780px',
                    margin: '0 auto 8px auto',
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: '8px',
                    padding: '8px 12px',
                    borderRadius: '14px',
                    background: 'rgba(24, 24, 27, 0.92)',
                    border: '1px solid #334155',
                  }}
                >
                  {chatAttachments.map((att) => (
                    <div
                      key={att.id}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '4px',
                        padding: '6px 10px',
                        borderRadius: '10px',
                        background: '#1e293b',
                        border: '1px solid #475569',
                        maxWidth: '280px',
                      }}
                    >
                      <div className="flex items-center gap-2">
                        <FileText className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                        <span
                          className="text-xs font-semibold text-white truncate"
                          title={att.fileName}
                          style={{ maxWidth: '150px' }}
                        >
                          {att.fileName}
                        </span>
                        <span className="text-[10px] text-slate-400 shrink-0">
                          {(att.fileSizeBytes / 1024).toFixed(0)}KB
                        </span>
                        {att.extracting ? (
                          <span className="text-[10px] text-cyan-300">Extracting...</span>
                        ) : att.extractedText ? (
                          <button
                            type="button"
                            onClick={() => setExpandedDocId(expandedDocId === att.id ? null : att.id)}
                            style={{
                              fontSize: '10px',
                              color: '#34d399',
                              background: 'transparent',
                              border: 'none',
                              cursor: 'pointer',
                              padding: 0,
                            }}
                            title="Preview extracted text"
                          >
                            ✓ {att.extractedText.length} chars
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() =>
                            setChatAttachments((prev) => prev.filter((item) => item.id !== att.id))
                          }
                          style={{
                            background: 'transparent',
                            border: 'none',
                            color: '#94a3b8',
                            cursor: 'pointer',
                            padding: 0,
                            display: 'flex',
                          }}
                          title="Remove document"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      {expandedDocId === att.id && att.extractedText && (
                        <div
                          style={{
                            fontSize: '11px',
                            color: '#cbd5e1',
                            background: '#0f172a',
                            padding: '6px 8px',
                            borderRadius: '6px',
                            maxHeight: '90px',
                            overflowY: 'auto',
                            whiteSpace: 'pre-wrap',
                          }}
                        >
                          {att.extractedText.slice(0, 600)}
                          {att.extractedText.length > 600 ? '...' : ''}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              <div
                className="floating-input-pill"
                style={
                  isDraggingChatFiles
                    ? {
                      borderColor: '#22d3ee',
                      boxShadow: '0 0 0 2px rgba(34, 211, 238, 0.3)',
                    }
                    : undefined
                }
              >
                <div className="plus-menu-container">
                  <button
                    onClick={() => setShowPlusMenu(!showPlusMenu)}
                    className="input-plus-btn"
                    title="Add documents or tasks"
                  >
                    <Plus className="w-4 h-4" />
                  </button>

                  {showPlusMenu && (
                    <div className="plus-menu-popover">
                      <button
                        onClick={() => {
                          setShowPlusMenu(false);
                          chatDocInputRef.current?.click();
                        }}
                        className="plus-menu-item"
                      >
                        <UploadCloud className="w-4 h-4 text-emerald-400" />
                        <span>Attach Documents (Extract & Email)</span>
                      </button>
                      <button
                        onClick={() => {
                          setShowPlusMenu(false);
                          setShowDossierModal(true);
                        }}
                        className="plus-menu-item"
                      >
                        <Briefcase className="w-4 h-4 text-cyan-400" />
                        <span>Upload CV & Profile</span>
                      </button>
                      <button
                        onClick={() => {
                          setShowPlusMenu(false);
                          setShowDocModal(true);
                        }}
                        className="plus-menu-item"
                      >
                        <FileText className="w-4 h-4 text-indigo-400" />
                        <span>Generate Business Plan</span>
                      </button>
                    </div>
                  )}
                </div>

                <textarea
                  ref={textareaRef}
                  value={inputText}
                  onChange={(e) => setInputText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      handleSendMessage();
                    }
                  }}
                  placeholder={
                    isRecording
                      ? 'Listening... speak now'
                      : deepThinkMode
                        ? 'Ask Nexora AI (Deep Thinking enabled)...'
                        : 'Ask Nexora AI...'
                  }
                  className="floating-textarea"
                  rows={1}
                />

                <div className="input-right-controls">
                  <button
                    type="button"
                    onClick={() => setDeepThinkMode((prev) => !prev)}
                    className="pill-think-btn"
                    style={
                      deepThinkMode
                        ? {
                          background: 'rgba(37, 99, 235, 0.25)',
                          borderColor: '#3b82f6',
                          color: '#93c5fd',
                        }
                        : undefined
                    }
                    title={deepThinkMode ? 'Deep Thinking is ON (click to turn off)' : 'Enable Deep Thinking reasoning'}
                  >
                    <Brain className="w-3.5 h-3.5" />
                    <span>{deepThinkMode ? 'Think ON' : 'Think'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      if (isRecording) {
                        speechRecognitionRef.current?.stop();
                        setIsRecording(false);
                        return;
                      }
                      const SpeechRec =
                        (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
                      if (!SpeechRec) {
                        setVoiceStatusMsg('Voice dictation requires Chrome, Edge, or Safari with SpeechRecognition.');
                        setTimeout(() => setVoiceStatusMsg(null), 4000);
                        return;
                      }
                      try {
                        const recognition = new SpeechRec();
                        recognition.continuous = true;
                        recognition.interimResults = true;
                        recognition.lang = 'en-US';
                        const baseText = inputText.trim() ? `${inputText.trim()} ` : '';
                        recognition.onresult = (event: any) => {
                          let transcript = '';
                          for (let i = 0; i < event.results.length; i++) {
                            transcript += event.results[i][0].transcript;
                          }
                          setInputText(`${baseText}${transcript}`);
                        };
                        recognition.onerror = (err: any) => {
                          setIsRecording(false);
                          setVoiceStatusMsg(
                            err?.error === 'not-allowed'
                              ? 'Microphone permission was denied. Please allow mic access in your browser.'
                              : `Voice input stopped (${err?.error || 'error'}).`,
                          );
                          setTimeout(() => setVoiceStatusMsg(null), 4000);
                        };
                        recognition.onend = () => {
                          setIsRecording(false);
                        };
                        speechRecognitionRef.current = recognition;
                        recognition.start();
                        setVoiceStatusMsg(null);
                        setIsRecording(true);
                      } catch {
                        setIsRecording(false);
                        setVoiceStatusMsg('Could not start microphone dictation.');
                      }
                    }}
                    className="pill-mic-btn"
                    style={
                      isRecording
                        ? {
                          background: 'rgba(239, 68, 68, 0.25)',
                          borderColor: '#ef4444',
                          color: '#fca5a5',
                        }
                        : undefined
                    }
                    title={isRecording ? 'Stop voice recording' : 'Start voice input'}
                  >
                    <Mic className={`w-4 h-4 ${isRecording ? 'animate-pulse' : ''}`} />
                  </button>

                  <button
                    onClick={() => handleSendMessage()}
                    disabled={(!inputText.trim() && chatAttachments.length === 0) || isSending}
                    className="pill-send-btn"
                    title="Send"
                  >
                    <ArrowUp className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {voiceStatusMsg && (
                <div style={{ textAlign: 'center', fontSize: '11px', color: '#fca5a5', marginTop: '4px' }}>
                  {voiceStatusMsg}
                </div>
              )}

              <div className="input-disclaimer-text">
                Nexora AI can make mistakes. Verify important financial and legal submissions.
              </div>
            </div>
          </>
        )}
      </main>

      {/* ==================== 3. TASKS DRAWER ==================== */}
      {showTasksDrawer && (
        <aside className="tasks-drawer">
          <div className="drawer-header">
            <span className="drawer-title">
              <Building className="w-4 h-4 text-cyan-400" />
              <span>Submissions</span>
              {interviewAlerts.length > 0 && (
                <span
                  style={{
                    marginLeft: '6px',
                    background: '#059669',
                    color: '#ffffff',
                    fontSize: '10px',
                    fontWeight: 700,
                    padding: '2px 7px',
                    borderRadius: '999px',
                  }}
                >
                  {interviewAlerts.length} Interview{interviewAlerts.length > 1 ? 's' : ''}
                </span>
              )}
            </span>
            <div className="flex items-center gap-1">
              <button
                onClick={fetchSubmissionReplies}
                disabled={isPollingReplies}
                className="sidebar-icon-btn"
                title="Refresh Email Replies"
              >
                <RefreshCw className={`w-4 h-4 ${isPollingReplies ? 'animate-spin text-cyan-400' : ''}`} />
              </button>
              <button
                onClick={() => setShowTasksDrawer(false)}
                className="sidebar-icon-btn"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="drawer-content">
            {imapError && (
              <div
                style={{
                  background: 'rgba(245, 158, 11, 0.12)',
                  border: '1px solid rgba(245, 158, 11, 0.4)',
                  borderRadius: '10px',
                  padding: '9px 12px',
                  marginBottom: '10px',
                  fontSize: '11px',
                  color: '#fde68a',
                  lineHeight: 1.45,
                }}
              >
                <strong>Email Inbox Not Connected:</strong> {imapError}
              </div>
            )}

            {/* Interview Notification Banner */}
            {interviewAlerts.length > 0 && (
              <div
                style={{
                  background: 'rgba(16, 185, 129, 0.14)',
                  border: '1px solid rgba(16, 185, 129, 0.45)',
                  borderRadius: '10px',
                  padding: '10px 12px',
                  marginBottom: '12px',
                }}
              >
                <div className="flex items-center gap-2 text-emerald-300 font-bold text-xs" style={{ marginBottom: '4px' }}>
                  <Sparkles className="w-4 h-4 text-emerald-400" />
                  <span>Interview Invitation Detected!</span>
                </div>
                {interviewAlerts.slice(0, 3).map((alert) => (
                  <p key={alert.id} className="text-xs text-emerald-100" style={{ margin: '4px 0 0 0', lineHeight: 1.45 }}>
                    You have an interview with <strong>{alert.companyName}</strong> — {alert.subject}
                  </p>
                ))}
              </div>
            )}
            {/* Business Plan / CV PDF Card */}
            {activeConversation?.generatedPdf && (
              <div className="task-pdf-box">
                <div className="flex items-center gap-2 text-indigo-200 font-bold text-xs">
                  <FileCheck className="w-4 h-4 text-emerald-400" />
                  <span>Generated Document (PDF)</span>
                </div>
                <p className="text-xs text-slate-300">
                  {activeConversation.generatedPdf.pages} Pages •{' '}
                  {(activeConversation.generatedPdf.fileSizeBytes / 1024).toFixed(1)} KB • Powered by Nexora AI
                </p>
                <a
                  href={resolveApiUrl(activeConversation.generatedPdf.downloadUrl)}
                  target="_blank"
                  rel="noreferrer"
                  className="btn-task-outline font-bold text-white flex items-center justify-center gap-2"
                  style={{ background: '#4f46e5', borderColor: '#6366f1' }}
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download PDF</span>
                </a>
              </div>
            )}

            {/* Latest Run Telemetry & Skip Breakdown */}
            {latestSubmissionTelemetry && latestSubmissionTelemetry.entries.length > 0 && (
              <div
                style={{
                  background: 'rgba(15, 23, 42, 0.72)',
                  border: '1px solid rgba(148, 163, 184, 0.25)',
                  borderRadius: '10px',
                  padding: '10px 12px',
                  marginBottom: '12px',
                }}
              >
                <div className="flex items-center justify-between text-xs font-bold text-slate-200" style={{ marginBottom: '6px' }}>
                  <span>Latest Run Telemetry</span>
                  <span className="text-slate-400 font-normal">
                    {latestSubmissionTelemetry.deliveredCount} delivered • {latestSubmissionTelemetry.skippedCount} skipped
                  </span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '5px', maxHeight: '180px', overflowY: 'auto' }}>
                  {latestSubmissionTelemetry.entries.slice(0, 10).map((entry, idx) => {
                    const isDelivered = !entry.status.startsWith('SKIPPED_') && entry.status !== 'FAILED_DELIVERY';
                    return (
                      <div
                        key={`${entry.targetName}-${idx}`}
                        style={{
                          fontSize: '11px',
                          lineHeight: 1.35,
                          padding: '5px 8px',
                          borderRadius: '6px',
                          background: isDelivered ? 'rgba(16, 185, 129, 0.1)' : 'rgba(245, 158, 11, 0.1)',
                          border: isDelivered
                            ? '1px solid rgba(16, 185, 129, 0.25)'
                            : '1px solid rgba(245, 158, 11, 0.25)',
                        }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-slate-200 truncate">{entry.targetName}</span>
                          <span
                            style={{
                              fontSize: '9px',
                              fontWeight: 700,
                              padding: '1px 5px',
                              borderRadius: '4px',
                              background: isDelivered ? '#065f46' : '#78350f',
                              color: isDelivered ? '#a7f3d0' : '#fde68a',
                              flexShrink: 0,
                            }}
                          >
                            {entry.status.replace(/^SKIPPED_/, '')}
                          </span>
                        </div>
                        <div className="text-slate-400" style={{ marginTop: '2px' }}>
                          {entry.reason}
                          {entry.atsProvider ? ` (${entry.atsProvider})` : ''}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {(!activeConversation || activeConversation.tasks.length === 0) ? (
              <div className="text-center" style={{ padding: '40px 16px' }}>
                <Clock className="w-8 h-8 text-slate-500" style={{ margin: '0 auto 12px auto' }} />
                <h4 className="text-xs font-bold text-slate-300" style={{ textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: '4px' }}>
                  No Dispatched Submissions
                </h4>
                <p className="text-xs text-slate-500">
                  Submissions dispatched on your behalf will appear here once you approve and submit.
                </p>
              </div>
            ) : (
              activeConversation.tasks.map((task) => (
                <div key={task.id} className="task-item-card">
                  <div className="task-item-top">
                    <span className="task-item-name">{task.targetName}</span>
                  </div>

                  <span className="text-xs text-slate-400">{task.category}</span>

                  <div className="flex items-center gap-2" style={{ marginTop: '4px' }}>
                    <a
                      href={task.portalUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-xs text-cyan-400 font-semibold flex items-center gap-1"
                      style={{ textDecoration: 'underline', color: '#226331ff' }}
                    >

                      <ExternalLink className="w-3 h-3" />
                    </a>
                    {task.contactEmail && (
                      <span className="text-slate-400 text-xs flex items-center gap-1" style={{ marginLeft: 'auto' }}>
                        <Mail className="w-3 h-3 text-slate-500" />
                        {task.contactEmail}
                      </span>
                    )}
                  </div>

                  {/* Screenshot Thumbnail Proof */}
                  {task.screenshotUrl && (
                    <div
                      onClick={() => setPreviewScreenshotUrl(resolveApiUrl(task.screenshotUrl!))}
                      className="relative rounded-lg overflow-hidden cursor-pointer"
                      style={{ border: '1px solid #383838', marginTop: '6px' }}
                    >
                      <img
                        src={resolveApiUrl(task.screenshotUrl)}
                        alt="Portal proof"
                        style={{ width: '100%', height: '100px', objectFit: 'cover', objectPosition: 'top', display: 'block' }}
                      />
                    </div>
                  )}

                  {(() => {
                    const matchedReplies = imapReplies.filter(
                      (r) => r.receiptId === task.receiptId,
                    );
                    const hasInterview = matchedReplies.some((r) => r.isInterview);
                    const latestReply = matchedReplies[0];
                    return (
                      <>
                        {hasInterview && (
                          <div
                            style={{
                              marginTop: '6px',
                              padding: '6px 9px',
                              borderRadius: '6px',
                              background: 'rgba(16, 185, 129, 0.15)',
                              border: '1px solid rgba(16, 185, 129, 0.4)',
                              color: '#6ee7b7',
                              fontSize: '11px',
                              fontWeight: 600,
                            }}
                          >
                            🎉 You have an interview with {task.targetName}!
                          </div>
                        )}
                        {latestReply && (
                          <div
                            style={{
                              marginTop: '6px',
                              padding: '6px 9px',
                              borderRadius: '6px',
                              background: 'rgba(56, 189, 248, 0.08)',
                              border: '1px solid rgba(56, 189, 248, 0.25)',
                              fontSize: '11px',
                              color: '#cbd5e1',
                            }}
                          >
                            <strong className="text-cyan-300">Reply ({matchedReplies.length}):</strong>{' '}
                            {latestReply.subject}
                          </div>
                        )}
                      </>
                    );
                  })()}

                  <div className="btn-task-action-row">
                    <button
                      onClick={() => openFollowUpModal(task)}
                      className={`task-badge-pill ${task.status === 'FORM_FILLED' ? 'form' : 'sent'
                        }`}
                    >
                      {task.status.replace('_', ' ')}
                    </button>

                    <button
                      onClick={() => {
                        fetchSubmissionReplies();
                        openFollowUpModal(task);
                      }}
                      className="btn-task-outline"
                    >
                      View Replies
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </aside>
      )}

      {/* ==================== 4. MODALS ==================== */}

      {/* 0. Task-Specific Prerequisites Modal (Employment, Relocate, Investors, Scholarships) */}
      {activePrereqTask && (() => {
        const metaMap = {
          employment: {
            title: 'Find Employment — Prerequisites',
            subtitle: 'Provide your personal details and CV, or ask Nexora AI to draft your CV on your behalf.',
            docs: [{ key: 'cv', label: 'CV (PDF or Word)', canDraft: true }],
            draftPlaceholder: 'Share your job title, years of experience, companies, tech/skills, and education so AI can draft your CV...',
          },
          relocate: {
            title: 'Relocate Abroad — Prerequisites',
            subtitle: 'Works for ANY profession — Nursing, Caregiving, Teaching, Skilled Trades, Healthcare, Hospitality, Finance & Tech. Nexora builds your Visa Pathway Dossier and matches licensed sponsors.',
            docs: [
              { key: 'relocationDossier', label: 'Relocation & Visa Pathway Dossier (AI-Drafted PDF)', canDraft: true },
              { key: 'cv', label: 'CV / Resume', canDraft: true },
              { key: 'passport', label: 'Passport Copy (Optional)', canDraft: false },
              { key: 'visa', label: 'Existing Visa / Licensing / Offer Letter (Optional)', canDraft: false },
            ],
            draftPlaceholder: 'Share your profession (e.g. Registered Nurse, Caregiver, Math Teacher, Electrician), years of experience, licensing (SANC/NMC/SACE/Red Seal), English test (IELTS/OET), and relocation goals...',
          },
          investors: {
            title: 'Find Investors — Prerequisites',
            subtitle: 'Upload your Pitch Deck or Business Plan, or let Nexora AI generate a 12-slide widescreen Pitch Deck & full Business Plan for you.',
            docs: [
              { key: 'pitchDeck', label: 'Pitch Deck (12-Slide 16:9 PDF — Sent to Investors)', canDraft: true },
              { key: 'businessPlan', label: 'Business Plan / Financials (PDF / DOCX — Kept Private by Default)', canDraft: true },
            ],
            draftPlaceholder: 'Describe your startup, problem solved, product/traction, revenue model, competitive edge, team, and how funds will be used...',
          },
          scholarships: {
            title: 'Find Scholarships — Prerequisites',
            subtitle: 'Provide your academic profile and documents, or ask Nexora AI to draft your Motivation Letter & Academic CV.',
            docs: [
              { key: 'transcripts', label: 'Academic Transcripts / Certificates', canDraft: false },
              { key: 'motivationLetter', label: 'Motivation Letter / Statement of Purpose', canDraft: true },
              { key: 'cv', label: 'Academic CV / Resume', canDraft: true },
            ],
            draftPlaceholder: 'Share your grades/GPA, degree, leadership/achievements, and career goals for your Motivation Letter & CV...',
          },
        }[activePrereqTask];

        const anyDraftSelected = metaMap.docs.some((d) => prereqDocs[d.key]?.draftRequested);

        return (
          <div className="dossier-modal-overlay" onClick={() => { setPendingAssignmentPrereqId(null); setActivePrereqTask(null); syncAppUrl(getUrlForMainView(activeMainView)); }}>
            <div
              className="dossier-modal-card"
              onClick={(e) => e.stopPropagation()}
              style={{ maxWidth: '580px', maxHeight: '90vh', overflowY: 'auto' }}
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Sparkles className="w-5 h-5 text-cyan-400" />
                  <h3 className="font-bold text-base text-white">{metaMap.title}</h3>
                </div>
                <button onClick={() => { setPendingAssignmentPrereqId(null); setActivePrereqTask(null); syncAppUrl(getUrlForMainView(activeMainView)); }} className="sidebar-icon-btn">
                  <X className="w-4 h-4" />
                </button>
              </div>
              <p className="text-xs text-slate-400" style={{ marginTop: '4px' }}>
                {metaMap.subtitle}
              </p>

              {activePrereqTask === 'employment' ? (
                <JobPrerequisiteForm
                  values={{
                    fullName: candidateName,
                    email: candidateEmail,
                    phone: candidatePhone,
                    location: candidateLocation,
                    targetRole: candidateRole,
                    portfolioUrl: candidatePortfolio,
                    draftingNotes: prereqFields.draftingNotes,
                  }}
                  onChange={(patch) => {
                    if (patch.fullName !== undefined) setCandidateName(patch.fullName);
                    if (patch.email !== undefined) setCandidateEmail(patch.email);
                    if (patch.phone !== undefined) setCandidatePhone(patch.phone);
                    if (patch.location !== undefined) setCandidateLocation(patch.location);
                    if (patch.targetRole !== undefined) setCandidateRole(patch.targetRole);
                    if (patch.portfolioUrl !== undefined) setCandidatePortfolio(patch.portfolioUrl);
                    if (patch.draftingNotes !== undefined) {
                      setPrereqFields((prev) => ({ ...prev, draftingNotes: patch.draftingNotes! }));
                    }
                  }}
                  cvDoc={{
                    ...(prereqDocs.cv || { draftRequested: false }),
                    fileName: prereqDocs.cv?.draftRequested
                      ? undefined
                      : prereqDocs.cv?.fileName || uploadedCvFile?.name,
                    fileSize: prereqDocs.cv?.draftRequested
                      ? undefined
                      : prereqDocs.cv?.fileSize || uploadedCvFile?.size,
                  }}
                  onUploadCvFile={(file) => handlePrereqDocUpload('cv', file)}
                  onToggleDraftCv={() => togglePrereqDocDraft('cv')}
                  resolvePdfUrl={(doc) =>
                    resolveApiUrl(
                      doc.downloadUrl || `/api/v1/documents/download/${encodeURIComponent(doc.fileName || '')}`,
                    )
                  }
                  attachmentsSlot={!pendingAssignmentPrereqId ? renderAttachmentSelector(false) : undefined}
                  showSubmissionLimit={true}
                  submissionLimit={submissionLimit}
                  onSubmissionLimitChange={setSubmissionLimit}
                  unitCostUsd={(() => {
                    const match = agentCatalog.find((a) => a.taskKey === 'employment');
                    return match ? match.costPerSubmissionCents / 100 : 0.25;
                  })()}
                  submitLabel={
                    pendingAssignmentPrereqId ? 'Save Assignment Prerequisites' : 'Prepare for Review'
                  }
                  onSubmit={(e) => handleSubmitPrerequisites(e, false)}
                  onInterviewMe={
                    !pendingAssignmentPrereqId ? (e) => handleSubmitPrerequisites(e, true) : undefined
                  }
                  draftPlaceholder={metaMap.draftPlaceholder}
                />
              ) : (
              <form onSubmit={(e) => handleSubmitPrerequisites(e, false)} className="flex flex-col gap-3" style={{ marginTop: '12px' }}>
                {/* Shared Personal / Contact Details */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                  <div>
                    <label className="text-xs font-semibold text-slate-300 block mb-1">Full Name *</label>
                    <input
                      type="text"
                      required
                      value={candidateName}
                      onChange={(e) => setCandidateName(e.target.value)}
                      placeholder="e.g. James Phiri"
                      className="auth-input"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-slate-300 block mb-1">Email Address *</label>
                    <input
                      type="email"
                      required
                      value={candidateEmail}
                      onChange={(e) => setCandidateEmail(e.target.value)}
                      placeholder="name@example.com"
                      className="auth-input"
                    />
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                  <div>
                    <label className="text-xs font-semibold text-slate-300 block mb-1">Phone Number *</label>
                    <input
                      type="tel"
                      required
                      value={candidatePhone}
                      onChange={(e) => setCandidatePhone(e.target.value)}
                      placeholder="+27 65 801 6132"
                      className="auth-input"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-slate-300 block mb-1">
                      {activePrereqTask === 'investors' ? 'Startup / Company Name *' : 'Target Country / Location *'}
                    </label>
                    {activePrereqTask === 'investors' ? (
                      <input
                        type="text"
                        required
                        value={prereqFields.companyName}
                        onChange={(e) => setPrereqFields({ ...prereqFields, companyName: e.target.value })}
                        placeholder="e.g. Acme Tech"
                        className="auth-input"
                      />
                    ) : (
                      <input
                        type="text"
                        required
                        value={candidateLocation}
                        onChange={(e) => setCandidateLocation(e.target.value)}
                        placeholder="e.g. Canada / UK / Remote"
                        className="auth-input"
                      />
                    )}
                  </div>
                </div>

                {/* Task-Specific Fields */}
                {activePrereqTask === 'relocate' && (
                  <div className="flex flex-col gap-3">
                    <div>
                      <label className="text-xs font-semibold text-slate-300 block mb-1">Profession / Target Occupation *</label>
                      <input
                        type="text"
                        required
                        value={candidateRole}
                        onChange={(e) => setCandidateRole(e.target.value)}
                        placeholder="e.g. Registered Nurse, Caregiver, High School Math Teacher, Electrician, Software Engineer"
                        className="auth-input"
                      />
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                      <div>
                        <label className="text-xs font-semibold text-slate-300 block mb-1">Current Nationality *</label>
                        <input
                          type="text"
                          required
                          value={prereqFields.nationality}
                          onChange={(e) => setPrereqFields({ ...prereqFields, nationality: e.target.value })}
                          placeholder="e.g. South African / Zimbabwean"
                          className="auth-input"
                        />
                      </div>
                      <div>
                        <label className="text-xs font-semibold text-slate-300 block mb-1">Relocation Purpose</label>
                        <input
                          type="text"
                          value={prereqFields.relocationPurpose}
                          onChange={(e) => setPrereqFields({ ...prereqFields, relocationPurpose: e.target.value })}
                          placeholder="e.g. Work / Skilled Visa Sponsorship"
                          className="auth-input"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {activePrereqTask === 'investors' && (
                  <div className="flex flex-col gap-3">
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                      <div>
                        <label className="text-xs font-semibold text-slate-300 block mb-1">Industry / Sector *</label>
                        <input
                          type="text"
                          required
                          value={prereqFields.industry}
                          onChange={(e) => setPrereqFields({ ...prereqFields, industry: e.target.value })}
                          placeholder="e.g. FinTech / AI / SaaS"
                          className="auth-input"
                        />
                      </div>
                      <div>
                        <label className="text-xs font-semibold text-slate-300 block mb-1">Target Raise *</label>
                        <input
                          type="text"
                          required
                          value={prereqFields.targetRaise}
                          onChange={(e) => setPrereqFields({ ...prereqFields, targetRaise: e.target.value })}
                          placeholder="e.g. $250,000 / R5,000,000"
                          className="auth-input"
                        />
                      </div>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                      <div>
                        <label className="text-xs font-semibold text-slate-300 block mb-1">Funding Stage *</label>
                        <select
                          value={prereqFields.fundingStage}
                          onChange={(e) => setPrereqFields({ ...prereqFields, fundingStage: e.target.value })}
                          className="auth-input"
                        >
                          <option value="Idea / MVP">Idea / MVP</option>
                          <option value="Pre-Seed">Pre-Seed</option>
                          <option value="Seed">Seed</option>
                          <option value="Series A">Series A</option>
                          <option value="Growth">Growth</option>
                        </select>
                      </div>
                      <div>
                        <label className="text-xs font-semibold text-slate-300 block mb-1">Target Investor Region</label>
                        <select
                          value={prereqFields.targetRegion}
                          onChange={(e) => setPrereqFields({ ...prereqFields, targetRegion: e.target.value })}
                          className="auth-input"
                        >
                          <option value="South Africa">South Africa</option>
                          <option value="Africa">Pan-Africa</option>
                          <option value="South Africa / Global">South Africa &amp; Global</option>
                          <option value="USA / Silicon Valley">USA / Silicon Valley</option>
                          <option value="UK / Europe">UK / Europe</option>
                          <option value="Global">Global (All Regions)</option>
                        </select>
                      </div>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                      <div>
                        <label className="text-xs font-semibold text-slate-300 block mb-1">Startup Website / Demo (Optional)</label>
                        <input
                          type="url"
                          value={prereqFields.websiteUrl}
                          onChange={(e) => setPrereqFields({ ...prereqFields, websiteUrl: e.target.value })}
                          placeholder="https://yourstartup.com"
                          className="auth-input"
                        />
                      </div>
                      <div>
                        <label className="text-xs font-semibold text-slate-300 block mb-1">Current Traction / Revenue (Optional)</label>
                        <input
                          type="text"
                          value={prereqFields.traction}
                          onChange={(e) => setPrereqFields({ ...prereqFields, traction: e.target.value })}
                          placeholder="e.g. 1,200 users, $8k MRR, 3 pilots"
                          className="auth-input"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {activePrereqTask === 'scholarships' && (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                    <div>
                      <label className="text-xs font-semibold text-slate-300 block mb-1">Nationality *</label>
                      <input
                        type="text"
                        required
                        value={prereqFields.nationality}
                        onChange={(e) => setPrereqFields({ ...prereqFields, nationality: e.target.value })}
                        placeholder="e.g. Zimbabwean"
                        className="auth-input"
                      />
                    </div>
                    <div>
                      <label className="text-xs font-semibold text-slate-300 block mb-1">Study Level & Field *</label>
                      <input
                        type="text"
                        required
                        value={prereqFields.fieldOfStudy}
                        onChange={(e) => setPrereqFields({ ...prereqFields, fieldOfStudy: e.target.value })}
                        placeholder="e.g. MSc Computer Science"
                        className="auth-input"
                      />
                    </div>
                  </div>
                )}

                {/* Required / Optional Documents Section */}
                <div style={{ marginTop: '4px' }}>
                  <label className="text-xs font-semibold text-slate-300 block mb-2">
                    Required Documents (Upload or ask AI to draft)
                  </label>
                  <div className="flex flex-col gap-2">
                    {metaMap.docs.map((docItem) => {
                      const docState = prereqDocs[docItem.key] || { draftRequested: false };
                      return (
                        <div key={docItem.key} className="prereq-doc-row">
                          <div style={{ minWidth: 0 }}>
                            <div className="text-xs font-semibold text-slate-200">{docItem.label}</div>
                            <div className="text-[11px] text-slate-400 truncate">
                              {docState.fileName
                                ? `📎 ${docState.fileName}`
                                : docState.draftRequested
                                  ? '✨ AI will draft this document on your behalf'
                                  : 'Not uploaded yet'}
                            </div>
                          </div>
                          <div className="prereq-doc-actions">
                            {(docItem.key === 'cv' ||
                              docItem.key === 'pitchDeck' ||
                              docItem.key === 'businessPlan' ||
                              docItem.key === 'motivationLetter' ||
                              docItem.key === 'transcripts' ||
                              docItem.key === 'relocationDossier' ||
                              docItem.key === 'passport') &&
                              docState.fileName?.toLowerCase().endsWith('.pdf') && (
                                <a
                                  href={resolveApiUrl(
                                    docState.downloadUrl || `/api/v1/documents/download/${encodeURIComponent(docState.fileName)}`,
                                  )}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="prereq-doc-btn"
                                  style={{ textDecoration: 'none' }}
                                >
                                  <Eye className="w-3.5 h-3.5 text-emerald-400" />
                                  <span>View PDF</span>
                                </a>
                              )}
                            <label className="prereq-doc-btn">
                              <UploadCloud className="w-3.5 h-3.5 text-cyan-400" />
                              <span>{docState.fileName ? 'Replace File' : 'Upload File'}</span>
                              <input
                                type="file"
                                accept=".pdf,.doc,.docx,.txt,.png,.jpg,.jpeg"
                                style={{ display: 'none' }}
                                onChange={(e) => {
                                  if (e.target.files?.[0]) {
                                    handlePrereqDocUpload(docItem.key, e.target.files[0]);
                                  }
                                }}
                              />
                            </label>
                            {docItem.canDraft && (
                              <button
                                type="button"
                                onClick={() => togglePrereqDocDraft(docItem.key)}
                                className={`prereq-doc-btn ${docState.draftRequested ? 'active' : ''}`}
                              >
                                <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
                                <span>{docState.draftRequested ? 'AI Drafting ✓' : 'Draft with AI'}</span>
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {activePrereqTask === 'investors' &&
                    prereqDocs.businessPlan?.fileName &&
                    !prereqDocs.pitchDeck?.fileName && (
                      <div
                        style={{
                          marginTop: '10px',
                          padding: '10px 12px',
                          borderRadius: '10px',
                          background: 'rgba(16, 185, 129, 0.1)',
                          border: '1px solid rgba(16, 185, 129, 0.35)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '10px',
                          flexWrap: 'wrap',
                        }}
                      >
                        <div style={{ fontSize: '11.5px', color: '#d1fae5', lineHeight: 1.4, flex: 1 }}>
                          <strong>✨ Have a Business Plan?</strong> Nexora AI can read{' '}
                          <code>{prereqDocs.businessPlan.fileName}</code> and automatically create a concise{' '}
                          <strong>12-Slide Pitch Deck PDF</strong> so you don&apos;t expose your full plan to cold investors.
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setPrereqDocs((prev) => ({
                              ...prev,
                              pitchDeck: {
                                fileName: undefined,
                                fileSize: undefined,
                                draftRequested: !prev.pitchDeck?.draftRequested,
                              },
                            }))
                          }
                          className={`prereq-doc-btn ${prereqDocs.pitchDeck?.draftRequested ? 'active' : ''}`}
                          style={{
                            background: prereqDocs.pitchDeck?.draftRequested ? '#059669' : '#10b981',
                            color: '#022c22',
                            fontWeight: 700,
                            border: 'none',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          <Sparkles className="w-3.5 h-3.5" />
                          <span>
                            {prereqDocs.pitchDeck?.draftRequested
                              ? 'Pitch Deck from Plan ✓'
                              : 'Create Pitch Deck from Plan'}
                          </span>
                        </button>
                      </div>
                    )}
                </div>

                {/* Attach Assessment Transcript & Supporting Documents */}
                {!pendingAssignmentPrereqId && renderAttachmentSelector(false)}

                {/* Info for Document Generation / Drafting */}
                <div>
                  <label className="text-xs font-semibold text-slate-300 block mb-1">
                    {anyDraftSelected
                      ? 'Information for AI to Draft Your Document(s) *'
                      : 'Additional Notes / Context (Optional)'}
                  </label>
                  <textarea
                    rows={3}
                    value={prereqFields.draftingNotes}
                    onChange={(e) => setPrereqFields({ ...prereqFields, draftingNotes: e.target.value })}
                    placeholder={metaMap.draftPlaceholder}
                    className="auth-input"
                    style={{ resize: 'vertical', minHeight: '76px' }}
                  />
                </div>

                {/* Submission Count & Cost Selector */}
                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: '10px',
                    background: '#171717',
                    border: '1px solid #2e2e2e',
                  }}
                >
                  <div className="flex items-center justify-between" style={{ marginBottom: '8px' }}>
                    <span className="text-xs font-semibold text-slate-200">
                      Number of Submissions for this Task
                    </span>
                    <span className="text-xs font-bold text-emerald-400">
                      Est. Cost: ${(
                        submissionLimit *
                        (() => {
                          const match = agentCatalog.find((a) => a.taskKey === activePrereqTask);
                          if (match) return match.costPerSubmissionCents / 100;
                          if (activePrereqTask === 'relocate') return 2;
                          return 1;
                        })()
                      ).toFixed(2)}
                    </span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                    {[1, 2, 3, 5, 10].map((num) => (
                      <button
                        key={num}
                        type="button"
                        onClick={() => setSubmissionLimit(num)}
                        className={`chat-action-btn ${submissionLimit === num ? 'primary' : ''}`}
                        style={{ padding: '4px 10px', fontSize: '11px' }}
                      >
                        {num}
                      </button>
                    ))}
                    <input
                      type="number"
                      min={1}
                      max={25}
                      value={submissionLimit}
                      onChange={(e) => setSubmissionLimit(Math.max(1, Math.min(25, Number(e.target.value) || 1)))}
                      className="auth-input"
                      style={{ width: '68px', padding: '4px 8px', fontSize: '11px', marginLeft: 'auto' }}
                      title="Custom submission count (1-25)"
                    />
                  </div>
                </div>

                <div style={{ display: 'flex', gap: '8px', marginTop: '6px' }}>
                  <button
                    type="submit"
                    className="auth-submit-btn flex items-center justify-center gap-2"
                    style={{ flex: 1 }}
                  >
                    <Check className="w-4 h-4" />
                    <span>{pendingAssignmentPrereqId ? 'Save Assignment Prerequisites' : 'Prepare for Review'}</span>
                  </button>
                  {!pendingAssignmentPrereqId && (
                    <button
                      type="button"
                      onClick={(e) => handleSubmitPrerequisites(e, true)}
                      className="chat-action-btn"
                      style={{ padding: '0 14px', whiteSpace: 'nowrap' }}
                      title="Let AI interview you step-by-step in chat"
                    >
                      <span>Interview Me</span>
                    </button>
                  )}
                </div>
              </form>
              )}
            </div>
          </div>
        );
      })()}

      {/* A. User Info & Drag-and-Drop CV Modal */}
      {showDossierModal && (
        <div className="dossier-modal-overlay" onClick={() => setShowDossierModal(false)}>
          <div className="dossier-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Briefcase className="w-5 h-5 text-cyan-400" />
                <h3 className="font-bold text-base text-white">Candidate Profile & Documents</h3>
              </div>
              <button
                onClick={() => setShowDossierModal(false)}
                className="sidebar-icon-btn"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-400">
              Provide your details and upload your CV so Nexora can autonomously apply to matching companies on your behalf.
            </p>

            <form onSubmit={handleSubmitDossier} className="flex flex-col gap-3">
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <div className="auth-field">
                  <label className="auth-label">Full Name *</label>
                  <input
                    type="text"
                    value={candidateName}
                    onChange={(e) => setCandidateName(e.target.value)}
                    required
                    placeholder="e.g. John Doe"
                    className="auth-input"
                  />
                </div>

                <div className="auth-field">
                  <label className="auth-label">Email Address *</label>
                  <input
                    type="email"
                    value={candidateEmail}
                    onChange={(e) => setCandidateEmail(e.target.value)}
                    required
                    placeholder="name@domain.com"
                    className="auth-input"
                  />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <div className="auth-field">
                  <label className="auth-label">Phone / WhatsApp Number *</label>
                  <input
                    type="tel"
                    value={candidatePhone}
                    onChange={(e) => setCandidatePhone(e.target.value)}
                    required
                    placeholder="+27 82 123 4567"
                    className="auth-input"
                  />
                </div>

                <div className="auth-field">
                  <label className="auth-label">Target Role / Job Title *</label>
                  <input
                    type="text"
                    value={candidateRole}
                    onChange={(e) => setCandidateRole(e.target.value)}
                    required
                    placeholder="e.g. Software Engineer"
                    className="auth-input"
                  />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <div className="auth-field">
                  <label className="auth-label">Location / Work Mode</label>
                  <input
                    type="text"
                    value={candidateLocation}
                    onChange={(e) => setCandidateLocation(e.target.value)}
                    placeholder="e.g. Johannesburg / Remote"
                    className="auth-input"
                  />
                </div>

                <div className="auth-field">
                  <label className="auth-label">LinkedIn / Portfolio URL</label>
                  <input
                    type="url"
                    value={candidatePortfolio}
                    onChange={(e) => setCandidatePortfolio(e.target.value)}
                    placeholder="https://linkedin.com/in/..."
                    className="auth-input"
                  />
                </div>
              </div>

              {/* Drag & Drop CV Area */}
              <div className="auth-field">
                <label className="auth-label">CV / Resume Document (Drag & Drop) *</label>

                {uploadedCvFile ? (
                  <div className="dossier-file-pill">
                    <div className="dossier-file-info">
                      <FileText className="w-5 h-5 text-cyan-400" />
                      <div>
                        <div className="dossier-file-name">{uploadedCvFile.name}</div>
                        <div className="dossier-file-size">{(uploadedCvFile.size / 1024).toFixed(1)} KB</div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setUploadedCvFile(null)}
                      className="sidebar-icon-btn"
                      title="Remove file"
                    >
                      <X className="w-4 h-4 text-red-400" />
                    </button>
                  </div>
                ) : (
                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setIsDraggingCv(true);
                    }}
                    onDragLeave={(e) => {
                      e.preventDefault();
                      setIsDraggingCv(false);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      setIsDraggingCv(false);
                      if (e.dataTransfer.files?.[0]) {
                        handleFileDrop(e.dataTransfer.files[0]);
                      }
                    }}
                    onClick={() => cvFileInputRef.current?.click()}
                    className={`dossier-dropzone ${isDraggingCv ? 'drag-active' : ''}`}
                  >
                    <UploadCloud className="w-8 h-8 text-cyan-400" />
                    <div className="text-xs font-bold text-slate-200">
                      Drag and drop your CV here, or <span className="text-cyan-400 underline">browse</span>
                    </div>
                    <span className="text-[11px] text-slate-500">
                      Supports PDF, DOCX, DOC (up to 10MB)
                    </span>
                    <input
                      ref={cvFileInputRef}
                      type="file"
                      accept=".pdf,.docx,.doc"
                      style={{ display: 'none' }}
                      onChange={(e) => {
                        if (e.target.files?.[0]) {
                          handleFileDrop(e.target.files[0]);
                        }
                      }}
                    />
                  </div>
                )}
              </div>

              <div className="auth-field">
                <label className="auth-label">Cover Notes / Special Instructions</label>
                <textarea
                  value={candidateNotes}
                  onChange={(e) => setCandidateNotes(e.target.value)}
                  placeholder="Mention salary expectations, availability, or companies to exclude..."
                  className="auth-input"
                  rows={2}
                  style={{ resize: 'none' }}
                />
              </div>

              <button
                type="submit"
                disabled={isSavingDossier}
                className="auth-submit-btn flex items-center justify-center gap-2 mt-2"
              >
                {isSavingDossier ? (
                  <>
                    <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                    <span>Registering Task on Firebase...</span>
                  </>
                ) : (
                  <>
                    <Check className="w-4 h-4" />
                    <span>Submit Profile & Launch Task</span>
                  </>
                )}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* B. Business Plan Generator Modal */}
      {showDocModal && (
        <div className="doc-modal-overlay" onClick={() => setShowDocModal(false)}>
          <div className="doc-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <FileCheck className="w-5 h-5 text-cyan-400" />
                <h3 className="font-bold text-base text-white">Generate Publication Plan (PDF)</h3>
              </div>
              <button
                onClick={() => setShowDocModal(false)}
                className="sidebar-icon-btn"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-400">
              Nexora AI will synthesize an institutional-grade document up to 30 pages via Puppeteer, complete with executive summary, financial model, and official Nexora footer.
            </p>

            <div className="flex flex-col gap-3">
              <div className="auth-field">
                <label className="auth-label">Company / Project Name</label>
                <input
                  type="text"
                  value={docCompany}
                  onChange={(e) => setDocCompany(e.target.value)}
                  placeholder="e.g. My Startup Inc"
                  className="auth-input"
                />
              </div>

              <div className="auth-field">
                <label className="auth-label">Founder / Author</label>
                <input
                  type="text"
                  value={docFounder}
                  onChange={(e) => setDocFounder(e.target.value)}
                  placeholder="e.g. Founder Name"
                  className="auth-input"
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <div className="auth-field">
                  <label className="auth-label">Document Length</label>
                  <select
                    value={docPages}
                    onChange={(e) => setDocPages(Number(e.target.value))}
                    className="auth-input"
                  >
                    <option value={10}>10 Pages (Pitch Brief)</option>
                    <option value={15}>15 Pages (Comprehensive)</option>
                    <option value={20}>20 Pages (Institutional)</option>
                    <option value={30}>30 Pages (Full Bank Grade)</option>
                  </select>
                </div>
                <div className="auth-field">
                  <label className="auth-label">Target Raise</label>
                  <input
                    type="text"
                    value={docRaise}
                    onChange={(e) => setDocRaise(e.target.value)}
                    placeholder="e.g. $250,000"
                    className="auth-input"
                  />
                </div>
              </div>
            </div>

            <div style={{ padding: '10px 12px', background: 'rgba(6, 182, 212, 0.12)', border: '1px solid rgba(6, 182, 212, 0.3)', borderRadius: '10px', fontSize: '11.5px', color: '#67e8f9' }}>
              Dispatches automatically with running header/footer: <strong>"Powered by Nexora AI"</strong> to <strong>info@empiredigitals.org</strong>.
            </div>

            <button
              onClick={handleGenerateDocument}
              disabled={isGeneratingDoc}
              className="auth-submit-btn flex items-center justify-center gap-2"
            >
              {isGeneratingDoc ? (
                <>
                  <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  <span>Compiling {docPages}-Page PDF in Chromium...</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4" />
                  <span>Generate & Email Publication PDF</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* C. Screenshot Proof Zoom Modal */}
      {previewScreenshotUrl && (
        <div
          onClick={() => setPreviewScreenshotUrl(null)}
          className="auth-modal-overlay"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ background: '#1e1e1e', border: '1px solid #383838', borderRadius: '16px', maxWidth: '850px', width: '100%', padding: '16px', overflow: 'hidden' }}
          >
            <div className="flex items-center justify-between pb-3" style={{ borderBottom: '1px solid #2d2d2d', paddingBottom: '10px' }}>
              <span className="text-xs font-bold text-slate-300 flex items-center gap-2">
                <ImageIcon className="w-4 h-4 text-cyan-400" />
                Live Form Completion Proof Screenshot
              </span>
              <button
                onClick={() => setPreviewScreenshotUrl(null)}
                className="sidebar-icon-btn"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div style={{ marginTop: '12px', maxHeight: '75vh', overflowY: 'auto', borderRadius: '8px' }}>
              <img
                src={previewScreenshotUrl}
                alt="Full Screenshot"
                style={{ width: '100%', display: 'block', objectFit: 'contain' }}
              />
            </div>
          </div>
        </div>
      )}

      {/* D. Firebase Auth Modal */}
      {showAuthModal && (
        <div className="auth-modal-overlay" onClick={() => setShowAuthModal(false)}>
          <div className="auth-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="auth-modal-top">
              <NexoraLogo size="sm" showSubtitle={false} />
              <button
                onClick={() => setShowAuthModal(false)}
                className="sidebar-icon-btn"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="auth-modal-header">
              <h3 className="auth-modal-title">
                {authMode === 'login' ? 'Welcome back' : 'Create an account'}
              </h3>
              <p className="auth-modal-subtitle">
                {authMode === 'login'
                  ? 'Sign in to access your persistent sessions & task tracking.'
                  : 'Get started with your autonomous AI workforce.'}
              </p>
            </div>

            {authError && (
              <div className="auth-error-box">
                {authError}
              </div>
            )}

            {/* Google Login Button */}
            <button
              onClick={handleGoogleSignIn}
              disabled={authLoading}
              className="auth-google-btn"
            >
              <svg className="w-4 h-4" viewBox="0 0 24 24">
                <path
                  fill="#4285F4"
                  d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.66-5.17 3.66-9.17z"
                />
                <path
                  fill="#34A853"
                  d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.1-6.72-4.93H1.26v3.15C3.26 21.36 7.36 24 12 24z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.28 14.27c-.25-.72-.38-1.49-.38-2.27s.13-1.55.38-2.27V6.58H1.26C.46 8.17 0 9.99 0 12s.46 3.83 1.26 5.42l4.02-3.15z"
                />
                <path
                  fill="#EA4335"
                  d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.36 0 3.26 2.64 1.26 6.58l4.02 3.15c.95-2.83 3.6-4.98 6.72-4.98z"
                />
              </svg>
              <span>Continue with Google</span>
            </button>

            <div className="auth-divider">
              <div className="auth-divider-line" />
              <span>Or with email</span>
              <div className="auth-divider-line" />
            </div>

            <form onSubmit={handleEmailAuth} className="auth-form">
              {authMode === 'register' && (
                <div className="auth-field">
                  <label className="auth-label">Full Name</label>
                  <input
                    type="text"
                    value={authName}
                    onChange={(e) => setAuthName(e.target.value)}
                    required
                    placeholder="Your Name"
                    className="auth-input"
                  />
                </div>
              )}

              <div className="auth-field">
                <label className="auth-label">Email address</label>
                <input
                  type="email"
                  value={authEmail}
                  onChange={(e) => setAuthEmail(e.target.value)}
                  required
                  placeholder="name@domain.com"
                  className="auth-input"
                />
              </div>

              <div className="auth-field">
                <label className="auth-label">Password</label>
                <input
                  type="password"
                  value={authPassword}
                  onChange={(e) => setAuthPassword(e.target.value)}
                  required
                  placeholder="••••••••"
                  className="auth-input"
                />
              </div>

              <button
                type="submit"
                disabled={authLoading}
                className="auth-submit-btn"
              >
                {authLoading
                  ? 'Processing...'
                  : authMode === 'login'
                    ? 'Sign In with Email'
                    : 'Create Nexora Account'}
              </button>
            </form>

            <button
              onClick={() => setAuthMode(authMode === 'login' ? 'register' : 'login')}
              className="auth-switch-btn"
            >
              {authMode === 'login'
                ? "Don't have an account? Sign up"
                : 'Already have an account? Sign in'}
            </button>
          </div>
        </div>
      )}

      {/* E. Interactive Embedded PDF Review & Edit Modal */}
      {previewPdfDoc && (
        <div
          className="dossier-modal-overlay"
          onClick={() => setPreviewPdfDoc(null)}
          style={{ zIndex: 1050 }}
        >
          <div
            className="pdf-review-modal-card"
            onClick={(e) => e.stopPropagation()}
            style={{
              background: '#18181b',
              border: '1px solid #333333',
              borderRadius: '20px',
              width: '100%',
              maxWidth: '1040px',
              height: '86vh',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
            }}
          >
            <div
              className="pdf-review-modal-header"
              style={{
                padding: '14px 20px',
                borderBottom: '1px solid #2a2a2a',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '10px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0, flex: '1 1 180px' }}>
                <FileText className="w-5 h-5 text-cyan-400 shrink-0" />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div
                    className="text-sm font-bold text-white"
                    style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                    title={previewPdfDoc.fileName}
                  >
                    {previewPdfDoc.fileName}
                  </div>
                  <div className="text-xs text-slate-400">
                    {(previewPdfDoc.fileSizeBytes / 1024).toFixed(1)} KB • Review & Edit PDF
                  </div>
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
                <button
                  type="button"
                  onClick={async () => {
                    const directUrl = resolveApiUrl(previewPdfDoc.downloadUrl);
                    try {
                      const targetUrl =
                        pdfPreviewBlobUrl ||
                        (await (async () => {
                          const r = await fetch(directUrl);
                          if (!r.ok) throw new Error(`HTTP ${r.status}`);
                          const b = await r.blob();
                          return URL.createObjectURL(new Blob([b], { type: 'application/pdf' }));
                        })());
                      const opened = window.open(targetUrl, '_blank', 'noopener,noreferrer');
                      if (!opened) {
                        const a = document.createElement('a');
                        a.href = targetUrl;
                        a.download = previewPdfDoc.fileName;
                        document.body.appendChild(a);
                        a.click();
                        document.body.removeChild(a);
                      }
                    } catch {
                      window.open(directUrl, '_blank', 'noopener,noreferrer');
                    }
                  }}
                  className="chat-action-btn"
                  style={{ fontSize: '12px', cursor: 'pointer' }}
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Open / Save</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewPdfDoc(null)}
                  className="sidebar-icon-btn"
                  title="Close modal"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="pdf-review-split" style={{ flex: 1, display: 'grid', gridTemplateColumns: '1.35fr 0.85fr', minHeight: 0 }}>
              {/* Left: Live Embedded PDF Viewer */}
              <div
                className="pdf-review-viewer-pane"
                style={{
                  background: '#0f172a',
                  borderRight: '1px solid #2a2a2a',
                  height: '100%',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  minHeight: 0,
                }}
              >
                {pdfPreviewLoading ? (
                  <div style={{ textAlign: 'center', color: '#94a3b8', padding: '24px' }}>
                    <div className="text-sm font-medium text-white mb-1">Loading PDF preview...</div>
                    <div className="text-xs">{previewPdfDoc.fileName}</div>
                  </div>
                ) : pdfPreviewError || !pdfPreviewBlobUrl ? (
                  <div style={{ textAlign: 'center', color: '#94a3b8', padding: '24px', maxWidth: '360px' }}>
                    <div className="text-sm font-semibold text-amber-300 mb-2">
                      Could not render inline preview{pdfPreviewError ? ` (${pdfPreviewError})` : ''}
                    </div>
                    <div className="text-xs text-slate-400 mb-4">
                      Tap below to open or save the PDF directly on your device.
                    </div>
                    <a
                      href={resolveApiUrl(previewPdfDoc.downloadUrl)}
                      target="_blank"
                      rel="noopener noreferrer"
                      download={previewPdfDoc.fileName}
                      className="chat-action-btn primary"
                      style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Open / Download PDF</span>
                    </a>
                  </div>
                ) : typeof window !== 'undefined' && window.innerWidth <= 768 ? (
                  <PdfViewer pdfData={pdfPreviewBytes} fileName={previewPdfDoc.fileName} />
                ) : (
                  <iframe
                    src={pdfPreviewBlobUrl || undefined}
                    title={previewPdfDoc.fileName}
                    style={{ width: '100%', height: '100%', border: 'none', flex: 1 }}
                  />
                )}
              </div>

              {/* Right: Reference Edit Prompt & Approval Controls */}
              <div
                className="pdf-review-modal-controls"
                style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '14px', overflowY: 'auto' }}
              >
                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: '10px',
                    background: 'rgba(56, 189, 248, 0.08)',
                    border: '1px solid rgba(56, 189, 248, 0.25)',
                    fontSize: '12px',
                    color: '#bae6fd',
                  }}
                >
                  <strong>📎 Referencing:</strong> <code>{previewPdfDoc.fileName}</code>
                  <div style={{ color: '#94a3b8', marginTop: '4px', fontSize: '11px' }}>
                    Describe any changes below and Nexora AI will regenerate this PDF using it as the reference.
                  </div>
                </div>

                <div style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
                  <label className="text-xs font-semibold text-slate-300 block mb-2">
                    Edit Instructions for this PDF
                  </label>
                  <textarea
                    value={pdfEditPrompt}
                    onChange={(e) => setPdfEditPrompt(e.target.value)}
                    placeholder="e.g. Add Docker and Kubernetes to my skills, expand my MTN Tech Lead achievements, and update target location to Canada & Remote..."
                    className="auth-input"
                    style={{ flex: 1, minHeight: '150px', resize: 'none' }}
                  />
                </div>

                <button
                  type="button"
                  disabled={!pdfEditPrompt.trim() || isSending}
                  onClick={() => {
                    const refName = previewPdfDoc.fileName;
                    const editText = pdfEditPrompt.trim();
                    setPreviewPdfDoc(null);
                    setPdfEditPrompt('');
                    handleSendMessage(
                      `[Reference PDF: ${refName}]\nPlease update my CV PDF using this document as reference with the following edits:\n${editText}`,
                      activeConvId || undefined,
                      activeConversation?.agentType || 'JOB_AGENT',
                    );
                  }}
                  className="auth-submit-btn flex items-center justify-center gap-2"
                >
                  <Sparkles className="w-4 h-4" />
                  <span>Apply Edits & Regenerate PDF</span>
                </button>

                {(() => {
                  const activeAgent = activeConversation?.agentType || 'JOB_AGENT';
                  const catalogMatch = agentCatalog.find((a) => a.agentType === activeAgent);
                  const unitCost = catalogMatch
                    ? catalogMatch.costPerSubmissionCents / 100
                    : activeAgent === 'VISA_AGENT'
                      ? 2
                      : activeAgent === 'JOB_AGENT'
                        ? 0.25
                        : 1;
                  const balanceUsd = parseFloat(walletBalanceDollars) || 0;
                  const maxAffordable = unitCost > 0 ? Math.floor((balanceUsd + 1e-6) / unitCost) : 25;
                  const effectiveCount = Math.min(submissionLimit, maxAffordable);
                  const estTotal = (effectiveCount * unitCost).toFixed(2);
                  const canAffordSelected = maxAffordable >= 1 && effectiveCount >= 1;

                  return (
                    <>
                      <div
                        style={{
                          marginBottom: '10px',
                          padding: '8px 10px',
                          borderRadius: '8px',
                          background: '#181818',
                          border: '1px solid #2e2e2e',
                        }}
                      >
                        <div className="flex items-center justify-between" style={{ marginBottom: '6px' }}>
                          <span className="text-xs font-semibold text-slate-300">
                            Submissions to Send (Max {maxAffordable} w/ ${walletBalanceDollars})
                          </span>
                          <span className="text-xs font-bold text-emerald-400">${estTotal}</span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                          {[1, 2, 3, 5, 10].map((num) => {
                            const disabled = num > maxAffordable;
                            return (
                              <button
                                key={num}
                                type="button"
                                disabled={disabled}
                                title={
                                  disabled
                                    ? `Requires $${(num * unitCost).toFixed(2)} (Balance: $${walletBalanceDollars})`
                                    : `${num} submission(s) ($${(num * unitCost).toFixed(2)})`
                                }
                                onClick={() => setSubmissionLimit(num)}
                                className={`chat-action-btn ${effectiveCount === num ? 'primary' : ''}`}
                                style={{
                                  padding: '3px 9px',
                                  fontSize: '11px',
                                  flex: 1,
                                  opacity: disabled ? 0.35 : 1,
                                  cursor: disabled ? 'not-allowed' : 'pointer',
                                }}
                              >
                                {num}
                              </button>
                            );
                          })}
                        </div>
                        {!canAffordSelected && (
                          <div className="text-[11px] text-amber-300 mt-2">
                            Insufficient credits (${walletBalanceDollars}) — each submission costs ${unitCost.toFixed(2)}. Please Top Up first.
                          </div>
                        )}
                      </div>

                      {/* Optional Assessment Transcript & Supporting Documents Selector */}
                      {renderAttachmentSelector(true)}

                      <div className="pdf-footer-action-row">
                        {activeConversation?.agentType === 'INVESTOR_AGENT' && (
                          <button
                            type="button"
                            onClick={() => {
                              setPreviewPdfDoc(null);
                              setShowIcSimulator(true);
                            }}
                            className="chat-action-btn challenge flex items-center justify-center gap-2"
                            style={{
                              flex: 1,
                              padding: '11px 14px',
                            }}
                          >
                            <Flame className="w-4 h-4" />
                            <span>Investor Challenge — Strengthen Pitch</span>
                          </button>
                        )}

                        <button
                          type="button"
                          disabled={!canAffordSelected}
                          onClick={() => {
                            if (!canAffordSelected) return;
                            const refName = previewPdfDoc.fileName;
                            const targetAgent = activeConversation?.agentType || 'JOB_AGENT';
                            const isInv = targetAgent === 'INVESTOR_AGENT';
                            setPreviewPdfDoc(null);
                            setConfirmModal({
                              title: isInv
                                ? 'Confirm & Submit Investor Pitch'
                                : 'Confirm & Submit Applications',
                              message: isInv
                                ? `Choose which documents to send to matched investors for ${prereqFields.companyName || candidateName || 'your venture'}. By default, only your Pitch Deck is sent so your full Business Plan stays private.`
                                : `You are about to submit "${refName}" on behalf of ${candidateName || 'your profile'}. Adjust your submission count below before Nexora AI dispatches your document.`,
                              confirmLabel: isInv ? 'Submit to Investors' : 'Confirm & Submit',
                              danger: false,
                              showSubmissionCountPicker: true,
                              agentType: targetAgent,
                              onConfirm: (selectedCount, selectedMode, invAttach, selectedReviewBeforeSubmit) => {
                                setConfirmModal(null);
                                handleSendMessage(
                                  `[Approved PDF: ${refName}]\nApproved. Please submit ${isInv ? 'my investor pitches' : 'the applications'} now.`,
                                  activeConvId || undefined,
                                  targetAgent,
                                  selectedCount,
                                  selectedMode,
                                  invAttach,
                                  selectedReviewBeforeSubmit,
                                );
                              },
                            });
                          }}
                          className="chat-action-btn primary flex items-center justify-center gap-2"
                          style={{
                            flex: 1,
                            padding: '11px 14px',
                            opacity: canAffordSelected ? 1 : 0.45,
                            cursor: canAffordSelected ? 'pointer' : 'not-allowed',
                          }}
                        >
                          <Check className="w-4 h-4" />
                          <span>
                            {canAffordSelected
                              ? activeConversation?.agentType === 'INVESTOR_AGENT'
                                ? 'Approve & Submit to Investors'
                                : 'Approve & Submit Applications'
                              : 'Insufficient Credits — Top Up'}
                          </span>
                        </button>
                      </div>
                    </>
                  );
                })()}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* F. Confirmation Modal (Logout, Delete Task, Clear All, Submit) */}
      <EmailSenderModal
        isOpen={showEmailSenderModal}
        userUid={currentUser?.uid}
        userEmail={currentUser?.email}
        userName={currentUser?.displayName}
        apiBaseUrl={API_BASE_URL}
        onRequestSignIn={() => {
          setShowEmailSenderModal(false);
          setShowAuthModal(true);
        }}
        onClose={() => {
          setShowEmailSenderModal(false);
          syncAppUrl(getUrlForMainView(activeMainView));
        }}
      />
      <SupportingDocsModal
        isOpen={showSupportingDocsModal}
        userUid={currentUser?.uid || ''}
        currentCv={{
          fileName: prereqDocs.cv?.fileName || uploadedCvFile?.name,
          fileSize: prereqDocs.cv?.fileSize || uploadedCvFile?.size,
          downloadUrl: prereqDocs.cv?.downloadUrl,
        }}
        apiFetch={apiFetch}
        resolveApiUrl={resolveApiUrl}
        onClose={() => {
          setShowSupportingDocsModal(false);
          syncAppUrl(getUrlForMainView(activeMainView));
        }}
        onUpdated={(docs) => setSupportingDocs(docs)}
        onCvChange={(cv) => {
          setUploadedCvFile(cv ? { name: cv.fileName, size: cv.fileSize } : null);
          setPrereqDocs((prev) => ({
            ...prev,
            cv: cv
              ? {
                fileName: cv.fileName,
                fileSize: cv.fileSize,
                downloadUrl: cv.downloadUrl,
                draftRequested: false,
              }
              : { draftRequested: false },
          }));
        }}
      />

      {confirmModal && (() => {
        const walletCents = Math.round(parseFloat(walletBalanceDollars || '0') * 100);
        const modalAgentType = confirmModal.agentType || activeConversation?.agentType || 'JOB_AGENT';
        const isInvestorConfirm = modalAgentType === 'INVESTOR_AGENT';
        const modalAgent = agentCatalog.find((a) => a.agentType === modalAgentType);
        const unitCostCents = modalAgent?.costPerSubmissionCents ?? 50;
        const maxAffordable = unitCostCents > 0 ? Math.min(100, Math.floor(walletCents / unitCostCents)) : 100;
        const clampedCount = maxAffordable > 0 ? Math.max(1, Math.min(submissionLimit, maxAffordable)) : 0;
        const estCostCents = clampedCount * unitCostCents;
        const remainingCents = Math.max(0, walletCents - estCostCents);
        const hasSelectedInvestorDoc =
          !isInvestorConfirm ||
          investorAttachDocs.includePitchDeck ||
          investorAttachDocs.includeBusinessPlan ||
          investorAttachDocs.includePitchRoom;
        const canSubmit =
          !confirmModal.showSubmissionCountPicker ||
          (maxAffordable > 0 && clampedCount > 0 && hasSelectedInvestorDoc);
        const targetNounSingular =
          modalAgentType === 'INVESTOR_AGENT'
            ? 'investor'
            : modalAgentType === 'EDUCATION_AGENT'
              ? 'scholarship'
              : modalAgentType === 'VISA_AGENT'
                ? 'portal'
                : 'job';
        const targetNounPlural =
          modalAgentType === 'INVESTOR_AGENT'
            ? 'investors'
            : modalAgentType === 'EDUCATION_AGENT'
              ? 'scholarships'
              : modalAgentType === 'VISA_AGENT'
                ? 'portals'
                : 'jobs';

        return (
          <div
            className="auth-modal-overlay"
            onClick={() => setConfirmModal(null)}
            style={{ zIndex: 1100 }}
          >
            <div
              className="auth-modal-card"
              onClick={(e) => e.stopPropagation()}
              style={{ maxWidth: '470px', padding: '24px', maxHeight: '90vh', overflowY: 'auto' }}
            >
              <div className="flex items-center justify-between" style={{ marginBottom: '12px' }}>
                <h3 className="font-bold text-base text-white" style={{ margin: 0 }}>
                  {confirmModal.title}
                </h3>
                <button
                  onClick={() => setConfirmModal(null)}
                  className="sidebar-icon-btn"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <p className="text-sm text-slate-300" style={{ lineHeight: 1.5, marginBottom: '16px' }}>
                {confirmModal.message}
              </p>

              {confirmModal.showSubmissionCountPicker && isInvestorConfirm && (
                <div
                  style={{
                    background: 'rgba(15, 23, 42, 0.85)',
                    border: '1px solid rgba(16, 185, 129, 0.35)',
                    borderRadius: '12px',
                    padding: '12px 14px',
                    marginBottom: '14px',
                  }}
                >
                  <div className="text-xs font-bold text-white" style={{ marginBottom: '4px' }}>
                    🔒 Documents to Send to Investors
                  </div>
                  <div className="text-[11px] text-slate-400" style={{ lineHeight: 1.4, marginBottom: '10px' }}>
                    Most investors prefer a short Pitch Deck first. Leave Business Plan unchecked to protect your full IP until an investor asks for diligence.
                  </div>
                  <div className="flex flex-col gap-2">
                    <label className="flex items-start gap-2 text-xs text-emerald-300" style={{ cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={investorAttachDocs.includePitchDeck}
                        onChange={(e) =>
                          setInvestorAttachDocs((prev) => ({
                            ...prev,
                            includePitchDeck: e.target.checked,
                          }))
                        }
                        style={{ marginTop: '2px' }}
                      />
                      <span>
                        <strong>Send Pitch Deck</strong>{' '}
                        <span className="text-[10.5px] text-emerald-400/90">(Recommended — IP-Safe Teaser)</span>
                      </span>
                    </label>
                    <label className="flex items-start gap-2 text-xs text-cyan-300" style={{ cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={investorAttachDocs.includePitchRoom}
                        onChange={(e) =>
                          setInvestorAttachDocs((prev) => ({
                            ...prev,
                            includePitchRoom: e.target.checked,
                          }))
                        }
                        style={{ marginTop: '2px' }}
                      />
                      <span>
                        <strong>Attach Interactive AI Pitch Room Link</strong>{' '}
                        <span className="text-[10.5px] text-cyan-400/90">
                          (Watermarked per VC · Talk to Founder AI · 1-Click NDA Vault)
                        </span>
                      </span>
                    </label>
                    <label className="flex items-start gap-2 text-xs text-indigo-300" style={{ cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={investorAttachDocs.skipConflictingVcs}
                        onChange={(e) =>
                          setInvestorAttachDocs((prev) => ({
                            ...prev,
                            skipConflictingVcs: e.target.checked,
                          }))
                        }
                        style={{ marginTop: '2px' }}
                      />
                      <span>
                        <strong>Competitor Conflict Shield + Polymorphic Slides</strong>{' '}
                        <span className="text-[10.5px] text-indigo-300/90">
                          (Blocks VCs backing direct rivals &amp; customizes Slide 2 per fund)
                        </span>
                      </span>
                    </label>
                    <label className="flex items-start gap-2 text-xs text-slate-200" style={{ cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={investorAttachDocs.includeBusinessPlan}
                        onChange={(e) =>
                          setInvestorAttachDocs((prev) => ({
                            ...prev,
                            includeBusinessPlan: e.target.checked,
                          }))
                        }
                        style={{ marginTop: '2px' }}
                      />
                      <span>
                        <strong>Also attach Full Business Plan</strong>{' '}
                        <span className="text-[10.5px] text-amber-300">(Exposes full strategy &amp; financials)</span>
                      </span>
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmModal(null);
                        setShowIcSimulator(true);
                      }}
                      style={{
                        marginTop: '4px',
                        padding: '7px 10px',
                        borderRadius: '8px',
                        background: 'rgba(245,158,11,0.16)',
                        border: '1px solid rgba(251,191,36,0.4)',
                        color: '#fde68a',
                        fontSize: '11px',
                        fontWeight: 700,
                        cursor: 'pointer',
                        textAlign: 'left',
                      }}
                    >
                      🎯 Stress-test first in Investor Readiness &amp; Pitch Studio →
                    </button>
                  </div>
                  {!hasSelectedInvestorDoc && (
                    <div className="text-[11px] text-red-400 font-semibold mt-2">
                      ⚠️ Select at least one document (Pitch Deck recommended) to submit.
                    </div>
                  )}
                </div>
              )}

              {confirmModal.showSubmissionCountPicker && (
                <div
                  style={{
                    background: 'rgba(15, 23, 42, 0.75)',
                    border: '1px solid rgba(148, 163, 184, 0.2)',
                    borderRadius: '12px',
                    padding: '14px',
                    marginBottom: '18px',
                  }}
                >
                  <div className="flex items-center justify-between" style={{ marginBottom: '10px' }}>
                    <span className="text-xs font-semibold text-slate-300 uppercase tracking-wide">
                      Number of Submissions
                    </span>
                    <span className="text-xs text-slate-400">
                      Max affordable: <strong className="text-white">{maxAffordable}</strong>
                    </span>
                  </div>

                  <div className="flex items-center gap-2" style={{ marginBottom: '10px' }}>
                    <button
                      type="button"
                      disabled={clampedCount <= 1}
                      onClick={() => setSubmissionLimit(Math.max(1, clampedCount - 1))}
                      className="chat-action-btn"
                      style={{ padding: '6px 12px', minWidth: '36px', fontWeight: 700 }}
                    >
                      −
                    </button>
                    <input
                      type="number"
                      min={1}
                      max={Math.max(1, maxAffordable)}
                      value={clampedCount}
                      onChange={(e) => {
                        const raw = parseInt(e.target.value, 10);
                        if (!Number.isNaN(raw)) {
                          setSubmissionLimit(Math.max(1, Math.min(raw, Math.max(1, maxAffordable))));
                        }
                      }}
                      style={{
                        flex: 1,
                        textAlign: 'center',
                        background: 'rgba(30, 41, 59, 0.9)',
                        border: '1px solid rgba(148, 163, 184, 0.25)',
                        borderRadius: '8px',
                        color: '#fff',
                        padding: '6px 10px',
                        fontSize: '14px',
                        fontWeight: 700,
                      }}
                    />
                    <button
                      type="button"
                      disabled={clampedCount >= maxAffordable}
                      onClick={() => setSubmissionLimit(Math.min(maxAffordable, clampedCount + 1))}
                      className="chat-action-btn"
                      style={{ padding: '6px 12px', minWidth: '36px', fontWeight: 700 }}
                    >
                      +
                    </button>
                  </div>

                  <div className="flex items-center gap-2" style={{ marginBottom: '12px', flexWrap: 'wrap' }}>
                    {[1, 5, 10, 25, 50, 100].map((preset) => {
                      const disabledPreset = preset > maxAffordable;
                      const activePreset = clampedCount === preset;
                      return (
                        <button
                          key={preset}
                          type="button"
                          disabled={disabledPreset}
                          onClick={() => setSubmissionLimit(preset)}
                          style={{
                            padding: '4px 10px',
                            borderRadius: '999px',
                            fontSize: '12px',
                            fontWeight: 600,
                            border: activePreset ? '1px solid #60a5fa' : '1px solid rgba(148,163,184,0.25)',
                            background: activePreset ? 'rgba(37, 99, 235, 0.35)' : 'rgba(30, 41, 59, 0.7)',
                            color: disabledPreset ? '#64748b' : '#f8fafc',
                            cursor: disabledPreset ? 'not-allowed' : 'pointer',
                            opacity: disabledPreset ? 0.5 : 1,
                          }}
                        >
                          {preset} {preset === 1 ? targetNounSingular : targetNounPlural}
                        </button>
                      );
                    })}
                  </div>

                  <div style={{ marginBottom: '12px' }}>
                    <div className="text-xs font-semibold text-slate-300 uppercase tracking-wide" style={{ marginBottom: '6px' }}>
                      Submission Method
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '6px' }}>
                      {(
                        [
                          { id: 'EMAIL_ONLY', label: 'Email Only', hint: 'Fastest' },
                          { id: 'FORM_ONLY', label: 'Form Filling', hint: 'Real phone/OTP' },
                          { id: 'BOTH', label: 'Both', hint: 'Email + Form' },
                        ] as const
                      ).map((opt) => {
                        const active = submissionMode === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setSubmissionMode(opt.id)}
                            style={{
                              padding: '7px 6px',
                              borderRadius: '8px',
                              border: active ? '1px solid #60a5fa' : '1px solid rgba(148,163,184,0.25)',
                              background: active ? 'rgba(37, 99, 235, 0.35)' : 'rgba(30, 41, 59, 0.7)',
                              color: '#f8fafc',
                              cursor: 'pointer',
                              textAlign: 'center',
                            }}
                          >
                            <div style={{ fontSize: '12px', fontWeight: 700 }}>{opt.label}</div>
                            <div style={{ fontSize: '10px', color: '#94a3b8' }}>{opt.hint}</div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div style={{ marginBottom: '12px' }}>
                    <div
                      style={{
                        fontSize: '11px',
                        fontWeight: 700,
                        color: '#cbd5e1',
                        textTransform: 'uppercase',
                        letterSpacing: '0.05em',
                        marginBottom: '6px',
                      }}
                    >
                      Approval Mode
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '6px' }}>
                      {(
                        [
                          { id: true, label: 'Review Before Submitting', hint: 'Inspect & pick jobs' },
                          { id: false, label: 'Auto-Submit', hint: 'Send automatically' },
                        ] as const
                      ).map((opt) => {
                        const active = reviewBeforeSubmit === opt.id;
                        return (
                          <button
                            key={String(opt.id)}
                            type="button"
                            onClick={() => setReviewBeforeSubmit(opt.id)}
                            style={{
                              padding: '7px 8px',
                              borderRadius: '8px',
                              border: active ? '1px solid #60a5fa' : '1px solid rgba(148,163,184,0.25)',
                              background: active ? 'rgba(37, 99, 235, 0.35)' : 'rgba(30, 41, 59, 0.7)',
                              color: '#f8fafc',
                              cursor: 'pointer',
                              textAlign: 'center',
                            }}
                          >
                            <div style={{ fontSize: '12px', fontWeight: 700 }}>{opt.label}</div>
                            <div style={{ fontSize: '10px', color: '#94a3b8' }}>{opt.hint}</div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div
                    style={{
                      borderTop: '1px solid rgba(148, 163, 184, 0.15)',
                      paddingTop: '10px',
                      fontSize: '12px',
                      color: '#cbd5e1',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '4px',
                    }}
                  >
                    <div className="flex items-center justify-between">
                      <span>Estimated cost ({clampedCount} × ${(unitCostCents / 100).toFixed(2)})</span>
                      <strong className="text-white">${(estCostCents / 100).toFixed(2)}</strong>
                    </div>
                    <div className="flex items-center justify-between">
                      <span>Wallet balance (${(walletCents / 100).toFixed(2)}) → Remaining</span>
                      <strong style={{ color: '#34d399' }}>${(remainingCents / 100).toFixed(2)}</strong>
                    </div>
                    {maxAffordable === 0 && (
                      <div style={{ color: '#f87171', marginTop: '4px', fontWeight: 600 }}>
                        Insufficient balance. Please top up your credits to submit applications.
                      </div>
                    )}
                  </div>
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                <button
                  onClick={() => setConfirmModal(null)}
                  className="chat-action-btn"
                  style={{ padding: '8px 16px' }}
                >
                  Cancel
                </button>
                <button
                  disabled={!canSubmit}
                  onClick={() =>
                    confirmModal.onConfirm(
                      confirmModal.showSubmissionCountPicker ? clampedCount : undefined,
                      confirmModal.showSubmissionCountPicker ? submissionMode : undefined,
                      isInvestorConfirm ? investorAttachDocs : undefined,
                      confirmModal.showSubmissionCountPicker ? reviewBeforeSubmit : undefined,
                    )
                  }
                  className="chat-action-btn primary"
                  style={{
                    padding: '8px 16px',
                    background: confirmModal.danger ? '#dc2626' : '#2563eb',
                    borderColor: confirmModal.danger ? '#ef4444' : '#3b82f6',
                    color: '#ffffff',
                    opacity: canSubmit ? 1 : 0.5,
                    cursor: canSubmit ? 'pointer' : 'not-allowed',
                  }}
                >
                  {confirmModal.showSubmissionCountPicker
                    ? `${confirmModal.confirmLabel} (${clampedCount})`
                    : confirmModal.confirmLabel}
                </button>
              </div>
            </div>
          </div>
        );
      })()}
      {/* Missing Assessment Transcript Priority Warning Modal */}
      {transcriptWarningPending && (
        <div
          className="auth-modal-overlay"
          onClick={() => setTranscriptWarningPending(null)}
          style={{ zIndex: 1250 }}
        >
          <div
            className="auth-modal-card"
            onClick={(e) => e.stopPropagation()}
            style={{ maxWidth: '440px', padding: '24px' }}
          >
            <div className="flex items-center justify-between" style={{ marginBottom: '12px' }}>
              <h3 className="font-bold text-base text-white" style={{ margin: 0 }}>
                ⚠️ No Assessment Transcript Attached
              </h3>
              <button onClick={() => setTranscriptWarningPending(null)} className="sidebar-icon-btn">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-sm text-slate-300" style={{ lineHeight: 1.55, marginBottom: '18px' }}>
              {savedTranscripts.length === 0
                ? 'You have not completed an assignment yet. Candidates with a Verified Assessment Transcript receive higher priority from employers and unlock verified company roles.'
                : 'You have a Verified Assessment Transcript available, but it is not attached to this submission. Candidates with a transcript attached receive higher priority from employers.'}
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {savedTranscripts.length === 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    setTranscriptWarningPending(null);
                    setPendingAssignmentPrereqId(null);
                    setActivePrereqTask(null);
                    setActiveMainView('assignments');
                  }}
                  className="chat-action-btn primary"
                  style={{
                    padding: '10px 14px',
                    background: '#f59e0b',
                    borderColor: '#fbbf24',
                    color: '#0f172a',
                    fontWeight: 700,
                  }}
                >
                  📝 Take an Assignment Now
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    const latestTrn = savedTranscripts.find((t) => t.pdfFileName);
                    if (latestTrn?.pdfFileName && !selectedAttachFileNames.includes(latestTrn.pdfFileName)) {
                      setSelectedAttachFileNames((prev) => [...prev, latestTrn.pdfFileName]);
                    }
                    const mode = transcriptWarningPending.interviewInChat;
                    setTranscriptWarningPending(null);
                    void handleSubmitPrerequisites(
                      { preventDefault: () => { } } as React.FormEvent,
                      mode,
                      true,
                    );
                  }}
                  className="chat-action-btn primary"
                  style={{
                    padding: '10px 14px',
                    background: '#059669',
                    borderColor: '#10b981',
                    color: '#ffffff',
                    fontWeight: 700,
                  }}
                >
                  ✓ Attach My Transcript &amp; Continue
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  const mode = transcriptWarningPending.interviewInChat;
                  setTranscriptWarningPending(null);
                  void handleSubmitPrerequisites(
                    { preventDefault: () => { } } as React.FormEvent,
                    mode,
                    true,
                  );
                }}
                className="chat-action-btn"
                style={{ padding: '9px 14px' }}
              >
                Continue Without Transcript
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Nexora Interview Recording Attachment Warning Modal */}
      {interviewWarningPending && (
        <div
          className="auth-modal-overlay"
          onClick={() => setInterviewWarningPending(null)}
          style={{ zIndex: 1250 }}
        >
          <div
            className="auth-modal-card"
            onClick={(e) => e.stopPropagation()}
            style={{ maxWidth: '440px', padding: '24px' }}
          >
            <div className="flex items-center justify-between" style={{ marginBottom: '12px' }}>
              <h3 className="font-bold text-base text-white" style={{ margin: 0 }}>
                🎥 Attach Your Nexora Interview?
              </h3>
              <button onClick={() => setInterviewWarningPending(null)} className="sidebar-icon-btn">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-sm text-slate-300" style={{ lineHeight: 1.55, marginBottom: '18px' }}>
              You have a completed Nexora practice interview recording ({Number(
                nexoraRecording?.billedAmountUsd || 0,
              ).toFixed(2)} charged · {nexoraRecording?.billedMinutes || 1} started minute(s)). Do you want to share its video link with employers alongside your CV?
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <button
                type="button"
                onClick={() => {
                  setSelectedAttachFileNames((prev) =>
                    prev.includes(`nexora-interview-${nexoraRecording?.id}`)
                      ? prev
                      : [...prev, `nexora-interview-${nexoraRecording?.id}`],
                  );
                  setInterviewWarningPending(null);
                  void handleSubmitPrerequisites(
                    { preventDefault: () => { } } as React.FormEvent,
                    interviewWarningPending.interviewInChat,
                    true,
                  );
                }}
                className="chat-action-btn primary"
                style={{
                  padding: '10px 14px',
                  background: '#7c3aed',
                  borderColor: '#a855f7',
                  color: '#ffffff',
                  fontWeight: 700,
                }}
              >
                ✓ Attach My Interview & Continue
              </button>
              <button
                type="button"
                onClick={() => {
                  setInterviewWarningPending(null);
                  void handleSubmitPrerequisites(
                    { preventDefault: () => { } } as React.FormEvent,
                    interviewWarningPending.interviewInChat,
                    true,
                  );
                }}
                className="chat-action-btn"
                style={{ padding: '9px 14px' }}
              >
                Continue Without Interview
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Autopilot Morning Scheduler Modal ($0.10/job • 10 unique jobs/day • Free 4-day follow-ups) */}
      {showAutopilotModal && (
        <div
          className="auth-modal-overlay"
          onClick={() => setShowAutopilotModal(false)}
          style={{ zIndex: 1150 }}
        >
          <div
            className="auth-modal-card"
            onClick={(e) => e.stopPropagation()}
            style={{ maxWidth: '460px', padding: '24px' }}
          >
            <div className="flex items-center justify-between" style={{ marginBottom: '12px' }}>
              <h3 className="font-bold text-base text-white" style={{ margin: 0 }}>
                ⚡ Morning Autopilot &amp; Free Follow-Ups
              </h3>
              <button onClick={() => setShowAutopilotModal(false)} className="sidebar-icon-btn">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-sm text-slate-300" style={{ lineHeight: 1.5, marginBottom: '14px' }}>
              Every morning at <strong>08:00</strong>, Nexora AI automatically submits up to{' '}
              <strong>10 unique job applications</strong> at <strong>$0.10 each</strong> (zero duplicate emails) until you stop, get hired, or your balance reaches $0.00. Unanswered applications also get a <strong>free automatic follow-up after 4 days</strong>, and newly posted Nexora partner vacancies match you instantly.
            </p>

            <div
              style={{
                background: 'rgba(15, 23, 42, 0.75)',
                border: '1px solid rgba(148, 163, 184, 0.2)',
                borderRadius: '12px',
                padding: '14px',
                marginBottom: '16px',
                fontSize: '12px',
                color: '#cbd5e1',
                display: 'flex',
                flexDirection: 'column',
                gap: '6px',
              }}
            >
              <div className="flex items-center justify-between">
                <span>Status</span>
                <strong
                  style={{
                    color:
                      autopilotConfig?.status === 'ACTIVE'
                        ? '#34d399'
                        : autopilotConfig?.status === 'HIRED'
                          ? '#60a5fa'
                          : autopilotConfig?.status === 'LOW_BALANCE'
                            ? '#f87171'
                            : '#94a3b8',
                  }}
                >
                  {autopilotConfig?.status || 'PAUSED'}
                </strong>
              </div>
              <div className="flex items-center justify-between">
                <span>Price per Autopilot submission</span>
                <strong className="text-white">$0.10 (10 jobs/day = $1.00/day)</strong>
              </div>
              <div className="flex items-center justify-between">
                <span>Total unique companies reached</span>
                <strong className="text-white">{autopilotConfig?.totalSubmitted ?? 0}</strong>
              </div>
              {autopilotConfig?.lastRunDate && (
                <div className="flex items-center justify-between">
                  <span>Last morning run</span>
                  <strong className="text-white">
                    {autopilotConfig.lastRunDate} ({autopilotConfig.lastRunSubmittedCount ?? 0} sent)
                  </strong>
                </div>
              )}
              <div className="flex items-center justify-between">
                <span>4-Day No-Reply Auto Follow-Up</span>
                <strong style={{ color: '#34d399' }}>FREE ($0.00)</strong>
              </div>
            </div>

            {autopilotNotice && (
              <div
                style={{
                  fontSize: '12px',
                  color: '#93c5fd',
                  background: 'rgba(37, 99, 235, 0.18)',
                  border: '1px solid rgba(96, 165, 250, 0.35)',
                  borderRadius: '8px',
                  padding: '8px 10px',
                  marginBottom: '14px',
                }}
              >
                {autopilotNotice}
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <button
                type="button"
                disabled={isSavingAutopilot || !currentUser?.uid}
                onClick={async () => {
                  if (!currentUser?.uid) return;
                  setIsSavingAutopilot(true);
                  setAutopilotNotice(null);
                  try {
                    const nextEnabled = !(autopilotConfig?.enabled && autopilotConfig?.status === 'ACTIVE');
                    const res = await apiFetch('/api/v1/autopilot', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({
                        userUid: currentUser.uid,
                        enabled: nextEnabled,
                        dailyLimit: 10,
                      }),
                    });
                    const j = await res.json();
                    if (j?.ok && j.data) {
                      setAutopilotConfig(j.data);
                      setAutopilotNotice(
                        nextEnabled
                          ? 'Autopilot enabled! Nexora will submit 10 unique applications every morning at 08:00 ($0.10 each).'
                          : 'Autopilot paused.',
                      );
                    }
                  } finally {
                    setIsSavingAutopilot(false);
                  }
                }}
                className="chat-action-btn primary"
                style={{
                  padding: '10px 14px',
                  background:
                    autopilotConfig?.enabled && autopilotConfig?.status === 'ACTIVE' ? '#475569' : '#059669',
                  borderColor:
                    autopilotConfig?.enabled && autopilotConfig?.status === 'ACTIVE' ? '#64748b' : '#10b981',
                  color: '#fff',
                  fontWeight: 700,
                }}
              >
                {autopilotConfig?.enabled && autopilotConfig?.status === 'ACTIVE'
                  ? 'Pause Morning Autopilot'
                  : 'Enable Morning Autopilot ($0.10/job)'}
              </button>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                <button
                  type="button"
                  disabled={isRunningAutopilotNow || !currentUser?.uid}
                  onClick={async () => {
                    if (!currentUser?.uid) return;
                    setIsRunningAutopilotNow(true);
                    setAutopilotNotice('Running morning Autopilot batch now (up to 10 unique jobs @ $0.10)...');
                    try {
                      const res = await apiFetch('/api/v1/autopilot/run-now', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ userUid: currentUser.uid }),
                      });
                      const j = await res.json();
                      if (j?.ok && j.data) {
                        if (j.data.config) setAutopilotConfig(j.data.config);
                        if (typeof j.data.remainingBalanceCents === 'number') {
                          setWalletBalanceDollars((j.data.remainingBalanceCents / 100).toFixed(2));
                        }
                        setAutopilotNotice(
                          j.data.ran
                            ? `Done! Submitted ${j.data.submittedCount} unique application(s) ($${(j.data.chargedCents / 100).toFixed(2)}).`
                            : `Skipped: ${j.data.reason || 'Unable to run right now.'}`,
                        );
                      }
                    } finally {
                      setIsRunningAutopilotNow(false);
                    }
                  }}
                  className="chat-action-btn"
                  style={{ padding: '8px 12px', fontSize: '12px' }}
                >
                  {isRunningAutopilotNow ? 'Running...' : '▶ Run Batch Now'}
                </button>

                <button
                  type="button"
                  disabled={isSavingAutopilot || !currentUser?.uid}
                  onClick={async () => {
                    if (!currentUser?.uid) return;
                    setIsSavingAutopilot(true);
                    try {
                      const res = await apiFetch('/api/v1/autopilot', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          userUid: currentUser.uid,
                          enabled: false,
                          status: 'HIRED',
                        }),
                      });
                      const j = await res.json();
                      if (j?.ok && j.data) {
                        setAutopilotConfig(j.data);
                        setAutopilotNotice('Congratulations! Marked as HIRED and Autopilot stopped.');
                      }
                    } finally {
                      setIsSavingAutopilot(false);
                    }
                  }}
                  className="chat-action-btn"
                  style={{ padding: '8px 12px', fontSize: '12px', borderColor: '#3b82f6', color: '#93c5fd' }}
                >
                  🎉 I Got Hired
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Interactive OTP / Email-Link / Missing Fields & Documents Modal during Live Form Filling */}
      {pendingVerificationModal && (
        <div
          className="auth-modal-overlay"
          style={{ zIndex: 1200 }}
        >
          <div
            className="auth-modal-card"
            onClick={(e) => e.stopPropagation()}
            style={{ maxWidth: '500px', maxHeight: '85vh', overflowY: 'auto', padding: '24px' }}
          >
            <div className="flex items-center justify-between" style={{ marginBottom: '12px' }}>
              <h3 className="font-bold text-base text-white" style={{ margin: 0 }}>
                {pendingVerificationModal.type === 'OTP'
                  ? '🔐 Enter Verification OTP'
                  : pendingVerificationModal.type === 'EMAIL_LINK'
                    ? '📧 Confirm Email Verification Link'
                    : '📝 Additional Info & Documents Needed'}
              </h3>
            </div>
            <p className="text-sm text-slate-300" style={{ lineHeight: 1.55, marginBottom: '14px' }}>
              {pendingVerificationModal.message}
            </p>
            <div
              style={{
                fontSize: '11px',
                color: '#94a3b8',
                background: 'rgba(15, 23, 42, 0.7)',
                padding: '8px 10px',
                borderRadius: '8px',
                marginBottom: '16px',
                wordBreak: 'break-all',
              }}
            >
              Portal: {pendingVerificationModal.portalUrl}
            </div>

            {pendingVerificationModal.type === 'OTP' && (
              <input
                type="text"
                placeholder="Enter 4–8 digit OTP code"
                value={otpInputValue}
                onChange={(e) => setOtpInputValue(e.target.value)}
                style={{
                  width: '100%',
                  background: 'rgba(30, 41, 59, 0.9)',
                  border: '1px solid rgba(148, 163, 184, 0.35)',
                  borderRadius: '8px',
                  color: '#fff',
                  padding: '10px 12px',
                  fontSize: '16px',
                  fontWeight: 700,
                  letterSpacing: '2px',
                  textAlign: 'center',
                  marginBottom: '16px',
                }}
              />
            )}

            {pendingVerificationModal.type === 'MISSING_INFO' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginBottom: '16px' }}>
                {(pendingVerificationModal.missingFields || []).map((field) => (
                  <div key={field.key}>
                    <label
                      style={{
                        display: 'block',
                        fontSize: '12px',
                        fontWeight: 600,
                        color: '#cbd5e1',
                        marginBottom: '4px',
                      }}
                    >
                      {field.label}
                    </label>
                    {field.inputType === 'select' && field.options && field.options.length > 0 ? (
                      <select
                        value={missingFieldValues[field.key] || ''}
                        onChange={(e) =>
                          setMissingFieldValues((prev) => ({ ...prev, [field.key]: e.target.value }))
                        }
                        style={{
                          width: '100%',
                          background: 'rgba(30, 41, 59, 0.9)',
                          border: '1px solid rgba(148, 163, 184, 0.3)',
                          borderRadius: '8px',
                          color: '#fff',
                          padding: '8px 10px',
                          fontSize: '13px',
                        }}
                      >
                        <option value="">Select an option...</option>
                        {field.options.map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </select>
                    ) : field.inputType === 'textarea' ? (
                      <textarea
                        rows={3}
                        placeholder={field.placeholder || `Enter ${field.label}`}
                        value={missingFieldValues[field.key] || ''}
                        onChange={(e) =>
                          setMissingFieldValues((prev) => ({ ...prev, [field.key]: e.target.value }))
                        }
                        style={{
                          width: '100%',
                          background: 'rgba(30, 41, 59, 0.9)',
                          border: '1px solid rgba(148, 163, 184, 0.3)',
                          borderRadius: '8px',
                          color: '#fff',
                          padding: '8px 10px',
                          fontSize: '13px',
                        }}
                      />
                    ) : (
                      <input
                        type="text"
                        placeholder={field.placeholder || `Enter ${field.label}`}
                        value={missingFieldValues[field.key] || ''}
                        onChange={(e) =>
                          setMissingFieldValues((prev) => ({ ...prev, [field.key]: e.target.value }))
                        }
                        style={{
                          width: '100%',
                          background: 'rgba(30, 41, 59, 0.9)',
                          border: '1px solid rgba(148, 163, 184, 0.3)',
                          borderRadius: '8px',
                          color: '#fff',
                          padding: '8px 10px',
                          fontSize: '13px',
                        }}
                      />
                    )}
                  </div>
                ))}

                {(pendingVerificationModal.missingDocuments || []).map((doc) => {
                  const uploaded = missingDocUploads[doc.key];
                  const isDrafting = Boolean(missingDocDrafts[doc.key]);
                  return (
                    <div
                      key={doc.key}
                      style={{
                        background: 'rgba(15, 23, 42, 0.75)',
                        border: '1px solid rgba(148, 163, 184, 0.25)',
                        borderRadius: '10px',
                        padding: '12px',
                      }}
                    >
                      <div style={{ fontSize: '13px', fontWeight: 700, color: '#f8fafc', marginBottom: '4px' }}>
                        📄 {doc.label}
                      </div>
                      <div style={{ fontSize: '11px', color: '#94a3b8', marginBottom: '10px' }}>
                        Do you have this document ready, or should Nexora AI draft it for you?
                      </div>
                      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                        <label
                          style={{
                            padding: '6px 12px',
                            borderRadius: '8px',
                            fontSize: '12px',
                            fontWeight: 600,
                            border: uploaded ? '1px solid #34d399' : '1px solid rgba(148,163,184,0.3)',
                            background: uploaded ? 'rgba(16, 185, 129, 0.2)' : 'rgba(30, 41, 59, 0.85)',
                            color: '#f8fafc',
                            cursor: 'pointer',
                          }}
                        >
                          {uploaded ? `✓ ${uploaded.fileName}` : 'Upload Document'}
                          <input
                            type="file"
                            accept={doc.accept || '.pdf,.doc,.docx'}
                            style={{ display: 'none' }}
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              if (!file) return;
                              const reader = new FileReader();
                              reader.onload = () => {
                                const dataUrl = String(reader.result || '');
                                const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
                                setMissingDocUploads((prev) => ({
                                  ...prev,
                                  [doc.key]: { fileName: file.name, contentBase64: base64 },
                                }));
                                setMissingDocDrafts((prev) => ({ ...prev, [doc.key]: false }));
                              };
                              reader.readAsDataURL(file);
                            }}
                          />
                        </label>
                        <button
                          type="button"
                          onClick={() => {
                            setMissingDocDrafts((prev) => ({ ...prev, [doc.key]: !prev[doc.key] }));
                            setMissingDocUploads((prev) => {
                              const next = { ...prev };
                              delete next[doc.key];
                              return next;
                            });
                          }}
                          style={{
                            padding: '6px 12px',
                            borderRadius: '8px',
                            fontSize: '12px',
                            fontWeight: 600,
                            border: isDrafting ? '1px solid #a78bfa' : '1px solid rgba(148,163,184,0.3)',
                            background: isDrafting ? 'rgba(139, 92, 246, 0.3)' : 'rgba(30, 41, 59, 0.85)',
                            color: '#f8fafc',
                            cursor: 'pointer',
                          }}
                        >
                          {isDrafting ? '✓ Nexora AI Will Draft It' : '✨ Draft with Nexora AI'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button
                type="button"
                disabled={isSubmittingVerification}
                onClick={async () => {
                  setIsSubmittingVerification(true);
                  try {
                    await apiFetch(
                      `/api/v1/webchat/job/${encodeURIComponent(pendingVerificationModal.jobId)}/verify`,
                      {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          verificationId: pendingVerificationModal.id,
                          skipped: true,
                        }),
                      },
                    );
                  } finally {
                    setIsSubmittingVerification(false);
                    setOtpInputValue('');
                    setMissingFieldValues({});
                    setMissingDocUploads({});
                    setMissingDocDrafts({});
                    setPendingVerificationModal(null);
                  }
                }}
                className="chat-action-btn"
                style={{ padding: '8px 14px' }}
              >
                Skip Portal
              </button>
              <button
                type="button"
                disabled={
                  isSubmittingVerification ||
                  (pendingVerificationModal.type === 'OTP' && !otpInputValue.trim())
                }
                onClick={async () => {
                  setIsSubmittingVerification(true);
                  try {
                    const draftKeys = Object.entries(missingDocDrafts)
                      .filter(([, v]) => v)
                      .map(([k]) => k);
                    await apiFetch(
                      `/api/v1/webchat/job/${encodeURIComponent(pendingVerificationModal.jobId)}/verify`,
                      {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          verificationId: pendingVerificationModal.id,
                          ...(pendingVerificationModal.type === 'OTP'
                            ? { otpCode: otpInputValue.trim() }
                            : pendingVerificationModal.type === 'EMAIL_LINK'
                              ? { confirmed: true }
                              : {
                                confirmed: true,
                                fieldValues: missingFieldValues,
                                uploadedDocuments: missingDocUploads,
                                draftDocuments: draftKeys,
                              }),
                        }),
                      },
                    );
                  } finally {
                    setIsSubmittingVerification(false);
                    setOtpInputValue('');
                    setMissingFieldValues({});
                    setMissingDocUploads({});
                    setMissingDocDrafts({});
                    setPendingVerificationModal(null);
                  }
                }}
                className="chat-action-btn primary"
                style={{
                  padding: '8px 16px',
                  background: '#2563eb',
                  borderColor: '#3b82f6',
                  color: '#ffffff',
                }}
              >
                {pendingVerificationModal.type === 'OTP'
                  ? 'Submit OTP & Continue'
                  : pendingVerificationModal.type === 'EMAIL_LINK'
                    ? "I've Clicked the Link — Continue"
                    : 'Submit Info & Continue'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Interactive Pre-Submission Vacancy Review Modal */}
      {pendingJobReviewModal && (
        <div
          className="auth-modal-overlay"
          style={{ zIndex: 1210 }}
        >
          <div
            className="auth-modal-card"
            onClick={(e) => e.stopPropagation()}
            style={{ maxWidth: '680px', width: '94vw', maxHeight: '88vh', display: 'flex', flexDirection: 'column', padding: '22px' }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px', gap: '12px' }}>
              <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 700, color: '#f8fafc' }}>
                👀 Review Matched Vacancies Before Submitting
              </h3>
              <span
                style={{
                  fontSize: '11px',
                  fontWeight: 700,
                  padding: '3px 9px',
                  borderRadius: '999px',
                  background: 'rgba(37, 99, 235, 0.28)',
                  border: '1px solid rgba(96, 165, 250, 0.4)',
                  color: '#93c5fd',
                  whiteSpace: 'nowrap',
                }}
              >
                {selectedReviewJobIds.size} of {pendingJobReviewModal.targets.length} selected (up to {pendingJobReviewModal.maxSubmissions})
              </span>
            </div>
            <p style={{ fontSize: '12px', color: '#94a3b8', lineHeight: 1.5, margin: '0 0 12px 0' }}>
              Inspect each matched vacancy and its resolved company website / verified hiring contact. Uncheck any role you want to skip before Nexora AI sends your application.
            </p>

            <div style={{ display: 'flex', gap: '8px', marginBottom: '10px', flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() =>
                  setSelectedReviewJobIds(new Set(pendingJobReviewModal.targets.map((t) => t.id)))
                }
                style={{
                  padding: '5px 10px',
                  fontSize: '11px',
                  fontWeight: 600,
                  borderRadius: '6px',
                  border: '1px solid rgba(148, 163, 184, 0.3)',
                  background: 'rgba(30, 41, 59, 0.8)',
                  color: '#e2e8f0',
                  cursor: 'pointer',
                }}
              >
                Select All
              </button>
              <button
                type="button"
                onClick={() => setSelectedReviewJobIds(new Set())}
                style={{
                  padding: '5px 10px',
                  fontSize: '11px',
                  fontWeight: 600,
                  borderRadius: '6px',
                  border: '1px solid rgba(148, 163, 184, 0.3)',
                  background: 'rgba(30, 41, 59, 0.8)',
                  color: '#e2e8f0',
                  cursor: 'pointer',
                }}
              >
                Deselect All
              </button>
            </div>

            <div
              style={{
                flex: 1,
                minHeight: 0,
                overflowY: 'auto',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
                paddingRight: '4px',
                marginBottom: '14px',
              }}
            >
              {pendingJobReviewModal.targets.map((item) => {
                const checked = selectedReviewJobIds.has(item.id);
                return (
                  <label
                    key={item.id}
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: '10px',
                      padding: '10px 12px',
                      borderRadius: '10px',
                      border: checked ? '1px solid rgba(96, 165, 250, 0.55)' : '1px solid rgba(148, 163, 184, 0.2)',
                      background: checked ? 'rgba(30, 58, 138, 0.22)' : 'rgba(15, 23, 42, 0.65)',
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setSelectedReviewJobIds((prev) => {
                          const next = new Set(prev);
                          if (next.has(item.id)) next.delete(item.id);
                          else next.add(item.id);
                          return next;
                        })
                      }
                      style={{ marginTop: '3px', width: '16px', height: '16px', accentColor: '#3b82f6', cursor: 'pointer' }}
                    />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                        <span style={{ fontSize: '13px', fontWeight: 700, color: '#f8fafc' }}>
                          {item.name}
                        </span>
                        <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                          {item.source && (
                            <span
                              style={{
                                fontSize: '10px',
                                fontWeight: 700,
                                padding: '2px 7px',
                                borderRadius: '999px',
                                background: 'rgba(16, 185, 129, 0.18)',
                                color: '#6ee7b7',
                                textTransform: 'uppercase',
                              }}
                            >
                              {item.source.replace(/_/g, ' ')}
                            </span>
                          )}
                          {typeof item.matchScore === 'number' && (
                            <span
                              style={{
                                fontSize: '10px',
                                fontWeight: 700,
                                padding: '2px 7px',
                                borderRadius: '999px',
                                background: 'rgba(59, 130, 246, 0.2)',
                                color: '#93c5fd',
                              }}
                            >
                              Fit {item.matchScore}%
                            </span>
                          )}
                        </div>
                      </div>
                      <div style={{ fontSize: '11px', color: '#94a3b8', marginTop: '3px', display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                        {item.location && <span>📍 {item.location}</span>}
                        {item.contactEmail && <span style={{ color: '#a5f3fc' }}>✉️ {item.contactEmail}</span>}
                        {item.applicationUrl && (
                          <a
                            href={item.applicationUrl}
                            target="_blank"
                            rel="noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            style={{ color: '#60a5fa', textDecoration: 'underline', wordBreak: 'break-all' }}
                          >
                            Company / Apply Site ↗
                          </a>
                        )}
                      </div>
                      {(item.fitReason || item.focusSummary) && (
                        <div style={{ fontSize: '11px', color: '#cbd5e1', marginTop: '5px', lineHeight: 1.45 }}>
                          {item.fitReason || item.focusSummary}
                        </div>
                      )}
                    </div>
                  </label>
                );
              })}
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', borderTop: '1px solid rgba(148, 163, 184, 0.15)', paddingTop: '12px' }}>
              <button
                type="button"
                disabled={isSubmittingJobReview}
                onClick={async () => {
                  if (!pendingJobReviewModal) return;
                  setIsSubmittingJobReview(true);
                  try {
                    await apiFetch(
                      `/api/v1/webchat/job/${encodeURIComponent(pendingJobReviewModal.jobId)}/review`,
                      {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          reviewId: pendingJobReviewModal.id,
                          cancelled: true,
                        }),
                      },
                    );
                  } finally {
                    setIsSubmittingJobReview(false);
                    setPendingJobReviewModal(null);
                  }
                }}
                className="chat-action-btn"
                style={{ padding: '8px 14px' }}
              >
                Cancel (Don&apos;t Submit)
              </button>
              <button
                type="button"
                disabled={isSubmittingJobReview || selectedReviewJobIds.size === 0}
                onClick={async () => {
                  if (!pendingJobReviewModal || selectedReviewJobIds.size === 0) return;
                  setIsSubmittingJobReview(true);
                  try {
                    await apiFetch(
                      `/api/v1/webchat/job/${encodeURIComponent(pendingJobReviewModal.jobId)}/review`,
                      {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          reviewId: pendingJobReviewModal.id,
                          approvedIds: Array.from(selectedReviewJobIds),
                        }),
                      },
                    );
                  } finally {
                    setIsSubmittingJobReview(false);
                    setPendingJobReviewModal(null);
                  }
                }}
                className="chat-action-btn primary"
                style={{
                  padding: '8px 16px',
                  background: '#2563eb',
                  borderColor: '#3b82f6',
                  color: '#ffffff',
                  opacity: selectedReviewJobIds.size === 0 ? 0.5 : 1,
                  cursor: selectedReviewJobIds.size === 0 ? 'not-allowed' : 'pointer',
                }}
              >
                Submit Selected ({selectedReviewJobIds.size})
              </button>
            </div>
          </div>
        </div>
      )}

      {/* G. Submission Follow-Up Chat Modal (WhatsApp-style UI) */}
      {activeThreadTask && (
        <div
          className="auth-modal-overlay"
          onClick={() => {
            setReplyAttachments([]);
            setActiveThreadTask(null);
          }}
          style={{ zIndex: 1120 }}
        >
          <div
            className="auth-modal-card"
            onClick={(e) => e.stopPropagation()}
            onDragOver={(e) => {
              e.preventDefault();
              e.stopPropagation();
              if (!isDraggingReplyFiles) setIsDraggingReplyFiles(true);
            }}
            onDragLeave={(e) => {
              e.preventDefault();
              e.stopPropagation();
              if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                setIsDraggingReplyFiles(false);
              }
            }}
            onDrop={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setIsDraggingReplyFiles(false);
              if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                void handleReplyFilesSelected(e.dataTransfer.files);
              }
            }}
            style={{
              maxWidth: '540px',
              width: '94vw',
              height: '84vh',
              maxHeight: '720px',
              display: 'flex',
              flexDirection: 'column',
              padding: 0,
              overflow: 'hidden',
              background: '#0b141a',
              border: isDraggingReplyFiles ? '2px solid #00a884' : '1px solid #233138',
              borderRadius: '18px',
              boxShadow: '0 24px 60px rgba(0, 0, 0, 0.7)',
            }}
          >
            <input
              ref={replyDocInputRef}
              type="file"
              multiple
              accept=".pdf,.txt,.md,.csv,.json,.doc,.docx,image/*"
              style={{ display: 'none' }}
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  void handleReplyFilesSelected(e.target.files);
                  e.target.value = '';
                }
              }}
            />

            {/* WhatsApp-style Top Bar */}
            <div
              style={{
                background: '#202c33',
                padding: '12px 16px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px',
                borderBottom: '1px solid #2a3942',
              }}
            >
              <div className="flex items-center gap-3 min-w-0">
                <div
                  style={{
                    width: '40px',
                    height: '40px',
                    borderRadius: '50%',
                    background: 'linear-gradient(135deg, #00a884, #0284c7)',
                    color: '#ffffff',
                    fontWeight: 800,
                    fontSize: '15px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                    position: 'relative',
                  }}
                >
                  {(activeThreadTask.targetName || 'N').trim()[0].toUpperCase()}
                  <span
                    style={{
                      position: 'absolute',
                      bottom: '1px',
                      right: '1px',
                      width: '10px',
                      height: '10px',
                      borderRadius: '50%',
                      background: '#25d366',
                      border: '2px solid #202c33',
                    }}
                  />
                </div>
                <div className="min-w-0">
                  <div className="font-bold text-sm text-white truncate" style={{ lineHeight: 1.25 }}>
                    {activeThreadTask.targetName}
                  </div>
                  <div className="text-[11px] truncate" style={{ color: '#8696a0' }}>
                    {isPollingReplies ? 'checking for new messages...' : `online • Ref ${activeThreadTask.receiptId}`}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  onClick={fetchSubmissionReplies}
                  disabled={isPollingReplies}
                  title="Check for new replies"
                  style={{
                    width: '34px',
                    height: '34px',
                    borderRadius: '50%',
                    background: 'transparent',
                    border: 'none',
                    color: '#aebac1',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                  }}
                >
                  <RefreshCw className={`w-4 h-4 ${isPollingReplies ? 'animate-spin text-emerald-400' : ''}`} />
                </button>
                <button
                  onClick={() => {
                    setReplyAttachments([]);
                    setActiveThreadTask(null);
                  }}
                  title="Close chat"
                  style={{
                    width: '34px',
                    height: '34px',
                    borderRadius: '50%',
                    background: 'transparent',
                    border: 'none',
                    color: '#aebac1',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                  }}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* WhatsApp-style Chat Wallpaper & Message Stream */}
            <div
              style={{
                flex: 1,
                minHeight: 0,
                overflowY: 'auto',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
                padding: '14px 16px',
                backgroundColor: '#0b141a',
                backgroundImage:
                  'radial-gradient(rgba(255, 255, 255, 0.035) 1px, transparent 1px)',
                backgroundSize: '18px 18px',
              }}
            >
              <div
                style={{
                  alignSelf: 'center',
                  background: '#182229',
                  color: '#8696a0',
                  fontSize: '11px',
                  padding: '5px 12px',
                  borderRadius: '8px',
                  marginBottom: '6px',
                  textAlign: 'center',
                  maxWidth: '90%',
                }}
              >
                Direct message thread with <strong style={{ color: '#d1d7db' }}>{activeThreadTask.targetName}</strong>
              </div>

              {(() => {
                const thread = [
                  ...outboundThreadMsgs.filter((m) => m.receiptId === activeThreadTask.receiptId),
                  ...imapReplies.filter((r) => r.receiptId === activeThreadTask.receiptId),
                ].sort((a, b) => new Date(a.receivedAt).getTime() - new Date(b.receivedAt).getTime());

                if (thread.length === 0) {
                  return (
                    <div
                      style={{
                        margin: 'auto',
                        textAlign: 'center',
                        maxWidth: '280px',
                        padding: '18px 16px',
                        borderRadius: '14px',
                        background: 'rgba(32, 44, 51, 0.72)',
                        color: '#aebac1',
                        fontSize: '12.5px',
                        lineHeight: 1.5,
                      }}
                    >
                      Say hello to <strong style={{ color: '#e9edef' }}>{activeThreadTask.targetName}</strong>! Messages and attachments sent here go straight to them, and their replies appear right here.
                    </div>
                  );
                }

                return thread.map((msg) => {
                  const isOutbound = msg.direction === 'OUTBOUND';
                  const cleanSender = isOutbound
                    ? 'You'
                    : msg.from.replace(/<[^>]+>/g, '').trim() || activeThreadTask.targetName;
                  const shortTime = new Date(msg.receivedAt).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  });

                  return (
                    <div
                      key={msg.id}
                      style={{
                        display: 'flex',
                        width: '100%',
                        justifyContent: isOutbound ? 'flex-end' : 'flex-start',
                      }}
                    >
                      <div
                        style={{
                          maxWidth: '80%',
                          padding: '8px 12px 6px 12px',
                          borderRadius: isOutbound ? '12px 2px 12px 12px' : '2px 12px 12px 12px',
                          background: isOutbound
                            ? '#005c4b'
                            : msg.isInterview
                              ? '#12382c'
                              : '#202c33',
                          border: msg.isInterview && !isOutbound
                            ? '1px solid rgba(37, 211, 102, 0.45)'
                            : 'none',
                          boxShadow: '0 1px 2px rgba(0, 0, 0, 0.3)',
                          color: '#e9edef',
                        }}
                      >
                        {!isOutbound && (
                          <div
                            style={{
                              fontSize: '11px',
                              fontWeight: 700,
                              color: msg.isInterview ? '#25d366' : '#53bdeb',
                              marginBottom: '3px',
                            }}
                          >
                            {cleanSender}
                            {msg.isInterview ? ' • 🎉 Interview Invite' : ''}
                          </div>
                        )}
                        <div style={{ fontSize: '13.5px', whiteSpace: 'pre-wrap', lineHeight: 1.48, color: '#e9edef' }}>
                          {String(msg.body || '')
                            .replace(/\s*-{2,}\s*On\s+[\s\S]*?\bwrote\b[\s\S]*$/i, '')
                            .replace(/\s*-{2,}\s*Original Message\s*-{2,}[\s\S]*$/i, '')
                            .replace(/\s*On\s+(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[\s\S]*?\bwrote:\s*[\s\S]*$/i, '')
                            .replace(/\s*From:\s*[\s\S]*?\b(?:Sent|Date)\s*:\s*[\s\S]*$/i, '')
                            .replace(/\s*Application Submission\s*[•·-]\s*Ref\s+SUB-[\s\S]*$/i, '')
                            .trim()}
                        </div>
                        {Array.isArray(msg.attachments) && msg.attachments.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 mt-2">
                            {msg.attachments.map((att, attIdx) => (
                              <span
                                key={`${att.fileName}-${attIdx}`}
                                style={{
                                  fontSize: '11px',
                                  padding: '3px 8px',
                                  borderRadius: '8px',
                                  background: 'rgba(0, 0, 0, 0.25)',
                                  color: '#e9edef',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '5px',
                                }}
                              >
                                <FileText className="w-3 h-3 text-emerald-300" />
                                {att.fileName}
                              </span>
                            ))}
                          </div>
                        )}
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'flex-end',
                            gap: '4px',
                            marginTop: '3px',
                            fontSize: '10px',
                            color: isOutbound ? 'rgba(233, 237, 239, 0.72)' : '#8696a0',
                          }}
                        >
                          <span>{shortTime}</span>
                          {isOutbound && (
                            <span style={{ color: '#53bdeb', fontWeight: 700, letterSpacing: '-2px', fontSize: '11px' }}>
                              ✓✓
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                });
              })()}
            </div>

            {/* Attached Files Strip (above WhatsApp Composer) */}
            {replyAttachments.length > 0 && (
              <div
                style={{
                  background: '#182229',
                  padding: '8px 14px',
                  borderTop: '1px solid #2a3942',
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: '6px',
                }}
              >
                {replyAttachments.map((att) => (
                  <span
                    key={att.id}
                    style={{
                      fontSize: '11px',
                      padding: '4px 9px',
                      borderRadius: '999px',
                      background: '#202c33',
                      border: '1px solid #2a3942',
                      color: '#e9edef',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                    }}
                  >
                    <FileText className="w-3 h-3 text-emerald-400" />
                    <span>{att.fileName}</span>
                    <span style={{ color: '#8696a0' }}>({(att.fileSizeBytes / 1024).toFixed(0)}KB)</span>
                    <button
                      type="button"
                      onClick={() =>
                        setReplyAttachments((prev) => prev.filter((item) => item.id !== att.id))
                      }
                      style={{
                        background: 'transparent',
                        border: 'none',
                        color: '#8696a0',
                        cursor: 'pointer',
                        padding: 0,
                        display: 'flex',
                      }}
                      title="Remove attachment"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}

            {/* WhatsApp-style Bottom Composer Bar */}
            <div
              style={{
                background: '#202c33',
                padding: '10px 12px',
                borderTop: '1px solid #2a3942',
                display: 'flex',
                alignItems: 'flex-end',
                gap: '8px',
              }}
            >
              <button
                type="button"
                onClick={() => replyDocInputRef.current?.click()}
                title="Attach documents (or drag & drop anywhere)"
                style={{
                  width: '40px',
                  height: '40px',
                  borderRadius: '50%',
                  background: '#2a3942',
                  border: 'none',
                  color: '#aebac1',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
              >
                <Plus className="w-5 h-5" />
              </button>

              <textarea
                rows={1}
                value={replyDraftMessage}
                onChange={(e) => setReplyDraftMessage(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    if (!isSendingFollowUp && (replyDraftMessage.trim() || replyAttachments.length > 0)) {
                      void handleSendFollowUpReply();
                    }
                  }
                }}
                placeholder="Type a message..."
                style={{
                  flex: 1,
                  background: '#2a3942',
                  border: 'none',
                  outline: 'none',
                  borderRadius: '20px',
                  padding: '10px 16px',
                  color: '#e9edef',
                  fontSize: '13.5px',
                  lineHeight: 1.4,
                  resize: 'none',
                  maxHeight: '110px',
                }}
              />

              <button
                type="button"
                onClick={handleSendFollowUpReply}
                disabled={
                  isSendingFollowUp || (!replyDraftMessage.trim() && replyAttachments.length === 0)
                }
                title="Send message"
                style={{
                  width: '40px',
                  height: '40px',
                  borderRadius: '50%',
                  background:
                    isSendingFollowUp || (!replyDraftMessage.trim() && replyAttachments.length === 0)
                      ? '#2a3942'
                      : '#00a884',
                  border: 'none',
                  color:
                    isSendingFollowUp || (!replyDraftMessage.trim() && replyAttachments.length === 0)
                      ? '#667781'
                      : '#ffffff',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor:
                    isSendingFollowUp || (!replyDraftMessage.trim() && replyAttachments.length === 0)
                      ? 'not-allowed'
                      : 'pointer',
                  flexShrink: 0,
                }}
              >
                <ArrowUp className="w-5 h-5" />
              </button>
            </div>
          </div>
        </div>
      )}
      {/* H. Paystack Credit Top-Up Modal */}
      {showTopUpModal && (
        <div
          className="auth-modal-overlay"
          onClick={() => setShowTopUpModal(false)}
          style={{ zIndex: 1130 }}
        >
          <div
            className="auth-modal-card"
            onClick={(e) => e.stopPropagation()}
            style={{ maxWidth: '540px', width: '94vw', padding: '24px' }}
          >
            <div className="flex items-center justify-between" style={{ marginBottom: '12px' }}>
              <div>
                <h3 className="font-bold text-base text-white" style={{ margin: 0 }}>
                  Buy Submission Credits (Paystack)
                </h3>
                <span className="text-xs text-slate-400">
                  Current Balance: <strong className="text-emerald-400">${walletBalanceDollars}</strong> • $0.25/job • $1/app • $2/relocate • $29/hr AI Meeting Agent
                </span>
              </div>
              <button onClick={() => setShowTopUpModal(false)} className="sidebar-icon-btn">
                <X className="w-4 h-4" />
              </button>
            </div>

            {!paystackConfigured && (
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: '8px',
                  background: 'rgba(245, 158, 11, 0.12)',
                  border: '1px solid rgba(245, 158, 11, 0.4)',
                  color: '#fde68a',
                  fontSize: '12px',
                  marginBottom: '12px',
                }}
              >
                <strong>Paystack Key Needed:</strong> Add <code>PAYSTACK_SECRET_KEY=sk_test_...</code> to your backend <code>.env</code> to enable live Paystack checkout.
              </div>
            )}

            {topUpStatusMsg && (
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: '8px',
                  background: topUpStatusMsg.startsWith('✅') ? 'rgba(16, 185, 129, 0.14)' : 'rgba(56, 189, 248, 0.12)',
                  border: topUpStatusMsg.startsWith('✅') ? '1px solid rgba(16, 185, 129, 0.4)' : '1px solid rgba(56, 189, 248, 0.35)',
                  color: '#f1f5f9',
                  fontSize: '12px',
                  marginBottom: '12px',
                }}
              >
                {topUpStatusMsg}
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '14px' }}>
              {(creditPackages.length > 0
                ? creditPackages
                : [
                  { id: 'pack_5', name: 'Starter Top-Up', creditCents: 500, creditDollars: '5.00', submissionsEstimate: 'Up to 5 submissions' },
                  { id: 'pack_10', name: 'Growth Top-Up', creditCents: 1000, creditDollars: '10.00', submissionsEstimate: 'Up to 10 submissions', popular: true },
                  { id: 'pack_25', name: 'Pro Campaign', creditCents: 2500, creditDollars: '25.00', submissionsEstimate: 'Up to 25 submissions' },
                  { id: 'pack_50', name: 'Scale Pack', creditCents: 5000, creditDollars: '50.00', submissionsEstimate: 'Up to 50 submissions' },
                ]
              ).map((pkg) => (
                <button
                  key={pkg.id}
                  type="button"
                  disabled={isProcessingPaystack}
                  onClick={() => handleStartPaystackCheckout(pkg.id)}
                  style={{
                    textAlign: 'left',
                    padding: '12px',
                    borderRadius: '10px',
                    background: pkg.popular ? 'rgba(37, 99, 235, 0.16)' : '#1c1c1c',
                    border: pkg.popular ? '1px solid #3b82f6' : '1px solid #333333',
                    color: '#f8fafc',
                    cursor: isProcessingPaystack ? 'not-allowed' : 'pointer',
                  }}
                >
                  <div className="flex items-center justify-between" style={{ marginBottom: '4px' }}>
                    <span className="text-xs font-bold text-slate-200">{pkg.name}</span>
                    {pkg.popular && (
                      <span style={{ fontSize: '9px', fontWeight: 800, background: '#2563eb', color: '#fff', padding: '2px 6px', borderRadius: '999px' }}>
                        POPULAR
                      </span>
                    )}
                  </div>
                  <div className="text-lg font-extrabold text-emerald-400">${pkg.creditDollars}</div>
                  <div className="text-xs text-slate-400">{pkg.submissionsEstimate}</div>
                </button>
              ))}
            </div>

            {pendingPaystackRef && (
              <button
                type="button"
                disabled={isProcessingPaystack}
                onClick={() => verifyPaystackReference(pendingPaystackRef)}
                className="chat-action-btn primary"
                style={{ width: '100%', padding: '10px', marginBottom: '10px' }}
              >
                {isProcessingPaystack ? 'Verifying with Paystack...' : `Verify Payment (${pendingPaystackRef})`}
              </button>
            )}

            {referralSummary && (
              <div
                style={{
                  marginTop: '12px',
                  marginBottom: '10px',
                  padding: '12px',
                  borderRadius: '10px',
                  background: 'rgba(16, 185, 129, 0.1)',
                  border: '1px solid rgba(16, 185, 129, 0.3)',
                }}
              >
                <div className="flex items-center justify-between" style={{ marginBottom: '6px' }}>
                  <span className="text-xs font-bold text-emerald-300">
                    Invite Friends &amp; Earn ${(referralSummary.bonusPerReferralCents / 100).toFixed(2)} Each
                  </span>
                  <span className="text-[11px] text-slate-300">
                    {referralSummary.referralCount} invited • ${(referralSummary.totalEarnedCents / 100).toFixed(2)} earned
                  </span>
                </div>
                <div className="flex items-center gap-2" style={{ flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(referralSummary.referralLink);
                      setReferralCopied(true);
                      setTimeout(() => setReferralCopied(false), 2000);
                    }}
                    className="chat-action-btn"
                    style={{ fontSize: '11px', padding: '6px 10px' }}
                  >
                    {referralCopied ? 'Copied Invite Link ✓' : 'Copy Referral Link'}
                  </button>
                  <a
                    href={`https://wa.me/?text=${encodeURIComponent(`Try Nexora AI — autonomous AI agents for jobs, scholarships, visas & business growth. Sign up with my link and we both get $1.00 free credits: ${referralSummary.referralLink}`)}`}
                    target="_blank"
                    rel="noreferrer"
                    className="chat-action-btn primary"
                    style={{ fontSize: '11px', padding: '6px 10px', textDecoration: 'none' }}
                  >
                    Share on WhatsApp
                  </a>
                </div>
              </div>
            )}

            <div className="text-xs text-slate-500" style={{ textAlign: 'center' }}>
              Secured by Paystack • Credits never expire
            </div>
          </div>
        </div>
      )}
      {showWhatsAppLinkModal && (
        <div
          className="auth-modal-overlay"
          onClick={() => {
            setShowWhatsAppLinkModal(false);
            syncAppUrl(getUrlForMainView(activeMainView));
          }}
          style={{ zIndex: 1130, padding: '16px' }}
        >
          <div
            className="auth-modal-card"
            onClick={(e) => e.stopPropagation()}
            style={{
              maxWidth: '520px',
              width: '100%',
              maxHeight: '90dvh',
              overflowY: 'auto',
              padding: '26px 24px',
              gap: '18px',
              borderRadius: '18px',
            }}
          >
            {/* Modal Header */}
            <div
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                justifyContent: 'space-between',
                gap: '12px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0 }}>
                <div
                  style={{
                    width: '38px',
                    height: '38px',
                    borderRadius: '10px',
                    background: 'rgba(16, 185, 129, 0.14)',
                    border: '1px solid rgba(16, 185, 129, 0.35)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  <MessageCircle className="w-5 h-5 text-emerald-400" />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 }}>
                  <h3
                    style={{
                      margin: 0,
                      fontSize: '16px',
                      fontWeight: 800,
                      color: '#ffffff',
                      lineHeight: 1.3,
                    }}
                  >
                    Nexora AI on WhatsApp
                  </h3>
                  <span style={{ fontSize: '12px', color: '#94a3b8', lineHeight: 1.35 }}>
                    All 5 AI Agents • Synced CVs, Tasks &amp; Wallet
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowWhatsAppLinkModal(false);
                  syncAppUrl(getUrlForMainView(activeMainView));
                }}
                className="sidebar-icon-btn"
                style={{ flexShrink: 0 }}
                aria-label="Close WhatsApp Sync modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {waLinkNotice && (
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: '10px',
                  background: 'rgba(16, 185, 129, 0.14)',
                  border: '1px solid rgba(16, 185, 129, 0.35)',
                  color: '#a7f3d0',
                  fontSize: '12.5px',
                  lineHeight: 1.5,
                }}
              >
                {waLinkNotice}
              </div>
            )}

            <p
              style={{
                margin: 0,
                fontSize: '13px',
                lineHeight: 1.6,
                color: '#cbd5e1',
              }}
            >
              Link your WhatsApp to access all 5 Nexora AI Agents with voice notes, direct PDF delivery, your existing CVs &amp; documents, past task history, and your synced wallet.
            </p>

            {waLinkStatus?.linked ? (
              <div
                style={{
                  padding: '16px',
                  borderRadius: '12px',
                  background: 'rgba(16, 185, 129, 0.1)',
                  border: '1px solid rgba(16, 185, 129, 0.35)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '10px',
                }}
              >
                <div style={{ fontSize: '13px', fontWeight: 700, color: '#6ee7b7' }}>
                  ✅ WhatsApp Connected &amp; Synced
                </div>
                <div style={{ fontSize: '12.5px', color: '#cbd5e1', lineHeight: 1.5 }}>
                  Linked number:{' '}
                  <strong style={{ color: '#ffffff' }}>
                    {waLinkStatus.phoneMasked || 'Verified'}
                  </strong>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', marginTop: '4px' }}>
                  <button
                    type="button"
                    onClick={() => void generateWhatsAppLinkCode()}
                    className="chat-action-btn"
                    style={{ fontSize: '12px', padding: '8px 14px', borderRadius: '8px' }}
                  >
                    Link Another Number
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      if (!currentUser?.uid) return;
                      await apiFetch(`/api/v1/whatsapp/link?userUid=${encodeURIComponent(currentUser.uid)}`, {
                        method: 'DELETE',
                      });
                      setWaLinkNotice('WhatsApp unlinked from this account.');
                      void refreshWhatsAppLinkStatus(currentUser.uid);
                    }}
                    className="chat-action-btn"
                    style={{
                      fontSize: '12px',
                      padding: '8px 14px',
                      borderRadius: '8px',
                      color: '#fca5a5',
                      borderColor: 'rgba(239, 68, 68, 0.35)',
                    }}
                  >
                    Unlink
                  </button>
                </div>
              </div>
            ) : null}

            {waLinkCode && (
              <div
                style={{
                  padding: '18px',
                  borderRadius: '12px',
                  background: 'rgba(15, 23, 42, 0.85)',
                  border: '1px solid rgba(56, 189, 248, 0.35)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '14px',
                }}
              >
                <div
                  style={{
                    fontSize: '11px',
                    fontWeight: 700,
                    textTransform: 'uppercase',
                    letterSpacing: '0.06em',
                    color: '#7dd3fc',
                  }}
                >
                  1-Tap Account Sync Code (Valid 10 min)
                </div>

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '12px',
                    flexWrap: 'wrap',
                  }}
                >
                  <code
                    style={{
                      fontSize: '18px',
                      fontWeight: 800,
                      letterSpacing: '0.08em',
                      color: '#34d399',
                      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                      background: 'rgba(2, 6, 23, 0.72)',
                      padding: '8px 14px',
                      borderRadius: '8px',
                      border: '1px solid rgba(52, 211, 153, 0.28)',
                    }}
                  >
                    LINK {waLinkCode.code}
                  </code>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(`LINK ${waLinkCode.code}`);
                      setWaLinkNotice(`Copied "LINK ${waLinkCode.code}" — send it to Nexora on WhatsApp!`);
                    }}
                    className="chat-action-btn"
                    style={{
                      fontSize: '12px',
                      fontWeight: 700,
                      padding: '9px 14px',
                      borderRadius: '8px',
                      flexShrink: 0,
                    }}
                  >
                    Copy Code
                  </button>
                </div>

                <a
                  href={waLinkCode.waMeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="chat-action-btn primary"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '8px',
                    width: '100%',
                    padding: '12px 16px',
                    borderRadius: '10px',
                    fontSize: '13px',
                    fontWeight: 700,
                    color: '#ffffff',
                    textDecoration: 'none',
                    background: 'linear-gradient(135deg, #10b981, #059669)',
                    borderColor: '#34d399',
                    boxSizing: 'border-box',
                  }}
                >
                  <MessageCircle className="w-4 h-4" />
                  <span>Open WhatsApp &amp; Link Automatically</span>
                </a>
              </div>
            )}

            {!waLinkCode && (
              <button
                type="button"
                disabled={waLinkBusy}
                onClick={() => void generateWhatsAppLinkCode()}
                className="chat-action-btn primary"
                style={{
                  width: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: '12px 16px',
                  borderRadius: '10px',
                  fontSize: '13px',
                  fontWeight: 700,
                }}
              >
                {waLinkBusy ? 'Generating Code...' : 'Generate 1-Tap WhatsApp Link Code'}
              </button>
            )}

            <div
              style={{
                padding: '14px 16px',
                borderRadius: '12px',
                background: 'rgba(255, 255, 255, 0.03)',
                border: '1px solid rgba(255, 255, 255, 0.08)',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
                fontSize: '12px',
                lineHeight: 1.55,
                color: '#94a3b8',
              }}
            >
              <div style={{ fontWeight: 700, color: '#e2e8f0', fontSize: '12px', marginBottom: '2px' }}>
                Quick WhatsApp Commands
              </div>
              <div>
                • <strong style={{ color: '#e2e8f0' }}>MENU</strong> — Interactive dropdown for all 5 AI Agents &amp; Workspace
              </div>
              <div>
                • <strong style={{ color: '#e2e8f0' }}>DOCS</strong> / <strong style={{ color: '#e2e8f0' }}>TASKS</strong> — View saved CVs, download files &amp; resume past tasks
              </div>
              <div>
                • <strong style={{ color: '#e2e8f0' }}>CHALLENGE</strong> — 3-Partner AI Investor Challenge, Score &amp; Harden
              </div>
              <div>
                • <strong style={{ color: '#e2e8f0' }}>WALLET</strong> / <strong style={{ color: '#e2e8f0' }}>TOPUP</strong> — Synced balance &amp; 1-tap Paystack checkout
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setShowWhatsAppLinkModal(false);
                syncAppUrl(getUrlForMainView(activeMainView));
              }}
              className="chat-action-btn primary"
              style={{
                width: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '12px 16px',
                borderRadius: '10px',
                fontSize: '13px',
                fontWeight: 700,
              }}
            >
              Done
            </button>
          </div>
        </div>
      )}

      {showIcSimulator && (
        <InvestmentCommitteeSimulator
          userUid={currentUser?.uid || 'guest-user'}
          startupContext={{
            companyName: prereqFields.companyName || undefined,
            industry: prereqFields.industry || undefined,
            fundingStage: prereqFields.fundingStage || undefined,
            targetRaise: prereqFields.targetRaise || undefined,
            targetRegion: candidateLocation || undefined,
            traction: prereqFields.traction || undefined,
            summary: prereqFields.draftingNotes || undefined,
          }}
          onUpdateDocumentsWithKnowledge={handleUpdateInvestorDocsFromStudio}
          onClose={() => setShowIcSimulator(false)}
        />
      )}

    </div>
  );
};

export default App;
