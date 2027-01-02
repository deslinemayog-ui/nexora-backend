import { AgentType } from '../../database/types';
import type { NexoraRepository } from '../../database/repository';
import { platformStore } from '../../modules/platform/platform.store';
import { businessGrowthStore } from '../../modules/business-growth/business-growth.store';
import { businessGrowthService } from '../../modules/business-growth/business-growth.service';
import { hireAgentService } from '../../modules/hire-agent/hire-agent.service';
import { autopilotService, type AutopilotAgentType } from '../../tools/autopilot.service';
import { clientEmailSenderService } from '../../tools/client-email-sender.service';
import { sendMail } from '../../tools/email.service';
import { createOutboundVapiCall } from '../../modules/vapi/vapi.assistant-config';
import { evaluateInvestorConflictsAndPolymorph } from '../../tools/investor-conflict-shield.service';
import { investorDiscoveryService } from '../../tools/investor-discovery.service';
import { paystackService } from '../../tools/paystack.service';
import { pitchRoomService } from '../../tools/pitch-room.service';
import { getLivePricingConfig } from '../../tools/pricing.service';
import { renderInteractiveAsFallbackText } from './meta-cloud.client';
import {
  whatsappAccountSyncService,
  type SyncedUserDocument,
  type SyncedUserTask,
} from './whatsapp-account-sync.service';
import {
  getPublicWebBaseUrl,
  whatsappAuthService,
  type ResolvedWhatsAppIdentity,
} from './whatsapp-auth.service';
import {
  formatForWhatsApp,
  formatWhatsAppDocTitle,
  formatWhatsAppFileName,
  WA_RULE,
  waBorderedRows,
  waCallout,
  waCardSections,
} from './whatsapp.formatter';
import type { WhatsAppInteractiveMessage, WhatsAppListRow } from './whatsapp.types';

export interface ConciergeMediaPayload {
  buffer: Buffer;
  mimeType: string;
  fileName: string;
  caption?: string;
}

export interface ConciergeHandlingResult {
  handled: boolean;
  replyText?: string;
  interactive?: WhatsAppInteractiveMessage;
  followUpInteractive?: WhatsAppInteractiveMessage;
  mediaToSend?: ConciergeMediaPayload[];
  routedAgent?: AgentType;
  /** When set, Orchestrator continues executing the specialist agent with this transformed prompt & agent */
  forwardToAgent?: {
    prompt: string;
    preferredAgent: AgentType;
    maxSubmissions?: number;
    activeFirestoreTaskId?: string;
    jobAttachments?: { includeNexoraInterview: boolean; includeAssessmentTranscript: boolean; assignmentTranscriptId?: string };
  };
}

export interface ActiveWhatsAppWorkspaceContext {
  activeDocument?: {
    doc: SyncedUserDocument;
    extractedText: string;
    attachedAtMs: number;
  };
  activeTask?: {
    task: SyncedUserTask;
    resumedAtMs: number;
  };
}

interface ActiveInvestorChallengeSession {
  kind: 'INVESTOR_CHALLENGE';
  pitchRoomId: string;
  companyName: string;
  partnerIdx: number;
  history: Array<{
    role: 'partner' | 'founder';
    partnerName?: string;
    partnerRole?: string;
    content: string;
    weaknessFlag?: string;
  }>;
  updatedAtMs: number;
}

interface ActiveMeetingWizardSession {
  kind: 'MEETING_WIZARD';
  step: 'PICK_FACE' | 'MEETING_URL' | 'INSTRUCTIONS' | 'DURATION' | 'CONFIRM';
  faces: Array<{
    faceId: string;
    faceName: string;
    defaultVoiceId?: string | null;
    isCustom?: boolean;
    thumbnailImageUrl?: string;
    thumbnailVideoUrl?: string;
  }>;
  selectedFaceId?: string;
  selectedFaceName?: string;
  selectedVoiceId?: string;
  meetingUrl?: string;
  title?: string;
  instructions?: string;
  durationMinutes?: number;
  updatedAtMs: number;
}

interface ActiveRedesignBriefSession {
  kind: 'REDESIGN_BRIEF';
  agentType: AgentType;
  subMode?: 'DECK' | 'PLAN' | 'BOTH';
  sourceDocName?: string;
  sourceDocText?: string;
  updatedAtMs: number;
}

interface ActiveSubmissionCountSession {
  kind: 'SUBMISSION_COUNT';
  agentType: AgentType;
  count: number;
  updatedAtMs: number;
}

interface ActiveSubmissionAttachmentsSession {
  kind: 'SUBMISSION_ATTACHMENTS';
  agentType: AgentType;
  count: number;
  includeInterviewAvailable: boolean;
  includeTranscriptAvailable: boolean;
  assignmentTranscriptId?: string;
  updatedAtMs: number;
}

interface ActiveGrowWizardSession {
  kind: 'GROW_WIZARD';
  step: 'COMPANY_OFFER' | 'TARGET_CUSTOMER' | 'TARGET_REGION';
  companyName?: string;
  offerSummary?: string;
  targetCustomer?: string;
  updatedAtMs: number;
}

interface ActiveEmailSmtpSession {
  kind: 'EMAIL_SMTP_SETUP';
  updatedAtMs: number;
}

type ActiveWhatsAppSession =
  | ActiveInvestorChallengeSession
  | ActiveMeetingWizardSession
  | ActiveRedesignBriefSession
  | ActiveSubmissionCountSession
  | ActiveSubmissionAttachmentsSession
  | ActiveGrowWizardSession
  | ActiveEmailSmtpSession;

const SESSION_TTL_MS = 45 * 60 * 1000;
const WORKSPACE_CONTEXT_TTL_MS = 90 * 60 * 1000;
const DOCS_PAGE_SIZE = 4;
const TASKS_PAGE_SIZE = 4;
const TASK_MSGS_PAGE_SIZE = 4;

function shortLabel(raw: string, maxLen: number): string {
  const clean = String(raw || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatShortDate(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime()) || d.getTime() <= 0) return '';
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
}

function formatDateTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime()) || d.getTime() <= 0) return '';
  return d.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function agentLabel(agentType: string): string {
  switch (agentType) {
    case 'JOB_AGENT':
      return 'AI Job Agent';
    case 'VISA_AGENT':
      return 'Visa & Relocation';
    case 'INVESTOR_AGENT':
      return 'Investor Studio';
    case 'EDUCATION_AGENT':
      return 'Scholarship Agent';
    case 'MEETING_AGENT':
      return 'AI Video Agent';
    default:
      return 'Nexora AI';
  }
}

function agentTargetNoun(agentType: AgentType): string {
  switch (agentType) {
    case AgentType.JOB_AGENT:
      return 'verified job openings';
    case AgentType.VISA_AGENT:
      return 'visa-sponsored roles & relocation portals';
    case AgentType.INVESTOR_AGENT:
      return 'matched VCs & investors (IP-safe Pitch Deck only)';
    case AgentType.EDUCATION_AGENT:
      return 'matched scholarships & admissions portals';
    default:
      return 'verified opportunities';
  }
}

function redesignDocTitle(agentType: AgentType, subMode?: 'DECK' | 'PLAN' | 'BOTH'): string {
  if (agentType === AgentType.JOB_AGENT) return 'ATS CV';
  if (agentType === AgentType.VISA_AGENT) return 'Relocation & Visa Dossier + International CV';
  if (agentType === AgentType.EDUCATION_AGENT) return 'Statement of Purpose & Academic CV';
  if (agentType === AgentType.INVESTOR_AGENT) {
    if (subMode === 'DECK') return 'Investor Pitch Deck';
    if (subMode === 'PLAN') return 'Investor Business Plan';
    return 'Pitch Deck & Business Plan';
  }
  return 'Document';
}

function resolveNativeGreetingPrefix(rawText: string): string | undefined {
  const lower = String(rawText || '').trim().toLowerCase();
  if (/^(?:sawubona|sanibonani)\b/.test(lower)) return 'Sawubona!';
  if (/^(?:molo|molweni)\b/.test(lower)) return 'Molo!';
  if (/^(?:dumela|dumelang)\b/.test(lower)) return 'Dumela!';
  if (/^thobela\b/.test(lower)) return 'Thobela!';
  if (/^avuxeni\b/.test(lower)) return 'Avuxeni!';
  if (/^ndaa\b/.test(lower)) return 'Ndaa!';
  if (/^lotjhani\b/.test(lower)) return 'Lotjhani!';
  if (/^(?:goeie\s*m(?:ô|o)re|hallo)\b/.test(lower)) return 'Goeiedag!';
  if (/^(?:mhoro|mhoroi|makadii|maswera\s+sei|mangwanani|masikati|manheru|ndiripo)\b/.test(lower)) return 'Mhoro!';
  if (/^(?:habari|jambo|mambo|salama)\b/.test(lower)) return 'Habari!';
  if (/^(?:bonjour|salut|bonsoir)\b/.test(lower)) return 'Bonjour!';
  if (/^(?:olá|ola|oi|bom\s+dia)\b/.test(lower)) return 'Olá!';
  if (/^(?:hola|buenos\s+d(?:í|i)as)\b/.test(lower)) return 'Hola!';
  if (/^(?:salam|marhaba)\b/.test(lower)) return 'Marhaba!';
  if (/^(?:bawo\s+ni)\b/.test(lower)) return 'Bawo ni!';
  if (/^sannu\b/.test(lower)) return 'Sannu!';
  if (/^kedu\b/.test(lower)) return 'Kedu!';
  if (/^namaste\b/.test(lower)) return 'Namaste!';
  return undefined;
}

function mapStringToAgentType(agentType?: string): AgentType {
  switch (agentType) {
    case 'JOB_AGENT':
      return AgentType.JOB_AGENT;
    case 'VISA_AGENT':
      return AgentType.VISA_AGENT;
    case 'INVESTOR_AGENT':
      return AgentType.INVESTOR_AGENT;
    case 'EDUCATION_AGENT':
      return AgentType.EDUCATION_AGENT;
    case 'MEETING_AGENT':
      return AgentType.MEETING_AGENT;
    default:
      return AgentType.JOB_AGENT;
  }
}

function interactiveResult(
  interactive: WhatsAppInteractiveMessage,
  routedAgent: AgentType = AgentType.RESEARCH_AGENT,
  extra?: Partial<ConciergeHandlingResult>,
): ConciergeHandlingResult {
  return {
    handled: true,
    interactive,
    replyText: renderInteractiveAsFallbackText(interactive),
    routedAgent,
    ...extra,
  };
}

export class WhatsAppConciergeService {
  private readonly activeSessions = new Map<string, ActiveWhatsAppSession>();
  private readonly pinnedAgentByPhone = new Map<string, AgentType>();
  private readonly cachedDocsByPhone = new Map<string, SyncedUserDocument[]>();
  private readonly cachedTasksByPhone = new Map<string, SyncedUserTask[]>();
  private readonly workspaceContextByPhone = new Map<string, ActiveWhatsAppWorkspaceContext>();

  private getSession(phoneDigits: string): ActiveWhatsAppSession | undefined {
    const s = this.activeSessions.get(phoneDigits);
    if (!s) return undefined;
    if (Date.now() - s.updatedAtMs > SESSION_TTL_MS) {
      this.activeSessions.delete(phoneDigits);
      return undefined;
    }
    return s;
  }

  public getPinnedAgent(phoneDigits: string): AgentType | undefined {
    return this.pinnedAgentByPhone.get(phoneDigits);
  }

  public clearSession(phoneDigits: string): void {
    this.activeSessions.delete(phoneDigits);
  }

  public getWorkspaceContext(phoneDigits: string): ActiveWhatsAppWorkspaceContext | undefined {
    const ctx = this.workspaceContextByPhone.get(phoneDigits);
    if (!ctx) return undefined;
    const now = Date.now();
    if (ctx.activeDocument && now - ctx.activeDocument.attachedAtMs > WORKSPACE_CONTEXT_TTL_MS) {
      delete ctx.activeDocument;
    }
    if (ctx.activeTask && now - ctx.activeTask.resumedAtMs > WORKSPACE_CONTEXT_TTL_MS) {
      delete ctx.activeTask;
    }
    if (!ctx.activeDocument && !ctx.activeTask) {
      this.workspaceContextByPhone.delete(phoneDigits);
      return undefined;
    }
    return ctx;
  }

  public setActiveDocumentContext(
    phoneDigits: string,
    doc: SyncedUserDocument,
    extractedText: string,
  ): void {
    const existing = this.workspaceContextByPhone.get(phoneDigits) || {};
    existing.activeDocument = { doc, extractedText, attachedAtMs: Date.now() };
    this.workspaceContextByPhone.set(phoneDigits, existing);
  }

  public setActiveTaskContext(phoneDigits: string, task: SyncedUserTask): void {
    const existing = this.workspaceContextByPhone.get(phoneDigits) || {};
    existing.activeTask = { task, resumedAtMs: Date.now() };
    this.workspaceContextByPhone.set(phoneDigits, existing);
  }

  /**
   * Executive-minimal Main Menu Dropdown with crisp hairline borders, brand introduction,
   * live workspace telemetry, direct Web App link, and subtle Web-only feature guidance.
   */
  public async buildMainMenuInteractive(
    identity: ResolvedWhatsAppIdentity,
    customerId: string,
    repository: NexoraRepository,
    nativeGreeting?: string,
    options?: { menuOnly?: boolean },
  ): Promise<WhatsAppInteractiveMessage> {
    const [wallet, pricing, overview] = await Promise.all([
      repository.getCustomerWallet(customerId, identity.userUid),
      getLivePricingConfig().catch(() => null),
      whatsappAccountSyncService
        .getAccountOverview({
          userUid: identity.userUid,
          email: identity.email,
          customerId,
          repository,
        })
        .catch(() => ({ profile: null, documents: [], tasks: [], pitchRoomsCount: 0 })),
    ]);

    this.cachedDocsByPhone.set(identity.phoneDigits, overview.documents);
    this.cachedTasksByPhone.set(identity.phoneDigits, overview.tasks);

    const hourlyRate = pricing?.tavusHourlyRateUsd ?? 15;
    const jobRate = (pricing?.jobAgentPerSubmissionUsd ?? 0.25).toFixed(2);
    const invRate = (pricing?.investorAgentPerSubmissionUsd ?? 1.0).toFixed(2);
    const growRate = (pricing?.businessAgentPerSubmissionUsd ?? 0.5).toFixed(2);
    const webBase = getPublicWebBaseUrl();
    const accountDisplay = identity.isWebLinked
      ? identity.email || identity.displayName || identity.userUid
      : 'Not signed in · Sign In & Sync below';

    const sep = '──────────────────────';
    const unclaimedFreeCredits = !identity.isWebLinked && wallet.balanceCents < 500;
    let body: string;

    if (options?.menuOnly && identity.isWebLinked) {
      body = waCardSections([
        `👤 *Account:* ${accountDisplay}`,
        `💰 *Wallet:* *$${wallet.balanceDollars}*  ·  📁 *${overview.documents.length}* docs  ·  *${overview.tasks.length}* tasks`,
        'Tap *Open Nexora Menu* below to launch an AI agent or open your workspace tools.',
      ]);
    } else {
      const introLine = nativeGreeting
        ? `👋 ${nativeGreeting} *Welcome to Nexora AI!*\nYour autonomous AI workforce for CVs, jobs, investors, B2B outreach & live AI meetings.`
        : `👋 *Welcome to Nexora AI!*\nYour autonomous AI workforce for CVs, jobs, investors, B2B outreach & live AI meetings.`;

      const infoBox = [
        sep,
        '🔗 *Website*',
        webBase,
        sep,
        '📞 *Phone Call*',
        '🟢 +27 (87) 723 9507',
        sep,
        '👤 *Account*',
        accountDisplay,
        sep,
        '💰 *Wallet*',
        `🟢 *$${wallet.balanceDollars}*`,
        sep,
        '📁 *Workspace*',
        `🟢 *${overview.documents.length}* docs  ·  🟢 *${overview.tasks.length}* tasks`,
        sep,
      ].join('\n');

      body = waCardSections([
        introLine,
        infoBox,
        unclaimedFreeCredits
          ? `🎁 *Get $5.00 FREE starter credits*\nTap *Sign In & Sync* below and sign in or create your Nexora account. New accounts receive $5.00 automatically, then your wallet and workspace sync to WhatsApp.\n\n✅ *How to start:*\n• Sign in or create your account\n• Send your CV (PDF or photo)\n• Send a voice note with your goal`
          : `✅ *How to start:*\n• Send your CV (PDF or photo)\n• Send a voice note with your goal\n• Tap *Open Nexora Menu* below`,
        sep,
        '💡 *Why take Assignments & Nexora Interviews:*',
        'Completing your employment assignment and Nexora practice interview gives employers verified proof of your skills. Candidates with attachments get reviewed faster and employers will not make you repeat assignments or extra interviews.',
      ]);
    }

    // Preserve the welcome card for everyone, while withholding the agent and
    // workspace menu until the WhatsApp number is linked to a signed-in account.
    if (!identity.isWebLinked) {
      const magic = whatsappAuthService.createMagicLoginLink(identity.phoneDigits);
      return {
        kind: 'cta_url',
        header: 'Nexora AI Workforce',
        body,
        footer: 'Sign-in link expires in 10 minutes',
        displayText: 'Sign In & Sync',
        url: magic.url,
      };
    }

    return {
      kind: 'list',
      header: options?.menuOnly ? 'Nexora AI Menu' : 'Nexora AI Workforce',
      body,
      footer: 'Voice notes, PDFs & photos supported',
      buttonLabel: 'Open Nexora Menu',
      sections: this.buildMenuSections({
        identity,
        wallet,
        pricing,
        overview,
        unclaimedFreeCredits,
      }),
    };
  }

  private buildMenuSections(params: {
    identity: ResolvedWhatsAppIdentity;
    wallet: { balanceDollars: string };
    pricing: Awaited<ReturnType<typeof getLivePricingConfig>> | null;
    overview: {
      profile: {
        displayName?: string | null;
        email?: string | null;
        phone?: string | null;
        targetRole?: string | null;
        cvFileName?: string | null;
      } | null;
      documents: Array<{ docType?: string }>;
      tasks: Array<unknown>;
    };
    unclaimedFreeCredits: boolean;
  }) {
    const { identity, wallet, pricing, overview, unclaimedFreeCredits } = params;
    const hourlyRate = pricing?.tavusHourlyRateUsd ?? 15;
    const jobRate = (pricing?.jobAgentPerSubmissionUsd ?? 0.25).toFixed(2);
    const invRate = (pricing?.investorAgentPerSubmissionUsd ?? 1.0).toFixed(2);
    const growRate = (pricing?.businessAgentPerSubmissionUsd ?? 0.5).toFixed(2);

    return [
      {
        title: 'AI Agents',
        rows: [
          {
            id: 'NAV_AGENT_JOB',
            title: '1️⃣ AI Job Agent',
            description: `Match your CV & apply to verified jobs ($${jobRate}/sub)`,
          },
          {
            id: 'NAV_AGENT_INVESTOR',
            title: '2️⃣ Find Investors',
            description: `Pitch Deck, Business Plan & VC outreach ($${invRate}/VC)`,
          },
          {
            id: 'NAV_AGENT_GROW',
            title: '3️⃣ Grow My Business',
            description: `Find B2B leads, send emails & fill forms ($${growRate}/lead)`,
          },
          // {
          //   id: 'NAV_AGENT_EDU',
          //   title: '🎓 Scholarship Agent',
          //   description: 'SOPs, academic CVs & scholarship apps ($1.00/sub)',
          // },
          {
            id: 'NAV_AGENT_MEETING',
            title: '4️⃣ AI Meeting Agent',
            description: `Send an AI Twin to Meet, Zoom & Teams ($${hourlyRate}/hr)`,
          },
        ],
      },
      {
        title: 'My Workspace',
        rows: [
          {
            id: 'NAV_ASSIGNMENTS',
            title: '5️⃣ Assignments',
            description: 'Open employment assignments and transcript scores',
          },
          ...(overview.documents.some((doc) => doc.docType === 'CV') || overview.profile?.cvFileName || (
            overview.profile?.displayName && overview.profile?.email && overview.profile?.phone && overview.profile?.targetRole
          ) ? [{
            id: 'NAV_NEXORA_INTERVIEW',
            title: '6️⃣ Nexora Interview',
            description: 'One CV-based Tavus interview ($0.50/min)',
          }] : []),
          {
            id: 'NAV_DOCS',
            title: shortLabel(
              overview.documents.length > 0
                ? `7️⃣ My Docs (${overview.documents.length})`
                : '7️⃣ My CVs & Docs',
              24,
            ),
            description: 'View, reuse, or AI-redesign your saved PDFs',
          },
          {
            id: 'NAV_TASKS',
            title: shortLabel(
              overview.tasks.length > 0
                ? `8️⃣ My Tasks (${overview.tasks.length})`
                : '8️⃣ My Tasks',
              24,
            ),
            description: 'Track submissions, replies & past AI runs',
          },
          {
            id: 'NAV_WALLET',
            title: shortLabel(`9️⃣ Wallet ($${wallet.balanceDollars})`, 24),
            description: 'Check credit balance or top up via Paystack',
          },
          ...(!identity.isWebLinked
            ? [
                {
                  id: 'NAV_LOGIN',
                  title: '🔐 Sign In & Sync',
                  description: unclaimedFreeCredits
                    ? 'Sign in/create account to get $5 free & sync workspace'
                    : 'Link your Web account, wallet, CVs & saved tasks',
                },
              ]
            : [
                {
                  id: 'NAV_EMAIL_SENDER',
                  title: '🔟 My Email Sender',
                  description: 'Send apps & outreach from your own Gmail/Outlook/SMTP',
                },
              ]),
          {
            id: 'NAV_WORKSPACE_MORE',
            title: 'Autopilot & Sync',
            description: 'Morning job autopilot & Web account sync',
          },
          {
            id: 'NAV_CALL_ME_NOW',
            title: 'Call Me Now (Voice)',
            description: 'Get an instant live phone call from Nexora AI',
          },
        ],
      },
    ];
  }

  /**
   * Clean bordered Welcome Back card sent immediately after linking/logging into an existing Web account.
   */
  public async buildAccountSyncedWelcomeCard(params: {
    identity: ResolvedWhatsAppIdentity;
    customerId: string;
    repository: NexoraRepository;
    headerTitle: string;
    headline: string;
  }): Promise<WhatsAppInteractiveMessage> {
    const { identity, customerId, repository, headerTitle, headline } = params;

    const [wallet, pricing, overview] = await Promise.all([
      repository.getCustomerWallet(customerId, identity.userUid),
      getLivePricingConfig().catch(() => null),
      whatsappAccountSyncService.getAccountOverview({
        userUid: identity.userUid,
        email: identity.email,
        customerId,
        repository,
      }),
      whatsappAccountSyncService.hydrateCustomerProfileFromAccount({
        identity,
        customerId,
        repository,
      }),
    ]);

    this.cachedDocsByPhone.set(identity.phoneDigits, overview.documents);
    this.cachedTasksByPhone.set(identity.phoneDigits, overview.tasks);

    const cvDoc = overview.documents.find((d) => d.docType === 'CV');
    const latestTask = overview.tasks[0];

    const rows: Array<[string, string]> = [
      ['Member', overview.profile?.displayName || identity.displayName || 'Nexora Member'],
      ...(identity.email ? [['Email', identity.email] as [string, string]] : []),
      ['Wallet', `*$${wallet.balanceDollars}*`],
      [
        'Saved Docs',
        `*${overview.documents.length}*${cvDoc ? `  (${shortLabel(formatWhatsAppDocTitle(cvDoc.fileName, cvDoc.title), 26)})` : ''}`,
      ],
      [
        'Tasks',
        `*${overview.tasks.length}*${latestTask ? `  (${shortLabel(latestTask.title, 26)})` : ''}`,
      ],
      ...(overview.pitchRoomsCount > 0
        ? [['Pitch Rooms', `*${overview.pitchRoomsCount}*`] as [string, string]]
        : []),
    ];

    return {
      kind: 'list',
      header: headerTitle,
      body: waCardSections([
        headline,
        '✅ You have successfully signed in. Tap *Open Nexora Menu* below to continue.',
        waBorderedRows(rows),
        `_Your existing CVs, documents, tasks & wallet are ready — no need to start from scratch._`,
      ]),
      footer: 'Web & WhatsApp stay synced in real time',
      buttonLabel: 'Open Nexora Menu',
      sections: this.buildMenuSections({
        identity,
        wallet,
        pricing,
        overview,
        unclaimedFreeCredits: !identity.isWebLinked && wallet.balanceCents < 500,
      }),
    };
  }

  /**
   * Clean action buttons shown right after a specialist agent generates reviewable PDFs.
   * Always includes a live Submission Count selector AND AI Redesign / Investor Challenge!
   */
  public buildPostDeliverableButtons(routedAgent: AgentType): WhatsAppInteractiveMessage {
    if (routedAgent === AgentType.INVESTOR_AGENT) {
      return {
        kind: 'buttons',
        header: 'Pitch Package Ready',
        body: waCardSections([
          `Your Investor PDFs are attached above.`,
          waCallout(
            'Strengthen your pitch with our 3-Partner AI Investor Challenge first, or choose how many matched VCs to submit to.',
          ),
        ]),
        footer: 'Reply directly to request any edits',
        buttons: [
          { id: 'INV_CHALLENGE', title: 'Investor Challenge' },
          { id: `SUBMIT_PICK:${routedAgent}`, title: 'Apply / Submit' },
          { id: 'NAV_MENU', title: 'Main Menu' },
        ],
      };
    }

    return {
      kind: 'buttons',
      header: '📄 Document Ready',
      body: waCardSections([
        `✅ Your generated PDF is attached above.`,
        `🎯 Tap *Apply / Submit* to type how many targets to apply to, *Redesign (AI)* for upgrades, or reply with edits.`,
      ]),
      footer: 'Or reply with a number (e.g. APPROVE 5)',
      buttons: [
        { id: `SUBMIT_PICK:${routedAgent}`, title: 'Apply / Submit' },
        { id: `AI_REDESIGN:${routedAgent}`, title: 'Redesign (AI)' },
        { id: 'NAV_MENU', title: 'Main Menu' },
      ],
    };
  }

  /**
   * Clean action bar shown right after an agent completes live autonomous submissions.
   */
  public buildPostSubmissionButtons(routedAgent: AgentType): WhatsAppInteractiveMessage {
    const bizRaw = (process.env.WHATSAPP_BUSINESS_NUMBER || '27105102699').replace(/\D/g, '');
    const bizDisplay = bizRaw.startsWith('27') && bizRaw.length === 11
      ? `+27 ${bizRaw.slice(2, 4)} ${bizRaw.slice(4, 7)} ${bizRaw.slice(7)}`
      : `+${bizRaw || '27 10 510 2699'}`;

    return {
      kind: 'buttons',
      header: '✅ Submissions Complete',
      body: waCardSections([
        `📋 All receipts have been logged to your synced account.`,
        `🔗 Check your inbox for employer/portal confirmations or view full logs on ${getPublicWebBaseUrl()}/app`,
        `📣 *Share Nexora AI with your network!*\nPost our WhatsApp number *${bizDisplay}* on your *WhatsApp Status* and share it with all your contacts so your friends & family can also claim *$5.00 FREE credits* and apply in minutes!`,
      ]),
      buttons: [
        { id: `SUBMIT_PICK:${routedAgent}`, title: 'Submit More' },
        { id: 'NAV_TASKS:0', title: 'My Tasks' },
        { id: 'NAV_MENU', title: 'Main Menu' },
      ],
    };
  }

  private async openWhatsAppNexoraInterview(
    identity: ResolvedWhatsAppIdentity,
    customerId: string,
    repository: NexoraRepository,
  ): Promise<ConciergeHandlingResult> {
    if (!identity.isWebLinked) {
      return interactiveResult({
        kind: 'buttons',
        header: 'Sign In & Sync First',
        body: waCardSections([
          'Sign in and sync your WhatsApp with Nexora Web first. Your CV, wallet, assignments, and interview recording will then stay on the same account.',
        ]),
        buttons: [{ id: 'NAV_LOGIN', title: 'Sign In & Sync' }, { id: 'NAV_MENU', title: 'Main Menu' }],
      }, AgentType.RESEARCH_AGENT);
    }

    const [wallet, overview] = await Promise.all([
      repository.getCustomerWallet(customerId, identity.userUid),
      whatsappAccountSyncService.getAccountOverview({
        userUid: identity.userUid,
        email: identity.email,
        customerId,
        repository,
      }),
    ]);
    await platformStore.ensureFresh(8000);
    const state = platformStore.getState();
    const employmentTranscript = state.transcripts.find(
      (transcript) => transcript.userUid === identity.userUid && transcript.category === 'EMPLOYMENT',
    );
    const hasEmploymentAssignment = state.assignments.some(
      (assignment) => assignment.userUid === identity.userUid && assignment.category === 'EMPLOYMENT',
    );
    const hasCv = overview.documents.some((doc) => doc.docType === 'CV' || /\bCV\b|resume/i.test(doc.fileName || doc.title || ''));
    const jobProfileReady = Boolean(
      overview.profile?.cvFileName ||
      (overview.profile?.displayName && overview.profile?.email && overview.profile?.phone && overview.profile?.targetRole),
    );
    if (!hasCv && !jobProfileReady) {
      return interactiveResult({
        kind: 'cta_url',
        header: 'Load Your JOB Profile First',
        body: waCardSections([
          'The Nexora Interview appears after your CV is synced or your JOB prerequisites are complete.',
          'Open JOB prerequisites, add your CV and profile details, then return to Interviews → Nexora Interview.',
        ]),
        footer: 'Your CV is not shared until you start the interview',
        displayText: 'Open JOB Prerequisites',
        url: `${getPublicWebBaseUrl()}/app?agent=JOB_AGENT`,
      }, AgentType.RESEARCH_AGENT);
    }
    const webBase = getPublicWebBaseUrl();
    const interviewUrl = `${webBase}/app?view=interviews&tab=nexora`;
    const targetRole = shortLabel(overview.profile?.targetRole || 'your loaded JOB profile', 100);
    const checklist: Array<[string, string]> = [
      [`CV`, hasCv ? 'Found in your synced Nexora account' : 'Not found — upload it in the web application'],
      [`Employment assignment`, employmentTranscript ? `Completed (${employmentTranscript.percentageScore}%)` : hasEmploymentAssignment ? 'Available — completing it may speed employer review' : 'Not completed — you can start one in Nexora Web'],
      [`Interview wallet`, `$${wallet.balanceDollars} available · $0.50 per started minute`],
    ];

    if (wallet.balanceCents < 50) {
      return interactiveResult({
        kind: 'buttons',
        header: 'Top Up Before Starting',
        body: waCardSections([
          `Your wallet has $${wallet.balanceDollars}. Add at least $0.50 before starting your Nexora practice interview.`,
          employmentTranscript
            ? `Your employment assignment is complete (${employmentTranscript.percentageScore}%). You can choose whether to attach its transcript in the web application.`
            : 'No completed employment assignment transcript was found. Completing an assignment can give the employer a verified skills result.',
          hasCv ? 'Your CV is synced.' : 'No CV was found in your synced account; upload one in Nexora Web before starting.',
        ]),
        buttons: [{ id: 'NAV_TOPUP', title: 'Top Up Credits' }, { id: 'NAV_MENU', title: 'Main Menu' }],
      }, AgentType.RESEARCH_AGENT);
    }

    return interactiveResult({
      kind: 'cta_url',
      header: 'Your Nexora Interview Is Ready',
      body: waCardSections([
        `Profile context: *${targetRole}* (this is one reusable Nexora interview, not one interview per vacancy)`,
        waBorderedRows(checklist),
        'Tap below to open Interviews → *Nexora Interview*. The studio uses your loaded CV/JOB profile and randomly selects a Tavus interviewer.',
        'This is a Nexora interview, not an employer interview. You are charged $0.50 per started minute when you finish.',
        'If you have not completed the employment assignment, Nexora will prompt you to take it and let you attach its transcript with your application.',
        '💡 *Why it matters:* Employers hire faster when they see a completed assignment + verified interview. You avoid repeating tests.',
      ]),
      footer: 'Camera and microphone are used in Nexora Web',
      displayText: 'Open Nexora Interview',
      url: interviewUrl,
    }, AgentType.RESEARCH_AGENT);
  }

  /**
   * Detects features that cannot be executed inside WhatsApp (webcam interviews, proctored exams,
   * custom avatar training, employer portal, crowdfunding portal) and routes the user cleanly to Web.
   */
  private detectWebOnlyFeatureRequest(text: string): ConciergeHandlingResult | null {
    const lower = text.toLowerCase();
    const webBase = getPublicWebBaseUrl();

    if (
      /\b(?:proctor(?:ed)?|take\s+(?:an?\s+)?(?:assessment|assignment|exam|test)|my\s+assignments?|skill\s+test|mcq\s+test)\b/i.test(
        lower,
      )
    ) {
      return interactiveResult({
        kind: 'cta_url',
        header: 'Web Workspace Required',
        body: waCardSections([
          waCallout('Proctored Skill Assessments require fullscreen browser monitoring and an interactive timer.'),
          waBorderedRows([
            ['Feature', 'Proctored Assignments & Transcripts'],
            ['Where', 'Nexora Web App'],
          ]),
        ]),
        footer: 'Results sync back to your WhatsApp vault',
        displayText: 'Open Assignments',
        url: `${webBase}/app`,
      });
    }

    if (
      /\b(?:take\s+(?:my\s+|an?\s+)?(?:live\s+)?interview|ai\s+interview\s+studio|webcam\s+interview|practice\s+interview|my\s+interviews?)\b/i.test(
        lower,
      )
    ) {
      return interactiveResult({
        kind: 'cta_url',
        header: 'Web Workspace Required',
        body: waCardSections([
          waCallout('Live AI Video & Voice Interviews use your camera and microphone inside the Nexora Interview Studio.'),
          waBorderedRows([
            ['Feature', 'AI Interview Studio'],
            ['Where', 'Nexora Web App'],
          ]),
        ]),
        footer: 'Interview recordings stay synced to your account',
        displayText: 'Open Interviews',
        url: `${webBase}/app`,
      });
    }

    if (
      /\b(?:train\s+(?:my\s+)?(?:custom\s+)?avatar|create\s+(?:my\s+)?(?:digital\s+)?twin|voice\s+clone|clone\s+my\s+voice|upload\s+avatar\s+video)\b/i.test(
        lower,
      )
    ) {
      return interactiveResult({
        kind: 'cta_url',
        header: 'Web Workspace Required',
        body: waCardSections([
          waCallout('Training a custom photorealistic avatar or voice clone requires video upload & consent capture on Web.'),
          waBorderedRows([
            ['Feature', 'Custom Avatar & Voice Training'],
            ['Where', 'Nexora Web App'],
          ]),
          `_Once trained on Web, your custom avatar appears automatically in your WhatsApp AI Video Agent dropdown._`,
        ]),
        displayText: 'Train on Web',
        url: `${webBase}/app`,
      });
    }

    if (
      /\b(?:company\s+(?:dashboard|portal)|employer\s+(?:dashboard|portal)|post\s+(?:a\s+)?(?:job|vacancy)|manage\s+(?:vacancies|applicants|payroll|timesheets)|hire\s+candidates?)\b/i.test(
        lower,
      )
    ) {
      return interactiveResult({
        kind: 'cta_url',
        header: 'Employer Portal (Web)',
        body: waCardSections([
          waCallout('Posting vacancies, screening applicants, scheduling interviews, and managing EOR payroll run in the Employer Portal.'),
          waBorderedRows([
            ['Portal', 'Nexora Company Dashboard'],
            ['Link', `${webBase}/company/dashboard`],
          ]),
        ]),
        displayText: 'Open Company Portal',
        url: `${webBase}/company/dashboard`,
      });
    }

    if (
      /\b(?:crowdfund(?:ing)?|back\s+(?:a\s+)?project|donate\s+to\s+(?:a\s+)?(?:startup|project)|projects?\s+portal|browse\s+startups?)\b/i.test(
        lower,
      )
    ) {
      return interactiveResult({
        kind: 'cta_url',
        header: 'Projects & Backing Portal',
        body: waCardSections([
          waCallout('Browsing verified startup Pitch Rooms, signing NDAs, and backing projects runs on our Web Portal.'),
          waBorderedRows([
            ['Portal', 'Projects & Backing'],
            ['Link', `${webBase}/projects`],
          ]),
        ]),
        displayText: 'Explore Projects',
        url: `${webBase}/projects`,
      });
    }

    if (
      /\b(?:delete\s+(?:all\s+)?(?:my\s+)?(?:tasks?|docs?|documents?|account)|sign\s+(?:an?\s+)?nda|visual\s+deck\s+editor)\b/i.test(
        lower,
      )
    ) {
      return interactiveResult({
        kind: 'cta_url',
        header: 'Manage on Web App',
        body: waCardSections([
          waCallout('Account deletions, NDA signatures, and visual deck editing are secured inside the Nexora Web Workspace.'),
          waBorderedRows([
            ['Workspace', `${webBase}/app`],
          ]),
        ]),
        displayText: 'Open Web App',
        url: `${webBase}/app`,
      });
    }

    return null;
  }

  /**
   * Main Concierge router — handles interactive buttons/dropdowns (`interactiveId`) AND natural commands.
   */
  public async handleIncoming(params: {
    identity: ResolvedWhatsAppIdentity;
    customerId: string;
    rawText: string;
    interactiveId?: string;
    hasMedia: boolean;
    repository: NexoraRepository;
  }): Promise<ConciergeHandlingResult> {
    const { identity, customerId, hasMedia, repository } = params;
    const text = (params.rawText || '').trim();
    const actionId = (params.interactiveId || '').trim();
    const lower = text.toLowerCase();
    const phone = identity.phoneDigits;
    const isWelcomeRequest =
      !hasMedia &&
      /^(?:menu|help|start|hi|hello|hey|yo|hie|howzit|how\s+far|good\s+(?:morning|afternoon|evening)|0|commands?|home|main\s+menu|sawubona|sanibonani|molo|molweni|dumela|dumelang|thobela|avuxeni|ndaa|lotjhani|goeie\s*m(?:ô|o)re|hallo|mhoro|makadii|habari|jambo|mambo|salama|bonjour|salut|bonsoir|olá|ola|oi|bom\s+dia|hola|buenos\s+d(?:í|i)as|salam|marhaba|bawo\s+ni|sannu|kedu|namaste)$/i.test(text);

    // Keep all WhatsApp features behind Web account linking. Only account-linking
    // commands, welcome requests, and the sign-in action may proceed for an unlinked number.
    if (!identity.isWebLinked) {
      const isAccountCommand =
        /^(?:link\s+nx-[a-z0-9]{4,10}|(?:login|signin|sign\s+in|link)\s+[^\s@]+@[^\s@]+\.[^\s@]+|verify\s+\d{6}|(?:email|set\s+email)\s+[^\s@]+@[^\s@]+\.[^\s@]+)$/i.test(text);
      if (actionId !== 'NAV_LOGIN' && !isAccountCommand && !isWelcomeRequest) {
        return this.buildLoginFlow(identity);
      }
    }

    // 0. Native Interactive Button / Dropdown Actions (`actionId`)
    if (actionId) {
      const handledAction = await this.handleInteractiveAction({
        actionId,
        identity,
        customerId,
        repository,
      });
      if (handledAction) return handledAction;
    }

    // 1. Global Main Menu / Greeting (English + South African, African & international native greetings)
    if (isWelcomeRequest) {
      this.activeSessions.delete(phone);
      const nativeGreeting = resolveNativeGreetingPrefix(text);
      const menu = await this.buildMainMenuInteractive(identity, customerId, repository, nativeGreeting);
      return interactiveResult(menu, AgentType.RESEARCH_AGENT);
    }

    if (!hasMedia && /^(?:cancel|exit|stop|back|quit|done)$/i.test(text)) {
      const hadSession = this.activeSessions.delete(phone);
      if (hadSession) {
        return interactiveResult(
          {
            kind: 'buttons',
            header: 'Session Closed',
            body: waCardSections([
              `Exited current mode cleanly.`,
              `_Choose where to go next below._`,
            ]),
            buttons: [
              { id: 'NAV_MENU', title: 'Main Menu' },
              { id: 'NAV_DOCS', title: 'My CVs & Docs' },
              { id: 'NAV_TASKS', title: 'My Tasks' },
            ],
          },
          AgentType.RESEARCH_AGENT,
        );
      }
    }

    // 2. Account Linking & Login Commands
    const linkCodeMatch = text.match(/^link\s+(nx-[a-z0-9]{4,10})$/i);
    if (linkCodeMatch?.[1]) {
      const res = whatsappAuthService.redeemWebLinkCode(phone, linkCodeMatch[1]);
      if (!res.ok) {
        return interactiveResult(
          {
            kind: 'buttons',
            header: 'Link Code Expired',
            body: waCardSections([waCallout(res.error)]),
            buttons: [
              { id: 'NAV_LOGIN', title: 'Get Fresh Login' },
              { id: 'NAV_MENU', title: 'Main Menu' },
            ],
          },
          AgentType.RESEARCH_AGENT,
        );
      }
      const welcome = await this.buildAccountSyncedWelcomeCard({
        identity: res.identity,
        customerId,
        repository,
        headerTitle: 'Account Synced',
        headline: '*WhatsApp Successfully Linked*',
      });
      return interactiveResult(welcome, AgentType.RESEARCH_AGENT);
    }

    const emailOtpReqMatch = text.match(/^(?:login|signin|sign\s+in|link)\s+([^\s@]+@[^\s@]+\.[^\s@]+)$/i);
    if (emailOtpReqMatch?.[1]) {
      const res = await whatsappAuthService.requestEmailOtp(phone, emailOtpReqMatch[1]);
      if (!res.ok) {
        return interactiveResult(
          {
            kind: 'buttons',
            header: 'Email Login Issue',
            body: waCardSections([waCallout(res.error || 'Could not send code.')]),
            buttons: [
              { id: 'NAV_LOGIN', title: '1-Tap Web Sign In' },
              { id: 'NAV_MENU', title: 'Main Menu' },
            ],
          },
          AgentType.RESEARCH_AGENT,
        );
      }
      return interactiveResult(
        {
          kind: 'buttons',
          header: 'Verification Code Sent',
          body: waCardSections([
            waBorderedRows([
              ['Recipient', res.email],
              ['Next Step', 'Reply `VERIFY 123456` with your code'],
            ]),
            `_Expires in 10 minutes._`,
          ]),
          buttons: [
            { id: 'NAV_LOGIN', title: 'Use Web Link' },
            { id: 'NAV_MENU', title: 'Main Menu' },
          ],
        },
        AgentType.RESEARCH_AGENT,
      );
    }

    const verifyOtpMatch = text.match(/^verify\s+(\d{6})$/i);
    if (verifyOtpMatch?.[1]) {
      const res = await whatsappAuthService.verifyEmailOtp(phone, verifyOtpMatch[1]);
      if (!res.ok) {
        return interactiveResult(
          {
            kind: 'buttons',
            header: 'Verification Failed',
            body: waCardSections([waCallout(res.error)]),
            buttons: [
              { id: 'NAV_LOGIN', title: 'Try Login Again' },
              { id: 'NAV_MENU', title: 'Main Menu' },
            ],
          },
          AgentType.RESEARCH_AGENT,
        );
      }
      const welcome = await this.buildAccountSyncedWelcomeCard({
        identity: res.identity,
        customerId,
        repository,
        headerTitle: res.matchedWebAccount ? 'Web Account Linked' : 'Email Verified',
        headline: res.matchedWebAccount
          ? '*Email Verified & Existing Web Account Linked*'
          : '*Email Verified*',
      });
      return interactiveResult(welcome, AgentType.RESEARCH_AGENT);
    }

    const setEmailMatch = text.match(/^(?:email|set\s+email)\s+([^\s@]+@[^\s@]+\.[^\s@]+)$/i);
    if (setEmailMatch?.[1]) {
      const updated = whatsappAuthService.updateProfileForPhone(phone, { email: setEmailMatch[1] });
      return interactiveResult(
        {
          kind: 'buttons',
          header: 'Email Saved',
          body: waCardSections([
            waBorderedRows([
              ['Active Email', updated.email || 'Saved'],
              ['Sync Existing Account', `Reply *LOGIN ${updated.email}* or tap below`],
            ]),
          ]),
          buttons: [
            { id: 'NAV_LOGIN', title: 'Sync Web Account' },
            { id: 'NAV_MENU', title: 'Main Menu' },
          ],
        },
        AgentType.RESEARCH_AGENT,
      );
    }

    if (!hasMedia && /^(?:login|signin|sign\s+in|link|sync|account|8)$/i.test(text)) {
      return this.buildLoginFlow(identity);
    }

    // 3. My Documents & My Tasks direct commands
    if (!hasMedia && /^(?:docs|documents?|my\s+docs|my\s+documents|vault|cv|my\s+cv|7)$/i.test(text)) {
      return this.buildDocumentsList(identity, customerId, repository, 0);
    }

    if (!hasMedia && /^(?:tasks?|my\s+tasks|history|messages?|past\s+tasks|projects?)$/i.test(text)) {
      return this.buildTasksList(identity, customerId, repository, 0);
    }

    // 4. Wallet & Paystack Top-Up
    if (!hasMedia && /^(?:wallet|balance|credits?|6)$/i.test(text)) {
      return this.buildWalletView(identity, customerId, repository);
    }

    const topupPickMatch = text.match(/^top\s*-?up(?:\s+(\d+))?$/i);
    if (!hasMedia && topupPickMatch) {
      const pickNum = topupPickMatch[1] ? Number(topupPickMatch[1]) : 0;
      if (!pickNum) return this.buildTopupPackagesList();
      return this.startPaystackCheckout(identity, customerId, pickNum - 1);
    }

    const verifyPayMatch = text.match(/^verify\s+pay\s+([a-z0-9_-]+)$/i);
    if (!hasMedia && verifyPayMatch?.[1]) {
      return this.verifyPaystackPayment(identity, customerId, verifyPayMatch[1], repository);
    }

    // 5. Morning Autopilot
    const autopilotMatch = text.match(/^autopilot(?:\s+(.+))?$/i);
    if (!hasMedia && autopilotMatch) {
      return this.handleAutopilotCommand(identity, (autopilotMatch[1] || '').trim().toLowerCase());
    }

    // 5.5. Instant Outbound VAPI Voice Call ("Call Me Now")
    if (!hasMedia && /^(?:call\s+me(?:\s+now)?|ring\s+me|voice\s+call|phone\s+call)$/i.test(text)) {
      return this.triggerOutboundVapiCallForUser(identity);
    }

    // 5.6. Client Email Sender ("My Email Sender" / "Connect Email")
    if (!hasMedia && /^(?:email\s+sender|connect\s+(?:my\s+)?email|my\s+email\s+sender|smtp\s+setup)$/i.test(text)) {
      return this.buildEmailSenderView(identity, customerId);
    }

    // 5.7. Starter-credit requests use the same sign-in + sync flow as account linking.
    if (!hasMedia && /^(?:claim(?:\s+(?:free\s+)?(?:credits?|\$?5(?:\.00)?))?|free\s+(?:credits?|\$?5(?:\.00)?)|register)$/i.test(text)) {
      return this.startClaimStarterCreditsFlow(identity, customerId, repository);
    }

    // 6. Active Interactive Sessions (Submission Count / Redesign Brief / Investor Challenge / Meeting Wizard)
    const activeSession = this.getSession(phone);
    if (activeSession?.kind === 'SUBMISSION_COUNT' && !hasMedia) {
      const typedMatch = text.match(
        /^(?:(?:approve|approved|submit|apply|proceed)\s+)?(\d{1,4})$/i,
      );
      if (typedMatch?.[1] && Number(typedMatch[1]) >= 1) {
        const typedCount = Number(typedMatch[1]);
        return this.handleSubmissionCountPick(
          identity,
          customerId,
          activeSession.agentType,
          typedCount,
          repository,
        );
      }
      // If user typed a natural sentence/edit request (e.g. "add a qualification"), exit count mode and handle normally
      if (/[a-zA-Z]{3,}/.test(text) && !/^\d+$/.test(text.trim())) {
        this.activeSessions.delete(phone);
      } else {
        return interactiveResult(
          {
            kind: 'buttons',
            header: 'Enter a Valid Number',
            body: waCardSections([
              `Please type a whole number (1 or more) for how many submissions to run, or tap Cancel / Main Menu.`,
            ]),
            buttons: [
              { id: 'NAV_TOPUP', title: 'Top Up Credits' },
              { id: 'NAV_MENU', title: 'Main Menu' },
            ],
          },
          activeSession.agentType,
        );
      }
    }
    if (activeSession?.kind === 'SUBMISSION_ATTACHMENTS' && !hasMedia) {
      return this.handleSubmissionAttachmentChoice(
        identity,
        activeSession,
        text.trim().toLowerCase(),
      );
    }
    if (activeSession?.kind === 'EMAIL_SMTP_SETUP' && !hasMedia) {
      return this.handleWhatsAppSmtpInput(identity, customerId, text);
    }
    if (activeSession?.kind === 'REDESIGN_BRIEF') {
      return this.executeAiRedesign(activeSession, identity, text);
    }
    if (activeSession?.kind === 'INVESTOR_CHALLENGE') {
      return this.handleInvestorChallengeTurn(activeSession, identity, text);
    }
    if (activeSession?.kind === 'MEETING_WIZARD') {
      return this.handleMeetingWizardTurn(activeSession, identity, customerId, text, repository);
    }
    if (activeSession?.kind === 'GROW_WIZARD' && !hasMedia) {
      return this.handleGrowWizardTurn(activeSession, identity, customerId, text, repository);
    }

    // Nexora candidate practice interview request: gather the role, check synced readiness, then launch Web.
    if (!hasMedia) {
      if (/^(?:(?:take|start|begin)\s+)?(?:a\s+)?(?:nexora\s+)?(?:practice\s+)?interview$/i.test(text)) {
        return this.openWhatsAppNexoraInterview(identity, customerId, repository);
      }
      if (/^(?:(?:open|show|take|start)\s+)?(?:my\s+)?assignments?$/i.test(text)) {
        return interactiveResult({
          kind: 'cta_url',
          header: 'Your Nexora Assignments',
          body: waCardSections([
            'Open your employment assignments in Nexora Web to see what is available, continue an in-progress assignment, and view completed transcript scores.',
          ]),
          footer: 'Sign in to sync your assignment results',
          displayText: 'Open Assignments',
          url: `${getPublicWebBaseUrl()}/app?view=assignments`,
        }, AgentType.RESEARCH_AGENT);
      }
    }

    // 7. Web-Only Feature Redirect (proctored tests, webcam interviews, avatar training, employer/crowdfunding portals)
    if (!hasMedia) {
      const webOnly = this.detectWebOnlyFeatureRequest(text);
      if (webOnly) return webOnly;
    }

    // 8. Investor Challenge & Conflict Shield direct commands
    if (
      !hasMedia &&
      /^(?:challenge|investor\s+challenge|grill|pitch\s+studio|mock\s+panel|score|harden|conflict\s+shield|update\s+docs?)$/i.test(
        text,
      )
    ) {
      return this.startOrRunInvestorStudioAction(identity, text);
    }

    // 9. Agent #5 (`MEETING_AGENT`)
    if (!hasMedia && /^(?:my\s+meetings|meetings)$/i.test(text)) {
      return this.listMeetingsForWhatsApp(identity);
    }
    const endMeetMatch = text.match(/^end\s+meeting(?:\s+([a-z0-9_-]+))?$/i);
    if (!hasMedia && endMeetMatch) {
      return this.endMeetingForWhatsApp(identity, endMeetMatch[1]);
    }
    if (
      !hasMedia &&
      (/^(?:5|meeting\s+agent|hire\s+(?:an\s+)?ai\s+agent|get\s+(?:an\s+)?ai\s+agent|ai\s+meeting)$/i.test(text) ||
        /\b(?:send|hire|book|schedule|dispatch)\s+(?:an?\s+)?(?:ai\s+)?(?:video\s+)?(?:agent|twin|avatar)\b.*\b(?:meeting|zoom|google\s+meet|teams|call)\b/i.test(
          lower,
        ) ||
        /\b(?:join\s+my\s+(?:zoom|google\s+meet|teams)\s+(?:call|meeting)|attend\s+(?:my\s+|a\s+)?meeting\s+for\s+me)\b/i.test(
          lower,
        ))
    ) {
      return this.startMeetingAgentWizard(identity, customerId, text, repository);
    }

    // 10. Quick Numbered Agent Switches (`1`, `2`, `3`, `4`)
    if (!hasMedia && text === '1') {
      return this.selectSpecialistAgent(identity, customerId, AgentType.JOB_AGENT, repository);
    }
    if (!hasMedia && text === '2') {
      return this.selectSpecialistAgent(identity, customerId, AgentType.VISA_AGENT, repository);
    }
    if (!hasMedia && /^(?:3|grow\s+(?:my\s+)?business|business\s+growth|b2b\s+leads?)$/i.test(text)) {
      return this.showGrowBusinessWhatsAppCard(identity, customerId, repository);
    }
    if (!hasMedia && text === '4') {
      return this.selectSpecialistAgent(identity, customerId, AgentType.EDUCATION_AGENT, repository);
    }

    // 11. Submission Count Prompt (`SUBMIT`, `SELECT SUBMISSIONS`, `APPROVE 5`, `APPLY 10`)
    if (!hasMedia && /^(?:select\s+submissions?|apply\s*\/?\s*submit|submit\s+count|how\s+many\s+submissions?)$/i.test(text)) {
      const activeAg =
        this.pinnedAgentByPhone.get(phone) ||
        mapStringToAgentType(identity.preferredAgent) ||
        AgentType.JOB_AGENT;
      return this.buildSubmissionCountPicker(identity, customerId, activeAg, repository);
    }

    const approveCountMatch = text.match(/^(?:approve|approved|submit|apply|proceed)\s+(\d{1,4})$/i);
    if (!hasMedia && approveCountMatch?.[1]) {
      const count = Math.max(1, Number(approveCountMatch[1]));
      const activeAg =
        this.pinnedAgentByPhone.get(phone) ||
        (identity.preferredAgent as AgentType | undefined) ||
        AgentType.JOB_AGENT;
      return this.handleSubmissionCountPick(identity, customerId, activeAg, count, repository);
    }

    return { handled: false };
  }

  private async handleInteractiveAction(params: {
    actionId: string;
    identity: ResolvedWhatsAppIdentity;
    customerId: string;
    repository: NexoraRepository;
  }): Promise<ConciergeHandlingResult | null> {
    const { actionId, identity, customerId, repository } = params;
    const phone = identity.phoneDigits;

    // Navigation actions
    if (actionId === 'NAV_MENU') {
      this.activeSessions.delete(phone);
      const menu = await this.buildMainMenuInteractive(identity, customerId, repository, undefined, { menuOnly: true });
      return interactiveResult(menu, AgentType.RESEARCH_AGENT);
    }
    if (actionId === 'NAV_AGENT_JOB') {
      this.activeSessions.delete(phone);
      return this.selectSpecialistAgent(identity, customerId, AgentType.JOB_AGENT, repository);
    }
    if (actionId === 'NAV_AGENT_VISA') {
      this.activeSessions.delete(phone);
      return this.selectSpecialistAgent(identity, customerId, AgentType.VISA_AGENT, repository);
    }
    if (actionId === 'NAV_AGENT_GROW') {
      this.activeSessions.delete(phone);
      return this.showGrowBusinessWhatsAppCard(identity, customerId, repository);
    }
    if (actionId === 'NAV_AGENT_INVESTOR') {
      this.activeSessions.delete(phone);
      return this.selectSpecialistAgent(identity, customerId, AgentType.INVESTOR_AGENT, repository);
    }
    if (actionId === 'GROW_START') {
      this.activeSessions.set(phone, {
        kind: 'GROW_WIZARD',
        step: 'COMPANY_OFFER',
        updatedAtMs: Date.now(),
      });
      return interactiveResult(
        {
          kind: 'buttons',
          header: '🚀 New Grow Business Campaign',
          body: waCardSections([
            `✅ *Step 1 of 3 — Company & Offer*`,
            `Reply with your company name and what you offer (e.g. *Empire Labs — Autonomous AI recruitment software that conducts first-round interviews*).`,
          ]),
          buttons: [{ id: 'NAV_MENU', title: 'Main Menu' }],
        },
        AgentType.RESEARCH_AGENT,
      );
    }
    if (actionId.startsWith('GROW_DISCOVER:')) {
      const campaignId = actionId.split(':')[1] || '';
      return this.discoverGrowLeadsForWhatsApp(identity, campaignId);
    }
    if (actionId.startsWith('GROW_APPROVE:')) {
      const campaignId = actionId.split(':')[1] || '';
      return this.approveGrowLeadsForWhatsApp(identity, campaignId);
    }
    if (actionId === 'NAV_AGENT_EDU') {
      this.activeSessions.delete(phone);
      return this.selectSpecialistAgent(identity, customerId, AgentType.EDUCATION_AGENT, repository);
    }
    if (actionId === 'NAV_AGENT_MEETING') {
      this.activeSessions.delete(phone);
      return this.startMeetingAgentWizard(identity, customerId, '', repository);
    }
    if (actionId === 'NAV_NEXORA_INTERVIEW') {
      return this.openWhatsAppNexoraInterview(identity, customerId, repository);
    }
    if (actionId === 'NAV_ASSIGNMENTS') {
      return interactiveResult({
        kind: 'cta_url',
        header: 'Your Nexora Assignments',
        body: waCardSections(['Open your employment assignments to start or continue an assignment and view transcript results.']),
        footer: 'Assignment results sync to your Web account',
        displayText: 'Open Assignments',
        url: `${getPublicWebBaseUrl()}/app?view=assignments`,
      }, AgentType.RESEARCH_AGENT);
    }
    if (actionId === 'NAV_WALLET') return this.buildWalletView(identity, customerId, repository);
    if (actionId === 'NAV_TOPUP') return this.buildTopupPackagesList();
    if (actionId.startsWith('SUBMISSION_COUNT_PICK:')) {
      const raw = actionId.split(':')[1] || '';
      if (raw === 'custom') {
        // Keep session active and prompt user to type a number
        const session = this.getSession(identity.phoneDigits);
        if (session?.kind === 'SUBMISSION_COUNT') {
          return interactiveResult(
            {
              kind: 'buttons',
              header: 'Enter Custom Submission Count',
              body: waCardSections([
                `Type and send the number of submissions you want (between 1 and ${session.count || 'max affordable'}).`,
              ]),
              footer: 'Numbers above your balance will be rejected',
              buttons: [{ id: 'NAV_MENU', title: 'Main Menu' }],
            },
            session.agentType,
          );
        }
        const fallbackAgent = this.getSession(identity.phoneDigits)?.kind === 'SUBMISSION_COUNT'
          ? (this.getSession(identity.phoneDigits) as ActiveSubmissionCountSession).agentType
          : AgentType.RESEARCH_AGENT;
        return interactiveResult(
          await this.buildMainMenuInteractive(identity, customerId, repository),
          fallbackAgent,
        );
      }
      const count = parseInt(raw, 10);
      if (!isNaN(count) && count >= 1) {
        const session = this.getSession(identity.phoneDigits);
        if (session?.kind === 'SUBMISSION_COUNT') {
          return this.handleSubmissionCountPick(
            identity,
            customerId,
            session.agentType,
            count,
            repository,
          );
        }
      }
      return interactiveResult(
        await this.buildMainMenuInteractive(identity, customerId, repository),
        AgentType.RESEARCH_AGENT,
      );
    }
    if (actionId === 'NAV_AUTOPILOT') return this.handleAutopilotCommand(identity, '');
    if (actionId === 'NAV_LOGIN') return this.buildLoginFlow(identity);
    if (actionId === 'NAV_CALL_ME_NOW') return this.triggerOutboundVapiCallForUser(identity);
    if (actionId === 'NAV_EMAIL_SENDER') return this.buildEmailSenderView(identity, customerId);
    if (actionId === 'NAV_CLAIM_FREE' || actionId.startsWith('NAV_CLAIM_FREE:')) {
      return this.startClaimStarterCreditsFlow(identity, customerId, repository);
    }
    if (actionId === 'NAV_EMAIL_SMTP') return this.startWhatsAppSmtpWizard(identity);
    if (actionId === 'NAV_EMAIL_TEST') return this.sendWhatsAppEmailSenderTest(identity, customerId);
    if (actionId === 'NAV_EMAIL_DISCONNECT') return this.disconnectWhatsAppEmailSender(identity, customerId);
    if (actionId === 'NAV_WORKSPACE_MORE') {
      const emailCfg = await clientEmailSenderService
        .getPublicConfig({ userUid: identity.userUid, customerId })
        .catch(() => null);
      return interactiveResult(
        {
          kind: 'buttons',
          header: 'Autopilot, Email & Account',
          body: waCardSections([
            waBorderedRows([
              ['Account', identity.isWebLinked ? identity.email || 'Synced' : 'Instant WhatsApp'],
              ['Email Sender', emailCfg?.connected && emailCfg.email ? emailCfg.email : 'Nexora Default'],
              ['Autopilot', 'Daily automated applications'],
            ]),
          ]),
          buttons: [
            { id: 'NAV_EMAIL_SENDER', title: 'My Email Sender' },
            { id: 'NAV_AUTOPILOT', title: 'Morning Autopilot' },
            { id: 'NAV_LOGIN', title: 'Account & Web Sync' },
          ],
        },
        AgentType.RESEARCH_AGENT,
      );
    }

    // Agent More-Options Dropdowns
    if (actionId.startsWith('AGENT_OPTS:')) {
      const ag = mapStringToAgentType(actionId.split(':')[1]);
      return this.buildAgentOptionsDropdown(identity, ag);
    }
    if (actionId === 'NEW_VENTURE') {
      this.activeSessions.delete(phone);
      this.pinnedAgentByPhone.set(phone, AgentType.INVESTOR_AGENT);
      return interactiveResult(
        {
          kind: 'buttons',
          header: 'New Investor Venture',
          body: waCardSections([
            `Share your startup details (text or voice note) or attach a Business Plan PDF:`,
            waBorderedRows([
              ['Required', 'Startup Name · Industry · Stage · Target Raise'],
              ['Details', 'Problem solved, current traction & your email'],
            ]),
          ]),
          footer: 'We generate Deck PDF, Business Plan & Pitch Room',
          buttons: [
            { id: 'NAV_DOCS:0', title: 'My Documents' },
            { id: 'NAV_MENU', title: 'Main Menu' },
          ],
        },
        AgentType.INVESTOR_AGENT,
      );
    }

    // AI Redesign Flows across ALL 4 document agencies
    if (actionId.startsWith('AI_REDESIGN:')) {
      const parts = actionId.split(':');
      const ag = mapStringToAgentType(parts[1]);
      const subMode = (parts[2] as 'DECK' | 'PLAN' | 'BOTH' | undefined) || undefined;
      return this.startAiRedesignFlow(identity, customerId, ag, repository, subMode);
    }
    if (actionId.startsWith('DOC_REDESIGN:')) {
      const idx = Number(actionId.split(':')[1]);
      const docs = await this.ensureDocsCache(identity, customerId, repository, false);
      const doc = docs[idx];
      if (!doc) return this.buildDocumentsList(identity, customerId, repository, 0);
      const ag = mapStringToAgentType(doc.agentType);
      const extracted = await whatsappAccountSyncService.loadDocumentText(doc);
      this.setActiveDocumentContext(phone, doc, extracted);
      const subMode =
        doc.docType === 'PITCH_DECK'
          ? 'DECK'
          : doc.docType === 'BUSINESS_PLAN'
            ? 'PLAN'
            : undefined;
      return this.startAiRedesignFlow(identity, customerId, ag, repository, subMode, doc, extracted);
    }
    if (actionId === 'REDESIGN_RUN') {
      const session = this.getSession(phone);
      if (session?.kind === 'REDESIGN_BRIEF') {
        return this.executeAiRedesign(session, identity, '');
      }
      const ag = this.pinnedAgentByPhone.get(phone) || AgentType.JOB_AGENT;
      return this.startAiRedesignFlow(identity, customerId, ag, repository);
    }

    // Submission Count Selector across ALL 4 submission agencies
    if (actionId.startsWith('SUBMIT_PICK:')) {
      const ag = mapStringToAgentType(actionId.split(':')[1]);
      return this.buildSubmissionCountPicker(identity, customerId, ag, repository);
    }
    if (actionId.startsWith('SUBMISSION_ATTACH:')) {
      const session = this.getSession(phone);
      if (!session || session.kind !== 'SUBMISSION_ATTACHMENTS') {
        return interactiveResult({
          kind: 'buttons',
          header: 'Application Choice Expired',
          body: waCardSections(['Please start the application again so we can record your attachment choices before sending.']),
          buttons: [{ id: 'NAV_AGENT_JOB', title: 'Start Job Application' }, { id: 'NAV_MENU', title: 'Main Menu' }],
        }, AgentType.JOB_AGENT);
      }
      return this.completeSubmissionAttachmentChoice(identity, session, actionId.split(':')[1] || 'none');
    }
    if (actionId.startsWith('APPROVE_SUBMIT:')) {
      const parts = actionId.split(':');
      if (parts.length >= 3) {
        const ag = mapStringToAgentType(parts[1]);
        const count = Math.max(1, Math.min(50, Number(parts[2]) || 5));
        return this.handleSubmissionCountPick(identity, customerId, ag, count, repository);
      }
      const count = Math.max(1, Math.min(50, Number(parts[1]) || 5));
      const ag =
        this.pinnedAgentByPhone.get(phone) ||
        (identity.preferredAgent as AgentType | undefined) ||
        AgentType.JOB_AGENT;
      return this.handleSubmissionCountPick(identity, customerId, ag, count, repository);
    }

    // Documents Vault pagination & actions
    if (actionId === 'NAV_DOCS' || actionId.startsWith('NAV_DOCS:')) {
      const page = Number(actionId.split(':')[1] || 0) || 0;
      return this.buildDocumentsList(identity, customerId, repository, page);
    }
    if (actionId.startsWith('DOC_VIEW:')) {
      const idx = Number(actionId.split(':')[1]);
      return this.buildDocumentDetailView(identity, customerId, repository, idx);
    }
    if (actionId.startsWith('DOC_SEND:')) {
      const idx = Number(actionId.split(':')[1]);
      return this.sendSavedDocumentToWhatsApp(identity, customerId, repository, idx);
    }
    if (actionId.startsWith('DOC_USE:')) {
      const idx = Number(actionId.split(':')[1]);
      return this.activateSavedDocumentForAgent(identity, customerId, repository, idx);
    }
    if (actionId.startsWith('DOC_USE_BEST:')) {
      const targetAgent = mapStringToAgentType(actionId.split(':')[1]);
      return this.activateBestDocumentForAgent(identity, customerId, repository, targetAgent);
    }

    // Tasks & History pagination & actions
    if (actionId === 'NAV_TASKS' || actionId.startsWith('NAV_TASKS:')) {
      const page = Number(actionId.split(':')[1] || 0) || 0;
      return this.buildTasksList(identity, customerId, repository, page);
    }
    if (actionId.startsWith('TASK_VIEW:')) {
      const idx = Number(actionId.split(':')[1]);
      return this.buildTaskDetailView(identity, customerId, repository, idx);
    }
    if (actionId.startsWith('TASK_MSGS:')) {
      const parts = actionId.split(':');
      const idx = Number(parts[1]);
      const page = Number(parts[2] || 0) || 0;
      return this.buildTaskMessagesPage(identity, customerId, repository, idx, page);
    }
    if (actionId.startsWith('TASK_RESUME:')) {
      const idx = Number(actionId.split(':')[1]);
      return this.resumeSavedTask(identity, customerId, repository, idx);
    }
    if (actionId.startsWith('TASK_FILES:')) {
      const idx = Number(actionId.split(':')[1]);
      return this.sendTaskFilesToWhatsApp(identity, customerId, repository, idx);
    }

    // Paystack top-up dropdown pick
    if (actionId.startsWith('TOPUP_PICK:')) {
      const idx = Number(actionId.split(':')[1]);
      return this.startPaystackCheckout(identity, customerId, idx);
    }

    // Autopilot dropdown actions
    if (actionId === 'AP_TOGGLE_ALL') {
      const current = await autopilotService.getAutopilotConfig(identity.userUid);
      return this.handleAutopilotCommand(identity, current.enabled ? 'off' : 'on');
    }
    if (actionId === 'AP_JOB') return this.handleAutopilotCommand(identity, 'jobs');
    if (actionId === 'AP_VISA') return this.handleAutopilotCommand(identity, 'visas');
    if (actionId === 'AP_INVESTOR') return this.handleAutopilotCommand(identity, 'investors');
    if (actionId === 'AP_EDU') return this.handleAutopilotCommand(identity, 'scholarships');

    // Investor Challenge buttons
    if (actionId === 'INV_CHALLENGE') return this.startOrRunInvestorStudioAction(identity, 'CHALLENGE');
    if (actionId === 'INV_SCORE') return this.startOrRunInvestorStudioAction(identity, 'SCORE');
    if (actionId === 'INV_HARDEN') return this.startOrRunInvestorStudioAction(identity, 'HARDEN');
    if (actionId === 'INV_UPDATE_DOCS') return this.startOrRunInvestorStudioAction(identity, 'UPDATE DOCS');
    if (actionId === 'INV_CONFLICT') return this.startOrRunInvestorStudioAction(identity, 'CONFLICT SHIELD');
    if (actionId === 'INV_EXIT') {
      this.activeSessions.delete(phone);
      const menu = await this.buildMainMenuInteractive(identity, customerId, repository);
      return interactiveResult(menu, AgentType.INVESTOR_AGENT);
    }

    // Meeting Agent wizard buttons/dropdowns
    if (actionId === 'MEET_LIST') return this.listMeetingsForWhatsApp(identity);
    if (actionId === 'MEET_PREVIEW_TWINS') return this.sendAiTwinVideoSamples(identity);
    if (actionId === 'MEET_END') return this.endMeetingForWhatsApp(identity);
    if (actionId === 'MEET_CANCEL') {
      this.activeSessions.delete(phone);
      const menu = await this.buildMainMenuInteractive(identity, customerId, repository);
      return interactiveResult(menu, AgentType.MEETING_AGENT);
    }
    if (actionId.startsWith('MEET_FACE:')) {
      const session = this.getSession(phone);
      if (session?.kind === 'MEETING_WIZARD') {
        const idx = Number(actionId.split(':')[1]);
        return this.handleMeetingWizardTurn(session, identity, customerId, String(idx + 1), repository);
      }
      return this.startMeetingAgentWizard(identity, customerId, '', repository);
    }
    if (actionId === 'MEET_NEW_ROOM') {
      const session = this.getSession(phone);
      if (session?.kind === 'MEETING_WIZARD') {
        return this.handleMeetingWizardTurn(session, identity, customerId, 'NEW ROOM', repository);
      }
    }
    if (actionId.startsWith('MEET_DUR:')) {
      const session = this.getSession(phone);
      if (session?.kind === 'MEETING_WIZARD') {
        const mins = actionId.split(':')[1] || '15';
        return this.handleMeetingWizardTurn(session, identity, customerId, mins, repository);
      }
    }
    if (actionId === 'MEET_DISPATCH') {
      const session = this.getSession(phone);
      if (session?.kind === 'MEETING_WIZARD') {
        return this.handleMeetingWizardTurn(session, identity, customerId, 'DISPATCH', repository);
      }
    }

    // Quick Build CV from scratch
    if (actionId === 'JOB_BUILD_CV') {
      this.activeSessions.delete(phone);
      this.pinnedAgentByPhone.set(phone, AgentType.JOB_AGENT);
      return {
        handled: false,
        forwardToAgent: {
          prompt:
            "[INTERVIEW_FIRST] I want to build a CV from scratch. Interview me before drafting: collect my full name and contact details, target role, work experience (employers, titles, dates, duties and achievements), education and degrees, certifications, skills, projects, and any other relevant details. Ask a few related questions at a time and let me skip anything I do not know. Never invent missing facts. Ask whether I want a 1, 2, or 3 page CV. Only create the PDF after you have collected the available details and I confirm you should generate it.",
          preferredAgent: AgentType.JOB_AGENT,
        },
      };
    }

    return null;
  }

  // ============================================================================
  // AI Document Redesign Workflow (Works for Jobs, Visa, Investor & Scholarships)
  // ============================================================================

  private async startAiRedesignFlow(
    identity: ResolvedWhatsAppIdentity,
    customerId: string,
    agentType: AgentType,
    repository: NexoraRepository,
    subMode?: 'DECK' | 'PLAN' | 'BOTH',
    explicitDoc?: SyncedUserDocument,
    explicitText?: string,
  ): Promise<ConciergeHandlingResult> {
    const phone = identity.phoneDigits;
    this.pinnedAgentByPhone.set(phone, agentType);
    whatsappAuthService.updateProfileForPhone(phone, { preferredAgent: agentType });

    let sourceDoc = explicitDoc || this.getWorkspaceContext(phone)?.activeDocument?.doc;
    let sourceText = explicitText ?? this.getWorkspaceContext(phone)?.activeDocument?.extractedText;

    if (!sourceDoc) {
      const docs = await this.ensureDocsCache(identity, customerId, repository, true);
      sourceDoc =
        (agentType === AgentType.INVESTOR_AGENT
          ? docs.find((d) =>
              subMode === 'PLAN'
                ? d.docType === 'BUSINESS_PLAN'
                : d.docType === 'PITCH_DECK' || d.docType === 'BUSINESS_PLAN',
            )
          : agentType === AgentType.EDUCATION_AGENT
            ? docs.find((d) => d.docType === 'ACADEMIC_DOC' || d.docType === 'CV')
            : docs.find((d) => d.docType === 'CV')) || docs[0];
      if (sourceDoc) {
        sourceText = await whatsappAccountSyncService.loadDocumentText(sourceDoc).catch(() => '');
        this.setActiveDocumentContext(phone, sourceDoc, sourceText);
      }
    }

    const docLabel = redesignDocTitle(agentType, subMode);
    this.activeSessions.set(phone, {
      kind: 'REDESIGN_BRIEF',
      agentType,
      subMode,
      sourceDocName: sourceDoc?.fileName,
      sourceDocText: sourceText,
      updatedAtMs: Date.now(),
    });

    return interactiveResult(
      {
        kind: 'buttons',
        header: `Redesign ${shortLabel(docLabel, 48)}`,
        body: waCardSections([
          waBorderedRows([
            ['Agency', agentLabel(agentType)],
            ['Source File', sourceDoc ? formatWhatsAppFileName(sourceDoc.fileName, sourceDoc.title) : 'Profile & Chat Context'],
            ['Output', `Upgraded ${docLabel} PDF`],
          ]),
          waCallout(
            'Reply with your target role, country, or upgrades to emphasize — or tap Auto-Redesign Now to rebuild immediately.',
          ),
        ]),
        footer: 'No facts fabricated · ATS & committee ready',
        buttons: [
          { id: 'REDESIGN_RUN', title: 'Auto-Redesign Now' },
          { id: 'NAV_DOCS:0', title: 'Pick Different Doc' },
          { id: 'NAV_MENU', title: 'Main Menu' },
        ],
      },
      agentType,
    );
  }

  private async executeAiRedesign(
    session: ActiveRedesignBriefSession,
    identity: ResolvedWhatsAppIdentity,
    customNotes: string,
  ): Promise<ConciergeHandlingResult> {
    this.activeSessions.delete(identity.phoneDigits);
    this.pinnedAgentByPhone.set(identity.phoneDigits, session.agentType);

    const tagByAgent: Record<string, string> = {
      [AgentType.JOB_AGENT]: '[REDESIGN_WITH_AI] [DRAFT_CV]',
      [AgentType.VISA_AGENT]: '[REDESIGN_WITH_AI] [DRAFT_RELOCATION_DOSSIER]',
      [AgentType.EDUCATION_AGENT]: '[REDESIGN_WITH_AI] [DRAFT_SOP]',
      [AgentType.INVESTOR_AGENT]:
        session.subMode === 'DECK'
          ? '[REDESIGN_WITH_AI] [DRAFT_PITCH_DECK]'
          : session.subMode === 'PLAN'
            ? '[REDESIGN_WITH_AI] [DRAFT_BUSINESS_PLAN]'
            : '[REDESIGN_WITH_AI] [UPDATE_INVESTOR_DOCUMENTS]',
    };
    const tag = tagByAgent[session.agentType] || '[REDESIGN_WITH_AI]';
    const docLabel = redesignDocTitle(session.agentType, session.subMode);

    const promptParts = [
      tag,
      `Please redesign and upgrade my ${docLabel} into a crisp, modern, publication-grade PDF using my verified background${session.sourceDocName ? ` from "${session.sourceDocName}"` : ''}.`,
      customNotes.trim()
        ? `Target Goals & Requested Changes: ${customNotes.trim()}`
        : 'Optimize layout, executive positioning, impact phrasing, and keyword alignment without fabricating any facts.',
    ];

    if (session.sourceDocText && session.sourceDocText.trim().length > 20) {
      promptParts.push(
        `[Existing Saved Document Content — ${session.sourceDocName || 'Saved File'}]:\n${session.sourceDocText.slice(0, 6500)}`,
      );
    }

    return {
      handled: false,
      forwardToAgent: {
        prompt: promptParts.join('\n\n'),
        preferredAgent: session.agentType,
      },
    };
  }

  // ============================================================================
  // Live-Priced Submission Count Selector (ALL 4 Submission Agencies!)
  // ============================================================================

  public async buildSubmissionCountPicker(
    identity: ResolvedWhatsAppIdentity,
    customerId: string,
    agentType: AgentType,
    repository: NexoraRepository,
  ): Promise<ConciergeHandlingResult> {
    this.pinnedAgentByPhone.set(identity.phoneDigits, agentType);

    const [wallet, unitCostCents] = await Promise.all([
      repository.getCustomerWallet(customerId, identity.userUid),
      repository.getAgentCostPerSubmissionCents(agentType),
    ]);

    const safeUnit = Math.max(1, unitCostCents || 100);
    const unitUsd = (safeUnit / 100).toFixed(2);
    const maxAffordable = Math.floor(wallet.balanceCents / safeUnit);

    this.activeSessions.set(identity.phoneDigits, {
      kind: 'SUBMISSION_COUNT',
      agentType,
      count: maxAffordable,
      updatedAtMs: Date.now(),
    });

    // Build preset submission count options (max 10 rows per WhatsApp list section)
    const presetCounts = [1, 2, 3, 5, 10].filter((n) => n <= maxAffordable);
    const rows: WhatsAppListRow[] = presetCounts.map((n) => ({
      id: `SUBMISSION_COUNT_PICK:${n}`,
      title: `${n} submission${n === 1 ? '' : 's'}`,
      description: `$${(safeUnit * n / 100).toFixed(2)} total`,
    }));
    if (maxAffordable > 10 || !presetCounts.includes(maxAffordable)) {
      rows.push({
        id: 'SUBMISSION_COUNT_PICK:custom',
        title: 'Custom number',
        description: `Type any number between 1 and ${maxAffordable}`,
      });
    }

    return interactiveResult(
      {
        kind: 'list',
        header: 'Enter Submission Count',
        body: waCardSections([
          waBorderedRows([
            ['Agency', agentLabel(agentType)],
            ['Targets', agentTargetNoun(agentType)],
            ['Unit Rate', `*$${unitUsd} / submission*`],
            ['Wallet Balance', `*$${wallet.balanceDollars}*`],
            ['Max Affordable', `*${maxAffordable} submission(s)*`],
          ]),
          maxAffordable >= 1
            ? waCallout(
                `Pick a preset number below, or choose *Custom number* and type any value between 1 and ${maxAffordable}.`,
              )
            : !identity.isWebLinked
              ? waCallout(
                  `🎁 *Get $5.00 FREE starter credits.* Tap *Sign In & Claim $5* and create your Nexora account. New accounts receive the credits automatically; WhatsApp then syncs to that account.`,
                )
              : waCallout(
                  `Your balance ($${wallet.balanceDollars}) is below the $${unitUsd} minimum for 1 submission. Please top up first.`,
                ),
        ]),
        footer: 'Numbers above your balance will be rejected',
        buttonLabel: 'Choose count',
        sections: [{ title: 'Submissions', rows }],
      },
      agentType,
    );
  }

  private async handleSubmissionCountPick(
    identity: ResolvedWhatsAppIdentity,
    customerId: string,
    agentType: AgentType,
    count: number,
    repository: NexoraRepository,
  ): Promise<ConciergeHandlingResult> {
    this.pinnedAgentByPhone.set(identity.phoneDigits, agentType);

    const [wallet, unitCostCents] = await Promise.all([
      repository.getCustomerWallet(customerId, identity.userUid),
      repository.getAgentCostPerSubmissionCents(agentType),
    ]);

    const safeUnit = Math.max(0, unitCostCents || 0);
    const neededCents = safeUnit * count;
    const maxAffordable = safeUnit > 0 ? Math.floor(wallet.balanceCents / safeUnit) : count;

    if (safeUnit > 0 && wallet.balanceCents < neededCents) {
      const neededUsd = (neededCents / 100).toFixed(2);
      // Keep SUBMISSION_COUNT session active so the user can immediately type a smaller number
      this.activeSessions.set(identity.phoneDigits, {
        kind: 'SUBMISSION_COUNT',
        agentType,
        count: maxAffordable,
        updatedAtMs: Date.now(),
      });
      return interactiveResult(
        {
          kind: 'buttons',
          header: 'Submission Rejected',
          body: waCardSections([
            waBorderedRows([
              ['Requested', `${count} × $${(safeUnit / 100).toFixed(2)} = *$${neededUsd}*`],
              ['Wallet Balance', `*$${wallet.balanceDollars}*`],
              ['Max Affordable', `*${maxAffordable} submission(s)*`],
            ]),
            maxAffordable >= 1
              ? waCallout(
                  `❌ *${count} submission(s) exceeds your current balance.* Please type a number between 1 and ${maxAffordable}, or tap Top Up Credits.`,
                )
              : !identity.isWebLinked
                ? waCallout(
                    `🎁 *Get $5.00 FREE starter credits.* Sign in or create your Nexora account first; new accounts receive the credits automatically.`,
                  )
                : waCallout(
                    `❌ *Your current balance ($${wallet.balanceDollars}) cannot cover 1 submission ($${(safeUnit / 100).toFixed(2)}).* Tap Top Up Credits to continue.`,
                  ),
          ]),
          buttons:
            maxAffordable === 0 && !identity.isWebLinked
              ? [
                  { id: `NAV_CLAIM_FREE:${agentType}`, title: 'Sign In & Sync' },
                  { id: 'NAV_TOPUP', title: 'Top Up Credits' },
                  { id: 'NAV_MENU', title: 'Main Menu' },
                ]
              : [
                  { id: 'NAV_TOPUP', title: 'Top Up Credits' },
                  { id: 'NAV_MENU', title: 'Main Menu' },
                ],
        },
        agentType,
      );
    }

    if (agentType === AgentType.JOB_AGENT) {
      return this.buildSubmissionAttachmentPicker(identity, count);
    }

    this.activeSessions.delete(identity.phoneDigits);
    const isInv = agentType === AgentType.INVESTOR_AGENT;
    return {
      handled: false,
      forwardToAgent: {
        prompt: `Approved. Please submit ${isInv ? 'my investor pitches' : 'the applications'} now.`,
        preferredAgent: agentType,
        maxSubmissions: count,
      },
    };
  }

  private async buildSubmissionAttachmentPicker(
    identity: ResolvedWhatsAppIdentity,
    count: number,
  ): Promise<ConciergeHandlingResult> {
    await platformStore.ensureFresh(8000);
    const state = platformStore.getState();
    const hasInterview = state.interviewRecordings.some(
      (recording) => recording.userUid === identity.userUid && recording.companyName === 'Nexora AI Practice',
    );
    const transcript = state.transcripts.find(
      (record) => record.userUid === identity.userUid && record.category === 'EMPLOYMENT',
    );
    const hasTranscript = Boolean(transcript?.pdfDownloadUrl);

    if (!hasInterview && !hasTranscript) {
      return this.completeSubmissionAttachmentChoice(identity, {
        kind: 'SUBMISSION_ATTACHMENTS',
        agentType: AgentType.JOB_AGENT,
        count,
        includeInterviewAvailable: false,
        includeTranscriptAvailable: false,
        updatedAtMs: Date.now(),
      }, 'none');
    }

    const session: ActiveSubmissionAttachmentsSession = {
      kind: 'SUBMISSION_ATTACHMENTS',
      agentType: AgentType.JOB_AGENT,
      count,
      includeInterviewAvailable: hasInterview,
      includeTranscriptAvailable: hasTranscript,
      assignmentTranscriptId: transcript?.id,
      updatedAtMs: Date.now(),
    };
    this.activeSessions.set(identity.phoneDigits, session);

    const rows: WhatsAppListRow[] = [];
    if (hasInterview && hasTranscript) {
      rows.push({ id: 'SUBMISSION_ATTACH:both', title: 'Both attachments', description: 'Video URL + assignment transcript' });
    }
    if (hasInterview) {
      rows.push({ id: 'SUBMISSION_ATTACH:interview', title: 'Video interview', description: 'Attach the Nexora interview URL' });
    }
    if (hasTranscript) {
      rows.push({ id: 'SUBMISSION_ATTACH:assignment', title: 'Assignment transcript', description: 'Attach the completed employment transcript' });
    }
    rows.push({ id: 'SUBMISSION_ATTACH:none', title: 'Neither', description: 'Submit with my CV only' });

    return interactiveResult({
      kind: 'list',
      header: 'Choose Application Attachments',
      body: waCardSections([
        `Before I send ${count} job application${count === 1 ? '' : 's'}, choose what may be shared with employers. Your CV is included with JOB applications.`,
        hasInterview ? 'Your Nexora video interview is ready. It is a Nexora practice interview, not an employer interview.' : '',
        hasTranscript ? `Completed employment assignment found: ${transcript?.assignmentTitle} (${transcript?.percentageScore}%). Sharing its transcript is optional.` : '',
        'Choose Both, one attachment, or Neither. Applications will not be sent until you choose.',
      ].filter(Boolean)),
      footer: 'Your choice applies to this application run',
      buttonLabel: 'Choose attachments',
      sections: [{ title: 'Share with employers', rows }],
    }, AgentType.JOB_AGENT);
  }

  private async handleSubmissionAttachmentChoice(
    identity: ResolvedWhatsAppIdentity,
    session: ActiveSubmissionAttachmentsSession,
    text: string,
  ): Promise<ConciergeHandlingResult> {
    const choice = /^(?:both|all|yess+both)$/i.test(text)
      ? 'both'
      : /^(?:video|interview|videos+interview)$/i.test(text)
        ? 'interview'
        : /^(?:transcript|assignment|assignments+transcript)$/i.test(text)
          ? 'assignment'
          : /^(?:neither|no|skip|none|cvs+only)$/i.test(text)
            ? 'none'
            : null;
    if (!choice) {
      return interactiveResult({
        kind: 'buttons',
        header: 'Choose Before Sending',
        body: waCardSections(['Please choose Both, Video interview, Assignment transcript, or Neither from the attachment menu before I send the applications.']),
        buttons: [{ id: 'NAV_MENU', title: 'Cancel Application' }],
      }, AgentType.JOB_AGENT);
    }
    return this.completeSubmissionAttachmentChoice(identity, session, choice);
  }

  private async completeSubmissionAttachmentChoice(
    identity: ResolvedWhatsAppIdentity,
    session: ActiveSubmissionAttachmentsSession,
    choice: string,
  ): Promise<ConciergeHandlingResult> {
    const includeNexoraInterview = session.includeInterviewAvailable && (choice === 'both' || choice === 'interview');
    const includeAssessmentTranscript = session.includeTranscriptAvailable && (choice === 'both' || choice === 'assignment');
    this.activeSessions.delete(identity.phoneDigits);
    const attachmentsText = [
      includeNexoraInterview ? 'Nexora practice interview video URL' : '',
      includeAssessmentTranscript ? 'completed employment assignment transcript PDF' : '',
    ].filter(Boolean);
    return {
      handled: false,
      forwardToAgent: {
        prompt: [
          `Approved. Please submit ${session.count} job application${session.count === 1 ? '' : 's'} now.`,
          attachmentsText.length
            ? `[Candidate explicitly consented to share with employers: ${attachmentsText.join(' and ')}. Include only these selected attachments with each applicable application.]`
            : '[Candidate explicitly chose CV only. Do not attach the Nexora interview or assessment transcript.]',
        ].join('\n\n'),
        preferredAgent: session.agentType,
        maxSubmissions: session.count,
        jobAttachments: {
          includeNexoraInterview,
          includeAssessmentTranscript,
          assignmentTranscriptId: includeAssessmentTranscript ? session.assignmentTranscriptId : undefined,
        },
      },
    };
  }

  private async showGrowBusinessWhatsAppCard(
    identity: ResolvedWhatsAppIdentity,
    customerId: string,
    repository: NexoraRepository,
  ): Promise<ConciergeHandlingResult> {
    await businessGrowthStore.ensureFresh();
    const campaigns = businessGrowthStore.listCampaigns(identity.userUid);
    const [wallet, pricing] = await Promise.all([
      repository.getCustomerWallet(customerId, identity.userUid),
      getLivePricingConfig().catch(() => null),
    ]);
    const growRate = (pricing?.businessAgentPerSubmissionUsd ?? 0.5).toFixed(2);
    const webBase = getPublicWebBaseUrl();
    const active = campaigns.filter((c) => c.status === 'ACTIVE');
    const latestCampaign = active[0] || campaigns[0];

    const buttons: Array<{ id: string; title: string }> = [
      { id: 'GROW_START', title: '🚀 New Campaign' },
      ...(latestCampaign
        ? [{ id: `GROW_DISCOVER:${latestCampaign.id}`, title: '🔍 Find Leads Now' }]
        : [{ id: 'NAV_TOPUP', title: '💳 Top Up Credits' }]),
      { id: 'NAV_MENU', title: 'Main Menu' },
    ];

    return interactiveResult(
      {
        kind: 'buttons',
        header: '📈 Grow My Business (AI Sales)',
        body: waCardSections([
          'Nexora AI discovers verified B2B leads, crafts personalized emails + 2-page PDF brochures, fills contact forms, and hosts your AI Twin Sales Room.',
          waBorderedRows([
            ['💰 Wallet Balance', `*$${wallet.balanceDollars}*`],
            ['💳 Rate', `*$${growRate} / verified email or form*`],
            ['📋 Campaigns', `*${campaigns.length} total · ${active.length} active*`],
            ...(latestCampaign
              ? [['🎯 Latest', `${latestCampaign.companyName} (${latestCampaign.targetCustomer})`] as [string, string]]
              : []),
          ]),
          `Tap *🚀 New Campaign* to launch right here on WhatsApp, or open the full Web workspace:\n${webBase}/app?agent=GROW_BUSINESS`,
        ]),
        footer: 'Daily campaign reports are sent right here on WhatsApp',
        buttons,
      },
      AgentType.RESEARCH_AGENT,
    );
  }

  private async handleGrowWizardTurn(
    session: ActiveGrowWizardSession,
    identity: ResolvedWhatsAppIdentity,
    customerId: string,
    text: string,
    repository: NexoraRepository,
  ): Promise<ConciergeHandlingResult> {
    const phone = identity.phoneDigits;
    session.updatedAtMs = Date.now();
    const clean = text.trim();
    if (!clean) {
      return interactiveResult(
        {
          kind: 'buttons',
          header: 'Grow My Business',
          body: 'Please reply with text to continue, or tap Main Menu to cancel.',
          buttons: [{ id: 'NAV_MENU', title: 'Main Menu' }],
        },
        AgentType.RESEARCH_AGENT,
      );
    }

    if (session.step === 'COMPANY_OFFER') {
      const splitMatch = clean.match(/^(.{2,60}?)\s*(?:[-—:|]+)\s*(.{5,})$/);
      session.companyName = splitMatch?.[1]?.trim() || clean.slice(0, 48).trim();
      session.offerSummary = splitMatch?.[2]?.trim() || clean;
      session.step = 'TARGET_CUSTOMER';
      return interactiveResult(
        {
          kind: 'buttons',
          header: '🚀 New Grow Business Campaign',
          body: waCardSections([
            waBorderedRows([['🏢 Company', session.companyName]]),
            `✅ *Step 2 of 3 — Target Customer*`,
            `Who should we reach out to? (e.g. *Recruitment agencies*, *Youth employment funds*, or *SaaS founders*)`,
          ]),
          buttons: [{ id: 'NAV_MENU', title: 'Main Menu' }],
        },
        AgentType.RESEARCH_AGENT,
      );
    }

    if (session.step === 'TARGET_CUSTOMER') {
      session.targetCustomer = clean;
      session.step = 'TARGET_REGION';
      return interactiveResult(
        {
          kind: 'buttons',
          header: '🚀 New Grow Business Campaign',
          body: waCardSections([
            waBorderedRows([
              ['🏢 Company', session.companyName || 'Your Business'],
              ['🎯 Target', session.targetCustomer],
            ]),
            `✅ *Step 3 of 3 — Target Country / Region*`,
            `Which country or region should we target? (e.g. *South Africa*, *United Kingdom*, or *Global*)`,
          ]),
          buttons: [{ id: 'NAV_MENU', title: 'Main Menu' }],
        },
        AgentType.RESEARCH_AGENT,
      );
    }

    // TARGET_REGION -> create campaign & discover 5 leads
    this.activeSessions.delete(phone);
    const targetRegion = clean;
    const ownerEmail =
      identity.email ||
      `hello@${(session.companyName || 'company').toLowerCase().replace(/[^a-z0-9]/g, '') || 'nexora'}.com`;
    const campaign = await businessGrowthService.createCampaignAndBuildKit({
      userUid: identity.userUid,
      ownerName: identity.displayName || session.companyName || 'Founder',
      ownerEmail,
      ownerWhatsApp: phone,
      companyName: session.companyName || 'My Business',
      companyProfileText: session.offerSummary || `${session.companyName} serving ${session.targetCustomer}`,
      targetCustomer: session.targetCustomer || 'B2B decision makers',
      targetRegion,
      outreachMode: 'REVIEW_BEFORE_SEND',
      dailyLimit: 5,
    });

    const disc = await businessGrowthService.discoverLeadsForCampaign(campaign.id, {
      limit: 5,
      autoDispatch: false,
    });
    const leads = disc.discovered || [];
    const previewLines = leads
      .slice(0, 5)
      .map((l, idx) => `${idx + 1}. *${l.companyName}* — ${l.contactEmail}`)
      .join('\n');

    return interactiveResult(
      {
        kind: 'buttons',
        header: '✅ Campaign & Leads Ready',
        body: waCardSections([
          waBorderedRows([
            ['🏢 Campaign', campaign.companyName],
            ['🎯 Target', `${campaign.targetCustomer} (${targetRegion})`],
            ['🔍 Discovered', `*${leads.length} lead(s)* in Pending Review`],
          ]),
          previewLines || disc.message,
          leads.length > 0
            ? `Tap *✅ Send All Leads* to dispatch personalized emails + 2-page PDF brochures now, or review/edit on Web:\n${getPublicWebBaseUrl()}/app?agent=GROW_BUSINESS`
            : `Open Web to add custom target emails or broaden your target customer:\n${getPublicWebBaseUrl()}/app?agent=GROW_BUSINESS`,
        ]),
        buttons:
          leads.length > 0
            ? [
                { id: `GROW_APPROVE:${campaign.id}`, title: '✅ Send All Leads' },
                { id: 'NAV_MENU', title: 'Main Menu' },
              ]
            : [
                { id: 'GROW_START', title: '🚀 Try New Target' },
                { id: 'NAV_MENU', title: 'Main Menu' },
              ],
      },
      AgentType.RESEARCH_AGENT,
    );
  }

  private async discoverGrowLeadsForWhatsApp(
    identity: ResolvedWhatsAppIdentity,
    campaignId: string,
  ): Promise<ConciergeHandlingResult> {
    const campaign = await businessGrowthService.getCampaign(campaignId);
    if (!campaign) {
      return interactiveResult(
        {
          kind: 'buttons',
          header: 'Campaign Not Found',
          body: 'Could not find that campaign. Tap New Campaign to start a fresh one.',
          buttons: [
            { id: 'GROW_START', title: '🚀 New Campaign' },
            { id: 'NAV_MENU', title: 'Main Menu' },
          ],
        },
        AgentType.RESEARCH_AGENT,
      );
    }
    const disc = await businessGrowthService.discoverLeadsForCampaign(campaign.id, {
      limit: 5,
      autoDispatch: false,
    });
    const leads = disc.discovered || [];
    const previewLines = leads
      .slice(0, 5)
      .map((l, idx) => `${idx + 1}. *${l.companyName}* — ${l.contactEmail}`)
      .join('\n');

    return interactiveResult(
      {
        kind: 'buttons',
        header: '🔍 Lead Discovery Complete',
        body: waCardSections([
          waBorderedRows([
            ['🏢 Campaign', campaign.companyName],
            ['📋 Found', `*${leads.length} new lead(s)*`],
          ]),
          previewLines || disc.message,
        ]),
        buttons:
          leads.length > 0
            ? [
                { id: `GROW_APPROVE:${campaign.id}`, title: '✅ Send All Leads' },
                { id: 'NAV_MENU', title: 'Main Menu' },
              ]
            : [{ id: 'NAV_MENU', title: 'Main Menu' }],
      },
      AgentType.RESEARCH_AGENT,
    );
  }

  private async approveGrowLeadsForWhatsApp(
    identity: ResolvedWhatsAppIdentity,
    campaignId: string,
  ): Promise<ConciergeHandlingResult> {
    const leads = await businessGrowthService.listLeads(campaignId);
    const pending = leads.filter((l) => l.status === 'PENDING_REVIEW');
    if (pending.length === 0) {
      return interactiveResult(
        {
          kind: 'buttons',
          header: 'No Pending Leads',
          body: 'There are no pending leads waiting to be sent in this campaign.',
          buttons: [
            { id: `GROW_DISCOVER:${campaignId}`, title: '🔍 Find Leads Now' },
            { id: 'NAV_MENU', title: 'Main Menu' },
          ],
        },
        AgentType.RESEARCH_AGENT,
      );
    }
    const sendRes = await businessGrowthService.approveAndSendLeads(campaignId, {
      leadIds: pending.map((l) => l.id),
    });
    return interactiveResult(
      {
        kind: 'buttons',
        header: '✅ Outreach Dispatched',
        body: waCardSections([
          waBorderedRows([
            ['✅ Sent', `*${sendRes.sentCount} email(s)* with 2-page brochure`],
            ...(sendRes.errors.length > 0
              ? [['⚠️ Notes', sendRes.errors.slice(0, 2).join('; ')] as [string, string]]
              : []),
          ]),
          `Daily progress and any replies/bounces will be reported right here.`,
        ]),
        buttons: [{ id: 'NAV_MENU', title: 'Main Menu' }],
      },
      AgentType.RESEARCH_AGENT,
    );
  }

  private async sendAiTwinVideoSamples(
    identity: ResolvedWhatsAppIdentity,
  ): Promise<ConciergeHandlingResult> {
    const facesData = await hireAgentService.listFaces(identity.userUid);
    const allFaces = [
      ...(facesData.customAvatars || []).map((a: any) => ({
        faceName: String(a.faceName || 'Custom Avatar'),
        thumbnailVideoUrl: String(a.thumbnailVideoUrl || ''),
        thumbnailImageUrl: String(a.thumbnailImageUrl || ''),
      })),
      ...(facesData.stockFaces || []).map((f: any) => ({
        faceName: String(f.faceName || 'AI Twin'),
        thumbnailVideoUrl: String(f.thumbnailVideoUrl || ''),
        thumbnailImageUrl: String(f.thumbnailImageUrl || ''),
      })),
    ];

    const withVideo = allFaces.filter((f) => Boolean(f.thumbnailVideoUrl)).slice(0, 2);
    const withImage = allFaces.filter((f) => !f.thumbnailVideoUrl && Boolean(f.thumbnailImageUrl)).slice(0, 2);
    const mediaToSend: Array<{
      buffer: Buffer;
      mimeType: string;
      fileName: string;
      caption?: string;
    }> = [];

    const allowExternalMediaFetch =
      process.env.NODE_ENV !== 'test' && !process.env.VITEST;

    for (const face of allowExternalMediaFetch ? withVideo : []) {
      try {
        const res = await fetch(face.thumbnailVideoUrl, { signal: AbortSignal.timeout(8000) });
        if (res.ok) {
          const buf = Buffer.from(await res.arrayBuffer());
          if (buf.byteLength > 0 && buf.byteLength < 15 * 1024 * 1024) {
            mediaToSend.push({
              buffer: buf,
              mimeType: 'video/mp4',
              fileName: `${face.faceName.replace(/[^a-zA-Z0-9]/g, '_')}_sample.mp4`,
              caption: `🎥 ${face.faceName} — AI Meeting Twin Video Sample`,
            });
          }
        }
      } catch {
        // fallback to URL in text below
      }
    }

    if (allowExternalMediaFetch && mediaToSend.length === 0) {
      for (const face of withImage) {
        try {
          const res = await fetch(face.thumbnailImageUrl, { signal: AbortSignal.timeout(6000) });
          if (res.ok) {
            const buf = Buffer.from(await res.arrayBuffer());
            if (buf.byteLength > 0) {
              mediaToSend.push({
                buffer: buf,
                mimeType: 'image/jpeg',
                fileName: `${face.faceName.replace(/[^a-zA-Z0-9]/g, '_')}_twin.jpg`,
                caption: `🤖 ${face.faceName} — AI Meeting Twin Preview`,
              });
            }
          }
        } catch {
          // ignore
        }
      }
    }

    const sampleLinks = allFaces
      .filter((f) => Boolean(f.thumbnailVideoUrl || f.thumbnailImageUrl))
      .slice(0, 5)
      .map((f) => `🎥 *${f.faceName}:* ${f.thumbnailVideoUrl || f.thumbnailImageUrl}`)
      .join('\n');

    const interactive: WhatsAppInteractiveMessage = {
      kind: 'buttons',
      header: '🎥 AI Twin Samples',
      body: waCardSections([
        mediaToSend.length > 0
          ? `✅ Sent ${mediaToSend.length} AI Twin sample preview(s) above.`
          : 'Here are our live AI Meeting Twin sample previews:',
        sampleLinks || `Open ${getPublicWebBaseUrl()}/app?agent=MEETING_AGENT to preview all AI Twins.`,
      ]),
      buttons: [
        { id: 'NAV_AGENT_MEETING', title: '🎥 Choose AI Twin' },
        { id: 'NAV_MENU', title: 'Main Menu' },
      ],
    };

    return {
      ...interactiveResult(interactive, AgentType.MEETING_AGENT),
      mediaToSend: mediaToSend.length > 0 ? mediaToSend : undefined,
    };
  }

  private buildAgentOptionsDropdown(
    identity: ResolvedWhatsAppIdentity,
    agentType: AgentType,
  ): ConciergeHandlingResult {
    const rows: WhatsAppListRow[] = [
      { id: `SUBMIT_PICK:${agentType}`, title: 'Apply / Submit' },
      { id: `AI_REDESIGN:${agentType}`, title: 'Redesign Doc (AI)' },
      { id: 'NAV_DOCS:0', title: 'Pick Different Doc' },
      ...(agentType === AgentType.JOB_AGENT
        ? [{ id: 'JOB_BUILD_CV', title: 'Build CV From Scratch' }]
        : []),
      { id: 'NAV_TASKS:0', title: 'My Past Tasks' },
      { id: 'NAV_MENU', title: 'Main Menu' },
    ];

    return interactiveResult(
      {
        kind: 'list',
        header: `${agentLabel(agentType)} Options`,
        body: waCardSections([
          waCallout(`Choose how you want ${agentLabel(agentType)} to proceed.`),
          `_Account: ${identity.isWebLinked ? identity.email || 'Synced' : 'Instant WhatsApp'}_`,
        ]),
        buttonLabel: 'Select Action',
        sections: [{ title: 'Actions', rows }],
      },
      agentType,
    );
  }

  // ============================================================================
  // Account Login & Web Sync (Clean Bordered Card + Native CTA URL)
  // ============================================================================

  private buildLoginFlow(
    identity: ResolvedWhatsAppIdentity,
    forStarterCredits = false,
  ): ConciergeHandlingResult {
    const magic = whatsappAuthService.createMagicLoginLink(identity.phoneDigits);

    const cta: WhatsAppInteractiveMessage = {
      kind: 'cta_url',
      header: identity.isWebLinked ? 'Account Synced' : 'Login & Sync Account',
      body: waCardSections([
        identity.isWebLinked
          ? waBorderedRows([
              ['Status', 'Synced with Web Workspace'],
              ['Account', identity.email || identity.userUid],
            ])
          : waCallout(
              forStarterCredits
                ? 'Sign in or create your Nexora account to get the *$5.00 free starter credits*. New accounts receive the credits automatically. WhatsApp will then sync with that same account.'
                : 'Sign in once to bring your existing CVs, documents, past tasks, messages, Pitch Rooms & wallet directly into WhatsApp.',
            ),
        !identity.isWebLinked
          ? waBorderedRows([
              ['Browser Sign-In', 'Tap Sign In & Sync below'],
              ['Inside WhatsApp', 'Reply `LOGIN your@email.com` for 6-digit OTP'],
            ])
          : `_Tap below to open your Web Workspace or switch accounts._`,
      ]),
      footer: forStarterCredits ? 'New accounts get $5 · Link expires in 10 minutes' : 'Magic link expires in 10 minutes',
      displayText: identity.isWebLinked
        ? 'Open Web App'
        : forStarterCredits
          ? 'Sign In & Claim $5'
          : 'Sign In & Sync',
      url: magic.url,
    };

    return interactiveResult(cta, AgentType.RESEARCH_AGENT);
  }

  // ============================================================================
  // My CVs & Documents (Native Dropdown -> Download, Use, or Redesign with AI)
  // ============================================================================

  private async ensureDocsCache(
    identity: ResolvedWhatsAppIdentity,
    customerId: string,
    repository: NexoraRepository,
    forceRefresh = false,
  ): Promise<SyncedUserDocument[]> {
    const cached = this.cachedDocsByPhone.get(identity.phoneDigits);
    if (!forceRefresh && cached && cached.length > 0) return cached;
    const fresh = await whatsappAccountSyncService.listUserDocuments({
      userUid: identity.userUid,
      email: identity.email,
      customerId,
      repository,
    });
    this.cachedDocsByPhone.set(identity.phoneDigits, fresh);
    return fresh;
  }

  private async buildDocumentsList(
    identity: ResolvedWhatsAppIdentity,
    customerId: string,
    repository: NexoraRepository,
    page: number,
  ): Promise<ConciergeHandlingResult> {
    const docs = await this.ensureDocsCache(identity, customerId, repository, page === 0);

    if (docs.length === 0) {
      return interactiveResult(
        {
          kind: 'buttons',
          header: 'My CVs & Documents',
          body: waCardSections([
            identity.isWebLinked
              ? waCallout('No documents saved yet. Attach a CV (PDF, DOCX, or photo), Business Plan, or Transcript here to save it.')
              : waCallout('No documents found on this instant session. Already uploaded CVs on Web? Tap Login & Sync.'),
          ]),
          buttons: identity.isWebLinked
            ? [
                { id: 'JOB_BUILD_CV', title: 'Build CV (AI)' },
                { id: 'NAV_MENU', title: 'Main Menu' },
              ]
            : [
                { id: 'NAV_LOGIN', title: 'Login & Sync' },
                { id: 'JOB_BUILD_CV', title: 'Build CV (AI)' },
                { id: 'NAV_MENU', title: 'Main Menu' },
              ],
        },
        AgentType.RESEARCH_AGENT,
      );
    }

    const totalPages = Math.max(1, Math.ceil(docs.length / DOCS_PAGE_SIZE));
    const safePage = Math.max(0, Math.min(page, totalPages - 1));
    const start = safePage * DOCS_PAGE_SIZE;
    const slice = docs.slice(start, start + DOCS_PAGE_SIZE);

    const rows: WhatsAppListRow[] = slice.map((d, localIdx) => {
      const globalIdx = start + localIdx;
      const cleanDocTitle = formatWhatsAppDocTitle(d.fileName, d.title);
      const sizeStr = formatBytes(d.fileSizeBytes);
      const dateStr = formatShortDate(d.createdAt);
      const desc = [agentLabel(d.agentType), sizeStr, dateStr].filter(Boolean).join(' · ');
      return {
        id: `DOC_VIEW:${globalIdx}`,
        title: shortLabel(cleanDocTitle, 24),
        description: shortLabel(desc || d.title, 28),
      };
    });

    const navRows: WhatsAppListRow[] = [];
    if (safePage + 1 < totalPages) {
      navRows.push({
        id: `NAV_DOCS:${safePage + 1}`,
        title: `Next Page (${safePage + 2}/${totalPages})`,
      });
    } else if (safePage > 0) {
      navRows.push({
        id: 'NAV_DOCS:0',
        title: 'First Page',
      });
    }
    navRows.push({
      id: 'NAV_MENU',
      title: 'Main Menu',
    });

    return interactiveResult(
      {
        kind: 'list',
        header: 'My CVs & Documents',
        body: waCardSections([
          waBorderedRows([
            ['Total Files', `*${docs.length} saved*`],
            ...(totalPages > 1 ? [['Page', `*${safePage + 1} / ${totalPages}*`] as [string, string]] : []),
          ]),
          `_Select any file below to download, load into an agent, or redesign with AI._`,
        ]),
        footer: 'Attach any PDF/DOCX anytime to upload',
        buttonLabel: 'Select Document',
        sections: [
          { title: 'Saved Files', rows },
          { title: 'Navigation', rows: navRows },
        ],
      },
      AgentType.RESEARCH_AGENT,
    );
  }

  private async buildDocumentDetailView(
    identity: ResolvedWhatsAppIdentity,
    customerId: string,
    repository: NexoraRepository,
    idx: number,
  ): Promise<ConciergeHandlingResult> {
    const docs = await this.ensureDocsCache(identity, customerId, repository, false);
    const doc = docs[idx];
    if (!doc) return this.buildDocumentsList(identity, customerId, repository, 0);

    const sizeStr = formatBytes(doc.fileSizeBytes);
    const dateStr = formatShortDate(doc.createdAt);
    const sourceLabel =
      doc.source === 'PITCH_ROOM'
        ? 'Pitch Studio'
        : doc.source === 'TASK_GENERATED'
          ? 'Generated PDF'
          : doc.source === 'WHATSAPP'
            ? 'WhatsApp Upload'
            : 'Nexora Vault';

    const cleanFileName = formatWhatsAppFileName(doc.fileName, doc.title);
    const cleanHeaderTitle = formatWhatsAppDocTitle(doc.fileName, doc.title);
    const rows: Array<[string, string]> = [
      ['File', cleanFileName],
      ['Category', `${doc.docType.replace(/_/g, ' ')} · ${agentLabel(doc.agentType)}`],
      ...(sizeStr ? [['Size', `*${sizeStr}*`] as [string, string]] : []),
      ['Source', dateStr ? `${sourceLabel} · ${dateStr}` : sourceLabel],
    ];

    return interactiveResult(
      {
        kind: 'buttons',
        header: shortLabel(cleanHeaderTitle, 58),
        body: waCardSections([
          waBorderedRows(rows),
          `_Download the original file, use it as-is, or redesign it with AI._`,
        ]),
        footer: 'To delete files, use the Web App',
        buttons: [
          { id: `DOC_SEND:${idx}`, title: 'Download File' },
          { id: `DOC_USE:${idx}`, title: 'Use With Agent' },
          { id: `DOC_REDESIGN:${idx}`, title: 'Redesign (AI)' },
        ],
      },
      mapStringToAgentType(doc.agentType),
    );
  }

  private async sendSavedDocumentToWhatsApp(
    identity: ResolvedWhatsAppIdentity,
    customerId: string,
    repository: NexoraRepository,
    idx: number,
  ): Promise<ConciergeHandlingResult> {
    const docs = await this.ensureDocsCache(identity, customerId, repository, false);
    const doc = docs[idx];
    if (!doc) return this.buildDocumentsList(identity, customerId, repository, 0);

    const cleanFileName = formatWhatsAppFileName(doc.fileName, doc.title);
    const cleanDocTitle = formatWhatsAppDocTitle(doc.fileName, doc.title);
    const loaded = await whatsappAccountSyncService.loadDocumentBuffer(doc);
    if (!loaded) {
      if (doc.downloadUrl && /^https?:\/\//i.test(doc.downloadUrl)) {
        return interactiveResult(
          {
            kind: 'cta_url',
            header: shortLabel(cleanDocTitle, 58),
            body: waCardSections([
              waCallout(`Tap below to download *${cleanFileName}* from your Nexora Vault.`),
            ]),
            displayText: 'Download File',
            url: doc.downloadUrl,
          },
          mapStringToAgentType(doc.agentType),
        );
      }

      return interactiveResult(
        {
          kind: 'buttons',
          header: 'Profile Reference Only',
          body: waCardSections([
            waCallout(`${cleanFileName} is registered on your profile, but its binary PDF has not been synced to cloud storage yet.`),
            `_Tap Redesign (AI) to build a fresh PDF copy, or attach the file directly here._`,
          ]),
          buttons: [
            { id: `DOC_REDESIGN:${idx}`, title: 'Redesign (AI)' },
            { id: 'NAV_DOCS:0', title: 'All Documents' },
            { id: 'NAV_MENU', title: 'Main Menu' },
          ],
        },
        mapStringToAgentType(doc.agentType),
      );
    }

    const deliveredFileName = formatWhatsAppFileName(loaded.fileName || doc.fileName, doc.title);
    const followUp: WhatsAppInteractiveMessage = {
      kind: 'buttons',
      header: 'Document Delivered',
      body: waCardSections([
        `Delivered *${deliveredFileName}* above.`,
        `_Choose your next action below._`,
      ]),
      buttons: [
        { id: `DOC_USE:${idx}`, title: 'Use With Agent' },
        { id: `DOC_REDESIGN:${idx}`, title: 'Redesign (AI)' },
        { id: 'NAV_DOCS:0', title: 'All Documents' },
      ],
    };

    return {
      handled: true,
      replyText: `Delivered ${deliveredFileName}\n\n${renderInteractiveAsFallbackText(followUp)}`,
      mediaToSend: [
        {
          buffer: loaded.buffer,
          mimeType: loaded.mimeType,
          fileName: deliveredFileName,
          caption: cleanDocTitle,
        },
      ],
      followUpInteractive: followUp,
      routedAgent: mapStringToAgentType(doc.agentType),
    };
  }

  private async activateSavedDocumentForAgent(
    identity: ResolvedWhatsAppIdentity,
    customerId: string,
    repository: NexoraRepository,
    idx: number,
  ): Promise<ConciergeHandlingResult> {
    const docs = await this.ensureDocsCache(identity, customerId, repository, false);
    const doc = docs[idx];
    if (!doc) return this.buildDocumentsList(identity, customerId, repository, 0);
    return this.attachDocAndPrompt(identity, doc, mapStringToAgentType(doc.agentType));
  }

  private async activateBestDocumentForAgent(
    identity: ResolvedWhatsAppIdentity,
    customerId: string,
    repository: NexoraRepository,
    targetAgent: AgentType,
  ): Promise<ConciergeHandlingResult> {
    const docs = await this.ensureDocsCache(identity, customerId, repository, true);
    const preferredDoc =
      (targetAgent === AgentType.INVESTOR_AGENT
        ? docs.find((d) => d.docType === 'PITCH_DECK' || d.docType === 'BUSINESS_PLAN')
        : targetAgent === AgentType.EDUCATION_AGENT
          ? docs.find((d) => d.docType === 'ACADEMIC_DOC' || d.docType === 'CV')
          : docs.find((d) => d.docType === 'CV')) || docs[0];

    if (!preferredDoc) return this.buildDocumentsList(identity, customerId, repository, 0);
    return this.attachDocAndPrompt(identity, preferredDoc, targetAgent);
  }

  private async attachDocAndPrompt(
    identity: ResolvedWhatsAppIdentity,
    doc: SyncedUserDocument,
    targetAgent: AgentType,
  ): Promise<ConciergeHandlingResult> {
    const extracted = await whatsappAccountSyncService.loadDocumentText(doc);
    this.setActiveDocumentContext(identity.phoneDigits, doc, extracted);
    this.pinnedAgentByPhone.set(identity.phoneDigits, targetAgent);
    whatsappAuthService.updateProfileForPhone(identity.phoneDigits, { preferredAgent: targetAgent });

    const cleanFileName = formatWhatsAppFileName(doc.fileName, doc.title);

    return interactiveResult(
      {
        kind: 'buttons',
        header: 'Document Loaded',
        body: waCardSections([
          waBorderedRows([
            ['Active File', cleanFileName],
            ['Agency', agentLabel(targetAgent)],
            ['Status', extracted ? `Parsed *${extracted.length.toLocaleString()} chars*` : 'Ready on file'],
          ]),
          waCallout(
            'Tap Apply / Submit to apply right away, Redesign (AI) to upgrade this document first, or reply with your target role & country.',
          ),
        ]),
        buttons: [
          { id: `SUBMIT_PICK:${targetAgent}`, title: 'Apply / Submit' },
          { id: `AI_REDESIGN:${targetAgent}`, title: 'Redesign (AI)' },
          { id: 'NAV_DOCS:0', title: 'Switch Doc' },
        ],
      },
      targetAgent,
    );
  }

  // ============================================================================
  // My Tasks & Message History (Bordered Cards + Paginated Clean Transcript)
  // ============================================================================

  private async ensureTasksCache(
    identity: ResolvedWhatsAppIdentity,
    customerId: string,
    repository: NexoraRepository,
    forceRefresh = false,
  ): Promise<SyncedUserTask[]> {
    const cached = this.cachedTasksByPhone.get(identity.phoneDigits);
    if (!forceRefresh && cached && cached.length > 0) return cached;
    const fresh = await whatsappAccountSyncService.listUserTasks({
      userUid: identity.userUid,
      email: identity.email,
      customerId,
      repository,
    });
    this.cachedTasksByPhone.set(identity.phoneDigits, fresh);
    return fresh;
  }

  private async buildTasksList(
    identity: ResolvedWhatsAppIdentity,
    customerId: string,
    repository: NexoraRepository,
    page: number,
  ): Promise<ConciergeHandlingResult> {
    const tasks = await this.ensureTasksCache(identity, customerId, repository, page === 0);

    if (tasks.length === 0) {
      return interactiveResult(
        {
          kind: 'buttons',
          header: 'My Tasks & History',
          body: waCardSections([
            identity.isWebLinked
              ? waCallout('No saved tasks yet. Open Main Menu to launch any of our 5 AI Agents.')
              : waCallout('No tasks on this instant session. Already have tasks on Web? Tap Login & Sync.'),
          ]),
          buttons: identity.isWebLinked
            ? [
                { id: 'NAV_MENU', title: 'Main Menu' },
                { id: 'NAV_DOCS', title: 'My CVs & Docs' },
              ]
            : [
                { id: 'NAV_LOGIN', title: 'Login & Sync' },
                { id: 'NAV_MENU', title: 'Main Menu' },
              ],
        },
        AgentType.RESEARCH_AGENT,
      );
    }

    const totalPages = Math.max(1, Math.ceil(tasks.length / TASKS_PAGE_SIZE));
    const safePage = Math.max(0, Math.min(page, totalPages - 1));
    const start = safePage * TASKS_PAGE_SIZE;
    const slice = tasks.slice(start, start + TASKS_PAGE_SIZE);

    const rows: WhatsAppListRow[] = slice.map((t, localIdx) => {
      const globalIdx = start + localIdx;
      const dateStr = formatShortDate(t.updatedAt);
      const msgStr = t.messageCount > 0 ? `${t.messageCount} msgs` : t.status;
      const subStr = t.submissionsCount > 0 ? `${t.submissionsCount} sent` : '';
      const desc = [agentLabel(t.agentType), msgStr, subStr, dateStr].filter(Boolean).join(' · ');
      return {
        id: `TASK_VIEW:${globalIdx}`,
        title: shortLabel(t.title, 24),
        description: shortLabel(desc, 28),
      };
    });

    const navRows: WhatsAppListRow[] = [];
    if (safePage + 1 < totalPages) {
      navRows.push({
        id: `NAV_TASKS:${safePage + 1}`,
        title: `Next Page (${safePage + 2}/${totalPages})`,
      });
    } else if (safePage > 0) {
      navRows.push({
        id: 'NAV_TASKS:0',
        title: 'First Page',
      });
    }
    navRows.push({
      id: 'NAV_MENU',
      title: 'Main Menu',
    });

    return interactiveResult(
      {
        kind: 'list',
        header: 'My Tasks & History',
        body: waCardSections([
          waBorderedRows([
            ['Synced Tasks', `*${tasks.length}*`],
            ...(totalPages > 1 ? [['Page', `*${safePage + 1} / ${totalPages}*`] as [string, string]] : []),
          ]),
          `_Select any task to read its messages, download its PDFs, or continue where you left off._`,
        ]),
        footer: 'Synced live across Web & WhatsApp',
        buttonLabel: 'Select Task',
        sections: [
          { title: 'Recent Tasks', rows },
          { title: 'Navigation', rows: navRows },
        ],
      },
      AgentType.RESEARCH_AGENT,
    );
  }

  private async buildTaskDetailView(
    identity: ResolvedWhatsAppIdentity,
    customerId: string,
    repository: NexoraRepository,
    idx: number,
  ): Promise<ConciergeHandlingResult> {
    const tasks = await this.ensureTasksCache(identity, customerId, repository, false);
    const task = tasks[idx];
    if (!task) return this.buildTasksList(identity, customerId, repository, 0);

    const dateStr = formatDateTime(task.updatedAt);
    const snippetClean = formatForWhatsApp(task.lastMessageSnippet || '').slice(0, 220);

    const rows: Array<[string, string]> = [
      ['Agency', agentLabel(task.agentType)],
      ['Status', `*${task.status}*`],
      ...(dateStr ? [['Updated', dateStr] as [string, string]] : []),
      [
        'Activity',
        `*${task.messageCount} msgs* · *${task.attachedFiles.length} files*${task.submissionsCount > 0 ? ` · *${task.submissionsCount} sent*` : ''}`,
      ],
    ];

    const subsSection =
      task.submissions.length > 0
        ? `*Submissions*\n` +
          task.submissions
            .slice(0, 3)
            .map((s) => `▸ ${s.targetName} (*${s.status}*)`)
            .join('\n')
        : '';

    const buttons = [
      { id: `TASK_MSGS:${idx}:0`, title: 'Read Messages' },
      { id: `TASK_RESUME:${idx}`, title: 'Continue Task' },
      task.attachedFiles.length > 0
        ? { id: `TASK_FILES:${idx}`, title: 'Download Files' }
        : { id: 'NAV_TASKS:0', title: 'All Tasks' },
    ];

    return interactiveResult(
      {
        kind: 'buttons',
        header: shortLabel(task.title, 58),
        body: waCardSections([
          waBorderedRows(rows),
          subsSection,
          snippetClean ? waCallout(snippetClean) : '',
        ]),
        footer: 'Continue here without starting over',
        buttons,
      },
      mapStringToAgentType(task.agentType),
    );
  }

  private async buildTaskMessagesPage(
    identity: ResolvedWhatsAppIdentity,
    customerId: string,
    repository: NexoraRepository,
    idx: number,
    page: number,
  ): Promise<ConciergeHandlingResult> {
    const tasks = await this.ensureTasksCache(identity, customerId, repository, false);
    const task = tasks[idx];
    if (!task) return this.buildTasksList(identity, customerId, repository, 0);

    if (task.messages.length === 0) {
      return interactiveResult(
        {
          kind: 'buttons',
          header: shortLabel(task.title, 58),
          body: waCardSections([
            `No stored messages on this task yet.`,
            waCallout(formatForWhatsApp(task.lastMessageSnippet || 'Ready to continue.')),
          ]),
          buttons: [
            { id: `TASK_RESUME:${idx}`, title: 'Continue Task' },
            { id: `TASK_VIEW:${idx}`, title: 'Back to Task' },
            { id: 'NAV_TASKS:0', title: 'All Tasks' },
          ],
        },
        mapStringToAgentType(task.agentType),
      );
    }

    const total = task.messages.length;
    const totalPages = Math.max(1, Math.ceil(total / TASK_MSGS_PAGE_SIZE));
    const safePage = Math.max(0, Math.min(page, totalPages - 1));
    const endIdx = total - safePage * TASK_MSGS_PAGE_SIZE;
    const startIdx = Math.max(0, endIdx - TASK_MSGS_PAGE_SIZE);
    const pageSlice = task.messages.slice(startIdx, endIdx);

    const blocks = pageSlice.map((m) => {
      const who = m.role === 'USER' ? '*YOU*' : '*NEXORA*';
      const ts = formatDateTime(m.createdAt);
      const cleanContent = formatForWhatsApp(m.content || '').slice(0, 195);
      const suffix = (m.content || '').length > 195 ? '…' : '';
      const filesTag = m.files?.length
        ? `\n_File: ${m.files.map((f) => formatWhatsAppFileName(f.fileName, f.docLabel)).join(', ')}_`
        : '';
      return `${who}${ts ? `  ·  _${ts}_` : ''}\n${cleanContent}${suffix}${filesTag}`;
    });

    const footerRange = `Messages ${startIdx + 1}–${endIdx} of ${total}`;
    const buttons: Array<{ id: string; title: string }> = [];
    if (safePage + 1 < totalPages) {
      buttons.push({ id: `TASK_MSGS:${idx}:${safePage + 1}`, title: 'Older Messages' });
    } else if (safePage > 0) {
      buttons.push({ id: `TASK_MSGS:${idx}:${safePage - 1}`, title: 'Newer Messages' });
    }
    buttons.push({ id: `TASK_RESUME:${idx}`, title: 'Continue Task' });
    buttons.push({ id: `TASK_VIEW:${idx}`, title: 'Back to Task' });

    return interactiveResult(
      {
        kind: 'buttons',
        header: shortLabel(task.title, 58),
        body: blocks.join(`\n${WA_RULE}\n`),
        footer: footerRange,
        buttons: buttons.slice(0, 3),
      },
      mapStringToAgentType(task.agentType),
    );
  }

  private async resumeSavedTask(
    identity: ResolvedWhatsAppIdentity,
    customerId: string,
    repository: NexoraRepository,
    idx: number,
  ): Promise<ConciergeHandlingResult> {
    const tasks = await this.ensureTasksCache(identity, customerId, repository, false);
    const task = tasks[idx];
    if (!task) return this.buildTasksList(identity, customerId, repository, 0);

    const agentType = mapStringToAgentType(task.agentType);
    this.setActiveTaskContext(identity.phoneDigits, task);
    this.pinnedAgentByPhone.set(identity.phoneDigits, agentType);
    whatsappAuthService.updateProfileForPhone(identity.phoneDigits, { preferredAgent: agentType });

    const existingCtx = this.getWorkspaceContext(identity.phoneDigits);
    if (!existingCtx?.activeDocument) {
      const docs = await this.ensureDocsCache(identity, customerId, repository, false);
      const matchingDoc =
        docs.find((d) => d.agentType === task.agentType) || docs.find((d) => d.docType === 'CV');
      if (matchingDoc) {
        const text = await whatsappAccountSyncService.loadDocumentText(matchingDoc).catch(() => '');
        this.setActiveDocumentContext(identity.phoneDigits, matchingDoc, text);
      }
    }

    const activeDocName = this.getWorkspaceContext(identity.phoneDigits)?.activeDocument?.doc.fileName;
    const isSubmissionAgent = agentType !== AgentType.MEETING_AGENT;

    return interactiveResult(
      {
        kind: 'buttons',
        header: 'Task Resumed',
        body: waCardSections([
          waBorderedRows([
            ['Task', task.title],
            ['Agency', agentLabel(task.agentType)],
            ['History Loaded', `*${task.messageCount} message(s)*`],
            ...(activeDocName ? [['Active File', activeDocName] as [string, string]] : []),
          ]),
          waCallout('Send your next message or voice note to continue — replies sync back to Web.'),
        ]),
        buttons: isSubmissionAgent
          ? [
              { id: `SUBMIT_PICK:${agentType}`, title: 'Apply / Submit' },
              { id: `AI_REDESIGN:${agentType}`, title: 'Redesign (AI)' },
              { id: `TASK_MSGS:${idx}:0`, title: 'Read Messages' },
            ]
          : [
              { id: `TASK_MSGS:${idx}:0`, title: 'Read Messages' },
              { id: 'NAV_DOCS:0', title: 'My CVs & Docs' },
              { id: 'NAV_MENU', title: 'Main Menu' },
            ],
      },
      agentType,
    );
  }

  private async sendTaskFilesToWhatsApp(
    identity: ResolvedWhatsAppIdentity,
    customerId: string,
    repository: NexoraRepository,
    idx: number,
  ): Promise<ConciergeHandlingResult> {
    const tasks = await this.ensureTasksCache(identity, customerId, repository, false);
    const task = tasks[idx];
    if (!task) return this.buildTasksList(identity, customerId, repository, 0);

    const mediaToSend: ConciergeMediaPayload[] = [];
    for (const f of task.attachedFiles.slice(0, 3)) {
      const loaded = await whatsappAccountSyncService.loadDocumentBuffer({
        id: f.fileName,
        title: f.docLabel || f.fileName,
        fileName: f.fileName,
        storedFileName: f.fileName,
        docType: 'DOCUMENT',
        agentType: task.agentType,
        mimeType: 'application/pdf',
        downloadUrl: f.downloadUrl,
        source: 'TASK_GENERATED',
        createdAt: task.updatedAt,
      });
      if (loaded) {
        const cleanTaskFileName = formatWhatsAppFileName(loaded.fileName || f.fileName, f.docLabel);
        const cleanTaskDocTitle = formatWhatsAppDocTitle(loaded.fileName || f.fileName, f.docLabel);
        mediaToSend.push({
          buffer: loaded.buffer,
          mimeType: loaded.mimeType,
          fileName: cleanTaskFileName,
          caption: cleanTaskDocTitle,
        });
      }
    }

    if (mediaToSend.length === 0) {
      return interactiveResult(
        {
          kind: 'buttons',
          header: 'Task Files',
          body: waCardSections([
            waBorderedRows([
              ['Task', task.title],
              ['Files', task.attachedFiles.map((f) => formatWhatsAppFileName(f.fileName, f.docLabel)).join(', ') || 'None'],
            ]),
            `_Open My CVs & Docs to access all downloadable files._`,
          ]),
          buttons: [
            { id: 'NAV_DOCS:0', title: 'My CVs & Docs' },
            { id: `TASK_VIEW:${idx}`, title: 'Back to Task' },
            { id: 'NAV_MENU', title: 'Main Menu' },
          ],
        },
        mapStringToAgentType(task.agentType),
      );
    }

    const followUp: WhatsAppInteractiveMessage = {
      kind: 'buttons',
      header: 'Task Files Sent',
      body: waCardSections([`Delivered *${mediaToSend.length}* file(s) from *${task.title}* above.`]),
      buttons: [
        { id: `TASK_RESUME:${idx}`, title: 'Continue Task' },
        { id: `TASK_MSGS:${idx}:0`, title: 'Read Messages' },
        { id: 'NAV_MENU', title: 'Main Menu' },
      ],
    };

    return {
      handled: true,
      replyText: `Sent ${mediaToSend.length} task file(s)\n\n${renderInteractiveAsFallbackText(followUp)}`,
      mediaToSend,
      followUpInteractive: followUp,
      routedAgent: mapStringToAgentType(task.agentType),
    };
  }

  // ============================================================================
  // Smart Agency Starters (ALL 4 Document Agencies Offer Saved Doc + AI Redesign + Submission Count!)
  // ============================================================================

  private async selectSpecialistAgent(
    identity: ResolvedWhatsAppIdentity,
    customerId: string,
    agentType: AgentType,
    repository: NexoraRepository,
  ): Promise<ConciergeHandlingResult> {
    const phone = identity.phoneDigits;
    this.pinnedAgentByPhone.set(phone, agentType);
    whatsappAuthService.updateProfileForPhone(phone, { preferredAgent: agentType });

    const [docs, tasks, unitCostCents] = await Promise.all([
      this.ensureDocsCache(identity, customerId, repository, true),
      this.ensureTasksCache(identity, customerId, repository, false),
      repository.getAgentCostPerSubmissionCents(agentType).catch(() => 100),
    ]);

    const savedCv = docs.find((d) => d.docType === 'CV');
    const cleanSavedCvName = savedCv ? formatWhatsAppFileName(savedCv.fileName, savedCv.title) : '';
    const unitUsd = (Math.max(1, unitCostCents) / 100).toFixed(2);
    const agentTasksCount = tasks.filter((t) => t.agentType === agentType).length;

    if (agentType === AgentType.JOB_AGENT) {
      if (savedCv) {
        return interactiveResult(
          {
            kind: 'buttons',
            header: 'AI Job Agent',
            body: waCardSections([
              waBorderedRows([
                ['Saved CV', cleanSavedCvName],
                ['Rate', `*$${unitUsd} / submission*`],
                ...(agentTasksCount > 0 ? [['Past Tasks', `*${agentTasksCount}*`] as [string, string]] : []),
              ]),
              waCallout(
                'Use your saved CV as-is, redesign & upgrade it with AI, or tap More Options to pick a submission count.',
              ),
            ]),
            footer: 'Or attach a new CV / send a voice note',
            buttons: [
              { id: 'DOC_USE_BEST:JOB_AGENT', title: 'Use Saved CV' },
              { id: 'AI_REDESIGN:JOB_AGENT', title: 'Redesign CV (AI)' },
              { id: 'AGENT_OPTS:JOB_AGENT', title: 'More Options' },
            ],
          },
          AgentType.JOB_AGENT,
        );
      }

      return interactiveResult(
        {
          kind: 'buttons',
          header: 'AI Job Agent',
          body: waCardSections([
            waBorderedRows([
              ['Rate', `*$${unitUsd} / submission*`],
              ['Action', 'Attach your CV (PDF, DOCX, or photo) + target role & country'],
            ]),
            waCallout(
              identity.isWebLinked
                ? 'Need a recruiter-ready CV? Tap Build CV (AI) and I will interview you step-by-step.'
                : 'Already uploaded a CV on Web? Tap Login & Sync, or tap Build CV (AI) to create one now.',
            ),
          ]),
          footer: 'Example: "Senior Developer in Cape Town"',
          buttons: identity.isWebLinked
            ? [
                { id: 'JOB_BUILD_CV', title: 'Build CV (AI)' },
                { id: 'SUBMIT_PICK:JOB_AGENT', title: 'Apply / Submit' },
                { id: 'NAV_MENU', title: 'Main Menu' },
              ]
            : [
                { id: 'NAV_LOGIN', title: 'Login & Sync' },
                { id: 'JOB_BUILD_CV', title: 'Build CV (AI)' },
                { id: 'NAV_MENU', title: 'Main Menu' },
              ],
        },
        AgentType.JOB_AGENT,
      );
    }

    if (agentType === AgentType.VISA_AGENT) {
      return interactiveResult(
        {
          kind: 'buttons',
          header: 'Visa & Relocation Agent',
          body: waCardSections([
            `*Visa & Relocation Agent Active*`,
            waBorderedRows([
              ...(savedCv ? [['Saved CV', cleanSavedCvName] as [string, string]] : []),
              ['Rate', `*$${unitUsd} / submission*`],
              ['Deliverables', 'Relocation & Visa Pathway Dossier + International CV'],
            ]),
            waCallout(
              savedCv
                ? 'Use your saved CV, redesign a full Relocation Dossier with AI, or tell me your target country.'
                : 'Share your target country, profession & qualifications (or attach your CV / voice note).',
            ),
          ]),
          footer: 'Example: "Relocate from SA to Germany"',
          buttons: savedCv
            ? [
                { id: 'DOC_USE_BEST:VISA_AGENT', title: 'Use Saved CV' },
                { id: 'AI_REDESIGN:VISA_AGENT', title: 'Redesign Dossier' },
                { id: 'AGENT_OPTS:VISA_AGENT', title: 'More Options' },
              ]
            : [
                { id: 'AI_REDESIGN:VISA_AGENT', title: 'Draft Dossier (AI)' },
                { id: 'SUBMIT_PICK:VISA_AGENT', title: 'Apply / Submit' },
                { id: 'NAV_MENU', title: 'Main Menu' },
              ],
        },
        AgentType.VISA_AGENT,
      );
    }

    if (agentType === AgentType.INVESTOR_AGENT) {
      const myRooms = pitchRoomService.listFounderPitchRooms(identity.userUid);
      const room = myRooms[0];
      const rows: WhatsAppListRow[] = [
        { id: 'NEW_VENTURE', title: '1️⃣ New Startup / Pitch' },
        { id: 'AI_REDESIGN:INVESTOR_AGENT:DECK', title: '2️⃣ Redesign Pitch Deck' },
        { id: 'AI_REDESIGN:INVESTOR_AGENT:PLAN', title: '3️⃣ Redesign Business Plan' },
        { id: 'INV_CHALLENGE', title: '4️⃣ Investor Challenge' },
        { id: 'INV_CONFLICT', title: '5️⃣ Conflict Shield' },
        { id: 'SUBMIT_PICK:INVESTOR_AGENT', title: '6️⃣ Apply / Submit' },
        { id: 'NAV_DOCS:0', title: '7️⃣ My Pitch Documents' },
      ];

      return interactiveResult(
        {
          kind: 'list',
          header: 'Investor & Pitch Studio',
          body: waCardSections([
            room
              ? waBorderedRows([
                  ['Active Project', `${room.companyName} · ${room.targetRaise}`],
                  ['IC Score', room.icEvaluation ? `*${room.icEvaluation.score}/100*` : '*Unscored*'],
                  ['Outreach Rate', `*$${unitUsd} / VC*`],
                ])
              : waBorderedRows([
                  ['Deliverables', '12-Slide Deck · Business Plan · AI Pitch Room'],
                  ['Outreach Rate', `*$${unitUsd} / VC*`],
                ]),
            waCallout(
              room
                ? 'Choose an Investor Studio action below, or attach an updated Business Plan.'
                : 'Select an action below, or share your startup name, stage, raise & traction.',
            ),
          ]),
          footer: `Visual deck editing & NDAs: ${getPublicWebBaseUrl()}/app`,
          buttonLabel: 'Investor Actions',
          sections: [{ title: 'Pitch Studio', rows }],
        },
        AgentType.INVESTOR_AGENT,
      );
    }

    // EDUCATION_AGENT
    return interactiveResult(
      {
        kind: 'buttons',
        header: 'Scholarship Agent',
        body: waCardSections([
          `*Scholarship Agent Active*`,
          waBorderedRows([
            ...(savedCv ? [['Saved Doc', cleanSavedCvName] as [string, string]] : []),
            ['Rate', `*$${unitUsd} / submission*`],
            ['Deliverables', 'Statement of Purpose PDF + Academic CV PDF'],
          ]),
          waCallout(
            savedCv
              ? 'Use your saved document, redesign your SOP & Academic CV with AI, or pick a submission count.'
              : 'Share your study level, field, GPA & target country (or attach your transcript/CV).',
          ),
        ]),
        buttons: savedCv
          ? [
              { id: 'DOC_USE_BEST:EDUCATION_AGENT', title: 'Use Saved Doc' },
              { id: 'AI_REDESIGN:EDUCATION_AGENT', title: 'Redesign SOP & CV' },
              { id: 'AGENT_OPTS:EDUCATION_AGENT', title: 'More Options' },
            ]
          : [
              { id: 'AI_REDESIGN:EDUCATION_AGENT', title: 'Draft SOP & CV' },
              { id: 'SUBMIT_PICK:EDUCATION_AGENT', title: 'Apply / Submit' },
              { id: 'NAV_MENU', title: 'Main Menu' },
            ],
      },
      AgentType.EDUCATION_AGENT,
    );
  }

  // ============================================================================
  // Wallet & Paystack Top-Up
  // ============================================================================

  private async buildWalletView(
    identity: ResolvedWhatsAppIdentity,
    customerId: string,
    repository: NexoraRepository,
  ): Promise<ConciergeHandlingResult> {
    const [wallet, pricing] = await Promise.all([
      repository.getCustomerWallet(customerId, identity.userUid),
      getLivePricingConfig().catch(() => null),
    ]);
    const jobCost = pricing?.jobAgentPerSubmissionUsd ?? 0.25;
    const hourlyRate = pricing?.tavusHourlyRateUsd ?? 15;

    return interactiveResult(
      {
        kind: 'buttons',
        header: 'Unified Nexora AI Wallet',
        body: waCardSections([
          waBorderedRows([
            ['Balance', `*$${wallet.balanceDollars}*`],
            ['Account', identity.isWebLinked ? identity.email || 'Web-Synced' : 'Instant WhatsApp'],
            ['Job Submissions', `*$${jobCost.toFixed(2)} / app*`],
            ['AI Video Agent', `*$${hourlyRate} / hr* (billed per minute)`],
          ]),
        ]),
        footer: 'Credits never expire · synced with Web',
        buttons:
          wallet.balanceCents === 0 && !identity.isWebLinked
            ? [
                { id: 'NAV_CLAIM_FREE', title: 'Sign In & Sync' },
                { id: 'NAV_TOPUP', title: 'Top Up Credits' },
                { id: 'NAV_MENU', title: 'Main Menu' },
              ]
            : [
                { id: 'NAV_TOPUP', title: 'Top Up Credits' },
                { id: 'NAV_LOGIN', title: 'Sync Account' },
                { id: 'NAV_MENU', title: 'Main Menu' },
              ],
      },
      AgentType.RESEARCH_AGENT,
    );
  }

  private buildTopupPackagesList(): ConciergeHandlingResult {
    const packages = paystackService.getPackages();
    const rows: WhatsAppListRow[] = packages.slice(0, 5).map((p, idx) => ({
      id: `TOPUP_PICK:${idx}`,
      title: shortLabel(`${p.name} ($${p.creditDollars})`, 24),
    }));
    rows.push({ id: 'NAV_MENU', title: 'Main Menu' });

    return interactiveResult(
      {
        kind: 'list',
        header: 'Top Up Credits (Paystack)',
        body: waCardSections([
          waCallout('Choose a Paystack credit bundle below to receive your secure 1-tap checkout button.'),
        ]),
        footer: 'Credits sync instantly across Web & WhatsApp',
        buttonLabel: 'Select Bundle',
        sections: [{ title: 'Paystack Bundles', rows }],
      },
      AgentType.RESEARCH_AGENT,
    );
  }

  private async startPaystackCheckout(
    identity: ResolvedWhatsAppIdentity,
    customerId: string,
    pkgIdx: number,
  ): Promise<ConciergeHandlingResult> {
    const packages = paystackService.getPackages();
    const chosen = packages[pkgIdx];
    if (!chosen) return this.buildTopupPackagesList();

    const checkoutEmail = identity.email || `wa_${identity.phoneDigits}@nexora.ai`;
    if (!paystackService.isConfigured()) {
      return interactiveResult(
        {
          kind: 'cta_url',
          header: 'Top Up on Web',
          body: waCardSections([
            waCallout('Paystack WhatsApp checkout is being finalized. Tap below to top up instantly in the Web App.'),
          ]),
          displayText: 'Open Billing',
          url: `${getPublicWebBaseUrl()}/app`,
        },
        AgentType.RESEARCH_AGENT,
      );
    }

    try {
      const init = await paystackService.initializeTransaction({
        customerId,
        email: checkoutEmail,
        packageId: chosen.id,
        callbackUrl: `${getPublicWebBaseUrl()}/app?waTopupRef=1`,
      });
      return interactiveResult(
        {
          kind: 'cta_url',
          header: `${chosen.name} ($${chosen.creditDollars})`,
          body: waCardSections([
            waBorderedRows([
              ['Bundle', `${chosen.name} · *$${chosen.creditDollars}*`],
              ['Reference', `*${init.reference}*`],
            ]),
            `_After paying, credits sync automatically — or reply *VERIFY PAY ${init.reference}*._`,
          ]),
          displayText: 'Pay with Paystack',
          url: init.authorizationUrl,
        },
        AgentType.RESEARCH_AGENT,
      );
    } catch (err: any) {
      return interactiveResult(
        {
          kind: 'buttons',
          header: 'Checkout Issue',
          body: waCardSections([waCallout(err?.message || 'Could not initialize Paystack checkout.')]),
          buttons: [
            { id: 'NAV_TOPUP', title: 'Try Again' },
            { id: 'NAV_MENU', title: 'Main Menu' },
          ],
        },
        AgentType.RESEARCH_AGENT,
      );
    }
  }

  private async verifyPaystackPayment(
    identity: ResolvedWhatsAppIdentity,
    customerId: string,
    ref: string,
    repository: NexoraRepository,
  ): Promise<ConciergeHandlingResult> {
    try {
      const verified = await paystackService.verifyTransaction(ref);
      if (!verified.paid) {
        return interactiveResult(
          {
            kind: 'buttons',
            header: 'Payment Pending',
            body: waCardSections([
              waBorderedRows([
                ['Reference', `*${ref}*`],
                ['Status', `*${verified.status}*`],
              ]),
              `_Complete checkout and reply *VERIFY PAY ${ref}* again._`,
            ]),
            buttons: [
              { id: 'NAV_WALLET', title: 'Check Wallet' },
              { id: 'NAV_MENU', title: 'Main Menu' },
            ],
          },
          AgentType.RESEARCH_AGENT,
        );
      }
      const wallet = await repository.addWalletCredits(
        customerId,
        verified.creditCents || 500,
        ref,
        identity.userUid,
      );
      return interactiveResult(
        {
          kind: 'buttons',
          header: 'Payment Confirmed',
          body: waCardSections([
            waBorderedRows([
              ['Credited', `*$${((verified.creditCents || 500) / 100).toFixed(2)}*`],
              ['New Balance', `*$${wallet.balanceDollars}*`],
            ]),
          ]),
          buttons: [
            { id: 'NAV_MENU', title: 'Main Menu' },
            { id: 'NAV_TASKS:0', title: 'My Tasks' },
          ],
        },
        AgentType.RESEARCH_AGENT,
      );
    } catch (err: any) {
      return interactiveResult(
        {
          kind: 'buttons',
          header: 'Verification Error',
          body: waCardSections([waCallout(err?.message || 'Invalid payment reference.')]),
          buttons: [
            { id: 'NAV_WALLET', title: 'My Wallet' },
            { id: 'NAV_MENU', title: 'Main Menu' },
          ],
        },
        AgentType.RESEARCH_AGENT,
      );
    }
  }

  // ============================================================================
  // Morning Autopilot (Native Dropdown Toggles)
  // ============================================================================

  private async handleAutopilotCommand(
    identity: ResolvedWhatsAppIdentity,
    arg: string,
  ): Promise<ConciergeHandlingResult> {
    let current = await autopilotService.getAutopilotConfig(identity.userUid);
    let statusBanner = '';

    if (arg === 'on' || arg === 'off') {
      current = await autopilotService.updateAutopilotConfig(identity.userUid, {
        enabled: arg === 'on',
        status: arg === 'on' ? 'ACTIVE' : 'PAUSED',
      });
      statusBanner = `Morning Autopilot updated to *${current.enabled ? 'ACTIVE' : 'PAUSED'}*.`;
    } else if (arg) {
      const mapArg: Record<string, AutopilotAgentType> = {
        job: 'JOB_AGENT',
        jobs: 'JOB_AGENT',
        visa: 'VISA_AGENT',
        visas: 'VISA_AGENT',
        relocation: 'VISA_AGENT',
        investor: 'INVESTOR_AGENT',
        investors: 'INVESTOR_AGENT',
        scholarship: 'EDUCATION_AGENT',
        scholarships: 'EDUCATION_AGENT',
        education: 'EDUCATION_AGENT',
      };
      const targetAg = mapArg[arg];
      if (targetAg) {
        const set = new Set<AutopilotAgentType>(current.agentTypes);
        if (set.has(targetAg)) set.delete(targetAg);
        else set.add(targetAg);
        const nextList = Array.from(set);
        current = await autopilotService.updateAutopilotConfig(identity.userUid, {
          enabled: nextList.length > 0,
          status: nextList.length > 0 ? 'ACTIVE' : 'PAUSED',
          agentTypes: nextList,
        });
        statusBanner = `Updated active agents: *${current.agentTypes.join(', ') || 'None'}*.`;
      }
    }

    const isOn = (ag: AutopilotAgentType) =>
      current.enabled && current.agentTypes.includes(ag) ? 'ON' : 'OFF';

    return interactiveResult(
      {
        kind: 'list',
        header: 'Morning Autopilot',
        body: waCardSections([
          statusBanner,
          waBorderedRows([
            ['Status', `*${current.enabled ? 'ACTIVE' : 'PAUSED'}*`],
            ['Daily Limit', `*${current.dailyLimit} targets*`],
            ['Active Agents', current.agentTypes.join(', ') || 'None'],
          ]),
          `_Tap Toggle Settings below to enable or pause any agency._`,
        ]),
        buttonLabel: 'Toggle Settings',
        sections: [
          {
            title: 'Master Switch',
            rows: [
              {
                id: 'AP_TOGGLE_ALL',
                title: current.enabled ? 'Pause Autopilot' : 'Enable Autopilot',
              },
            ],
          },
          {
            title: 'Agencies',
            rows: [
              { id: 'AP_JOB', title: `Jobs · ${isOn('JOB_AGENT')}` },
              { id: 'AP_VISA', title: `Visas · ${isOn('VISA_AGENT')}` },
              { id: 'AP_INVESTOR', title: `Investors · ${isOn('INVESTOR_AGENT')}` },
              { id: 'AP_EDU', title: `Scholarships · ${isOn('EDUCATION_AGENT')}` },
              { id: 'NAV_MENU', title: 'Main Menu' },
            ],
          },
        ],
      },
      AgentType.RESEARCH_AGENT,
    );
  }

  // ============================================================================
  // Investor Challenge & Conflict Shield
  // ============================================================================

  private async startOrRunInvestorStudioAction(
    identity: ResolvedWhatsAppIdentity,
    text: string,
  ): Promise<ConciergeHandlingResult> {
    const phone = identity.phoneDigits;
    const myRooms = pitchRoomService.listFounderPitchRooms(identity.userUid);
    const room = myRooms[0];
    if (!room) {
      return interactiveResult(
        {
          kind: 'buttons',
          header: 'Investor Challenge',
          body: waCardSections([
            waCallout('No Investor Pitch Room found in your account yet.'),
            `_Launch Investor Studio to generate your Pitch Deck & Pitch Room, or sync an existing Web account._`,
          ]),
          buttons: [
            { id: 'NAV_AGENT_INVESTOR', title: 'Investor Studio' },
            { id: 'NAV_LOGIN', title: 'Login & Sync' },
            { id: 'NAV_MENU', title: 'Main Menu' },
          ],
        },
        AgentType.INVESTOR_AGENT,
      );
    }

    if (/^conflict\s+shield$/i.test(text)) {
      return this.runConflictShieldForWhatsApp(room);
    }

    let session = this.getSession(phone);
    if (!session || session.kind !== 'INVESTOR_CHALLENGE') {
      session = {
        kind: 'INVESTOR_CHALLENGE',
        pitchRoomId: room.id,
        companyName: room.companyName,
        partnerIdx: 0,
        history: [],
        updatedAtMs: Date.now(),
      };
      this.activeSessions.set(phone, session);
    }

    if (/^(?:score|harden|update\s+docs?)$/i.test(text)) {
      return this.handleInvestorChallengeTurn(session, identity, text);
    }

    const turn = await pitchRoomService.runIcGrillTurn({
      pitchRoomId: room.id,
      partnerIndex: 0,
      history: [],
    });
    if (!turn) {
      this.activeSessions.delete(phone);
      return interactiveResult(
        {
          kind: 'buttons',
          header: 'Investor Challenge',
          body: waCardSections([waCallout('Could not start Investor Challenge right now.')]),
          buttons: [{ id: 'NAV_MENU', title: 'Main Menu' }],
        },
        AgentType.INVESTOR_AGENT,
      );
    }

    session.history.push({
      role: 'partner',
      partnerName: turn.partner.name,
      partnerRole: turn.partner.role,
      content: turn.question,
      weaknessFlag: turn.weaknessFlag,
    });
    session.partnerIdx = turn.nextPartnerIndex;
    session.updatedAtMs = Date.now();

    return interactiveResult(
      {
        kind: 'buttons',
        header: `Investor Challenge — ${shortLabel(room.companyName, 36)}`,
        body: waCardSections([
          `*Investor Challenge Started — ${room.companyName}*`,
          `*${turn.partner.name}*  ·  _${turn.partner.role}_\n${turn.question}`,
          turn.weaknessFlag ? waCallout(`Deck Gap: ${turn.weaknessFlag}`) : '',
        ]),
        footer: 'Reply by text or voice note to defend',
        buttons: [
          { id: 'INV_SCORE', title: 'Get IC Score' },
          { id: 'INV_HARDEN', title: 'Auto-Harden' },
          { id: 'INV_EXIT', title: 'Exit Challenge' },
        ],
      },
      AgentType.INVESTOR_AGENT,
    );
  }

  private async handleInvestorChallengeTurn(
    session: ActiveInvestorChallengeSession,
    identity: ResolvedWhatsAppIdentity,
    text: string,
  ): Promise<ConciergeHandlingResult> {
    const phone = identity.phoneDigits;
    session.updatedAtMs = Date.now();

    if (/^score$/i.test(text)) {
      const ev = await pitchRoomService.evaluatePitchRoomWithIc(
        session.pitchRoomId,
        session.history.map((h) => ({
          role: h.role,
          partnerName: h.partnerName,
          content: h.content,
        })),
      );
      if (!ev) {
        return { handled: true, replyText: 'Could not compute score right now.', routedAgent: AgentType.INVESTOR_AGENT };
      }
      const bd = ev.breakdown;
      return interactiveResult(
        {
          kind: 'buttons',
          header: `IC Audit — ${shortLabel(session.companyName, 44)}`,
          body: waCardSections([
            waBorderedRows([
              ['Fundability Score', `*${ev.score}/100* · ${ev.verdict}`],
              ['Breakdown', `Market ${bd.market} · Moat ${bd.moat} · Econ ${bd.unitEconomics} · Traction ${bd.traction} · GTM ${bd.gtm}`],
            ]),
            (ev.dealKillers || []).length > 0
              ? `*Priority Fixes*\n` + (ev.dealKillers || []).slice(0, 4).map((dk) => `▸ ${dk}`).join('\n')
              : '',
          ]),
          footer: 'Tap Auto-Harden or Update PDFs',
          buttons: [
            { id: 'INV_HARDEN', title: 'Auto-Harden' },
            { id: 'INV_UPDATE_DOCS', title: 'Update PDFs' },
            { id: 'INV_EXIT', title: 'Exit Challenge' },
          ],
        },
        AgentType.INVESTOR_AGENT,
      );
    }

    if (/^harden$/i.test(text)) {
      const defenses = session.history
        .filter((h) => h.role === 'founder')
        .map((h) => h.content)
        .join('\n');
      const res = await pitchRoomService.autoHardenPitchRoom(session.pitchRoomId, defenses || undefined);
      if (!res) {
        return { handled: true, replyText: 'Could not harden Pitch Room right now.', routedAgent: AgentType.INVESTOR_AGENT };
      }
      return interactiveResult(
        {
          kind: 'buttons',
          header: 'Pitch Room Hardened',
          body: waCardSections([
            `*Pitch Room Hardened — ${session.companyName}*`,
            waBorderedRows([
              ['Updated Score', `*${res.newScore}/100*`],
              ['Upgrades', 'Added IC Diligence Slide & upgraded AI Twin'],
              ['Pitch Room', `${getPublicWebBaseUrl()}/pitch-room/${res.room.slug}`],
            ]),
          ]),
          buttons: [
            { id: 'INV_UPDATE_DOCS', title: 'Update PDFs' },
            { id: 'SUBMIT_PICK:INVESTOR_AGENT', title: 'Apply / Submit' },
            { id: 'INV_EXIT', title: 'Main Menu' },
          ],
        },
        AgentType.INVESTOR_AGENT,
      );
    }

    if (/^update\s+docs?$/i.test(text)) {
      const room = platformStore.getState().pitchRooms.find((r) => r.id === session.pitchRoomId);
      const qaLines: string[] = [];
      for (let i = 0; i < session.history.length; i++) {
        const item = session.history[i];
        if (item.role === 'founder') {
          const prev = i > 0 && session.history[i - 1].role === 'partner' ? session.history[i - 1] : null;
          if (prev) {
            qaLines.push(
              `- Investor Question (${prev.partnerName || 'Partner'}): ${prev.content}` +
                (prev.weaknessFlag ? `\n  Flagged Gap: ${prev.weaknessFlag}` : '') +
                `\n  Verified Founder Defense: ${item.content}`,
            );
          } else {
            qaLines.push(`- Verified Founder Clarification: ${item.content}`);
          }
        }
      }
      const gaps = Array.from(
        new Set([
          ...session.history.filter((h) => h.weaknessFlag).map((h) => h.weaknessFlag as string),
          ...(room?.icEvaluation?.dealKillers || []),
        ]),
      ).slice(0, 8);

      const prompt = [
        `[UPDATE_INVESTOR_DOCUMENTS]`,
        `Please update and regenerate my Pitch Deck PDF, Business Plan PDF, and Interactive Pitch Room for **${room?.companyName || session.companyName}** (Industry: ${room?.industry || 'Technology & AI'}, Funding Stage: ${room?.fundingStage || 'Seed'}, Target Raise: ${room?.targetRaise || '$250,000'}, Target Region: ${room?.location || 'Global'}) using my verified Investor Challenge defenses below.`,
        qaLines.length > 0 ? `## Verified Founder Defenses\n${qaLines.join('\n')}` : '',
        gaps.length > 0 ? `## Deck Gaps to Patch\n${gaps.map((g) => `- ${g}`).join('\n')}` : '',
      ]
        .filter(Boolean)
        .join('\n\n');

      this.activeSessions.delete(phone);
      this.pinnedAgentByPhone.set(phone, AgentType.INVESTOR_AGENT);
      return {
        handled: false,
        forwardToAgent: {
          prompt,
          preferredAgent: AgentType.INVESTOR_AGENT,
        },
      };
    }

    session.history.push({ role: 'founder', content: text });
    const turn = await pitchRoomService.runIcGrillTurn({
      pitchRoomId: session.pitchRoomId,
      founderResponse: text,
      partnerIndex: session.partnerIdx,
      history: session.history.map((h) => ({
        role: h.role,
        partnerName: h.partnerName,
        content: h.content,
      })),
    });

    if (!turn) {
      return interactiveResult(
        {
          kind: 'buttons',
          header: 'Partner Panel Paused',
          body: waCardSections([`Choose your next step below.`]),
          buttons: [
            { id: 'INV_SCORE', title: 'Get IC Score' },
            { id: 'INV_UPDATE_DOCS', title: 'Update PDFs' },
            { id: 'INV_EXIT', title: 'Exit Challenge' },
          ],
        },
        AgentType.INVESTOR_AGENT,
      );
    }

    session.history.push({
      role: 'partner',
      partnerName: turn.partner.name,
      partnerRole: turn.partner.role,
      content: turn.question,
      weaknessFlag: turn.weaknessFlag,
    });
    session.partnerIdx = turn.nextPartnerIndex;

    const defensesCount = session.history.filter((h) => h.role === 'founder').length;
    return interactiveResult(
      {
        kind: 'buttons',
        header: shortLabel(`${turn.partner.name} · ${turn.partner.role}`, 58),
        body: waCardSections([
          turn.question,
          turn.weaknessFlag ? waCallout(`Deck Gap: ${turn.weaknessFlag}`) : '',
        ]),
        footer: `${defensesCount} defense(s) logged · Reply to defend`,
        buttons: [
          { id: 'INV_SCORE', title: 'Get IC Score' },
          { id: 'INV_HARDEN', title: 'Auto-Harden' },
          { id: 'INV_UPDATE_DOCS', title: 'Update PDFs' },
        ],
      },
      AgentType.INVESTOR_AGENT,
    );
  }

  private async runConflictShieldForWhatsApp(room: {
    companyName: string;
    industry: string;
    fundingStage: string;
    targetRaise: string;
    location: string;
    tagline: string;
  }): Promise<ConciergeHandlingResult> {
    const vcs = await investorDiscoveryService.discoverInvestors({
      industry: room.industry,
      fundingStage: room.fundingStage,
      targetCountry: room.location,
      companyName: room.companyName,
      targetRaise: room.targetRaise,
      startupSummary: room.tagline,
      limit: 6,
    });
    const evalMap = await evaluateInvestorConflictsAndPolymorph({
      startup: {
        companyName: room.companyName,
        industry: room.industry,
        fundingStage: room.fundingStage,
        targetRaise: room.targetRaise,
        summary: room.tagline,
      },
      targets: vcs.map((v) => ({
        name: v.name,
        category: v.category,
        portalUrl: v.portalUrl,
        contactEmail: v.contactEmail,
        focusSummary: v.focusSummary,
        checkSizeOrBenefit: v.checkSizeOrBenefit,
      })),
      enableLiveScrape: false,
    });

    const rows: Array<[string, string]> = vcs.map((v) => {
      const ev = evalMap.get(v.name);
      const status = ev?.conflictStatus || 'CLEAR';
      return [v.name, `*${status}* · ${shortLabel(ev?.conflictReason || 'Clear to pitch', 48)}`];
    });

    return interactiveResult(
      {
        kind: 'buttons',
        header: `Conflict Shield — ${shortLabel(room.companyName, 36)}`,
        body: waCardSections([
          waBorderedRows(rows),
          `_HIGH-conflict investors are automatically skipped during submission._`,
        ]).slice(0, 960),
        buttons: [
          { id: 'SUBMIT_PICK:INVESTOR_AGENT', title: 'Apply / Submit' },
          { id: 'INV_CHALLENGE', title: 'Investor Challenge' },
          { id: 'NAV_MENU', title: 'Main Menu' },
        ],
      },
      AgentType.INVESTOR_AGENT,
    );
  }

  // ============================================================================
  // Agent #5 (`MEETING_AGENT`) — Clean Bordered Wizard + Dropdowns
  // ============================================================================

  private async startMeetingAgentWizard(
    identity: ResolvedWhatsAppIdentity,
    customerId: string,
    initialText: string,
    repository: NexoraRepository,
  ): Promise<ConciergeHandlingResult> {
    const [facesData, wallet, pricing] = await Promise.all([
      hireAgentService.listFaces(identity.userUid),
      repository.getCustomerWallet(customerId, identity.userUid),
      getLivePricingConfig().catch(() => null),
    ]);

    const combinedFaces = [
      ...(facesData.customAvatars || [])
        .filter((a: any) => a.faceId && a.status !== 'failed')
        .map((a: any) => ({
          faceId: String(a.faceId),
          faceName: `${a.faceName || 'My Avatar'} (Custom)`,
          defaultVoiceId: a.defaultVoiceId || null,
          isCustom: true,
          thumbnailImageUrl: String(a.thumbnailImageUrl || ''),
          thumbnailVideoUrl: String(a.thumbnailVideoUrl || ''),
        })),
      ...(facesData.stockFaces || []).slice(0, 7).map((f: any) => ({
        faceId: String(f.faceId),
        faceName: String(f.faceName || 'AI Twin'),
        defaultVoiceId: f.defaultVoiceId || null,
        isCustom: false,
        thumbnailImageUrl: String(f.thumbnailImageUrl || ''),
        thumbnailVideoUrl: String(f.thumbnailVideoUrl || ''),
      })),
    ].slice(0, 6);

    const urlMatch = initialText.match(/https?:\/\/[^\s]+/i);

    const session: ActiveMeetingWizardSession = {
      kind: 'MEETING_WIZARD',
      step: 'PICK_FACE',
      faces: combinedFaces,
      meetingUrl: urlMatch?.[0],
      updatedAtMs: Date.now(),
    };
    this.activeSessions.set(identity.phoneDigits, session);
    this.pinnedAgentByPhone.set(identity.phoneDigits, AgentType.MEETING_AGENT);

    const hourlyRate = pricing?.tavusHourlyRateUsd ?? 15;
    const faceRows: WhatsAppListRow[] = combinedFaces.map((f, idx) => ({
      id: `MEET_FACE:${idx}`,
      title: shortLabel(f.faceName, 24),
      description: f.thumbnailVideoUrl
        ? '🎥 Video sample available · Tap to select'
        : '🤖 AI Meeting Twin · Tap to select',
    }));

    const sampleLinks = combinedFaces
      .filter((f) => Boolean(f.thumbnailVideoUrl))
      .slice(0, 3)
      .map((f) => `🎥 *${f.faceName} Sample:* ${f.thumbnailVideoUrl}`)
      .join('\n');

    return interactiveResult(
      {
        kind: 'list',
        header: '🎥 AI Video Meeting Agent',
        body: waCardSections([
          waBorderedRows([
            ['💰 Rate', `*$${hourlyRate}/hr* (billed per minute)`],
            ['💳 Wallet', `*$${wallet.balanceDollars}*`],
            ['✅ Step 1 of 4', 'Choose your AI Twin below'],
          ]),
          sampleLinks ? `*AI Twin Video Samples:*\n${sampleLinks}` : undefined,
          `To train a custom avatar/voice clone, open ${getPublicWebBaseUrl()}/app.`,
        ]),
        footer: 'Unused minutes refund automatically',
        buttonLabel: 'Choose AI Face',
        sections: [
          { title: 'Available AI Faces', rows: faceRows },
          {
            title: 'Manage Meetings',
            rows: [
              {
                id: 'MEET_PREVIEW_TWINS',
                title: '🎥 Preview AI Twins',
                description: 'Watch sample videos of our AI Twins right here',
              },
              { id: 'MEET_LIST', title: 'My AI Meetings' },
              { id: 'MEET_CANCEL', title: 'Cancel' },
            ],
          },
        ],
      },
      AgentType.MEETING_AGENT,
    );
  }

  private async handleMeetingWizardTurn(
    session: ActiveMeetingWizardSession,
    identity: ResolvedWhatsAppIdentity,
    customerId: string,
    text: string,
    repository: NexoraRepository,
  ): Promise<ConciergeHandlingResult> {
    const phone = identity.phoneDigits;
    session.updatedAtMs = Date.now();

    if (session.step === 'PICK_FACE') {
      const idx = Number(text.replace(/\D/g, '')) - 1;
      const chosen =
        !Number.isNaN(idx) && idx >= 0 && idx < session.faces.length
          ? session.faces[idx]
          : session.faces.find((f) => f.faceName.toLowerCase().includes(text.toLowerCase()));
      if (!chosen) {
        return interactiveResult(
          {
            kind: 'buttons',
            header: 'Step 1 of 4',
            body: waCardSections([`Select an AI face from the dropdown (1–${session.faces.length}) or cancel.`]),
            buttons: [
              { id: 'NAV_AGENT_MEETING', title: 'Show Faces Again' },
              { id: 'MEET_CANCEL', title: 'Cancel' },
            ],
          },
          AgentType.MEETING_AGENT,
        );
      }
      session.selectedFaceId = chosen.faceId;
      session.selectedFaceName = chosen.faceName;
      session.selectedVoiceId = chosen.defaultVoiceId || undefined;

      if (session.meetingUrl) {
        session.step = 'INSTRUCTIONS';
        return interactiveResult(
          {
            kind: 'buttons',
            header: 'Step 3 of 4 — Brief Agent',
            body: waCardSections([
              waBorderedRows([
                ['🤖 Selected Twin', chosen.faceName],
                ['🔗 Meeting Link', session.meetingUrl],
                ...(chosen.thumbnailVideoUrl
                  ? [['🎥 Video Sample', chosen.thumbnailVideoUrl] as [string, string]]
                  : []),
              ]),
              waCallout(`Send a text or voice note with the agenda & goals for ${chosen.faceName}.`),
            ]),
            buttons: [{ id: 'MEET_CANCEL', title: 'Cancel' }],
          },
          AgentType.MEETING_AGENT,
        );
      }

      session.step = 'MEETING_URL';
      return interactiveResult(
        {
          kind: 'buttons',
          header: 'Step 2 of 4 — Meeting Link',
          body: waCardSections([
            waBorderedRows([['Selected Face', chosen.faceName]]),
            waCallout('Paste your Google Meet, Zoom, or Teams link — or tap Instant Nexora Room below.'),
          ]),
          buttons: [
            { id: 'MEET_NEW_ROOM', title: 'Instant Nexora Room' },
            { id: 'MEET_CANCEL', title: 'Cancel' },
          ],
        },
        AgentType.MEETING_AGENT,
      );
    }

    if (session.step === 'MEETING_URL') {
      if (/^(?:new\s*room|nexora\s*room|instant|create\s*room)$/i.test(text)) {
        session.meetingUrl = '';
      } else {
        const urlMatch = text.match(/https?:\/\/[^\s]+/i);
        if (!urlMatch) {
          return interactiveResult(
            {
              kind: 'buttons',
              header: 'Step 2 of 4 — Meeting Link',
              body: waCardSections([waCallout('Paste a valid https:// meeting URL or tap Instant Nexora Room.')]),
              buttons: [
                { id: 'MEET_NEW_ROOM', title: 'Instant Nexora Room' },
                { id: 'MEET_CANCEL', title: 'Cancel' },
              ],
            },
            AgentType.MEETING_AGENT,
          );
        }
        session.meetingUrl = urlMatch[0];
      }

      session.step = 'INSTRUCTIONS';
      return interactiveResult(
        {
          kind: 'buttons',
          header: 'Step 3 of 4 — Brief Agent',
          body: waCardSections([
            waBorderedRows([
              ['Face', session.selectedFaceName || 'AI Twin'],
              ['Venue', session.meetingUrl || 'Instant Nexora Video Room'],
            ]),
            waCallout(`Tell ${session.selectedFaceName} what this meeting is about and what to accomplish (text or voice note).`),
          ]),
          buttons: [{ id: 'MEET_CANCEL', title: 'Cancel' }],
        },
        AgentType.MEETING_AGENT,
      );
    }

    if (session.step === 'INSTRUCTIONS') {
      if (text.length < 5) {
        return {
          handled: true,
          replyText: `Please share a brief sentence describing what ${session.selectedFaceName} should cover.`,
          routedAgent: AgentType.MEETING_AGENT,
        };
      }
      session.instructions = text;
      session.title = text.slice(0, 65);
      session.step = 'DURATION';
      const pricing = await getLivePricingConfig().catch(() => null);
      const perMinUsd = ((pricing?.tavusHourlyRateUsd ?? 15) / 60).toFixed(2);

      return interactiveResult(
        {
          kind: 'buttons',
          header: 'Step 4 of 4 — Max Duration',
          body: waCardSections([
            waBorderedRows([
              ['Agenda', shortLabel(text, 80)],
              ['Rate', `*~$${perMinUsd}/min* (unused minutes auto-refund)`],
            ]),
            `_Pick a max call duration below or reply with any number of minutes (5–240)._`,
          ]),
          buttons: [
            { id: 'MEET_DUR:15', title: '15 Minutes' },
            { id: 'MEET_DUR:30', title: '30 Minutes' },
            { id: 'MEET_DUR:60', title: '60 Minutes' },
          ],
        },
        AgentType.MEETING_AGENT,
      );
    }

    if (session.step === 'DURATION') {
      const mins = Number(text.replace(/\D/g, ''));
      if (!mins || mins < 5 || mins > 240) {
        return interactiveResult(
          {
            kind: 'buttons',
            header: 'Step 4 of 4 — Max Duration',
            body: waCardSections([`Pick a duration below or reply with 5–240 minutes.`]),
            buttons: [
              { id: 'MEET_DUR:15', title: '15 Minutes' },
              { id: 'MEET_DUR:30', title: '30 Minutes' },
              { id: 'MEET_DUR:60', title: '60 Minutes' },
            ],
          },
          AgentType.MEETING_AGENT,
        );
      }
      session.durationMinutes = mins;
      session.step = 'CONFIRM';
      const pricing = await getLivePricingConfig().catch(() => null);
      const hourlyCents = Math.round((pricing?.tavusHourlyRateUsd ?? 15) * 100);
      const estCents = Math.max(50, Math.round((hourlyCents * mins) / 60));
      const wallet = await repository.getCustomerWallet(customerId, identity.userUid);

      return interactiveResult(
        {
          kind: 'buttons',
          header: 'Confirm AI Video Agent Dispatch',
          body: waCardSections([
            waBorderedRows([
              ['Agent', session.selectedFaceName || 'AI Twin'],
              ['Venue', session.meetingUrl || 'Instant Nexora Video Room'],
              ['Max Duration', `*${mins} min* · Est. *$${(estCents / 100).toFixed(2)}*`],
              ['Wallet', `*$${wallet.balanceDollars}*`],
              ['Agenda', shortLabel(session.instructions || '', 120)],
            ]),
          ]),
          buttons: [
            { id: 'MEET_DISPATCH', title: 'Dispatch Live Now' },
            { id: 'MEET_CANCEL', title: 'Cancel' },
          ],
        },
        AgentType.MEETING_AGENT,
      );
    }

    if (session.step === 'CONFIRM') {
      if (!/^(?:dispatch|yes|confirm|go|launch|start)$/i.test(text)) {
        return interactiveResult(
          {
            kind: 'buttons',
            header: 'Confirm Dispatch',
            body: waCardSections([`Ready to dispatch *${session.selectedFaceName}* live?`]),
            buttons: [
              { id: 'MEET_DISPATCH', title: 'Dispatch Live Now' },
              { id: 'MEET_CANCEL', title: 'Cancel' },
            ],
          },
          AgentType.MEETING_AGENT,
        );
      }

      const userEmail = identity.email || `wa_${phone}@nexora.ai`;
      try {
        const wallet = await repository.getCustomerWallet(customerId, identity.userUid);
        const hireWallet = await hireAgentService.syncUnifiedWallet({
          userUid: identity.userUid,
          email: userEmail,
          displayName: identity.displayName || 'Nexora User',
        });
        if (hireWallet.balanceCentsUsd < wallet.balanceCents) {
          hireWallet.balanceCentsUsd = wallet.balanceCents;
        }

        const meeting = await hireAgentService.createMeeting({
          userUid: identity.userUid,
          userEmail,
          agentName: session.selectedFaceName || 'Nexora AI Agent',
          faceId: session.selectedFaceId || 'r8fbdfb197a8',
          faceName: session.selectedFaceName || 'Audrey',
          voiceId: session.selectedVoiceId,
          title: session.title || 'WhatsApp Dispatched AI Meeting',
          meetingUrl: session.meetingUrl || undefined,
          dispatchMode: 'NOW',
          maxDurationMinutes: session.durationMinutes || 15,
          instructions: session.instructions || 'Represent the host professionally.',
          disclosureEnabled: true,
        });

        this.activeSessions.delete(phone);
        const roomLink = meeting.tavusConversationUrl || meeting.meetingUrl || `${getPublicWebBaseUrl()}/app`;
        return interactiveResult(
          {
            kind: 'cta_url',
            header: 'AI Video Agent Dispatched Live',
            body: waCardSections([
              waBorderedRows([
                ['Agent', meeting.agentName],
                ['Meeting ID', `*${meeting.id}*`],
                ['Status', `*${meeting.status}*`],
              ]),
              `_Reply *END MEETING* anytime to wrap up early & auto-refund unused minutes._`,
            ]),
            displayText: 'Open Video Room',
            url: roomLink,
          },
          AgentType.MEETING_AGENT,
        );
      } catch (err: any) {
        this.activeSessions.delete(phone);
        return interactiveResult(
          {
            kind: 'buttons',
            header: 'Could Not Dispatch',
            body: waCardSections([waCallout(err?.message || 'Insufficient credits or service error.')]),
            buttons: [
              { id: 'NAV_TOPUP', title: 'Top Up Credits' },
              { id: 'NAV_MENU', title: 'Main Menu' },
            ],
          },
          AgentType.MEETING_AGENT,
        );
      }
    }

    return { handled: false };
  }

  private async listMeetingsForWhatsApp(identity: ResolvedWhatsAppIdentity): Promise<ConciergeHandlingResult> {
    const dash = await hireAgentService.getDashboard({
      userUid: identity.userUid,
      email: identity.email,
      displayName: identity.displayName,
    });
    const meetings = dash.meetings || [];
    if (meetings.length === 0) {
      return interactiveResult(
        {
          kind: 'buttons',
          header: 'Your AI Video Meetings',
          body: waCardSections([waCallout('You have not dispatched any AI Video Meetings yet.')]),
          buttons: [
            { id: 'NAV_AGENT_MEETING', title: 'Book AI Agent' },
            { id: 'NAV_MENU', title: 'Main Menu' },
          ],
        },
        AgentType.MEETING_AGENT,
      );
    }

    const blocks = meetings.slice(0, 4).map((m: any) => {
      const summary = m.summary ? `\n_${shortLabel(String(m.summary), 100)}_` : '';
      return `*${shortLabel(m.title, 34)}*  ·  *${m.status}*\n${m.agentName} · *${m.id}*${summary}`;
    });

    return interactiveResult(
      {
        kind: 'buttons',
        header: `Your AI Video Meetings (${meetings.length})`,
        body: blocks.join(`\n${WA_RULE}\n`).slice(0, 950),
        buttons: [
          { id: 'NAV_AGENT_MEETING', title: 'Book New Agent' },
          { id: 'MEET_END', title: 'End Active Call' },
          { id: 'NAV_MENU', title: 'Main Menu' },
        ],
      },
      AgentType.MEETING_AGENT,
    );
  }

  private async endMeetingForWhatsApp(
    identity: ResolvedWhatsAppIdentity,
    meetingId?: string,
  ): Promise<ConciergeHandlingResult> {
    const dash = await hireAgentService.getDashboard({ userUid: identity.userUid });
    const target = meetingId
      ? (dash.meetings || []).find((m: any) => m.id === meetingId)
      : (dash.meetings || []).find(
          (m: any) => m.status === 'LIVE' || m.status === 'DISPATCHING' || m.status === 'SCHEDULED',
        );

    if (!target) {
      return interactiveResult(
        {
          kind: 'buttons',
          header: 'No Active Meeting',
          body: waCardSections([waCallout('No active or scheduled AI meeting found to end.')]),
          buttons: [
            { id: 'MEET_LIST', title: 'My Meetings' },
            { id: 'NAV_MENU', title: 'Main Menu' },
          ],
        },
        AgentType.MEETING_AGENT,
      );
    }

    try {
      const updated = await hireAgentService.endOrCancelMeeting(identity.userUid, target.id);
      return interactiveResult(
        {
          kind: 'buttons',
          header: 'Meeting Ended',
          body: waCardSections([
            waBorderedRows([
              ['Meeting', updated.title],
              ['ID', `*${updated.id}*`],
              ['Status', `*${updated.status}* · unused minutes refunded`],
            ]),
          ]),
          buttons: [
            { id: 'NAV_WALLET', title: 'Check Wallet' },
            { id: 'NAV_MENU', title: 'Main Menu' },
          ],
        },
        AgentType.MEETING_AGENT,
      );
    } catch (err: any) {
      return interactiveResult(
        {
          kind: 'buttons',
          header: 'Could Not End Meeting',
          body: waCardSections([waCallout(err?.message || 'Unknown error')]),
          buttons: [{ id: 'NAV_MENU', title: 'Main Menu' }],
        },
        AgentType.MEETING_AGENT,
      );
    }
  }

  private async triggerOutboundVapiCallForUser(
    identity: ResolvedWhatsAppIdentity,
  ): Promise<ConciergeHandlingResult> {
    const digits = String(identity.phoneDigits || '').replace(/\D/g, '');
    if (!/^\d{9,15}$/.test(digits)) {
      return interactiveResult(
        {
          kind: 'buttons',
          header: 'Phone Number Needed',
          body: waCardSections([
            waCallout(
              'We could not detect a valid phone number on this WhatsApp chat. Please dial *+27 (87) 723 9507* directly to speak with our AI Voice Specialist.',
            ),
          ]),
          buttons: [{ id: 'NAV_MENU', title: 'Main Menu' }],
        },
      );
    }

    const e164 = `+${digits}`;
    try {
      const res = await createOutboundVapiCall({
        customerNumber: e164,
        customerName: identity.displayName || undefined,
      });
      return interactiveResult(
        {
          kind: 'buttons',
          header: '📞 Calling You Now',
          body: waCardSections([
            waBorderedRows([
              ['Dialing', e164],
              ['From', '+27 (87) 723 9507'],
              ['Status', res.status || 'Queued'],
            ]),
            waCallout(
              'Your phone will ring in a few seconds. Answer to speak live with Nexora AI — I already have your profile, wallet, and documents ready!',
            ),
          ]),
          buttons: [{ id: 'NAV_MENU', title: 'Main Menu' }],
        },
      );
    } catch (err: any) {
      return interactiveResult(
        {
          kind: 'buttons',
          header: 'Voice Call Unavailable',
          body: waCardSections([
            waCallout(
              `Could not place the automatic callback right now (${err?.message || 'dialer busy'}). You can call *+27 (87) 723 9507* directly anytime.`,
            ),
          ]),
          buttons: [
            { id: 'NAV_CALL_ME_NOW', title: 'Retry Call' },
            { id: 'NAV_MENU', title: 'Main Menu' },
          ],
        },
      );
    }
  }

  private async buildEmailSenderView(
    identity: ResolvedWhatsAppIdentity,
    customerId: string,
  ): Promise<ConciergeHandlingResult> {
    const cfg = await clientEmailSenderService.getPublicConfig({
      userUid: identity.userUid,
      customerId,
    });
    const webUrl = clientEmailSenderService.getConnectPageUrl(identity.userUid);

    if (cfg.connected && cfg.email) {
      return interactiveResult({
        kind: 'buttons',
        header: '📧 My Email Sender',
        body: waCardSections([
          waBorderedRows([
            ['Status', '✅ Connected & Verified'],
            ['Sending From', cfg.email],
            ['Provider', cfg.provider || 'CUSTOM_SMTP'],
          ]),
          waCallout(
            `All your job applications and business outreach emails will send directly from *${cfg.email}*.\n\nManage Gmail/Outlook OAuth anytime on Web: ${webUrl}`,
          ),
        ]),
        buttons: [
          { id: 'NAV_EMAIL_TEST', title: 'Send Test Email' },
          { id: 'NAV_EMAIL_DISCONNECT', title: 'Disconnect Email' },
          { id: 'NAV_MENU', title: 'Main Menu' },
        ],
      });
    }

    return interactiveResult({
      kind: 'buttons',
      header: '📧 Connect Your Email',
      body: waCardSections([
        waBorderedRows([
          ['Current Sender', 'Nexora Default'],
          ['Options', 'Gmail / Outlook OAuth (Web) or Custom SMTP'],
        ]),
        waCallout(
          `Send applications and B2B outreach directly from your own email address!\n\n• For *1-Click Gmail / Outlook OAuth*, open:\n${webUrl}\n\n• Or tap *Setup SMTP Here* to connect your Zoho / cPanel / Gmail App Password right in WhatsApp.`,
        ),
      ]),
      buttons: [
        { id: 'NAV_EMAIL_SMTP', title: 'Setup SMTP Here' },
        { id: 'NAV_MENU', title: 'Main Menu' },
      ],
    });
  }

  private async startWhatsAppSmtpWizard(
    identity: ResolvedWhatsAppIdentity,
  ): Promise<ConciergeHandlingResult> {
    this.activeSessions.set(identity.phoneDigits, {
      kind: 'EMAIL_SMTP_SETUP',
      updatedAtMs: Date.now(),
    });
    return interactiveResult({
      kind: 'buttons',
      header: '📧 SMTP Setup (1 Step)',
      body: waCardSections([
        'Send your 4 SMTP details in one message separated by `|`:',
        [
          '1️⃣ *Host*',
          '2️⃣ *Port*',
          '3️⃣ *Email*',
          '4️⃣ *App Password*',
        ].join('\n'),
        '*Format:*\n`host | port | email | password`',
        [
          '*Examples (tap & edit):*',
          '• *Zoho*\n`smtp.zoho.com | 465 | you@company.com | your_app_pass`',
          '• *Gmail*\n`smtp.gmail.com | 465 | you@gmail.com | 16_char_app_pass`',
          '• *Outlook*\n`smtp.office365.com | 587 | you@outlook.com | your_pass`',
        ].join('\n\n'),
      ]),
      footer: 'Your password is encrypted with AES-256-GCM',
      buttons: [{ id: 'NAV_MENU', title: 'Cancel' }],
    });
  }

  private async handleWhatsAppSmtpInput(
    identity: ResolvedWhatsAppIdentity,
    customerId: string,
    text: string,
  ): Promise<ConciergeHandlingResult> {
    const parts = text
      .split('|')
      .map((p) => p.trim())
      .filter(Boolean);

    if (parts.length < 4) {
      return interactiveResult({
        kind: 'buttons',
        header: 'Invalid SMTP Format',
        body: waCardSections([
          waCallout(
            'Please send all 4 fields separated by `|`:\n`host | port | email | password`\n\nExample:\n`smtp.zoho.com | 465 | info@yourcompany.com | AppPassword123`',
          ),
        ]),
        buttons: [{ id: 'NAV_MENU', title: 'Cancel' }],
      });
    }

    const [smtpHost, portStr, email, ...passParts] = parts;
    const smtpPass = passParts.join('|').trim();
    const smtpPort = Number(portStr) || 465;

    if (!email || !email.includes('@')) {
      return interactiveResult({
        kind: 'buttons',
        header: 'Invalid Email',
        body: waCardSections([waCallout('The 3rd field must be a valid email address.')]),
        buttons: [{ id: 'NAV_MENU', title: 'Cancel' }],
      });
    }

    try {
      await clientEmailSenderService.saveCustomSmtp({
        userUid: identity.userUid,
        customerId,
        email,
        displayName: identity.displayName || undefined,
        smtpHost: smtpHost!,
        smtpPort,
        smtpSecure: smtpPort === 465,
        smtpUser: email,
        smtpPass,
      });
      this.activeSessions.delete(identity.phoneDigits);
      return this.buildEmailSenderView(identity, customerId);
    } catch (err: any) {
      return interactiveResult({
        kind: 'buttons',
        header: 'SMTP Verification Failed',
        body: waCardSections([
          waCallout(
            `Could not verify SMTP login (${err?.message || 'connection rejected'}).\n\nDouble-check host, port, and App Password and try again, or tap Cancel.`,
          ),
        ]),
        buttons: [{ id: 'NAV_MENU', title: 'Cancel' }],
      });
    }
  }

  private async sendWhatsAppEmailSenderTest(
    identity: ResolvedWhatsAppIdentity,
    customerId: string,
  ): Promise<ConciergeHandlingResult> {
    const cfg = await clientEmailSenderService.getPublicConfig({
      userUid: identity.userUid,
      customerId,
    });
    if (!cfg.connected || !cfg.email) {
      return this.buildEmailSenderView(identity, customerId);
    }
    try {
      await sendMail({
        to: cfg.email,
        subject: 'Nexora AI — Test Email From Your Connected Inbox',
        html: `<p>Hi${cfg.displayName ? ` ${cfg.displayName}` : ''},</p><p>Your Nexora AI email sender (<strong>${cfg.email}</strong>) is working!</p>`,
        senderUserUid: identity.userUid,
        senderCustomerId: customerId,
        fromName: cfg.displayName,
      });
      return interactiveResult({
        kind: 'buttons',
        header: '✅ Test Email Sent',
        body: waCardSections([
          waCallout(`Sent a test email from *${cfg.email}* to *${cfg.email}*. Check your inbox & Sent folder!`),
        ]),
        buttons: [
          { id: 'NAV_EMAIL_SENDER', title: 'Email Settings' },
          { id: 'NAV_MENU', title: 'Main Menu' },
        ],
      });
    } catch (err: any) {
      return interactiveResult({
        kind: 'buttons',
        header: 'Test Email Failed',
        body: waCardSections([waCallout(err?.message || 'Could not send test email.')]),
        buttons: [
          { id: 'NAV_EMAIL_SENDER', title: 'Email Settings' },
          { id: 'NAV_MENU', title: 'Main Menu' },
        ],
      });
    }
  }

  private async disconnectWhatsAppEmailSender(
    identity: ResolvedWhatsAppIdentity,
    customerId: string,
  ): Promise<ConciergeHandlingResult> {
    await clientEmailSenderService.disconnect({
      userUid: identity.userUid,
      customerId,
    });
    return this.buildEmailSenderView(identity, customerId);
  }

  private async startClaimStarterCreditsFlow(
    identity: ResolvedWhatsAppIdentity,
    customerId: string,
    repository: NexoraRepository,
  ): Promise<ConciergeHandlingResult> {
    if (!identity.isWebLinked) return this.buildLoginFlow(identity, true);

    const wallet = await repository.getCustomerWallet(customerId, identity.userUid);
    return interactiveResult(
      {
        kind: 'buttons',
        header: 'Wallet Ready',
        body: waCardSections([
          waBorderedRows([
            ['Account', identity.email || identity.displayName || 'Linked'],
            ['Balance', `*$${wallet.balanceDollars}*`],
          ]),
          'Your WhatsApp is synced to your Nexora account. Starter credits are added automatically to new accounts. Tap *AI Job Agent* or *Main Menu* to continue.',
        ]),
        buttons: [
          { id: 'NAV_AGENT_JOB', title: '1️⃣ AI Job Agent' },
          { id: 'NAV_MENU', title: 'Main Menu' },
        ],
      },
      AgentType.JOB_AGENT,
    );
  }

}

export const whatsappConciergeService = new WhatsAppConciergeService();
