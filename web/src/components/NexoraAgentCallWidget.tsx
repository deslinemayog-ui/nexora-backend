import React, { useEffect, useRef, useState } from 'react';
import DailyIframe, { type DailyCall } from '@daily-co/daily-js';
import {
  ArrowLeft,
  Camera,
  CameraOff,
  Check,
  LoaderCircle,
  Mic,
  MicOff,
  PhoneOff,
  Sparkles,
  Video,
  X,
} from 'lucide-react';
import {
  createNuanceConversation,
  type Conversation as NuanceConversation,
  type ToolCall as NuanceToolCall,
} from '@nuancelabs/js-sdk';

interface TavusFace {
  faceId: string;
  faceName: string;
  thumbnailImageUrl?: string;
  modelName?: string;
}

interface AgentFace {
  id: string;
  name: string;
  provider: 'Tavus' | 'Nuance';
  image?: string;
  detail: string;
}

interface AgentCallWidgetProps {
  userUid?: string;
  displayName?: string;
  email?: string;
  phone?: string;
  profileContext?: string;
  apiFetch: (path: string, init?: RequestInit) => Promise<Response>;
  resolveApiUrl: (url?: string) => string;
  currentCv?: { fileName?: string; downloadUrl?: string; mimeType?: string };
  hasNexoraInterview?: boolean;
  savedTranscripts?: Array<{ id: string; assignmentTitle: string; passed?: boolean; percentageScore?: number }>;
  onSignIn: () => void;
}

interface CallLine {
  id: string;
  speaker: 'you' | 'agent' | 'system';
  text: string;
}

interface CallArtifact {
  fileName: string;
  downloadUrl: string;
  docLabel?: string;
  docKind?: string;
  mimeType?: string;
}

interface CallApproval {
  id: string;
  title: string;
  description?: string;
  actionCategory?: string;
  status?: string;
}

interface JobReviewTarget {
  id: string;
  name: string;
  company?: string;
  source?: string;
  location?: string;
  category: string;
  portalUrl: string;
  applicationUrl: string;
  contactEmail?: string;
  matchScore?: number;
  fitReason?: string;
  focusSummary: string;
  preselected: boolean;
}

interface PendingJobReview {
  jobId: string;
  reviewId: string;
  maxSubmissions: number;
  targets: JobReviewTarget[];
}

const NUANCE_FACES: AgentFace[] = [
  { id: 'mira', name: 'Mira', provider: 'Nuance', detail: 'Bright · Patient · Focused' },
];

const TOOL_NAME = 'run_nexora_agent';

function getAgentCallConversationId(userUid: string): string {
  let hash = 2166136261;
  for (let index = 0; index < userUid.length; index += 1) {
    hash = Math.imul(hash ^ userUid.charCodeAt(index), 16777619);
  }
  const stableDigits = String(hash >>> 0).slice(-8).padStart(8, '0');
  return `agent-call-${stableDigits}`;
}

function normalizeToolOutput(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const row = value as Record<string, unknown>;
    const parts: string[] = [];
    const message = String(row.message || row.replyText || row.responseText || row.status || '');
    if (message) parts.push(message);
    if (Array.isArray(row.artifacts) && row.artifacts.length) {
      parts.push(`Returned ${row.artifacts.length} file${row.artifacts.length > 1 ? 's' : ''}: ${row.artifacts.map((file: any) => file.fileName).join(', ')}.`);
    }
    if (Array.isArray(row.approvals) && row.approvals.length) {
      parts.push(`Pending your approval: ${row.approvals.map((approval: any) => approval.title).join(', ')}.`);
    }
    if (parts.length) return parts.join(' ');
    return JSON.stringify({ message: row.message || row.replyText || row.responseText || row.status });
  }
  return 'Nexora has received your request.';
}

export const NexoraAgentCallWidget: React.FC<AgentCallWidgetProps> = ({
  userUid,
  displayName = 'there',
  email,
  phone,
  profileContext,
  apiFetch,
  resolveApiUrl,
  currentCv,
  hasNexoraInterview = false,
  savedTranscripts = [],
  onSignIn,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [faces, setFaces] = useState<AgentFace[]>(NUANCE_FACES);
  const [selectedFace, setSelectedFace] = useState<AgentFace>(NUANCE_FACES[0]!);
  const [callState, setCallState] = useState<'picker' | 'connecting' | 'live' | 'ended'>('picker');
  const [error, setError] = useState('');
  const [muted, setMuted] = useState(false);
  const [cameraOn, setCameraOn] = useState(true);
  const [toolBusy, setToolBusy] = useState(false);
  const [lines, setLines] = useState<CallLine[]>([]);
  const [artifacts, setArtifacts] = useState<CallArtifact[]>([]);
  const [approvals, setApprovals] = useState<CallApproval[]>([]);
  const [previewArtifact, setPreviewArtifact] = useState<CallArtifact | null>(null);
  const [approvalBusyId, setApprovalBusyId] = useState<string | null>(null);
  const [pendingJobReview, setPendingJobReview] = useState<PendingJobReview | null>(null);
  const [selectedReviewIds, setSelectedReviewIds] = useState<string[]>([]);
  const [includeNexoraInterview, setIncludeNexoraInterview] = useState(false);
  const [includeAssessmentTranscript, setIncludeAssessmentTranscript] = useState(false);
  const [selectedTranscriptId, setSelectedTranscriptId] = useState<string>('');
  const [showcaseMode, setShowcaseMode] = useState(false);
  const [showcasePaused, setShowcasePaused] = useState(false);
  const [twinFace, setTwinFace] = useState<AgentFace>(NUANCE_FACES[0]!);
  const [twinGoal, setTwinGoal] = useState(
    'Browse React Native developer jobs in South Africa using my saved CV, pick 2 matching roles, attach my assignment transcript if available, and submit the applications.',
  );
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [isMobile, setIsMobile] = useState(() => typeof window !== 'undefined' && window.innerWidth < 760);

  const isAdmin = (email || '').trim().toLowerCase() === 'mickylyricalkartel@gmail.com';

  const nuanceRef = useRef<NuanceConversation | null>(null);
  const dailyRef = useRef<DailyCall | null>(null);
  const tavusConversationIdRef = useRef<string | null>(null);
  const twinNuanceRef = useRef<NuanceConversation | null>(null);
  const twinDailyRef = useRef<DailyCall | null>(null);
  const twinTavusConversationIdRef = useRef<string | null>(null);
  const avatarVideoRef = useRef<HTMLVideoElement | null>(null);
  const avatarAudioRef = useRef<HTMLAudioElement | null>(null);
  const twinAudioRef = useRef<HTMLAudioElement | null>(null);
  const userVideoRef = useRef<HTMLVideoElement | null>(null);
  const localFallbackStreamRef = useRef<MediaStream | null>(null);
  const handledToolCallsRef = useRef(new Set<string>());
  const webChatConversationIdRef = useRef<string | null>(null);
  const pendingJobReviewRef = useRef<PendingJobReview | null>(null);
  const selectedReviewIdsRef = useRef<string[]>([]);
  const includeInterviewRef = useRef(false);
  const includeTranscriptRef = useRef(false);
  const transcriptIdRef = useRef('');
  const showcaseModeRef = useRef(false);
  const showcasePausedRef = useRef(false);
  const showcaseTurnsRef = useRef(0);
  const showcaseExpectedSpeakerRef = useRef<'nexora' | 'twin'>('nexora');
  const toolBusyRef = useRef(false);
  const nexoraSpeechBufRef = useRef('');
  const nexoraSpeechTimerRef = useRef<number | null>(null);
  const twinSpeechBufRef = useRef('');
  const twinSpeechTimerRef = useRef<number | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  const updatePendingJobReview = (review: PendingJobReview | null, selectedIds: string[] = []) => {
    pendingJobReviewRef.current = review;
    selectedReviewIdsRef.current = selectedIds;
    setPendingJobReview(review);
    setSelectedReviewIds(selectedIds);
  };

  const finishJobReview = async (review: PendingJobReview, approvedIds: string[]): Promise<{ ok: boolean; message: string; artifacts?: CallArtifact[]; approvals?: CallApproval[] }> => {
    const approve = approvedIds.length > 0;
    const response = await apiFetch(`/api/v1/webchat/job/${encodeURIComponent(review.jobId)}/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reviewId: review.reviewId,
        approvedIds,
        cancelled: !approve,
        jobAttachPolicy: {
          includeNexoraInterview: includeInterviewRef.current,
          includeAssessmentTranscript: includeTranscriptRef.current,
          assignmentTranscriptId:
            transcriptIdRef.current ||
            savedTranscripts.find((t) => t.passed)?.id ||
            savedTranscripts[0]?.id,
        },
      }),
    });
    const responseJson = await response.json().catch(() => null);
    if (!response.ok || !responseJson?.ok) {
      return { ok: false, message: responseJson?.error || 'Nexora could not submit that review decision.' };
    }
    updatePendingJobReview(null);
    if (!approve) return { ok: true, message: 'I cancelled the application review. No applications were submitted.' };
    setToolBusy(true);
    appendLine('system', 'Your selected roles are approved. Nexora is preparing the applications…');
    try {
      for (let attempt = 0; attempt < 180; attempt += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 1000));
        const jobRes = await apiFetch(`/api/v1/webchat/job/${encodeURIComponent(review.jobId)}`);
        const jobJson = await jobRes.json().catch(() => null);
        if (!jobRes.ok || !jobJson?.ok) break;
        const job = jobJson.data || {};
        if (job.status === 'FAILED') return { ok: false, message: job.error || 'Nexora could not complete the selected applications.' };
        if (job.status !== 'COMPLETED' || !job.result?.data) continue;
        const data = job.result.data;
        const generated = Array.isArray(data.generatedDocuments) ? data.generatedDocuments : data.generatedDocument ? [data.generatedDocument] : [];
        const docs: CallArtifact[] = generated.filter((doc: any) => doc?.fileName && doc?.downloadUrl && doc.docKind !== 'CV' && doc.fileName !== currentCv?.fileName).map((doc: any): CallArtifact => ({
          fileName: String(doc.fileName), downloadUrl: String(doc.downloadUrl),
          docLabel: typeof doc.docLabel === 'string' ? doc.docLabel : undefined,
          docKind: typeof doc.docKind === 'string' ? doc.docKind : undefined,
        }));
        const approvalsResult: CallApproval[] = Array.isArray(data.approvals) ? data.approvals
          .filter((item: any) => item?.id && item?.title)
          .map((item: any): CallApproval => ({ id: String(item.id), title: String(item.title), description: item.description, actionCategory: item.actionCategory, status: item.status })) : [];
        setArtifacts(docs);
        setApprovals(approvalsResult);
        const submitted = Array.isArray(data.submittedApplications) ? data.submittedApplications : [];
        const message = String(data.replyText || data.responseText || data.orchestration?.responseText || '').trim()
          || (submitted.length ? `Nexora submitted ${submitted.length} selected application${submitted.length === 1 ? '' : 's'}.` : 'Nexora finished processing the selected roles.');
        return { ok: true, message, artifacts: docs, approvals: approvalsResult };
      }
      return { ok: false, message: 'Nexora is still processing the selected roles. The job is continuing in the background.' };
    } finally {
      setToolBusy(false);
    }
  };

  useEffect(() => {
    const resize = () => setIsMobile(window.innerWidth < 760);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    apiFetch(`/api/v1/hire-agent/faces${userUid ? `?userUid=${encodeURIComponent(userUid)}` : ''}`)
      .then((res) => res.json())
      .then((json) => {
        if (!active || !json?.ok || !Array.isArray(json.data?.stockFaces)) return;
        const tavusFaces: AgentFace[] = (json.data.stockFaces as TavusFace[])
          .filter((face) => face.faceId && face.faceName)
          .map((face) => ({
            id: face.faceId,
            name: face.faceName,
            provider: 'Tavus',
            image: face.thumbnailImageUrl,
            detail: face.modelName || 'Photorealistic video agent',
          }));
        if (tavusFaces.length) {
          setFaces([...tavusFaces, ...NUANCE_FACES]);
          setSelectedFace((current) => tavusFaces.find((face) => face.id === current.id) || current);
          setTwinFace((current) => (current.provider === 'Nuance' ? tavusFaces[0]! : current));
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [isOpen, userUid]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [lines]);

  useEffect(() => {
    if (callState !== 'live') return;
    const timer = window.setInterval(() => setElapsedSeconds((n) => n + 1), 1000);
    return () => window.clearInterval(timer);
  }, [callState]);

  useEffect(() => () => {
    void nuanceRef.current?.disconnect().catch(() => undefined);
    if (localFallbackStreamRef.current) {
      localFallbackStreamRef.current.getTracks().forEach((track) => track.stop());
      localFallbackStreamRef.current = null;
    }
    if (dailyRef.current) {
      void dailyRef.current.leave().catch(() => undefined);
      void dailyRef.current.destroy().catch(() => undefined);
    }
    if (tavusConversationIdRef.current) {
      const convId = tavusConversationIdRef.current;
      tavusConversationIdRef.current = null;
      void apiFetch(`/api/v1/tavus/conversations/${encodeURIComponent(convId)}/end`, { method: 'POST' }).catch(() => undefined);
    }
    void twinNuanceRef.current?.disconnect().catch(() => undefined);
    if (twinDailyRef.current) {
      void twinDailyRef.current.leave().catch(() => undefined);
      void twinDailyRef.current.destroy().catch(() => undefined);
    }
    if (twinTavusConversationIdRef.current) {
      const twinConvId = twinTavusConversationIdRef.current;
      twinTavusConversationIdRef.current = null;
      void apiFetch(`/api/v1/tavus/conversations/${encodeURIComponent(twinConvId)}/end`, { method: 'POST' }).catch(() => undefined);
    }
  }, []);

  const appendLine = (speaker: CallLine['speaker'], text: string, streamingDelta = false) => {
    const clean = streamingDelta ? text : text.trim();
    if (!clean) return;
    setLines((previous) => {
      if (streamingDelta && previous.length > 0 && previous[previous.length - 1]!.speaker === speaker) {
        const updated = [...previous];
        updated[updated.length - 1] = {
          ...updated[updated.length - 1]!,
          text: `${updated[updated.length - 1]!.text}${clean}`,
        };
        return updated;
      }
      return [...previous, { id: `${Date.now()}-${Math.random()}`, speaker, text: clean.trim() }];
    });
  };

  const runNexoraAgent = async (request: string): Promise<{ ok: boolean; message: string; artifacts?: CallArtifact[]; approvals?: CallApproval[] }> => {
    const cleanRequest = request.trim();
    if (!cleanRequest) return { ok: false, message: 'I did not receive the task details. Please tell me what you would like Nexora to do.' };
    if (!userUid) return { ok: false, message: 'Please sign in to Nexora first so I can use your profile and start the right workflow.' };
    const activeReview = pendingJobReviewRef.current;
    const isPitchOrBusinessProject =
      /\b(?:pitch\s*deck|business\s*plan|investors?|fundrais(?:e|ing)|vc\b|vcs\b|venture|seed\s*round|pre-seed|grow\s*(?:my\s*)?business|b2b|leads?|clients?|customers?|outreach|partnerships?|startup|proposal|visa|relocat(?:e|ion)|scholarship|sop|statement\s*of\s*purpose|motivation\s*letter)\b/i.test(cleanRequest);
    const isBrowsingRoles =
      !isPitchOrBusinessProject &&
      (/\b(?:jobs?|roles?|vacanc(?:y|ies)|companies|company|employers?|positions?|opportunit(?:y|ies)|careers?|employment|openings?|hiring|recruit(?:ers?|ing)?)\b/i.test(cleanRequest)
      || /\b(?:browse|search|find|look for|show|list|match(?:ing)?|recommend|suggest)\b.{0,45}\b(?:openings?|work|companies|employers?|positions?|opportunities|careers?|roles?|jobs?)\b/i.test(cleanRequest));
    const isRefineOrNewSearch =
      Boolean(activeReview) &&
      (isBrowsingRoles || /\b(?:only|filter|instead|different|other|more|south africa|remote|react native|new search|search again|get me|try to get)\b/i.test(cleanRequest)) &&
      !/\b(?:apply|submit|approve|confirm|go ahead|yes|cancel|reject|stop)\b/i.test(cleanRequest);

    if (activeReview && isRefineOrNewSearch) {
      await finishJobReview(activeReview, []);
    } else if (activeReview && /\b(?:no|reject|cancel|stop)\b/i.test(cleanRequest)) {
      const result = await finishJobReview(activeReview, []);
      appendLine('agent', result.message);
      return result;
    } else if (activeReview) {
      const lowerReq = cleanRequest.toLowerCase();
      const namedMatches = activeReview.targets.filter((target) => {
        const companyLower = (target.company || '').toLowerCase().trim();
        const nameLower = target.name.toLowerCase().trim();
        return (
          (nameLower.length >= 4 && lowerReq.includes(nameLower)) ||
          (companyLower.length >= 3 && lowerReq.includes(companyLower))
        );
      });
      const ordinals: Record<string, number> = { first: 0, '1st': 0, second: 1, '2nd': 1, third: 2, '3rd': 2, fourth: 3, '4th': 3, fifth: 4, '5th': 4 };
      const ordinal = lowerReq.match(/\b(first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th)\b/);
      const numbered = [...cleanRequest.matchAll(/\b(?:role\s*)?(\d{1,2})\b/gi)]
        .map((match) => activeReview.targets[Number(match[1]) - 1]?.id)
        .filter((id): id is string => Boolean(id));
      const wantsApprove = /\b(?:yes|yeah|yep|apply|submit|approve|go ahead|do it|all of them|those roles|send)\b/i.test(cleanRequest);
      if (/\b(?:attach|include|with)\b.{0,30}\binterview\b/i.test(cleanRequest)) {
        includeInterviewRef.current = true;
        setIncludeNexoraInterview(true);
      } else if (/\b(?:no|don't|do not|without|skip)\b.{0,30}\binterview\b/i.test(cleanRequest)) {
        includeInterviewRef.current = false;
        setIncludeNexoraInterview(false);
      }
      if (/\b(?:attach|include|with)\b.{0,30}\b(?:transcript|assignment)\b/i.test(cleanRequest)) {
        includeTranscriptRef.current = true;
        setIncludeAssessmentTranscript(true);
      } else if (/\b(?:no|don't|do not|without|skip)\b.{0,30}\b(?:transcript|assignment)\b/i.test(cleanRequest)) {
        includeTranscriptRef.current = false;
        setIncludeAssessmentTranscript(false);
      }
      if (wantsApprove || namedMatches.length > 0 || ordinal || numbered.length > 0) {
        const selected = /\b(?:all|every|all of them)\b/i.test(cleanRequest)
          ? activeReview.targets.map((target) => target.id)
          : namedMatches.length ? namedMatches.map((target) => target.id)
            : ordinal ? [activeReview.targets[ordinals[ordinal[1]!.toLowerCase()]!]?.id].filter((id): id is string => Boolean(id))
              : numbered.length ? numbered : selectedReviewIdsRef.current;
        const result = await finishJobReview(activeReview, selected);
        appendLine('agent', result.message);
        return result;
      }
      return { ok: true, message: 'I have matching roles waiting for your decision. Choose the roles to submit in this call, or say “apply” or “cancel”.' };
    }
    // Keep old document results from an earlier task out of the current search result.
    setArtifacts([]);
    setApprovals([]);
    const isApprovalReply = cleanRequest.length <= 120 && /^(?:yes|yeah|yep|yup|sure|okay|ok|approve(?:d)?|reject|decline|no|cancel|go ahead|do it|please do)\b/i.test(cleanRequest);
    const explicitlyRequestsCvEdit = /\b(?:draft|redesign|generate|create|rewrite|regenerate|edit|update)\b.{0,50}\b(?:my\s+)?(?:cv|resume)\b/i.test(cleanRequest)
      && !/\b(?:don't|do not|didn't|did not|never|without|not)\b.{0,80}\b(?:draft|redesign|generate|create|rewrite|regenerate|edit|update)\b.{0,50}\b(?:my\s+)?(?:cv|resume)\b/i.test(cleanRequest);

    // CODE DECISION (not AI): when browsing job roles, never send profileContext that may contain the CV.
    // For Investor / Grow My Business / Visa / Scholarship projects, allow document generation and full profile context.
    const safeProfileContext = isBrowsingRoles ? undefined : profileContext;
    const documentHandling = isBrowsingRoles
      ? '[USE_CV_TO_BROWSE]\nRead the saved CV internally for matching only. Do not create or return the CV as a result, and do not submit or attach it to an employer while browsing.'
      : (!isApprovalReply && !explicitlyRequestsCvEdit && !isPitchOrBusinessProject
        ? '[DO_NOT_DRAFT_NEW_DOCUMENT]\nUse saved CV and supporting documents as-is. Do not create, rewrite, redesign, or replace any CV or resume.'
        : '');
    const requestWithProfile = [
      cleanRequest,
      documentHandling,
      !isApprovalReply && safeProfileContext?.trim()
        ? `[NEXORA DASHBOARD PROFILE AND SAVED FILES]\n${safeProfileContext.trim()}\nUse the existing account profile and saved files. Do not ask the user to repeat details or upload documents that are already listed.`
        : '',
    ].filter(Boolean).join('\n\n');
    const conversationId = webChatConversationIdRef.current || getAgentCallConversationId(userUid);
    webChatConversationIdRef.current = conversationId;
    const res = await apiFetch('/api/v1/webchat/message', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userUid,
        phoneNumber: phone?.trim() || '+447700900777',
        conversationId,
        displayName: displayName || 'Nexora User',
        userEmail: email,
        message: requestWithProfile,
        text: requestWithProfile,
        reviewBeforeSubmit: true,
        agentCall: true,
        jobAttachPolicy: {
          includeNexoraInterview: includeInterviewRef.current,
          includeAssessmentTranscript: includeTranscriptRef.current,
          assignmentTranscriptId:
            transcriptIdRef.current ||
            savedTranscripts.find((t) => t.passed)?.id ||
            savedTranscripts[0]?.id,
        },
      }),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.ok) {
      return { ok: false, message: json?.error || `Nexora could not start that workflow (${res.status}).` };
    }
    let data = json.data || {};
    if (data.asyncJobId) {
      const jobId = String(data.asyncJobId);
      for (let attempt = 0; attempt < 180; attempt += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 1000));
        const jobRes = await apiFetch(`/api/v1/webchat/job/${encodeURIComponent(jobId)}`);
        const jobJson = await jobRes.json().catch(() => null);
        if (!jobRes.ok || !jobJson?.ok) break;
        const job = jobJson.data || {};
        if (job.pendingJobReview?.id && Array.isArray(job.pendingJobReview.targets)) {
          const review: PendingJobReview = {
            jobId,
            reviewId: String(job.pendingJobReview.id),
            maxSubmissions: Number(job.pendingJobReview.maxSubmissions) || 1,
            targets: job.pendingJobReview.targets as JobReviewTarget[],
          };
          const defaults = review.targets.filter((target) => target.preselected).map((target) => target.id);
          updatePendingJobReview(review, defaults);
          const roleReadout = review.targets.slice(0, 5).map((target, index) =>
            `${index + 1}. ${target.name}${target.company ? ` at ${target.company}` : ''}${target.location ? `, ${target.location}` : ''}${typeof target.matchScore === 'number' ? `, ${target.matchScore}% match` : ''}. ${(target.fitReason || target.focusSummary).slice(0, 180)}`,
          ).join(' ');
          return {
            ok: true,
            message: `I found ${review.targets.length} matching roles. Here are the best matches: ${roleReadout} I have not submitted any applications yet. The roles are listed in this call; choose which ones to apply for, then press Submit selected, or tell me which roles to submit.`,
            approvals: [],
          };
        }
        if (job.status === 'COMPLETED' && job.result?.data) {
          data = job.result.data;
          break;
        }
        if (job.status === 'FAILED') {
          return { ok: false, message: job.error || 'Nexora could not complete that request.' };
        }
      }
    }
    const isJobSearchOnly =
      isBrowsingRoles ||
      (!isPitchOrBusinessProject && /\b(?:job|jobs|role|roles|vacanc|company|companies|employer|browse|search|find|look for|match(?:ing)?|recommend|suggest|openings?|hiring|recruit)\b/i.test(cleanRequest));
    const generated = isJobSearchOnly
      ? []
      : (Array.isArray(data.generatedDocuments) ? data.generatedDocuments : data.generatedDocument ? [data.generatedDocument] : []);
    const nextArtifacts: CallArtifact[] = isJobSearchOnly
      ? []
      : generated
          .filter((doc: any) => doc?.fileName && doc?.downloadUrl)
          // Never surface the user's own saved CV as a generated/browsed result unless they explicitly asked to edit/draft a CV.
          .filter((doc: any) => (explicitlyRequestsCvEdit || !currentCv?.downloadUrl ? true : String(doc.downloadUrl) !== currentCv.downloadUrl))
          .filter((doc: any) => (explicitlyRequestsCvEdit || !currentCv?.fileName ? true : String(doc.fileName) !== currentCv.fileName))
          .map((doc: any): CallArtifact => ({
            fileName: String(doc.fileName),
            downloadUrl: String(doc.downloadUrl),
            docLabel: typeof doc.docLabel === 'string' ? doc.docLabel : undefined,
            docKind: typeof doc.docKind === 'string' ? doc.docKind : undefined,
          }));
    const nextApprovals = Array.isArray(data.approvals)
      ? data.approvals.filter((approval: any) => approval?.id && approval?.title).map((approval: any): CallApproval => ({
          id: String(approval.id), title: String(approval.title),
          description: typeof approval.description === 'string' ? approval.description : undefined,
          actionCategory: typeof approval.actionCategory === 'string' ? approval.actionCategory : undefined,
          status: typeof approval.status === 'string' ? approval.status : undefined,
        }))
      : [];
    setArtifacts(nextArtifacts);
    setApprovals(nextApprovals);
    let message = String(
      data.replyText || data.responseText || data.response || data.orchestration?.responseText ||
      (data.asyncJobId ? 'Nexora is still working. You can keep talking while it finishes.' : ''),
    ).trim();
    if (nextApprovals.length && !/approval|approve|submit|review/i.test(message)) {
      message = `${message} I have ${nextApprovals.length} pending action${nextApprovals.length === 1 ? '' : 's'} for your approval. They are shown in this call.`;
    }
    return {
      ok: true,
      message: message || 'Nexora returned your request. Review any files or pending actions in this call panel.',
      artifacts: nextArtifacts,
      approvals: nextApprovals,
    };
  };

  const attachNuanceTracks = (conversation: NuanceConversation) => {
    if (avatarVideoRef.current) conversation.avatar.videoTrack?.attach(avatarVideoRef.current);
    if (avatarAudioRef.current) conversation.avatar.audioTrack?.attach(avatarAudioRef.current);
    const localVideo: any = conversation.user.videoTrack;
    const preview = userVideoRef.current;
    if (preview && localVideo) {
      preview.muted = true;
      preview.playsInline = true;
      if (typeof localVideo.attach === 'function') {
        localVideo.attach(preview);
      }
      if (!preview.srcObject && localVideo.mediaStreamTrack) {
        preview.srcObject = new MediaStream([localVideo.mediaStreamTrack]);
      }
      void preview.play().catch(() => undefined);
    }
  };

  useEffect(() => {
    if (showcaseModeRef.current || selectedFace.provider !== 'Nuance' || (callState !== 'connecting' && callState !== 'live')) return;
    let cancelled = false;
    let attempts = 0;
    let timer = 0;
    let enableRequested = false;
    const attachLocalPreview = async () => {
      if (cancelled) return;
      const conversation = nuanceRef.current;
      const preview = userVideoRef.current;
      const track: any = conversation?.state === 'connected' ? conversation.user.videoTrack : null;
      if (preview && track) {
        preview.muted = true;
        preview.playsInline = true;
        if (typeof track.attach === 'function') {
          track.attach(preview);
        }
        if (!preview.srcObject && track.mediaStreamTrack) {
          preview.srcObject = new MediaStream([track.mediaStreamTrack]);
        }
        void preview.play().catch(() => undefined);
        return;
      }
      if (conversation?.state === 'connected' && !track && !enableRequested) {
        enableRequested = true;
        void conversation.user.enableVideo().catch(() => undefined);
      }
      if (preview && !preview.srcObject && attempts >= 16 && !localFallbackStreamRef.current && navigator.mediaDevices?.getUserMedia) {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false });
          if (cancelled) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }
          localFallbackStreamRef.current = stream;
          preview.muted = true;
          preview.playsInline = true;
          preview.srcObject = stream;
          void preview.play().catch(() => undefined);
          return;
        } catch {
          // ignore if camera permission denied
        }
      }
      if (attempts++ < 40) timer = window.setTimeout(() => void attachLocalPreview(), 250);
    };
    void attachLocalPreview();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [callState, selectedFace.provider]);

  const handleNuanceToolCall = async (conversation: NuanceConversation, call: NuanceToolCall) => {
    if (call.name !== TOOL_NAME) {
      await conversation.sendToolResult(call.callId, { error: { message: `Unsupported Nexora tool: ${call.name}` } });
      return;
    }
    setToolBusy(true);
    toolBusyRef.current = true;
    const request = String(call.arguments?.request || '');
    appendLine('system', 'Nexora is starting the requested workflow…');
    try {
      const result = await runNexoraAgent(request);
      appendLine('agent', result.message);
      await conversation.sendToolResult(call.callId, result);
    } catch (err: any) {
      const message = err?.message || 'The Nexora workflow could not start.';
      appendLine('system', message);
      await conversation.sendToolResult(call.callId, { error: { message } }).catch(() => undefined);
    } finally {
      setToolBusy(false);
      toolBusyRef.current = false;
    }
  };

  const forwardShowcaseTurn = async (target: 'nexora' | 'twin', rawText: string) => {
    const text = rawText.trim();
    if (!text || !showcaseModeRef.current || showcasePausedRef.current) return;
    const sender: 'nexora' | 'twin' = target === 'twin' ? 'nexora' : 'twin';
    if (showcaseExpectedSpeakerRef.current !== sender) {
      return;
    }
    if (showcaseTurnsRef.current >= 18) {
      appendLine('system', 'Showcase reached 18 turns and paused automatically.');
      showcasePausedRef.current = true;
      setShowcasePaused(true);
      return;
    }
    showcaseExpectedSpeakerRef.current = target;

    // Wait briefly if the receiving agent is still finishing its connection handshake
    for (let wait = 0; wait < 12; wait += 1) {
      if (!showcaseModeRef.current || showcasePausedRef.current) return;
      const targetReady =
        target === 'nexora'
          ? (selectedFace.provider === 'Nuance' ? nuanceRef.current?.state === 'connected' : Boolean(dailyRef.current && tavusConversationIdRef.current))
          : (twinFace.provider === 'Nuance' ? twinNuanceRef.current?.state === 'connected' : Boolean(twinDailyRef.current && twinTavusConversationIdRef.current));
      if (targetReady) break;
      await new Promise((resolve) => window.setTimeout(resolve, 400));
    }

    showcaseTurnsRef.current += 1;

    if (target === 'nexora') {
      if (selectedFace.provider === 'Nuance' && nuanceRef.current?.state === 'connected') {
        await nuanceRef.current.sendInterfaceEvent({
          type: 'response.create',
          response: {
            instructions: `The caller just said: "${text}". Respond naturally in 1-2 concise sentences as Nexora Agent, and call run_nexora_agent whenever they ask to browse, filter, select, or submit roles.`,
          },
        }).catch(() => undefined);
      } else if (dailyRef.current && tavusConversationIdRef.current) {
        dailyRef.current.sendAppMessage(
          {
            message_type: 'conversation',
            event_type: 'conversation.respond',
            conversation_id: tavusConversationIdRef.current,
            properties: { text: `[Caller]: ${text}` },
          },
          '*',
        );
      }
      return;
    }

    if (twinFace.provider === 'Nuance' && twinNuanceRef.current?.state === 'connected') {
      await twinNuanceRef.current.sendInterfaceEvent({
        type: 'response.create',
        response: {
          instructions: `The Nexora Agent just said: "${text}". Reply naturally in 1-2 concise sentences representing ${displayName || 'the user'} to accomplish your goal: ${twinGoal}`,
        },
      }).catch(() => undefined);
    } else if (twinDailyRef.current && twinTavusConversationIdRef.current) {
      twinDailyRef.current.sendAppMessage(
        {
          message_type: 'conversation',
          event_type: 'conversation.respond',
          conversation_id: twinTavusConversationIdRef.current,
          properties: { text: `[Nexora Agent]: ${text}` },
        },
        '*',
      );
    }
  };

  const scheduleShowcaseFlush = (speaker: 'nexora' | 'twin', immediate = false) => {
    if (!showcaseModeRef.current) return;
    const timerRef = speaker === 'nexora' ? nexoraSpeechTimerRef : twinSpeechTimerRef;
    const bufRef = speaker === 'nexora' ? nexoraSpeechBufRef : twinSpeechBufRef;
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      if (speaker === 'nexora' && toolBusyRef.current) {
        scheduleShowcaseFlush('nexora', false);
        return;
      }
      const text = bufRef.current.trim();
      bufRef.current = '';
      if (text) {
        void forwardShowcaseTurn(speaker === 'nexora' ? 'twin' : 'nexora', text);
      }
    }, immediate ? 250 : 1400);
  };

  const startNuanceCall = async () => {
    const conversation = createNuanceConversation({
      token: async () => {
        const res = await apiFetch('/api/v1/nuance/session-token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userUid, personaId: selectedFace.id, candidateName: displayName, profileContext, agentCall: true }),
        });
        const json = await res.json().catch(() => null);
        if (!res.ok || !json?.ok || !json.token) throw new Error(json?.error || 'Could not prepare the Nuance agent call.');
        return String(json.token);
      },
      maxSessionSeconds: 300,
      mediaDevices: showcaseModeRef.current
        ? { cameraEnabled: false }
        : { cameraEnabled: true, cameraFacing: 'user' },
    });
    nuanceRef.current = conversation;
    conversation.onToolCall((call) => void handleNuanceToolCall(conversation, call));
    conversation.onChange((event) => {
      if (event.type === 'tracks-changed' || event.type === 'avatar-presented' || event.type === 'camera-changed') attachNuanceTracks(conversation);
      if (event.type === 'avatar-presented') {
        setCallState('live');
        if (showcaseModeRef.current) {
          void conversation.user.muteAudio().catch(() => undefined);
        }
        void conversation.sendInterfaceEvent({
          type: 'response.create',
          response: { instructions: `Greet ${displayName || 'the user'} and ask what they would like Nexora to help them accomplish today. Do not present a task menu.` },
        });
      }
      if (event.type === 'session-ended') setCallState('ended');
    });
    conversation.onInterfaceEvent((event) => {
      const type = String(event.type || '');
      if (type === 'session.output_transcript.delta' && event.delta) {
        const chunk = String(event.delta);
        appendLine('agent', chunk, true);
        if (showcaseModeRef.current) {
          nexoraSpeechBufRef.current += chunk;
          scheduleShowcaseFlush('nexora');
        }
      }
      if ((type === 'session.output_transcript.done' || type === 'response.done') && showcaseModeRef.current) {
        scheduleShowcaseFlush('nexora', true);
      }
      if (type === 'session.input_transcript.completed' && event.transcript) appendLine('you', String(event.transcript));
      else if (type === 'session.input_transcript.delta' && event.delta) appendLine('you', String(event.delta), true);
    });
    await conversation.connect();
    if (showcaseModeRef.current) {
      await conversation.user.muteAudio().catch(() => undefined);
    } else {
      await conversation.user.enableVideo().catch(() => undefined);
    }
    attachNuanceTracks(conversation);
    if (conversation.state === 'connected') setCallState('live');
  };

  const attachDailyTracks = (call: DailyCall) => {
    const participants = call.participants();
    const local = participants.local;
    const remote = Object.values(participants).find((participant) => !participant.local);
    const localVideo = local?.tracks?.video?.persistentTrack;
    const remoteVideo = remote?.tracks?.video?.persistentTrack;
    const remoteAudio = remote?.tracks?.audio?.persistentTrack;
    if (localVideo && userVideoRef.current) {
      userVideoRef.current.srcObject = new MediaStream([localVideo]);
      void userVideoRef.current.play().catch(() => undefined);
    }
    if (remoteVideo && avatarVideoRef.current) {
      avatarVideoRef.current.srcObject = new MediaStream([remoteVideo]);
      void avatarVideoRef.current.play().catch(() => undefined);
    }
    if (remoteAudio && avatarAudioRef.current) {
      avatarAudioRef.current.srcObject = new MediaStream([remoteAudio]);
      void avatarAudioRef.current.play().catch(() => undefined);
    }
  };

  const startTavusCall = async () => {
    const res = await apiFetch('/api/v1/tavus/conversations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userUid, replicaId: selectedFace.id, replicaName: selectedFace.name, candidateName: displayName, profileContext, agentCall: true }),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.ok || !json.conversationUrl) throw new Error(json?.error || 'Could not prepare the Tavus agent call.');
    tavusConversationIdRef.current = typeof json.conversationId === 'string' ? json.conversationId : null;
    const call = DailyIframe.createCallObject({
      audioSource: !showcaseModeRef.current,
      videoSource: !showcaseModeRef.current,
    });
    dailyRef.current = call;
    call.on('participant-joined', () => attachDailyTracks(call));
    call.on('participant-updated', () => attachDailyTracks(call));
    call.on('track-started', () => attachDailyTracks(call));
    call.on('app-message', (event: any) => {
      let payload = event?.data;
      if (typeof payload === 'string') {
        try { payload = JSON.parse(payload); } catch { return; }
      }
      const type = payload?.event_type || payload?.event?.type;
      const props = payload?.properties || payload?.event?.properties || {};
      if (type === 'conversation.utterance' || type === 'conversation.utterance.streaming') {
        const role = String(props.role || '').toLowerCase();
        const text = String(props.speech || props.text || '');
        if (text && (props.final !== false || type === 'conversation.utterance')) {
          appendLine(role === 'replica' ? 'agent' : 'you', text);
          if (showcaseModeRef.current && role === 'replica' && type === 'conversation.utterance' && !toolBusyRef.current) {
            void forwardShowcaseTurn('twin', text);
          }
        }
        return;
      }
      if (type !== 'conversation.tool_call' || props.name !== TOOL_NAME) return;
      const callId = String(props.tool_call_id || `${props.name}-${Date.now()}`);
      if (handledToolCallsRef.current.has(callId)) return;
      handledToolCallsRef.current.add(callId);
      let args: any = {};
      try { args = typeof props.arguments === 'string' ? JSON.parse(props.arguments) : props.arguments || {}; } catch { args = {}; }
      setToolBusy(true);
      toolBusyRef.current = true;
      appendLine('system', 'Nexora is starting the requested workflow…');
      void runNexoraAgent(String(args.request || '')).then((result) => {
        appendLine('agent', result.message);
        call.sendAppMessage({
          message_type: 'conversation',
          event_type: 'conversation.tool_result',
          properties: { tool_call_id: callId, output: normalizeToolOutput(result), status: result.ok ? 'success' : 'error' },
        });
      }).catch((err: any) => {
        const message = err?.message || 'The Nexora workflow could not start.';
        appendLine('system', message);
        call.sendAppMessage({
          message_type: 'conversation',
          event_type: 'conversation.tool_result',
          properties: { tool_call_id: callId, output: message, status: 'error' },
        });
      }).finally(() => {
        setToolBusy(false);
        toolBusyRef.current = false;
      });
    });
    call.on('left-meeting', () => setCallState('ended'));
    call.on('error', (event: any) => setError(event?.errorMsg || 'The video call was interrupted.'));
    await call.join({ url: json.conversationUrl });
    if (!showcaseModeRef.current) {
      call.setLocalVideo(true);
    }
    attachDailyTracks(call);
    setCallState('live');
  };

  const startTwinCall = async () => {
    if (twinFace.provider === 'Nuance') {
      const twinConv = createNuanceConversation({
        token: async () => {
          const res = await apiFetch('/api/v1/nuance/session-token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              userUid,
              personaId: twinFace.id,
              candidateName: displayName,
              profileContext,
              agentCall: true,
              twinRole: true,
              twinGoal,
            }),
          });
          const json = await res.json().catch(() => null);
          if (!res.ok || !json?.ok || !json.token) throw new Error(json?.error || 'Could not start AI Twin.');
          return String(json.token);
        },
        maxSessionSeconds: 300,
        mediaDevices: { cameraEnabled: false },
      });
      twinNuanceRef.current = twinConv;
      const attachTwinNuance = () => {
        if (userVideoRef.current) twinConv.avatar.videoTrack?.attach(userVideoRef.current);
        if (twinAudioRef.current) twinConv.avatar.audioTrack?.attach(twinAudioRef.current);
      };
      twinConv.onChange((event) => {
        if (event.type === 'tracks-changed' || event.type === 'avatar-presented') attachTwinNuance();
        if (event.type === 'avatar-presented') {
          void twinConv.user.muteAudio().catch(() => undefined);
        }
      });
      twinConv.onInterfaceEvent((event) => {
        const type = String(event.type || '');
        if (type === 'session.output_transcript.delta' && event.delta) {
          const chunk = String(event.delta);
          appendLine('you', chunk, true);
          twinSpeechBufRef.current += chunk;
          scheduleShowcaseFlush('twin');
        }
        if (type === 'session.output_transcript.done' || type === 'response.done') {
          scheduleShowcaseFlush('twin', true);
        }
      });
      await twinConv.connect();
      await twinConv.user.muteAudio().catch(() => undefined);
      attachTwinNuance();
      return;
    }

    const res = await apiFetch('/api/v1/tavus/conversations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userUid,
        replicaId: twinFace.id,
        replicaName: twinFace.name,
        candidateName: displayName,
        profileContext,
        agentCall: true,
        twinRole: true,
        twinGoal,
      }),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.ok || !json.conversationUrl) throw new Error(json?.error || 'Could not prepare the AI Twin.');
    twinTavusConversationIdRef.current = typeof json.conversationId === 'string' ? json.conversationId : null;
    const twinCall = DailyIframe.createCallObject({ audioSource: false, videoSource: false });
    twinDailyRef.current = twinCall;
    const attachTwinDaily = () => {
      const remote = Object.values(twinCall.participants()).find((p) => !p.local);
      const remoteVideo = remote?.tracks?.video?.persistentTrack;
      const remoteAudio = remote?.tracks?.audio?.persistentTrack;
      if (remoteVideo && userVideoRef.current) {
        userVideoRef.current.srcObject = new MediaStream([remoteVideo]);
        void userVideoRef.current.play().catch(() => undefined);
      }
      if (remoteAudio && twinAudioRef.current) {
        twinAudioRef.current.srcObject = new MediaStream([remoteAudio]);
        void twinAudioRef.current.play().catch(() => undefined);
      }
    };
    twinCall.on('participant-joined', attachTwinDaily);
    twinCall.on('participant-updated', attachTwinDaily);
    twinCall.on('track-started', attachTwinDaily);
    twinCall.on('app-message', (event: any) => {
      let payload = event?.data;
      if (typeof payload === 'string') {
        try { payload = JSON.parse(payload); } catch { return; }
      }
      const type = payload?.event_type || payload?.event?.type;
      const props = payload?.properties || payload?.event?.properties || {};
      if ((type === 'conversation.utterance' || type === 'conversation.utterance.streaming') && String(props.role || '').toLowerCase() === 'replica') {
        const text = String(props.speech || props.text || '');
        if (text && type === 'conversation.utterance') {
          appendLine('you', text);
          void forwardShowcaseTurn('nexora', text);
        }
      }
    });
    await twinCall.join({ url: json.conversationUrl });
    attachTwinDaily();
  };

  const startCall = async () => {
    if (!userUid) {
      setError('Sign in to connect this call to your Nexora profile.');
      setIsOpen(false);
      onSignIn();
      return;
    }
    showcaseModeRef.current = isAdmin && showcaseMode;
    showcasePausedRef.current = false;
    showcaseTurnsRef.current = 0;
    showcaseExpectedSpeakerRef.current = 'nexora';
    nexoraSpeechBufRef.current = '';
    twinSpeechBufRef.current = '';
    setShowcasePaused(false);
    setMuted(showcaseModeRef.current);
    setCallState('connecting');
    setError('');
    setLines([]);
    setArtifacts([]);
    setApprovals([]);
    updatePendingJobReview(null);
    setElapsedSeconds(0);
    handledToolCallsRef.current.clear();
    webChatConversationIdRef.current = getAgentCallConversationId(userUid);
    try {
      if (selectedFace.provider === 'Nuance') await startNuanceCall();
      else await startTavusCall();
      if (showcaseModeRef.current) {
        await startTwinCall();
      }
      if (selectedFace.provider === 'Tavus') setCallState('live');
    } catch (err: any) {
      setError(err?.message || 'Could not start the Nexora video call.');
      setCallState('picker');
      await nuanceRef.current?.disconnect().catch(() => undefined);
      nuanceRef.current = null;
      if (dailyRef.current) {
        await dailyRef.current.leave().catch(() => undefined);
        await dailyRef.current.destroy().catch(() => undefined);
        dailyRef.current = null;
      }
    }
  };

  const endCall = async () => {
    if (nuanceRef.current) {
      await nuanceRef.current.disconnect().catch(() => undefined);
      nuanceRef.current = null;
    }
    if (localFallbackStreamRef.current) {
      localFallbackStreamRef.current.getTracks().forEach((track) => track.stop());
      localFallbackStreamRef.current = null;
    }
    if (dailyRef.current) {
      await dailyRef.current.leave().catch(() => undefined);
      await dailyRef.current.destroy().catch(() => undefined);
      dailyRef.current = null;
    }
    if (tavusConversationIdRef.current) {
      const convId = tavusConversationIdRef.current;
      tavusConversationIdRef.current = null;
      void apiFetch(`/api/v1/tavus/conversations/${encodeURIComponent(convId)}/end`, { method: 'POST' }).catch(() => undefined);
    }
    if (twinNuanceRef.current) {
      await twinNuanceRef.current.disconnect().catch(() => undefined);
      twinNuanceRef.current = null;
    }
    if (twinDailyRef.current) {
      await twinDailyRef.current.leave().catch(() => undefined);
      await twinDailyRef.current.destroy().catch(() => undefined);
      twinDailyRef.current = null;
    }
    if (twinTavusConversationIdRef.current) {
      const twinConvId = twinTavusConversationIdRef.current;
      twinTavusConversationIdRef.current = null;
      void apiFetch(`/api/v1/tavus/conversations/${encodeURIComponent(twinConvId)}/end`, { method: 'POST' }).catch(() => undefined);
    }
    if (nexoraSpeechTimerRef.current) window.clearTimeout(nexoraSpeechTimerRef.current);
    if (twinSpeechTimerRef.current) window.clearTimeout(twinSpeechTimerRef.current);
    webChatConversationIdRef.current = null;
    setCallState('ended');
  };

  const closeWidget = async () => {
    if (callState === 'live' || callState === 'connecting') await endCall();
    setIsOpen(false);
    setCallState('picker');
    setError('');
  };

  const toggleMute = () => {
    if (selectedFace.provider === 'Nuance' && nuanceRef.current) {
      if (muted) void nuanceRef.current.user.unmuteAudio();
      else void nuanceRef.current.user.muteAudio();
    } else if (dailyRef.current) {
      dailyRef.current.setLocalAudio(muted);
    }
    setMuted((value) => !value);
  };

  const toggleCamera = () => {
    if (localFallbackStreamRef.current) {
      localFallbackStreamRef.current.getVideoTracks().forEach((track) => {
        track.enabled = !cameraOn;
      });
    }
    if (selectedFace.provider === 'Nuance' && nuanceRef.current) {
      if (cameraOn) void nuanceRef.current.user.disableVideo();
      else void nuanceRef.current.user.enableVideo();
    } else if (dailyRef.current) {
      dailyRef.current.setLocalVideo(!cameraOn);
    }
    setCameraOn((value) => !value);
  };

  const decideApproval = async (approval: CallApproval, decision: 'approve' | 'reject') => {
    setApprovalBusyId(approval.id);
    const request = `${decision} the pending Nexora action "${approval.title}"${approval.description ? `: ${approval.description}` : ''}. The user explicitly chose ${decision} in the call modal.`;
    try {
      const result = await runNexoraAgent(request);
      appendLine('agent', result.message);
      // Remove the decided action from the pending list so the panel stays clean and fluent.
      setApprovals((previous) => previous.filter((item) => item.id !== approval.id));
      if (selectedFace.provider === 'Nuance' && nuanceRef.current?.state === 'connected') {
        await nuanceRef.current.sendInterfaceEvent({
          type: 'response.create',
          response: { instructions: `Tell the user this result in one short sentence: ${result.message}. Do not call any Nexora tool again for this already completed action.` },
        });
      } else if (dailyRef.current) {
        dailyRef.current.sendAppMessage({
          message_type: 'conversation', event_type: 'conversation.respond', properties: { text: result.message },
        }, '*');
      }
    } catch (err: any) {
      appendLine('system', err?.message || `Could not ${decision} that Nexora action.`);
    } finally {
      setApprovalBusyId(null);
    }
  };

  const approveDeliverable = async (artifact: CallArtifact) => {
    setToolBusy(true);
    appendLine('system', `Approving ${artifact.fileName} and starting Nexora submission…`);
    try {
      const result = await runNexoraAgent(`Approve & Submit ${artifact.fileName}`);
      appendLine(result.ok ? 'agent' : 'system', result.message);
      if (result.ok && selectedFace.provider === 'Nuance' && nuanceRef.current?.state === 'connected') {
        await nuanceRef.current.sendInterfaceEvent({
          type: 'response.create',
          response: { instructions: `Tell the user this Nexora result in one concise sentence: ${result.message}. Do not call any tool again for this completed action.` },
        });
      } else if (result.ok && dailyRef.current) {
        dailyRef.current.sendAppMessage({
          message_type: 'conversation', event_type: 'conversation.respond', properties: { text: result.message },
        }, '*');
      }
    } catch (err: any) {
      appendLine('system', err?.message || 'Could not approve and submit that deliverable.');
    } finally {
      setToolBusy(false);
    }
  };

  const submitSelectedRoles = async () => {
    const review = pendingJobReviewRef.current;
    if (!review) return;
    const ids = selectedReviewIdsRef.current;
    if (!ids.length) {
      setError('Choose at least one role before submitting.');
      return;
    }
    setError('');
    const result = await finishJobReview(review, ids);
    appendLine(result.ok ? 'agent' : 'system', result.message);
    if (result.ok && selectedFace.provider === 'Nuance' && nuanceRef.current?.state === 'connected') {
      await nuanceRef.current.sendInterfaceEvent({
        type: 'response.create',
        response: { instructions: `Tell the user the Nexora result in one concise sentence: ${result.message}. Do not call a tool again for this completed submission.` },
      });
    } else if (result.ok && dailyRef.current) {
      dailyRef.current.sendAppMessage({
        message_type: 'conversation', event_type: 'conversation.respond', properties: { text: result.message },
      }, '*');
    }
  };

  const formatElapsed = `${Math.floor(elapsedSeconds / 60).toString().padStart(2, '0')}:${(elapsedSeconds % 60).toString().padStart(2, '0')}`;
  const isCallActive = callState === 'connecting' || callState === 'live';

  return (
    <>
      <button
        type="button"
        aria-label="Talk to a Nexora AI agent"
        title="Talk to Nexora"
        onClick={() => { setIsOpen(true); setCallState('picker'); }}
        style={{
          display: 'grid', placeItems: 'center', width: 48, height: 48, margin: '13px auto 0',
          border: '1px solid rgba(125,211,252,.48)', borderRadius: '50%',
          background: 'linear-gradient(135deg,#0e7490 0%,#3730a3 100%)', color: '#f8fafc',
          boxShadow: '0 10px 30px rgba(8,145,178,.27), inset 0 1px rgba(255,255,255,.16)',
          cursor: 'pointer',
        }}
      >
        <Video size={20} />
      </button>

      {isOpen && (
        <div
          onMouseDown={(event) => { if (event.target === event.currentTarget) void closeWidget(); }}
          style={{ position: 'fixed', inset: 0, zIndex: 1100, background: 'rgba(1,5,14,.78)', backdropFilter: 'blur(14px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: isMobile ? 10 : 28 }}
        >
          <section style={{ width: 'min(1100px, 100%)', height: isMobile ? 'min(94dvh, 900px)' : 'min(760px, 92vh)', overflow: 'hidden', borderRadius: isMobile ? 20 : 28, color: '#e2e8f0', background: 'radial-gradient(ellipse at 50% -30%,rgba(34,211,238,.13),transparent 42%),linear-gradient(145deg,#0b1220,#070b13 55%,#0b1020)', border: '1px solid rgba(148,163,184,.2)', boxShadow: '0 30px 100px rgba(0,0,0,.62)', display: 'flex', flexDirection: 'column' }}>
            <header style={{ height: 68, minHeight: 68, display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: isMobile ? '0 15px' : '0 24px', borderBottom: '1px solid rgba(148,163,184,.12)', background: 'rgba(255,255,255,.025)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                {callState !== 'picker' && <button onClick={() => void closeWidget()} style={iconButton}><ArrowLeft size={17} /></button>}
                <div style={{ width: 36, height: 36, display: 'grid', placeItems: 'center', borderRadius: 12, background: 'linear-gradient(135deg,#0891b2,#4f46e5)' }}><Sparkles size={18} /></div>
                <div><div style={{ color: '#f8fafc', fontWeight: 800, letterSpacing: '-.02em' }}>Nexora Agent Room</div><div style={{ fontSize: 11, color: '#94a3b8' }}>Private, face-to-face help from Nexora AI</div></div>
              </div>
              <button aria-label="Close agent room" onClick={() => void closeWidget()} style={iconButton}><X size={18} /></button>
            </header>

            {callState === 'picker' || callState === 'ended' ? (
              <div style={{ padding: isMobile ? 18 : 34, overflowY: 'auto', flex: 1 }}>
                <div style={{ maxWidth: 710, margin: '4px auto 22px', textAlign: 'center' }}>
                  <div style={{ color: '#67e8f9', textTransform: 'uppercase', letterSpacing: '.16em', fontSize: 10, fontWeight: 800 }}>Your Nexora concierge</div>
                  <h2 style={{ color: '#f8fafc', fontSize: isMobile ? 25 : 34, lineHeight: 1.12, letterSpacing: '-.04em', margin: '9px 0' }}>Choose the face you’d like to talk to</h2>
                  <p style={{ color: '#9ca3af', fontSize: 13, lineHeight: 1.6, margin: 0 }}>Tell your agent what you want done. It will work out which Nexora service to use during the conversation.</p>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: `repeat(${isMobile ? 2 : 4}, minmax(0,1fr))`, gap: 12, maxWidth: 900, margin: '0 auto' }}>
                  {faces.map((face) => {
                    const chosen = selectedFace.id === face.id && selectedFace.provider === face.provider;
                    return (
                      <button key={`${face.provider}-${face.id}`} onClick={() => setSelectedFace(face)} style={{ textAlign: 'left', padding: 0, borderRadius: 17, overflow: 'hidden', border: chosen ? '1px solid #67e8f9' : '1px solid rgba(148,163,184,.15)', background: chosen ? 'rgba(8,145,178,.12)' : 'rgba(255,255,255,.035)', color: '#e2e8f0', cursor: 'pointer', boxShadow: chosen ? '0 0 0 2px rgba(34,211,238,.1)' : 'none' }}>
                        <div style={{ height: isMobile ? 102 : 126, position: 'relative', overflow: 'hidden', background: face.provider === 'Tavus' ? 'linear-gradient(145deg,#172554,#164e63)' : 'linear-gradient(145deg,#312e81,#164e63)' }}>
                          {face.image ? <img src={face.image} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : <div style={{ width: '100%', height: '100%', display: 'grid', placeItems: 'center', fontSize: 40, fontWeight: 800, color: 'rgba(255,255,255,.84)' }}>{face.name.slice(0, 1)}</div>}
                          <span style={{ position: 'absolute', left: 8, top: 8, borderRadius: 999, padding: '4px 7px', background: 'rgba(2,6,23,.68)', color: '#bae6fd', fontSize: 9, fontWeight: 750 }}>{face.provider}</span>
                          {chosen && <span style={{ position: 'absolute', right: 8, top: 8, width: 22, height: 22, display: 'grid', placeItems: 'center', borderRadius: '50%', background: '#0891b2', color: 'white' }}><Check size={13} /></span>}
                        </div>
                        <div style={{ padding: '10px 11px 12px' }}><div style={{ color: '#f8fafc', fontSize: 13, fontWeight: 800 }}>{face.name}</div><div style={{ marginTop: 3, color: '#94a3b8', fontSize: 10, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{face.detail}</div></div>
                      </button>
                    );
                  })}
                </div>
                {isAdmin && (
                  <div style={{ maxWidth: 900, margin: '18px auto 0', padding: 14, borderRadius: 16, border: showcaseMode ? '1px solid rgba(103,232,249,.45)' : '1px solid rgba(148,163,184,.16)', background: showcaseMode ? 'rgba(8,145,178,.1)' : 'rgba(255,255,255,.025)' }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 9, cursor: 'pointer', fontSize: 12, fontWeight: 750, color: '#e0f2fe' }}>
                      <input type="checkbox" checked={showcaseMode} onChange={(e) => setShowcaseMode(e.target.checked)} />
                      🎭 Admin 2-Agent Showcase Mode (AI Twin replaces your webcam & talks to Nexora Agent)
                    </label>
                    {showcaseMode && (
                      <div style={{ marginTop: 12, display: 'grid', gap: 10 }}>
                        <div>
                          <div style={{ fontSize: 11, color: '#94a3b8', marginBottom: 6 }}>Choose Your AI Twin (replaces your webcam):</div>
                          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                            {faces.map((face) => {
                              const picked = twinFace.id === face.id && twinFace.provider === face.provider;
                              return (
                                <button key={`twin-${face.provider}-${face.id}`} type="button" onClick={() => setTwinFace(face)} style={{ padding: '6px 11px', borderRadius: 999, fontSize: 11, fontWeight: 700, cursor: 'pointer', border: picked ? '1px solid #67e8f9' : '1px solid rgba(148,163,184,.2)', background: picked ? 'rgba(8,145,178,.28)' : 'rgba(255,255,255,.04)', color: '#f8fafc' }}>
                                  {face.name} ({face.provider})
                                </button>
                              );
                            })}
                          </div>
                        </div>
                        <div>
                          <div style={{ fontSize: 11, color: '#94a3b8', marginBottom: 5 }}>Your AI Twin&apos;s Showcase Goal:</div>
                          <textarea rows={2} value={twinGoal} onChange={(e) => setTwinGoal(e.target.value)} style={{ width: '100%', borderRadius: 10, border: '1px solid rgba(148,163,184,.22)', background: 'rgba(2,6,23,.6)', color: '#f8fafc', padding: 9, fontSize: 12, resize: 'vertical' }} />
                        </div>
                      </div>
                    )}
                  </div>
                )}
                {error && <div style={{ maxWidth: 640, margin: '16px auto 0', color: '#fca5a5', fontSize: 12, textAlign: 'center' }}>{error}</div>}
                {!userUid && <div style={{ color: '#fbbf24', textAlign: 'center', fontSize: 12, marginTop: 15 }}>Sign in so your call can use your Nexora profile and start a workflow.</div>}
                <div style={{ display: 'flex', justifyContent: 'center', marginTop: 21 }}>
                  <button onClick={() => void startCall()} style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 9, border: '1px solid rgba(103,232,249,.45)', borderRadius: 12, padding: '12px 20px', color: '#ecfeff', background: 'linear-gradient(135deg,#0e7490,#4338ca)', cursor: 'pointer', fontWeight: 800, fontSize: 13 }}><VideoIcon /> {showcaseMode && isAdmin ? `Start 2-Agent Showcase (${twinFace.name} ↔ ${selectedFace.name})` : `Start video call with ${selectedFace.name}`}</button>
                </div>
                <p style={{ textAlign: 'center', color: '#64748b', fontSize: 10, margin: '11px auto 0' }}>Your agent will ask before starting a workflow. External applications and outreach still require your review.</p>
              </div>
            ) : (
              <div style={{ flex: 1, minHeight: 0, display: 'grid', gridTemplateColumns: isMobile ? '1fr' : 'minmax(0,1.65fr) minmax(280px,.85fr)' }}>
                <div style={{ position: 'relative', minHeight: isMobile ? 300 : 0, background: 'radial-gradient(ellipse at center,rgba(8,145,178,.12),transparent 58%),#050914', overflow: 'hidden' }}>
                  <video ref={avatarVideoRef} autoPlay playsInline style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', background: '#050914' }} />
                  <audio ref={avatarAudioRef} autoPlay />
                  <audio ref={twinAudioRef} autoPlay />
                  <video ref={userVideoRef} autoPlay muted playsInline style={{ position: 'absolute', right: 16, bottom: 16, width: isMobile ? 90 : 145, aspectRatio: '3/4', objectFit: 'cover', borderRadius: 15, border: '1px solid rgba(255,255,255,.22)', background: '#111827', boxShadow: '0 12px 35px rgba(0,0,0,.4)' }} />
                  {showcaseMode && isAdmin && <div style={{ position: 'absolute', right: 22, bottom: 22, padding: '3px 7px', borderRadius: 6, background: 'rgba(2,6,23,.76)', color: '#67e8f9', fontSize: 9, fontWeight: 800 }}>AI TWIN · {twinFace.name}</div>}
                  <div style={{ position: 'absolute', left: 16, top: 16, padding: '7px 10px', borderRadius: 999, background: 'rgba(2,6,23,.68)', border: '1px solid rgba(255,255,255,.1)', color: callState === 'connecting' ? '#fcd34d' : '#a7f3d0', fontSize: 10, fontWeight: 750 }}>{callState === 'connecting' ? 'CONNECTING' : `LIVE · ${formatElapsed}`}</div>
                  {toolBusy && <div style={{ position: 'absolute', left: 16, bottom: 16, display: 'flex', alignItems: 'center', gap: 8, borderRadius: 10, padding: '9px 11px', background: 'rgba(2,6,23,.78)', color: '#bae6fd', fontSize: 11 }}><LoaderCircle size={14} className="animate-spin" /> Nexora is working on your request</div>}
                  {callState === 'connecting' && <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', background: 'rgba(2,6,23,.45)', color: '#e0f2fe', fontSize: 13, fontWeight: 700 }}>Preparing your video room…</div>}
                </div>
                <aside style={{ minHeight: 0, display: 'flex', flexDirection: 'column', borderLeft: isMobile ? 'none' : '1px solid rgba(148,163,184,.12)', background: 'rgba(15,23,42,.55)' }}>
                  <div style={{ padding: '15px 16px 11px', borderBottom: '1px solid rgba(148,163,184,.1)' }}><div style={{ color: '#f8fafc', fontWeight: 800, fontSize: 13 }}>{selectedFace.name} · Nexora Agent</div><div style={{ color: '#94a3b8', fontSize: 10, marginTop: 3 }}>Tell me what you want to accomplish</div></div>
                  {(pendingJobReview || artifacts.length > 0 || approvals.length > 0) && (
                    <div style={{ flexShrink: 0, maxHeight: '46%', overflowY: 'auto', padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 9, borderBottom: '1px solid rgba(148,163,184,.14)', background: 'rgba(15,23,42,.82)' }}>
                      {pendingJobReview && (
                        <div style={{ ...artifactCard, borderColor: 'rgba(251,191,36,.34)' }}>
                          <div style={{ color: '#fcd34d', fontSize: 10, fontWeight: 850, letterSpacing: '.07em', textTransform: 'uppercase' }}>Choose roles to submit</div>
                          <div style={{ color: '#aab8ca', fontSize: 10, lineHeight: 1.45, marginTop: 4 }}>Nexora found {pendingJobReview.targets.length} matching roles. Nothing has been submitted yet.</div>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 9 }}>
                            {pendingJobReview.targets.map((target) => {
                              const checked = selectedReviewIds.includes(target.id);
                              return (
                                <label key={target.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: 8, borderRadius: 9, border: '1px solid rgba(148,163,184,.13)', background: checked ? 'rgba(8,145,178,.12)' : 'rgba(255,255,255,.025)', cursor: 'pointer' }}>
                                  <input type="checkbox" checked={checked} onChange={(event) => {
                                    const next = event.target.checked ? [...selectedReviewIdsRef.current, target.id] : selectedReviewIdsRef.current.filter((id) => id !== target.id);
                                    selectedReviewIdsRef.current = next;
                                    setSelectedReviewIds(next);
                                  }} />
                                  <span style={{ minWidth: 0 }}>
                                    <span style={{ display: 'block', color: '#f8fafc', fontSize: 10, fontWeight: 750 }}>{target.name}{target.company ? ` · ${target.company}` : ''}</span>
                                    <span style={{ display: 'block', color: '#94a3b8', fontSize: 9, marginTop: 3 }}>{[target.location, target.category, typeof target.matchScore === 'number' ? `${target.matchScore}% match` : ''].filter(Boolean).join(' · ')}</span>
                                    {(target.fitReason || target.focusSummary) && <span style={{ display: 'block', color: '#b6c4d5', fontSize: 9, lineHeight: 1.4, marginTop: 4 }}>{target.fitReason || target.focusSummary}</span>}
                                    {target.applicationUrl && <a href={target.applicationUrl} target="_blank" rel="noreferrer" onClick={(event) => event.stopPropagation()} style={{ display: 'inline-block', color: '#7dd3fc', fontSize: 9, marginTop: 4 }}>View role</a>}
                                  </span>
                                </label>
                              );
                            })}
                          </div>
                          {(hasNexoraInterview || savedTranscripts.length > 0) && (
                            <div style={{ marginTop: 10, padding: '8px 9px', borderRadius: 9, border: '1px solid rgba(56,189,248,.22)', background: 'rgba(14,116,144,.12)', display: 'flex', flexDirection: 'column', gap: 6 }}>
                              <div style={{ color: '#bae6fd', fontSize: 9, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '.06em' }}>Optional Attachments</div>
                              {hasNexoraInterview && (
                                <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 10, color: '#e2e8f0', cursor: 'pointer' }}>
                                  <input
                                    type="checkbox"
                                    checked={includeNexoraInterview}
                                    onChange={(e) => {
                                      includeInterviewRef.current = e.target.checked;
                                      setIncludeNexoraInterview(e.target.checked);
                                    }}
                                  />
                                  Attach Nexora Practice Interview link
                                </label>
                              )}
                              {savedTranscripts.length > 0 && (
                                <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 10, color: '#e2e8f0', cursor: 'pointer' }}>
                                  <input
                                    type="checkbox"
                                    checked={includeAssessmentTranscript}
                                    onChange={(e) => {
                                      includeTranscriptRef.current = e.target.checked;
                                      setIncludeAssessmentTranscript(e.target.checked);
                                      if (e.target.checked && !transcriptIdRef.current) {
                                        const bestId = savedTranscripts.find((t) => t.passed)?.id || savedTranscripts[0]?.id || '';
                                        transcriptIdRef.current = bestId;
                                        setSelectedTranscriptId(bestId);
                                      }
                                    }}
                                  />
                                  Attach Employment Assignment Transcript{savedTranscripts[0] ? ` (${savedTranscripts[0].assignmentTitle})` : ''}
                                </label>
                              )}
                            </div>
                          )}
                          <button type="button" disabled={!selectedReviewIds.length || toolBusy} onClick={() => void submitSelectedRoles()} style={{ ...smallActionButton, marginTop: 10, color: '#a7f3d0', borderColor: 'rgba(52,211,153,.35)', width: '100%', padding: '9px 10px', opacity: selectedReviewIds.length && !toolBusy ? 1 : .5 }}>
                            {toolBusy ? 'Submitting…' : `Approve & submit ${selectedReviewIds.length} role${selectedReviewIds.length === 1 ? '' : 's'}`}
                          </button>
                          <button type="button" disabled={toolBusy} onClick={() => void finishJobReview(pendingJobReview, []).then((result) => appendLine('agent', result.message))} style={{ ...smallActionButton, marginTop: 6, width: '100%', color: '#fda4af', borderColor: 'rgba(251,113,133,.25)' }}>Cancel role review</button>
                        </div>
                      )}
                      {artifacts.map((artifact, index) => (
                        <div key={`${artifact.downloadUrl}-${index}`} style={artifactCard}>
                          <div style={{ color: '#67e8f9', fontSize: 9, fontWeight: 800, letterSpacing: '.08em', textTransform: 'uppercase' }}>{artifact.docLabel || artifact.docKind || 'Nexora file'}</div>
                          <div style={{ color: '#f8fafc', fontSize: 11, fontWeight: 700, marginTop: 4, overflowWrap: 'anywhere' }}>{artifact.fileName}</div>
                          <div style={{ display: 'flex', gap: 7, marginTop: 9 }}>
                            <button type="button" onClick={() => setPreviewArtifact(artifact)} style={{ ...smallActionButton, marginTop: 0 }}>View file</button>
                            {!pendingJobReview && !approvals.length && (
                              <button type="button" disabled={toolBusy} onClick={() => void approveDeliverable(artifact)} style={{ ...smallActionButton, marginTop: 0, color: '#a7f3d0', borderColor: 'rgba(52,211,153,.35)', opacity: toolBusy ? 0.5 : 1 }}>
                                {toolBusy ? 'Submitting…' : 'Approve & Submit'}
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                      {approvals.map((approval) => (
                        <div key={approval.id} style={{ ...artifactCard, borderColor: 'rgba(251,191,36,.28)' }}>
                          <div style={{ color: '#fcd34d', fontSize: 9, fontWeight: 800, letterSpacing: '.08em', textTransform: 'uppercase' }}>Needs your decision</div>
                          <div style={{ color: '#f8fafc', fontSize: 11, fontWeight: 700, marginTop: 4 }}>{approval.title}</div>
                          {approval.description && <div style={{ color: '#aab8ca', fontSize: 10, lineHeight: 1.45, marginTop: 5 }}>{approval.description}</div>}
                          <div style={{ display: 'flex', gap: 7, marginTop: 9 }}>
                            <button type="button" disabled={Boolean(approvalBusyId)} onClick={() => void decideApproval(approval, 'approve')} style={{ ...smallActionButton, marginTop: 0, color: '#a7f3d0', borderColor: 'rgba(52,211,153,.3)' }}>{approvalBusyId === approval.id ? 'Approving…' : 'Approve'}</button>
                            <button type="button" disabled={Boolean(approvalBusyId)} onClick={() => void decideApproval(approval, 'reject')} style={{ ...smallActionButton, marginTop: 0, color: '#fda4af', borderColor: 'rgba(251,113,133,.28)' }}>Reject</button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 14, display: 'flex', flexDirection: 'column', gap: 9 }}>
                    {currentCv?.fileName && currentCv.downloadUrl && (
                      <details style={artifactCard}>
                        <summary style={{ color: '#a5b4c7', cursor: 'pointer', fontSize: 10, fontWeight: 700 }}>Saved CV used for matching</summary>
                        <div style={{ color: '#f8fafc', fontSize: 11, fontWeight: 700, marginTop: 7, overflowWrap: 'anywhere' }}>{currentCv.fileName}</div>
                        <button type="button" onClick={() => setPreviewArtifact({ fileName: currentCv.fileName!, downloadUrl: currentCv.downloadUrl!, mimeType: currentCv.mimeType, docKind: 'CV' })} style={smallActionButton}>View CV</button>
                      </details>
                    )}
                    {!lines.length && <div style={{ margin: 'auto 0', padding: 14, borderRadius: 14, border: '1px solid rgba(148,163,184,.12)', background: 'rgba(255,255,255,.025)', color: '#94a3b8', fontSize: 12, lineHeight: 1.6 }}>Say what you want help with. You can ask Nexora to help with a job search, investors, business growth, assignments, or another task.</div>}
                    {lines.map((line) => <div key={line.id} style={{ alignSelf: line.speaker === 'you' ? 'flex-end' : 'flex-start', maxWidth: '94%', padding: '9px 11px', borderRadius: 12, border: `1px solid ${line.speaker === 'you' ? 'rgba(34,211,238,.2)' : 'rgba(148,163,184,.12)'}`, background: line.speaker === 'you' ? 'rgba(8,145,178,.17)' : 'rgba(255,255,255,.035)', color: line.speaker === 'system' ? '#7dd3fc' : '#dbeafe', fontSize: 11, lineHeight: 1.5 }}>{line.text}</div>)}
                    <div ref={chatEndRef} />
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'center', gap: 10, padding: 12, borderTop: '1px solid rgba(148,163,184,.1)' }}>
                    {showcaseMode && isAdmin && (
                      <button
                        type="button"
                        onClick={() => {
                          const next = !showcasePausedRef.current;
                          showcasePausedRef.current = next;
                          setShowcasePaused(next);
                        }}
                        style={{ ...smallActionButton, marginTop: 0, padding: '0 12px', color: showcasePaused ? '#a7f3d0' : '#fcd34d', borderColor: showcasePaused ? 'rgba(52,211,153,.35)' : 'rgba(251,191,36,.35)' }}
                      >
                        {showcasePaused ? 'Resume Showcase' : 'Pause Showcase'}
                      </button>
                    )}
                    <button onClick={toggleMute} style={{ ...iconButton, background: muted ? 'rgba(239,68,68,.2)' : 'rgba(255,255,255,.06)' }} aria-label={muted ? 'Unmute microphone' : 'Mute microphone'}>{muted ? <MicOff size={16} /> : <Mic size={16} />}</button>
                    <button onClick={toggleCamera} style={{ ...iconButton, background: !cameraOn ? 'rgba(239,68,68,.2)' : 'rgba(255,255,255,.06)' }} aria-label={cameraOn ? 'Turn camera off' : 'Turn camera on'}>{cameraOn ? <Camera size={16} /> : <CameraOff size={16} />}</button>
                    <button onClick={() => void endCall()} style={{ display: 'inline-flex', alignItems: 'center', gap: 7, border: '1px solid rgba(248,113,113,.35)', borderRadius: 999, padding: '9px 16px', background: '#991b1b', color: '#fff', cursor: 'pointer', fontSize: 11, fontWeight: 800 }}><PhoneOff size={15} /> End call</button>
                  </div>
                  {error && <div style={{ padding: '0 14px 12px', color: '#fca5a5', fontSize: 11 }}>{error}</div>}
                </aside>
              </div>
            )}
            {previewArtifact && (
              <div style={{ position: 'absolute', inset: 0, zIndex: 2, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: isMobile ? 10 : 34, background: 'rgba(1,5,14,.88)', backdropFilter: 'blur(8px)' }}>
                <div style={{ width: 'min(900px,100%)', height: 'min(86%,760px)', display: 'flex', flexDirection: 'column', border: '1px solid rgba(148,163,184,.2)', borderRadius: 18, overflow: 'hidden', background: '#0b1220' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '11px 14px', color: '#f8fafc', fontSize: 12, fontWeight: 750 }}>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{previewArtifact.fileName}</span>
                    <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
                      <a href={resolveApiUrl(previewArtifact.downloadUrl)} target="_blank" rel="noreferrer" style={{ ...smallActionButton, textDecoration: 'none', marginTop: 0 }}>Open / download</a>
                      <button type="button" onClick={() => setPreviewArtifact(null)} style={iconButton} aria-label="Close document preview"><X size={16} /></button>
                    </div>
                  </div>
                  <iframe title={`Preview ${previewArtifact.fileName}`} src={resolveApiUrl(previewArtifact.downloadUrl)} style={{ flex: 1, width: '100%', border: 0, background: 'white' }} />
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </>
  );
};

const iconButton: React.CSSProperties = {
  width: 36, height: 36, display: 'grid', placeItems: 'center', borderRadius: 11,
  border: '1px solid rgba(148,163,184,.15)', color: '#cbd5e1', background: 'rgba(255,255,255,.04)', cursor: 'pointer',
};

const artifactCard: React.CSSProperties = {
  padding: 10,
  borderRadius: 12,
  border: '1px solid rgba(103,232,249,.2)',
  background: 'rgba(8,145,178,.07)',
};

const smallActionButton: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', marginTop: 8,
  padding: '6px 10px', borderRadius: 8, border: '1px solid rgba(103,232,249,.28)',
  color: '#bae6fd', background: 'rgba(8,145,178,.12)', cursor: 'pointer', fontSize: 10, fontWeight: 750,
};

const VideoIcon: React.FC = () => <span style={{ width: 19, height: 19, display: 'grid', placeItems: 'center', border: '1.5px solid currentColor', borderRadius: 5, fontSize: 10 }}>▶</span>;
