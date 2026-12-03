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
import {
  getPublicWebBaseUrl,
  whatsappAuthService,
  type ResolvedWhatsAppIdentity,
} from './whatsapp-auth.service';

export interface ConciergeHandlingResult {
  handled: boolean;
  replyText?: string;
  routedAgent?: AgentType;
  /** When set, Orchestrator continues executing the specialist agent with this transformed prompt & agent */
  forwardToAgent?: {
    prompt: string;
    preferredAgent: AgentType;
    maxSubmissions?: number;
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

export class WhatsAppConciergeService {
  private readonly activeSessions = new Map<string, ActiveWhatsAppSession>();
  private readonly pinnedAgentByPhone = new Map<string, AgentType>();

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

  private async buildMainMenuText(
    identity: ResolvedWhatsAppIdentity,
    customerId: string,
    repository: NexoraRepository,
  ): Promise<string> {
    const [wallet, pricing] = await Promise.all([
      repository.getCustomerWallet(customerId, identity.userUid),
      getLivePricingConfig().catch(() => null),
    ]);
    const myRooms = pitchRoomService.listFounderPitchRooms(identity.userUid);
    const myDocs = platformStore
      .getState()
      .supportingDocuments.filter((d) => d.userUid === identity.userUid);

    const statusLine = identity.isWebLinked
      ? `✅ Synced Web Account (${identity.email || identity.userUid})`
      : identity.email
        ? `⚡ Instant Account (${identity.email}) — reply *LOGIN* to sync with Web`
        : `⚡ Instant Account — reply *LOGIN* to sync Web or *EMAIL you@gmail.com*`;

    const hourlyRate = pricing?.tavusHourlyRateUsd ?? 15;

    return [
      `🚀 *Welcome to Nexora AI — Your Autonomous AI Workforce*`,
      ``,
      `${statusLine}`,
      `💳 *Wallet Balance:* $${wallet.balanceDollars}  |  📂 *Vault:* ${myDocs.length} doc(s)  |  📊 *Projects:* ${myRooms.length}`,
      ``,
      `*Choose any of our 5 AI Agents (reply with a number, text naturally, send a 🎙️ voice note, or attach a PDF/photo):*`,
      ``,
      `1️⃣ *AI Job Agent* — Build/tailor your CV & auto-apply to verified jobs`,
      `2️⃣ *Visa & Relocation Agent* — Visa pathways, Relocation Dossier & sponsored roles`,
      `3️⃣ *Investor Agent & Pitch Studio* — 12-Slide Pitch Deck, Business Plan, Pitch Room & 3-Partner AI Investor Challenge`,
      `4️⃣ *Scholarship Agent* — Statement of Purpose, Academic CV & global scholarships`,
      `5️⃣ *Get an AI Video Agent* — Send a photorealistic AI twin to your Google Meet / Zoom / Teams call ($${hourlyRate}/hr)`,
      ``,
      `*Account & Controls:*`,
      `6️⃣ *Wallet & Top Up* (Paystack credits)`,
      `7️⃣ *My Vault, Projects & Morning Autopilot*`,
      `8️⃣ *Login / Sync with Web App*`,
      ``,
      `_Tip: You can reply *MENU* anytime, *CHALLENGE* to stress-test your pitch, or *APPROVE 5* to submit to 5 targets._`,
    ].join('\n');
  }

  /**
   * Evaluates whether an incoming WhatsApp message is a hub command, auth flow,
   * Investor Challenge turn, Meeting Agent wizard step, Wallet/Top-Up command,
   * Autopilot toggle, or numbered agent pick.
   */
  public async handleIncoming(params: {
    identity: ResolvedWhatsAppIdentity;
    customerId: string;
    rawText: string;
    hasMedia: boolean;
    repository: NexoraRepository;
  }): Promise<ConciergeHandlingResult> {
    const { identity, customerId, hasMedia, repository } = params;
    const text = (params.rawText || '').trim();
    const lower = text.toLowerCase();
    const phone = identity.phoneDigits;

    // 0. Global escape / menu commands (always exit wizards cleanly)
    if (
      !hasMedia &&
      /^(?:menu|help|start|hi|hello|hey|0|commands?|home)$/i.test(text)
    ) {
      this.activeSessions.delete(phone);
      return {
        handled: true,
        replyText: await this.buildMainMenuText(identity, customerId, repository),
        routedAgent: AgentType.RESEARCH_AGENT,
      };
    }

    if (!hasMedia && /^(?:cancel|exit|stop|back|quit|done)$/i.test(text)) {
      const hadSession = this.activeSessions.delete(phone);
      if (hadSession) {
        return {
          handled: true,
          replyText: `✅ Exited current mode.\n\nReply *MENU* to see all 5 AI Agents, or just tell me what you'd like to work on next.`,
          routedAgent: AgentType.RESEARCH_AGENT,
        };
      }
    }

    // 1. Account Linking & Login Commands (always available from anywhere)
    const linkCodeMatch = text.match(/^link\s+(nx-[a-z0-9]{4,10})$/i);
    if (linkCodeMatch?.[1]) {
      const res = whatsappAuthService.redeemWebLinkCode(phone, linkCodeMatch[1]);
      if (!res.ok) {
        return { handled: true, replyText: `⚠️ ${res.error}`, routedAgent: AgentType.RESEARCH_AGENT };
      }
      const wallet = await repository.getCustomerWallet(customerId, res.identity.userUid);
      const myRooms = pitchRoomService.listFounderPitchRooms(res.identity.userUid);
      const myDocs = platformStore
        .getState()
        .supportingDocuments.filter((d) => d.userUid === res.identity.userUid);
      return {
        handled: true,
        replyText: [
          `✅ *WhatsApp Successfully Linked to Your Nexora Account!*`,
          ``,
          `👤 *Account:* ${res.identity.displayName || 'Nexora Member'} (${res.identity.email || res.identity.userUid})`,
          `💳 *Synced Wallet:* $${wallet.balanceDollars}`,
          `📂 *Supporting Docs:* ${myDocs.length} file(s)`,
          `📊 *Investor Projects:* ${myRooms.length} Pitch Room(s)`,
          ``,
          `Everything you do on WhatsApp and Web is now 100% synced in real time. Reply *MENU* to choose an AI Agent!`,
        ].join('\n'),
        routedAgent: AgentType.RESEARCH_AGENT,
      };
    }

    const emailOtpReqMatch = text.match(/^(?:login|signin|sign\s+in|link)\s+([^\s@]+@[^\s@]+\.[^\s@]+)$/i);
    if (emailOtpReqMatch?.[1]) {
      const res = await whatsappAuthService.requestEmailOtp(phone, emailOtpReqMatch[1]);
      if (!res.ok) {
        return { handled: true, replyText: `⚠️ ${res.error}`, routedAgent: AgentType.RESEARCH_AGENT };
      }
      return {
        handled: true,
        replyText: [
          `📧 *6-Digit Verification Code Sent!*`,
          ``,
          `We emailed a 6-digit code to *${res.email}*.`,
          `Reply here with: *VERIFY 123456* (replacing with your code) within 10 minutes to verify & sync your account without leaving WhatsApp.`,
        ].join('\n'),
        routedAgent: AgentType.RESEARCH_AGENT,
      };
    }

    const verifyOtpMatch = text.match(/^verify\s+(\d{6})$/i);
    if (verifyOtpMatch?.[1]) {
      const res = await whatsappAuthService.verifyEmailOtp(phone, verifyOtpMatch[1]);
      if (!res.ok) {
        return { handled: true, replyText: `⚠️ ${res.error}`, routedAgent: AgentType.RESEARCH_AGENT };
      }
      const wallet = await repository.getCustomerWallet(customerId, res.identity.userUid);
      return {
        handled: true,
        replyText: res.matchedWebAccount
          ? [
              `✅ *Email Verified & Existing Nexora Web Account Linked!*`,
              `📧 ${res.identity.email}`,
              `💳 *Synced Wallet:* $${wallet.balanceDollars}`,
              ``,
              `Your Web wallet, CVs, Pitch Rooms, and Tasks are now active right here on WhatsApp. Reply *MENU* to begin!`,
            ].join('\n')
          : [
              `✅ *Email Verified!*`,
              `📧 *Active Email:* ${res.identity.email}`,
              `💳 *Wallet:* $${wallet.balanceDollars}`,
              ``,
              `All autonomous applications & investor pitches will use your verified email. Reply *MENU* to start!`,
            ].join('\n'),
        routedAgent: AgentType.RESEARCH_AGENT,
      };
    }

    const setEmailMatch = text.match(/^(?:email|set\s+email)\s+([^\s@]+@[^\s@]+\.[^\s@]+)$/i);
    if (setEmailMatch?.[1]) {
      const updated = whatsappAuthService.updateProfileForPhone(phone, { email: setEmailMatch[1] });
      return {
        handled: true,
        replyText: `✅ Saved your email (*${updated.email}*). Nexora AI will use this email for your applications, pitch decks, and receipts.\n\nWant to sync an existing Web account? Reply *LOGIN ${updated.email}* for a 6-digit verification code, or *LOGIN* for a 1-tap browser sign-in.`,
        routedAgent: AgentType.RESEARCH_AGENT,
      };
    }

    if (!hasMedia && /^(?:login|signin|sign\s+in|link|sync|account|8)$/i.test(text)) {
      const magic = whatsappAuthService.createMagicLoginLink(phone);
      return {
        handled: true,
        replyText: [
          `🔐 *Login & Sync Your Nexora AI Account*`,
          ``,
          identity.isWebLinked
            ? `✅ Currently synced with: *${identity.email || identity.userUid}*`
            : `Link your WhatsApp to your Nexora Web account so your Wallet, CVs, Pitch Rooms, and Tasks stay 100% synced:`,
          ``,
          `*Option 1 — 1-Tap Sign In (Google or Email):*`,
          magic.url,
          `_(Expires in 10 minutes — tap, sign in, and you'll get an instant confirmation right here!)_`,
          ``,
          `*Option 2 — Stay Inside WhatsApp (Email OTP):*`,
          `Reply: *LOGIN your@email.com*`,
          ``,
          `*Option 3 — Already logged in on Web?*`,
          `Click *Connect WhatsApp* in the Nexora Web sidebar to get a *LINK NX-XXXX* code.`,
        ].join('\n'),
        routedAgent: AgentType.RESEARCH_AGENT,
      };
    }

    // 2. Wallet & Paystack Top-Up (`WALLET`, `BALANCE`, `TOPUP`, `TOPUP 2`, `VERIFY PAY <ref>`, `6`)
    if (!hasMedia && /^(?:wallet|balance|credits?|6)$/i.test(text)) {
      const [wallet, pricing] = await Promise.all([
        repository.getCustomerWallet(customerId, identity.userUid),
        getLivePricingConfig().catch(() => null),
      ]);
      const subCost = pricing?.jobAgentPerSubmissionUsd ?? 1.0;
      const hourlyRate = pricing?.tavusHourlyRateUsd ?? 15;
      return {
        handled: true,
        replyText: [
          `💳 *Your Unified Nexora AI Wallet*`,
          ``,
          `• *Available Balance:* $${wallet.balanceDollars}`,
          `• *Account:* ${identity.isWebLinked ? `Web-Synced (${identity.email || identity.userUid})` : 'Instant WhatsApp Account'}`,
          `• *Autonomous Submissions:* ~$${subCost.toFixed(2)}/submission`,
          `• *Live AI Video Meeting Agent:* $${hourlyRate}/hour (billed per minute)`,
          ``,
          `Reply *TOPUP* to add credits instantly via Paystack, or *MENU* to pick an agent.`,
        ].join('\n'),
        routedAgent: AgentType.RESEARCH_AGENT,
      };
    }

    const topupPickMatch = text.match(/^top\s*-?up(?:\s+(\d+))?$/i);
    if (!hasMedia && topupPickMatch) {
      const packages = paystackService.getPackages();
      const pickNum = topupPickMatch[1] ? Number(topupPickMatch[1]) : 0;

      if (!pickNum) {
        const pkgLines = packages.map((p, idx) => {
          const charge = paystackService.computePaystackChargeAmount(p.creditCents);
          const localStr =
            charge.currency === 'USD'
              ? `$${p.creditDollars}`
              : `${charge.currency} ${(charge.amountSubunits / 100).toFixed(0)} ($${p.creditDollars} credit)`;
          return `${idx + 1}️⃣ *${p.name}* — ${localStr}\n   _${p.submissionsEstimate}_${p.popular ? ' ⭐' : ''}`;
        });
        return {
          handled: true,
          replyText: [
            `💳 *Top Up Your Nexora AI Credits (Paystack)*`,
            ``,
            ...pkgLines,
            ``,
            `Reply *TOPUP 1* through *TOPUP ${packages.length}* to get your secure 1-tap Paystack checkout link!`,
          ].join('\n'),
          routedAgent: AgentType.RESEARCH_AGENT,
        };
      }

      const chosen = packages[pickNum - 1];
      if (!chosen) {
        return {
          handled: true,
          replyText: `Please pick a package between *TOPUP 1* and *TOPUP ${packages.length}*.`,
          routedAgent: AgentType.RESEARCH_AGENT,
        };
      }

      const checkoutEmail = identity.email || `wa_${phone}@nexora.ai`;
      if (!paystackService.isConfigured()) {
        return {
          handled: true,
          replyText: `⚠️ Paystack checkout is currently in setup mode on the server. You can also top up via the web app: ${getPublicWebBaseUrl()}/app`,
          routedAgent: AgentType.RESEARCH_AGENT,
        };
      }

      try {
        const init = await paystackService.initializeTransaction({
          customerId,
          email: checkoutEmail,
          packageId: chosen.id,
          callbackUrl: `${getPublicWebBaseUrl()}/app?waTopupRef=1`,
        });
        return {
          handled: true,
          replyText: [
            `💳 *Paystack Checkout Ready — ${chosen.name} ($${chosen.creditDollars})*`,
            ``,
            `Tap to pay securely:`,
            init.authorizationUrl,
            ``,
            `After paying, your wallet updates automatically — or reply *VERIFY PAY ${init.reference}* to credit immediately!`,
          ].join('\n'),
          routedAgent: AgentType.RESEARCH_AGENT,
        };
      } catch (err: any) {
        return {
          handled: true,
          replyText: `⚠️ Could not start Paystack checkout: ${err?.message || 'Unknown error'}. Try again or visit ${getPublicWebBaseUrl()}/app`,
          routedAgent: AgentType.RESEARCH_AGENT,
        };
      }
    }

    const verifyPayMatch = text.match(/^verify\s+pay\s+([a-z0-9_-]+)$/i);
    if (!hasMedia && verifyPayMatch?.[1]) {
      try {
        const verified = await paystackService.verifyTransaction(verifyPayMatch[1]);
        if (!verified.paid) {
          return {
            handled: true,
            replyText: `⏳ Payment *${verifyPayMatch[1]}* is not completed yet (status: ${verified.status}). Complete checkout and reply *VERIFY PAY ${verifyPayMatch[1]}* again.`,
            routedAgent: AgentType.RESEARCH_AGENT,
          };
        }
        const wallet = await repository.addWalletCredits(
          customerId,
          verified.creditCents || 500,
          verifyPayMatch[1],
          identity.userUid,
        );
        return {
          handled: true,
          replyText: `✅ *Payment Confirmed!* Added $${((verified.creditCents || 500) / 100).toFixed(2)} to your Nexora wallet.\n\n💳 *New Balance:* $${wallet.balanceDollars}\n\nReply *MENU* to put your agents to work!`,
          routedAgent: AgentType.RESEARCH_AGENT,
        };
      } catch (err: any) {
        return {
          handled: true,
          replyText: `⚠️ Could not verify payment: ${err?.message || 'Invalid reference'}`,
          routedAgent: AgentType.RESEARCH_AGENT,
        };
      }
    }

    // 3. Vault, Projects & Morning Autopilot (`DOCS`, `VAULT`, `PROJECTS`, `AUTOPILOT`, `7`)
    if (!hasMedia && /^(?:docs|documents?|vault|projects?|7)$/i.test(text)) {
      const myDocs = platformStore
        .getState()
        .supportingDocuments.filter((d) => d.userUid === identity.userUid);
      const myRooms = pitchRoomService.listFounderPitchRooms(identity.userUid);
      const ap = await autopilotService.getAutopilotConfig(identity.userUid).catch(() => null);
      const webBase = getPublicWebBaseUrl();

      const docLines =
        myDocs.length > 0
          ? myDocs.slice(0, 8).map((d) => `• *${d.label}* (${d.agentType}): ${d.fileName}`)
          : ['• _No documents yet — attach a CV, Business Plan, or Transcript right here!_'];

      const roomLines =
        myRooms.length > 0
          ? myRooms.slice(0, 4).map(
              (r) =>
                `• *${r.companyName}* (${r.targetRaise}) — Score: ${r.icEvaluation ? `${r.icEvaluation.score}/100` : 'Unscored'}\n  Pitch Room: ${webBase}/pitch-room/${r.slug}`,
            )
          : ['• _No Pitch Rooms yet — reply 3 to build your Pitch Deck & Pitch Room._'];

      const apLine = ap
        ? `${ap.enabled ? '🟢 ON' : '⚪ OFF'} (Active agents: ${ap.agentTypes.join(', ') || 'None'} • Daily limit: ${ap.dailyLimit})`
        : '⚪ OFF';

      return {
        handled: true,
        replyText: [
          `📂 *Your Nexora Vault, Projects & Autopilot*`,
          ``,
          `*Supporting Documents (${myDocs.length}):*`,
          ...docLines,
          ``,
          `*Your Investor Pitch Rooms (${myRooms.length}):*`,
          ...roomLines,
          ``,
          `🤖 *Morning Autopilot:* ${apLine}`,
          `Reply *AUTOPILOT* to toggle agents ON/OFF, *CHALLENGE* to stress-test your pitch, or *MENU* to switch agents.`,
        ].join('\n'),
        routedAgent: AgentType.RESEARCH_AGENT,
      };
    }

    const autopilotMatch = text.match(/^autopilot(?:\s+(.+))?$/i);
    if (!hasMedia && autopilotMatch) {
      const arg = (autopilotMatch[1] || '').trim().toLowerCase();
      const current = await autopilotService.getAutopilotConfig(identity.userUid);

      if (!arg) {
        const check = (ag: AutopilotAgentType) =>
          current.enabled && current.agentTypes.includes(ag) ? '🟢 ON' : '⚪ OFF';
        return {
          handled: true,
          replyText: [
            `🤖 *Morning Autopilot Settings*`,
            `Overall: ${current.enabled ? '🟢 ACTIVE' : '⚪ PAUSED'} • Daily limit: ${current.dailyLimit} targets ($${(current.costPerSubmissionCents / 100).toFixed(2)}/each)`,
            ``,
            `• *Jobs:* ${check('JOB_AGENT')}`,
            `• *Visas:* ${check('VISA_AGENT')}`,
            `• *Investors:* ${check('INVESTOR_AGENT')}`,
            `• *Scholarships:* ${check('EDUCATION_AGENT')}`,
            ``,
            `*Commands:*`,
            `• *AUTOPILOT ON* or *AUTOPILOT OFF*`,
            `• *AUTOPILOT JOBS* / *VISAS* / *INVESTORS* / *SCHOLARSHIPS* (toggles that agent)`,
          ].join('\n'),
          routedAgent: AgentType.RESEARCH_AGENT,
        };
      }

      if (arg === 'on' || arg === 'off') {
        const updated = await autopilotService.updateAutopilotConfig(identity.userUid, {
          enabled: arg === 'on',
          status: arg === 'on' ? 'ACTIVE' : 'PAUSED',
        });
        return {
          handled: true,
          replyText: `✅ Morning Autopilot is now *${updated.enabled ? '🟢 ON' : '⚪ OFF'}* (Agents: ${updated.agentTypes.join(', ') || 'None'}).`,
          routedAgent: AgentType.RESEARCH_AGENT,
        };
      }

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
        const updated = await autopilotService.updateAutopilotConfig(identity.userUid, {
          enabled: nextList.length > 0,
          status: nextList.length > 0 ? 'ACTIVE' : 'PAUSED',
          agentTypes: nextList,
        });
        return {
          handled: true,
          replyText: `✅ Updated Morning Autopilot! Active agents: *${updated.agentTypes.join(', ') || 'None (Paused)'}*.`,
          routedAgent: AgentType.RESEARCH_AGENT,
        };
      }
    }

    // 4. Active Interactive Session Handling (Investor Challenge OR Meeting Agent Wizard)
    const activeSession = this.getSession(phone);

    if (activeSession?.kind === 'INVESTOR_CHALLENGE') {
      return this.handleInvestorChallengeTurn(activeSession, identity, text);
    }

    if (activeSession?.kind === 'MEETING_WIZARD') {
      return this.handleMeetingWizardTurn(activeSession, identity, customerId, text, repository);
    }

    // 5. Investor Challenge / Pitch Studio Trigger Commands from Main Chat
    if (
      !hasMedia &&
      /^(?:challenge|investor\s+challenge|grill|pitch\s+studio|mock\s+panel|score|harden|conflict\s+shield|update\s+docs?)$/i.test(
        text,
      )
    ) {
      const myRooms = pitchRoomService.listFounderPitchRooms(identity.userUid);
      const room = myRooms[0];
      if (!room) {
        return {
          handled: true,
          replyText: [
            `🔥 *Investor Challenge & Pitch Studio*`,
            ``,
            `You don't have an Investor Pitch Room in your account yet.`,
            `Reply *3* (or tell me your startup name, industry, stage, target raise & what you're building) and I'll generate your *12-Slide Pitch Deck PDF*, *Business Plan PDF*, and *Interactive AI Pitch Room* first!`,
            ``,
            `_Already created one on Web? Reply *LOGIN* to sync your Web account!_`,
          ].join('\n'),
          routedAgent: AgentType.INVESTOR_AGENT,
        };
      }

      const session: ActiveInvestorChallengeSession = {
        kind: 'INVESTOR_CHALLENGE',
        pitchRoomId: room.id,
        companyName: room.companyName,
        partnerIdx: 0,
        history: [],
        updatedAtMs: Date.now(),
      };

      if (/^conflict\s+shield$/i.test(text)) {
        return this.runConflictShieldForWhatsApp(room);
      }

      this.activeSessions.set(phone, session);
      if (/^(?:score|harden|update\s+docs?)$/i.test(text)) {
        return this.handleInvestorChallengeTurn(session, identity, text);
      }

      // Start the 3-Partner AI Investor Challenge immediately!
      const turn = await pitchRoomService.runIcGrillTurn({
        pitchRoomId: room.id,
        partnerIndex: 0,
        history: [],
      });
      if (!turn) {
        this.activeSessions.delete(phone);
        return { handled: true, replyText: '⚠️ Could not start Investor Challenge right now.', routedAgent: AgentType.INVESTOR_AGENT };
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

      return {
        handled: true,
        replyText: [
          `🔥 *Investor Challenge Started — ${room.companyName}*`,
          `_3 AI VC Partners will stress-test your pitch before you email real investors._`,
          ``,
          `🎙️ *${turn.partner.name}* (${turn.partner.role}):`,
          turn.question,
          turn.weaknessFlag ? `\n⚠️ *Deck Gap Flagged:* ${turn.weaknessFlag}` : '',
          ``,
          `_Reply with your defense (text or 🎙️ voice note)!_`,
          `_Commands anytime: *SCORE* (0–100 audit) • *HARDEN* (upgrade AI Twin) • *UPDATE DOCS* (regenerate PDFs) • *EXIT*_`,
        ]
          .filter(Boolean)
          .join('\n'),
        routedAgent: AgentType.INVESTOR_AGENT,
      };
    }

    // 6. Agent #5 (`MEETING_AGENT`) — Start Wizard or Manage Meetings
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

    // 7. Quick Numbered Agent Switches (`1`, `2`, `3`, `4`)
    if (!hasMedia && text === '1') {
      this.pinnedAgentByPhone.set(phone, AgentType.JOB_AGENT);
      whatsappAuthService.updateProfileForPhone(phone, { preferredAgent: AgentType.JOB_AGENT });
      return {
        handled: true,
        replyText: [
          `💼 *AI Job Agent Active*`,
          ``,
          `Send me your *CV (PDF, DOCX, or even a photo of your printed CV)* along with your target role & country — OR just send a text / 🎙️ voice note saying *"I don't have a CV"* and I'll interview you and build a recruiter-ready ATS CV PDF!`,
          ``,
          `_Example: "Find Senior Software Developer jobs in South Africa or Remote. My email is you@gmail.com"_`,
        ].join('\n'),
        routedAgent: AgentType.JOB_AGENT,
      };
    }

    if (!hasMedia && text === '2') {
      this.pinnedAgentByPhone.set(phone, AgentType.VISA_AGENT);
      whatsappAuthService.updateProfileForPhone(phone, { preferredAgent: AgentType.VISA_AGENT });
      return {
        handled: true,
        replyText: [
          `✈️ *Visa & Relocation Agent Active*`,
          ``,
          `Tell me your *target country, profession, qualifications, and email* (or attach your CV / send a 🎙️ voice note).`,
          `I'll build your *Relocation & Visa Pathway Dossier PDF* + *International CV PDF* right here, then apply to verified visa-sponsored employers & relocation portals once you approve!`,
          ``,
          `_Example: "Help me relocate from South Africa to Germany as a Mechanical Engineer. Email: you@gmail.com"_`,
        ].join('\n'),
        routedAgent: AgentType.VISA_AGENT,
      };
    }

    if (!hasMedia && text === '3') {
      this.pinnedAgentByPhone.set(phone, AgentType.INVESTOR_AGENT);
      whatsappAuthService.updateProfileForPhone(phone, { preferredAgent: AgentType.INVESTOR_AGENT });
      const myRooms = pitchRoomService.listFounderPitchRooms(identity.userUid);
      const existingHint =
        myRooms.length > 0
          ? `\n\n📊 *Your Active Project:* ${myRooms[0].companyName} (${myRooms[0].targetRaise})\n• Reply *CHALLENGE* to start the 3-Partner AI Investor Challenge\n• Reply *CONFLICT SHIELD* to scan VCs for portfolio conflicts\n• Reply *UPDATE DOCS* to regenerate updated PDFs`
          : '';
      return {
        handled: true,
        replyText: [
          `📈 *Investor Agent & Pitch Studio Active*`,
          ``,
          `Attach your *Business Plan / Pitch Deck PDF* OR tell me (text or 🎙️ voice note):`,
          `• Startup Name & Industry`,
          `• Funding Stage & Target Raise (e.g. Seed, $500k)`,
          `• Target Investor Region`,
          `• What your product solves & current traction`,
          `• Your email address`,
          ``,
          `I'll generate your *12-Slide Pitch Deck PDF*, *Business Plan PDF*, and *Interactive AI Pitch Room* — all delivered right here on WhatsApp!${existingHint}`,
        ].join('\n'),
        routedAgent: AgentType.INVESTOR_AGENT,
      };
    }

    if (!hasMedia && text === '4') {
      this.pinnedAgentByPhone.set(phone, AgentType.EDUCATION_AGENT);
      whatsappAuthService.updateProfileForPhone(phone, { preferredAgent: AgentType.EDUCATION_AGENT });
      return {
        handled: true,
        replyText: [
          `🎓 *Scholarship Agent Active*`,
          ``,
          `Attach your *Academic Transcript / CV* OR share (text or 🎙️ voice note):`,
          `• Study Level (Bachelor's / Master's / PhD)`,
          `• Field of Study & Target Country`,
          `• Academic Background / GPA & Email`,
          ``,
          `I'll generate your *Statement of Purpose PDF* & *Academic CV PDF*, send them here for review, and apply to matched scholarships once you approve!`,
        ].join('\n'),
        routedAgent: AgentType.EDUCATION_AGENT,
      };
    }

    // 8. Parse explicit submission count in WhatsApp approvals (e.g. "APPROVE 5", "SUBMIT 10", "APPLY 3")
    const approveCountMatch = text.match(/^(?:approve|approved|submit|apply|proceed)\s+(\d{1,2})$/i);
    if (!hasMedia && approveCountMatch?.[1]) {
      const count = Math.max(1, Math.min(50, Number(approveCountMatch[1])));
      const pinned = this.pinnedAgentByPhone.get(phone) || (identity.preferredAgent as AgentType | undefined);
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

    return { handled: false };
  }

  private async handleInvestorChallengeTurn(
    session: ActiveInvestorChallengeSession,
    identity: ResolvedWhatsAppIdentity,
    text: string,
  ): Promise<ConciergeHandlingResult> {
    const phone = identity.phoneDigits;
    session.updatedAtMs = Date.now();

    // SCORE -> Run 0-100 Fundability Audit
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
      return {
        handled: true,
        replyText: [
          `📊 *IC Fundability Audit — ${session.companyName}*`,
          `🏆 *Score:* *${ev.score}/100* — ${ev.verdict}`,
          ``,
          `• Market: ${bd.market}/100`,
          `• Moat: ${bd.moat}/100`,
          `• Unit Economics: ${bd.unitEconomics}/100`,
          `• Traction: ${bd.traction}/100`,
          `• GTM: ${bd.gtm}/100`,
          ``,
          `*Top Deal-Killers to Patch:*`,
          ...(ev.dealKillers || []).slice(0, 5).map((dk) => `⚠️ ${dk}`),
          ``,
          `Reply *HARDEN* to auto-harden your Pitch Room & AI Twin, *UPDATE DOCS* to regenerate your Pitch Deck & Business Plan PDFs, or keep answering to defend!`,
        ].join('\n'),
        routedAgent: AgentType.INVESTOR_AGENT,
      };
    }

    // HARDEN -> 1-Click Auto-Harden Pitch Room & AI Twin
    if (/^harden$/i.test(text)) {
      const defenses = session.history
        .filter((h) => h.role === 'founder')
        .map((h) => h.content)
        .join('\n');
      const res = await pitchRoomService.autoHardenPitchRoom(session.pitchRoomId, defenses || undefined);
      if (!res) {
        return { handled: true, replyText: '⚠️ Could not harden Pitch Room right now.', routedAgent: AgentType.INVESTOR_AGENT };
      }
      return {
        handled: true,
        replyText: [
          `⚡ *Pitch Room Hardened — ${session.companyName}!*`,
          `🏆 *Updated Score:* *${res.newScore}/100*`,
          `✅ Added an IC-Hardened Diligence Slide and upgraded your 24/7 AI Founder Twin knowledge base.`,
          `🔗 Live Pitch Room: ${getPublicWebBaseUrl()}/pitch-room/${res.room.slug}`,
          ``,
          `Reply *UPDATE DOCS* to regenerate your Pitch Deck PDF & Business Plan PDF with all your new defenses, or *EXIT* when finished!`,
        ].join('\n'),
        routedAgent: AgentType.INVESTOR_AGENT,
      };
    }

    // UPDATE DOCS -> Exit challenge & hand straight to INVESTOR_AGENT [UPDATE_INVESTOR_DOCUMENTS]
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

    // Otherwise treat text as the founder's defense -> advance to next AI VC Partner!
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
      return {
        handled: true,
        replyText: '⚠️ Partner panel paused. Reply *SCORE*, *HARDEN*, *UPDATE DOCS*, or *EXIT*.',
        routedAgent: AgentType.INVESTOR_AGENT,
      };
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
    return {
      handled: true,
      replyText: [
        `🎙️ *${turn.partner.name}* (${turn.partner.role}):`,
        turn.question,
        turn.weaknessFlag ? `\n⚠️ *Deck Gap Flagged:* ${turn.weaknessFlag}` : '',
        ``,
        `_${defensesCount} defense(s) logged • Reply to defend, or send *SCORE* / *HARDEN* / *UPDATE DOCS* / *EXIT*._`,
      ]
        .filter(Boolean)
        .join('\n'),
      routedAgent: AgentType.INVESTOR_AGENT,
    };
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
      const icon = status === 'HIGH' ? '🚫 BLOCKED' : status === 'MEDIUM' ? '⚠️ OVERLAP' : '🛡️ CLEAR';
      return `${icon} *${v.name}* (${v.checkSizeOrBenefit || v.category})\n   _${ev?.conflictReason || 'Clear to pitch'}_`;
    });

    return {
      handled: true,
      replyText: [
        `🛡️ *Competitor Conflict Shield — ${room.companyName}*`,
        ``,
        ...lines,
        ``,
        `_When you reply *APPROVE 5*, Nexora automatically skips HIGH-conflict VCs and sends tailored per-VC Pitch Room links!_`,
      ].join('\n'),
      routedAgent: AgentType.INVESTOR_AGENT,
    };
  }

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
      ...(facesData.stockFaces || []).slice(0, 6).map((f: any) => ({
        faceId: String(f.faceId),
        faceName: String(f.faceName || 'AI Twin'),
        defaultVoiceId: f.defaultVoiceId || null,
        isCustom: false,
      })),
    ].slice(0, 8);

    // Check if the user already pasted a meeting URL in their initial message!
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
    const faceLines = combinedFaces.map((f, idx) => `${idx + 1}️⃣ *${f.faceName}*`);

    return {
      handled: true,
      replyText: [
        `🎥 *Get an AI Video Meeting Agent* ($${hourlyRate}/hr • Wallet: $${wallet.balanceDollars})`,
        ``,
        `Your photorealistic AI twin joins Google Meet, Zoom, Microsoft Teams, or a Nexora Video Room live on video & voice, speaks naturally on your behalf, and sends you the full transcript & summary right here!`,
        ``,
        `*Step 1 of 4 — Choose your AI Agent's Face (reply with a number):*`,
        ...faceLines,
        ``,
        `_Other commands: *MY MEETINGS* • *END MEETING* • *CANCEL*_`,
      ].join('\n'),
      routedAgent: AgentType.MEETING_AGENT,
    };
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
        return {
          handled: true,
          replyText: `Please reply with a number from *1* to *${session.faces.length}* to select your AI Agent's face (or *CANCEL*).`,
          routedAgent: AgentType.MEETING_AGENT,
        };
      }
      session.selectedFaceId = chosen.faceId;
      session.selectedFaceName = chosen.faceName;
      session.selectedVoiceId = chosen.defaultVoiceId || undefined;

      if (session.meetingUrl) {
        session.step = 'INSTRUCTIONS';
        return {
          handled: true,
          replyText: [
            `✅ Selected *${chosen.faceName}*!`,
            `🔗 Detected meeting link: ${session.meetingUrl}`,
            ``,
            `*Step 3 of 4 — What should ${chosen.faceName} say & accomplish in this meeting?*`,
            `Type or send a 🎙️ voice note with the agenda, talking points, or pitch brief.`,
          ].join('\n'),
          routedAgent: AgentType.MEETING_AGENT,
        };
      }

      session.step = 'MEETING_URL';
      return {
        handled: true,
        replyText: [
          `✅ Selected *${chosen.faceName}*!`,
          ``,
          `*Step 2 of 4 — Send your Meeting Link:*`,
          `Paste your *Google Meet*, *Zoom*, or *Microsoft Teams* link — OR reply *NEW ROOM* to spin up an instant Nexora Live Video Room!`,
        ].join('\n'),
        routedAgent: AgentType.MEETING_AGENT,
      };
    }

    if (session.step === 'MEETING_URL') {
      if (/^(?:new\s*room|nexora\s*room|instant|create\s*room)$/i.test(text)) {
        session.meetingUrl = '';
      } else {
        const urlMatch = text.match(/https?:\/\/[^\s]+/i);
        if (!urlMatch) {
          return {
            handled: true,
            replyText: `Please paste a valid meeting link (starting with https://...) OR reply *NEW ROOM* to create an instant Nexora Video Room.`,
            routedAgent: AgentType.MEETING_AGENT,
          };
        }
        session.meetingUrl = urlMatch[0];
      }

      session.step = 'INSTRUCTIONS';
      return {
        handled: true,
        replyText: [
          `✅ ${session.meetingUrl ? `Meeting link saved: ${session.meetingUrl}` : 'Instant Nexora Video Room selected!'}`,
          ``,
          `*Step 3 of 4 — Brief your AI Agent (${session.selectedFaceName}):*`,
          `Tell ${session.selectedFaceName} what this meeting is about, who they represent, and what goals/questions to cover (text or 🎙️ voice note).`,
        ].join('\n'),
        routedAgent: AgentType.MEETING_AGENT,
      };
    }

    if (session.step === 'INSTRUCTIONS') {
      if (text.length < 5) {
        return {
          handled: true,
          replyText: `Please share at least a short sentence describing what ${session.selectedFaceName} should cover in the meeting.`,
          routedAgent: AgentType.MEETING_AGENT,
        };
      }
      session.instructions = text;
      session.title = text.slice(0, 65);
      session.step = 'DURATION';
      const pricing = await getLivePricingConfig().catch(() => null);
      const perMinUsd = ((pricing?.tavusHourlyRateUsd ?? 15) / 60).toFixed(2);
      return {
        handled: true,
        replyText: [
          `✅ Agenda saved!`,
          ``,
          `*Step 4 of 4 — Max Call Duration (minutes):*`,
          `Reply with a number between *5* and *120* (e.g. *15*, *30*, or *60*).`,
          `_Rate: ~$${perMinUsd}/min • Unused minutes are automatically refunded when the call ends early!_`,
        ].join('\n'),
        routedAgent: AgentType.MEETING_AGENT,
      };
    }

    if (session.step === 'DURATION') {
      const mins = Number(text.replace(/\D/g, ''));
      if (!mins || mins < 5 || mins > 240) {
        return {
          handled: true,
          replyText: `Please enter a valid duration between *5* and *240* minutes (e.g. *15* or *30*).`,
          routedAgent: AgentType.MEETING_AGENT,
        };
      }
      session.durationMinutes = mins;
      session.step = 'CONFIRM';
      const pricing = await getLivePricingConfig().catch(() => null);
      const hourlyCents = Math.round((pricing?.tavusHourlyRateUsd ?? 15) * 100);
      const estCents = Math.max(50, Math.round((hourlyCents * mins) / 60));
      const wallet = await repository.getCustomerWallet(customerId, identity.userUid);

      return {
        handled: true,
        replyText: [
          `🎥 *Confirm AI Video Agent Dispatch*`,
          ``,
          `• *Agent:* ${session.selectedFaceName}`,
          `• *Venue:* ${session.meetingUrl || 'Instant Nexora Live Video Room'}`,
          `• *Max Duration:* ${mins} minutes`,
          `• *Estimated Max Cost:* $${(estCents / 100).toFixed(2)} (Wallet: $${wallet.balanceDollars})`,
          `• *Agenda:* ${session.instructions?.slice(0, 180)}`,
          ``,
          `Reply *DISPATCH* to launch ${session.selectedFaceName} live now, or *CANCEL* to abort!`,
        ].join('\n'),
        routedAgent: AgentType.MEETING_AGENT,
      };
    }

    if (session.step === 'CONFIRM') {
      if (!/^(?:dispatch|yes|confirm|go|launch|start)$/i.test(text)) {
        return {
          handled: true,
          replyText: `Reply *DISPATCH* to send *${session.selectedFaceName}* into the meeting now, or *CANCEL* to abort.`,
          routedAgent: AgentType.MEETING_AGENT,
        };
      }

      const userEmail = identity.email || `wa_${phone}@nexora.ai`;
      try {
        const wallet = await repository.getCustomerWallet(customerId, identity.userUid);
        // Sync unified wallet into hireAgentService before booking so WhatsApp/Web credits match 1:1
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
        return {
          handled: true,
          replyText: [
            `🚀 *AI Video Agent Dispatched Live!*`,
            ``,
            `• *Agent:* ${meeting.agentName}`,
            `• *Meeting ID:* \`${meeting.id}\``,
            `• *Status:* ${meeting.status}`,
            `• *Join / Room Link:* ${roomLink}`,
            ``,
            `Reply *MY MEETINGS* anytime for live status & transcript, or *END MEETING ${meeting.id}* to wrap up early & refund unused minutes!`,
          ].join('\n'),
          routedAgent: AgentType.MEETING_AGENT,
        };
      } catch (err: any) {
        this.activeSessions.delete(phone);
        return {
          handled: true,
          replyText: `⚠️ Could not dispatch AI Video Agent: ${err?.message || 'Insufficient credits or service error'}.\n\nReply *TOPUP* to add credits or *MENU* to continue.`,
          routedAgent: AgentType.MEETING_AGENT,
        };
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
      return {
        handled: true,
        replyText: `🎥 You haven't dispatched any AI Video Meetings yet.\n\nReply *5* to send an AI Video Agent into Google Meet, Zoom, Teams, or a Nexora Video Room!`,
        routedAgent: AgentType.MEETING_AGENT,
      };
    }

    const lines = meetings.slice(0, 5).map((m: any) => {
      const link = m.tavusConversationUrl || m.meetingUrl || '';
      const summary = m.summary ? `\n   📝 ${String(m.summary).slice(0, 180)}` : '';
      return `• *${m.title}* (${m.status})\n   Agent: ${m.agentName} • ID: \`${m.id}\`${link ? `\n   Link: ${link}` : ''}${summary}`;
    });

    return {
      handled: true,
      replyText: [
        `🎥 *Your AI Video Meetings (${meetings.length})*`,
        ``,
        ...lines,
        ``,
        `Reply *END MEETING <id>* to end a live session & refund unused minutes, or *5* to book a new agent!`,
      ].join('\n'),
      routedAgent: AgentType.MEETING_AGENT,
    };
  }

  private async endMeetingForWhatsApp(
    identity: ResolvedWhatsAppIdentity,
    meetingId?: string,
  ): Promise<ConciergeHandlingResult> {
    const dash = await hireAgentService.getDashboard({ userUid: identity.userUid });
    const target = meetingId
      ? (dash.meetings || []).find((m: any) => m.id === meetingId)
      : (dash.meetings || []).find((m: any) => m.status === 'LIVE' || m.status === 'DISPATCHING' || m.status === 'SCHEDULED');

    if (!target) {
      return {
        handled: true,
        replyText: `No active or scheduled AI meeting found to end. Reply *MY MEETINGS* to check your sessions.`,
        routedAgent: AgentType.MEETING_AGENT,
      };
    }

    try {
      const updated = await hireAgentService.endOrCancelMeeting(identity.userUid, target.id);
      return {
        handled: true,
        replyText: `✅ Ended meeting *${updated.title}* (\`${updated.id}\`).\nStatus: *${updated.status}* — any unused minutes have been automatically refunded to your wallet!`,
        routedAgent: AgentType.MEETING_AGENT,
      };
    } catch (err: any) {
      return {
        handled: true,
        replyText: `⚠️ Could not end meeting: ${err?.message || 'Unknown error'}`,
        routedAgent: AgentType.MEETING_AGENT,
      };
    }
  }
}

export const whatsappConciergeService = new WhatsAppConciergeService();
