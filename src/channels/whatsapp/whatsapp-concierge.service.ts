import { AgentType } from '../../database/types';
import type { NexoraRepository } from '../../database/repository';
import { platformStore } from '../../modules/platform/platform.store';
import { hireAgentService } from '../../modules/hire-agent/hire-agent.service';
import { autopilotService, type AutopilotAgentType } from '../../tools/autopilot.service';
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
import { formatForWhatsApp } from './whatsapp.formatter';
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
  faces: Array<{ faceId: string; faceName: string; defaultVoiceId?: string | null; isCustom?: boolean }>;
  selectedFaceId?: string;
  selectedFaceName?: string;
  selectedVoiceId?: string;
  meetingUrl?: string;
  title?: string;
  instructions?: string;
  durationMinutes?: number;
  updatedAtMs: number;
}

type ActiveWhatsAppSession = ActiveInvestorChallengeSession | ActiveMeetingWizardSession;

const SESSION_TTL_MS = 45 * 60 * 1000;
const WORKSPACE_CONTEXT_TTL_MS = 90 * 60 * 1000;
const DOCS_PAGE_SIZE = 8;
const TASKS_PAGE_SIZE = 8;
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

function agentBadge(agentType: string): string {
  switch (agentType) {
    case 'JOB_AGENT':
      return '💼 Jobs';
    case 'VISA_AGENT':
      return '✈️ Visa';
    case 'INVESTOR_AGENT':
      return '📈 Investor';
    case 'EDUCATION_AGENT':
      return '🎓 Scholarship';
    case 'MEETING_AGENT':
      return '🎥 AI Meeting';
    default:
      return '🤖 Nexora';
  }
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
   * Builds the clean, native WhatsApp Dropdown Selector (`interactive.list`) for the Main Menu.
   * Uses all 10 Meta list rows cleanly grouped into 2 sections: "AI Agents" (5) + "My Workspace" (5).
   */
  public async buildMainMenuInteractive(
    identity: ResolvedWhatsAppIdentity,
    customerId: string,
    repository: NexoraRepository,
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
    const accountLine = identity.isWebLinked
      ? `✅ *Synced:* ${identity.email || identity.displayName || identity.userUid}`
      : identity.email
        ? `⚡ *Instant:* ${identity.email} _(tap Account & Sync to link Web)_`
        : `⚡ *Instant Account* _(sync Web anytime to load existing CVs & tasks)_`;

    const body = [
      accountLine,
      `💳 *$${wallet.balanceDollars}*  •  📂 *${overview.documents.length} Docs*  •  📋 *${overview.tasks.length} Tasks*`,
      ``,
      `Tap *Open Nexora Menu* below to pick an AI agent, access your CVs & documents, or view past tasks.`,
    ].join('\n');

    return {
      kind: 'list',
      header: 'Nexora AI Workforce',
      body,
      footer: 'Text, voice notes, PDFs & photos supported',
      buttonLabel: 'Open Nexora Menu',
      sections: [
        {
          title: 'AI Agents',
          rows: [
            {
              id: 'NAV_AGENT_JOB',
              title: 'AI Job Agent',
              description: 'Build/tailor CV, match live roles & auto-apply',
            },
            {
              id: 'NAV_AGENT_VISA',
              title: 'Visa & Relocation Agent',
              description: 'Visa pathways, Relocation Dossier & sponsored roles',
            },
            {
              id: 'NAV_AGENT_INVESTOR',
              title: 'Investor & Pitch Studio',
              description: 'Investor Agent & Pitch Studio: Deck, Plan & IC Challenge',
            },
            {
              id: 'NAV_AGENT_EDU',
              title: 'Scholarship Agent',
              description: 'Statement of Purpose, Academic CV & global scholarships',
            },
            {
              id: 'NAV_AGENT_MEETING',
              title: 'AI Video Meeting Agent',
              description: `Get an AI Video Agent for Meet, Zoom & Teams ($${hourlyRate}/hr)`,
            },
          ],
        },
        {
          title: 'My Workspace',
          rows: [
            {
              id: 'NAV_DOCS',
              title: 'My CVs & Documents',
              description:
                overview.documents.length > 0
                  ? `${overview.documents.length} saved file(s) — view, download or reuse`
                  : 'View, download & reuse your uploaded CVs and PDFs',
            },
            {
              id: 'NAV_TASKS',
              title: 'My Tasks & History',
              description:
                overview.tasks.length > 0
                  ? `${overview.tasks.length} task(s) — read messages & continue anytime`
                  : 'Review past tasks, messages & submissions',
            },
            {
              id: 'NAV_WALLET',
              title: 'Wallet & Top Up',
              description: `Balance: $${wallet.balanceDollars} • Add Paystack credits`,
            },
            {
              id: 'NAV_AUTOPILOT',
              title: 'Morning Autopilot',
              description: 'Configure daily autonomous applications ON/OFF',
            },
            {
              id: 'NAV_LOGIN',
              title: 'Account & Web Sync',
              description: identity.isWebLinked
                ? `Linked to ${shortLabel(identity.email || 'Web Account', 40)}`
                : 'Login to load existing CVs, docs, tasks & wallet',
            },
          ],
        },
      ],
    };
  }

  /**
   * Builds the clean Welcome Back interactive card sent immediately after linking/logging into an existing Web account.
   * Hydrates profile, lists counts of synced CVs/documents/tasks/Pitch Rooms, and provides 1-tap buttons!
   */
  public async buildAccountSyncedWelcomeCard(params: {
    identity: ResolvedWhatsAppIdentity;
    customerId: string;
    repository: NexoraRepository;
    headerTitle: string;
    headline: string;
  }): Promise<WhatsAppInteractiveMessage> {
    const { identity, customerId, repository, headerTitle, headline } = params;

    const [wallet, overview] = await Promise.all([
      repository.getCustomerWallet(customerId, identity.userUid),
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

    const bodyLines = [
      headline,
      ``,
      `👤 *${overview.profile?.displayName || identity.displayName || 'Nexora Member'}*`,
      identity.email ? `📧 ${identity.email}` : '',
      `💳 *Synced Wallet:* $${wallet.balanceDollars}`,
      ``,
      `*Synced from your Nexora Account:*`,
      `• 📂 *${overview.documents.length} Saved Doc(s)*${cvDoc ? ` (incl. ${shortLabel(cvDoc.fileName, 28)})` : ''}`,
      `• 📋 *${overview.tasks.length} Task(s)*${latestTask ? ` (latest: ${shortLabel(latestTask.title, 28)})` : ''}`,
      overview.pitchRoomsCount > 0 ? `• 📊 *${overview.pitchRoomsCount} Investor Pitch Room(s)*` : '',
      ``,
      `No need to start from scratch — tap below to open your saved documents, read past task messages, or launch an agent.`,
    ].filter(Boolean);

    return {
      kind: 'buttons',
      header: headerTitle,
      body: bodyLines.join('\n'),
      footer: 'Web & WhatsApp stay 100% synced',
      buttons: [
        { id: 'NAV_DOCS', title: 'My CVs & Docs' },
        { id: 'NAV_TASKS', title: 'My Tasks' },
        { id: 'NAV_MENU', title: 'Main Menu' },
      ],
    };
  }

  /**
   * Builds clean post-deliverable action buttons shown right after a specialist agent generates PDFs.
   */
  public buildPostDeliverableButtons(routedAgent: AgentType): WhatsAppInteractiveMessage {
    if (routedAgent === AgentType.INVESTOR_AGENT) {
      return {
        kind: 'buttons',
        header: 'Pitch Package Ready',
        body: `Your Investor PDFs are attached above. Strengthen your pitch with our 3-Partner AI Investor Challenge first, or approve submission to matched VCs.`,
        footer: 'Or reply with edits to refine your deck',
        buttons: [
          { id: 'INV_CHALLENGE', title: 'Investor Challenge' },
          { id: 'APPROVE_SUBMIT:5', title: 'Approve & Submit 5' },
          { id: 'NAV_MENU', title: 'Main Menu' },
        ],
      };
    }

    return {
      kind: 'buttons',
      header: 'Documents Ready',
      body: `Review your attached PDF(s) above. Tap *Approve & Submit 5* to apply autonomously right away, or reply with any edits.`,
      footer: 'Type APPROVE <number> for a custom count',
      buttons: [
        { id: 'APPROVE_SUBMIT:5', title: 'Approve & Submit 5' },
        { id: 'NAV_DOCS', title: 'My Documents' },
        { id: 'NAV_MENU', title: 'Main Menu' },
      ],
    };
  }

  /**
   * Main Concierge router — handles interactive dropdowns/buttons (`interactiveId`) AND natural text commands cleanly.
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

    // 0. Native Interactive Button / Dropdown Actions (`actionId`) — instant zero-ambiguity routing!
    if (actionId) {
      const handledAction = await this.handleInteractiveAction({
        actionId,
        identity,
        customerId,
        repository,
      });
      if (handledAction) return handledAction;
    }

    // 1. Global Main Menu / Greeting (opens clean Dropdown Selector!)
    if (!hasMedia && /^(?:menu|help|start|hi|hello|hey|0|commands?|home|main\s+menu)$/i.test(text)) {
      this.activeSessions.delete(phone);
      const menu = await this.buildMainMenuInteractive(identity, customerId, repository);
      return interactiveResult(menu, AgentType.RESEARCH_AGENT);
    }

    if (!hasMedia && /^(?:cancel|exit|stop|back|quit|done)$/i.test(text)) {
      const hadSession = this.activeSessions.delete(phone);
      if (hadSession) {
        return interactiveResult(
          {
            kind: 'buttons',
            header: 'Mode Exited',
            body: `Exited current session cleanly. Where would you like to go next?`,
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
            body: `⚠️ ${res.error}`,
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
        headline: '✅ *WhatsApp Successfully Linked to Your Nexora Account!*',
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
            body: `⚠️ ${res.error}`,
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
          body: `📧 We sent a 6-digit code to *${res.email}*.\n\nReply here with:\n*VERIFY 123456*\n_(replacing with your code)_`,
          footer: 'Expires in 10 minutes',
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
            body: `⚠️ ${res.error}`,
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
          ? '✅ *Email Verified & Existing Nexora Web Account Linked!*'
          : '✅ *Email Verified!*',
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
          body: `✅ Saved *${updated.email}* for your applications and receipts.\n\nWant to load existing CVs & tasks from a Web account? Reply *LOGIN ${updated.email}* or tap *Sync Web Account* below.`,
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

    // 6. Active Interactive Sessions (Investor Challenge / Meeting Wizard)
    const activeSession = this.getSession(phone);
    if (activeSession?.kind === 'INVESTOR_CHALLENGE') {
      return this.handleInvestorChallengeTurn(activeSession, identity, text);
    }
    if (activeSession?.kind === 'MEETING_WIZARD') {
      return this.handleMeetingWizardTurn(activeSession, identity, customerId, text, repository);
    }

    // 7. Investor Challenge & Conflict Shield direct commands
    if (
      !hasMedia &&
      /^(?:challenge|investor\s+challenge|grill|pitch\s+studio|mock\s+panel|score|harden|conflict\s+shield|update\s+docs?)$/i.test(
        text,
      )
    ) {
      return this.startOrRunInvestorStudioAction(identity, text);
    }

    // 8. Agent #5 (`MEETING_AGENT`)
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

    // 9. Quick Numbered Agent Switches (`1`, `2`, `3`, `4`)
    if (!hasMedia && text === '1') {
      return this.selectSpecialistAgent(identity, customerId, AgentType.JOB_AGENT, repository);
    }
    if (!hasMedia && text === '2') {
      return this.selectSpecialistAgent(identity, customerId, AgentType.VISA_AGENT, repository);
    }
    if (!hasMedia && text === '3') {
      return this.selectSpecialistAgent(identity, customerId, AgentType.INVESTOR_AGENT, repository);
    }
    if (!hasMedia && text === '4') {
      return this.selectSpecialistAgent(identity, customerId, AgentType.EDUCATION_AGENT, repository);
    }

    // 10. Explicit submission count approvals (`APPROVE 5`, `SUBMIT 10`)
    const approveCountMatch = text.match(/^(?:approve|approved|submit|apply|proceed)\s+(\d{1,2})$/i);
    if (!hasMedia && approveCountMatch?.[1]) {
      const count = Math.max(1, Math.min(50, Number(approveCountMatch[1])));
      return this.forwardApprovalToAgent(identity, count);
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
      const menu = await this.buildMainMenuInteractive(identity, customerId, repository);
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
    if (actionId === 'NAV_AGENT_INVESTOR') {
      this.activeSessions.delete(phone);
      return this.selectSpecialistAgent(identity, customerId, AgentType.INVESTOR_AGENT, repository);
    }
    if (actionId === 'NAV_AGENT_EDU') {
      this.activeSessions.delete(phone);
      return this.selectSpecialistAgent(identity, customerId, AgentType.EDUCATION_AGENT, repository);
    }
    if (actionId === 'NAV_AGENT_MEETING') {
      this.activeSessions.delete(phone);
      return this.startMeetingAgentWizard(identity, customerId, '', repository);
    }
    if (actionId === 'NAV_WALLET') {
      return this.buildWalletView(identity, customerId, repository);
    }
    if (actionId === 'NAV_TOPUP') {
      return this.buildTopupPackagesList();
    }
    if (actionId === 'NAV_AUTOPILOT') {
      return this.handleAutopilotCommand(identity, '');
    }
    if (actionId === 'NAV_LOGIN') {
      return this.buildLoginFlow(identity);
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

    // Quick Agent Prompts / Approval buttons
    if (actionId.startsWith('APPROVE_SUBMIT:')) {
      const count = Math.max(1, Math.min(50, Number(actionId.split(':')[1]) || 5));
      return this.forwardApprovalToAgent(identity, count);
    }
    if (actionId === 'JOB_BUILD_CV') {
      this.pinnedAgentByPhone.set(phone, AgentType.JOB_AGENT);
      return {
        handled: false,
        forwardToAgent: {
          prompt: "I don't have a CV yet. Please interview me step-by-step and build a recruiter-ready ATS CV PDF.",
          preferredAgent: AgentType.JOB_AGENT,
        },
      };
    }
    if (actionId === 'JOB_FIND_NOW') {
      const ctx = this.getWorkspaceContext(phone);
      const docName = ctx?.activeDocument?.doc.fileName;
      this.pinnedAgentByPhone.set(phone, AgentType.JOB_AGENT);
      return {
        handled: false,
        forwardToAgent: {
          prompt: docName
            ? `Using my saved CV (${docName}), please analyze my profile, tailor my CV if needed, and match live verified jobs for me.`
            : 'Please match live verified jobs for my profile and tell me if anything else is needed.',
          preferredAgent: AgentType.JOB_AGENT,
        },
      };
    }

    return null;
  }

  private forwardApprovalToAgent(
    identity: ResolvedWhatsAppIdentity,
    count: number,
  ): ConciergeHandlingResult {
    const pinned =
      this.pinnedAgentByPhone.get(identity.phoneDigits) ||
      (identity.preferredAgent as AgentType | undefined);
    const isInv = pinned === AgentType.INVESTOR_AGENT;
    return {
      handled: false,
      forwardToAgent: {
        prompt: `Approved. Please submit ${isInv ? 'my investor pitches' : 'the applications'} now.`,
        preferredAgent: pinned || AgentType.JOB_AGENT,
        maxSubmissions: count,
      },
    };
  }

  // ============================================================================
  // Account Login & Web Sync (Clean CTA URL Button + Email OTP)
  // ============================================================================

  private buildLoginFlow(identity: ResolvedWhatsAppIdentity): ConciergeHandlingResult {
    const magic = whatsappAuthService.createMagicLoginLink(identity.phoneDigits);

    const cta: WhatsAppInteractiveMessage = {
      kind: 'cta_url',
      header: identity.isWebLinked ? 'Account Synced' : 'Login & Sync Account',
      body: identity.isWebLinked
        ? `✅ Currently synced with *${identity.email || identity.userUid}*.\n\nTap below to open your Web Workspace or switch accounts.`
        : `Sign in once to bring over all your existing *CVs, documents, past tasks, messages, Pitch Rooms & wallet credits* directly into WhatsApp.\n\nPrefer staying inside WhatsApp? Just reply:\n*LOGIN your@email.com*`,
      footer: 'Magic link expires in 10 minutes',
      displayText: identity.isWebLinked ? 'Open Web App' : 'Sign In & Sync',
      url: magic.url,
    };

    return interactiveResult(cta, AgentType.RESEARCH_AGENT);
  }

  // ============================================================================
  // My CVs & Documents (Native Dropdown -> Download PDF or Use With Agent)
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
          body: identity.isWebLinked
            ? `You don't have any saved documents yet.\n\nAttach a *CV (PDF/DOCX/photo)*, Business Plan, or Transcript right here and I'll save it to your vault automatically!`
            : `No documents found on this instant WhatsApp session yet.\n\nAlready uploaded CVs on the Nexora Web App? Tap *Login & Sync* to bring them all over!`,
          buttons: identity.isWebLinked
            ? [
                { id: 'JOB_BUILD_CV', title: 'Build CV For Me' },
                { id: 'NAV_MENU', title: 'Main Menu' },
              ]
            : [
                { id: 'NAV_LOGIN', title: 'Login & Sync' },
                { id: 'JOB_BUILD_CV', title: 'Build CV For Me' },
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
      const prefix =
        d.docType === 'CV'
          ? 'CV: '
          : d.docType === 'PITCH_DECK'
            ? 'Deck: '
            : d.docType === 'BUSINESS_PLAN'
              ? 'Plan: '
              : '';
      const rawTitle = d.fileName.toLowerCase().includes(prefix.trim().toLowerCase())
        ? d.fileName
        : `${prefix}${d.fileName}`;
      const sizeStr = formatBytes(d.fileSizeBytes);
      const dateStr = formatShortDate(d.createdAt);
      const desc = [agentBadge(d.agentType), sizeStr, dateStr].filter(Boolean).join(' • ');
      return {
        id: `DOC_VIEW:${globalIdx}`,
        title: shortLabel(rawTitle, 24),
        description: shortLabel(desc || d.title, 72),
      };
    });

    const navRows: WhatsAppListRow[] = [];
    if (safePage + 1 < totalPages) {
      navRows.push({
        id: `NAV_DOCS:${safePage + 1}`,
        title: 'Next Page →',
        description: `View page ${safePage + 2} of ${totalPages}`,
      });
    } else if (safePage > 0) {
      navRows.push({
        id: `NAV_DOCS:0`,
        title: '← First Page',
        description: 'Back to page 1 of your documents',
      });
    }
    navRows.push({
      id: 'NAV_MENU',
      title: 'Main Menu',
      description: 'Return to Nexora AI agents & workspace',
    });

    return interactiveResult(
      {
        kind: 'list',
        header: 'My CVs & Documents',
        body: `📂 *${docs.length} saved document(s)* synced with your account${totalPages > 1 ? ` (Page ${safePage + 1}/${totalPages})` : ''}.\n\nSelect any document below to download it as a file or load it directly into an AI agent.`,
        footer: 'Attach any new PDF/DOCX anytime to add',
        buttonLabel: 'Select Document',
        sections: [
          { title: 'Your Saved Files', rows },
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
    if (!doc) {
      return this.buildDocumentsList(identity, customerId, repository, 0);
    }

    const sizeStr = formatBytes(doc.fileSizeBytes);
    const dateStr = formatShortDate(doc.createdAt);
    const sourceLabel =
      doc.source === 'PITCH_ROOM'
        ? 'Pitch Studio'
        : doc.source === 'TASK_GENERATED'
          ? 'Generated Deliverable'
          : doc.source === 'WHATSAPP'
            ? 'WhatsApp Upload'
            : 'Nexora Vault';

    const bodyLines = [
      `📄 *${doc.fileName}*`,
      `• *Type:* ${doc.docType.replace(/_/g, ' ')}  (${agentBadge(doc.agentType)})`,
      sizeStr ? `• *Size:* ${sizeStr}` : '',
      dateStr ? `• *Saved:* ${dateStr} (${sourceLabel})` : `• *Source:* ${sourceLabel}`,
      ``,
      `Choose what you want to do with this document:`,
    ].filter(Boolean);

    return interactiveResult(
      {
        kind: 'buttons',
        header: shortLabel(doc.title || doc.fileName, 58),
        body: bodyLines.join('\n'),
        footer: 'No need to re-upload saved files',
        buttons: [
          { id: `DOC_SEND:${idx}`, title: 'Download File' },
          { id: `DOC_USE:${idx}`, title: 'Use With Agent' },
          { id: 'NAV_DOCS:0', title: 'All Documents' },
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

    const loaded = await whatsappAccountSyncService.loadDocumentBuffer(doc);
    if (!loaded) {
      // If binary is only accessible via external URL, offer CTA button
      if (doc.downloadUrl && /^https?:\/\//i.test(doc.downloadUrl)) {
        return interactiveResult(
          {
            kind: 'cta_url',
            header: shortLabel(doc.fileName, 58),
            body: `Tap below to download *${doc.fileName}* directly from your Nexora Vault.`,
            displayText: 'Download Document',
            url: doc.downloadUrl,
          },
          mapStringToAgentType(doc.agentType),
        );
      }

      return interactiveResult(
        {
          kind: 'buttons',
          header: 'File Preview Only',
          body: `⚠️ *${doc.fileName}* is registered on your profile, but its raw PDF file wasn't uploaded to cloud storage yet.\n\nYou can still tap *Use With Agent* or attach a fresh copy here to sync it.`,
          buttons: [
            { id: `DOC_USE:${idx}`, title: 'Use With Agent' },
            { id: 'NAV_DOCS:0', title: 'All Documents' },
            { id: 'NAV_MENU', title: 'Main Menu' },
          ],
        },
        mapStringToAgentType(doc.agentType),
      );
    }

    const followUp: WhatsAppInteractiveMessage = {
      kind: 'buttons',
      header: 'Document Sent',
      body: `✅ Sent *${doc.fileName}* above. Want to put it straight to work with an AI agent?`,
      buttons: [
        { id: `DOC_USE:${idx}`, title: 'Use With Agent' },
        { id: 'NAV_DOCS:0', title: 'All Documents' },
        { id: 'NAV_MENU', title: 'Main Menu' },
      ],
    };

    return {
      handled: true,
      replyText: `📄 Sent ${doc.fileName}\n\n${renderInteractiveAsFallbackText(followUp)}`,
      mediaToSend: [
        {
          buffer: loaded.buffer,
          mimeType: loaded.mimeType,
          fileName: loaded.fileName,
          caption: `📄 ${doc.title || doc.fileName}`,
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

    const targetAgent = mapStringToAgentType(doc.agentType);
    return this.attachDocAndPrompt(identity, doc, targetAgent);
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

    if (!preferredDoc) {
      return this.buildDocumentsList(identity, customerId, repository, 0);
    }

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

    const previewLine = extracted
      ? `_Read ${extracted.length.toLocaleString()} characters from your saved file._`
      : `_Linked ${doc.fileName} to your active session._`;

    const actionBtn =
      targetAgent === AgentType.JOB_AGENT
        ? { id: 'JOB_FIND_NOW', title: 'Find Jobs Now' }
        : targetAgent === AgentType.INVESTOR_AGENT
          ? { id: 'INV_CHALLENGE', title: 'Investor Challenge' }
          : { id: 'NAV_TASKS:0', title: 'My Tasks' };

    return interactiveResult(
      {
        kind: 'buttons',
        header: 'Saved Document Loaded',
        body: [
          `✅ Loaded *${doc.fileName}* into *${agentBadge(targetAgent)}*!`,
          previewLine,
          ``,
          `Tell me what you'd like to do next (text or 🎙️ voice note) — e.g. your target role, country, or edits — no need to re-upload!`,
        ].join('\n'),
        buttons: [
          actionBtn,
          { id: 'NAV_DOCS:0', title: 'Switch Doc' },
          { id: 'NAV_MENU', title: 'Main Menu' },
        ],
      },
      targetAgent,
    );
  }

  // ============================================================================
  // My Tasks & Message History (Native Dropdown -> Read Messages / Continue Task)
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
          body: identity.isWebLinked
            ? `You don't have any saved tasks yet.\n\nOpen the *Main Menu* to start a Job search, Visa plan, Investor Pitch Studio, Scholarship pack, or AI Meeting!`
            : `No tasks on this WhatsApp session yet.\n\nAlready have tasks on the Nexora Web App? Tap *Login & Sync* to view & continue all of them here!`,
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
      const msgStr = t.messageCount > 0 ? `${t.messageCount} msg${t.messageCount === 1 ? '' : 's'}` : t.status;
      const subStr = t.submissionsCount > 0 ? `${t.submissionsCount} sent` : '';
      const desc = [agentBadge(t.agentType), msgStr, subStr, dateStr].filter(Boolean).join(' • ');
      return {
        id: `TASK_VIEW:${globalIdx}`,
        title: shortLabel(t.title, 24),
        description: shortLabel(desc, 72),
      };
    });

    const navRows: WhatsAppListRow[] = [];
    if (safePage + 1 < totalPages) {
      navRows.push({
        id: `NAV_TASKS:${safePage + 1}`,
        title: 'Next Page →',
        description: `View page ${safePage + 2} of ${totalPages}`,
      });
    } else if (safePage > 0) {
      navRows.push({
        id: 'NAV_TASKS:0',
        title: '← First Page',
        description: 'Back to page 1 of your tasks',
      });
    }
    navRows.push({
      id: 'NAV_MENU',
      title: 'Main Menu',
      description: 'Return to Nexora AI agents & workspace',
    });

    return interactiveResult(
      {
        kind: 'list',
        header: 'My Tasks & History',
        body: `📋 *${tasks.length} synced task(s)* across Web & WhatsApp${totalPages > 1 ? ` (Page ${safePage + 1}/${totalPages})` : ''}.\n\nSelect any task below to read its messages, download its PDFs, or pick up right where you left off.`,
        footer: 'Synced live with your Nexora account',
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
    const snippetClean = formatForWhatsApp(task.lastMessageSnippet || '').slice(0, 240);

    const subsPreview =
      task.submissions.length > 0
        ? `\n*Submissions (${task.submissionsCount}):*\n` +
          task.submissions
            .slice(0, 3)
            .map((s) => `• ${s.targetName} (${s.status})`)
            .join('\n')
        : '';

    const body = [
      `${agentBadge(task.agentType)}  •  *${task.status}*`,
      dateStr ? `🕒 Updated: ${dateStr}` : '',
      `💬 *${task.messageCount}* message(s)  •  📎 *${task.attachedFiles.length}* file(s)${task.submissionsCount > 0 ? `  •  📨 *${task.submissionsCount}* sent` : ''}`,
      subsPreview,
      snippetClean ? `\n*Latest Update:*\n_${snippetClean}_` : '',
    ]
      .filter(Boolean)
      .join('\n');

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
        body,
        footer: 'Continue right here without starting over',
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
          body: `No stored chat messages on this task yet.\n\n*Summary:* ${formatForWhatsApp(task.lastMessageSnippet || 'Ready to continue.')}`,
          buttons: [
            { id: `TASK_RESUME:${idx}`, title: 'Continue Task' },
            { id: `TASK_VIEW:${idx}`, title: 'Back to Task' },
            { id: 'NAV_TASKS:0', title: 'All Tasks' },
          ],
        },
        mapStringToAgentType(task.agentType),
      );
    }

    // Page 0 shows the most recent messages; page 1+ walks backward into older messages!
    const total = task.messages.length;
    const totalPages = Math.max(1, Math.ceil(total / TASK_MSGS_PAGE_SIZE));
    const safePage = Math.max(0, Math.min(page, totalPages - 1));
    const endIdx = total - safePage * TASK_MSGS_PAGE_SIZE;
    const startIdx = Math.max(0, endIdx - TASK_MSGS_PAGE_SIZE);
    const pageSlice = task.messages.slice(startIdx, endIdx);

    const blocks = pageSlice.map((m) => {
      const who = m.role === 'USER' ? '👤 *You*' : '🤖 *Nexora*';
      const ts = formatDateTime(m.createdAt);
      const cleanContent = formatForWhatsApp(m.content || '').slice(0, 210);
      const suffix = (m.content || '').length > 210 ? '…' : '';
      const filesTag = m.files?.length ? `\n📎 ${m.files.map((f) => f.fileName).join(', ')}` : '';
      return `${who}${ts ? ` _(${ts})_` : ''}\n${cleanContent}${suffix}${filesTag}`;
    });

    const headerRange = `Messages ${startIdx + 1}–${endIdx} of ${total}`;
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
        header: shortLabel(`${task.title}`, 58),
        body: blocks.join('\n\n'),
        footer: headerRange,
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

    // Also auto-load the user's best matching saved CV/document if none is loaded yet!
    const existingCtx = this.getWorkspaceContext(identity.phoneDigits);
    if (!existingCtx?.activeDocument) {
      const docs = await this.ensureDocsCache(identity, customerId, repository, false);
      const matchingDoc =
        docs.find((d) => d.agentType === task.agentType) ||
        docs.find((d) => d.docType === 'CV');
      if (matchingDoc) {
        const text = await whatsappAccountSyncService.loadDocumentText(matchingDoc).catch(() => '');
        this.setActiveDocumentContext(identity.phoneDigits, matchingDoc, text);
      }
    }

    const activeDocName = this.getWorkspaceContext(identity.phoneDigits)?.activeDocument?.doc.fileName;
    return interactiveResult(
      {
        kind: 'buttons',
        header: 'Task Resumed',
        body: [
          `✅ Resumed *${task.title}* (${agentBadge(task.agentType)})`,
          `• Loaded *${task.messageCount}* previous message(s) into memory`,
          activeDocName ? `• Attached saved file: *${activeDocName}*` : '',
          ``,
          `Send your next message, follow-up, or 🎙️ voice note right now to continue where you left off!`,
        ]
          .filter(Boolean)
          .join('\n'),
        footer: 'Replies sync back to your Web workspace',
        buttons: [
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
        mediaToSend.push({
          buffer: loaded.buffer,
          mimeType: loaded.mimeType,
          fileName: loaded.fileName,
          caption: `📄 ${f.docLabel || f.fileName}`,
        });
      }
    }

    if (mediaToSend.length === 0) {
      return interactiveResult(
        {
          kind: 'buttons',
          header: 'Task Files',
          body: `Files on *${task.title}*: ${task.attachedFiles.map((f) => f.fileName).join(', ') || 'None'}\n\nTap *My CVs & Docs* to view all downloadable files in your vault.`,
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
      body: `✅ Delivered *${mediaToSend.length}* file(s) from *${task.title}* above.`,
      buttons: [
        { id: `TASK_RESUME:${idx}`, title: 'Continue Task' },
        { id: `TASK_MSGS:${idx}:0`, title: 'Read Messages' },
        { id: 'NAV_MENU', title: 'Main Menu' },
      ],
    };

    return {
      handled: true,
      replyText: `📄 Sent ${mediaToSend.length} task file(s)\n\n${renderInteractiveAsFallbackText(followUp)}`,
      mediaToSend,
      followUpInteractive: followUp,
      routedAgent: mapStringToAgentType(task.agentType),
    };
  }

  // ============================================================================
  // Smart Agent Selector (Reuses Existing Saved CVs / Pitch Rooms — Zero Scratch!)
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

    const [docs, tasks] = await Promise.all([
      this.ensureDocsCache(identity, customerId, repository, true),
      this.ensureTasksCache(identity, customerId, repository, false),
    ]);

    const savedCv = docs.find((d) => d.docType === 'CV');
    const agentTasksCount = tasks.filter((t) => t.agentType === agentType).length;

    if (agentType === AgentType.JOB_AGENT) {
      if (savedCv) {
        return interactiveResult(
          {
            kind: 'buttons',
            header: 'AI Job Agent Active',
            body: [
              `💼 Ready to match & apply!`,
              ``,
              `I found your saved CV: *${savedCv.fileName}*${docs.length > 1 ? ` (+${docs.length - 1} other doc(s))` : ''}.`,
              agentTasksCount > 0 ? `You also have *${agentTasksCount}* previous Job task(s).` : '',
              ``,
              `Tap *Use Saved CV* to start immediately without re-uploading, or send a new CV / voice note.`,
            ]
              .filter(Boolean)
              .join('\n'),
            buttons: [
              { id: 'DOC_USE_BEST:JOB_AGENT', title: 'Use Saved CV' },
              { id: 'NAV_DOCS:0', title: 'My CVs & Docs' },
              { id: 'NAV_TASKS:0', title: 'Past Tasks' },
            ],
          },
          AgentType.JOB_AGENT,
        );
      }

      return interactiveResult(
        {
          kind: 'buttons',
          header: 'AI Job Agent Active',
          body: [
            `💼 Send your *CV (PDF, DOCX, or photo)* with your target role & country — or tap *Build CV For Me* if you need one drafted.`,
            !identity.isWebLinked ? `\nAlready uploaded a CV on Web? Tap *Login & Sync*!` : '',
          ]
            .filter(Boolean)
            .join('\n'),
          footer: 'Example: "Senior Developer in Cape Town"',
          buttons: identity.isWebLinked
            ? [
                { id: 'JOB_BUILD_CV', title: 'Build CV For Me' },
                { id: 'NAV_TASKS:0', title: 'My Tasks' },
                { id: 'NAV_MENU', title: 'Main Menu' },
              ]
            : [
                { id: 'NAV_LOGIN', title: 'Login & Sync' },
                { id: 'JOB_BUILD_CV', title: 'Build CV For Me' },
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
          body: [
            `✈️ *Visa & Relocation Agent Active*`,
            ``,
            savedCv
              ? `Found your saved CV (*${savedCv.fileName}*). Tap *Use Saved CV* or tell me your target country & profession!`
              : `Tell me your *target country, profession & qualifications* (or attach your CV / voice note) and I'll build your *Relocation Dossier PDF* & match visa-sponsored roles.`,
          ].join('\n'),
          footer: 'Example: "Relocate from SA to Germany"',
          buttons: savedCv
            ? [
                { id: 'DOC_USE_BEST:VISA_AGENT', title: 'Use Saved CV' },
                { id: 'NAV_DOCS:0', title: 'My Documents' },
                { id: 'NAV_MENU', title: 'Main Menu' },
              ]
            : [
                ...(identity.isWebLinked ? [{ id: 'NAV_TASKS:0', title: 'My Tasks' }] : [{ id: 'NAV_LOGIN', title: 'Login & Sync' }]),
                { id: 'NAV_MENU', title: 'Main Menu' },
              ],
        },
        AgentType.VISA_AGENT,
      );
    }

    if (agentType === AgentType.INVESTOR_AGENT) {
      const myRooms = pitchRoomService.listFounderPitchRooms(identity.userUid);
      const room = myRooms[0];
      if (room) {
        return interactiveResult(
          {
            kind: 'buttons',
            header: 'Investor & Pitch Studio',
            body: [
              `📈 *Active Project:* ${room.companyName} (${room.targetRaise})`,
              `🏆 *IC Score:* ${room.icEvaluation ? `${room.icEvaluation.score}/100` : 'Unscored'}`,
              ``,
              `Stress-test your pitch with 3 AI VC Partners, scan investors for portfolio conflicts, or attach an updated Business Plan / send details for a new venture.`,
            ].join('\n'),
            buttons: [
              { id: 'INV_CHALLENGE', title: 'Investor Challenge' },
              { id: 'INV_CONFLICT', title: 'Conflict Shield' },
              { id: 'NAV_DOCS:0', title: 'My Pitch Docs' },
            ],
          },
          AgentType.INVESTOR_AGENT,
        );
      }

      return interactiveResult(
        {
          kind: 'buttons',
          header: 'Investor & Pitch Studio',
          body: [
            `📈 Attach your *Business Plan / Pitch Deck* OR tell me your startup name, industry, stage, target raise & traction.`,
            `I'll build your *12-Slide Pitch Deck PDF*, *Business Plan PDF*, and *Interactive AI Pitch Room*!`,
          ].join('\n'),
          buttons: identity.isWebLinked
            ? [
                { id: 'NAV_DOCS:0', title: 'My Documents' },
                { id: 'NAV_TASKS:0', title: 'My Tasks' },
                { id: 'NAV_MENU', title: 'Main Menu' },
              ]
            : [
                { id: 'NAV_LOGIN', title: 'Login & Sync' },
                { id: 'NAV_MENU', title: 'Main Menu' },
              ],
        },
        AgentType.INVESTOR_AGENT,
      );
    }

    // EDUCATION_AGENT
    return interactiveResult(
      {
        kind: 'buttons',
        header: 'Scholarship Agent',
        body: [
          `🎓 *Scholarship Agent Active*`,
          ``,
          savedCv
            ? `Found your saved document (*${savedCv.fileName}*). Tap *Use Saved Doc* or tell me your study level, field & target country!`
            : `Attach your *Transcript / CV* OR tell me your study level (Bachelor's/Master's/PhD), field, GPA & target country. I'll draft your *Statement of Purpose PDF* & match global scholarships!`,
        ].join('\n'),
        buttons: savedCv
          ? [
              { id: 'DOC_USE_BEST:EDUCATION_AGENT', title: 'Use Saved Doc' },
              { id: 'NAV_DOCS:0', title: 'My Documents' },
              { id: 'NAV_MENU', title: 'Main Menu' },
            ]
          : [
              ...(identity.isWebLinked ? [{ id: 'NAV_TASKS:0', title: 'My Tasks' }] : [{ id: 'NAV_LOGIN', title: 'Login & Sync' }]),
              { id: 'NAV_MENU', title: 'Main Menu' },
            ],
      },
      AgentType.EDUCATION_AGENT,
    );
  }

  // ============================================================================
  // Wallet & Paystack Top-Up (Dropdown Packages + Clean CTA Checkout Button)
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
    const subCost = pricing?.jobAgentPerSubmissionUsd ?? 1.0;
    const hourlyRate = pricing?.tavusHourlyRateUsd ?? 15;

    return interactiveResult(
      {
        kind: 'buttons',
        header: 'Unified Nexora AI Wallet',
        body: [
          `💳 *Available Balance:* $${wallet.balanceDollars}`,
          `👤 *Account:* ${identity.isWebLinked ? `Web-Synced (${identity.email || identity.userUid})` : 'Instant WhatsApp Account'}`,
          `• *Autonomous Submissions:* ~$${subCost.toFixed(2)} each`,
          `• *Live AI Video Agent:* $${hourlyRate}/hr (billed/min)`,
        ].join('\n'),
        buttons: [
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
    const rows: WhatsAppListRow[] = packages.slice(0, 9).map((p, idx) => {
      const charge = paystackService.computePaystackChargeAmount(p.creditCents);
      const localStr =
        charge.currency === 'USD'
          ? `$${p.creditDollars}`
          : `${charge.currency} ${(charge.amountSubunits / 100).toFixed(0)} ($${p.creditDollars})`;
      return {
        id: `TOPUP_PICK:${idx}`,
        title: shortLabel(`${p.name}${p.popular ? ' ⭐' : ''}`, 24),
        description: shortLabel(`${localStr} • ${p.submissionsEstimate}`, 72),
      };
    });
    rows.push({ id: 'NAV_MENU', title: 'Main Menu', description: 'Return to Nexora Menu' });

    return interactiveResult(
      {
        kind: 'list',
        header: 'Top Up Credits (Paystack)',
        body: `💳 Choose a Paystack credit bundle below to get your secure 1-tap checkout button.`,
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
          body: `Paystack WhatsApp checkout is being finalized. Tap below to top up instantly in the Nexora Web App.`,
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
          body: `💳 Your secure Paystack checkout is ready.\n\nAfter paying, credits arrive automatically — or reply *VERIFY PAY ${init.reference}* to credit immediately.`,
          footer: `Ref: ${init.reference}`,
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
          body: `⚠️ Could not start Paystack checkout: ${err?.message || 'Unknown error'}.`,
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
            body: `⏳ Payment *${ref}* is not completed yet (status: ${verified.status}). Finish checkout and reply *VERIFY PAY ${ref}* again.`,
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
          body: `✅ Added *$${((verified.creditCents || 500) / 100).toFixed(2)}* to your Nexora wallet!\n\n💳 *New Balance:* $${wallet.balanceDollars}`,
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
          body: `⚠️ Could not verify payment: ${err?.message || 'Invalid reference'}`,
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
      statusBanner = `✅ Morning Autopilot is now *${current.enabled ? '🟢 ON' : '⚪ OFF'}* (${current.agentTypes.join(', ') || 'None'}).\n\n`;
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
        statusBanner = `✅ Updated Autopilot! Active: *${current.agentTypes.join(', ') || 'None (Paused)'}*.\n\n`;
      }
    }

    const isOn = (ag: AutopilotAgentType) =>
      current.enabled && current.agentTypes.includes(ag) ? '🟢 ON' : '⚪ OFF';

    return interactiveResult(
      {
        kind: 'list',
        header: 'Morning Autopilot',
        body: `${statusBanner}🤖 *Status:* ${current.enabled ? '🟢 ACTIVE' : '⚪ PAUSED'}  •  *Daily Limit:* ${current.dailyLimit}\n*Active Agents:* ${current.agentTypes.join(', ') || 'None'}\n\nTap *Toggle Settings* below to switch any agent ON or OFF.`,
        buttonLabel: 'Toggle Settings',
        sections: [
          {
            title: 'Master Switch',
            rows: [
              {
                id: 'AP_TOGGLE_ALL',
                title: current.enabled ? 'Pause Autopilot' : 'Enable Autopilot',
                description: current.enabled ? 'Turn all daily runs OFF' : 'Turn daily runs ON',
              },
            ],
          },
          {
            title: 'Agents',
            rows: [
              { id: 'AP_JOB', title: `Jobs (${isOn('JOB_AGENT')})`, description: 'Toggle JOB_AGENT daily applications' },
              { id: 'AP_VISA', title: `Visas (${isOn('VISA_AGENT')})`, description: 'Toggle VISA_AGENT sponsored runs' },
              { id: 'AP_INVESTOR', title: `Investors (${isOn('INVESTOR_AGENT')})`, description: 'Toggle INVESTOR_AGENT VC outreach' },
              { id: 'AP_EDU', title: `Scholarships (${isOn('EDUCATION_AGENT')})`, description: 'Toggle EDUCATION_AGENT matching' },
              { id: 'NAV_MENU', title: 'Main Menu', description: 'Return to Nexora Menu' },
            ],
          },
        ],
      },
      AgentType.RESEARCH_AGENT,
    );
  }

  // ============================================================================
  // Investor Challenge & Conflict Shield (Quick Reply Buttons Every Turn)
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
          body: `🔥 You don't have an Investor Pitch Room yet.\n\nLaunch the *Investor Agent* to generate your Pitch Deck, Business Plan & Pitch Room — or sync your existing Web account!`,
          buttons: [
            { id: 'NAV_AGENT_INVESTOR', title: 'Investor Agent' },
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
          body: '⚠️ Could not start Investor Challenge right now.',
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
        body: [
          `🔥 *Investor Challenge Started — ${room.companyName}*`,
          ``,
          `🎙️ *${turn.partner.name}* (${turn.partner.role}):`,
          turn.question,
          turn.weaknessFlag ? `\n⚠️ *Deck Gap:* ${turn.weaknessFlag}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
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
        return { handled: true, replyText: '⚠️ Could not compute score right now.', routedAgent: AgentType.INVESTOR_AGENT };
      }
      const bd = ev.breakdown;
      return interactiveResult(
        {
          kind: 'buttons',
          header: `IC Audit — ${shortLabel(session.companyName, 44)}`,
          body: [
            `🏆 *Score:* *${ev.score}/100* — ${ev.verdict}`,
            `Market ${bd.market} • Moat ${bd.moat} • Unit Econ ${bd.unitEconomics} • Traction ${bd.traction} • GTM ${bd.gtm}`,
            ``,
            ...(ev.dealKillers || []).slice(0, 4).map((dk) => `⚠️ ${dk}`),
          ].join('\n'),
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
        return { handled: true, replyText: '⚠️ Could not harden Pitch Room right now.', routedAgent: AgentType.INVESTOR_AGENT };
      }
      return interactiveResult(
        {
          kind: 'buttons',
          header: 'Pitch Room Hardened',
          body: [
            `⚡ *Pitch Room Hardened — ${session.companyName}!*`,
            `🏆 *Updated Score:* *${res.newScore}/100*`,
            `✅ Added IC-Hardened Diligence Slide & upgraded your 24/7 AI Founder Twin.`,
            `🔗 ${getPublicWebBaseUrl()}/pitch-room/${res.room.slug}`,
          ].join('\n'),
          buttons: [
            { id: 'INV_UPDATE_DOCS', title: 'Update PDFs' },
            { id: 'APPROVE_SUBMIT:5', title: 'Submit to 5 VCs' },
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

    // Founder's defense -> next AI VC Partner question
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
          body: 'Choose your next step:',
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
        header: shortLabel(`${turn.partner.name} (${turn.partner.role})`, 58),
        body: [
          turn.question,
          turn.weaknessFlag ? `\n⚠️ *Deck Gap:* ${turn.weaknessFlag}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
        footer: `${defensesCount} defense(s) logged • Reply to defend`,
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

    const lines = vcs.map((v) => {
      const ev = evalMap.get(v.name);
      const status = ev?.conflictStatus || 'CLEAR';
      const icon = status === 'HIGH' ? '🚫' : status === 'MEDIUM' ? '⚠️' : '🛡️';
      return `${icon} *${v.name}* — ${ev?.conflictReason || 'Clear to pitch'}`;
    });

    return interactiveResult(
      {
        kind: 'buttons',
        header: `Conflict Shield — ${shortLabel(room.companyName, 36)}`,
        body: lines.join('\n').slice(0, 950),
        footer: 'HIGH-conflict VCs are auto-skipped on submit',
        buttons: [
          { id: 'APPROVE_SUBMIT:5', title: 'Submit Clear VCs' },
          { id: 'INV_CHALLENGE', title: 'Investor Challenge' },
          { id: 'NAV_MENU', title: 'Main Menu' },
        ],
      },
      AgentType.INVESTOR_AGENT,
    );
  }

  // ============================================================================
  // Agent #5 (`MEETING_AGENT`) — Dropdown Face Picker + Native Wizard Buttons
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
        })),
      ...(facesData.stockFaces || []).slice(0, 7).map((f: any) => ({
        faceId: String(f.faceId),
        faceName: String(f.faceName || 'AI Twin'),
        defaultVoiceId: f.defaultVoiceId || null,
        isCustom: false,
      })),
    ].slice(0, 8);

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
      description: f.isCustom ? 'Your custom trained photorealistic avatar' : 'Photorealistic AI Video Agent',
    }));

    return interactiveResult(
      {
        kind: 'list',
        header: 'AI Video Meeting Agent',
        body: `🎥 Send a photorealistic AI twin to Google Meet, Zoom, Teams or a Nexora Room ($${hourlyRate}/hr • Wallet: $${wallet.balanceDollars}).\n\n*Step 1 of 4:* Choose your AI Agent's face from the dropdown below.`,
        footer: 'Unused minutes auto-refund when call ends',
        buttonLabel: 'Choose AI Face',
        sections: [
          { title: 'Available AI Faces', rows: faceRows },
          {
            title: 'Manage Meetings',
            rows: [
              { id: 'MEET_LIST', title: 'My AI Meetings', description: 'View live status & call summaries' },
              { id: 'MEET_CANCEL', title: 'Cancel', description: 'Return to Main Menu' },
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
            body: `Please choose a face from the list (1–${session.faces.length}) or tap Cancel.`,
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
            body: `✅ Selected *${chosen.faceName}*\n🔗 Link: ${session.meetingUrl}\n\nSend a text or 🎙️ voice note with the agenda & talking points for *${chosen.faceName}*.`,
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
          body: `✅ Selected *${chosen.faceName}*!\n\nPaste your *Google Meet, Zoom, or Teams* link — or tap *Instant Nexora Room* below.`,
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
              body: `Paste a valid meeting URL (starting with https://...) or tap *Instant Nexora Room*.`,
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
          body: `✅ ${session.meetingUrl ? 'Meeting link saved!' : 'Instant Nexora Video Room selected!'}\n\nTell *${session.selectedFaceName}* what the meeting is about & what goals to cover (text or 🎙️ voice note).`,
          buttons: [{ id: 'MEET_CANCEL', title: 'Cancel' }],
        },
        AgentType.MEETING_AGENT,
      );
    }

    if (session.step === 'INSTRUCTIONS') {
      if (text.length < 5) {
        return {
          handled: true,
          replyText: `Please share a short brief describing what ${session.selectedFaceName} should cover in the meeting.`,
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
          body: `✅ Agenda saved!\n\nChoose a max call duration below (or reply with any number of minutes 5–240).\n_~$${perMinUsd}/min • Unused minutes auto-refund._`,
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
            body: `Pick a duration below or reply with a number between 5 and 240 minutes.`,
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
          body: [
            `• *Agent:* ${session.selectedFaceName}`,
            `• *Venue:* ${session.meetingUrl || 'Instant Nexora Video Room'}`,
            `• *Duration:* Up to ${mins} min (~$${(estCents / 100).toFixed(2)} max)`,
            `• *Wallet:* $${wallet.balanceDollars}`,
            `• *Agenda:* ${shortLabel(session.instructions || '', 160)}`,
          ].join('\n'),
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
            body: `Ready to dispatch *${session.selectedFaceName}* live?`,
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
            body: [
              `🚀 *${meeting.agentName}* is live!`,
              `• *Meeting ID:* \`${meeting.id}\``,
              `• *Status:* ${meeting.status}`,
              ``,
              `Reply *END MEETING* anytime to wrap up early & auto-refund unused minutes.`,
            ].join('\n'),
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
            body: `⚠️ ${err?.message || 'Insufficient credits or service error'}.`,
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
          body: `🎥 You haven't dispatched any AI Video Meetings yet.`,
          buttons: [
            { id: 'NAV_AGENT_MEETING', title: 'Book AI Agent' },
            { id: 'NAV_MENU', title: 'Main Menu' },
          ],
        },
        AgentType.MEETING_AGENT,
      );
    }

    const lines = meetings.slice(0, 4).map((m: any) => {
      const summary = m.summary ? `\n   _${shortLabel(String(m.summary), 110)}_` : '';
      return `• *${shortLabel(m.title, 34)}* (${m.status})\n   ${m.agentName} • \`${m.id}\`${summary}`;
    });

    return interactiveResult(
      {
        kind: 'buttons',
        header: `Your AI Video Meetings (${meetings.length})`,
        body: lines.join('\n\n').slice(0, 950),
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
          body: `No active or scheduled AI meeting found to end.`,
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
          body: `✅ Ended *${updated.title}* (\`${updated.id}\`).\nStatus: *${updated.status}* — unused minutes automatically refunded!`,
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
          body: `⚠️ ${err?.message || 'Unknown error'}`,
          buttons: [{ id: 'NAV_MENU', title: 'Main Menu' }],
        },
        AgentType.MEETING_AGENT,
      );
    }
  }
}

export const whatsappConciergeService = new WhatsAppConciergeService();
