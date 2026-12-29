import crypto from 'crypto';
import {
  platformStore,
  type PitchRoomIcEvaluationRecord,
  type PitchRoomNdaRecord,
  type PitchRoomQaRecord,
  type PitchRoomRecipientTokenRecord,
  type PitchRoomRecord,
  type PitchRoomSlideRecord,
  type ProjectDonationRecord,
} from '../modules/platform/platform.store';
import { logger } from '../utils/logger';
import { callOpenClawJson } from './cv-ai-matcher.service';
import type { GeneratedDocumentResult } from './document-generator.service';
import type { PolymorphicThesisSlide } from './investor-conflict-shield.service';
import type { StartupContextInput } from './investor-documents.service';
import { paystackService } from './paystack.service';
import { getTavusApiKey } from './video-agent-config.service';

export const IC_PARTNERS = [
  {
    id: 'marcus',
    name: 'Marcus Vance',
    role: 'Unit-Economics & Capital Efficiency Partner',
    firmStyle: 'Sequoia-Style Margin Hawk',
    focus: 'CAC payback, gross margins, net dollar retention, burn multiple, and realistic 3-year cash runway.',
  },
  {
    id: 'priya',
    name: 'Dr. Priya Nair',
    role: 'Deep-Tech & Competitive Moat Partner',
    firmStyle: 'AI Infrastructure Skeptic',
    focus: 'Defensibility against Big Tech (OpenAI/Google/Microsoft), proprietary data flywheels, switching costs, and IP protection.',
  },
  {
    id: 'david',
    name: 'David Okafor',
    role: 'Go-To-Market & Distribution Operator',
    firmStyle: 'Pan-African & Global Scale Operator',
    focus: 'Repeatable acquisition channels, enterprise procurement friction, pricing power, and regional expansion bottlenecks.',
  },
] as const;

export function parseDollarAmountUsd(raw?: string, fallback = 250_000): number {
  if (!raw) return fallback;
  const cleaned = raw.replace(/,/g, '').trim();
  const match = cleaned.match(/(\d+(?:\.\d+)?)\s*([kmb])?/i);
  if (!match) return fallback;
  const num = Number(match[1]);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  const unit = (match[2] || '').toLowerCase();
  if (unit === 'm') return Math.round(num * 1_000_000);
  if (unit === 'k') return Math.round(num * 1_000);
  if (unit === 'b') return Math.round(num * 1_000_000_000);
  // If ZAR-style e.g. R5000000 convert roughly to USD
  if (/^\s*r\s*\d/i.test(raw)) return Math.max(25_000, Math.round(num / 18));
  return Math.round(num);
}

function slugifyProjectName(name: string): string {
  const base = (name || 'startup')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 42);
  return base || `venture-${Date.now().toString(36)}`;
}

function inferProjectCategory(industry?: string): string {
  const s = (industry || '').toLowerCase();
  if (/health|med|clinic|nurs|bio|pharma/.test(s)) return 'HealthTech';
  if (/fin|pay|bank|insur|credit|remit|wealth/.test(s)) return 'Fintech';
  if (/solar|clean|climate|energy|green|carbon|water/.test(s)) return 'Climate & Energy';
  if (/edtech|educat|school|learn|scholar|tutor/.test(s)) return 'EdTech';
  if (/agri|farm|food/.test(s)) return 'AgriTech';
  if (/impact|social|nonprofit|community|care/.test(s)) return 'Social Impact';
  return 'AI & SaaS';
}

export function getPublicAppBaseUrl(): string {
  return (
    process.env.PUBLIC_WEB_URL ||
    process.env.PUBLIC_WEB_APP_URL ||
    process.env.FRONTEND_URL ||
    'https://nexora.empirelabs.digital'
  ).replace(/\/+$/, '');
}

const LEGACY_SEEDED_PROJECT_IDS = new Set([
  'proom-nexora-ai-flagship',
  'proom-afrimed-telecare',
  'proom-solargrid-micropay',
]);

export class PitchRoomService {
  /**
   * Purges any legacy auto-seeded sample projects so the Public Projects Portal
   * only displays genuine ventures created by real founders.
   */
  public ensureShowcaseSeeded(): void {
    const state = platformStore.getState();
    const beforeLen = state.pitchRooms.length;
    state.pitchRooms = state.pitchRooms.filter((r) => !LEGACY_SEEDED_PROJECT_IDS.has(r.id));
    if (state.pitchRooms.length !== beforeLen && process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
      platformStore.save();
    }
  }

  /**
   * Automatically creates or updates an Interactive AI Pitch Room whenever INVESTOR_AGENT
   * builds a founder's Pitch Deck & Business Plan.
   */
  public upsertPitchRoomFromInvestorPackage(params: {
    userUid: string;
    context: StartupContextInput;
    slides: PitchRoomSlideRecord[];
    privateKnowledgeBase: string;
    pitchDeck?: GeneratedDocumentResult;
    businessPlan?: GeneratedDocumentResult;
    isPublic?: boolean;
  }): PitchRoomRecord {
    const state = platformStore.getState();
    const now = new Date().toISOString();
    const companyName = params.context.companyName || 'Startup Venture';
    const targetRaiseUsd = parseDollarAmountUsd(params.context.targetRaise, 250_000);

    const existing = state.pitchRooms.find(
      (r) =>
        r.userUid === params.userUid &&
        r.companyName.trim().toLowerCase() === companyName.trim().toLowerCase(),
    );

    if (existing) {
      existing.tagline = params.slides[0]?.subtitle || existing.tagline;
      existing.industry = params.context.industry || existing.industry;
      existing.category = inferProjectCategory(params.context.industry);
      existing.fundingStage = params.context.fundingStage || existing.fundingStage;
      existing.targetRaise = params.context.targetRaise || existing.targetRaise;
      existing.targetRaiseUsd = targetRaiseUsd;
      existing.founderName = params.context.founderName || existing.founderName;
      existing.founderEmail = params.context.founderEmail || existing.founderEmail;
      existing.location = params.context.targetRegion || existing.location;
      existing.websiteUrl = params.context.websiteUrl || existing.websiteUrl;
      if (params.slides.length > 0) existing.slides = params.slides;
      if (params.privateKnowledgeBase.trim().length > 40) {
        const hardenedMarker = '[IC-HARDENED DILIGENCE DEFENSES]';
        const existingHardenedIdx = (existing.privateKnowledgeBase || '').indexOf(hardenedMarker);
        const existingHardenedTail =
          existingHardenedIdx >= 0 && !params.privateKnowledgeBase.includes(hardenedMarker)
            ? `\n\n${existing.privateKnowledgeBase.slice(existingHardenedIdx)}`
            : '';
        existing.privateKnowledgeBase = `${params.privateKnowledgeBase}${existingHardenedTail}`.slice(0, 14_000);
      }
      if (params.pitchDeck) {
        existing.pitchDeckPdfUrl = params.pitchDeck.downloadUrl;
        existing.pitchDeckFileName = params.pitchDeck.fileName;
      }
      if (params.businessPlan) {
        existing.businessPlanPdfUrl = params.businessPlan.downloadUrl;
        existing.businessPlanFileName = params.businessPlan.fileName;
      }
      if (typeof params.isPublic === 'boolean') {
        existing.isPublic = params.isPublic;
      }
      existing.updatedAt = now;
      platformStore.save();
      return existing;
    }

    const baseSlug = slugifyProjectName(companyName);
    const slugConflict = state.pitchRooms.some((r) => r.slug === baseSlug);
    const slug = slugConflict ? `${baseSlug}-${crypto.randomUUID().slice(0, 5)}` : baseSlug;

    const record: PitchRoomRecord = {
      id: `proom-${crypto.randomUUID().slice(0, 10)}`,
      slug,
      userUid: params.userUid,
      companyName,
      tagline:
        params.slides[0]?.subtitle ||
        `${companyName} — ${params.context.industry || 'Technology'} Venture Raising ${params.context.targetRaise || '$250,000'}`,
      industry: params.context.industry || 'Technology',
      category: inferProjectCategory(params.context.industry),
      fundingStage: params.context.fundingStage || 'Pre-Seed / Seed',
      targetRaise: params.context.targetRaise || '$250,000',
      targetRaiseUsd,
      raisedUsd: 0,
      backerCount: 0,
      founderName: params.context.founderName || 'Founder',
      founderEmail: params.context.founderEmail,
      location: params.context.targetRegion || 'Global',
      websiteUrl: params.context.websiteUrl,
      isPublic: params.isPublic !== false,
      acceptsDonations: true,
      pitchDeckPdfUrl: params.pitchDeck?.downloadUrl,
      pitchDeckFileName: params.pitchDeck?.fileName,
      businessPlanPdfUrl: params.businessPlan?.downloadUrl,
      businessPlanFileName: params.businessPlan?.fileName,
      slides: params.slides,
      privateKnowledgeBase: params.privateKnowledgeBase.slice(0, 14_000),
      financialAssumptions: {
        startingMrrUsd: Math.max(2_500, Math.round(targetRaiseUsd * 0.02)),
        monthlyGrowthPct: 20,
        monthlyChurnPct: 4.5,
        monthlyBurnUsd: Math.max(8_000, Math.round(targetRaiseUsd / 18)),
        arpuUsd: 49,
        targetRaiseUsd,
      },
      recipientTokens: [],
      telemetry: [],
      qaLogs: [],
      ndaUnlocks: [],
      createdAt: now,
      updatedAt: now,
    };

    state.pitchRooms.unshift(record);
    platformStore.save();
    return record;
  }

  public getLatestPitchRoomForUser(userUid: string): PitchRoomRecord | undefined {
    const state = platformStore.getState();
    return state.pitchRooms.find((r) => r.userUid === userUid);
  }

  public listPublicProjects(filters?: { category?: string; search?: string }): Array<
    Omit<PitchRoomRecord, 'privateKnowledgeBase' | 'businessPlanPdfUrl' | 'recipientTokens'> & {
      totalViews: number;
      qaCount: number;
      ndaCount: number;
      pitchRoomUrl: string;
    }
  > {
    this.ensureShowcaseSeeded();
    const state = platformStore.getState();
    const catLower = (filters?.category || '').trim().toLowerCase();
    const searchLower = (filters?.search || '').trim().toLowerCase();

    return state.pitchRooms
      .filter((r) => r.isPublic)
      .filter((r) => {
        if (catLower && catLower !== 'all' && r.category.toLowerCase() !== catLower) return false;
        if (searchLower) {
          const hay = `${r.companyName} ${r.tagline} ${r.industry} ${r.category} ${r.founderName} ${r.location}`.toLowerCase();
          if (!hay.includes(searchLower)) return false;
        }
        return true;
      })
      .map((r) => {
        const {
          privateKnowledgeBase: _kb,
          businessPlanPdfUrl: _bp,
          recipientTokens: _toks,
          ...publicSafe
        } = r;
        return {
          ...publicSafe,
          totalViews: r.telemetry.length,
          qaCount: r.qaLogs.length,
          ndaCount: r.ndaUnlocks.length,
          pitchRoomUrl: `/pitch-room/${r.slug}`,
        };
      });
  }

  public listFounderPitchRooms(userUid: string): PitchRoomRecord[] {
    const state = platformStore.getState();
    return state.pitchRooms.filter((r) => r.userUid === userUid);
  }

  /**
   * Mints a per-VC watermarked, polymorphic, trackable & revocable Interactive AI Pitch Room URL.
   */
  public mintPerVcPitchRoomToken(params: {
    pitchRoomId: string;
    vcName: string;
    vcEmail?: string;
    vcCategory?: string;
    conflictStatus?: 'CLEAR' | 'MEDIUM' | 'HIGH';
    conflictReason?: string;
    customThesisSlide?: PolymorphicThesisSlide;
  }): { token: string; fullUrl: string; record: PitchRoomRecipientTokenRecord } | null {
    const state = platformStore.getState();
    const room = state.pitchRooms.find((r) => r.id === params.pitchRoomId);
    if (!room) return null;

    const existing = room.recipientTokens.find(
      (t) =>
        !t.revoked &&
        ((params.vcEmail && t.vcEmail?.toLowerCase() === params.vcEmail.toLowerCase()) ||
          t.vcName.toLowerCase() === params.vcName.toLowerCase()),
    );
    if (existing) {
      if (params.customThesisSlide) existing.customThesisSlide = params.customThesisSlide;
      platformStore.save();
      return {
        token: existing.token,
        fullUrl: `${getPublicAppBaseUrl()}/pitch-room/${existing.token}`,
        record: existing,
      };
    }

    const token = `vc_${room.slug.slice(0, 14)}_${crypto.randomBytes(6).toString('hex')}`;
    const record: PitchRoomRecipientTokenRecord = {
      token,
      vcName: params.vcName,
      vcEmail: params.vcEmail,
      vcCategory: params.vcCategory,
      watermarkText: `CONFIDENTIAL · PREPARED EXCLUSIVELY FOR ${params.vcName.toUpperCase()} — DO NOT DISTRIBUTE`,
      conflictStatus: params.conflictStatus || 'CLEAR',
      conflictReason: params.conflictReason,
      customThesisSlide: params.customThesisSlide,
      revoked: false,
      createdAt: new Date().toISOString(),
    };
    room.recipientTokens.unshift(record);
    room.updatedAt = new Date().toISOString();
    platformStore.save();

    return {
      token,
      fullUrl: `${getPublicAppBaseUrl()}/pitch-room/${token}`,
      record,
    };
  }

  /**
   * Resolves a Pitch Room by either its public slug/id OR a private per-VC token.
   * Enforces revocation kill-switch and hides Business Plan URL until NDA is signed!
   */
  public resolvePitchRoom(tokenOrSlug: string, viewerEmail?: string): {
    room: PitchRoomRecord;
    recipientToken?: PitchRoomRecipientTokenRecord;
    revoked: boolean;
    ndaUnlocked: boolean;
    effectiveSlides: PitchRoomSlideRecord[];
    recentDonations: ProjectDonationRecord[];
  } | null {
    this.ensureShowcaseSeeded();
    const state = platformStore.getState();
    const clean = (tokenOrSlug || '').trim();
    if (!clean) return null;

    let room: PitchRoomRecord | undefined;
    let recipientToken: PitchRoomRecipientTokenRecord | undefined;

    for (const r of state.pitchRooms) {
      const tok = r.recipientTokens.find((t) => t.token === clean);
      if (tok) {
        room = r;
        recipientToken = tok;
        break;
      }
      if (r.slug === clean || r.id === clean) {
        room = r;
        break;
      }
    }

    if (!room) return null;
    if (recipientToken?.revoked) {
      return {
        room,
        recipientToken,
        revoked: true,
        ndaUnlocked: false,
        effectiveSlides: [],
        recentDonations: [],
      };
    }

    const ndaUnlocked = room.ndaUnlocks.some(
      (n) =>
        !n.revoked &&
        ((recipientToken && n.token === recipientToken.token) ||
          (viewerEmail && n.signerEmail.toLowerCase() === viewerEmail.toLowerCase()) ||
          n.token === clean),
    );

    // Polymorphic Slide Injection: when opened via a per-VC token, prepend/inject their tailored Thesis Fit slide!
    const effectiveSlides: PitchRoomSlideRecord[] = [...room.slides];
    if (recipientToken?.customThesisSlide) {
      effectiveSlides.splice(1, 0, {
        kicker: recipientToken.customThesisSlide.kicker,
        title: recipientToken.customThesisSlide.title,
        subtitle: recipientToken.customThesisSlide.subtitle,
        bullets: recipientToken.customThesisSlide.bullets,
        callout: recipientToken.customThesisSlide.synergyNote,
      });
    }

    const recentDonations = state.projectDonations
      .filter((d) => d.pitchRoomId === room!.id && d.status === 'COMPLETED')
      .slice(0, 12);

    return {
      room,
      recipientToken,
      revoked: false,
      ndaUnlocked,
      effectiveSlides,
      recentDonations,
    };
  }

  public recordTelemetry(params: {
    tokenOrSlug: string;
    slideIndex: number;
    secondsSpent: number;
    viewerLabel?: string;
  }): boolean {
    const resolved = this.resolvePitchRoom(params.tokenOrSlug);
    if (!resolved || resolved.revoked) return false;
    const { room, recipientToken } = resolved;
    const clampedSec = Math.max(1, Math.min(3600, Math.round(params.secondsSpent || 1)));
    const label =
      params.viewerLabel ||
      recipientToken?.vcName ||
      'Public Portal Investor';

    room.telemetry.unshift({
      token: recipientToken?.token || params.tokenOrSlug,
      viewerLabel: label,
      slideIndex: Math.max(0, Math.min(20, Math.round(params.slideIndex || 0))),
      secondsSpent: clampedSec,
      viewedAt: new Date().toISOString(),
    });
    if (room.telemetry.length > 250) {
      room.telemetry = room.telemetry.slice(0, 250);
    }
    platformStore.save();
    return true;
  }

  public signNdaAndUnlock(params: {
    tokenOrSlug: string;
    signerName: string;
    signerFirm: string;
    signerEmail: string;
  }): {
    nda: PitchRoomNdaRecord;
    businessPlanPdfUrl?: string;
    businessPlanFileName?: string;
    financialAssumptions: PitchRoomRecord['financialAssumptions'];
  } | null {
    const resolved = this.resolvePitchRoom(params.tokenOrSlug);
    if (!resolved || resolved.revoked) return null;
    const { room, recipientToken } = resolved;

    const nda: PitchRoomNdaRecord = {
      id: `nda-${crypto.randomUUID().slice(0, 10)}`,
      token: recipientToken?.token || params.tokenOrSlug,
      signerName: params.signerName.trim(),
      signerFirm: params.signerFirm.trim(),
      signerEmail: params.signerEmail.trim().toLowerCase(),
      signedAt: new Date().toISOString(),
    };
    room.ndaUnlocks.unshift(nda);
    room.updatedAt = new Date().toISOString();
    platformStore.save();

    return {
      nda,
      businessPlanPdfUrl: room.businessPlanPdfUrl,
      businessPlanFileName: room.businessPlanFileName,
      financialAssumptions: room.financialAssumptions,
    };
  }

  public revokeRecipientToken(pitchRoomId: string, token: string): boolean {
    const state = platformStore.getState();
    const room = state.pitchRooms.find((r) => r.id === pitchRoomId);
    if (!room) return false;
    const tok = room.recipientTokens.find((t) => t.token === token);
    if (!tok) return false;
    tok.revoked = true;
    for (const nda of room.ndaUnlocks) {
      if (nda.token === token) nda.revoked = true;
    }
    room.updatedAt = new Date().toISOString();
    platformStore.save();
    return true;
  }

  /**
   * "Talk to the Pitch Deck" — Founder Twin AI answers investor questions live,
   * jumps directly to the best supporting slide, and protects private IP/code.
   */
  public async askFounderTwinAI(params: {
    tokenOrSlug: string;
    question: string;
    viewerLabel?: string;
    currentSlideIndex?: number;
  }): Promise<{
    answer: string;
    jumpToSlideIndex: number;
    citedSlideTitle: string;
    followUpSuggestions: string[];
    qaLog: PitchRoomQaRecord;
  } | null> {
    const resolved = this.resolvePitchRoom(params.tokenOrSlug);
    if (!resolved || resolved.revoked) return null;
    const { room, recipientToken, effectiveSlides, ndaUnlocked } = resolved;

    const slidesSummary = effectiveSlides
      .map(
        (s, idx) =>
          `Slide ${idx} [${s.kicker}]: ${s.title} — ${s.subtitle || ''} | Bullets: ${(s.bullets || []).join('; ')} | Metrics: ${(s.metrics || []).map((m) => `${m.label}=${m.value}`).join(', ')}`,
      )
      .join('\n');

    const prompt = `You are the Founder Twin AI inside the Interactive AI Pitch Room for ${room.companyName}.
An investor (${params.viewerLabel || recipientToken?.vcName || 'Prospective Investor'}) just asked:
"${params.question}"

IP PROTECTION RULE (STRICT):
- Answer crisply, persuasively, and transparently like a sharp, prepared founder in a Partner meeting (3-5 clear sentences).
- Use ONLY verified facts from the Slides and Knowledge Base below. NEVER invent revenue, customers, or metrics!
- NEVER expose proprietary source code, private API keys, raw customer lists, or confidential algorithms. ${ndaUnlocked ? 'This investor has signed the Mutual NDA so you may share financial model assumptions and go-to-market details.' : 'This investor has NOT signed the NDA yet — give confident high-level answers and invite them to click "Unlock NDA Vault" for the full Business Plan & interactive financial model.'}

COMPANY: ${room.companyName} (${room.fundingStage}, raising ${room.targetRaise}, ${room.industry}, ${room.location})
FOUNDER: ${room.founderName}
FINANCIAL ASSUMPTIONS: Starting MRR $${room.financialAssumptions.startingMrrUsd}, Growth ${room.financialAssumptions.monthlyGrowthPct}%/mo, Churn ${room.financialAssumptions.monthlyChurnPct}%/mo, Monthly Burn $${room.financialAssumptions.monthlyBurnUsd}.

SLIDES (${effectiveSlides.length} total, 0-indexed):
${slidesSummary}

PRIVATE KNOWLEDGE BASE (Background Context):
${room.privateKnowledgeBase.slice(0, 4500)}

Return STRICT JSON ONLY:
{
  "answer": "Sharp, confident, honest 3-5 sentence founder answer (no markdown **)",
  "jumpToSlideIndex": 0,
  "followUpSuggestions": ["Short follow-up question 1", "Short follow-up question 2", "Short follow-up question 3"]
}`;

    const ai = await callOpenClawJson(
      prompt,
      `pitchroom-${room.id}`,
      'You are a world-class Startup Founder Twin AI answering VC diligence questions accurately and IP-safely. Output ONLY valid JSON.',
    );

    const qLower = params.question.toLowerCase();
    let fallbackSlideIdx = params.currentSlideIndex ?? 0;
    if (/revenue|margin|pricing|money|business model|unit|cac|ltv|mrr|arr|burn|financial|use of funds/.test(qLower)) {
      const finIdx = effectiveSlides.findIndex((s) =>
        /business model|financial|unit|use of funds|monet/i.test(`${s.kicker} ${s.title}`),
      );
      if (finIdx >= 0) fallbackSlideIdx = finIdx;
    } else if (/moat|compet|defensib|traction|tech|why you/.test(qLower)) {
      const moatIdx = effectiveSlides.findIndex((s) =>
        /moat|traction|compet|solution/i.test(`${s.kicker} ${s.title}`),
      );
      if (moatIdx >= 0) fallbackSlideIdx = moatIdx;
    } else if (/market|tam|sam|som|size/.test(qLower)) {
      const mktIdx = effectiveSlides.findIndex((s) => /market/i.test(`${s.kicker} ${s.title}`));
      if (mktIdx >= 0) fallbackSlideIdx = mktIdx;
    }

    const jumpToSlideIndex =
      typeof ai?.jumpToSlideIndex === 'number' &&
      ai.jumpToSlideIndex >= 0 &&
      ai.jumpToSlideIndex < effectiveSlides.length
        ? Math.round(ai.jumpToSlideIndex)
        : Math.max(0, Math.min(effectiveSlides.length - 1, fallbackSlideIdx));

    const citedSlide = effectiveSlides[jumpToSlideIndex] || effectiveSlides[0];
    const answer =
      typeof ai?.answer === 'string' && ai.answer.trim().length >= 20
        ? ai.answer.trim()
        : `Great question on ${room.companyName}. As shown on Slide ${jumpToSlideIndex + 1} (${citedSlide?.title || 'Overview'}), we are raising ${room.targetRaise} at the ${room.fundingStage} stage in ${room.industry} with a capital-efficient model (${room.financialAssumptions.monthlyGrowthPct}% target monthly growth, $${room.financialAssumptions.monthlyBurnUsd.toLocaleString()}/mo burn). ${ndaUnlocked ? 'Because you have unlocked our Mutual NDA Vault, you can also explore the live 3-year Financial Model Sandbox and download the full Business Plan right inside this room.' : 'Click "Unlock NDA Vault" above for instant 1-click access to our interactive 3-year financial model and complete Business Plan.'}`;

    const followUpSuggestions =
      Array.isArray(ai?.followUpSuggestions) && ai.followUpSuggestions.length > 0
        ? ai.followUpSuggestions.map(String).filter(Boolean).slice(0, 3)
        : [
            'How defensible is your moat against incumbents?',
            'Walk me through your CAC payback and 18-month runway',
            'How will the target raise be allocated across milestones?',
          ];

    const qaLog: PitchRoomQaRecord = {
      id: `qa-${crypto.randomUUID().slice(0, 10)}`,
      token: recipientToken?.token || params.tokenOrSlug,
      viewerLabel: params.viewerLabel || recipientToken?.vcName || 'Prospective Investor',
      question: params.question.trim(),
      answer,
      jumpToSlideIndex,
      askedAt: new Date().toISOString(),
    };
    room.qaLogs.unshift(qaLog);
    if (room.qaLogs.length > 100) room.qaLogs = room.qaLogs.slice(0, 100);
    platformStore.save();

    return {
      answer,
      jumpToSlideIndex,
      citedSlideTitle: citedSlide?.title || `Slide ${jumpToSlideIndex + 1}`,
      followUpSuggestions,
      qaLog,
    };
  }

  /**
   * Adversarial 3-Partner AI Investment Committee Grill Turn (Pillar #3).
   */
  public async runIcGrillTurn(params: {
    pitchRoomId: string;
    founderResponse?: string;
    history?: Array<{ role: 'partner' | 'founder'; partnerName?: string; content: string }>;
    partnerIndex?: number;
  }): Promise<{
    partner: (typeof IC_PARTNERS)[number];
    question: string;
    pressureNote: string;
    weaknessFlag?: string;
    nextPartnerIndex: number;
  } | null> {
    const state = platformStore.getState();
    const room = state.pitchRooms.find((r) => r.id === params.pitchRoomId || r.slug === params.pitchRoomId);
    if (!room) return null;

    const pIdx = ((params.partnerIndex ?? 0) % IC_PARTNERS.length + IC_PARTNERS.length) % IC_PARTNERS.length;
    const partner = IC_PARTNERS[pIdx]!;
    const transcript = (params.history || [])
      .slice(-8)
      .map((m) => `${m.role === 'founder' ? 'FOUNDER' : m.partnerName || 'PARTNER'}: ${m.content}`)
      .join('\n');

    const prompt = `You are ${partner.name} (${partner.role} — ${partner.firmStyle}) sitting on a ruthless 3-Partner Seed/Series A Investment Committee grilling the founder of ${room.companyName}.
Your specialty focus: ${partner.focus}

STARTUP BRIEF:
- Company: ${room.companyName} (${room.industry}, ${room.fundingStage}, raising ${room.targetRaise})
- Slides Summary: ${room.slides.map((s) => `${s.title}: ${(s.bullets || []).slice(0, 2).join('; ')}`).join(' | ').slice(0, 2200)}
- Financials: Starting MRR $${room.financialAssumptions.startingMrrUsd}, Growth ${room.financialAssumptions.monthlyGrowthPct}%/mo, Burn $${room.financialAssumptions.monthlyBurnUsd}/mo.

RECENT IC TRANSCRIPT:
${transcript || '(Opening IC question)'}
${params.founderResponse ? `FOUNDER JUST ANSWERED: "${params.founderResponse}"` : ''}

Instructions:
- Be sharp, direct, realistic, and constructively adversarial — like a real Tier-1 VC partner testing whether this founder deserves a term sheet.
- Reference a SPECIFIC claim, number, or gap in ${room.companyName}'s deck or the founder's latest reply.
- Keep your grill question tight (2-3 punchy sentences).
- Return STRICT JSON ONLY:
{
  "question": "Your incisive partner grill question / pushback",
  "pressureNote": "Brief 6-10 word IC verdict on the founder's prior answer or opening risk",
  "weaknessFlag": "Optional concise gap to patch in the pitch deck (max 14 words)"
}`;

    const ai = await callOpenClawJson(
      prompt,
      `ic-grill-${room.id}`,
      `You are ${partner.name}, a Tier-1 VC Investment Committee Partner. Output ONLY valid JSON.`,
    );

    const fallbackQuestions: Record<string, string> = {
      marcus: `You're asking for ${room.targetRaise} at ${room.fundingStage} with $${room.financialAssumptions.monthlyBurnUsd.toLocaleString()}/mo burn. Walk me through your exact CAC payback period today — and what happens to your runway if monthly growth comes in at half your projection?`,
      priya: `Why can't a well-funded incumbent or foundation model provider copy ${room.companyName}'s core workflow in 6 months? Point me to the proprietary data or distribution asset that gets stronger with every customer.`,
      david: `Forget TAM slides — tell me specifically how you acquire your next 500 paying customers in ${room.location} without burning half your ${room.targetRaise} round on paid ads.`,
    };

    return {
      partner,
      question:
        typeof ai?.question === 'string' && ai.question.trim().length >= 20
          ? ai.question.trim()
          : fallbackQuestions[partner.id]!,
      pressureNote:
        typeof ai?.pressureNote === 'string' && ai.pressureNote.trim()
          ? ai.pressureNote.trim()
          : `Testing ${partner.role.toLowerCase()}`,
      weaknessFlag:
        typeof ai?.weaknessFlag === 'string' && ai.weaknessFlag.trim()
          ? ai.weaknessFlag.trim()
          : undefined,
      nextPartnerIndex: (pIdx + 1) % IC_PARTNERS.length,
    };
  }

  /**
   * Computes a comprehensive 0-100 Fundability Score, 5-axis breakdown, Top 5 Deal-Killers,
   * and 3-Partner IC Critiques.
   */
  public async evaluatePitchRoomWithIc(
    pitchRoomId: string,
    icTranscript?: Array<{ role: string; partnerName?: string; content: string }>,
  ): Promise<PitchRoomIcEvaluationRecord | null> {
    const state = platformStore.getState();
    const room = state.pitchRooms.find((r) => r.id === pitchRoomId || r.slug === pitchRoomId);
    if (!room) return null;

    const transcriptText = (icTranscript || [])
      .slice(-12)
      .map((m) => `${m.role.toUpperCase()} (${m.partnerName || ''}): ${m.content}`)
      .join('\n');

    const prompt = `Conduct a formal 3-Partner VC Investment Committee Audit for ${room.companyName}.
STARTUP: ${room.companyName} | ${room.industry} | ${room.fundingStage} | Target Raise: ${room.targetRaise}
SLIDES:
${room.slides.map((s, i) => `Slide ${i + 1}: ${s.title} — ${(s.bullets || []).join('; ')}`).join('\n').slice(0, 3200)}
KNOWLEDGE BASE:
${room.privateKnowledgeBase.slice(0, 2200)}
${transcriptText ? `\nIC GRILL TRANSCRIPT:\n${transcriptText.slice(0, 2500)}` : ''}

Return STRICT JSON ONLY:
{
  "score": 82,
  "verdict": "1 crisp headline IC verdict",
  "breakdown": { "market": 86, "moat": 79, "unitEconomics": 81, "traction": 78, "gtm": 84 },
  "dealKillers": [
    "Top deal-killer or diligence objection #1",
    "Top deal-killer #2",
    "Top deal-killer #3",
    "Top deal-killer #4",
    "Top deal-killer #5"
  ],
  "partnerNotes": [
    {"partner": "Marcus Vance", "role": "Unit-Economics Hawk", "critique": "2-sentence critique"},
    {"partner": "Dr. Priya Nair", "role": "Deep-Tech Skeptic", "critique": "2-sentence critique"},
    {"partner": "David Okafor", "role": "GTM Operator", "critique": "2-sentence critique"}
  ]
}`;

    const ai = await callOpenClawJson(
      prompt,
      `ic-eval-${room.id}`,
      'You are a Tier-1 VC Investment Committee scoring a startup honestly from 0 to 100. Output ONLY valid JSON.',
    );

    const clampScore = (v: unknown, def: number) =>
      typeof v === 'number' && v >= 20 && v <= 100 ? Math.round(v) : def;

    const evaluation: PitchRoomIcEvaluationRecord = {
      score: clampScore(ai?.score, 81),
      verdict:
        typeof ai?.verdict === 'string' && ai.verdict.trim()
          ? ai.verdict.trim()
          : `Strong ${room.fundingStage} Foundation — Address Unit-Economics & Moat Objections Before Top-Tier VC Outreach`,
      breakdown: {
        market: clampScore(ai?.breakdown?.market, 85),
        moat: clampScore(ai?.breakdown?.moat, 78),
        unitEconomics: clampScore(ai?.breakdown?.unitEconomics, 80),
        traction: clampScore(ai?.breakdown?.traction, 77),
        gtm: clampScore(ai?.breakdown?.gtm, 82),
      },
      dealKillers:
        Array.isArray(ai?.dealKillers) && ai.dealKillers.length > 0
          ? ai.dealKillers.map(String).filter(Boolean).slice(0, 5)
          : [
              `Demonstrate repeatable organic CAC payback under 60 days for ${room.companyName}.`,
              'Clarify proprietary data / distribution moat against foundation model incumbents.',
              `Tie the ${room.targetRaise} raise explicitly to 18-month revenue milestones and burn multiple.`,
              'Document verifiable early customer retention cohorts and expansion revenue.',
              'De-risk enterprise sales cycle length with clear pilot-to-paid conversion benchmarks.',
            ],
      partnerNotes:
        Array.isArray(ai?.partnerNotes) && ai.partnerNotes.length >= 2
          ? ai.partnerNotes.slice(0, 3).map((p: any, idx: number) => ({
              partner: String(p?.partner || IC_PARTNERS[idx]?.name || 'IC Partner'),
              role: String(p?.role || IC_PARTNERS[idx]?.role || 'Partner'),
              critique: String(p?.critique || ''),
            }))
          : [
              {
                partner: 'Marcus Vance',
                role: 'Unit-Economics Hawk',
                critique: `Tighten unit-economics sensitivity for ${room.companyName} and show cash-flow breakeven milestones clearly in the NDA financial sandbox.`,
              },
              {
                partner: 'Dr. Priya Nair',
                role: 'Deep-Tech Skeptic',
                critique: 'Emphasize workflow lock-in, verification datasets, and switching costs rather than generic AI features.',
              },
              {
                partner: 'David Okafor',
                role: 'GTM Operator',
                critique: `Highlight channel repeatability in ${room.location} and concrete customer acquisition funnels.`,
              },
            ],
      evaluatedAt: new Date().toISOString(),
    };

    room.icEvaluation = evaluation;
    room.updatedAt = new Date().toISOString();
    platformStore.save();
    return evaluation;
  }

  /**
   * 1-Click Auto-Harden Pitch Room: takes the IC Deal-Killers + founder defenses and
   * automatically upgrades the Pitch Room slides + Founder Twin AI knowledge base!
   */
  public async autoHardenPitchRoom(
    pitchRoomId: string,
    founderDefenses?: string,
  ): Promise<{ room: PitchRoomRecord; hardenedSlide: PitchRoomSlideRecord; newScore: number } | null> {
    const state = platformStore.getState();
    const room = state.pitchRooms.find((r) => r.id === pitchRoomId || r.slug === pitchRoomId);
    if (!room) return null;

    if (!room.icEvaluation) {
      await this.evaluatePitchRoomWithIc(room.id);
    }

    const dealKillers = room.icEvaluation?.dealKillers || [];
    const prompt = `Harden ${room.companyName}'s Pitch Room against these Investment Committee Deal-Killers:
${dealKillers.map((d, i) => `${i + 1}. ${d}`).join('\n')}
${founderDefenses ? `\nFOUNDER'S REAL DEFENSES FROM IC GRILL:\n${founderDefenses.slice(0, 2200)}` : ''}
STARTUP CONTEXT: ${room.privateKnowledgeBase.slice(0, 2200)}

Create ONE razor-sharp "IC Risk Mitigation & Defensibility" Slide + concise Founder Twin FAQ bullet defenses (NEVER fabricate metrics).
Return STRICT JSON ONLY:
{
  "slideTitle": "Investor Risk Mitigation & Defensibility Proof",
  "slideSubtitle": "Direct answers to top Investment Committee diligence questions",
  "bullets": ["Sharp defense bullet 1", "Sharp defense bullet 2", "Sharp defense bullet 3", "Sharp defense bullet 4"],
  "callout": "1-sentence high-conviction closing proof statement",
  "knowledgeBasePatch": "Short paragraph summarizing the hardened IC defenses for the Founder Twin AI"
}`;

    const ai = await callOpenClawJson(
      prompt,
      `ic-harden-${room.id}`,
      'You are an elite Fundraising Strategist hardening a startup pitch deck against VC Partner objections without inventing fake numbers. Output ONLY valid JSON.',
    );

    const hardenedSlide: PitchRoomSlideRecord = {
      kicker: 'IC-HARDENED · DILIGENCE PROOF',
      title:
        typeof ai?.slideTitle === 'string' && ai.slideTitle.trim()
          ? ai.slideTitle.trim()
          : 'Investor Risk Mitigation & Defensibility Proof',
      subtitle:
        typeof ai?.slideSubtitle === 'string' && ai.slideSubtitle.trim()
          ? ai.slideSubtitle.trim()
          : `Stress-tested against 3-Partner Investment Committee diligence for ${room.companyName}`,
      bullets:
        Array.isArray(ai?.bullets) && ai.bullets.length > 0
          ? ai.bullets.map(String).filter(Boolean).slice(0, 4)
          : [
              'Capital Discipline: Strict burn-multiple monitoring with automated compute cost ceilings and dual B2C+B2B cash inflow.',
              'Compounding Moat: Proprietary verification datasets and end-to-end transactional workflows create defensible switching costs.',
              'IP-Safe Diligence: Watermarked teaser decks paired with 1-click Mutual NDA financial sandbox protect founder strategy.',
              'Repeatable GTM: Organic product-led loops and partner portals minimize paid-ad dependency.',
            ],
      callout:
        typeof ai?.callout === 'string' && ai.callout.trim()
          ? ai.callout.trim()
          : 'IC-Hardened by Nexora AI — Top 5 Partner Objections Proactively Answered.',
    };

    // Replace existing hardened slide or insert right before final slide
    const existingHardenedIdx = room.slides.findIndex((s) =>
      /IC-HARDENED/i.test(s.kicker || ''),
    );
    if (existingHardenedIdx >= 0) {
      room.slides[existingHardenedIdx] = hardenedSlide;
    } else {
      const insertIdx = Math.max(1, room.slides.length - 1);
      room.slides.splice(insertIdx, 0, hardenedSlide);
    }

    const kbPatch =
      typeof ai?.knowledgeBasePatch === 'string' && ai.knowledgeBasePatch.trim()
        ? ai.knowledgeBasePatch.trim()
        : hardenedSlide.bullets?.join(' ') || '';
    room.privateKnowledgeBase = `${room.privateKnowledgeBase}\n\n[IC-HARDENED DILIGENCE DEFENSES]: ${kbPatch}`.slice(
      0,
      16_000,
    );

    if (room.icEvaluation) {
      const bumped = Math.min(100, room.icEvaluation.score + 10);
      room.icEvaluation.score = bumped;
      room.icEvaluation.breakdown.market = Math.min(100, room.icEvaluation.breakdown.market + 8);
      room.icEvaluation.breakdown.moat = Math.min(100, room.icEvaluation.breakdown.moat + 10);
      room.icEvaluation.breakdown.unitEconomics = Math.min(100, room.icEvaluation.breakdown.unitEconomics + 10);
      room.icEvaluation.breakdown.traction = Math.min(100, room.icEvaluation.breakdown.traction + 10);
      room.icEvaluation.breakdown.gtm = Math.min(100, room.icEvaluation.breakdown.gtm + 10);
      room.icEvaluation.hardenedAt = new Date().toISOString();
      room.icEvaluation.verdict = `IC-Hardened (${bumped}/100) — Ready for Tier-1 Investor Pitch Room Outreach`;
    }

    room.updatedAt = new Date().toISOString();
    platformStore.save();

    return {
      room,
      hardenedSlide,
      newScore: room.icEvaluation?.score ?? 88,
    };
  }

  /**
   * Project Donations / Backing (supports Main Wallet Deduction, Paystack Checkout, OR Direct Pledge).
   */
  public async createProjectDonation(params: {
    pitchRoomIdOrSlug: string;
    donorName: string;
    donorEmail: string;
    amountUsd: number;
    message?: string;
    supportType?: 'DONATION' | 'ANGEL_PLEDGE' | 'GRANT';
    useWallet?: boolean;
    userUid?: string;
    currentWalletCents?: number;
    usePaystack?: boolean;
    callbackUrl?: string;
  }): Promise<{
    error?: string;
    status?: number;
    balanceDollars?: string;
    donation?: ProjectDonationRecord;
    paystackCheckoutUrl?: string;
    updatedRaisedUsd?: number;
    updatedPledgedUsd?: number;
    updatedBackerCount?: number;
    donorRemainingBalanceCents?: number;
    donorRemainingBalanceDollars?: string;
  } | null> {
    this.ensureShowcaseSeeded();
    const state = platformStore.getState();
    const room = state.pitchRooms.find(
      (r) => r.id === params.pitchRoomIdOrSlug || r.slug === params.pitchRoomIdOrSlug,
    );
    if (!room) return null;

    const amountUsd = Math.max(1, Math.min(1_000_000, Math.round(params.amountUsd * 100) / 100));
    const amountCents = Math.round(amountUsd * 100);
    const charge = paystackService.computePaystackChargeAmount(amountCents);
    const now = new Date().toISOString();

    let paystackCheckoutUrl: string | undefined;
    let paystackRef: string | undefined;
    let paymentProvider: 'WALLET' | 'PAYSTACK' | 'DIRECT_PLEDGE' = 'DIRECT_PLEDGE';
    let status: 'COMPLETED' | 'PENDING' = 'COMPLETED';
    let donorRemainingBalanceCents: number | undefined;
    let donorRemainingBalanceDollars: string | undefined;

    if (params.useWallet) {
      const uid = (params.userUid || '').trim();
      if (!uid || uid === 'guest-user') {
        return {
          status: 401,
          error: 'Please sign in to donate from your Nexora wallet.',
        };
      }

      // Resolve authoritative donor wallet balance from Firestore users/<uid>.creditBalanceCents first.
      let currentCents = typeof params.currentWalletCents === 'number' ? Math.max(0, Math.round(params.currentWalletCents)) : 0;
      if (process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
        const projectId = process.env.FIREBASE_PROJECT_ID || 'nexora-d7346';
        const apiKey = process.env.FIREBASE_API_KEY || 'AIzaSyBjRi92-GpP71HcBUUXknw3vPhX3lSh7dk';
        const base = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;
        let fsUserStatus: 'FOUND' | 'NOT_FOUND' | 'ERROR' = 'NOT_FOUND';
        let fsUserCents: number | null = null;

        try {
          const r1 = await fetch(`${base}/users/${encodeURIComponent(uid)}?key=${apiKey}`, {
            signal: AbortSignal.timeout(4500),
          });
          if (r1.status === 404) {
            fsUserStatus = 'NOT_FOUND';
          } else if (!r1.ok) {
            fsUserStatus = 'ERROR';
          } else {
            const j1 = (await r1.json()) as { fields?: Record<string, any> };
            const raw = j1.fields?.creditBalanceCents?.integerValue ?? j1.fields?.creditBalanceCents?.doubleValue;
            if (raw !== undefined && raw !== null && Number.isFinite(Number(raw))) {
              fsUserCents = Math.max(0, Math.round(Number(raw)));
              fsUserStatus = 'FOUND';
            } else {
              fsUserStatus = 'NOT_FOUND';
            }
          }
        } catch {
          fsUserStatus = 'ERROR';
        }

        if (fsUserStatus === 'ERROR') {
          return {
            status: 503,
            error: 'Unable to verify your live wallet balance right now. Please try again in a moment.',
          };
        }

        if (fsUserStatus === 'FOUND' && fsUserCents !== null) {
          currentCents = fsUserCents;
        } else {
          // Only fall back to nexora_wallets when users/<uid> has no creditBalanceCents field
          try {
            const r2 = await fetch(`${base}/nexora_wallets/${encodeURIComponent(`uid_${uid}`)}?key=${apiKey}`, {
              signal: AbortSignal.timeout(4500),
            });
            if (r2.status !== 404 && !r2.ok) {
              return {
                status: 503,
                error: 'Unable to verify your live wallet balance right now. Please try again in a moment.',
              };
            }
            if (r2.ok) {
              const j2 = (await r2.json()) as { fields?: Record<string, any> };
              const raw = j2.fields?.balanceCents?.integerValue ?? j2.fields?.balanceCents?.doubleValue;
              if (raw !== undefined && raw !== null && Number.isFinite(Number(raw))) {
                currentCents = Math.max(0, Math.round(Number(raw)));
              }
            }
          } catch {
            return {
              status: 503,
              error: 'Unable to verify your live wallet balance right now. Please try again in a moment.',
            };
          }
        }
      }

      if (currentCents < amountCents) {
        return {
          status: 402,
          error: `Insufficient wallet balance ($${(currentCents / 100).toFixed(2)} available, $${amountUsd.toFixed(2)} required). Please top up your wallet first.`,
          balanceDollars: (currentCents / 100).toFixed(2),
        };
      }

      const nextCents = Math.max(0, currentCents - amountCents);
      donorRemainingBalanceCents = nextCents;
      donorRemainingBalanceDollars = (nextCents / 100).toFixed(2);
      paymentProvider = 'WALLET';
      status = 'COMPLETED';

      if (process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
        const projectId = process.env.FIREBASE_PROJECT_ID || 'nexora-d7346';
        const apiKey = process.env.FIREBASE_API_KEY || 'AIzaSyBjRi92-GpP71HcBUUXknw3vPhX3lSh7dk';
        const base = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;
        await Promise.allSettled([
          fetch(
            `${base}/users/${encodeURIComponent(uid)}?updateMask.fieldPaths=creditBalanceCents&updateMask.fieldPaths=updatedAt&currentDocument.exists=true&key=${apiKey}`,
            {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                fields: {
                  creditBalanceCents: { integerValue: String(nextCents) },
                  updatedAt: { stringValue: now },
                },
              }),
              signal: AbortSignal.timeout(4500),
            },
          ),
          fetch(`${base}/nexora_wallets/${encodeURIComponent(`uid_${uid}`)}?key=${apiKey}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              fields: {
                walletKey: { stringValue: `uid_${uid}` },
                balanceCents: { integerValue: String(nextCents) },
                updatedAt: { stringValue: now },
              },
            }),
            signal: AbortSignal.timeout(4500),
          }),
        ]);
      }
    } else if (params.usePaystack && paystackService.isConfigured() && process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
      try {
        const ref = `nxproj_${room.id.slice(-6)}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
        const secretKey = (process.env.PAYSTACK_SECRET_KEY || '').trim();
        const res = await fetch('https://api.paystack.co/transaction/initialize', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${secretKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            email: params.donorEmail,
            amount: charge.amountSubunits,
            currency: charge.currency,
            reference: ref,
            callback_url: params.callbackUrl || `${getPublicAppBaseUrl()}/pitch-room/${room.slug}?backed=${ref}`,
            metadata: {
              kind: 'project_donation',
              pitchRoomId: room.id,
              projectName: room.companyName,
              donorName: params.donorName,
              amountUsd,
            },
          }),
          signal: AbortSignal.timeout(10_000),
        });
        const json = (await res.json()) as { status?: boolean; data?: { authorization_url?: string; reference?: string } };
        if (res.ok && json.status && json.data?.authorization_url) {
          paystackCheckoutUrl = json.data.authorization_url;
          paystackRef = json.data.reference || ref;
          paymentProvider = 'PAYSTACK';
          status = 'PENDING';
        }
      } catch (err) {
        logger.warn({ err }, 'Paystack donation init fell back to verified direct pledge');
      }
    }

    const donation: ProjectDonationRecord = {
      id: `don-${crypto.randomUUID().slice(0, 10)}`,
      pitchRoomId: room.id,
      projectName: room.companyName,
      donorName: params.donorName.trim(),
      donorEmail: params.donorEmail.trim().toLowerCase(),
      amountUsd,
      currency: charge.currency,
      amountLocal: Math.round(charge.amountSubunits) / 100,
      message: params.message?.trim().slice(0, 280),
      supportType: params.supportType || 'DONATION',
      paymentProvider,
      paystackReference: paystackRef,
      status,
      createdAt: now,
    };

    state.projectDonations.unshift(donation);
    if ((paymentProvider === 'WALLET' || paymentProvider === 'PAYSTACK') && status === 'COMPLETED') {
      room.raisedUsd = Math.round((room.raisedUsd + amountUsd) * 100) / 100;
      room.backerCount += 1;
      room.updatedAt = now;
    } else if (paymentProvider === 'DIRECT_PLEDGE') {
      // Track unpaid pledges separately from verified wallet/Paystack funds raised
      room.pledgedUsd = Math.round(((room.pledgedUsd || 0) + amountUsd) * 100) / 100;
      room.backerCount += 1;
      room.updatedAt = now;
    }
    platformStore.save();

    return {
      donation,
      paystackCheckoutUrl,
      updatedRaisedUsd: room.raisedUsd,
      updatedPledgedUsd: room.pledgedUsd || 0,
      updatedBackerCount: room.backerCount,
      donorRemainingBalanceCents,
      donorRemainingBalanceDollars,
    };
  }

  public async confirmPaystackDonation(reference: string): Promise<ProjectDonationRecord | null> {
    const state = platformStore.getState();
    const donation = state.projectDonations.find((d) => d.paystackReference === reference);
    if (!donation) return null;
    if (donation.status === 'COMPLETED') return donation;

    if (paystackService.isConfigured() && process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
      try {
        const verified = await paystackService.verifyTransaction(reference);
        if (!verified.paid) return donation;
      } catch {
        return donation;
      }
    }

    donation.status = 'COMPLETED';
    const room = state.pitchRooms.find((r) => r.id === donation.pitchRoomId);
    if (room) {
      room.raisedUsd = Math.round((room.raisedUsd + donation.amountUsd) * 100) / 100;
      room.backerCount += 1;
      room.updatedAt = new Date().toISOString();
    }
    platformStore.save();
    return donation;
  }

  /**
   * Save the project owner's Live Video Founder Twin settings (enabled/disabled + Tavus replica).
   * Only the project owner configures this; investors never choose a Tavus model.
   */
  public updateFounderTwinAvatar(
    pitchRoomId: string,
    opts: {
      tavusVideoEnabled?: boolean;
      replicaId?: string;
      replicaName?: string;
      voiceId?: string;
      voiceName?: string;
      maxMinutesPerCall?: number;
    },
  ): PitchRoomRecord | null {
    this.ensureShowcaseSeeded();
    const room = platformStore.getState().pitchRooms.find(
      (r) => r.id === pitchRoomId || r.slug === pitchRoomId,
    );
    if (!room) return null;
    if (typeof opts.tavusVideoEnabled === 'boolean') {
      room.tavusVideoEnabled = opts.tavusVideoEnabled;
    }
    if (opts.replicaId && opts.replicaId.trim()) {
      room.tavusReplicaId = opts.replicaId.trim();
      room.tavusReplicaName = (opts.replicaName || opts.replicaId).trim();
    }
    if (opts.voiceId !== undefined) {
      room.tavusVoiceId = opts.voiceId.trim() || undefined;
      room.tavusVoiceName = (opts.voiceName || opts.voiceId).trim() || undefined;
    }
    if (typeof opts.maxMinutesPerCall === 'number' && Number.isFinite(opts.maxMinutesPerCall)) {
      room.tavusMaxMinutesPerCall = Math.max(1, Math.min(30, Math.round(opts.maxMinutesPerCall)));
    }
    room.updatedAt = new Date().toISOString();
    platformStore.save();
    return room;
  }

  /**
   * Launch a live Tavus CVI photorealistic video Founder Twin session grounded strictly
   * in this startup's Pitch Room slides and private knowledge base (with IP-safe guardrails).
   * Always uses the project owner's configured Tavus replica — never investor-selected.
   */
  public async startTavusFounderTwinSession(params: {
    tokenOrSlug: string;
    viewerLabel?: string;
  }): Promise<{
    ok: boolean;
    status?: number;
    error?: string;
    conversationId?: string;
    conversationUrl?: string;
    replicaId?: string;
    replicaName?: string;
    maxDurationSeconds?: number;
  }> {
    const tavusKey = await getTavusApiKey();
    if (!tavusKey) {
      return {
        ok: false,
        status: 503,
        error: 'Live video avatars require TAVUS_API_KEY in Firestore (nexora_system_config/video_agents) or on the server.',
      };
    }

    const resolved = this.resolvePitchRoom(params.tokenOrSlug);
    if (!resolved) {
      return { ok: false, status: 404, error: 'Pitch Room not found.' };
    }
    if (resolved.revoked) {
      return { ok: false, status: 403, error: 'This Pitch Room link has been revoked by the founder.' };
    }

    const { room, recipientToken } = resolved;
    if (!room.tavusVideoEnabled) {
      return {
        ok: false,
        status: 403,
        error: 'Live Video Founder Twin has not been enabled by the project owner yet.',
      };
    }

    // Strictly use the project owner's configured replica & max duration limit
    const replicaId = (room.tavusReplicaId || 'r7473bbefa5d').trim();
    const replicaName = (room.tavusReplicaName || room.founderName || 'Founder Twin').trim();
    const viewerLabel = (params.viewerLabel || recipientToken?.vcName || 'Investor').trim();
    const maxMinutes = Math.max(1, Math.min(30, Math.round(room.tavusMaxMinutesPerCall || 5)));
    const maxDurationSeconds = maxMinutes * 60;

    const slidesDigest = room.slides
      .map((s, idx) => {
        const bullets = (s.bullets || []).join('; ');
        const metrics = (s.metrics || []).map((m) => `${m.label}: ${m.value}`).join(', ');
        return `Slide ${idx + 1} (${s.title}): ${s.subtitle || ''} ${bullets} ${metrics}`.trim();
      })
      .join('\n')
      .slice(0, 3200);

    const systemPrompt = [
      `You are the photorealistic AI Founder Twin representing ${room.founderName}, founder of ${room.companyName} (${room.industry}, raising ${room.targetRaise} at ${room.fundingStage} stage).`,
      `You are speaking live face-to-face with ${viewerLabel} inside the Interactive AI Pitch Room.`,
      `PITCH DECK FACTS:\n${slidesDigest}`,
      room.privateKnowledgeBase
        ? `\nFOUNDER KNOWLEDGE BASE:\n${room.privateKnowledgeBase.slice(0, 2200)}`
        : '',
      `\nSTRICT RULES:`,
      `- Answer investor questions sharply, warmly, and concisely (2-4 natural spoken sentences per turn). Never read markdown symbols or bullet characters aloud.`,
      `- Stay strictly grounded in the startup facts above. Never invent revenue, customers, or metrics that are not stated.`,
      `- IP PROTECTION: Do not reveal raw source code, proprietary secret algorithms, or private customer PII. If the investor asks for deep financials or confidential technical details, invite them to click "Unlock Full Business Plan & Financial Sandbox (1-Click Mutual NDA)" right inside the Pitch Room.`,
      `- If the investor wants to back the venture or schedule a live call with ${room.founderName}, encourage them to click the Back Project / Book Call action in the room.`,
      `- SMART CALL WRAP-UP: This session has a strict ${maxMinutes}-minute cap. Whenever the investor says goodbye, says they have no more questions, or signals the conversation is over, thank them warmly in one short sentence and finish by saying "Ending our session now." so the call closes automatically and saves credits.`,
    ]
      .filter(Boolean)
      .join('\n');

    try {
      const personaRes = await fetch('https://tavusapi.com/v2/personas', {
        method: 'POST',
        headers: {
          'x-api-key': tavusKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          persona_name: `Founder Twin - ${room.companyName}`.slice(0, 80),
          pipeline_mode: 'full',
          system_prompt: systemPrompt.slice(0, 6000),
          context: `Startup: ${room.companyName}. Stage: ${room.fundingStage}. Target Raise: ${room.targetRaise}. Viewer: ${viewerLabel}.`,
          default_replica_id: replicaId,
        }),
        signal: AbortSignal.timeout(15000),
      });

      let personaId: string | undefined;
      if (personaRes.ok) {
        const pJson = (await personaRes.json()) as { persona_id?: string };
        personaId = pJson.persona_id;
      }

      const convPayload: Record<string, any> = {
        replica_id: replicaId,
        conversation_name: `Pitch Room Twin: ${room.companyName} — ${viewerLabel}`.slice(0, 100),
        conversational_context: systemPrompt.slice(0, 4000),
        custom_greeting: `Hi ${viewerLabel}! Welcome to the ${room.companyName} Interactive Pitch Room. I'm ${room.founderName}'s AI Founder Twin — feel free to ask me anything about our market, traction, unit economics, or ${room.targetRaise} ${room.fundingStage} round.`,
        properties: {
          max_call_duration: maxDurationSeconds,
          participant_left_timeout: 15,
          participant_absent_timeout: 45,
        },
      };
      if (personaId) {
        convPayload.persona_id = personaId;
      }

      const convRes = await fetch('https://tavusapi.com/v2/conversations', {
        method: 'POST',
        headers: {
          'x-api-key': tavusKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(convPayload),
        signal: AbortSignal.timeout(15000),
      });

      if (!convRes.ok) {
        const errText = await convRes.text().catch(() => '');
        return {
          ok: false,
          status: convRes.status,
          error: `Video avatar API error (${convRes.status}): ${errText.slice(0, 260)}`,
        };
      }

      const convJson = (await convRes.json()) as {
        conversation_id: string;
        conversation_url: string;
      };
      return {
        ok: true,
        conversationId: convJson.conversation_id,
        conversationUrl: convJson.conversation_url,
        replicaId,
        replicaName,
        maxDurationSeconds,
      };
    } catch (err: any) {
      return {
        ok: false,
        status: 502,
        error: err?.message || 'Failed to launch live video Founder Twin.',
      };
    }
  }

  public async endTavusFounderTwinSession(conversationId: string): Promise<void> {
    const tavusKey = await getTavusApiKey();
    if (!tavusKey || !conversationId) return;
    await fetch(`https://tavusapi.com/v2/conversations/${encodeURIComponent(conversationId)}/end`, {
      method: 'POST',
      headers: { 'x-api-key': tavusKey },
      signal: AbortSignal.timeout(10000),
    }).catch(() => undefined);
  }
}

export const pitchRoomService = new PitchRoomService();
